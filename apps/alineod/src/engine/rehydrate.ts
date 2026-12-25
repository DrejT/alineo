/**
 * Crash-only recovery (research/daemon.md §3). On boot:
 *
 *   1. rebuild the `agents` / `handles` projections from the ledger.
 *   2. Pass 1 — every live agent that already has a sandbox, PLUS every finished agent whose
 *      sandbox is still open (`reconnectableTerminalAgents()` — a `done`/`failed` turn does not
 *      close the sandbox, so it stays promptable / usable as a spawn parent, and a fresh
 *      process needs its own connection object for that to keep working post-restart):
 *      `Alineo.reattach()` (preserves the bridge, see D-a), falling back to `Alineo.resume()`
 *      (restarts it) if that fails. An agent that was mid-turn at crash time gets a background
 *      catch-up poll (`catchUpTurn`) either way, so its handle still settles — once Pi finishes
 *      if the bridge was preserved, at once if it had to be restarted (the turn died with it).
 *      Otherwise the projection would say "running" forever.
 *   3. Pass 2 — every live agent still stuck *before* its fork (no sandbox yet: a child
 *      queued behind `waitFor`, or a root still inside `Alineo.start()`): retry the spawn
 *      from what was persisted in its `agent_spawned` event (`wait_for`/`prompt` in db.ts —
 *      before this existed, that intent only ever lived in the dead process's closure, so
 *      it was unconditionally marked "lost"). Only possible if the parent came back in pass
 *      1 (or is itself a retried root); anything else really is unrecoverable.
 */
import { isSandboxGone } from "alineo";
import {
  rebuild,
  liveAgents,
  reconnectableTerminalAgents,
  agentsWithPendingInbox,
  getRun,
  getAgentRow,
  abortedNotEnded,
  abortedWithOpenSandbox,
  getHandle,
  lastPrompted,
  type AgentRow,
} from "../state/projection";
import { register, get } from "./registry";
import { sdkReattach, sdkResume } from "./sdk";
import { HostAgent, isHost, loopOf, sweepSessions } from "./host";
import { withAgentIdentity } from "./agent-token";
import { emit } from "./emit";
import { closeQuiescentRuns } from "./lifecycle";
import { catchUpTurn } from "./stream";
import { provisionRoot } from "./runs";
import { provisionChild } from "./spawn";
import { recordIfReplaced } from "./restored";
import { deliverPending, forgetClaims, promptWithInbox } from "./notify";
import { evaluateWait, parseStoredWait } from "./waitfor";
import { injectInputs } from "./inputs";
import type { CreateRunBody, SpawnAgentBody } from "../schema";
import { getLogger } from "@alineo-labs/logger";
import { clearPendingCommands, db } from "../state/db";
import { providerFromConfig } from "@alineo-labs/sandbox";
import { loadProjectConfig } from "@alineo-labs/config-shared";
import { closeSandbox, orphansOf } from "../ops/leaks";
import { errorMessage, mapLimit } from "../util";
import { REATTACH_RETRY_DELAY_MS, REHYDRATE_CONCURRENCY } from "../../config";

const log = getLogger("alineod");

/** How many times a live agent is reconnected again after a failure that may pass, and the longest wait. */
const RECONNECT_ATTEMPTS = 8;
const RECONNECT_MAX_DELAY_MS = 60_000;

/** What `rehydrate` may be given instead of its defaults. Tests pass a fake closer. */
export interface RehydrateDeps {
  /** Close a sandbox by id. One that is already gone counts as closed. */
  closeSandboxById?: (sandboxId: string) => Promise<void>;
  /** Every sandbox the provider has, with its metadata. Tests pass a fake list. */
  listSandboxes?: () => Promise<{ id: string; metadata?: Record<string, string> }[]>;
}

export async function rehydrate(deps: RehydrateDeps = {}): Promise<void> {
  forgetClaims();
  clearPendingCommands();
  rebuild();
  endInterruptedStops();
  const close =
    deps.closeSandboxById ?? ((id) => closeSandbox(providerFromConfig(loadProjectConfig()), id));
  await closeOrphanSandboxes(
    deps.listSandboxes ?? (() => providerFromConfig(loadProjectConfig()).listSandboxes()),
    close,
  );
  await sweepSessions();
  await reconnectAgents();
  // After the agents are back: a run that went quiescent just before the crash has no event left to close it.
  closeQuiescentRuns();
  await releaseAbandonedSandboxes(close);
}

