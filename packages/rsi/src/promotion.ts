// P1: Controlled promotion, human approval queue, and noise-aware evaluation gate.
// Separates API retry/attempt health (B6) from quality gate decisions, and accounts
// for parent baseline variance (B7) and regression sets.
import { sha256Hex } from "./registry";

export interface EvalSample {
  found: number;
  bugs: number;
  findings: number;
  alarms: number;
  tokens: number;
  verifyMs?: number;
}

export interface EvalSummary {
  recall: number;
  precision: number;
  alarms: number;
  meanTokens: number;
  meanVerifyMs: number;
  recallStdDev: number;
  pairCount: number;
}

export interface NoiseGateOptions {
  minPairs?: number;
  tokenMargin?: number;
  noiseSigmaMultiplier?: number;
  /** Maximum transient retry attempts allowed before flagging API instability (separate from quality!). */
  maxAttempts?: number;
  /** Number of actual attempts made, reported separately from quality decision. */
  attempts?: number;
  /** IDs of previously passing regression cases that failed under candidate. */
  regressedCaseIds?: string[];
}

export interface NoiseGateResult {
  before: EvalSummary;
  after: EvalSummary;
  recallDelta: number;
  noiseThreshold: number;
  exceedsNoise: boolean;
  qualityPassed: boolean;
  attemptLimitOk: boolean;
  regressionFree: boolean;
  regressedCaseIds: string[];
  attempts?: number;
  recommendation: "human-review" | "retain-baseline";
  reasons: string[];
}

export type PromotionStatus = "pending" | "approved" | "rejected";

export interface PromotionRequest {
  promotionId: string;
  experimentId: string;
  versionId: string;
  parentVersionId: string | null;
  specName: string;
  status: PromotionStatus;
  gate: NoiseGateResult;
  createdAt: number;
  decidedAt?: number;
  decidedBy?: string;
  reason?: string;
  rollbackReady: boolean;
  evaluationDigest?: string;
  digest: string;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function stdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

export function summarizeSamples(samples: EvalSample[]): EvalSummary {
  const found = samples.reduce((s, r) => s + r.found, 0);
  const bugs = samples.reduce((s, r) => s + r.bugs, 0);
  const findings = samples.reduce((s, r) => s + r.findings, 0);
  const alarms = samples.reduce((s, r) => s + r.alarms, 0);
  const recallPerRun = samples.map((r) => (r.bugs > 0 ? r.found / r.bugs : 0));
  return {
    recall: bugs > 0 ? found / bugs : 0,
    precision: findings > 0 ? found / findings : 0,
    alarms,
    meanTokens: mean(samples.map((r) => r.tokens)),
    meanVerifyMs: mean(samples.map((r) => r.verifyMs ?? 0)),
    recallStdDev: stdDev(recallPerRun),
    pairCount: samples.length,
  };
}

/**
 * Compare parent baseline and candidate runs with explicit noise estimation (B7),
 * regression-set enforcement, and separation of attempt flakiness from quality (B6).
 */
export function evaluatePromotionGate(
  base: EvalSample[],
  revised: EvalSample[],
  options: NoiseGateOptions = {},
): NoiseGateResult {
  const minPairs = options.minPairs ?? 3;
  const tokenMargin = options.tokenMargin ?? 1.1;
  const sigma = options.noiseSigmaMultiplier ?? 1;
  const regressedCaseIds = options.regressedCaseIds ?? [];
  const reasons: string[] = [];

  if (base.length < minPairs || revised.length < minPairs || base.length !== revised.length) {
    reasons.push(`need at least ${minPairs} paired runs (got ${base.length} vs ${revised.length})`);
  }

  const before = summarizeSamples(base);
  const after = summarizeSamples(revised);
  const recallDelta = after.recall - before.recall;
  const noiseThreshold = before.recallStdDev * sigma;
  const exceedsNoise = recallDelta > noiseThreshold;
  const regressionFree = regressedCaseIds.length === 0;
  const attemptLimitOk =
    options.attempts === undefined || options.maxAttempts === undefined
      ? true
      : options.attempts <= options.maxAttempts;

  if (recallDelta <= 0) reasons.push("recall did not improve");
  else if (!exceedsNoise) {
    reasons.push(
      `recall gain (${recallDelta.toFixed(4)}) did not exceed baseline noise (${noiseThreshold.toFixed(4)})`,
    );
  }
  if (after.precision < before.precision) reasons.push("precision decreased");
  if (after.alarms > before.alarms) reasons.push("clean-control false alarms increased");
  if (before.meanTokens > 0 && after.meanTokens > before.meanTokens * tokenMargin) {
    reasons.push(`mean tokens exceeded ${(tokenMargin * 100).toFixed(0)}% budget margin`);
  }
  if (base.length === revised.length && revised.some((r, i) => r.found < base[i].found)) {
    reasons.push("one or more paired runs regressed");
  }
  if (!regressionFree) reasons.push(`regression set failures: ${regressedCaseIds.join(", ")}`);

  const qualityPassed = reasons.length === 0;
  if (!attemptLimitOk) {
    reasons.push(`API attempts (${options.attempts}) exceeded limit (${options.maxAttempts})`);
  }

  return {
    before,
    after,
    recallDelta,
    noiseThreshold,
    exceedsNoise,
    qualityPassed,
    attemptLimitOk,
    regressionFree,
    regressedCaseIds: [...regressedCaseIds],
    ...(options.attempts !== undefined ? { attempts: options.attempts } : {}),
    // Quality gate alone decides eligibility for human review; retries are surfaced separately.
    recommendation: qualityPassed ? "human-review" : "retain-baseline",
    reasons,
  };
}

export class PromotionQueue {
  private readonly items = new Map<string, PromotionRequest>();

