/**
 * Driving a turn on an agent and translating its `AgentStream` into alineod events.
 *
 * `agent.prompt()` yields structured `AgentEvent`s (text deltas, tool_start/end, turn
 * boundaries, …). We forward all of them to the SSE bus (emitHarness) and, when the turn
 * finishes, settle the agent's handle so any `waitFor` dependents unblock.
 *
 * If the stream goes quiet for `PROMPT_INACTIVITY_TIMEOUT_MS`, the SDK throws
 * `PromptTimeoutError` — but that only stops the *reader*; Pi keeps working and finishes the
 * turn (verified live, research/subtree-controls-verification.md V2). So a timeout hands the
 * turn to `catchUpTurn`, which polls Pi's state until it's really done. The same happens when
 * the timeout fires during a pause (its clock runs on this host, not in the frozen sandbox).
 */
import { readAgentEvents } from "../state/db";
import type { Alineo } from "alineo";
import { get, type EngineAgent } from "./registry";
import { isHost } from "./host";
import { restartBridge } from "./sdk";
import { backfillToolCalls } from "./backfill";
import { emit, emitHarness } from "./emit";
import { guidedMessage } from "./rsi";
import { writeResult } from "./results";
import { forgetTransientRetries, recordTurnSuccess, resolveTurnFailure } from "./supervision";
import { errorCodeOf } from "@alineo-labs/errors";
import { errorMessage, sleep, withTimeout } from "../util";
import { getAgentRow, isTurnSettled, lastPrompt, lastPrompted } from "../state/projection";
import {
  CATCH_UP_POLL_MS,
  PROMPT_INACTIVITY_TIMEOUT_MS,
  STATE_PROBE_TIMEOUT_MS,
  TURN_MAX_MS,
} from "../../config";
import { getLogger } from "@alineo-labs/logger";

const log = getLogger("alineod");

/**
 * Messages that ride on a turn and must not be lost with it (the inbox). `accept` is called once
 * the harness has the turn's prompt. `release` is called when the turn is over and it never did,
 * so the messages go to a later one. Both are safe to call twice; the first call wins.
 */
export interface TurnDelivery {
  accept(): void;
  release(): void;
}

/**
 * How many turns alineod is following on each agent by reading their streams. More than one when a
 * loop in a sandbox was prompted during a turn: its bridge runs them one after the other.
 */
const driving = new Map<string, number>();
/** Agents whose turn alineod is following by polling Pi's state. */
const catchingUp = new Set<string>();
/** Agents waiting out a transient-retry backoff. Counts as an active turn. */
const backingOff = new Set<string>();
/** The timers behind `backingOff`, so a stop can cancel them. */
const retryTimers = new Map<
  string,
  { timer: ReturnType<typeof setTimeout>; delivery?: TurnDelivery }
>();

let turnEndHandler: ((agentId: string) => void) | undefined;

/**
 * Run `fn` after alineod stops following a turn on an agent, however the turn ended. The inbox
 * uses it: a message that could not be steered into a running turn waits for this moment. It is
 * set from outside because the inbox imports this file.
 */
export function onTurnEnd(fn: (agentId: string) => void): void {
  turnEndHandler = fn;
}

/** Called once the agent is no longer being followed. It runs after the caller's own cleanup. */
function turnEnded(agentId: string): void {
  if (isTurnActive(agentId)) return;
  const fn = turnEndHandler;
  if (fn) setTimeout(() => fn(agentId), 0);
}

/** True while alineod is following a turn on this agent, by stream or by polling. */
export function isTurnActive(agentId: string): boolean {
  return driving.has(agentId) || catchingUp.has(agentId) || backingOff.has(agentId);
}

/** True while alineod is polling a turn it stopped streaming (or reconnected to mid-turn). */
export function isCatchingUp(agentId: string): boolean {
  return catchingUp.has(agentId);
}

/**
 * A real process death drops these too — a fresh process's `driving`/`catchingUp` start empty.
 * Test/fault-harness seam only, mirroring `emit.ts`'s `clearSinks()`. @internal
 */
export function forgetAllTurnTrackingForFaultInjection(): void {
  driving.clear();
  catchingUp.clear();
  backingOff.clear();
  for (const { timer } of retryTimers.values()) clearTimeout(timer);
  retryTimers.clear();
}