/**
 * Close the sandboxes that a crash left with no agent to own them: one made just before
 * `agent.provisioned` was recorded, or the one that was building a setup snapshot. Runs first,
 * before this process makes any sandbox. When the provider cannot be listed (OpenSandbox is not up
 * yet after a reboot) the sweep is skipped, and the next boot tries again.
 */
async function closeOrphanSandboxes(
  list: NonNullable<RehydrateDeps["listSandboxes"]>,
  close: (sandboxId: string) => Promise<void>,
): Promise<void> {
  let orphans: string[];
  try {
    // A provider that does not answer must not hold up the start.
    const listed = await Promise.race([
      list(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("listing sandboxes timed out")),
          ORPHAN_LIST_TIMEOUT_MS,
        ).unref(),
      ),
    ]);
    orphans = orphansOf(db, listed).slice(0, ABANDONED_PER_BOOT);
  } catch (err) {
    log.warn("could not list sandboxes to look for orphans", { error: errorMessage(err) });
    return;
  }
  if (orphans.length === 0) return;
  await mapLimit(orphans, REHYDRATE_CONCURRENCY, async (id) => {
    try {
      await close(id);
      log.info("closed a sandbox that no agent names", { sandboxId: id });
    } catch (err) {
      log.warn("could not close an orphan sandbox", { sandboxId: id, error: errorMessage(err) });
    }
  });
}

/**
 * Finish a stop that the crash cut short. `stopAgent` writes `aborted` before it closes the sandbox
 * and `agent.ended` after, so an agent can be left `aborted` with no outcome. Nothing reconnects it,
 * its waiters would hang, and the sweep below skips it. Ending it as `aborted` is what the stop was
 * about to do, and the sweep then closes its sandbox.
 */
function endInterruptedStops(): void {
  for (const a of abortedNotEnded()) {
    emit(a.run_id, a.agent_id, "agent.ended", { outcome: "aborted", endedAt: Date.now() });
    log.info("finished a stop that the crash cut short", { agentId: a.agent_id });
  }
}

/** At most this many per boot, so a long history of aborted agents does not hold up the start. */
const ABANDONED_PER_BOOT = 500;
const ORPHAN_LIST_TIMEOUT_MS = 15_000;

/**
 * Close the sandbox of an aborted agent that was never released. `DELETE /runs/:id` ends every
 * member as `aborted` before it closes any sandbox, and boot never reconnects an aborted agent, so
 * a crash in between would leave those sandboxes running with nothing to close them. Records
 * `agent.released` only when the close worked, so a failure is tried again at the next boot.
 */
async function releaseAbandonedSandboxes(
  close: (sandboxId: string) => Promise<void>,
): Promise<void> {
  const pending = abortedWithOpenSandbox().slice(0, ABANDONED_PER_BOOT);
  if (pending.length === 0) return;
  await mapLimit(pending, REHYDRATE_CONCURRENCY, async (a) => {
    try {
      await close(a.sandbox_id!);
      emit(a.run_id, a.agent_id, "agent.released", { reason: "boot-sweep" });
    } catch (err) {
      log.warn("could not close the sandbox of an aborted agent", {
        agentId: a.agent_id,
        sandboxId: a.sandbox_id,
        error: errorMessage(err),
      });
    }
  });
  log.info("checked the sandboxes of aborted agents", { count: pending.length });
}