  constructor(initial: PromotionRequest[] = []) {
    for (const p of initial) this.items.set(p.promotionId, structuredClone(p));
  }

  submit(input: {
    experimentId: string;
    versionId: string;
    parentVersionId: string | null;
    specName: string;
    gate: NoiseGateResult;
    rollbackReady: boolean;
    evaluationDigest?: string;
    createdAt?: number;
  }): PromotionRequest {
    const createdAt = input.createdAt ?? Date.now();
    const digest = sha256Hex(
      JSON.stringify({
        v: input.versionId,
        e: input.experimentId,
        g: input.gate,
        report: input.evaluationDigest,
      }),
    );
    const promotionId = `pro_${digest.slice(0, 12)}`;
    const req: PromotionRequest = {
      promotionId,
      experimentId: input.experimentId,
      versionId: input.versionId,
      parentVersionId: input.parentVersionId,
      specName: input.specName,
      status: "pending",
      gate: structuredClone(input.gate),
      createdAt,
      rollbackReady: input.rollbackReady,
      evaluationDigest: input.evaluationDigest,
      digest,
    };
    this.items.set(promotionId, req);
    return structuredClone(req);
  }

  get(promotionId: string): PromotionRequest | undefined {
    const found = this.items.get(promotionId);
    return found ? structuredClone(found) : undefined;
  }

  list(status?: PromotionStatus): PromotionRequest[] {
    return [...this.items.values()]
      .filter((p) => !status || p.status === status)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((p) => structuredClone(p));
  }

  validateDecision(promotionId: string, decision: "approved" | "rejected"): PromotionRequest {
    const current = this.get(promotionId);
    if (!current) throw new Error(`Unknown promotion request: ${promotionId}`);
    if (current.status !== "pending") {
      throw new Error(`Promotion ${promotionId} already decided (${current.status})`);
    }
    if (decision === "approved" && !current.rollbackReady) {
      throw new Error(`Promotion ${promotionId} cannot be approved without rollback readiness`);
    }
    return current;
  }

  decide(
    promotionId: string,
    decision: "approved" | "rejected",
    decidedBy: string,
    reason?: string,
  ): PromotionRequest {
    const current = this.validateDecision(promotionId, decision);
    const updated: PromotionRequest = {
      ...current,
      status: decision,
      decidedAt: Date.now(),
      decidedBy,
      ...(reason ? { reason } : {}),
    };
    this.items.set(promotionId, updated);
    return structuredClone(updated);
  }
}
