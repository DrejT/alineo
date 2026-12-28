import { getLogger } from "@alineo-labs/logger";
import {
  BudgetTracker,
  FailureClusterer,
  IsolatedTurnVerifier,
  PromotionQueue,
  RsiOrchestrator,
  VersionRegistry,
  formatRsiScope,
  nextHintWithMeta,
  reflectTurn,
  sha256Hex,
  type ExperimentEvaluator,
  type Proposer,
  type GuidanceResult,
  type RsiScopeMode,
  type TurnEvidence,
  type VerificationSandbox,
  type VerifyOutcome,
} from "@alineo-labs/rsi";
import {
  RSI_ENABLED,
  RSI_MAX_CALLS_PER_DAY,
  RSI_MAX_TOKENS_PER_DAY,
  RSI_REQUIRE_VERIFY,
  RSI_SCOPE,
} from "../../config";
import { getAgentRow, getRun } from "../state/projection";
import {
  loadRsiBudgetRecords,
  loadRsiClusters,
  loadRsiExperiments,
  loadRsiPromotions,
  recordRsiBudgetSpend,
  saveRsiCluster,
  saveRsiExperiment,
  saveRsiPromotion,
  SqliteVersionStore,
} from "../state/rsi-store";
import { emit } from "./emit";
import { agentResourceRef, type MemoryStore } from "./memory";
import { observeTurns } from "./rsi-events";

const log = getLogger("alineod");
const LEGACY_KEY = "alineo.rsi.v1";

interface SpecMeta {
  model?: string;
  specHash?: string;
  harnessVersion?: string;
}

interface ScopeResolution {
  ref: ReturnType<typeof agentResourceRef>;
  key: string;
  scope: string;
  runId: string;
  specName: string;
  meta: SpecMeta;
}

export interface StartRsiOptions {
  scopeMode?: RsiScopeMode;
  requireVerification?: boolean;
  replay?: boolean;
  evaluator?: ExperimentEvaluator;
  proposer?: Proposer;
}

function normalizeScopeMode(raw: string): RsiScopeMode {
  return raw === "agent" || raw === "run" ? raw : "spec";
}

let guidance:
  | ((id: string) => Promise<{ result?: GuidanceResult; resolved: ScopeResolution } | undefined>)
  | undefined;
let activeScopeMode: RsiScopeMode = normalizeScopeMode(RSI_SCOPE);
let activeRequireVerification = RSI_REQUIRE_VERIFY;
let pendingWrites = new Map<string, Promise<void>>();
let orchestratorSingleton: RsiOrchestrator | undefined;
let configuredProposer: Proposer | undefined;
let configuredEvaluator: ExperimentEvaluator | undefined;
let configuredSandbox: VerificationSandbox | undefined;
let guidanceStats = { applied: 0, droppedTimeout: 0, error: 0 };

const GUIDANCE_TIMEOUT = Symbol("guidance-timeout");

function extractSpecMeta(specJson: string): SpecMeta {
  const specHash = sha256Hex(specJson).slice(0, 16);
  try {
    const parsed = JSON.parse(specJson) as { model?: unknown; harnessVersion?: unknown };
    return {
      specHash,
      ...(typeof parsed.model === "string" ? { model: parsed.model } : {}),
      ...(typeof parsed.harnessVersion === "string"
        ? { harnessVersion: parsed.harnessVersion }
        : {}),
    };
  } catch {
    return { specHash };
  }
}

function resolveScope(agentId: string, mode: RsiScopeMode): ScopeResolution | undefined {
  const row = getAgentRow(agentId);
  if (!row) return undefined;
  const ref = agentResourceRef(row.spec_json, row.spec_name);
  const tenantId = getRun(row.run_id)?.tenant_id ?? null;
  const scope = formatRsiScope({
    tenantId,
    resourceId: ref.resourceId,
    teamId: ref.teamId,
    agentId,
    runId: row.run_id,
    mode,
  });
  // Tenant-isolated and mode-specific key (C3). Unauthenticated spec-level scope keeps
  // the legacy key so existing single-tenant working memory records remain readable.
  const key =
    !tenantId && mode === "spec" ? LEGACY_KEY : `alineo.rsi.v2:${sha256Hex(scope).slice(0, 16)}`;
  return {
    ref,
    key,
    scope,
    runId: row.run_id,
    specName: row.spec_name,
    meta: extractSpecMeta(row.spec_json),
  };
}

