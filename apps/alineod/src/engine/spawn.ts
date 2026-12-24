/**
 * `POST /runs/:runId/agents` — spawn a child under a parent agent.
 *
 * Async by design (Track A hardening, 2026-09-11): everything that's pure/synchronous (parent
 * validation, budget accounting, depth/spawnIndex, the `agent_spawned` row) happens before any
 * `await`, in the same tick as the request — so it can't race a concurrent spawn on the same
 * parent, and the child is visible in the projection immediately. The slow part — an optional
 * `waitFor` hold, then the actual `parent.spawn()` fork — runs in the background; the route
 * returns 202 with the child's `agentId` and lets the caller poll for the real state.
 *
 * Budgets are checked in two places. Here, in the synchronous prefix: a `budget` in the request
 * can only lower what the parent has left, never raise it (`clampBudget`), and every new agent
 * counts against the `maxAgents` cap of each ancestor, so sibling branches share one count
 * (`assertAncestorCaps`). Then the SDK: `Alineo.prototype.spawn()` still throws when
 * `spawnDepth` is exhausted, and alineod turns that throw into `budget_denied`.
 *
 * The synchronous prefix above lets two children of the same parent be accepted in the same
 * tick — but the fork itself (`parent.spawn()`) is queued per parent (`snapshot-group.ts`), never
 * run concurrently against one live sandbox: see opensandbox-group/OpenSandbox#1831.
 */
import { narrowPermissions, type Alineo } from "alineo";
import type { SpawnAgentBody } from "../schema";
import { newAgentId } from "../ids";
import { get, register, type EngineAgent } from "./registry";
import { HostAgent, isHost, loopFor } from "./host";
import { inSandboxQueue, sharedSnapshot } from "./snapshot-group";
import { holdSnapshot, releaseSnapshot } from "./snapshot-release";
import { sharingProblem } from "./sharing";
import { emit } from "./emit";
import { setState } from "./stream";
import { registerNotify, promptWithInbox } from "./notify";
import { isNotRunningError, waitUntilNotPaused } from "./hold";
import { AdmissionTimeoutError, withAdmission } from "./admission";
import { providerOf, errorFields, errorMessage, sleep } from "../util";
import {
  normalizeWait,
  validateWait,
  waitForRegime,
  type NormalizedWait,
  type WaitOutcome,
} from "./waitfor";
import { withAgentIdentity } from "./agent-token";
import { writeSpecFile } from "./specfile";
import { injectInputs } from "./inputs";
import {
  getAgentRow,
  getRun,
  childCount,
  hasPausedAncestor,
  ancestry,
  descendantCount,
  type AgentRow,
} from "../state/projection";
import { pauseAgent } from "./pause";
import { findIdempotent, recordIdempotent } from "../state/db";
import { HttpError } from "./errors";

export interface SpawnResult {
  agentId: string;
  state: string;
}

/**
 * The budget a spawn may use: what the parent has left, lowered by the request's own value.
 *
 * A request can only lower a budget. Before this, `body.budget` replaced the parent's value
 * outright, so any caller of `POST /runs/:id/agents` could give a child more depth or more
 * descendants than its parent was allowed. With no parent value there is nothing to bound.
 */
function clampBudget(
  parentValue: number | null,
  requested: number | undefined,
): number | undefined {
  if (requested === undefined) return parentValue ?? undefined;
  if (parentValue === null) return requested;
  return Math.min(parentValue, requested);
}

/**
 * Refuse a spawn that would put more agents under any ancestor than its `maxAgents` cap allows.
 *
 * Each agent row holds the cap it was given. The count is taken from the spawn tree itself,
 * which already holds every child accepted so far in this tick, so two siblings spawned in
 * parallel share one count. Before this, only the lineage's own counter was checked, and a parent
 * could create any number of children that each got `cap - 1`.
 */
function assertAncestorCaps(parentAgentId: string): void {
  for (const row of ancestry(parentAgentId)) {
    if (row.max_agents_budget === null) continue;
    const below = descendantCount(row.agent_id);
    if (below + 1 > row.max_agents_budget) {
      throw new HttpError(
        409,
        `limit reached: agent ${row.agent_id} allows ${row.max_agents_budget} agents below it, and ${below} already exist.`,
        "LIMIT_EXCEEDED",
      );
    }
  }
}

