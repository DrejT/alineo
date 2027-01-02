/**
 * What a Claude Agent SDK turn says and asks, in alineo's vocabulary. Two programs use it: the
 * bridge that runs in a sandbox (`claude-bridge.ts`) and a loop that runs in alineod. They must
 * agree on every event, so the mapping lives here once.
 *
 * Runs inside the bridge bundle, so it imports only types and `permissions.ts`.
 */
import { evaluatePolicy, rateLimitsFor, toolAllowed } from "../permissions.ts";
import type { BridgePermissionDecision } from "./wire.ts";
import type { NormalizedPermissionPolicy } from "@alineo-labs/schema";

// --- the slice of the Agent SDK messages this file reads ----------------------------------

export interface SdkContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

export interface SdkMessage {
  type: string;
  subtype?: string;
  session_id?: string;
  uuid?: string;
  is_error?: boolean;
  result?: string;
  errors?: string[];
  /** Set on an assistant message the SDK synthesised for an API error. */
  error?: string;
  /** Set on a message from a subagent: the id of the tool call that started it. */
  parent_tool_use_id?: string | null;
  message?: { id?: string; content?: SdkContentBlock[] | string };
  event?: { type?: string; delta?: { type?: string; text?: string; thinking?: string } };
}

/** A frame is a `HarnessEvent` as JSON. Typed loosely: the reader validates. */
export type Frame = Record<string, unknown>;

// --- one turn's messages ------------------------------------------------------------------

/**
 * What a turn said and did, in the shape of Pi's messages, which is what readers of
 * `agent_end` expect. Sent on the `done` of a completed turn.
 */
export interface TurnLog {
  messages: Record<string, unknown>[];
  /** The content of each assistant message by API id: the SDK may send one in several parts. */
  assistant: Map<string, Record<string, unknown>[]>;
}

/** The text of the last assistant message in the turn that has text, or null. */
export function lastTextOf(turn: TurnLog): string | null {
  for (let i = turn.messages.length - 1; i >= 0; i--) {
    const m = turn.messages[i];
    if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;
    const text = (m.content as { type?: string; text?: string }[])
      .filter((b) => b.type === "text" && b.text)
      .map((b) => b.text)
      .join("");
    if (text) return text;
  }
  return null;
}

/**
 * Maps the SDK messages of one turn to frames, and keeps what the turn said. One per turn: it
 * holds the text already sent as deltas, the names of the tools called, and the turn's messages.
 */
export class ClaudeTurnMapper {
  readonly turn: TurnLog;
  /** The session the SDK reported at the start of the turn. */
  sessionId: string | null = null;
  /** The text of the last assistant message with text, in this turn. */
  lastText: string | null = null;

  private streamed = false;
  private readonly toolNames = new Map<string, string>();

  constructor(message: string) {
    this.turn = {
      messages: [{ role: "user", content: [{ type: "text", text: message }] }],
      assistant: new Map(),
    };
  }

  /**
   * End the turn's messages with an assistant message that stopped on an error, in Pi's shape. A
   * reader that was not on the stream finds the failure there.
   */
  logError(message: string): void {
    this.turn.messages.push({
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: message,
    });
  }

  /** Add the text and tool calls of one SDK `assistant` message to the turn's messages. */
  private logAssistant(msg: SdkMessage, blocks: SdkContentBlock[]): void {
    const content: Record<string, unknown>[] = [];
    for (const b of blocks) {
      // As for the `text` frames, the text of an API error is not prose.
      if (b.type === "text" && b.text && !msg.error) content.push({ type: "text", text: b.text });
      if (b.type === "tool_use" && b.id && b.name) {
        content.push({ type: "toolCall", id: b.id, name: b.name, arguments: b.input ?? {} });
      }
    }
    if (content.length === 0) return;
    const id = msg.message?.id;
    const earlier = id ? this.turn.assistant.get(id) : undefined;
    if (earlier) {
      earlier.push(...content);
      return;
    }
    if (id) this.turn.assistant.set(id, content);
    this.turn.messages.push({ role: "assistant", content });
  }