/** Attach an evaluator used by the daemon RSI orchestrator when running experiment cycles. */
export function configureRsiEvaluator(evaluator: ExperimentEvaluator | undefined): void {
  configuredEvaluator = evaluator;
  orchestratorSingleton = undefined;
}

/** Attach an isolated second-sandbox verifier backend for automated verification checks. */
export function configureRsiSandbox(sandbox: VerificationSandbox | undefined): void {
  configuredSandbox = sandbox;
}

export function getRsiVerifier(): IsolatedTurnVerifier | undefined {
  return configuredSandbox ? new IsolatedTurnVerifier(configuredSandbox) : undefined;
}

export function getRsiCapabilities(): { hasEvaluator: boolean; hasSandbox: boolean } {
  return {
    hasEvaluator: Boolean(configuredEvaluator),
    hasSandbox: Boolean(configuredSandbox),
  };
}

/** Persistable, singleton RSI orchestrator backed by SQLite tables. */
export function getRsiOrchestrator(): RsiOrchestrator {
  if (!orchestratorSingleton) {
    const registry = new VersionRegistry(new SqliteVersionStore());
    const clusterer = new FailureClusterer(loadRsiClusters());
    const budget = new BudgetTracker(
      {
        maxTokensPerDay: RSI_MAX_TOKENS_PER_DAY,
        maxCallsPerDay: RSI_MAX_CALLS_PER_DAY,
      },
      loadRsiBudgetRecords(),
    );
    const promotions = new PromotionQueue(loadRsiPromotions());
    orchestratorSingleton = new RsiOrchestrator({
      registry,
      clusterer,
      budget,
      promotions,
      evaluator: configuredEvaluator,
      proposer: configuredProposer,
      initialExperiments: loadRsiExperiments(),
    });
  }
  return orchestratorSingleton;
}

/** Reset the cached orchestrator (test seam). @internal */
export function resetRsiOrchestratorForTests(): void {
  orchestratorSingleton = undefined;
  configuredEvaluator = undefined;
  configuredProposer = undefined;
  configuredSandbox = undefined;
  guidanceStats = { applied: 0, droppedTimeout: 0, error: 0 };
}

export function getRsiGuidanceStats() {
  return { ...guidanceStats };
}

/** Flush all in-flight working memory updates (useful in tests and shutdown). */
export async function flushRsi(): Promise<void> {
  await Promise.allSettled([...pendingWrites.values()]);
}

