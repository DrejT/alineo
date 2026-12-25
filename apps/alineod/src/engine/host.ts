/**
 * An agent whose loop runs in alineod (`ALINEOD_PI_LOOP=host`), with its sandbox as a tool.
 *
 * `HostAgent` has the part of `Alineo` that the engine calls, so the engine can drive it the same
 * way. The differences are in when there is a sandbox:
 *
 * - None at the start. The first tool call makes one with `Alineo.start()`, and records it with
 *   `agent.provisioned`. An agent that calls no tool never gets one.
 * - A child forks its parent's sandbox when the parent has one, so it sees the parent's files as
 *   they were at the spawn, as before. Otherwise it starts with none, like a root.
 * - A child spawned with `sandbox: "parent"` forks nothing: it joins its parent's `Workspace`, and
 *   the sandbox is then made and closed for all its members (`workspace.ts`).
 * - A sandbox that is gone is replaced at the next tool call with `Alineo.reattach()`, which brings
 *   the agent's volumes back when it has them. The conversation is not in the sandbox, so it is
 *   never lost with it.
 *
 * The conversation is stored in one SQLite file for every agent (`ALINEOD_PI_SESSIONS_PATH`). A
 * turn has a name, recorded with `agent.prompted` before it starts, and the same name after a
 * restart reads on in the same turn.
 */
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  isSandboxGone,
  legacyStream,
  normalizePermissions,
  WORKSPACE_DIR,
  type Alineo,
  type AgentEvent,
  type PendingPermission,
  type PermissionDecision,
  type SessionStats,
} from "alineo";
import type { Message } from "@earendil-works/pi-ai";
import { getLogger } from "@alineo-labs/logger";
import { loadProjectConfig } from "@alineo-labs/config-shared";
import { providerFromConfig } from "@alineo-labs/sandbox";
import { closeSandbox } from "../ops/leaks";
import { LOOP, PI_LOOP, PI_SESSIONS_PATH, TURN_MAX_MS, WORK_DIR } from "../../config";
import { ClaudeHostAdapter } from "../claude-host/adapter";
import { splitEnv } from "../claude-host/env";
import type { HostLoop, HostTurnInput } from "../host-loop";
import { PiHostAdapter } from "../pi-host/adapter";
import type { Computer, Machine } from "../pi-host/computer";
import { agentModels, selectModel } from "../pi-host/models";
import { SessionStore } from "../pi-host/storage";
import { getAgentRow, getRun, type AgentRow } from "../state/projection";
import { acquireAdmission } from "./admission";
import { emit } from "./emit";
import { injectInputs } from "./inputs";
import { sdkReattach, sdkStart } from "./sdk";
import { evaluateWait, parseStoredWait } from "./waitfor";
import { commandEnv, hostInstructions } from "./host-guidance";
import { withAgentIdentity } from "./agent-token";
import { Workspace } from "./workspace";
import { errorMessage } from "../util";

const log = getLogger("alineod");

export type Loop = "sandbox" | "host";

type Spec = Record<string, unknown>;

function harnessOf(spec: Spec): unknown {
  const h = spec.harness;
  return h && typeof h === "object" ? (h as { id?: unknown }).id : h;
}

/**
 * Where a new agent's loop runs. Pi's and Claude Code's loops can run in alineod. Any other
 * harness keeps its loop in the sandbox, whatever the setting.
 */
export function loopFor(
  spec: Spec,
  settings: { loop: string; piLoop: string } = { loop: LOOP, piLoop: PI_LOOP },
): Loop {
  const harness = harnessOf(spec);
  if (harness === "pi") {
    return settings.piLoop === "host" || settings.loop === "host" ? "host" : "sandbox";
  }
  return harness === "claude-code" && settings.loop === "host" ? "host" : "sandbox";
}

/** Where the Claude loops keep their sessions: one directory for each agent. */
const CLAUDE_DIR = join(WORK_DIR, "claude");

function claudeDir(agentId: string): string {
  return join(CLAUDE_DIR, agentId);
}

/** The loop recorded for an agent. Rows from before the setting existed ran in the sandbox. */
export function loopOf(row: Pick<AgentRow, "loop">): Loop {
  return row.loop === "host" ? "host" : "sandbox";
}

let store: SessionStore | undefined;

