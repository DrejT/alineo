/**
 * A scriptable stand-in for the `alineo` SDK, installed by setup.ts via `mock.module`.
 *
 * `FakeAgent` mirrors the slice of the `Alineo` instance API alineod calls; `FakeAlineo` mirrors
 * the static constructors (`start` / `reattach` / `resume`). Every agent ever created is kept in
 * `fakeSdk.sandboxes` by sandbox ID, standing in for containers that outlive alineod's process —
 * which is what `reattach`/`resume` look up.
 */
import { readFileSync } from "node:fs";
import type { Memory, ResourceRef } from "@alineo-labs/memory";

export interface FakeEvent {
  type: string;
  [key: string]: unknown;
}

export interface FakeTurn {
  /** Stream events yielded before the turn ends. Default: one `text` delta. */
  events?: FakeEvent[];
  /** Held open until this resolves, after the events are yielded. */
  gate?: Promise<void>;
  /** Final assistant text. Default: `reply: <message>`. */
  text?: string | null;
  /** If set, the stream throws this after the gate; `text` (default null) is left as partial output. */
  error?: string;
  /**
   * Pi's message history at the end of the turn. When set, the stream yields a final `agent_end`
   * event carrying it, and `getMessages()` returns it. A last assistant message with
   * `stopReason: "error"` stands in for a model API that refused the request: the stream still
   * ends normally, as it does with the real Pi.
   */
  endMessages?: unknown[];
  /**
   * Stands in for the SDK's inactivity timeout: after the gate, the stream throws
   * `PromptTimeoutError` while Pi keeps working — `streaming` stays true until the test sets
   * `lastText` and flips `streaming` to false.
   */
  detach?: boolean;
  /**
   * Stands in for the bridge process dying mid-stream: after the gate, the stream throws
   * `BridgeDisconnectedError` (M2.1) — the real `sseStream()`'s own distinction between a raw
   * connection close and the bridge's `[DONE]` sentinel, collapsed here to one flag since the
   * fake has no actual HTTP stream to close. `streaming` stays true (same reasoning as
   * `detach`) until the test flips it, standing in for "the new process after a restart."
   */
  disconnect?: boolean;
  /**
   * With `error`: throw it only for the first N prompts, then behave as a normal turn. Stands in
   * for a provider that answers 429 a few times and then recovers.
   */
  failTimes?: number;
}

export interface SpawnOpts {
  spawnDepth?: number;
  maxAgents?: number;
  snapshotId?: string;
}

let sandboxCounter = 0;

export class FakeAgent {
  readonly sandboxId: string;
  readonly name: string;
  readonly runId: string;
  /** Set from `opts.memory` by every constructor below, like the real `Alineo.memory`. */
  memory?: Memory;
  readonly resourceId: string;
  readonly teamId: string | undefined;
  /** The `env` of the spec this agent was last started, forked or resumed with. */
  env: Record<string, unknown> = {};
  /** Like the real `Alineo.restore`: set by a test standing in for a restore-from-checkpoint. */
  restore?: { fromVolumes: boolean };

  readonly prompts: string[] = [];
  readonly steered: string[] = [];
  /** Every `resolvePermission` call, in order. */
  readonly permissionAnswers: Array<{ requestId: string; decision: unknown }> = [];
  readonly files = new Map<string, string>();
  readonly spawns: Array<{
    specPath: string;
    opts: SpawnOpts;
    snapshotId?: string;
    child: FakeAgent;
  }> = [];

  turn: FakeTurn = {};
  /** How many prompts have failed on `turn.error` so far. Used by `FakeTurn.failTimes`. */
  failures = 0;
  lastText: string | null = null;
  /** What alineod passed as `egressWebhookUrl` to `Alineo.start()`. */
  egressWebhookUrl: string | undefined;
  /** The fake egress gate (see `FakeAlineo.start`), and the decisions it received. */
  egressGate: { notifyDenied(host: string): void } | undefined;
  readonly egressDecisions: Array<[string, string]> = [];
  /** What `getMessages()` returns. Set by a turn's `endMessages`, or directly by a test. */
  messages: unknown[] = [];
  streaming = false;
  paused = false;
  aborted = false;
  /** abort() is accepted but the turn keeps running, until the bridge is restarted. */
  ignoresAbort = false;
  closed = false;