/**
 * The child spec with its permissions narrowed by the parent's (`narrowPermissions`): the child
 * keeps its own policy and inherits the parent's as stricter layers it cannot drop.
 */
function narrowedSpec(
  parentSpecJson: string,
  spec: SpawnAgentBody["spec"],
): SpawnAgentBody["spec"] {
  type Permissions = Parameters<typeof narrowPermissions>[0];
  const parent = JSON.parse(parentSpecJson) as { permissions?: Permissions };
  const permissions = narrowPermissions(parent.permissions, spec.permissions as Permissions);
  if (permissions === undefined) {
    const { permissions: _dropped, ...rest } = spec;
    return rest as SpawnAgentBody["spec"];
  }
  return { ...spec, permissions } as SpawnAgentBody["spec"];
}

/**
 * The owner of the sandbox a `sandbox: "parent"` child joins. Throws when it may not join: the run
 * did not allow sharing, a loop runs in a sandbox, or the child asks for something the parent's
 * sandbox does not have.
 */
function sharedSandboxOwner(runId: string, parent: AgentRow, body: SpawnAgentBody): string {
  const refuseShare = (why: string): never => {
    throw new HttpError(409, `cannot share the parent's sandbox: ${why}`, "INVALID_ARGUMENT");
  };
  if (getRun(runId)?.allow_shared_sandbox !== 1) {
    refuseShare("the run was not created with allowSharedSandbox");
  }
  if (parent.loop !== "host" || loopFor(body.spec) !== "host") {
    refuseShare(
      "both agents must run their loop in alineod (ALINEOD_LOOP=host, harness pi or claude-code)",
    );
  }
  // Each agent's waited results are written to the same paths, so members would overwrite them.
  if (body.waitFor !== undefined) refuseShare("it cannot be combined with waitFor");
  const problem = sharingProblem(JSON.parse(parent.spec_json), body.spec);
  if (problem) refuseShare(problem);
  return parent.sandbox_owner ?? parent.agent_id;
}

<<<<<<< HEAD
/**
 * The key as stored, scoped by the parent. Otherwise a key that one agent chose would return an
 * agent that another one spawned, and so tell it that agent's id. An agent id holds no colon.
 */
function scopedKey(body: SpawnAgentBody): string {
  return `${body.parentAgentId}:${body.idempotencyKey ?? ""}`;
=======
/** True when a permission policy, or any layer of it, holds a rule with a `limit`. */
function hasRateLimit(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasRateLimit);
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.action === "rate_limit" || record.limit !== undefined) return true;
  return Object.values(record).some(hasRateLimit);
>>>>>>> 649405ac (fix(alineod): refuse to spawn a child under a rate_limit permission rule)
}