/** The role, stop reason and content size of the last message of a turn, for a log line. */
export function summarizeLastMessage(messages: unknown): Record<string, unknown> {
  if (!Array.isArray(messages) || messages.length === 0) return { messages: 0 };
  const last = messages[messages.length - 1] as {
    role?: unknown;
    stopReason?: unknown;
    errorMessage?: unknown;
    content?: unknown;
  } | null;
  return {
    messages: messages.length,
    role: last?.role,
    stopReason: last?.stopReason,
    errorMessage:
      typeof last?.errorMessage === "string" ? last.errorMessage.slice(0, 200) : undefined,
    contentBlocks: Array.isArray(last?.content) ? last.content.length : typeof last?.content,
  };
}

/**
 * The error a turn ended on, if any. When the model API refuses a request ("overloaded", a 429,
 * a 404 for a model the account can't use) Pi stops the turn normally, with `stopReason: "error"`
 * and the provider's text in `errorMessage` on its last assistant message. The stream then ends
 * without throwing, so only this message says the agent didn't finish. Only the LAST assistant
 * message counts: Pi retries transient errors, and an earlier error that a retry got past is history.
 */
export function turnError(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as {
      role?: unknown;
      stopReason?: unknown;
      errorMessage?: unknown;
    } | null;
    if (m?.role !== "assistant") continue;
    if (m.stopReason !== "error") return undefined;
    return typeof m.errorMessage === "string" && m.errorMessage.trim()
      ? errorMessage(new Error(m.errorMessage))
      : "the model API returned an error";
  }
  return undefined;
}

/**
 * How far a turn got that alineod did not see end, read from the harness's history once the harness
 * is idle:
 *
 * - `unanswered`: the last message is the prompt. The model never replied, so the newest assistant
 *   text is an EARLIER turn's and says nothing about this one.
 * - `cut`: it stopped between a tool call and the reply to it. An idle harness only looks like that
 *   when its process died mid-turn. Any text is from along the way, not an answer.
 * - `undefined`: it ended, or the history can't be read.
 */
export function turnCutShort(messages: unknown): "unanswered" | "cut" | undefined {
  if (!Array.isArray(messages)) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown; stopReason?: unknown } | null;
    if (m?.role === "user") return "unanswered";
    if (m?.role === "toolResult") return "cut";
    if (m?.role === "assistant") return m.stopReason === "toolUse" ? "cut" : undefined;
  }
  return undefined;
}

/**
 * A `"retry"` decision re-invokes `driveTurn` for the SAME agentId the current call is still
 * unwinding from — calling it directly, inline, would have the new call's `driving.add(agentId)`
 * run before the old call's own `finally { driving.delete(agentId) }`, which would then
 * immediately (and wrongly) clear the new call's tracking. Deferring to a fresh microtask
 * guarantees the old call's finally has already run first.
 */
function deferRetry(agentId: string, message: string, delayMs = 0, delivery?: TurnDelivery): void {
  if (delayMs <= 0) {
    queueMicrotask(() => void driveTurn(agentId, message, { delivery }));
    return;
  }
  // Backing off: the agent is still mid-turn from a caller's point of view, so a prompt that
  // arrives now must queue behind this retry, not start a second turn beside it.
  backingOff.add(agentId);
  const timer = setTimeout(() => {
    retryTimers.delete(agentId);
    backingOff.delete(agentId);
    // Stopped, or ended some other way, while it waited: nothing is left to retry.
    const row = getAgentRow(agentId);
    if (!row || row.ended_at !== null) {
      forgetTransientRetries(agentId);
      delivery?.release();
      return;
    }
    void driveTurn(agentId, message, { delivery });
  }, delayMs);
  retryTimers.set(agentId, { timer, delivery });
}

/**
 * End a transient-retry backoff that is still waiting: the operator stopped the agent, or its run
 * closed. Without this the timer would fire up to `ALINEOD_TRANSIENT_RETRY_MAX_DELAY_MS` later and
 * re-send a prompt to an agent nobody wants any more. Safe to call when nothing is waiting.
 */
export function cancelBackoff(agentId: string): void {
  const waiting = retryTimers.get(agentId);
  if (waiting !== undefined) {
    clearTimeout(waiting.timer);
    waiting.delivery?.release();
  }
  retryTimers.delete(agentId);
  backingOff.delete(agentId);
  forgetTransientRetries(agentId);
}

/**
 * What a turn of a loop in alineod is called. Recorded with `agent.prompted` before the turn
 * starts, so after a restart the same turn is read on, not started again.
 */