async function reconnectAgents(): Promise<void> {
  const live = liveAgents();
  const finished = reconnectableTerminalAgents();
  if (live.length === 0 && finished.length === 0) return;

  // A loop in alineod may have no sandbox and still be past its start: it makes one at a tool call.
  const started = (a: AgentRow) =>
    a.sandbox_id !== null ||
    (loopOf(a) === "host" && a.state !== "provisioning" && a.state !== "spawning");
  const withSandbox = live.filter(started);
  const preFork = live.filter((a) => !started(a)).sort((a, b) => a.depth - b.depth);

  // A pre-fork agent's parent may have already finished its OWN turn by crash time (a terminal
  // outcome, e.g. "done") while its sandbox is still sitting there, needed as pass 2's fork
  // source — `finished` already covers exactly that case, so no separate lookup is needed here.
  const reattachSet = new Map(withSandbox.map((a) => [a.agent_id, a]));
  for (const a of finished) reattachSet.set(a.agent_id, a);

  log.info("rehydrating", {
    live: live.length,
    finishedButOpen: finished.length,
    toReconnect: reattachSet.size,
    preFork: preFork.length,
  });

  // Pass 1 — awaited: fast (~100-200ms each, verified live) unless a reattach needs its one retry
  // (REATTACH_RETRY_DELAY_MS, only on a failed first attempt), and pass 2 needs these parents
  // registered before it can retry a spawn under them. A restore onto a new container is slower
  // (seconds, plus a setup rebuild per spec on a new machine), so agents are brought back in
  // bounded parallel waves, not one after another (durability-roadmap M4, 4.3). Each agent's
  // recovery is independent of the others', so the order inside a wave does not matter.
  for (const wave of restoreWaves([...reattachSet.values()], REHYDRATE_CONCURRENCY)) {
    await mapLimit(wave, REHYDRATE_CONCURRENCY, reattachOne);
  }

  // Pass 2 — fire-and-backgrounded, same as a fresh spawn: the slow part (an optional waitFor
  // hold, then the fork) shouldn't block the daemon from coming back up and serving requests.
  for (const a of preFork) void retryProvision(a);

  // Notifications that were queued but not yet delivered when the previous process died.
  for (const id of agentsWithPendingInbox()) void deliverPending(id);
}

/** The setup identity two agents share when they are built from the same spec. */
function specKey(a: AgentRow): string {
  try {
    const name = (JSON.parse(a.spec_json) as { name?: unknown }).name;
    if (typeof name === "string" && name !== "") return name;
  } catch {
    /* a spec that does not parse is its own group below */
  }
  return a.agent_id;
}

/**
 * The order agents are reconnected in, as waves that run one after another. Inside a wave they run
 * in parallel, up to the concurrency limit.
 *
 * With a limit of 1 this is one wave in the given order: exactly the old serial behavior.
 *
 * With more, the first agent of each spec goes in the first wave and the rest in the second. On a
 * new machine no container exists and no setup snapshot either, so the first restore for a spec
 * installs the harness and saves the snapshot (about 90 s). Starting every agent of that spec at
 * once would repeat the install for each of them. After the first wave the snapshot is there and
 * the rest start from it in seconds.
 */
export function restoreWaves(agents: readonly AgentRow[], concurrency: number): AgentRow[][] {
  if (concurrency <= 1 || agents.length <= 1) return agents.length > 0 ? [[...agents]] : [];
  const seen = new Set<string>();
  const leaders: AgentRow[] = [];
  const followers: AgentRow[] = [];
  for (const a of agents) {
    const key = specKey(a);
    if (seen.has(key)) {
      followers.push(a);
    } else {
      seen.add(key);
      leaders.push(a);
    }
  }
  return followers.length > 0 ? [leaders, followers] : [leaders];
}

/**
 * Start the prompt of an agent that was provisioned, but whose first turn never began: alineod
 * died after `agent.provisioned` and before the prompt reached the harness. The agent sits in
 * `provisioning` with a sandbox, a stored prompt and no `agent.prompted` event, and nothing else
 * would ever start it, so every waiter on it would hang. A follow-up prompt, which is not stored,
 * is not covered.
 */
async function startUnstartedPrompt(a: AgentRow): Promise<void> {
  if (a.ended_at !== null || a.prompt === null) return;
  if (a.state !== "provisioning" && a.state !== "spawning") return;
  if (lastPrompted(a.agent_id) !== null || getHandle(a.agent_id)?.state === "settled") return;
  // The crash may have come while the `waitFor` inputs were being written, so the prompt would find
  // none. Writing them again is safe: the files are overwritten with the same content.
  const agent = get(a.agent_id);
  const wait = parseStoredWait(a.wait_for);
  const waited = wait ? evaluateWait(wait) : null;
  if (agent && !isHost(agent) && wait && waited) {
    try {
      await injectInputs(agent, wait, waited);
    } catch (err) {
      log.warn("could not write the waitFor inputs again", {
        agentId: a.agent_id,
        error: errorMessage(err),
      });
    }
  }
  log.info("starting the prompt that never began", { agentId: a.agent_id });
  promptWithInbox(a.agent_id, a.prompt);
}