/** `actor`: who asked, through the operator API. `null` for an agent's own spawn. */
export function spawnAgent(
  runId: string,
  body: SpawnAgentBody,
  actor: string | null = null,
): SpawnResult {
  const parentRow = getAgentRow(body.parentAgentId);
  if (!parentRow || parentRow.run_id !== runId) {
    throw new HttpError(404, `no agent ${body.parentAgentId} in run ${runId}`, "AGENT_NOT_FOUND");
  }
  if (!get(body.parentAgentId)) {
    throw new HttpError(
      409,
      `agent ${body.parentAgentId} is not live (cannot spawn from it)`,
      "AGENT_NOT_LIVE",
    );
  }
  const wait = normalizeWait(body.waitFor);
  if (wait) {
    const problem = validateWait(wait);
    if (problem) throw new HttpError(400, problem, "INVALID_ARGUMENT");
    for (const depId of wait.agents) {
      const depRow = getAgentRow(depId);
      if (!depRow || depRow.run_id !== runId) {
        throw new HttpError(400, `waitFor references unknown agent ${depId}`, "INVALID_ARGUMENT");
      }
    }
  }

  for (const id of body.notifyOn ?? []) {
    const row = getAgentRow(id);
    if (!row || row.run_id !== runId)
      throw new HttpError(400, `notifyOn references unknown agent ${id}`, "INVALID_ARGUMENT");
  }

  // Recorded narrowed, so a resumed or rehydrated child gets its parent's layers back too.
  const requestedPermissions = body.spec.permissions ?? null;
  body = { ...body, spec: narrowedSpec(parentRow.spec_json, body.spec) };
  const effectivePermissions = body.spec.permissions ?? null;
  // Each agent's gate counts a rate-limited rule on its own, in memory. A child would start with a
  // full allowance, so spawning children would raise the limit. Refuse until one count is shared.
  if (hasRateLimit(effectivePermissions)) {
    throw new HttpError(
      400,
      "this agent has a rate_limit permission rule, and a child would get a new allowance of its own. Spawn is refused under such a rule.",
      "INVALID_ARGUMENT",
    );
  }
  const narrowed = JSON.stringify(requestedPermissions) !== JSON.stringify(effectivePermissions);

  // D-f: a client-supplied idempotency key lets a retried POST (e.g. after the response was
  // lost) return the original spawn instead of creating a second child.
  if (body.idempotencyKey) {
    const existing = findIdempotent(runId, scopedKey(body));
    if (existing) {
      const row = getAgentRow(existing);
      return { agentId: existing, state: row?.state ?? "provisioning" };
    }
  }

  const sandboxOwner =
    body.sandbox === "parent" ? sharedSandboxOwner(runId, parentRow, body) : undefined;

  const hasWaitFor = wait !== null;
  const childId = newAgentId();
  const specName = (body.spec.name as string | undefined) ?? "agent";

  // alineod-owned budget accounting (see db.ts). The value passed to parent.spawn() is "the
  // parent's remaining budget"; the SDK writes `value - 1` into the child's env and refuses at
  // <= 0.
  const spawnBudget = clampBudget(parentRow.spawn_budget, body.budget?.spawnDepth);
  const maxAgentsBudget = clampBudget(parentRow.max_agents_budget, body.budget?.maxAgents);
  assertAncestorCaps(body.parentAgentId);

  // Synchronous prefix ends here — depth/spawnIndex/budgets are all read-then-written in this
  // one tick, so two concurrent spawns under the same parent can't compute the same spawnIndex.
  emit(runId, childId, "agent.spawned", {
    parentAgentId: body.parentAgentId,
    runId,
    specName,
    specJson: JSON.stringify(body.spec),
    depth: parentRow.depth + 1,
    spawnIndex: childCount(body.parentAgentId),
    sandboxId: null,
    loop: loopFor(body.spec),
    ...(sandboxOwner !== undefined ? { sandboxOwner } : {}),
    spawnBudget: spawnBudget !== undefined ? spawnBudget - 1 : null,
    maxAgentsBudget: maxAgentsBudget !== undefined ? maxAgentsBudget - 1 : null,
    // Persisted so rehydrate() can retry this spawn if alineod crashes before it forks —
    // otherwise a still-pending waitFor hold only ever lived in this process's memory.
    waitFor: wait,
    prompt: body.prompt ?? null,
    ...(actor !== null ? { actor } : {}),
  });
  if (narrowed) {
    emit(runId, childId, "agent.policy_narrowed", {
      parentAgentId: body.parentAgentId,
      requested: requestedPermissions,
      effective: effectivePermissions,
    });
  }
  if (hasWaitFor) {
    emit(runId, childId, "agent.state_changed", {
      from: "provisioning",
      to: "spawning",
      reason: "waitFor",
    });
  }
  if (body.idempotencyKey) recordIdempotent(runId, scopedKey(body), childId);
  if (body.notifyOn && body.notifyOn.length > 0) registerNotify(runId, childId, body.notifyOn);

  void provisionChild(runId, childId, body.parentAgentId, spawnBudget, maxAgentsBudget, body, wait);

  return { agentId: childId, state: hasWaitFor ? "spawning" : "provisioning" };
}

/**
 * The slow half of a spawn: optional `waitFor` hold, then the actual `parent.spawn()` fork.
 * Exported so `rehydrate()` can re-run it verbatim for an agent that was still stuck here
 * (no sandbox yet) when alineod crashed — see db.ts's `wait_for`/`prompt` columns.
 */
