/**
 * Claude Code with its loop in alineod and the sandbox as a tool.
 *
 * The `claude` process runs here, on the Agent SDK, with none of its own tools. Its only tools are
 * `sandboxTools`, served from this process and run in the agent's sandbox. The sandbox has no
 * harness in it and no model key, and an agent that calls no tool never needs one.
 *
 * One turn is one `query()` call. The conversation is the SDK's own session, a file under a
 * per-agent directory on alineod's volume. A small state file next to it records the session id and
 * the turn that runs, so a turn that a restart cut off can read on.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ClaudePermissionGate,
  ClaudeTurnMapper,
  type HarnessAdapter,
  type HarnessCapabilities,
  type HarnessEvent,
  type NormalizedPermissionPolicy,
  type PendingPermission,
  type PermissionDecision,
  type SdkMessage,
} from "alineo";
import { getLogger } from "@alineo-labs/logger";
import type { HostLoop, HostTotals, HostTurnInput } from "../host-loop";
import { errorMessage } from "../util";
import type { Computer } from "../pi-host/computer";
import { Gate } from "../pi-host/gate";
import { subprocessEnv } from "./env";
import { loadClaudeSdk, type ClaudeSdk, type SdkQuery } from "./sdk";
import { sandboxTools } from "./tools";

const log = getLogger("alineod");

const SERVER = "sandbox";
const TOOL_PREFIX = `mcp__${SERVER}__`;

const CLAUDE_HOST_CAPABILITIES: HarnessCapabilities = {
  steer: false,
  followUp: false,
  resume: true,
  fork: false,
  compact: false,
  setModel: false,
  permissions: true,
  reasoning: true,
};

/** The names the model knows, mapped to the tools served here. */
const ALIASES: Record<string, string> = Object.fromEntries(
  ["Bash", "Read", "Write", "Edit", "Glob", "Grep"].map((name) => [name, `${TOOL_PREFIX}${name}`]),
);

export interface ClaudeHostOptions {
  agentId: string;
  computer: Computer;
  /** The model's id. Unset: the SDK's default. */
  model?: string;
  /** Where the tools work, in the sandbox. */
  cwd: string;
  /** This agent's directory on alineod's volume: its session, its config, its empty working dir. */
  stateDir: string;
  /** The `claude` process's credentials (`splitEnv(...).model`). */
  modelEnv: Record<string, string>;
  /** Set for every command in the sandbox (`splitEnv(...).command`). */
  commandEnv?: Record<string, string>;
  /** Added to the system prompt. */
  instructions?: string;
  permissions?: NormalizedPermissionPolicy;
  /** Ends a command that the model gave no timeout. */
  commandTimeoutMs?: number;
  /** Test seam. The default loads the installed SDK on the first turn. */
  sdk?: () => Promise<ClaudeSdk>;
}

/** What survives a restart of alineod. */
interface Stored {
  sessionId: string | null;
  /** The turn that was running when this was written. Unset when none was. */
  turnId?: string;
  costUsd: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

const CONTINUE =
  "alineod restarted while you worked. Carry on with the task you were given. Some tool calls of " +
  "your last step may have finished and some may not: look at the state of the workspace before " +
  "you run a command again.";

/** The events of the turn that runs, from the callbacks that make them to the one that reads them. */
class Turn {
  private readonly queue: HarnessEvent[] = [];
  private wake: (() => void) | undefined;
  private ended = false;
  readonly abort = new AbortController();
  mapper: ClaudeTurnMapper | undefined;
  query: SdkQuery | undefined;

  push(event: HarnessEvent): void {
    if (this.ended) return;
    this.queue.push(event);
    this.ended = event.type === "done";
    this.wake?.();
  }