/**
 * A live agent is lost only when its sandbox is gone for good. Anything else (OpenSandbox not up
 * yet after a reboot, a network fault) may clear, and `lost` is never retried: the agent's
 * conversation would be deleted at the next boot. So try again later, a bounded number of times.
 * True when a retry was scheduled.
 */
function scheduleReconnect(a: AgentRow, err: unknown, attempt: number): boolean {
  if (a.ended_at !== null || isSandboxGone(err) || attempt >= RECONNECT_ATTEMPTS) return false;
  const delay = Math.min(REATTACH_RETRY_DELAY_MS * 5 * 2 ** attempt, RECONNECT_MAX_DELAY_MS);
  log.warn("could not reconnect; trying again", {
    agentId: a.agent_id,
    attempt: attempt + 1,
    inMs: delay,
    error: errorMessage(err),
  });
  setTimeout(() => {
    const row = getAgentRow(a.agent_id);
    if (!row || row.ended_at !== null || get(a.agent_id)) return; // stopped or reconnected meanwhile
    void reattachOne(row, attempt + 1);
  }, delay).unref();
  return true;
}

async function reattachOne(a: AgentRow, attempt = 0): Promise<void> {
  if (loopOf(a) === "host") {
    reattachHost(a);
    // Its first prompt may never have begun, as for the other loop (it has a sandbox here).
    if (a.state !== "running") void startUnstartedPrompt(a);
    return;
  }
  const spec = JSON.parse(a.spec_json) as Record<string, unknown>;
  const opts = { spec, runId: a.run_id, agentId: a.agent_id };
  const wasRunning = a.state === "running";

  if (a.state === "paused") {
    await reattachPaused(a, opts, attempt);
    return;
  }

  try {
    const agent = await reattachWithRetry(a.sandbox_id!, opts);
    register(a.agent_id, agent);
    // durability-roadmap M3, 3.4 (bug found live on my-vps, 2026-10-04: a real container
    // deletion restored successfully through THIS branch, not just the resume() branch below
    // -- 3.3 added the same restore-from-checkpoint fallback to Alineo.reattach() too, and the
    // first version of this fix only checked for it after resume(), leaving reattach's own
    // restored agents with a stale persisted sandbox_id forever). Same check, same fix, both
    // branches -- see recordIfReplaced's own comment.
    await recordIfReplaced(a, a.sandbox_id!, agent);
    if (wasRunning) {
      emit(a.run_id, a.agent_id, "agent.turn_interrupted", {});
      void catchUpTurn(a.run_id, a.agent_id);
    } else {
      void startUnstartedPrompt(a);
    }
    return;
  } catch (reattachErr) {
    log.warn("reattach failed (after retry) — falling back to resume", {
      agentId: a.agent_id,
      error: errorMessage(reattachErr),
    });
  }

  try {
    const agent = await sdkResume(a.sandbox_id!, opts);
    register(a.agent_id, agent);
    await recordIfReplaced(a, a.sandbox_id!, agent);
    // The turn that was running died with the old bridge process, and nothing is following it:
    // catch-up sees the new (idle) bridge, records whatever text survived, and settles the handle.
    if (wasRunning) {
      emit(a.run_id, a.agent_id, "agent.turn_interrupted", {});
      void catchUpTurn(a.run_id, a.agent_id);
    } else {
      void startUnstartedPrompt(a);
    }
  } catch (err) {
    const message = errorMessage(err);
    // A live agent is lost only when its sandbox is gone for good. Anything else (OpenSandbox not
    // up yet after a reboot, a network fault) may clear, and `lost` is never retried: the agent's
    // conversation would be deleted at the next boot. So try again, a bounded number of times.
    if (scheduleReconnect(a, err, attempt)) return;
    // An agent that had already ended (this is the "finished-but-open" reconnect case, not the
    // live one) keeps its real outcome — a failed reconnect only means it can't be prompted or
    // spawned-from again THIS boot, not that its already-recorded, already-settled turn is now
    // "lost". Only a still-live agent's outcome is genuinely unknown and worth overwriting.
    if (a.ended_at === null) {
      emit(a.run_id, a.agent_id, "agent.ended", {
        outcome: "lost",
        endedAt: Date.now(),
        error: message,
      });
      log.warn("lost", { agentId: a.agent_id, error: message });
    } else if (isSandboxGone(err)) {
      // Not "unreachable this boot" but gone for good (deleted, reaped, or lost with its host).
      // Record the release so the agent stops claiming to be promptable, and so no later boot
      // tries to reconnect it again. The outcome still stands.
      emit(a.run_id, a.agent_id, "agent.released", {
        reason: "sandbox-missing",
      });
      log.warn("sandbox gone — released; its recorded outcome stands", {
        agentId: a.agent_id,
        sandboxId: a.sandbox_id,
        outcome: a.outcome,
      });
    } else {
      log.warn("unreachable — its recorded outcome stands", {
        agentId: a.agent_id,
        sandboxId: a.sandbox_id,
        error: message,
        outcome: a.outcome,
      });
    }
  }
}