function newTurnId(): string {
  return `t_${crypto.randomUUID().replace(/-/g, "")}`;
}

/**
 * Read on in the latest turn of an agent whose loop runs in alineod, after alineod restarted or
 * after a resume. The turn is named, so the loop does not run the message twice.
 */
function resumeHostTurn(agentId: string): void {
  const prompted = lastPrompted(agentId);
  if (!prompted || isTurnActive(agentId)) return;
  void driveTurn(agentId, prompted.message, { turnId: prompted.turnId, resume: true });
}

/** Runs in the background — callers do not await this. */
/** What the agent has used so far, for `agent.ended`. Undefined when the stats do not come in time. */
async function usageOf(agentId: string): Promise<AgentUsage | undefined> {
  const agent = get(agentId);
  if (!agent) return undefined;
  const stats = await withTimeout(agent.getSessionStats(), STATE_PROBE_TIMEOUT_MS);
  const cost = stats?.cost;
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return undefined;
  const tokens = stats?.tokens?.total;
  return {
    costUsd: cost,
    tokens:
      typeof tokens === "number" && Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : 0,
  };
}

interface AgentUsage {
  costUsd: number;
  tokens: number;
}

export async function driveTurn(
  agentId: string,
  message: string,
  opts: { turnId?: string; resume?: boolean; delivery?: TurnDelivery } = {},
): Promise<void> {
  const { delivery } = opts;
  const agent = get(agentId);
  if (!agent) return delivery?.release();
  // alineod's run, from the projection — NOT `agent.runId`, which is the SDK's own correlation id:
  // the same for a root (alineod passes it to Alineo.start()), but a forked child picks its own,
  // which filed every event of a child's turn under a run nobody is watching.
  const runId = getAgentRow(agentId)?.run_id;
  if (!runId) return delivery?.release();
  // A retry takes the delivery with it; otherwise this turn settles it when it ends.
  let handedOn = false;

  const turnId = isHost(agent) ? (opts.turnId ?? newTurnId()) : undefined;
  if (!opts.resume)
    emit(runId, agentId, "agent.prompted", { message, ...(turnId ? { turnId } : {}) });
  if (!opts.resume || getAgentRow(agentId)?.state !== "running") {
    setState(agentId, "running", "prompt");
  }
  driving.set(agentId, (driving.get(agentId) ?? 0) + 1);
  let tracked = true;
  const untrack = () => {
    if (!tracked) return;
    tracked = false;
    const left = (driving.get(agentId) ?? 1) - 1;
    if (left > 0) driving.set(agentId, left);
    else {
      driving.delete(agentId);
      turnEnded(agentId);
    }
  };
  // With a turn queued behind this one, the agent is not done: that turn settles it.
  const settle = (resultRef: string | null, usage: AgentUsage | undefined) => {
    recordTurnSuccess(agentId);
    if ((driving.get(agentId) ?? 0) > 1) return;
    emit(runId, agentId, "handle.settled", { outcome: "success", resultRef });
    emit(runId, agentId, "agent.ended", {
      outcome: "success",
      endedAt: Date.now(),
      ...(usage ? { usage } : {}),
    });
  };
  const turnStartedAt = Date.now();

  try {
    let endMessages: unknown;
    let eventCount = 0;
    // A loop in alineod has no stream from a sandbox to go quiet: its turn has its own limit.
    const effective = opts.resume ? message : await guidedMessage(agentId, message);
    const stream = isHost(agent)
      ? agent.prompt(effective, { turnId })
      : agent.prompt(effective, { inactivityTimeoutMs: PROMPT_INACTIVITY_TIMEOUT_MS });
    for await (const ev of stream) {
      eventCount++;
      delivery?.accept();
      if (ev.type === "agent_end") endMessages = (ev as { messages?: unknown }).messages;
      emitHarness(runId, agentId, ev as { type: string } & Record<string, unknown>);
    }
    delivery?.accept();
    const text = await safeLastText(agent);
    // A turn that ends with no text is recorded as a success below. It is rare, so say what it
    // looked like: a model that returned nothing and a prompt that never reached the model leave
    // different traces in the event count, the duration and the last assistant message.
    if ((text ?? "").trim() === "") {
      log.warn("turn settled with no text", {
        agentId,
        turnMs: Date.now() - turnStartedAt,
        events: eventCount,
        endMessage: summarizeLastMessage(endMessages),
      });
    }
    const resultRef = writeResult(agentId, text);
    const upstream = turnError(endMessages);
    const usage = await usageOf(agentId);
    if (upstream) {
      // The model API refused the request and Pi ended the turn. Whatever text came before is kept
      // as the result, but the agent did not finish, so it is not a success.
      const decision = resolveTurnFailure(runId, agentId, {
        error: upstream,
        resultRef: text ? resultRef : null,
        retryMessage: message,
        usage,
      });
      if (decision.action === "retry") {
        handedOn = true;
        deferRetry(agentId, decision.message, decision.delayMs, delivery);
      }
      return;
    }
    settle(resultRef, usage);
  } catch (err) {
    if (isStreamTimeout(err)) {
      log.warn("no stream activity — following the turn by polling instead", {
        agentId,
        inactivityMs: PROMPT_INACTIVITY_TIMEOUT_MS,
      });
      untrack();
      void catchUpTurn(runId, agentId, { afterStream: true });
      return;
    }
    if (isBridgeDisconnected(err)) {
      // The connection closed without the bridge ever signalling the turn was actually done —
      // indistinguishable from a clean finish at the stream level, so the SDK surfaces it as
      // its own error (M2.1) instead of letting it fall through to the generic catch below,
      // which would otherwise record this as a false success. Hand off to catch-up exactly
      // like a stream timeout: its probe loop will find the bridge genuinely unreachable and
      // restart it.
      log.warn(
        "bridge connection closed without signalling done — following the turn by polling instead",
        {
          agentId,
        },
      );
      untrack();
      void catchUpTurn(runId, agentId, { afterStream: true });
      return;
    }
    const errMessage = errorMessage(err);
    // A failed turn may still have produced partial assistant text — keep it.
    const partial = await safeLastText(agent);
    const resultRef = writeResult(agentId, partial);
    const usage = await usageOf(agentId);
    if (!partial) {
      const decision = resolveTurnFailure(runId, agentId, {
        error: errMessage,
        errorCode: errorCodeOf(err),
        resultRef: null,
        retryMessage: message,
        usage,
      });
      if (decision.action === "retry") {
        handedOn = true;
        deferRetry(agentId, decision.message, decision.delayMs, delivery);
      }
    } else {
      settle(resultRef, usage);
    }
  } finally {
    untrack();
    if (!handedOn) delivery?.release();
  }
}