function sessions(): SessionStore {
  if (!store) {
    mkdirSync(dirname(PI_SESSIONS_PATH), { recursive: true });
    store = new SessionStore(PI_SESSIONS_PATH);
  }
  return store;
}

/**
 * Drop the stored conversations that no agent can use again: released, stopped, lost, or unknown to
 * the ledger. A release drops its own at once (`close()`); this catches those a crash left behind.
 */
export async function sweepSessions(): Promise<void> {
  const usable = (agentId: string): boolean => {
    const row = getAgentRow(agentId);
    return (
      row !== null &&
      row.released_at === null &&
      row.outcome !== "aborted" &&
      row.outcome !== "lost"
    );
  };
  if (PI_LOOP === "host" || LOOP === "host" || store) {
    const all = sessions();
    for (const agentId of await all.agents()) {
      if (usable(agentId)) continue;
      await all.drop(agentId);
      log.info("dropped a stored conversation no agent can use", { agentId });
    }
  }
  let claude: string[] = [];
  try {
    claude = readdirSync(CLAUDE_DIR);
  } catch {
    // No Claude loop has run here.
  }
  for (const agentId of claude) {
    if (usable(agentId)) continue;
    rmSync(claudeDir(agentId), { recursive: true, force: true });
    log.info("dropped a stored conversation no agent can use", { agentId });
  }
}

/**
 * Model keys from the spec's own env, with `${NAME}` filled from alineod's environment, as the SDK
 * does for a sandbox (`resolveEnv` in `packages/agent/src/adapters/pi.ts`; the request route has
 * already checked each name against `ALINEOD_SPEC_ENV_ALLOW`). A credential binding is for the
 * sandbox's egress, not for alineod, so it is left out.
 */
function specEnv(spec: Spec): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries((spec.env as Record<string, unknown>) ?? {})) {
    if (typeof value !== "string") continue;
    env[name] = value.replace(/\$\{([^}]+)\}/g, (_, ref: string) => process.env[ref] ?? "");
  }
  return env;
}

function modelOf(spec: Spec): { provider?: string; model: string } {
  const model = spec.model as string | { provider?: string; id: string };
  if (typeof model === "string") return { provider: spec.provider as string | undefined, model };
  return {
    provider: model.provider ?? (spec.provider as string | undefined),
    model: model.id,
  };
}

function refuse(message: string): never {
  throw new Error(`Alineo.spawn() refused: ${message}`);
}

export interface HostAgentOptions {
  agentId: string;
  runId: string;
  /** The spec with the agent's identity in its env (`withAgentIdentity`). */
  spec: Spec;
  /** The agent whose sandbox it shares (`sandbox: "parent"`). Unset: it has its own. */
  sandboxOwner?: string | null;
  /** The sandbox the ledger names for it, if it had one before. */
  sandboxId?: string | null;
  /** The agent is paused: hold its loop and its sandbox calls until `sandbox.resume()`. */
  paused?: boolean;
  spawnDepth?: number;
  maxAgents?: number;
}

/** What `HostAgent.prompt()` takes, besides the message. */
export interface HostPromptOptions {
  /** The turn's name: the same name again reads on in the same turn. */
  turnId?: string;
}

export class HostAgent implements Computer {
  readonly adapter: HostLoop;
  readonly runId: string;
  readonly permissions: unknown;

  private readonly ws: Workspace;
  private closed = false;

  constructor(private readonly o: HostAgentOptions) {
    this.runId = o.runId;
    this.permissions = o.spec.permissions;
    const env = specEnv(o.spec);
    const owner = o.sandboxOwner ?? o.agentId;
    const instructions = hostInstructions(env, getAgentRow(o.agentId)?.spawn_budget ?? undefined, {
      canShare: getRun(o.runId)?.allow_shared_sandbox === 1,
      shares: owner !== o.agentId,
    });
    const permissions = normalizePermissions(
      o.spec.permissions as Parameters<typeof normalizePermissions>[0],
    );
    if (harnessOf(o.spec) === "claude-code") {
      const { model, command } = splitEnv(env);
      this.adapter = new ClaudeHostAdapter({
        agentId: o.agentId,
        computer: this,
        model: modelOf(o.spec).model,
        cwd: WORKSPACE_DIR,
        stateDir: claudeDir(o.agentId),
        modelEnv: model,
        commandEnv: command,
        instructions,
        permissions,
      });
    } else {
      const models = agentModels(env);
      this.adapter = new PiHostAdapter({
        agentId: o.agentId,
        store: sessions(),
        computer: this,
        models,
        model: selectModel(models, modelOf(o.spec)),
        cwd: WORKSPACE_DIR,
        instructions,
        commandEnv: commandEnv(env),
        permissions,
      });
    }
    this.ws = Workspace.of(owner);
    this.ws.join(this, o.sandboxId ?? null, o.paused ?? false);
    if (o.paused) void this.adapter.gate.close();
  }