/**
 * An agent whose loop runs in alineod. Its conversation is in alineod's own store, so nothing is
 * reached over the network here: the sandbox, if it has one, is reconnected at its next tool call
 * (and replaced if it is gone). A turn that was running reads on under its recorded name.
 */
function reattachHost(a: AgentRow): void {
  try {
    const spec = JSON.parse(a.spec_json) as Record<string, unknown>;
    const agent = new HostAgent({
      agentId: a.agent_id,
      runId: a.run_id,
      spec: withAgentIdentity(spec, a.run_id, a.agent_id),
      sandboxId: a.sandbox_id,
      sandboxOwner: a.sandbox_owner,
      paused: a.state === "paused",
      spawnDepth: a.spawn_budget ?? undefined,
      maxAgents: a.max_agents_budget ?? undefined,
    });
    register(a.agent_id, agent);
    if (a.state === "running") void catchUpTurn(a.run_id, a.agent_id, { afterStream: true });
  } catch (err) {
    const message = errorMessage(err);
    if (a.ended_at === null) {
      emit(a.run_id, a.agent_id, "agent.ended", {
        outcome: "lost",
        endedAt: Date.now(),
        error: message,
      });
    }
    log.warn("could not bring back an agent whose loop runs in alineod", {
      agentId: a.agent_id,
      error: message,
    });
  }
}

/**
 * One retry, after a short delay, before `reattachOne` falls back to `resume()`. Observed live on
 * a VPS run of `swarm-reattach-test.py` (durability-roadmap M0.2, 2026-10-01): a just-checkpointed
 * sandbox was momentarily reported `Paused` by OpenSandbox at the exact instant alineod reattached
 * to it, and had cleared back to `Running` about a second later. Without this retry, that one
 * transient error reads as "parent unreachable" and cascades to every still-pending child of that
 * parent being marked `lost` in `retryProvision` below — a false pessimism, not a real loss.
 *
 * Skips the retry when the sandbox is gone for good (`isSandboxGone`): waiting doesn't help a
 * deleted container, so that case fails fast into the existing resume/lost fallback below.
 */
async function reattachWithRetry(
  sandboxId: string,
  opts: { spec: Record<string, unknown>; runId: string; agentId: string },
): Promise<Awaited<ReturnType<typeof sdkReattach>>> {
  try {
    return await sdkReattach(sandboxId, opts);
  } catch (err) {
    if (isSandboxGone(err)) throw err;
    // Previously silent -- found live on my-vps, 2026-10-04: a transient failure here (the
    // first attempt of a restore-from-checkpoint, 3.3, failing partway through after already
    // provisioning a fresh container) retried invisibly, with no log line distinguishing it
    // from a normal first-try success. Log it so a future occurrence is visible instead of
    // only inferable from two separate fresh sandboxIds appearing in the ledger.
    log.warn("reattach failed, retrying once", {
      sandboxId,
      error: errorMessage(err),
    });
    await Bun.sleep(REATTACH_RETRY_DELAY_MS);
    return await sdkReattach(sandboxId, opts);
  }
}

// durability-roadmap M3, 3.3/3.4: promoted to packages/agent/src/sandbox-gone.ts, which also
// resumeAgent()/reattachAgent() need (same question, same answer) — and extended there to also
// recognize an Exited-after-reboot container (a 200 OK with state Terminated/Failed, not a
// 404), which this file's own private copy never covered. See that file's doc comment.