  /** Map one SDK message to zero or more frames. */
  map(msg: SdkMessage): Frame[] {
    switch (msg.type) {
      case "system":
        if (msg.subtype === "init" && msg.session_id) {
          this.sessionId = msg.session_id;
          return [{ type: "run_start", sessionRef: msg.session_id }];
        }
        return [];

      case "stream_event": {
        const d = msg.event?.type === "content_block_delta" ? msg.event.delta : undefined;
        if (d?.type === "text_delta" && d.text) {
          this.streamed = true;
          return [{ type: "text", text: d.text }];
        }
        if (d?.type === "thinking_delta" && d.thinking) {
          return [{ type: "reasoning", text: d.thinking }];
        }
        return [];
      }

      case "assistant": {
        const messageId = msg.uuid ?? null;
        const blocks = Array.isArray(msg.message?.content) ? msg.message.content : [];
        const out: Frame[] = [{ type: "message_start", messageId }];
        for (const b of blocks) {
          // An API error arrives as an assistant message whose text is the error. The `result`
          // that follows reports it, so it is not also prose.
          if (b.type === "text" && b.text && !this.streamed && !msg.error) {
            out.push({ type: "text", text: b.text });
          }
          if (b.type === "tool_use" && b.id && b.name) {
            this.toolNames.set(b.id, b.name);
            out.push({
              type: "tool_start",
              toolCallId: b.id,
              toolName: b.name,
              args: b.input ?? {},
            });
          }
        }
        out.push({ type: "message_end", messageId });
        // A subagent's own messages stay out. Its answer is the result of the call that ran it.
        if (!msg.parent_tool_use_id) {
          this.logAssistant(msg, blocks);
          this.lastText = lastTextOf(this.turn);
        }
        this.streamed = false;
        return out;
      }

      case "user": {
        const blocks = Array.isArray(msg.message?.content) ? msg.message.content : [];
        const out: Frame[] = [];
        for (const b of blocks) {
          if (b.type === "tool_result" && b.tool_use_id) {
            const toolName = this.toolNames.get(b.tool_use_id) ?? "unknown";
            out.push({
              type: "tool_end",
              toolCallId: b.tool_use_id,
              toolName,
              result: b.content ?? null,
              isError: !!b.is_error,
            });
            if (!msg.parent_tool_use_id) {
              this.turn.messages.push({
                role: "toolResult",
                toolCallId: b.tool_use_id,
                toolName,
                content:
                  typeof b.content === "string"
                    ? [{ type: "text", text: b.content }]
                    : (b.content ?? []),
                isError: !!b.is_error,
              });
            }
          }
        }
        return out;
      }

      case "result": {
        if (msg.subtype === "success" && !msg.is_error) {
          return [{ type: "done", reason: "completed", messages: this.turn.messages }];
        }
        const why = msg.result || msg.errors?.join("; ") || msg.subtype || "the turn failed";
        this.logError(why);
        return [
          { type: "error", message: why },
          { type: "done", reason: "error" },
        ];
      }

      default:
        return [];
    }
  }
}

// --- permissions --------------------------------------------------------------------------

export type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: { toolUseID: string; title?: string; signal: AbortSignal },
) => Promise<
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string }
>;

/** Claude's tool names are capitalised. Policy rules use Pi's lowercase vocabulary. */
const TOOL_ALIASES: Record<string, string> = {
  bash: "bash",
  // Runs a shell command in the background and streams its output: policy treats it as `bash`.
  monitor: "bash",
  read: "read",
  write: "write",
  edit: "edit",
  multiedit: "edit",
  notebookedit: "edit",
  grep: "grep",
  glob: "find",
  ls: "ls",
};

/** A tool that a loop in alineod serves from its own MCP server is called `mcp__<server>__<name>`. */
const MCP_PREFIX = /^mcp__[A-Za-z0-9_-]+?__/;

export function policyToolName(toolName: string): string {
  const bare = toolName.replace(MCP_PREFIX, "").toLowerCase();
  return TOOL_ALIASES[bare] ?? bare;
}

/** The built-in Claude Code tools. The policy names them in lowercase and Pi's vocabulary. */
const CLAUDE_TOOLS = [
  "Bash",
  "Monitor",
  "BashOutput",
  "KillShell",
  "Read",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "Grep",
  "Glob",
  "LS",
  "WebFetch",
  "WebSearch",
  "Task",
  "TodoWrite",
];