export async function provisionChild(
  runId: string,
  childId: string,
  parentAgentId: string,
  spawnBudget: number | undefined,
  maxAgentsBudget: number | undefined,
  body: SpawnAgentBody,
  wait: NormalizedWait | null,
): Promise<void> {
  try {
    let waited: WaitOutcome | null = null;
    if (wait) {
      waited = await waitForRegime(runId, childId, wait);
      if (isCancelled(childId)) return; // stopped while it waited — leave its ended state alone
      emit(runId, childId, "wait.resolved", {
        mode: wait.mode,
        outcome: waited.outcome,
        selected: waited.selected,
        settled: waited.settled,
        pending: waited.pending,
      });
      if (waited.outcome === "depfail" || waited.outcome === "deadline") {
        const error =
          waited.outcome === "depfail"
            ? `dep-failed: ${waited.failed.join(", ") || "quorum unreachable"}`
            : `wait-deadline: still waiting on ${waited.pending.join(", ")}`;
        emit(runId, childId, "agent.ended", {
          outcome: "failed",
          endedAt: Date.now(),
          error,
        });
        return;
      }
      emit(runId, childId, "agent.state_changed", {
        from: "spawning",
        to: "provisioning",
        reason: "deps-settled",
      });
    }

    // The file holds the child's agent token: the spec the SDK reads is the only way into its env.
    const specPath = writeSpecFile(childId, withAgentIdentity(body.spec, runId, childId));

    const child = await forkFromParent(runId, childId, parentAgentId, specPath, body.spec, {
      spawnDepth: spawnBudget,
      maxAgents: maxAgentsBudget,
    });
    if (!child) return; // stopped while it waited for its parent or a slot

    if (isCancelled(childId)) {
      // Stopped while the fork was in flight — nothing else will ever close this sandbox.
      try {
        await child.close();
      } catch {
        /* ignore */
      }
      emit(runId, childId, "agent.released", {
        reason: "stopped-before-provisioned",
      });
      return;
    }

    register(childId, child);
    // A loop in alineod whose parent had no sandbox has none yet either: it is made at the first
    // tool call, and recorded then.
    if (child.sandboxId !== null) {
      emit(runId, childId, "agent.provisioned", {
        sandboxId: child.sandboxId,
        provider: providerOf(child),
      });
    }

    if (wait && waited) await injectInputs(child, wait, waited);

    // A subtree pause reached this child before it existed (an ancestor above its direct parent is
    // paused — a paused direct parent would have held the fork above). Join the pause now, and
    // leave the first prompt for resumeAgent() to start. If the pause itself fails, run normally.
    if (hasPausedAncestor(childId)) {
      try {
        await pauseAgent(childId, { pausedBy: "cascade" });
        return;
      } catch {
        /* couldn't pause — fall through and start the prompt */
      }
    }
    if (body.prompt) promptWithInbox(childId, body.prompt);
  } catch (err) {
    if (isCancelled(childId)) return; // already ended (stopped) — don't overwrite `aborted`
    if (err instanceof AdmissionTimeoutError) {
      emit(runId, childId, "agent.ended", {
        outcome: "admission_timeout",
        endedAt: Date.now(),
        error: err.message,
      });
      return;
    }
    const message = errorMessage(err);
    let outcome = "failed";
    // Only the SDK's own refusal (`Alineo.spawn() refused: ...`) is a budget denial. A looser match
    // on "refused" also caught `connect ECONNREFUSED`, so a daemon that could not reach
    // OpenSandbox was blamed on the budget.
    if (/^Alineo\.spawn\(\) refused/.test(message)) {
      const dimension = /max-agents/i.test(message) ? "maxAgents" : "spawnDepth";
      emit(runId, parentAgentId, "budget.denied", { dimension, remaining: 0 });
      outcome = "budget-exceeded";
    }
    emit(runId, childId, "agent.ended", {
      outcome,
      endedAt: Date.now(),
      ...errorFields(err),
    });
  }
}

/** A spawn is cancelled once its agent has ended — i.e. it was stopped before it forked (B9). */
function isCancelled(childId: string): boolean {
  return getAgentRow(childId)?.ended_at != null;
}

/** Retries of a fork OpenSandbox refused as "not running" while the projection says it's running. */
const MAX_NOT_RUNNING_RETRIES = 10;

/**
 * `parent.spawn()`, waiting out any pause on the parent. OpenSandbox won't fork a paused sandbox
 * (hold.ts), so:
 *
 * - parent already paused → the child goes to `spawning` (`reason: "parent-paused"`) and waits
 *   for the resume, then back to `provisioning` (`"parent-resumed"`) once it forks;
 * - parent paused while the fork request is in flight → the refusal is retried the same way
 *   instead of failing the child;
 * - parent stopped while the child waits → "no longer live", same as today.
 *
 * Children that wait for the same parent share one snapshot of it (`snapshot-group.ts`).
 */