  get agentId(): string {
    return this.o.agentId;
  }

  /** A child's agent, on a fork of `source`'s sandbox. The fork is made now, not at the first call. */
  static async fork(
    source: Alineo,
    specPath: string,
    o: HostAgentOptions,
    snapshotId?: string,
  ): Promise<HostAgent> {
    const agent = new HostAgent(o);
    try {
      const box = await source.spawn(specPath, {
        spawnDepth: o.spawnDepth,
        maxAgents: o.maxAgents,
        harness: agent.adapter,
        snapshotId,
      });
      agent.ws.box = box;
      await agent.prepare(box);
    } catch (err) {
      await agent.close();
      throw err;
    }
    return agent;
  }

  /** A child's agent with no sandbox yet: its parent has none to fork. Checks the budget as a fork does. */
  static spawnEmpty(o: HostAgentOptions): HostAgent {
    if (o.spawnDepth === undefined || !Number.isInteger(o.spawnDepth) || o.spawnDepth <= 0) {
      refuse(`spawn depth must be a positive integer (got ${o.spawnDepth ?? "unset"}).`);
    }
    if (o.maxAgents !== undefined && o.maxAgents <= 0) {
      refuse("max-agents budget exhausted (0 remaining).");
    }
    return new HostAgent(o);
  }

  /** A child's agent in its parent's sandbox: nothing is made or forked. Checks the budget too. */
  static share(o: HostAgentOptions & { sandboxOwner: string }): HostAgent {
    return HostAgent.spawnEmpty(o);
  }

  /** Holds a credential's egress for approval. Only a sandbox has one. */
  get egressGate(): Alineo["egressGate"] | undefined {
    return this.ws.box?.egressGate;
  }

  get sandboxId(): string | null {
    return this.ws.box?.sandboxId ?? this.ws.known;
  }

  /** The sandbox now, if there is one. For a fork: a child sees the parent's files at the spawn. */
  current(): Alineo | undefined {
    return this.ws.box;
  }

  /** The sandbox, made now if there is none. For a child that needs the parent's sandbox anyway. */
  async ensure(): Promise<Alineo> {
    const ws = this.ws;
    if (ws.box) return ws.box;
    ws.making ??= this.provision().finally(() => {
      ws.making = undefined;
    });
    return ws.making;
  }

  // ── Computer: what the tools use ──────────────────────────────────────────

  async machine(signal?: AbortSignal): Promise<Machine> {
    // A paused agent makes no sandbox: the call waits for the resume.
    await this.adapter.gate.pass(signal);
    return (await this.ensure()).sandbox;
  }

  async isGone(machine: Machine): Promise<boolean> {
    const box = this.ws.box;
    if (!box || box.sandbox !== machine) return false;
    let gone: boolean;
    try {
      const s = await box.sandbox.deps.provider.getSandbox(box.sandboxId);
      gone = s.state === "failed" || s.state === "terminated";
    } catch (err) {
      gone = isSandboxGone(err);
    }
    if (gone && this.ws.box === box) {
      // The next call brings it back with `Alineo.reattach()`, which knows it is gone.
      this.ws.known = box.sandboxId;
      this.ws.box = undefined;
      box.sandbox.disposeExecClient();
      log.warn("the agent's sandbox is gone; the next tool call replaces it", {
        agentId: this.o.agentId,
        sandboxId: box.sandboxId,
      });
    }
    return gone;
  }

  /** The spec and budgets the workspace's sandbox is made from: its owner's. */
  private ownerStart(): Pick<HostAgentOptions, "agentId" | "spec" | "spawnDepth" | "maxAgents"> {
    const ownerId = this.ws.ownerId;
    if (ownerId === this.o.agentId) return this.o;
    const row = getAgentRow(ownerId);
    if (!row) throw new Error(`no agent ${ownerId} owns this sandbox`);
    return {
      agentId: ownerId,
      spec: withAgentIdentity(JSON.parse(row.spec_json) as Spec, row.run_id, ownerId),
      spawnDepth: row.spawn_budget ?? undefined,
      maxAgents: row.max_agents_budget ?? undefined,
    };
  }

