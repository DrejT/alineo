/**
 * pi-durable shows a conversation as a value that changes, not as events. This turns each new value
 * into the events a Pi turn has always had.
 *
 * Values can be skipped (several commits arrive as one), so nothing here depends on seeing a step:
 * a committed entry is the truth, and streamed text only runs ahead of it.
 */
import type { AgentEvent, HarnessEvent } from "alineo";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type {
  CompactionReason,
  ConversationView,
  EntryId,
  EntryRecord,
  LiveState,
} from "@earendil-works/pi-durable";

type AssistantContent = AssistantMessage["content"][number];

export function liveOf(view: ConversationView): LiveState {
  return (view.docs["pi.live"] as LiveState | undefined) ?? {};
}

/**
 * The messages of one turn, from the entry that started it: the prompt, what was steered in, and
 * all the agent did. A view holds only the newest entries, so when the first one is gone from it,
 * every entry it still has belongs to the turn.
 */
export function turnMessages(view: ConversationView, first: EntryId | undefined): Message[] {
  const start = view.entries.findIndex((entry) => entry.id === first);
  return view.entries
    .slice(Math.max(start, 0))
    .flatMap((entry) => entry.model ?? [])
    .filter((message) => message.role !== "system");
}

export class ViewEvents {
  private readonly seen: Set<EntryId>;
  /** Characters already sent of each block of the message that streams now. */
  private sent: number[] = [];
  private messageOpen = false;
  private attempt = 0;
  private turnIndex = -1;
  private readonly openTools = new Map<string, { name: string; output: string }>();
  private readonly compacting = new Map<string, CompactionReason>();
  private retryingAt: number | undefined;

  constructor(
    initial: ConversationView,
    private readonly emit: (event: HarnessEvent) => void,
  ) {
    this.seen = new Set(initial.entries.map((entry) => entry.id));
    this.adopt(initial);
  }

  private send(event: HarnessEvent, raw?: AgentEvent): void {
    this.emit(raw ? { ...event, raw } : event);
  }

  /** A turn picked up after a restart: its tools are running, so a later end needs their start. */
  private adopt(view: ConversationView): void {
    const running = new Set(
      (liveOf(view).tools ?? []).filter((t) => t.status !== "done").map((t) => t.callId),
    );
    if (running.size === 0) return;
    const last = view.entries.findLast((e) => e.model?.[0]?.role === "assistant")?.model?.[0];
    if (last?.role !== "assistant") return;
    this.turnIndex = 0;
    for (const block of last.content) {
      if (block.type === "toolCall" && running.has(block.id)) this.startTool(block);
    }
  }

  update(view: ConversationView): void {
    for (const entry of view.entries) {
      if (this.seen.has(entry.id)) continue;
      this.seen.add(entry.id);
      this.entry(entry);
    }
    const live = liveOf(view);
    this.retry(live);
    const partial = live.generation?.message;
    if (live.generation && live.generation.attempt !== this.attempt) {
      this.attempt = live.generation.attempt;
      if (!this.messageOpen) this.sent = [];
    }
    if (partial) this.stream(partial as AssistantMessage);
    this.tools(live);
    this.compactions(live);
  }

  private entry(entry: EntryRecord): void {
    for (const message of entry.model ?? []) {
      if (message.role === "assistant") {
        this.stream(message);
        this.messageOpen = false;
        this.sent = [];
        this.send(
          { type: "message_end", messageId: String(entry.id) },
          { type: "message_end", message },
        );
        for (const block of message.content) {
          if (block.type === "toolCall") this.startTool(block);
        }
      } else if (message.role === "toolResult") {
        if (!this.openTools.delete(message.toolCallId)) continue;
        const result = { content: message.content, details: message.details };
        const end = {
          type: "tool_end" as const,
          toolCallId: message.toolCallId,
          toolName: message.toolName,
          result,
          isError: message.isError,
        };
        this.send(end, end);
      }
    }
  }