  steerError?: Error;
  pauseError?: Error;
  hangSessionStats = false;
  /** getState() never answers (an unresponsive bridge). A paused agent never answers either. */
  hangState = false;
  /** The bridge's ready probe fails (e.g. the bridge process died while the container was frozen). */
  bridgeDown = false;
  /** pausePermissionTimers() never answers (a stuck bridge RPC). */
  hangPermissionPause = false;

  readonly permissionTimerCalls: string[] = [];
  readonly adapter = {
    waitReady: async (_timeoutMs?: number): Promise<void> => {
      if (this.bridgeDown) throw new Error("alineo-bridge did not become ready");
    },
    pausePermissionTimers: async (): Promise<void> => {
      this.permissionTimerCalls.push("pause");
      if (this.hangPermissionPause) await new Promise<void>(() => {});
    },
    resumePermissionTimers: async (): Promise<void> => {
      this.permissionTimerCalls.push("resume");
    },
  };

  /** Set to hold every snapshot of this sandbox in flight. The `committing` guard catches overlap. */
  forkGate?: Promise<void>;
  private committing = false;
  /** Set to hold every start from a snapshot of this sandbox, after the snapshot is taken. */
  spawnGate?: Promise<void>;
  /** The id of every snapshot taken of this sandbox. */
  readonly snapshots: string[] = [];
  /** Set to make every snapshot of this sandbox fail. */
  snapshotError?: Error;
  /** Set by a test standing in for an agent with `checkpoint: true`. */
  volumes?: unknown[];

  /** Same idea as `forkGate`/`forking`, for `sandbox.pause()`/`.resume()` — catches a concurrent
   *  pause/resume landing on this sandbox while the other is still in flight (agent-lock.ts is
   *  what's supposed to prevent that). */
  pauseGate?: Promise<void>;
  resumeGate?: Promise<void>;
  private pauseOrResumeInFlight = false;
  /** How many times sandbox.pause()/.resume() actually ran — for asserting a cached idempotent
   *  replay didn't re-execute the side effect (as opposed to the command's own no-op guard,
   *  which would also skip re-pausing an already-paused agent with no idempotency involved). */
  pauseCallCount = 0;
  resumeCallCount = 0;

  readonly sandbox = {
    pause: async (): Promise<void> => {
      if (this.pauseOrResumeInFlight) {
        throw new Error(`concurrent pause()/resume() on ${this.sandboxId}`);
      }
      this.pauseOrResumeInFlight = true;
      this.pauseCallCount++;
      try {
        if (this.pauseGate) await this.pauseGate;
        if (this.pauseError) throw this.pauseError;
        this.paused = true;
      } finally {
        this.pauseOrResumeInFlight = false;
      }
    },
    resume: async (): Promise<void> => {
      if (this.pauseOrResumeInFlight) {
        throw new Error(`concurrent pause()/resume() on ${this.sandboxId}`);
      }
      this.pauseOrResumeInFlight = true;
      this.resumeCallCount++;
      try {
        if (this.resumeGate) await this.resumeGate;
        this.paused = false;
      } finally {
        this.pauseOrResumeInFlight = false;
      }
    },
    writeFile: async (path: string, content: string): Promise<void> => {
      this.files.set(path, content);
    },
    checkpoint: async (): Promise<string> => {
      // Stands in for the real bug (opensandbox-group/OpenSandbox#1831): a second commit of this
      // sandbox while the first is still in flight is exactly what corrupts a real Docker-runtime
      // snapshot. snapshot-group.ts is what's supposed to prevent two from ever overlapping.
      if (this.committing) {
        throw new Error(`concurrent snapshot of ${this.sandboxId} — OpenSandbox#1831`);
      }
      this.committing = true;
      try {
        if (this.forkGate) await this.forkGate;
        if (this.snapshotError) throw this.snapshotError;
        // OpenSandbox refuses to snapshot a paused sandbox (verified live — V1).
        if (this.paused) {
          throw new Error(
            'OpenSandboxError: {"code":"SNAPSHOT::INVALID_SOURCE_STATE","message":"Snapshot can only be created from a Running sandbox."}',
          );
        }
        const id = `snap-${this.sandboxId}-${this.snapshots.length + 1}`;
        this.snapshots.push(id);
        return id;
      } finally {
        this.committing = false;
      }
    },
    // Set for real in the constructor below, once `this.sandboxId` itself is assigned — this
    // object literal is a class field initializer, which runs before the constructor body.
    sandboxId: "",
  };