  private async provision(): Promise<Alineo> {
    const { agentId, runId } = this.o;
    const ws = this.ws;
    const owner = this.ownerStart();
    const admission = await acquireAdmission(runId, agentId, () => this.closed);
    if (admission.outcome === "timeout") {
      throw new Error(
        "no provisioning slot became free in time to make the agent's sandbox, or the agent was stopped while it waited",
      );
    }
    let box: Alineo;
    const old = ws.known;
    try {
      box = old
        ? await sdkReattach(old, {
            spec: owner.spec,
            runId,
            agentId: owner.agentId,
            harness: this.adapter,
            skipReadyCheck: true,
          })
        : await sdkStart(owner.spec, {
            runId,
            agentId: owner.agentId,
            harness: this.adapter,
            spawnDepth: owner.spawnDepth,
            maxAgents: owner.maxAgents,
          });
    } finally {
      admission.release();
    }
    // Stopped while it was made, with no other member to leave it to.
    if (this.closed && ws.size === 1) {
      await box.close().catch(() => {});
      throw new Error("the agent was stopped while its sandbox was made");
    }
    if (ws.boxPaused && box.sandboxId === old) {
      // Reconnected to a sandbox that was paused before alineod restarted. The gate is open
      // again, or this call would not be here: the agent was resumed.
      await box.sandbox.resume();
    }
    ws.boxPaused = false;
    await this.prepare(box);
    ws.box = box;
    ws.known = null;
    if (box.sandboxId !== old) {
      for (const member of ws.members()) await member.recordNew(box, old);
    }
    return box;
  }

  /** What the tools expect to find in a new sandbox. */
  private async prepare(box: Alineo): Promise<void> {
    // A fork of a sandbox-loop parent carries the parent's env file, with its agent token and any
    // plain secrets. A loop in alineod never reads that file, and the child must not either.
    const made = await box.sandbox.exec(`rm -f /etc/alineo-env && mkdir -p ${WORKSPACE_DIR}`);
    if (made.exitCode !== 0) {
      throw new Error(`could not prepare ${WORKSPACE_DIR} in the sandbox: ${made.stderr}`);
    }
  }

  async recordNew(box: Alineo, old: string | null): Promise<void> {
    const { agentId, runId } = this.o;
    emit(runId, agentId, "agent.provisioned", {
      sandboxId: box.sandboxId,
      provider: box.sandbox.provider,
    });
    if (old !== null) {
      emit(runId, agentId, "agent.restored", {
        oldSandboxId: old,
        fromVolumes: box.restore?.fromVolumes ?? false,
      });
    }
    // The `waitFor` inputs: a new sandbox has none (they are not on the agent's volumes either), and
    // they were not written at the spawn when there was no sandbox yet. From the ledger, so a
    // restart in between loses nothing.
    const row = getAgentRow(agentId);
    const wait = row ? parseStoredWait(row.wait_for) : null;
    const waited = wait ? evaluateWait(wait) : null;
    if (wait && waited) await injectInputs(this, wait, waited);
  }

  // ── the sandbox, as the engine sees it ─────────────────────────────────────

  readonly sandbox = {
    /** Holds the loop and every sandbox call, then freezes the sandbox if there is one. */
    pause: async (): Promise<void> => {
      await this.adapter.gate.close();
      try {
        await this.ws.pause(this.o.agentId);
      } catch (err) {
        this.adapter.gate.open();
        throw err;
      }
    },
    resume: async (): Promise<void> => {
      // A sandbox paused before a restart is resumed when it is next needed (`provision`).
      await this.ws.resume(this.o.agentId);
      this.adapter.gate.open();
    },
    /**
     * Writes into the sandbox if there is one. With none, it makes none: the only writer is
     * `injectInputs`, and `recordNew` writes those inputs when the sandbox is made.
     */
    writeFile: async (path: string, text: string): Promise<void> => {
      await this.ws.box?.sandbox.writeFile(path, text);
    },
    get provider(): string {
      return "opensandbox";
    },
  };

  // ── the loop ──────────────────────────────────────────────────────────────