  private startTool(call: Extract<AssistantContent, { type: "toolCall" }>): void {
    this.openTools.set(call.id, { name: call.name, output: "" });
    const start = {
      type: "tool_start" as const,
      toolCallId: call.id,
      toolName: call.name,
      args: call.arguments,
    };
    this.send(start, start);
  }

  private stream(message: AssistantMessage): void {
    if (!this.messageOpen) {
      this.endTurn();
      this.turnIndex++;
      const turn = { type: "turn_start" as const, turnIndex: this.turnIndex };
      this.send(turn, { ...turn, timestamp: Date.now() });
      this.messageOpen = true;
      this.send(
        { type: "message_start", messageId: null },
        { type: "message_start", message: { role: "assistant" } },
      );
    }
    message.content.forEach((block, index) => {
      if (block.type !== "text" && block.type !== "thinking") return;
      const whole = block.type === "text" ? block.text : block.thinking;
      const text = whole.slice(this.sent[index] ?? 0);
      if (text === "") return;
      this.sent[index] = whole.length;
      if (block.type === "text") this.send({ type: "text", text }, { type: "text", text });
      else this.send({ type: "reasoning", text });
    });
  }

  private tools(live: LiveState): void {
    for (const slot of live.tools ?? []) {
      const open = this.openTools.get(slot.callId);
      if (!open || slot.output === undefined || slot.output === open.output) continue;
      open.output = slot.output;
      const partial = { content: [{ type: "text", text: slot.output }] };
      const update = { type: "tool_update" as const, toolCallId: slot.callId, toolName: open.name };
      this.send({ ...update, partial }, { ...update, partialResult: partial });
    }
  }

  private retry(live: LiveState): void {
    const retry = live.generation?.retry;
    if (retry) {
      if (retry.at === this.retryingAt) return;
      this.retryingAt = retry.at;
      const attempt = live.generation?.attempt ?? 1;
      const start = { attempt, delayMs: Math.max(0, retry.at - retry.from) };
      this.send(
        { type: "retry", phase: "start", ...start, error: retry.error },
        { type: "auto_retry_start", ...start, maxAttempts: attempt, errorMessage: retry.error },
      );
    } else if (this.retryingAt !== undefined && live.generation) {
      this.retryingAt = undefined;
      const attempt = live.generation.attempt;
      this.send(
        { type: "retry", phase: "end", attempt, success: true },
        { type: "auto_retry_end", attempt, success: true },
      );
    }
  }

  private compactions(live: LiveState): void {
    const running = new Map((live.compactions ?? []).map((c) => [String(c.taskId), c.trigger]));
    for (const [id, reason] of running) {
      if (this.compacting.has(id)) continue;
      this.compacting.set(id, reason);
      this.send(
        { type: "compaction", phase: "start", reason },
        { type: "compaction_start", reason },
      );
    }
    for (const [id, reason] of this.compacting) {
      if (running.has(id)) continue;
      this.compacting.delete(id);
      this.endCompaction(reason, live.compactionFailure !== undefined);
    }
  }

  private endCompaction(reason: CompactionReason, aborted: boolean): void {
    this.send(
      { type: "compaction", phase: "end", reason, aborted, willRetry: false },
      {
        type: "compaction_end",
        reason,
        result: null,
        aborted,
        willRetry: false,
      },
    );
  }

  private endTurn(): void {
    if (this.turnIndex < 0) return;
    const turn = { type: "turn_end" as const, turnIndex: this.turnIndex };
    this.send(turn, { ...turn, message: null, toolResults: [] });
  }

  /** The run is over. A tool that an abort cut off has no result entry, so its end is made here. */
  finish(): void {
    for (const [toolCallId, { name }] of this.openTools) {
      const end = {
        type: "tool_end" as const,
        toolCallId,
        toolName: name,
        result: { content: [{ type: "text", text: "The call did not finish." }] },
        isError: true,
      };
      this.send(end, end);
    }
    this.openTools.clear();
    this.endTurn();
    this.turnIndex = -1;
  }
}