// Serialize read/modify/write by tenant-isolated scope. A failure must never fail the turn.
export function startRsi(store: MemoryStore | undefined, options: StartRsiOptions = {}) {
  if (!store) {
    if (RSI_ENABLED) {
      log.warn(
        "RSI requested (ALINEOD_RSI_ENABLED=true) but memory store is unavailable; RSI feedback loop is disabled.",
      );
    }
    return () => {};
  }
  if (guidance) throw Error("RSI sink already running");
  activeScopeMode = options.scopeMode ?? normalizeScopeMode(RSI_SCOPE);
  activeRequireVerification = options.requireVerification ?? RSI_REQUIRE_VERIFY;
  const pending = new Map<string, Promise<void>>();
  pendingWrites = pending;
  const { working } = store;
  let stopped = false;
  let queued = false;
  let running = false;
  function wakeWorker() {
    if (!options.evaluator || stopped) return;
    queued = true;
    if (running) return;
    running = true;
    queueMicrotask(() => {
      void drainWorker();
    });
  }

  async function drainWorker() {
    try {
      while (queued && !stopped) {
        queued = false;
        try {
          await runRsiCycle();
        } catch {
          log.warn("Background RSI cycle failed");
        }
      }
    } finally {
      running = false;
    }
  }

  const handleTurn = (event: TurnEvidence) => {
    const resolved = resolveScope(event.agentId, activeScopeMode);
    if (!resolved) return;
    const enriched: TurnEvidence = {
      ...event,
      ...(resolved.meta.model && !event.model ? { model: resolved.meta.model } : {}),
      ...(resolved.meta.specHash && !event.specHash ? { specHash: resolved.meta.specHash } : {}),
      ...(resolved.meta.harnessVersion && !event.harnessVersion
        ? { harnessVersion: resolved.meta.harnessVersion }
        : {}),
    };
    const cluster = getRsiOrchestrator().observeTurn(resolved.specName, enriched);
    if (cluster) {
      try {
        saveRsiCluster(cluster);
        wakeWorker();
      } catch {
        log.warn("RSI failure cluster persistence failed");
      }
    }
    const id = `${JSON.stringify(resolved.ref)}:${resolved.key}`;
    const task = (pending.get(id) ?? Promise.resolve())
      .then(async () => {
        const state = reflectTurn(await working.get(resolved.ref, resolved.key), enriched, {
          requireVerification: activeRequireVerification,
        });
        if (state) await working.set(resolved.ref, resolved.key, state);
      })
      .catch(() => {
        log.warn("RSI working memory update failed");
      })
      .finally(() => {
        if (pending.get(id) === task) pending.delete(id);
      });
    pending.set(id, task);
  };

  configuredProposer = options.proposer;
  configureRsiEvaluator(options.evaluator);
  const detach = observeTurns(handleTurn, { replay: options.replay ?? false });
  const timer = options.evaluator ? setInterval(wakeWorker, 60_000) : undefined;
  timer?.unref();
  wakeWorker();
  guidance = async (agentId) => {
    const resolved = resolveScope(agentId, activeScopeMode);
    if (!resolved) return undefined;
    const id = `${JSON.stringify(resolved.ref)}:${resolved.key}`;
    await pending.get(id);
    const result = nextHintWithMeta(await working.get(resolved.ref, resolved.key));
    return { result, resolved };
  };
  return () => {
    stopped = true;
    clearInterval(timer);
    detach();
    guidance = undefined;
  };
}

/**
 * Emit an explicit verification verdict separate from turn completion (C1).
 * Only `verify: "passed"` clears an active recovery lesson when verification is required.
 */
export async function recordVerification(
  agentId: string,
  input: {
    verify: VerifyOutcome;
    verifiedBy: "verifier" | "human";
    reason?: string;
    targetSeq?: number;
    tokenIds?: number[];
  },
): Promise<{ seq: number; verify: VerifyOutcome; verifiedBy: "verifier" | "human" }> {
  const row = getAgentRow(agentId);
  if (!row) throw Error(`no agent ${agentId}`);
  const meta = extractSpecMeta(row.spec_json);
  const seq = emit(row.run_id, agentId, "rsi.turn_verified", {
    verify: input.verify,
    verifiedBy: input.verifiedBy,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.targetSeq !== undefined ? { targetSeq: input.targetSeq } : {}),
    ...(input.tokenIds ? { tokenIds: input.tokenIds } : {}),
    ...(meta.model ? { model: meta.model } : {}),
    ...(meta.specHash ? { specHash: meta.specHash } : {}),
    ...(meta.harnessVersion ? { harnessVersion: meta.harnessVersion } : {}),
  });
  await flushRsi();
  return { seq, verify: input.verify, verifiedBy: input.verifiedBy };
}

let cycleRunning = false;

/** Share the same persistence and audit path between manual and automatic cycles. */
export async function runRsiCycle(specName?: string) {
  if (cycleRunning) {
    return { planned: [], blocked: [], promotions: [], skipped: ["RSI cycle already running"] };
  }
  cycleRunning = true;
  try {
    const result = await getRsiOrchestrator().runCycle(specName);
    persistRsiOrchestratorState();
    for (const exp of [...result.planned, ...result.blocked]) {
      if (exp.status === "completed" && exp.completedAt !== undefined) {
        recordRsiBudgetSpend({
          experimentId: exp.experimentId,
          tokens: exp.tokensUsed,
          calls: exp.callsUsed,
          verifyMs: exp.verifyMs,
          ts: exp.completedAt,
        });
      }
      emit("rsi", null, "rsi.experiment_recorded", {
        experimentId: exp.experimentId,
        specName: exp.specName,
        status: exp.status,
        tokensUsed: exp.tokensUsed,
        callsUsed: exp.callsUsed,
        verifyMs: exp.verifyMs,
        ...(exp.model ? { model: exp.model } : {}),
        ...(exp.specHash ? { specHash: exp.specHash } : {}),
        ...(exp.harnessVersion ? { harnessVersion: exp.harnessVersion } : {}),
      });
    }
    return result;
  } finally {
    cycleRunning = false;
  }
}