/**
 * A paused agent's container is frozen, so its bridge can't answer the usual ready probe — and
 * falling back to `Alineo.resume()` would try to restart the bridge inside the frozen container
 * and mark the agent `lost`. Reconnect without probing and leave it paused; `resumeAgent()`
 * checks the bridge (and restarts it if needed) and catches up any turn once it's resumed.
 */
async function reattachPaused(
  a: AgentRow,
  opts: { spec: Record<string, unknown>; runId: string; agentId: string },
  attempt: number,
): Promise<void> {
  try {
    const agent = await sdkReattach(a.sandbox_id!, {
      ...opts,
      skipReadyCheck: true,
    });
    register(a.agent_id, agent);
    log.info("reattached — paused, bridge not probed", {
      agentId: a.agent_id,
      sandboxId: a.sandbox_id,
    });
  } catch (err) {
    const message = errorMessage(err);
    if (scheduleReconnect(a, err, attempt)) return;
    if (a.ended_at === null) {
      emit(a.run_id, a.agent_id, "agent.ended", {
        outcome: "lost",
        endedAt: Date.now(),
        error: message,
      });
      log.warn("lost (paused)", { agentId: a.agent_id, error: message });
    } else {
      log.warn("unreachable (paused) — its recorded outcome stands", {
        agentId: a.agent_id,
        sandboxId: a.sandbox_id,
        error: message,
        outcome: a.outcome,
      });
    }
  }
}

async function retryProvision(a: AgentRow, attempt = 0): Promise<void> {
  const spec = JSON.parse(a.spec_json);

  if (!a.parent_agent_id) {
    log.info("retrying provision for root (was still inside Alineo.start())", {
      agentId: a.agent_id,
    });
    const body: CreateRunBody = {
      spec,
      prompt: a.prompt ?? undefined,
      budget: {
        spawnDepth: a.spawn_budget ?? undefined,
        maxAgents: a.max_agents_budget ?? undefined,
      },
      // provisionRoot() never reads this — only createRun()'s own `run.started` emit does,
      // and that already happened (and was already folded) before the crash this is
      // recovering from. Carried through anyway so the type stays honest about what a real
      // CreateRunBody is, rather than asserting one without it.
      closeWhen: getRun(a.run_id)?.close_when ?? "explicit",
    };
    await provisionRoot(a.run_id, a.agent_id, body);
    return;
  }

  const parent = get(a.parent_agent_id);
  // A parent that is still being reconnected (it is waiting to try again) is not registered yet.
  // Its children wait for it, and are not marked lost at once.
  const parentRow = getAgentRow(a.parent_agent_id);
  if (!parent && parentRow && parentRow.ended_at === null && attempt < RECONNECT_ATTEMPTS) {
    const delay = Math.min(REATTACH_RETRY_DELAY_MS * 5 * 2 ** attempt, RECONNECT_MAX_DELAY_MS);
    log.info("its parent is not back yet; waiting", { agentId: a.agent_id, inMs: delay });
    setTimeout(() => {
      const row = getAgentRow(a.agent_id);
      if (row && row.ended_at === null) void retryProvision(row, attempt + 1);
    }, delay).unref();
    return;
  }
  if (!parent) {
    emit(a.run_id, a.agent_id, "agent.ended", {
      outcome: "lost",
      endedAt: Date.now(),
      error: `parent ${a.parent_agent_id} did not come back — cannot retry this spawn`,
    });
    log.warn("lost: parent unavailable", {
      agentId: a.agent_id,
      parentAgentId: a.parent_agent_id,
    });
    return;
  }

  log.info("retrying provision (parent is live)", {
    agentId: a.agent_id,
    parentAgentId: a.parent_agent_id,
  });
  const body: SpawnAgentBody = {
    spec,
    parentAgentId: a.parent_agent_id,
    prompt: a.prompt ?? undefined,
  };
  // The row holds the child's own budget, which `spawnAgent` wrote as the parent's remaining
  // budget minus one. `provisionChild` takes the parent's, so a retry has to add the one back.
  // Passing the row as it is would give the child one level less than it asked for, and refuse a
  // child whose own budget is 0.
  await provisionChild(
    a.run_id,
    a.agent_id,
    a.parent_agent_id,
    a.spawn_budget === null ? undefined : a.spawn_budget + 1,
    a.max_agents_budget === null ? undefined : a.max_agents_budget + 1,
    body,
    parseStoredWait(a.wait_for),
  );
}