export type TurnProbe = "streaming" | "idle" | "paused" | "unreachable" | "gone";

const CLOSED_STATES = new Set(["aborted", "lost"]);

/**
 * Where an agent's turn stands, without ever hanging. A paused agent is reported from the
 * projection — its frozen bridge can't answer, so it isn't asked. A stopped or unregistered
 * agent is `gone`. Any other bridge that doesn't answer within `STATE_PROBE_TIMEOUT_MS` is
 * `unreachable`.
 */
export async function probeTurn(agentId: string): Promise<TurnProbe> {
  const row = getAgentRow(agentId);
  const agent = get(agentId);
  if (!row || !agent || CLOSED_STATES.has(row.state)) return "gone";
  if (row.state === "paused") return "paused";
  // `isBusy()`, not `getState()`: only Pi answers `getState()`. For any other harness it was
  // always "unreachable", so catch-up restarted a healthy bridge and killed the turn it followed.
  const busy = await withTimeout(agent.isBusy(), STATE_PROBE_TIMEOUT_MS);
  if (busy === undefined) return "unreachable";
  return busy ? "streaming" : "idle";
}

/** Consecutive unanswered probes before catch-up stops waiting on a bridge. */
const MAX_UNREACHABLE_PROBES = 3;

/**
 * The bridge stopped answering probes, but alineod itself is still up — restart it in place
 * (durability-roadmap M2.1) instead of letting catch-up declare the turn permanently failed.
 * Mirrors rehydrate.ts's resume fallback and pause.ts's post-unpause bridge check, for the one
 * case neither covers: a live daemon whose bridge died mid-turn without the container, or
 * alineod itself, going away.
 */
async function tryRestartBridge(agentId: string): Promise<boolean> {
  const row = getAgentRow(agentId);
  const agent = get(agentId);
  if (!row || !agent || isHost(agent) || agent.sandboxId === null) return false;
  try {
    await restartBridge(agentId, agent.sandboxId, row);
    log.info("bridge stopped answering — restarted it", { agentId });
    return true;
  } catch (err) {
    log.warn("bridge restart failed — giving up on this turn", {
      agentId,
      error: errorMessage(err),
    });
    return false;
  }
}