/** The Claude Code tool names that a policy name stands for (`find` is `Glob`, `edit` is three tools). */
export function claudeToolNames(policyName: string): string[] {
  const names = CLAUDE_TOOLS.filter((t) => policyToolName(t) === policyName);
  return names.length > 0 ? names : [policyName];
}

export function targetOf(tool: string, input: Record<string, unknown>): string {
  const s = (v: unknown): string => (typeof v === "string" ? v : "");
  switch (tool) {
    case "bash":
      return s(input.command);
    case "read":
    case "write":
    case "edit":
    case "ls":
      return s(input.file_path) || s(input.notebook_path) || s(input.path);
    case "grep":
    case "find":
      return s(input.pattern);
    default:
      try {
        return JSON.stringify(input);
      } catch {
        return "";
      }
  }
}

export interface PendingRequest {
  requestId: string;
  tool: string;
  target: string;
  title: string;
  since: number;
}

interface Held extends PendingRequest {
  settle: (d: BridgePermissionDecision) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  deadline: number;
  remainingMs: number;
}

/**
 * The operator's permission policy for one agent's tool calls: allow, deny, rate-limit, or hold the
 * call until a person answers. `emit` receives the `permission_request` and `permission_resolved`
 * frames.
 */
export class ClaudePermissionGate {
  private readonly held = new Map<string, Held>();
  private readonly alwaysAllow = new Set<string>();
  private readonly rateHits = new Map<string, number[]>();
  private suspended = false;

  constructor(
    private readonly policy: () => NormalizedPermissionPolicy | undefined,
    private readonly emit: (frame: Frame) => void,
    private readonly timeoutMs = 300_000,
  ) {}

  /** Pause every timeout clock while the agent is paused, keeping the time left. */
  suspend(): void {
    if (this.suspended) return;
    this.suspended = true;
    const now = Date.now();
    for (const held of this.held.values()) {
      if (held.timer !== undefined) {
        clearTimeout(held.timer);
        held.timer = undefined;
      }
      held.remainingMs = Math.max(0, held.deadline - now);
    }
  }