  /** Same derivation as the real `Alineo.resourceRef`: `resourceId ?? name`, plus `teamId`. */
  get resourceRef(): ResourceRef {
    return { resourceId: this.resourceId, teamId: this.teamId };
  }

  constructor(opts: {
    name: string;
    runId: string;
    sandboxId?: string;
    resourceId?: string;
    teamId?: string;
  }) {
    this.name = opts.name;
    this.resourceId = opts.resourceId ?? opts.name;
    this.teamId = opts.teamId;
    this.runId = opts.runId;
    this.sandboxId = opts.sandboxId ?? `sb-${++sandboxCounter}`;
    this.sandbox.sandboxId = this.sandboxId;
    if (fakeSdk.nextTurn) {
      this.turn = fakeSdk.nextTurn;
      fakeSdk.nextTurn = undefined;
    }
    fakeSdk.sandboxes.set(this.sandboxId, this);
  }

  async *prompt(message: string, _opts?: unknown): AsyncGenerator<FakeEvent> {
    this.prompts.push(message);
    if (fakeSdk.costPerTurn !== undefined) this.costUsd += fakeSdk.costPerTurn;
    const turn = this.turn;
    this.streaming = true;
    let detached = false;
    try {
      for (const ev of turn.events ?? [{ type: "text", text: "…" }]) yield ev;
      if (turn.gate) await turn.gate;
      if (turn.detach) {
        detached = true;
        const err = new Error("Prompt produced no activity for 180s");
        err.name = "PromptTimeoutError";
        throw err;
      }
      if (turn.disconnect) {
        detached = true;
        const err = new Error("Bridge connection closed before signalling done");
        err.name = "BridgeDisconnectedError";
        throw err;
      }
      if (turn.error && (turn.failTimes === undefined || this.failures < turn.failTimes)) {
        this.failures++;
        this.lastText = turn.text ?? null;
        throw new Error(turn.error);
      }
      this.lastText = turn.text === undefined ? `reply: ${message}` : turn.text;
      if (turn.endMessages) {
        this.messages = turn.endMessages;
        yield { type: "agent_end", messages: turn.endMessages };
      }
    } finally {
      if (!detached) this.streaming = false;
    }
  }

  async resolvePermission(requestId: string, decision: unknown): Promise<void> {
    if (requestId === "unknown") throw new Error(`no pending permission request ${requestId}`);
    this.permissionAnswers.push({ requestId, decision });
  }

  async steer(message: string): Promise<void> {
    if (this.steerError) throw this.steerError;
    this.steered.push(message);
  }

  async abort(): Promise<void> {
    this.aborted = true;
    if (!this.ignoresAbort) this.streaming = false;
  }

  async close(): Promise<void> {
    this.closed = true;
    fakeSdk.sandboxes.delete(this.sandboxId);
  }

  async getLastAssistantText(): Promise<string | null> {
    return this.lastText;
  }

  async getMessages(): Promise<unknown[]> {
    return this.messages;
  }

  /** A harness other than Pi: `getState()` is Pi's, so it rejects, while `isBusy()` answers. */
  noPiState = false;

  async getState(): Promise<{ isStreaming: boolean }> {
    if (this.noPiState) throw new Error("The claude-code harness does not support getState");
    if (this.paused || this.hangState) return new Promise(() => {});
    return { isStreaming: this.streaming };
  }

  async isBusy(): Promise<boolean> {
    if (this.paused || this.hangState) return new Promise(() => {});
    return this.streaming;
  }

  /** The running model cost, when `fakeSdk.costPerTurn` is set. */
  costUsd = 0;

  async getSessionStats(): Promise<unknown> {
    if (this.hangSessionStats) return new Promise(() => {});
    if (fakeSdk.costPerTurn === undefined) return { totalTokens: 42 };
    return { totalTokens: 42, cost: this.costUsd, tokens: { total: 42 } };
  }