  async *events(): AsyncGenerator<HarnessEvent> {
    for (;;) {
      const next = this.queue.shift();
      if (next) {
        yield next;
        if (next.type === "done") return;
        continue;
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }
}

export class ClaudeHostAdapter implements HostLoop, HarnessAdapter {
  readonly id = "claude-host";
  readonly shownAs = "claude-code" as const;
  readonly capabilities = CLAUDE_HOST_CAPABILITIES;
  /** Nothing of the conversation is in the sandbox. The volume that belongs here stays empty. */
  readonly sessionDir = "/root/.alineo";
  readonly gate = new Gate();

  private readonly permissions: ClaudePermissionGate;
  private readonly configDir: string;
  private readonly homeDir: string;
  private readonly workDir: string;
  private readonly statePath: string;
  private stored: Stored | undefined;
  private turn: Turn | undefined;
  private lastTurn: ClaudeTurnMapper | undefined;
  private closing = false;

  constructor(private readonly options: ClaudeHostOptions) {
    const dir = options.stateDir;
    this.configDir = join(dir, "config");
    this.homeDir = join(dir, "home");
    this.workDir = join(dir, "cwd");
    this.statePath = join(dir, "state.json");
    this.permissions = new ClaudePermissionGate(
      () => options.permissions,
      (frame) => this.turn?.push(frame as unknown as HarnessEvent),
    );
  }

  // The sandbox needs nothing installed or running in it.
  async install(): Promise<void> {}
  async configure(): Promise<void> {}
  async start(): Promise<void> {}
  async reattach(): Promise<void> {}
  async waitReady(): Promise<void> {}
  /** The conversation outlives the sandbox this is called for. `close()` ends it. */
  dispose(): void {}

  // ── what is stored ─────────────────────────────────────────────────────────

  private load(): Stored {
    if (this.stored) return this.stored;
    let stored: Stored = {
      sessionId: null,
      costUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    try {
      stored = { ...stored, ...(JSON.parse(readFileSync(this.statePath, "utf8")) as Stored) };
    } catch {
      // No file yet: a new agent.
    }
    this.stored = stored;
    return stored;
  }

  private save(): void {
    for (const dir of [this.configDir, this.homeDir, this.workDir]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    // Written beside it and renamed: a crash leaves the old file or the new one, never half.
    const next = `${this.statePath}.tmp`;
    writeFileSync(next, JSON.stringify(this.load()), { mode: 0o600 });
    renameSync(next, this.statePath);
  }

  // ── a turn ────────────────────────────────────────────────────────────────

  async *runTurn(input: HostTurnInput): AsyncGenerator<HarnessEvent> {
    if (input.streamingBehavior) {
      throw new Error("a Claude loop in alineod cannot take a message while it works");
    }
    if (this.turn) throw new Error("a turn is already running");
    if (this.closing) throw new Error("the agent is closed");
    const turn = new Turn();
    this.turn = turn;
    void this.drive(turn, input);
    try {
      yield* turn.events();
    } finally {
      if (this.turn === turn) this.turn = undefined;
    }
  }

  /** Runs the turn to its end, whoever reads it. Never throws: a failure is an event. */
  private async drive(turn: Turn, input: HostTurnInput): Promise<void> {
    const stored = this.load();
    let finished = false;
    try {
      // A paused agent starts no turn: it waits for the resume.
      await this.gate.pass(turn.abort.signal);
      const sdk = await (this.options.sdk ?? loadClaudeSdk)();
      // The same turn name again, with the turn still marked as running: a restart cut it off.
      const reading = input.turnId !== undefined && stored.turnId === input.turnId;
      const prompt = reading && stored.sessionId ? CONTINUE : input.message;
      stored.turnId = input.turnId ?? stored.turnId ?? crypto.randomUUID();
      this.save();

      const mapper = new ClaudeTurnMapper(input.message);
      turn.mapper = mapper;
      this.lastTurn = mapper;
      const query = sdk.query({ prompt, options: this.queryOptions(sdk, turn, stored.sessionId) });
      turn.query = query;
      for await (const msg of query) {
        this.account(msg);
        for (const frame of mapper.map(msg)) {
          turn.push(frame as unknown as HarnessEvent);
          if (frame.type === "done") finished = true;
        }
        if (mapper.sessionId && mapper.sessionId !== stored.sessionId) {
          stored.sessionId = mapper.sessionId;
          this.save();
        }
      }
      // The SDK ended with no result: the turn was aborted.
      if (!finished) {
        turn.push({ type: "done", reason: turn.abort.signal.aborted ? "aborted" : "error" });
      }
    } catch (error) {
      const text = errorMessage(error);
      if (finished) {
        // The SDK throws after an error `result` it has reported. `done` was sent, and a turn
        // has exactly one, so this is only logged.
        log.warn("the SDK threw after the result", { agentId: this.options.agentId, error: text });
      } else if (turn.abort.signal.aborted) {
        turn.push({ type: "done", reason: "aborted" });
      } else {
        log.warn("the turn failed", { agentId: this.options.agentId, error: text });
        turn.mapper?.logError(text);
        turn.push({ type: "error", message: text, raw: error });
        turn.push({ type: "done", reason: "error" });
      }
    } finally {
      // The turn is over, so a restart has nothing to read on. An agent that is closing keeps it:
      // its turn did not end.
      if (!this.closing) {
        delete stored.turnId;
        try {
          this.save();
        } catch (error) {
          log.warn("could not store the end of the turn", {
            agentId: this.options.agentId,
            error: errorMessage(error),
          });
        }
      }
      this.permissions.rejectAll("The turn ended.");
    }
  }

  private queryOptions(sdk: ClaudeSdk, turn: Turn, resume: string | null) {
    const { cwd, agentId, computer, commandEnv, commandTimeoutMs, model, instructions } =
      this.options;
    const tools = sandboxTools({
      agentId,
      computer,
      gate: this.gate,
      cwd,
      env: commandEnv,
      defaultTimeoutMs: commandTimeoutMs,
      closing: () => this.closing,
    }).map((t) =>
      sdk.tool(t.name, t.description, t.input, async (args) => {
        const result = await t.run(args, turn.abort.signal);
        return {
          content: [{ type: "text", text: result.text }],
          ...(result.isError ? { isError: true } : {}),
        };
      }),
    );
    // One server for each query: the SDK cannot share one between two.
    const server = sdk.createSdkMcpServer({ name: SERVER, tools, timeout: 24 * 60 * 60 * 1000 });
    return {
      abortController: turn.abort,
      cwd: this.workDir,
      env: subprocessEnv({
        model: this.options.modelEnv,
        home: this.homeDir,
        configDir: this.configDir,
      }),
      ...(model ? { model } : {}),
      ...(resume ? { resume } : {}),
      // No tool of its own: the sandbox is the only place a tool runs.
      tools: [],
      mcpServers: { [SERVER]: server },
      strictMcpConfig: true,
      settingSources: [],
      toolAliases: ALIASES,
      canUseTool: this.permissions.canUseTool,
      hooks: {
        PreToolUse: [
          {
            hooks: [
              async (
                hook: { tool_name?: string },
                _id: string | undefined,
                o: { signal: AbortSignal },
              ) => {
                // A pause holds the next tool call. The model call that is running is not stopped.
                await this.gate.pass(o.signal);
                const name = hook.tool_name ?? "";
                if (name.startsWith(TOOL_PREFIX)) return {};
                // Stops a tool that got through `tools: []`. A deny wins in every permission mode.
                return {
                  hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    permissionDecision: "deny",
                    permissionDecisionReason: `The ${name} tool is not available. Use the sandbox tools.`,
                  },
                };
              },
            ],
          },
        ],
      },
      includePartialMessages: true,
      permissionMode: "default" as const,
      systemPrompt: {
        type: "preset" as const,
        preset: "claude_code" as const,
        append: [
          `Your tools run in a Linux sandbox of your own. The working directory is ${cwd}.`,
          instructions,
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    };
  }

  /** Adds the cost and tokens of a finished turn to what the agent has used. */
  private account(msg: SdkMessage): void {
    if (msg.type !== "result") return;
    const result = msg as unknown as {
      total_cost_usd?: number;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
    };
    const stored = this.load();
    stored.costUsd += result.total_cost_usd ?? 0;
    stored.tokens.input += result.usage?.input_tokens ?? 0;
    stored.tokens.output += result.usage?.output_tokens ?? 0;
    stored.tokens.cacheRead += result.usage?.cache_read_input_tokens ?? 0;
    stored.tokens.cacheWrite += result.usage?.cache_creation_input_tokens ?? 0;
  }

  abort(): Promise<void> {
    this.turn?.abort.abort();
    return Promise.resolve();
  }

  steer(): Promise<void> {
    return Promise.reject(
      new Error("a Claude loop in alineod cannot take a message while it works"),
    );
  }

  async resolvePermission(requestId: string, decision: PermissionDecision): Promise<void> {
    const mapped =
      decision.kind === "reject"
        ? { kind: "reject" as const, feedback: decision.feedback }
        : { kind: decision.kind };
    if (!this.permissions.resolve(requestId, mapped)) {
      throw new Error(`no pending permission request ${requestId}`);
    }
  }

  listPendingPermissions(): Promise<PendingPermission[]> {
    return Promise.resolve(this.permissions.list());
  }

  // fallow-ignore-next-line unused-class-member -- called through HarnessAdapter
  async pausePermissionTimers(): Promise<void> {
    this.permissions.suspend();
  }

  // fallow-ignore-next-line unused-class-member -- called through HarnessAdapter
  async resumePermissionTimers(): Promise<void> {
    this.permissions.resume();
  }

  /** True while a turn runs, or while one is stored as unfinished, which a restart cut off. */
  isBusy(): Promise<boolean> {
    return Promise.resolve(this.turn !== undefined || this.load().turnId !== undefined);
  }

  /** What the newest turn said and did, in the shape of Pi's messages. Empty after a restart. */
  messages(): Promise<unknown[]> {
    return Promise.resolve(this.lastTurn?.turn.messages ?? []);
  }

  lastText(): Promise<string | null> {
    return Promise.resolve(this.lastTurn?.lastText ?? null);
  }

  totals(): Promise<HostTotals> {
    const { costUsd, tokens } = this.load();
    const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    return Promise.resolve({ tokens: { ...tokens, total }, cost: costUsd });
  }

  /** Delete the session, the config and the working directory. */
  drop(): Promise<void> {
    rmSync(this.options.stateDir, { recursive: true, force: true });
    return Promise.resolve();
  }

  /**
   * Stop the loop and leave everything as it is stored. The next `runTurn` with the same `turnId`
   * reads on.
   */
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.turn?.abort.abort();
    this.permissions.rejectAll("The agent was closed.");
  }
}
