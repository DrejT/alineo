/**
 * Pi with its loop in alineod and the sandbox as a tool.
 *
 * pi-durable runs the conversation and stores it. The sandbox only runs commands and holds files,
 * so it has no harness in it and no model key, and an agent that never calls a tool never needs
 * one.
 */
import {
  toolAllowed,
  type AgentEvent,
  type HarnessAdapter,
  type HarnessCapabilities,
  type HarnessEvent,
  type NormalizedPermissionPolicy,
  type PendingPermission,
  type PermissionDecision,
} from "alineo";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Message, Models } from "@earendil-works/pi-ai";
import {
  CompactionTask,
  ConversationIdle,
  createRegistry,
  defineExtension,
  GenerationTask,
  Harness,
  hook,
  section,
  type Conversation,
  type ModelRef,
  type RunFailure,
  type UsageState,
} from "@earendil-works/pi-durable";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { getLogger } from "@alineo-labs/logger";
import type { HostLoop, HostTotals, HostTurnInput } from "../host-loop";
import { errorMessage } from "../util";
import { bashTool } from "./bash";
import type { Computer } from "./computer";
import { SandboxEnv } from "./env";
import { liveOf, turnMessages, ViewEvents } from "./events";
import { Gate } from "./gate";
import { Permissions } from "./permissions";
import type { SessionStore } from "./storage";

const log = getLogger("alineod");

const CAPABILITIES: HarnessCapabilities = {
  steer: true,
  followUp: false,
  resume: true,
  fork: false,
  compact: false,
  setModel: false,
  permissions: true,
  reasoning: true,
};

export interface PiHostOptions {
  agentId: string;
  store: SessionStore;
  computer: Computer;
  models: Models;
  model: ModelRef;
  /** Where the tools work, in the sandbox. */
  cwd: string;
  /** Added to the system prompt. */
  instructions?: string;
  /** Set for every command the agent runs in its sandbox. */
  commandEnv?: Record<string, string>;
  permissions?: NormalizedPermissionPolicy;
  /** Ends a command that the model gave no timeout. */
  commandTimeoutMs?: number;
  /** Ends a model request that sends nothing for this long. */
  modelTimeoutMs?: number;
}

interface Session {
  harness: Harness;
  root: Conversation;
}

/** Events of the turn that runs, from the callbacks that make them to the one that reads them. */
class Turn {
  private readonly queue: HarnessEvent[] = [];
  private wake: (() => void) | undefined;
  private ended = false;
  aborted = false;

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

function systemPrompt(tools: string[]): string {
  const about: Record<string, string> = {
    read: "Read file contents",
    bash: "Execute bash commands (ls, grep, find, etc.)",
    edit: "Make precise file edits with exact text replacement",
    write: "Create or overwrite files",
  };
  return [
    "You are an expert coding assistant. You help users by reading files, executing commands, editing code, and writing new files. Your tools work in a Linux sandbox of your own.",
    `Available tools:\n${tools.map((tool) => `- ${tool}: ${about[tool]}`).join("\n")}`,
    [
      "Guidelines:",
      ...(tools.includes("bash") ? ["- Use bash for file operations like ls, rg, find"] : []),
      "- Be concise in your responses",
      "- Show file paths clearly when working with files",
    ].join("\n"),
  ].join("\n\n");
}

function failureText(failure: RunFailure): string {
  return failure.detail?.trim()
    ? failure.detail
    : `the run ended without an answer (${failure.reason})`;
}

export class PiHostAdapter implements HostLoop, HarnessAdapter {
  readonly id = "pi-host";
  readonly shownAs = "pi" as const;
  readonly capabilities = CAPABILITIES;
  /** Nothing of the conversation is in the sandbox. The volume that belongs here stays empty. */
  readonly sessionDir = "/root/.alineo";
  readonly gate = new Gate();

  private readonly env: SandboxEnv;
  private readonly permissions: Permissions | undefined;
  private session: Promise<Session> | undefined;
  private turn: Turn | undefined;
  private closing = false;

  constructor(private readonly options: PiHostOptions) {
    const { agentId, cwd, computer, permissions } = options;
    this.env = new SandboxEnv(`alineo:${agentId}`, cwd, computer, this.gate);
    this.permissions =
      permissions &&
      new Permissions(permissions, (request) => {
        const event = { type: "permission_request" as const, ...withoutSince(request) };
        this.turn?.push({ ...event, raw: event });
      });
  }