  async spawn(specPath: string, opts: SpawnOpts = {}): Promise<FakeAgent> {
    fakeSdk.spawnCheck(opts);
    // Like the real fork: with no snapshot given it takes one itself.
    if (opts.snapshotId === undefined) await this.sandbox.checkpoint();
    else if (!this.snapshots.includes(opts.snapshotId)) {
      throw new Error(`${opts.snapshotId} is not a checkpoint of ${this.sandboxId}`);
    }
    if (this.spawnGate) await this.spawnGate;
    const spec = JSON.parse(readFileSync(specPath, "utf8")) as {
      name?: string;
      resourceId?: string;
      teamId?: string;
      env?: Record<string, unknown>;
    };
    // Like the real SDK, a forked child gets its own correlation runId — not alineod's run.
    const child = new FakeAgent({
      name: spec.name ?? "agent",
      runId: `sdk-${crypto.randomUUID()}`,
      resourceId: spec.resourceId,
      teamId: spec.teamId,
    });
    // What `Alineo.spawn()` does: inherit the parent's `.memory`, then fork the parent's scope
    // into the child's (packages/agent/src/agent/agent.ts + factory.ts's forkChildMemory).
    // Without a `.memory` on the parent this is a no-op — which is exactly the bug alineod had
    // before it passed one in.
    child.memory = this.memory;
    child.env = spec.env ?? {};
    if (this.memory) await this.memory.fork(this.resourceRef, child.resourceRef.resourceId);
    const { snapshotId, ...budget } = opts;
    this.spawns.push({ specPath, opts: budget, snapshotId, child });
    return child;
  }
}

/** The SDK's own budget refusals (packages/agent/src/agent/{validation,factory}.ts), reproduced verbatim. */
function sdkSpawnCheck(opts: SpawnOpts): void {
  if (opts.spawnDepth === undefined || !Number.isInteger(opts.spawnDepth) || opts.spawnDepth <= 0) {
    throw new Error(
      `Alineo.spawn() refused: spawn depth must be a positive integer (got ${opts.spawnDepth ?? "unset"}). ` +
        `Set "spawnDepth" in this agent's spec, or pass { spawnDepth } explicitly.`,
    );
  }
  if (opts.maxAgents === 0) {
    throw new Error(`Alineo.spawn() refused: max-agents budget exhausted (0 remaining).`);
  }
}

export const fakeSdk = {
  sandboxes: new Map<string, FakeAgent>(),
  /** Applied to the next FakeAgent constructed (start or spawn), then cleared. */
  nextTurn: undefined as FakeTurn | undefined,
  /** Each turn adds this to the agent's reported cost. Unset: the stats report no cost. */
  costPerTurn: undefined as number | undefined,
  startGate: undefined as Promise<void> | undefined,
  startError: undefined as Error | undefined,
  reattachFails: new Set<string>(),
  /** Fails the first reattach call for this sandbox, then succeeds — a transient hiccup, not a dead bridge. */
  reattachFailsOnce: new Set<string>(),
  resumeFails: new Set<string>(),
  /** Holds every resume() open until it resolves, to land something else while one is in flight. */
  resumeGate: undefined as Promise<void> | undefined,
  /** Resume fails the way a transient outage does (OpenSandbox unreachable), not "not found". */
  resumeUnavailable: new Set<string>(),
  /** durability-roadmap M3, 3.4: simulates resumeAgent()'s real restore-from-checkpoint
   *  fallback (packages/agent, 3.3) — the container was gone entirely, so resume() provisioned
   *  a *different* sandbox instead of reconnecting to the requested one. Maps the requested
   *  (now-gone) sandboxId to the FakeAgent standing in for the fresh one. */
  resumeOntoNewSandbox: new Map<string, FakeAgent>(),
  /** Same idea, for Alineo.reattach() — found live on my-vps, 2026-10-04: reattachAgent() got
   *  the identical restore fallback in 3.3, and the real bug this caught (reattachOne()'s
   *  sandboxId-change check only ran after resume(), never after reattach()) could only be
   *  reproduced with this. */
  reattachOntoNewSandbox: new Map<string, FakeAgent>(),
  calls: {
    start: 0,
    reattach: [] as string[],
    reattachOpts: [] as Array<Record<string, unknown> | undefined>,
    resume: [] as string[],
  },
  spawnCheck: sdkSpawnCheck as (opts: SpawnOpts) => void,
  reset(): void {
    this.nextTurn = undefined;
    this.costPerTurn = undefined;
    this.startGate = undefined;
    this.startError = undefined;
    this.reattachFails.clear();
    this.reattachFailsOnce.clear();
    this.resumeFails.clear();
    this.resumeGate = undefined;
    this.resumeUnavailable.clear();
    this.resumeOntoNewSandbox.clear();
    this.reattachOntoNewSandbox.clear();
    this.calls = { start: 0, reattach: [], reattachOpts: [], resume: [] };
    this.spawnCheck = sdkSpawnCheck;
  },
};