/** Persist orchestrator changes after a cycle/promotion/budget action. */
export function persistRsiOrchestratorState(): void {
  const orchestrator = getRsiOrchestrator();
  for (const c of orchestrator.clusterer.list()) saveRsiCluster(c);
  for (const e of orchestrator.listExperiments()) saveRsiExperiment(e);
  for (const p of orchestrator.promotions.list()) saveRsiPromotion(p);
}

export function persistBudgetSpend(record: {
  experimentId: string;
  tokens: number;
  calls: number;
  verifyMs: number;
  ts?: number;
}): void {
  const entry = { ...record, ts: record.ts ?? Date.now() };
  getRsiOrchestrator().budget.record(entry);
  recordRsiBudgetSpend(entry);
}

/**
 * Look up scoped recovery guidance and durably record whether it was applied
 * or dropped due to timeout in the ledger as `rsi.guidance_applied` (C4).
 */
export async function guidedMessage(agentId: string, message: string): Promise<string> {
  if (!guidance) return message;
  const started = performance.now();
  const fallback = resolveScope(agentId, activeScopeMode);
  try {
    if (fallback && !getRun(fallback.runId)?.tenant_id) {
      const version = getRsiOrchestrator().registry.getActive(fallback.specName);
      if (version?.specHash && version.specHash === fallback.meta.specHash) {
        message = `Approved agent instructions:\n${version.prompt}\n\nUser task:\n${message}`;
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      guidance(agentId),
      new Promise<typeof GUIDANCE_TIMEOUT>((resolve) => {
        timer = setTimeout(() => resolve(GUIDANCE_TIMEOUT), 150);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    if (outcome === GUIDANCE_TIMEOUT) {
      if (fallback) {
        guidanceStats.droppedTimeout++;
        emit(fallback.runId, agentId, "rsi.guidance_applied", {
          scope: fallback.scope,
          status: "dropped_timeout",
          latencyMs,
          ...(fallback.meta.model ? { model: fallback.meta.model } : {}),
          ...(fallback.meta.specHash ? { specHash: fallback.meta.specHash } : {}),
          ...(fallback.meta.harnessVersion ? { harnessVersion: fallback.meta.harnessVersion } : {}),
        });
      }
      return message;
    }
    if (outcome === undefined) return message;
    const { result, resolved } = outcome;
    if (!result) return message;
    guidanceStats.applied++;
    emit(resolved.runId, agentId, "rsi.guidance_applied", {
      scope: resolved.scope,
      status: "applied",
      lesson: result.lesson,
      reason: result.reason,
      latencyMs,
      ...(resolved.meta.model ? { model: resolved.meta.model } : {}),
      ...(resolved.meta.specHash ? { specHash: resolved.meta.specHash } : {}),
      ...(resolved.meta.harnessVersion ? { harnessVersion: resolved.meta.harnessVersion } : {}),
    });
    return `Execution reminder: ${result.hint}\n\n${message}`;
  } catch {
    guidanceStats.error++;
    if (fallback) {
      emit(fallback.runId, agentId, "rsi.guidance_applied", {
        scope: fallback.scope,
        status: "error",
        latencyMs: Math.max(0, Math.round(performance.now() - started)),
        ...(fallback.meta.model ? { model: fallback.meta.model } : {}),
        ...(fallback.meta.specHash ? { specHash: fallback.meta.specHash } : {}),
        ...(fallback.meta.harnessVersion ? { harnessVersion: fallback.meta.harnessVersion } : {}),
      });
    }
    return message;
  }
}
