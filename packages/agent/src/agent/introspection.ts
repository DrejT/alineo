import { WorkflowError } from "@alineo-labs/core";
import type { PiMessage, PiSessionState, PiSlashCommand, SessionStats } from "../types";
import type { AgentInternal } from "./internal";
import { PiAdapter } from "../adapters/pi";
import { BridgeHarness } from "../harness/bridge";
import { pi } from "./pi";

/** Retrieve token usage, cost, and message counts for the current session. */
export async function getSessionStats(a: AgentInternal): Promise<SessionStats> {
  return pi(a, "getSessionStats").getSessionStats();
}

/**
 * Whether a turn is running now, for any harness. `getState()` answers this for Pi only. Rejects
 * when the bridge does not answer, so a caller can tell a quiet agent from an unreachable one.
 */
export async function isBusy(a: AgentInternal): Promise<boolean> {
  if (a.adapter instanceof PiAdapter) return (await a.adapter.getState()).isStreaming;
  if (a.adapter instanceof BridgeHarness) return a.adapter.isBusy();
  throw new WorkflowError(
    `The ${a.adapter.id} harness cannot say whether a turn is running`,
    "CAPABILITY_UNSUPPORTED",
    { details: { operation: "isBusy", harness: a.adapter.id } },
  );
}

/** Retrieve the text of Pi's most recent assistant response. Returns `null` if none yet. */
export async function getLastAssistantText(a: AgentInternal): Promise<string | null> {
  if (a.adapter instanceof PiAdapter) return a.adapter.getLastAssistantText();
  // The bridge saw the whole turn. The text collected from the stream is short when the caller
  // stopped reading it early.
  const fromBridge =
    a.adapter instanceof BridgeHarness
      ? await a.adapter.lastAssistantText().catch(() => null)
      : null;
  return fromBridge ?? (a.lastText ? a.lastText : null);
}

/**
 * List the points in the current session a conversation can be branched from.
 * Each entry has `entryId` (pass to `branchSession()`) and `text` (the message there).
 *
 * `a.adapter.getForkMessages` keeps Pi's own name — the adapter speaks the harness's
 * vocabulary, alineo speaks its own on the way out.
 */
export async function getBranchPoints(
  a: AgentInternal,
): Promise<{ entryId: string; text: string }[]> {
  return pi(a, "getForkMessages").getForkMessages();
}

/** List Pi's available slash commands, including extensions, prompt templates, and skills. */
export async function getCommands(a: AgentInternal): Promise<PiSlashCommand[]> {
  return pi(a, "getCommands").getCommands();
}

/**
 * Retrieve the conversation history. Pi gives the whole session. The Claude Code bridge gives
 * the newest turn only, as Pi's shape. That is what a caller needs to see how a turn it stopped
 * reading ended. Rejects with `CAPABILITY_UNSUPPORTED` where a harness keeps no messages.
 */
export async function getMessages(a: AgentInternal): Promise<PiMessage[]> {
  if (!(a.adapter instanceof PiAdapter) && a.adapter instanceof BridgeHarness) {
    const messages = await a.adapter.turnMessages();
    if (messages) return messages as PiMessage[];
  }
  return pi(a, "getMessages").getMessages();
}

/**
 * Retrieve Pi's current session state: active model, thinking level, streaming/compaction
 * status, queue modes, and session identity. The only piece of Pi's RPC surface with no
 * other way to observe the *current* model or thinking level (as opposed to the full list).
 */
export async function getState(a: AgentInternal): Promise<PiSessionState> {
  return pi(a, "getState").getState();
}

/** Retrieve recent bridge logs (ring-buffered, last 200 entries). */
export async function getLogs(a: AgentInternal): Promise<string> {
  return pi(a, "getLogs").getLogs();
}