export const FakeAlineo = {
  async start(
    spec: { name?: string; resourceId?: string; teamId?: string; env?: Record<string, unknown> },
    opts: {
      runId: string;
      memory?: Memory;
      onEgressRequest?: (req: { host: string; since: number }) => Promise<string> | string;
      egressWebhookUrl?: string;
    },
  ): Promise<FakeAgent> {
    fakeSdk.calls.start++;
    if (fakeSdk.startGate) await fakeSdk.startGate;
    if (fakeSdk.startError) throw fakeSdk.startError;
    const agent = new FakeAgent({
      name: spec.name ?? "agent",
      runId: opts.runId,
      resourceId: spec.resourceId,
      teamId: spec.teamId,
    });
    agent.memory = opts.memory;
    agent.env = spec.env ?? {};
    agent.egressWebhookUrl = opts.egressWebhookUrl;
    // Stands in for the SDK's EgressApprovalGate: each reported host goes to alineod's handler, and
    // the decision it settles on is recorded.
    const handler = opts.onEgressRequest;
    if (handler) {
      agent.egressGate = {
        notifyDenied: (host: string) => {
          void Promise.resolve(handler({ host, since: Date.now() })).then((d) =>
            agent.egressDecisions.push([host, d]),
          );
        },
      };
    }
    return agent;
  },

  async reattach(sandboxId: string, opts?: Record<string, unknown>): Promise<FakeAgent> {
    fakeSdk.calls.reattach.push(sandboxId);
    fakeSdk.calls.reattachOpts.push(opts);
    const restored = fakeSdk.reattachOntoNewSandbox.get(sandboxId);
    if (restored) {
      restored.memory = (opts as { memory?: Memory } | undefined)?.memory;
      return restored;
    }
    const agent = fakeSdk.sandboxes.get(sandboxId);
    // The real reattach probes the bridge, which a frozen container can't answer.
    const probeFails = agent?.paused && !opts?.skipReadyCheck;
    if (fakeSdk.reattachFailsOnce.delete(sandboxId)) {
      throw new Error(`sandbox ${sandboxId} reported Paused transiently`);
    }
    // What OpenSandbox's client throws for a sandbox that no longer exists.
    if (!agent) {
      throw new Error(
        JSON.stringify({
          code: "DOCKER::SANDBOX_NOT_FOUND",
          message: `Sandbox ${sandboxId} not found.`,
        }),
      );
    }
    if (fakeSdk.reattachFails.has(sandboxId) || probeFails) {
      throw new Error(`bridge in ${sandboxId} did not answer`);
    }
    agent.memory = (opts as { memory?: Memory } | undefined)?.memory;
    return agent;
  },

  async resume(
    sandboxId: string,
    opts?: { memory?: Memory; spec?: { env?: Record<string, unknown> } },
  ): Promise<FakeAgent> {
    fakeSdk.calls.resume.push(sandboxId);
    if (fakeSdk.resumeGate) await fakeSdk.resumeGate;
    const restored = fakeSdk.resumeOntoNewSandbox.get(sandboxId);
    if (restored) {
      restored.memory = opts?.memory;
      return restored;
    }
    const agent = fakeSdk.sandboxes.get(sandboxId);
    if (fakeSdk.resumeUnavailable.has(sandboxId)) {
      throw new Error("Unable to connect. Is the computer able to access the url?");
    }
    if (!agent || fakeSdk.resumeFails.has(sandboxId)) {
      // What OpenSandbox's client really throws: the raw response body as the message.
      throw new Error(
        JSON.stringify({
          code: "DOCKER::SANDBOX_NOT_FOUND",
          message: `Sandbox ${sandboxId} not found.`,
        }),
      );
    }
    // Restarting the bridge execs into the container, which fails while it's frozen.
    if (agent.paused) throw new Error(`sandbox ${sandboxId} is paused`);
    agent.bridgeDown = false;
    // A resumed bridge is a fresh process — whatever made the old one unresponsive (hangState)
    // is gone with it, the same way bridgeDown clears above.
    agent.hangState = false;
    agent.memory = opts?.memory;
    agent.env = opts?.spec?.env ?? agent.env;
    return agent;
  },
};