/** Probes to wait for an aborted turn to wind down before restarting the bridge under it. */
const MAX_ABORT_PROBES = 5;

/**
 * End a turn that ran past `TURN_MAX_MS`. Settling it here is not enough: the harness doesn't know
 * alineod stopped waiting, so it would keep working, and keep spending, with nobody following it.
 * Asks for an abort first. A harness that is still busy after that, or can't be reached to be
 * asked, gets its bridge restarted, which kills the harness process with it.
 */
async function endOverdueTurn(agentId: string): Promise<void> {
  const agent = get(agentId);
  if (!agent) return;
  await withTimeout(agent.abort(), STATE_PROBE_TIMEOUT_MS);
  for (let i = 0; i < MAX_ABORT_PROBES; i++) {
    const probe = await probeTurn(agentId);
    if (probe !== "streaming" && probe !== "unreachable") return;
    await sleep(CATCH_UP_POLL_MS);
  }
  log.warn("turn still running after an abort — restarting the bridge to end it", { agentId });
  await tryRestartBridge(agentId);
}

/**
 * Follow a turn alineod isn't reading the stream of, by polling Pi's state until it's done,
 * then settle the handle the same way `driveTurn()` would have. Used when:
 *
 * - the stream timed out (`afterStream: true`) — Pi is usually still working;
 * - alineod reconnected to an agent that was mid-turn when the previous process died;
 * - an agent that was mid-turn is resumed after a restart (see pause.ts).
 *
 * A turn that is still running after `TURN_MAX_MS` is aborted, then settled with the text it had.
 * Paused time doesn't count toward that. Exits without settling if the agent is
 * stopped meanwhile, so it never overwrites `aborted`.
 *
 * Without `afterStream`, it's a no-op when the turn is already settled (it finished and was
 * recorded before a crash). With it, that check is skipped: the caller was following the turn and
 * knows it isn't.
 */