async function forkFromParent(
  runId: string,
  childId: string,
  parentAgentId: string,
  specPath: string,
  spec: SpawnAgentBody["spec"],
  opts: { spawnDepth: number | undefined; maxAgents: number | undefined },
): Promise<EngineAgent | null> {
  let held = false;
  for (let retries = 0; ;) {
    if (isCancelled(childId)) return null;
    if (getAgentRow(parentAgentId)?.state === "paused") {
      held = true;
      setState(childId, "spawning", "parent-paused");
      await waitUntilNotPaused(runId, parentAgentId);
    }
    if (isCancelled(childId)) return null;

    const parent = get(parentAgentId);
    if (!parent) throw new Error(`parent ${parentAgentId} is no longer live`);

    try {
      const child = await spawnFrom(parent, runId, childId, specPath, spec, opts);
      if (held) setState(childId, "provisioning", "parent-resumed");
      return child;
    } catch (err) {
      if (!isNotRunningError(err)) throw err;
      // Paused in the projection → loop back into the hold. Otherwise the sandbox isn't running
      // for some reason alineod doesn't know about: retry a few times, then fail the child.
      if (getAgentRow(parentAgentId)?.state !== "paused") {
        if (++retries > MAX_NOT_RUNNING_RETRIES) throw err;
        await sleep(3000);
      }
    }
  }
}

/**
 * Make the child from its parent. A child whose loop runs in alineod forks the parent's sandbox if
 * the parent has one, and otherwise starts with none. Any other child needs the parent's sandbox,
 * so a parent whose loop runs in alineod makes one now if it has none.
 *
 * `null` when the child was stopped before there was anything to start.
 */
async function spawnFrom(
  parent: EngineAgent,
  runId: string,
  childId: string,
  specPath: string,
  spec: SpawnAgentBody["spec"],
  opts: { spawnDepth: number | undefined; maxAgents: number | undefined },
): Promise<EngineAgent | null> {
  const inHost = getAgentRow(childId)?.loop === "host";
  const o = {
    agentId: childId,
    runId,
    spec: withAgentIdentity(spec, runId, childId),
    spawnDepth: opts.spawnDepth,
    maxAgents: opts.maxAgents,
  };
  const sandboxOwner = getAgentRow(childId)?.sandbox_owner;
  if (sandboxOwner) return HostAgent.share({ ...o, sandboxOwner });

  let source: Alineo | undefined;
  if (!isHost(parent)) source = parent;
  else source = inHost ? parent.current() : await parent.ensure();
  if (!source) return HostAgent.spawnEmpty(o);

  const from = source;
  const make = (snapshotId?: string): Promise<EngineAgent> =>
    inHost
      ? HostAgent.fork(from, specPath, o, snapshotId)
      : from.spawn(specPath, { ...opts, snapshotId });
  const start = (snapshotId?: string): Promise<EngineAgent | null> =>
    withAdmission(runId, childId, async () => {
      if (isCancelled(childId)) return null;
      // The snapshot outlives the parent, so a parent stopped since then must be checked for.
      const parentId = getAgentRow(childId)?.parent_agent_id;
      if (!parentId || !get(parentId)) throw new Error(`parent ${parentId} is no longer live`);
      return make(snapshotId);
    });

  // The SDK refuses a spawn with no budget left before it forks, so it costs no snapshot.
  if (!((opts.spawnDepth ?? 0) > 0) || (opts.maxAgents ?? 1) <= 0) return make();
  // Volumes are not in a snapshot: each child's files are copied from the live parent, so these
  // forks stay one at a time.
  if (from.volumes) return inSandboxQueue(from.sandboxId, () => start());

  const snapshotId = await sharedSnapshot(from, { runId, childId }, isCancelled);
  if (snapshotId === null) return null;
  try {
    const child = await start(snapshotId);
    // A started child keeps the snapshot until it closes. One that did not start frees its share now.
    if (child) holdSnapshot(childId, snapshotId);
    else await releaseSnapshot(snapshotId);
    return child;
  } catch (err) {
    await releaseSnapshot(snapshotId);
    throw err;
  }
}