  /** Restart the timeout clocks after a pause with the time that was left. */
  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    for (const held of this.held.values()) {
      const delay = Math.max(0, held.remainingMs);
      held.deadline = Date.now() + delay;
      held.timer = setTimeout(() => {
        held.settle({ kind: "reject", feedback: "Approval timed out." });
      }, delay);
    }
  }

  /** Calls are counted per tool, so that varying the command text does not start a new count.
   *  True, and counts the call, when every limit has room. A call that one refuses counts for none. */
  private underLimits(key: string, limits: Array<{ count: number; windowMs: number }>): boolean {
    if (limits.length === 0) return true;
    const now = Date.now();
    const longest = Math.max(...limits.map((l) => l.windowMs));
    const hits = (this.rateHits.get(key) ?? []).filter((t) => t >= now - longest);
    const full = limits.some((l) => hits.filter((t) => t >= now - l.windowMs).length >= l.count);
    if (!full) hits.push(now);
    this.rateHits.set(key, hits);
    return !full;
  }

  /** Tool calls that the `PreToolUse` hook has already decided, by id, so `canUseTool` does not decide twice. */
  private readonly decidedByHook = new Set<string>();

  readonly canUseTool: CanUseTool = async (toolName, input, options) => {
    if (this.decidedByHook.delete(options.toolUseID)) {
      return { behavior: "allow", updatedInput: input };
    }
    return this.decide(toolName, input, options);
  };

  /**
   * A `PreToolUse` hook that holds every tool call to the policy.
   *
   * `canUseTool` alone is not enough: the Agent SDK approves some calls without asking it (a read
   * inside the working directory, a read-only shell command), so `deny`, `ask`, `disabledTools` and
   * `restrictToTools` would not apply to them. A hook runs before the SDK's own permission checks
   * for every call. It decides here, with the same logic, and answers `allow` or `deny`, so the SDK
   * does not ask `canUseTool` for the same call a second time.
   */
  readonly preToolUse = async (
    hook: { tool_name?: string; tool_input?: Record<string, unknown>; tool_use_id?: string },
    toolUseId: string | undefined,
    options: { signal: AbortSignal },
  ) => {
    if (!this.policy()) return {};
    const id = hook.tool_use_id ?? toolUseId ?? `hook-${Date.now()}-${Math.random()}`;
    const decision = await this.decide(hook.tool_name ?? "", hook.tool_input ?? {}, {
      toolUseID: id,
      signal: options.signal,
    });
    if (decision.behavior === "allow") this.decidedByHook.add(id);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse" as const,
        permissionDecision: decision.behavior,
        ...(decision.behavior === "deny" ? { permissionDecisionReason: decision.message } : {}),
      },
    };
  };

  private async decide(
    toolName: string,
    input: Record<string, unknown>,
    options: { toolUseID: string; title?: string; signal: AbortSignal },
  ): Promise<
    | { behavior: "allow"; updatedInput: Record<string, unknown> }
    | { behavior: "deny"; message: string }
  > {
    const policy = this.policy();
    const allow = { behavior: "allow" as const, updatedInput: input };
    if (!policy) return allow;

    const tool = policyToolName(toolName);
    if (!toolAllowed(policy, tool)) {
      return {
        behavior: "deny",
        message: `The operator's policy does not allow the ${toolName} tool.`,
      };
    }
    const target = targetOf(tool, input);
    const key = `${tool} ${target}`;
    if (this.alwaysAllow.has(key)) return allow;

    const { action } = evaluatePolicy(policy, tool, target);
    if (action === "allow") return allow;
    if (action === "deny") {
      return {
        behavior: "deny",
        message: `The operator's policy denies this tool call: ${tool} ${target}`.trim(),
      };
    }
    if (action === "rate_limit") {
      return this.underLimits(tool, rateLimitsFor(policy, tool, target))
        ? allow
        : {
            behavior: "deny",
            message: `Rate limit reached for ${tool}. Wait before trying again.`,
          };
    }

    // action === "ask": park until the host answers.
    const requestId = options.toolUseID;
    const title = options.title || `Run ${tool}: ${target}`;
    const decision = await new Promise<BridgePermissionDecision>((resolve) => {
      const held: Held = {
        requestId,
        tool,
        target,
        title,
        since: Date.now(),
        settle: () => {},
        timer: undefined,
        deadline: Date.now() + this.timeoutMs,
        remainingMs: this.timeoutMs,
      };
      const settle = (d: BridgePermissionDecision): void => {
        if (held.timer !== undefined) clearTimeout(held.timer);
        held.timer = undefined;
        options.signal.removeEventListener("abort", onAbort);
        this.held.delete(requestId);
        resolve(d);
      };
      const onAbort = (): void => {
        settle({ kind: "reject", feedback: "The turn was aborted." });
      };
      held.settle = settle;
      if (!this.suspended) {
        held.timer = setTimeout(() => {
          settle({ kind: "reject", feedback: "Approval timed out." });
        }, this.timeoutMs);
      }
      options.signal.addEventListener("abort", onAbort);
      this.held.set(requestId, held);
      this.emit({ type: "permission_request", requestId, tool, target, title });
    });
    this.emit({ type: "permission_resolved", requestId, decision });

    if (decision.kind === "once") return allow;
    if (decision.kind === "always") {
      this.alwaysAllow.add(key);
      // One "always" clears every other held request for the same tool, as in the Pi bridge.
      for (const other of [...this.held.values()]) {
        if (other.tool === tool) other.settle({ kind: "once" });
      }
      return allow;
    }
    return {
      behavior: "deny",
      message: decision.feedback
        ? `The operator declined this and said: ${decision.feedback}`
        : "The operator declined this tool call.",
    };
  }

  /** The requests that wait for an answer. */
  list(): PendingRequest[] {
    return [...this.held.values()].map(
      ({
        settle: _settle,
        timer: _timer,
        deadline: _deadline,
        remainingMs: _remaining,
        ...request
      }) => request,
    );
  }

  /** Answer one held request. False when there is none with this id. */
  resolve(requestId: string, decision: BridgePermissionDecision): boolean {
    const held = this.held.get(requestId);
    if (!held) return false;
    held.settle(decision);
    return true;
  }

  /** Reject every held request: the turn that asked has ended. */
  rejectAll(feedback: string): void {
    for (const held of [...this.held.values()]) held.settle({ kind: "reject", feedback });
  }
}