export async function catchUpTurn(
  runId: string,
  agentId: string,
  opts: { afterStream?: boolean } = {},
): Promise<void> {
  if (!opts.afterStream && isTurnSettled(agentId)) return;
  if (isTurnActive(agentId) || !get(agentId)) return;
  if (isHost(get(agentId))) {
    resumeHostTurn(agentId);
    return;
  }
  catchingUp.add(agentId);

  try {
    let activeMs = 0;
    let last = Date.now();
    let unreachable = 0;
    let giveUpReason: string | undefined;

    for (;;) {
      const probe = await probeTurn(agentId);
      const now = Date.now();
      if (probe !== "paused") activeMs += now - last;
      last = now;

      if (probe === "gone") return;
      if (probe === "idle") break;
      if (probe === "unreachable") {
        if (++unreachable >= MAX_UNREACHABLE_PROBES) {
          // alineod itself is still up — the bridge died, not the daemon. Restart it in place
          // (M2.1) rather than declaring the turn permanently failed; the next probe sees the
          // fresh process.
          if (await tryRestartBridge(agentId)) {
            emit(runId, agentId, "agent.turn_interrupted", {});
            unreachable = 0;
          } else {
            giveUpReason = "catch-up: the agent's bridge stopped answering";
            break;
          }
        }
      } else {
        unreachable = 0;
      }
      if (activeMs >= TURN_MAX_MS) {
        giveUpReason = `catch-up: turn still running after ${TURN_MAX_MS}ms`;
        log.warn("turn ran past its limit — ending it", { agentId, turnMaxMs: TURN_MAX_MS });
        await endOverdueTurn(agentId);
        break;
      }
      await sleep(CATCH_UP_POLL_MS);
    }

    if (!opts.afterStream && isTurnSettled(agentId)) return;
    const agent = get(agentId);
    const row = getAgentRow(agentId);
    if (!agent || !row || CLOSED_STATES.has(row.state)) return; // stopped while we polled
    if (isHost(agent)) return; // never followed by polling: see above

    // The tool calls Pi made while alineod was not reading its stream. Before the settle, so a
    // reader of the run sees them before the turn's end.
    const backfilled = await backfillToolCalls(runId, agentId, agent);
    if (backfilled > 0) log.info("recorded tool calls from Pi's history", { agentId, backfilled });

    // A turn that ended on a model API error, or never ended, is not a success, whatever text came
    // before it. (Not when we gave up on the turn: how its last message stopped is then our doing,
    // or unknown.)
    // A read that fails or times out would hide an API error or a cut-off turn, and the turn would
    // then end `success`. So read twice, and say so when the history stays unreadable.
    let messages = await withTimeout(agent.getMessages(), STATE_PROBE_TIMEOUT_MS);
    if (messages === undefined && !giveUpReason) {
      messages = await withTimeout(agent.getMessages(), STATE_PROBE_TIMEOUT_MS);
      if (messages === undefined) {
        log.warn("catch-up could not read the history; the turn's outcome rests on its last text", {
          agentId,
        });
      }
    }
    // The stream that would have carried the turn's messages is gone: without this the turn is
    // missing from the transcript.
    recordMissedTurn(runId, agentId, messages);
    const upstream = giveUpReason ? undefined : turnError(messages);
    const cutShort = giveUpReason ? undefined : turnCutShort(messages);
    const text = cutShort === "unanswered" ? null : await safeLastText(agent);
    const resultRef = writeResult(agentId, text);
    const outcome = text && !upstream && !cutShort ? "success" : "failed";
    const usage = await usageOf(agentId);
    const error =
      giveUpReason ??
      upstream ??
      (!text
        ? "catch-up: no retrievable result"
        : cutShort
          ? "catch-up: the turn was cut off before it finished"
          : undefined);
    if (outcome === "failed") {
      // No inbox claim here deliberately — that would import from notify.ts, which already
      // imports driveTurn/isTurnActive from this file; this stays a one-way dependency. Skipping
      // it just means an internal auto-retry doesn't carry pending inbox text the way an
      // externally-triggered prompt does — not a correctness issue, those still deliver on the
      // agent's next real interaction.
      const decision = resolveTurnFailure(runId, agentId, {
        error: error ?? "unknown failure",
        resultRef: text ? resultRef : null,
        retryMessage: lastPrompt(row),
        usage,
      });
      if (decision.action === "retry") deferRetry(agentId, decision.message, decision.delayMs);
    } else {
      recordTurnSuccess(agentId);
      emit(runId, agentId, "handle.settled", { outcome, resultRef: text ? resultRef : null });
      // `error` can be set even on a "success" settle here — e.g. catch-up gave up on a turn
      // that ran past its limit (giveUpReason) but kept its partial text; that explanation is
      // still worth recording even though the outcome itself is a success.
      emit(runId, agentId, "agent.ended", {
        outcome,
        endedAt: Date.now(),
        ...(error ? { error } : {}),
        ...(usage ? { usage } : {}),
      });
    }
  } finally {
    catchingUp.delete(agentId);
    turnEnded(agentId);
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: { text?: string }) => b.text ?? "").join("");
}

/** The `agent_end` of a turn whose stream alineod did not see end, from Pi's own history. */
function recordMissedTurn(runId: string, agentId: string, history: unknown): void {
  if (!Array.isArray(history)) return;
  const prompted = readAgentEvents(agentId, "agent.prompted").at(-1);
  const ended = readAgentEvents(agentId, "session.ended").at(-1);
  if (!prompted || (ended && ended.seq > prompted.seq)) return;
  const { message } = JSON.parse(prompted.payload ?? "{}") as { message?: string };
  const users = history.flatMap((m: { role?: string }, i) => (m.role === "user" ? [i] : []));
  // What was steered into the turn is a user message too, so look for the one that started it.
  const start = users.findLast((i) => textOf(history[i].content) === message) ?? users.at(-1);
  if (start === undefined) return;
  emitHarness(runId, agentId, { type: "agent_end", messages: history.slice(start) });
}

export function setState(agentId: string, to: string, reason?: string): void {
  const row = getAgentRow(agentId);
  const from = row?.state ?? "unknown";
  const runId = row?.run_id;
  if (!runId || from === to) return;
  emit(runId, agentId, "agent.state_changed", { from, to, ...(reason ? { reason } : {}) });
}

/** Matched by name, not `instanceof` — the SDK's error class isn't worth importing for this. */
function isStreamTimeout(err: unknown): boolean {
  return err instanceof Error && err.name === "PromptTimeoutError";
}

/** Matched by name, same reasoning as `isStreamTimeout` above. */
function isBridgeDisconnected(err: unknown): boolean {
  return err instanceof Error && err.name === "BridgeDisconnectedError";
}

async function safeLastText(agent: EngineAgent): Promise<string | null> {
  return (await withTimeout(agent.getLastAssistantText(), STATE_PROBE_TIMEOUT_MS)) ?? null;
}
