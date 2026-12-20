/**
 * Record the tool calls alineod did not see while it followed a turn by polling.
 *
 * After `PROMPT_INACTIVITY_TIMEOUT_MS` of silence, the SDK stops reading the stream and
 * `catchUpTurn` polls Pi's state until the turn ends. The commonest silence is one long tool call:
 * `alineo spawn --prompt` prints nothing while it waits for a child. Every tool call Pi made after
 * that point never reached the ledger, so a child could appear in the run's tree with no recorded
 * call that spawned it.
 *
 * Pi's own message history still has every call. When catch-up ends, this reads it once and emits
 * `tool.started` / `tool.ended` for each call id the ledger lacks, with `backfilled: true`. The
 * ledger is the dedupe key, not anything held in memory, so the same holds after a daemon restart
 * and it never records a call twice.
 */
import type { Alineo } from "alineo";
import { emitHarness } from "./emit";
import { readAgentEvents } from "../state/db";
import { withTimeout } from "../util";
import { STATE_PROBE_TIMEOUT_MS } from "../../config";

interface Block {
  type?: unknown;
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
}

function recordedIds(agentId: string, event: string): Set<string> {
  const ids = new Set<string>();
  for (const row of readAgentEvents(agentId, event)) {
    try {
      const id = (JSON.parse(row.payload ?? "{}") as { toolCallId?: unknown }).toolCallId;
      if (typeof id === "string") ids.add(id);
    } catch {
      // A row that does not parse cannot name a call: leave it out.
    }
  }
  return ids;
}

/** Emit the tool calls in Pi's history that the ledger lacks. Returns how many events it emitted. */
export async function backfillToolCalls(
  runId: string,
  agentId: string,
  agent: Pick<Alineo, "getMessages">,
): Promise<number> {
  const messages = await withTimeout(
    agent.getMessages().catch(() => undefined),
    STATE_PROBE_TIMEOUT_MS,
  );
  if (!Array.isArray(messages)) return 0;

  const started = recordedIds(agentId, "tool.started");
  const ended = recordedIds(agentId, "tool.ended");
  let emitted = 0;
  for (const raw of messages as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const b of m.content as Block[]) {
        if (!b || b.type !== "toolCall" || typeof b.id !== "string" || started.has(b.id)) continue;
        started.add(b.id);
        emitHarness(runId, agentId, {
          type: "tool_start",
          toolCallId: b.id,
          toolName: typeof b.name === "string" ? b.name : "?",
          args: b.arguments,
          backfilled: true,
        });
        emitted++;
      }
    } else if (m.role === "toolResult") {
      const id = m.toolCallId;
      if (typeof id !== "string" || ended.has(id)) continue;
      ended.add(id);
      emitHarness(runId, agentId, {
        type: "tool_end",
        toolCallId: id,
        toolName: typeof m.toolName === "string" ? m.toolName : "?",
        result: { content: m.content, ...(m.details !== undefined ? { details: m.details } : {}) },
        isError: m.isError === true,
        backfilled: true,
      });
      emitted++;
    }
  }
  return emitted;
}