  /**
   * Run one turn. A turn that runs past `ALINEOD_TURN_MAX_MS` is aborted. Paused time does not
   * count: a pause never ends a turn.
   */
  async *prompt(message: string, opts: HostPromptOptions = {}): AsyncGenerator<AgentEvent> {
    const gate = this.adapter.gate;
    const started = Date.now();
    const heldBefore = gate.heldFor();
    const overdue = setInterval(() => {
      if (Date.now() - started - (gate.heldFor() - heldBefore) < TURN_MAX_MS) return;
      clearInterval(overdue);
      log.warn("turn ran past its limit, ending it", {
        agentId: this.o.agentId,
        turnMaxMs: TURN_MAX_MS,
      });
      void this.adapter.abort().catch(() => {});
    }, 1_000);
    try {
      // `legacyStream` passes an event's `raw` through only for the harness id "pi". Pi's host
      // events are Pi's own, so they are shown as "pi" here. Under its own id, "pi-host" (which
      // keeps its setup snapshots apart), every event was rebuilt from the neutral fields:
      // `agent_end` carried no messages, and the transcript of every host agent was empty. Claude's
      // events are neutral already, and are shown as Claude Code's.
      const shown = {
        id: this.adapter.shownAs,
        runTurn: (input: HostTurnInput) => this.adapter.runTurn(input),
      } as unknown as Parameters<typeof legacyStream>[0];
      const input: HostTurnInput = { message, turnId: opts.turnId };
      yield* legacyStream(shown, input);
    } finally {
      clearInterval(overdue);
      // Revert any host the operator approved for this turn only. The SDK does this at the end of
      // its own `prompt()`, which this loop never calls, so without it a one-shot approval and its
      // credential stayed open for good.
      await this.egressGate?.endTurn().catch(() => {});
    }
  }

  steer(message: string): Promise<void> {
    return this.adapter.steer(message);
  }

  abort(): Promise<void> {
    return this.adapter.abort();
  }

  resolvePermission(requestId: string, decision: PermissionDecision): Promise<void> {
    return this.adapter.resolvePermission(requestId, decision);
  }

  listPendingPermissions(): Promise<PendingPermission[]> {
    return this.adapter.listPendingPermissions();
  }

  isBusy(): Promise<boolean> {
    return this.adapter.isBusy();
  }

  async getState(): Promise<{ isStreaming: boolean }> {
    return { isStreaming: await this.adapter.isBusy() };
  }

  async getMessages(): Promise<Message[]> {
    return (await this.adapter.messages()) as Message[];
  }

  getLastAssistantText(): Promise<string | null> {
    return this.adapter.lastText();
  }

  async getSessionStats(): Promise<SessionStats> {
    const [all, { tokens, cost }] = await Promise.all([
      this.adapter.messages(),
      this.adapter.totals(),
    ]);
    const messages = all as Message[];
    const count = (role: string) => messages.filter((m) => m.role === role).length;
    const toolCalls = messages.reduce(
      (n, m) =>
        m.role === "assistant" ? n + m.content.filter((p) => p.type === "toolCall").length : n,
      0,
    );
    return {
      sessionId: this.o.agentId,
      userMessages: count("user"),
      assistantMessages: count("assistant"),
      toolCalls,
      toolResults: count("toolResult"),
      totalMessages: messages.length,
      tokens,
      cost,
    };
  }

  /**
   * Release the agent: stop its loop, close its sandbox and drop its conversation. The engine
   * closes an agent only to release it.
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.adapter.gate.open();
    await this.adapter.close().catch((err: unknown) => {
      log.warn("closing the loop failed", {
        agentId: this.o.agentId,
        error: errorMessage(err),
      });
    });
    const ws = this.ws;
    await ws.making?.catch(() => undefined);
    const { box, known } = ws;
    if (await ws.leave(this.o.agentId)) {
      await box?.close().catch(() => {});
      if (!box && known) {
        // Brought back after a restart and never reconnected: no tool call has run since. Its
        // sandbox is still there, so close it by id.
        await closeSandbox(providerFromConfig(loadProjectConfig()), known).catch((err: unknown) => {
          log.warn("could not close the agent's sandbox", {
            agentId: this.o.agentId,
            sandboxId: known,
            error: errorMessage(err),
          });
        });
      }
    }
    await this.adapter.drop();
  }
}

/** Whether the engine's agent runs its loop in alineod. */
export function isHost(agent: unknown): agent is HostAgent {
  return agent instanceof HostAgent;
}