  // The sandbox needs nothing installed or running in it.
  async install(): Promise<void> {}
  async configure(): Promise<void> {}
  async start(): Promise<void> {}
  async reattach(): Promise<void> {}
  async waitReady(): Promise<void> {}
  /** The conversation outlives the sandbox this is called for. `close()` ends it. */
  dispose(): void {}

  private open(): Promise<Session> {
    if (this.closing) return Promise.reject(new Error("the agent is closed"));
    if (this.session) return this.session;
    const opening = this.openSession();
    this.session = opening;
    const forget = () => {
      if (this.session === opening) this.session = undefined;
    };
    opening.then(({ harness }) => {
      // A storage error ends the Harness for good. The next call opens it again from what is stored.
      void harness.closed.then(forget);
    }, forget);
    return opening;
  }

  private async openSession(): Promise<Session> {
    const { agentId, store, computer, models, model, cwd, instructions, permissions } =
      this.options;
    const { gate } = this;
    const tools = [
      createReadTool(),
      createWriteTool(),
      createEditTool(),
      bashTool({
        computer,
        gate,
        cwd,
        closing: () => this.closing,
        defaultTimeoutMs: this.options.commandTimeoutMs,
        env: this.options.commandEnv,
      }),
    ].filter((tool) => !permissions || toolAllowed(permissions, tool.name));

    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: "alineo",
        tools,
        sections: [
          section("alineo", () => systemPrompt(tools.map((tool) => tool.name)), { tag: false }),
          section("cwd", () => `Current working directory: ${cwd}`, { tag: false }),
        ],
        hooks: [
          // A pause holds the loop before it spends anything. Both hooks are needed: a compaction
          // asks the model on its own.
          hook(GenerationTask, {
            beforeRequest: async (_request, _api, context) => {
              await gate.pass(context.abortSignal);
              return undefined;
            },
          }),
          hook(CompactionTask, {
            beforeCompact: async (_compaction, _api, context) => {
              await gate.pass(context.abortSignal);
              return undefined;
            },
          }),
        ],
      }),
    );
    if (this.permissions) registry.install(this.permissions.extension);

    const { modelTimeoutMs } = this.options;
    const harness = await Harness.open(
      await store.open(agentId),
      {
        models,
        registry,
        env: () => this.env,
        settings: modelTimeoutMs === undefined ? {} : { stream: { timeoutMs: modelTimeoutMs } },
        onReport: ({ kind, error }) => {
          log.warn("the agent's loop reported a problem", {
            agentId,
            kind,
            error: errorMessage(error),
          });
        },
      },
      BACKGROUND_CONTEXT,
    );
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model, cwd, instructions } });
    const known = (await root.agent(BACKGROUND_CONTEXT)).model;
    if (known?.provider !== model.provider || known.modelId !== model.modelId) {
      await root.configure({ model }, BACKGROUND_CONTEXT);
    }
    return { harness, root };
  }

  async *runTurn(input: HostTurnInput): AsyncGenerator<HarnessEvent> {
    if (input.streamingBehavior === "steer") {
      await this.steer(input.message);
      yield { type: "done", reason: "completed" };
      return;
    }
    if (this.turn) throw new Error("a turn is already running");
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
    const ctx = BACKGROUND_CONTEXT;
    try {
      const { harness, root } = await this.open();
      const watch = await root.watch(ctx, { min: 200 });
      try {
        turn.push({ type: "run_start", raw: { type: "agent_start" } satisfies AgentEvent });
        const events = new ViewEvents(watch.value, (event) => {
          turn.push(event);
        });
        watch.start((call) => {
          if (call.kind === "value") events.update(call.value);
          return Promise.resolve();
        });
        const submission = await root.submit(
          {
            type: "input",
            content: input.message,
            whenBusy: "reject",
            ...(input.turnId === undefined ? {} : { requestId: input.turnId }),
          },
          ctx,
        );
        if (turn.aborted) await root.abort(ctx);
        // Idle, not the submission's own end: a message steered in as the answer was written
        // starts another run, and that is still this turn.
        await Promise.race([
          root.waitForIdle(ctx),
          harness.closed.then((end) => {
            throw end.kind === "failed" ? end.error : new Error("the agent is closing");
          }),
        ]);
        // The watch may still be behind the last commits. Its value never is.
        const view = watch.value;
        events.update(view);
        events.finish();
        const failure = liveOf(view).runFailure;
        const { entry } = await submission.status(ctx);
        const messages: unknown[] = turnMessages(view, entry);
        if (failure?.reason === "aborted") {
          turn.push({ type: "done", reason: "aborted", raw: { type: "agent_end", messages } });
        } else if (failure) {
          const message = failureText(failure);
          // What Pi ends a failed turn with, so a reader of the last message sees the failure.
          messages.push({
            role: "assistant",
            content: [],
            stopReason: "error",
            errorMessage: message,
          });
          turn.push({ type: "error", message });
          turn.push({ type: "done", reason: "error", raw: { type: "agent_end", messages } });
        } else {
          turn.push({ type: "done", reason: "completed", raw: { type: "agent_end", messages } });
        }
      } finally {
        await watch.stop().catch(() => {});
      }
    } catch (error) {
      turn.push({ type: "error", message: errorMessage(error), raw: error });
      turn.push({ type: "done", reason: "error" });
    } finally {
      this.permissions?.clear();
    }
  }

  async abort(): Promise<void> {
    if (this.turn) this.turn.aborted = true;
    const { root } = await this.open();
    await root.abort(BACKGROUND_CONTEXT);
  }

  async steer(message: string): Promise<void> {
    if (!this.turn) throw new Error("no turn is running");
    const { root } = await this.open();
    try {
      await root.submit(
        { type: "input", content: message, whenBusy: "steer", whenIdle: "reject" },
        BACKGROUND_CONTEXT,
      );
    } catch (error) {
      if (error instanceof ConversationIdle) throw new Error("no turn is running");
      throw error;
    }
  }

  async resolvePermission(requestId: string, decision: PermissionDecision): Promise<void> {
    if (!this.permissions) throw new Error(`no pending permission request ${requestId}`);
    const { harness } = await this.open();
    await this.permissions.resolve(harness, requestId, decision, BACKGROUND_CONTEXT);
    const event = { type: "permission_resolved" as const, requestId, decision };
    this.turn?.push({ ...event, raw: event });
  }

  listPendingPermissions(): Promise<PendingPermission[]> {
    return Promise.resolve(this.permissions?.list() ?? []);
  }

  // fallow-ignore-next-line unused-class-member -- called through HarnessAdapter
  async pausePermissionTimers(): Promise<void> {}

  // fallow-ignore-next-line unused-class-member -- called through HarnessAdapter
  async resumePermissionTimers(): Promise<void> {}

  /** True while a run is stored as unfinished, also one that a restart of alineod cut off. */
  async isBusy(): Promise<boolean> {
    return this.read(async ({ harness }, ctx) => {
      const { submissions } = await harness.inspect(ctx);
      return submissions.length > 0;
    });
  }

  /** What the model sees: after a compaction, the summary in place of what it replaced. */
  async messages(): Promise<Message[]> {
    return this.read(async ({ root }, ctx) => [...(await root.context(ctx)).messages]);
  }

  async lastText(): Promise<string | null> {
    const messages = await this.messages();
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.role !== "assistant") continue;
      const text = m.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
      if (text.trim() !== "") return text;
    }
    return null;
  }

  async usage(): Promise<UsageState> {
    return this.read(({ harness }, ctx) => harness.usage(ctx));
  }

  async totals(): Promise<HostTotals> {
    const usage = await this.usage();
    const totals: HostTotals = {
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    };
    for (const u of [...Object.values(usage.models), ...Object.values(usage.tools)]) {
      totals.tokens.input += u.input;
      totals.tokens.output += u.output;
      totals.tokens.cacheRead += u.cacheRead;
      totals.tokens.cacheWrite += u.cacheWrite;
      totals.tokens.total += u.totalTokens;
      totals.cost += u.cost.total;
    }
    return totals;
  }

  async drop(): Promise<void> {
    await this.options.store.drop(this.options.agentId);
  }

  private async read<T>(work: (session: Session, ctx: Context) => Promise<T>): Promise<T> {
    return work(await this.open(), BACKGROUND_CONTEXT);
  }

  /**
   * Stop the loop and leave everything as it is stored. A command keeps running in the sandbox, and
   * the next `runTurn` with the same `turnId` reads on.
   */
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    const session = await this.session?.catch(() => undefined);
    await session?.harness.close(BACKGROUND_CONTEXT);
  }
}

function withoutSince(request: PendingPermission) {
  const { since: _since, ...rest } = request;
  return rest;
}
