import { WorkflowError, type IStorageAdapter, type SandboxHandle } from "@alineo-labs/core";
import type { Memory, ResourceRef } from "@alineo-labs/memory";
import { resourceRefOf } from "@alineo-labs/schema";
import type { HarnessAdapter, HarnessRegistry } from "../harness";
import type { AgentSpec } from "../schema";
import type { Volume } from "@alineo-labs/sandbox";
import type { AlineoAgentConfig } from "../config";
import type {
  AgentStream,
  CompactResult,
  PendingPermission,
  PermissionDecision,
  PiMessage,
  PiModel,
  PiSessionState,
  PiSlashCommand,
  SessionStats,
  ThinkingLevel,
} from "../types";
import * as factory from "./factory";
import * as sessionControl from "./session-control";
import * as model from "./model";
import * as introspection from "./introspection";
import * as lifecycle from "./lifecycle";
import type { EgressApprovalGate, EgressRequest, EgressRequestHandler } from "./egress-approval";

export { resolveParentSpawnDepth, resolveParentMaxAgents } from "./validation";

/**
 * A live AI coding agent running inside an OpenSandbox container.
 *
 * Wraps a Pi CLI process (`pi --mode rpc --approve`) in an HTTP bridge so the
 * host can send prompts and receive streamed responses over a stable API,
 * while Pi manages its own tool use, file writes, and code execution inside the
 * sandbox.
 *
 * Create an agent with `Alineo.start(spec)`. Always call `close()` when done
 * to release the underlying sandbox container.
 *
 * @example
 * ```ts
 * import { Alineo } from "alineo";
 *
 * const spec = await Bun.file("./agents/my-agent.json").json();
 * const agent = await Alineo.start(spec, { adapter });
 * try {
 *   for await (const chunk of agent.prompt("Explain this codebase")) {
 *     process.stdout.write(chunk);
 *   }
 * } finally {
 *   await agent.close();
 * }
 * ```
 */
export class Alineo {
  /** OpenSandbox container ID for this agent's sandbox. */
  readonly sandboxId: string;
  readonly name: string;
  /**
   * Direct access to the underlying `SandboxHandle` — full alineo SandboxHandle API, bypasses Pi.
   * Use this to read or write files, run shell commands, or inspect container state
   * independently of the Pi conversation.
   */
  readonly sandbox: SandboxHandle;
  /**
   * `true` when this agent was loaded from a cached snapshot (fast path).
   * `false` on the first load for a given spec, or after `{ rebuild: true }`.
   */
  readonly fromSnapshot: boolean;

  /**
   * The harness this agent runs, as the harness-neutral interface. For a harness's own
   * methods use `harness()`.
   */
  readonly adapter: HarnessAdapter;
  /** @internal The last assistant text of a harness that has no query for it. */
  lastText?: string;
  env: Record<string, string>;
  /**
   * Identifies the logical run this agent's sandbox belongs to — see
   * `SandboxDetails.runId`. Always present; a fresh `crypto.randomUUID()` if not
   * explicitly passed to `start()`/`resume()`. A child from `.spawn()` (and
   * transitively, `alineo spawn`) always inherits its parent's `runId`.
   */
  readonly runId: string;
  /**
   * Optional provider-agnostic memory (`@alineo-labs/memory`), wired in via `opts.memory` on
   * `start()`/`resume()`/`attach()`. `undefined` unless explicitly configured — `alineo` never
   * constructs a `Memory` on your own behalf, matching this package's "own the pipeline,
   * don't assume a backend" design. `spawn()` carries the parent's `memory` (if any) onto the
   * child automatically, the same way it force-computes spawn-depth rather than reading it
   * back off the child's own spec.
   */
  memory?: Memory;

  /**
   * Durable team identity for `.resourceRef` — see `AgentSpec.teamId`. `undefined` unless the
   * spec this agent was loaded from set it.
   */
  readonly teamId: string | undefined;

  /**
   * Durable resource identity for `.resourceRef` — see `AgentSpec.resourceId`. Deliberately
   * separate from `.name`: for a spawned child specifically, `.name` gets overwritten to the
   * forked sandbox's auto-generated ledger name (`fork-<parent>-<id>`), which is NOT what
   * memory should be scoped by — see `AgentSpec.resourceId`'s own doc comment for why.
   */
  readonly resourceId: string;

  /**
   * Convenience `ResourceRef` scoping `.memory` calls to this agent. `resourceId`/`teamId`
   * come from `AgentSpec.resourceId`/`AgentSpec.teamId` (`resourceId` defaulting to this
   * agent's `name` when unset) — `start()`/`resume()`/`spawn()` also thread both into the
   * ledger (see each field's own doc comment) so this getter and the agent's own episodic
   * history stay consistent, including across a spawned child whose `.name` differs from its
   * memory identity.
   *
   * Only meaningful once `.memory` is set; pass a different `ResourceRef` explicitly to
   * `.memory` methods instead if this agent's resourceId/teamId aren't the identity you want.
   */
  get resourceRef(): ResourceRef {
    return { resourceId: this.resourceId, teamId: this.teamId };
  }

  /**
   * Present when the spec has `approval: "hold"` credential bindings — the out-of-process
   * gate that holds the sandbox's egress to those hosts until `onEgressRequest` approves.
   * Stopped by `close()`.
   */
  readonly egressGate?: EgressApprovalGate;
  /**
   * Set when `resume()` or `reattach()` found the sandbox gone and returned an agent on a fresh
   * one. `fromVolumes` says whether its files and harness session came back (the agent had
   * `checkpoint: true`) or it is blank. Absent on every other agent.
   */
  readonly restore?: factory.AgentRestore;
  /**
   * The persistent volumes this agent's files and harness session live on, when it has any
   * (`AgentSpec.checkpoint`). A new sandbox that replaces a lost one mounts the same ones.
   */
  readonly volumes?: Volume[];
  /**
   * The permission policy this agent runs under, as its spec gives it. After a spawn this
   * includes `inherited`: the policies of every ancestor, which the child can never loosen.
   */
  readonly permissions?: AgentSpec["permissions"];

  private constructor(r: factory.AgentConstructorArgs) {
    this.sandbox = r.sandbox;
    this.sandboxId = r.sandbox.sandboxId;
    this.name = r.spec.name;
    this.teamId = r.spec.teamId;
    this.resourceId = resourceRefOf(r.spec).resourceId;
    this.adapter = r.adapter;
    this.env = r.env;
    this.fromSnapshot = r.fromSnapshot;
    this.runId = r.runId;
    this.egressGate = r.egressGate;
    this.restore = r.restore;
    this.volumes = r.volumes;
    this.permissions = r.spec.permissions;
  }

  /** Egress requests currently awaiting a decision (see `AgentSpec.env` `approval: "hold"`). */
  pendingEgressRequests(): EgressRequest[] {
    return this.egressGate?.pending() ?? [];
  }

  /**
   * Validate `spec` and return a fully initialised `Alineo`.
   *
   * `spec` is an already-parsed object, not a file path — `alineo` no longer does its own
   * file I/O here (see #184). Read one from disk yourself first (`await
   * Bun.file(path).json()`), fetch it over HTTP, pull it from a database, or build it
   * programmatically — however you get it, pass the object. It's validated internally
   * regardless (via `validateAgentSpec()`), so a raw `JSON.parse()`'d object works fine; you
   * don't need to call `validateAgentSpec()` yourself first unless you want validation errors
   * to surface before any sandbox/network work starts.
   *
   * On first start the Pi CLI is installed inside a `node:22` sandbox, then
   * the sandbox is checkpointed. Subsequent `start()` calls for the same spec
   * restore from that snapshot — skipping the install and starting in ~3s instead
   * of ~90s.
   *
   * Pass `{ rebuild: true }` to force a full reinstall (e.g. after changing
   * the spec's `packages` or `harnessVersion`).
   *
   * Pass `{ spawnDepth }` to override the spec's own `spawnDepth` (e.g. a
   * `--depth` CLI flag) — standard flag-beats-config precedence. Same for
   * `{ maxAgents }` and `--max`.
   *
   * Reports timing for each phase through `@alineo-labs/logger` (component `agent`, tagged with
   * the spec `name`). Silent by default — set `ALINEO_LOG_LEVEL=info` to see it.
   */
  static async start(
    spec: AgentSpec | Record<string, unknown>,
    opts: {
      adapter: IStorageAdapter;
      rebuild?: boolean;
      spawnDepth?: number;
      maxAgents?: number;
      runId?: string;
      /** Wire a `Memory` instance onto the returned agent — see `Alineo.memory`. */
      memory?: Memory;
      /**
       * Skip `alineo.config.json` discovery and use this instead — for embedded callers and
       * tests that must not depend on the working directory.
       */
      config?: AlineoAgentConfig;
      /**
       * Share the setup snapshot only with agents started with the same scope. Set it when one
       * process starts agents for different owners: setup steps can leave private data (a cloned
       * repository) in the snapshot. Unset: shared by every agent with the same spec name and setup.
       */
      snapshotScope?: string;
      /**
       * Drive the agent with this harness instead of the one `spec.harness` names. For a program
       * that runs the agent's loop itself and uses the sandbox only for its tools: an adapter
       * whose `install`, `configure` and `start` do nothing leaves a sandbox with the spec's setup,
       * volumes and credential bindings, and no agent process in it. One instance serves one agent.
       *
       * @experimental The harness layer is being built. Expect changes before it is stable.
       */
      harness?: HarnessAdapter;
      /**
       * Required when the spec has `approval: "hold"` credential bindings — decides each
       * first outbound request to a held host: return `"allow-once"` (reverts at turn end),
       * `"allow-always"` (permanent for this agent's life), or `"deny"`. Enforcement is
       * out-of-process at the egress sidecar; a compromised agent cannot skip it.
       */
      onEgressRequest?: EgressRequestHandler;
      /**
       * Where the egress sidecar sends its deny webhook. Unset: the gate opens its own listener
       * at `172.17.0.1` (or `ALINEO_EGRESS_APPROVAL_HOST`). Set it when that address is not
       * reachable from the sandbox, and pass each denied hostname the URL receives to
       * `agent.egressGate.notifyDenied()`.
       */
      egressWebhookUrl?: string;
    },
  ): Promise<Alineo> {
    const r = await factory.loadAgent(spec, opts);
    const agent = new Alineo(r);
    agent.memory = opts.memory;
    return agent;
  }

  /**
   * Reconnect to a previously-created agent whose host process has exited.
   *
   * The sandbox container must still be running. Pi and any installed packages
   * are already present — only the bridge process needs to be restarted.
   * Pi is started with `--continue` so it resumes the most recent session.
   *
   * **Kills and restarts the bridge process** — anything mid-flight when the previous host
   * process exited (a streaming turn, a tool call parked on a human decision) is dropped.
   * If the bridge might still be alive and you'd rather preserve that, try `Alineo.reattach()`
   * first and fall back to this only if it fails (e.g. the whole sandbox — not just this
   * process — actually restarted).
   *
   * @param sandboxId  The sandbox ID returned by the original `Alineo.start()`.
   * @param opts.spec  An already-parsed agent spec object — skips file I/O entirely, same as
   *   `start()`. Takes precedence over `opts.specPath` if both are set.
   * @param opts.specPath  Path to the agent spec JSON, read and validated internally. If
   *   neither `opts.spec` nor `opts.specPath` is set, the ledger is queried for the sandbox's
   *   name and the spec is read from `./agents/<name>.json` — this fallback is the one thing
   *   `resume()` can do that `start()` can't, since a resumed sandbox's original spec may not be
   *   in memory anywhere the caller can hand it over.
   *
   * @example
   * ```ts
   * // Original process:
   * const spec = await Bun.file("./agents/hello-agent.json").json();
   * const agent = await Alineo.start(spec, { adapter });
   * console.log(agent.sandboxId); // save this
   * // ... process exits ...
   *
   * // New process:
   * const agent = await Alineo.resume(savedSandboxId, { adapter });
   * for await (const chunk of agent.prompt("What did we discuss earlier?")) {
   *   process.stdout.write(chunk);
   * }
   * await agent.close();
   * ```
   */
  static async resume(
    sandboxId: string,
    opts: {
      adapter: IStorageAdapter;
      spec?: AgentSpec | Record<string, unknown>;
      specPath?: string;
      runId?: string;
      /** Wire a `Memory` instance onto the returned agent — see `Alineo.memory`. */
      memory?: Memory;
      /**
       * Skip `alineo.config.json` discovery and use this instead — for embedded callers and
       * tests that must not depend on the working directory.
       */
      config?: AlineoAgentConfig;
      /** See `Alineo.start()`. Used when the sandbox is gone and a new one replaces it. */
      snapshotScope?: string;
      /** See `Alineo.start()`. */
      harness?: HarnessAdapter;
    },
  ): Promise<Alineo> {
    const r = await factory.resumeAgent(sandboxId, opts);
    const agent = new Alineo(r);
    agent.memory = opts.memory;
    return agent;
  }

  /**
   * Reconnect to a previously-created agent WITHOUT restarting its bridge — the crash-only
   * counterpart to `resume()`. Use this when the caller's own process exited or restarted
   * (e.g. a control-plane daemon coming back up) but has good reason to believe the sandbox,
   * and the bridge process inside it, never stopped: nothing here kills or re-execs anything.
   * `sb.proxy()` is a pure URL lookup, so the only network activity is re-deriving the proxy
   * URL and one health-check request.
   *
   * The returned `Alineo` is fully functional — `.prompt()`/`.bash()` work exactly as they
   * would have on the original handle, continuing the same Pi conversation, because it's
   * still the same process.
   *
   * **Fails fast (5s) if the bridge doesn't answer** — the container can be `Running` while
   * the bridge process inside it has independently died, and this can't distinguish that from
   * a slow-to-respond-but-fine bridge on its own. On failure, fall back to `Alineo.resume()`.
   *
   * @param sandboxId  The sandbox ID returned by the original `Alineo.start()`/`.spawn()`.
   * @param opts.spec / opts.specPath  Same three-way fallback as `resume()` — see its docs.
   *
   * @example
   * ```ts
   * let agent: Alineo;
   * try {
   *   agent = await Alineo.reattach(savedSandboxId, { adapter });
   * } catch {
   *   agent = await Alineo.resume(savedSandboxId, { adapter }); // bridge really is gone
   * }
   * ```
   */
  static async reattach(
    sandboxId: string,
    opts: {
      adapter: IStorageAdapter;
      spec?: AgentSpec | Record<string, unknown>;
      specPath?: string;
      runId?: string;
      /** Wire a `Memory` instance onto the returned agent — see `Alineo.memory`. */
      memory?: Memory;
      /**
       * Skip `alineo.config.json` discovery and use this instead — for embedded callers and
       * tests that must not depend on the working directory.
       */
      config?: AlineoAgentConfig;
      /** See `Alineo.start()`. Used when the sandbox is gone and a new one replaces it. */
      snapshotScope?: string;
      /** See `Alineo.start()`. */
      harness?: HarnessAdapter;
      /**
       * Don't probe the bridge before returning, and accept a Paused sandbox. For a paused
       * sandbox, whose frozen bridge can't answer until `agent.sandbox.resume()` — check it
       * yourself after resuming (`agent.adapter.waitReady()`), and fall back to
       * `Alineo.resume()` if it's gone.
       */
      skipReadyCheck?: boolean;
    },
  ): Promise<Alineo> {
    const r = await factory.reattachAgent(sandboxId, opts);
    const agent = new Alineo(r);
    agent.memory = opts.memory;
    return agent;
  }

  /**
   * Connect to an already-running sandbox WITHOUT touching its Pi bridge — unlike
   * `resume()`, which kills and restarts the bridge process. Use this when you only
   * need `.spawn()`/`.sandbox`, not `.prompt()`/`.bash()`.
   *
   * The main caller is `alineo spawn`: it runs as a fresh CLI process started BY the
   * very Pi bash-tool call it's attaching to (a master agent spawning a child from
   * inside its own turn). Going through `resume()` there would `pkill` the bridge
   * that's currently running the Pi process making the call — self-destructive.
   *
   * The returned `Alineo` has no bridge, so `.prompt()`/`.bash()`/etc. all throw.
   * Its env is read back from `/etc/alineo-env` on the sandbox itself (the ground
   * truth for what's actually running there) rather than re-derived from a spec
   * file, which may not even exist inside this particular sandbox.
   *
   * When `sandboxId` matches `ALINEO_SANDBOX_ID` in this process's own env (true
   * self-attach, e.g. `alineo spawn` running from inside its own container),
   * `/etc/alineo-env` is read straight off the local filesystem instead of via
   * `sb.readFile()`. A self-referential exec call would need this sandbox to
   * reach itself through its own externally-facing bridge IP, which Docker's
   * default bridge network generally can't hairpin back to the originating
   * container — sibling-to-sibling traffic works fine, only this exact
   * self-connect case doesn't, and the caller already has the file locally.
   *
   * `opts.resources` sizes a subsequent `.spawn()`'s forked container — the
   * control API doesn't echo back a running sandbox's own resource limits, so
   * there's no way to discover this agent's *actual* footprint here. Defaults to
   * `alineo.config.json`'s `defaults.resources`, same fallback `Alineo.start()` uses
   * for a spec that doesn't set its own.
   */
  static async attach(
    sandboxId: string,
    opts: {
      adapter: IStorageAdapter;
      name: string;
      resources?: { cpu: string; memory: string; gpu?: string };
      /** Wire a `Memory` instance onto the returned agent — see `Alineo.memory`. */
      memory?: Memory;
      /**
       * Skip `alineo.config.json` discovery and use this instead — for embedded callers and
       * tests that must not depend on the working directory.
       */
      config?: AlineoAgentConfig;
    },
  ): Promise<Alineo> {
    const r = await factory.attachAgent(sandboxId, opts);
    const agent = new Alineo(r);
    agent.memory = opts.memory;
    return agent;
  }

  /**
   * Fork this agent's live sandbox — filesystem, installed packages, checked-out
   * state, everything currently on disk — into a brand-new independent sandbox
   * running its own Pi bridge, per `childSpecPath`. Unlike `Alineo.start()` (always
   * starts from a spec's own snapshot) or `fork()`/`clone()` below (Pi's own
   * conversation-branching — same container, same bridge, new session branch),
   * this is sandbox-level forking: the child sees exactly what this agent's
   * sandbox sees right now, including any uncommitted work.
   *
   * The child's environment is resolved fresh from its OWN spec — nothing is
   * inherited from this agent except the spawn-depth counter, which is
   * force-computed (`current - 1`) regardless of what the child's spec or
   * `opts.spawnDepth` says. Every name this agent's own env declares is also
   * explicitly `unset` in the shell command that starts the child's bridge, since
   * the forked container's OS-level env still carries whatever was baked in at
   * snapshot time independent of what gets written to `/etc/alineo-env`.
   *
   * Refuses immediately unless this agent's own spawn-depth budget
   * (`ALINEO_SPAWN_DEPTH`, or `opts.spawnDepth` to override it) is a positive
   * integer — `0` means no budget left, `undefined` means spawning was never
   * enabled for this agent.
   *
   * If `ALINEO_MAX_AGENTS` (or `opts.maxAgents`) is set, also refuses once it
   * hits `0` — a separate, optional ceiling on total descendants for this
   * lineage, independent of nesting depth. Unset means uncapped for this
   * dimension; only `spawnDepth` gates whether spawning is allowed at all.
   * Not coordinated across sibling branches spawned in parallel.
   *
   * `opts.snapshotId` starts the child from a snapshot that `agent.sandbox.checkpoint()` already
   * took, so several children can share one snapshot.
   *
   * No install/setup steps run — the child inherits Pi (and anything else)
   * already installed on this agent's sandbox. If the child needs packages this
   * agent's own sandbox doesn't have, add them to a setup step on the spec THIS
   * agent was loaded from, not on the child's spec.
   */
  async spawn(
    childSpecPath: string,
    opts: {
      spawnDepth?: number;
      maxAgents?: number;
      harness?: HarnessAdapter;
      snapshotId?: string;
    } = {},
  ): Promise<Alineo> {
    const r = await factory.spawnChild(this, childSpecPath, opts);
    const child = new Alineo(r);
    // Inherited, not re-derived from the child's own spec — same "force-computed, not
    // read back off the child" precedent spawnDepth/maxAgents already set nearby.
    child.memory = this.memory;
    await factory.forkChildMemory(this.memory, this.resourceRef, child);
    return child;
  }

  // --- the harness itself ---

  /**
   * The harness's own adapter, typed for that harness, for what it has and the others do not.
   * `agent.harness("pi")` gives Pi's `exportHtml()`, `cycleModel()`, `getCommands()` and the
   * rest. Throws `CAPABILITY_UNSUPPORTED` when this agent runs a different harness.
   *
   * Prefer the methods on `Alineo` itself where they exist: they work on every harness
   * that declares the capability.
   *
   * @experimental The harness layer is being built. Expect changes before it is stable.
   */
  harness<K extends keyof HarnessRegistry>(id: K): HarnessRegistry[K] {
    if (this.adapter.id !== id) {
      throw new WorkflowError(
        `This agent runs the ${this.adapter.id} harness, not ${String(id)}`,
        "CAPABILITY_UNSUPPORTED",
        { details: { harness: this.adapter.id, requested: String(id) } },
      );
    }
    return this.adapter as HarnessRegistry[K];
  }

  // --- streaming ---

  /** Send a prompt to Pi and stream the response. Pi manages its own session context. */
  prompt(
    message: string,
    opts?: {
      streamingBehavior?: "steer" | "followUp";
      inactivityTimeoutMs?: number;
      /**
       * Auto-resolve each `permission_request` on this stream with the handler's decision,
       * instead of the caller wiring `resolvePermission()` by hand. The
       * `permission_request` / `permission_resolved` events still flow through the stream.
       */
      onPermission?: sessionControl.PermissionHandler;
    },
  ): AgentStream {
    return sessionControl.prompt(this, message, opts);
  }

  /**
   * Run a shell command inside Pi's working context. Not incrementally
   * streamed — Pi returns bash output synchronously, so the full output
   * arrives as a single `text` event once the command completes.
   *
   * @deprecated Use `agent.harness("pi").bash()`. Moves off `Alineo` because only Pi has it.
   */
  bash(command: string): AgentStream {
    return sessionControl.bash(this, command);
  }

  // --- ack-only commands ---

  /** Steer Pi's current response mid-flight. Waits for Pi's RPC acknowledgment. */
  async steer(message: string): Promise<void> {
    return sessionControl.steer(this, message);
  }

  /** Abort Pi's current operation. */
  async abort(): Promise<void> {
    return sessionControl.abort(this);
  }

  /**
   * Resolve a pending `permission_request` from the agent stream — emitted for each gated
   * tool call when `AgentSpec.permissions` is set to something other than `"auto"`.
   *
   * @example
   * ```ts
   * for await (const ev of agent.prompt("Refactor auth")) {
   *   if (ev.type === "permission_request") {
   *     await agent.resolvePermission(ev.requestId, { kind: "once" });
   *   }
   * }
   * ```
   */
  async resolvePermission(requestId: string, decision: PermissionDecision): Promise<void> {
    return sessionControl.resolvePermission(this, requestId, decision);
  }

  /**
   * Tool calls currently paused awaiting a human decision — useful after reconnecting to a
   * session to discover approvals still outstanding. Each entry is resolvable with
   * `resolvePermission(entry.requestId, …)`.
   */
  async listPendingPermissions(): Promise<PendingPermission[]> {
    return sessionControl.listPendingPermissions(this);
  }

  /** Queue a message to be sent to Pi after it finishes its current task. */
  async followUp(message: string): Promise<void> {
    return sessionControl.followUp(this, message);
  }

  /** Start a fresh Pi session, clearing all prior context. */
  async newSession(): Promise<void> {
    return sessionControl.newSession(this);
  }

  /** Set Pi's reasoning level (for models that support extended thinking). */
  async setThinkingLevel(level: ThinkingLevel): Promise<void> {
    return model.setThinkingLevel(this, level);
  }

  /** Enable or disable Pi's automatic context compaction.
   *
   * @deprecated Use `agent.harness("pi").setAutoCompaction()`. Moves off `Alineo` because only Pi has it.
   */
  async setAutoCompaction(enabled: boolean): Promise<void> {
    return sessionControl.setAutoCompaction(this, enabled);
  }

  /**
   * Enable or disable Pi's automatic retry on transient errors (429, 500, 502, 503, 504).
   * Auto-retry is ON by default: 3 attempts with exponential backoff (2 s / 4 s / 8 s).
   * Disable it when you want to handle errors yourself via `auto_retry_start`/`auto_retry_end`
   * events in the stream.
   *
   * @deprecated Use `agent.harness("pi").setAutoRetry()`. Moves off `Alineo` because only Pi has it.
   */
  async setAutoRetry(enabled: boolean): Promise<void> {
    return sessionControl.setAutoRetry(this, enabled);
  }

  /**
   * Abort an in-progress auto-retry immediately. Pi stops waiting and fails the current
   * operation, emitting `auto_retry_end` with `success: false`.
   *
   * @deprecated Use `agent.harness("pi").abortRetry()`. Moves off `Alineo` because only Pi has it.
   */
  async abortRetry(): Promise<void> {
    return sessionControl.abortRetry(this);
  }

  /** Abort a currently-executing bash command without cancelling the whole prompt.
   *
   * @deprecated Use `agent.harness("pi").abortBash()`. Moves off `Alineo` because only Pi has it.
   */
  async abortBash(): Promise<void> {
    return sessionControl.abortBash(this);
  }

  /** Retrieve token usage, cost, and message counts for the current session. */
  async getSessionStats(): Promise<SessionStats> {
    return introspection.getSessionStats(this);
  }

  /** Retrieve the text of Pi's most recent assistant response. Returns `null` if none yet. */
  async getLastAssistantText(): Promise<string | null> {
    return introspection.getLastAssistantText(this);
  }

  /**
   * List the fork entry points available in the current session.
   * Each entry has `entryId` (pass to `fork()`) and `text` (the message at that point).
   */
  async getBranchPoints(): Promise<{ entryId: string; text: string }[]> {
    return introspection.getBranchPoints(this);
  }

  /** List Pi's available slash commands, including extensions, prompt templates, and skills.
   *
   * @deprecated Use `agent.harness("pi").getCommands()`. Moves off `Alineo` because only Pi has it.
   */
  async getCommands(): Promise<PiSlashCommand[]> {
    return introspection.getCommands(this);
  }

  /** Set a display name for the current Pi session.
   *
   * @deprecated Use `agent.harness("pi").setSessionName()`. Moves off `Alineo` because only Pi has it.
   */
  async setSessionName(name: string): Promise<void> {
    return sessionControl.setSessionName(this, name);
  }

  /**
   * Control how Pi processes queued steering messages.
   * `"all"` applies all queued steers at once; `"one-at-a-time"` applies them sequentially.
   *
   * @deprecated Use `agent.harness("pi").setSteeringMode()`. Moves off `Alineo` because only Pi has it.
   */
  async setSteeringMode(mode: "all" | "one-at-a-time"): Promise<void> {
    return sessionControl.setSteeringMode(this, mode);
  }

  /**
   * Control how Pi processes queued follow-up messages.
   * `"all"` sends all queued follow-ups at once; `"one-at-a-time"` sends them sequentially.
   *
   * @deprecated Use `agent.harness("pi").setFollowUpMode()`. Moves off `Alineo` because only Pi has it.
   */
  async setFollowUpMode(mode: "all" | "one-at-a-time"): Promise<void> {
    return sessionControl.setFollowUpMode(this, mode);
  }

  /**
   * Export a static HTML transcript of the current session to the sandbox filesystem.
   * Returns the container path of the generated file — use `agent.sandbox.readFile(path)`
   * to retrieve it.
   *
   * @deprecated Use `agent.harness("pi").exportHtml()`. Moves off `Alineo` because only Pi has it.
   */
  async exportHtml(outputPath?: string): Promise<{ path: string }> {
    return lifecycle.exportHtml(this, outputPath);
  }

  // --- commands that return data ---

  /**
   * Branch the harness conversation at the given entry ID.
   *
   * Named for what it touches. This never leaves the container: it is the harness's own
   * session that branches, not the sandbox — `agent.sandbox.fork()` is the one that copies a
   * filesystem. Unqualified `fork` meant both for a while, which is the confusion this name
   * exists to end.
   *
   * Returns the text of the branched message and whether the branch was cancelled.
   */
  async branchSession(entryId: string): Promise<{ text: string; cancelled: boolean }> {
    return lifecycle.branchSession(this, entryId);
  }

  /** Branch the harness conversation at its current position. Same container, same bridge. */
  async duplicateSession(): Promise<{ cancelled: boolean }> {
    return lifecycle.duplicateSession(this);
  }

  /** Switch Pi to a different session file on disk. */
  async switchSession(sessionPath: string): Promise<{ cancelled: boolean }> {
    return lifecycle.switchSession(this, sessionPath);
  }

  /** Switch Pi to a specific model. Returns the activated model. */
  async setModel(provider: string, modelId: string): Promise<PiModel> {
    return model.setModel(this, provider, modelId);
  }

  /** Cycle Pi to the next available model. Returns null if only one model is configured.
   *
   * @deprecated Use `agent.harness("pi").cycleModel()`. Moves off `Alineo` because only Pi has it.
   */
  async cycleModel(): Promise<{
    model: PiModel;
    thinkingLevel: ThinkingLevel;
    isScoped: boolean;
  } | null> {
    return model.cycleModel(this);
  }

  /** Cycle Pi's thinking level. Returns null if the current model doesn't support thinking.
   *
   * @deprecated Use `agent.harness("pi").cycleThinkingLevel()`. Moves off `Alineo` because only Pi has it.
   */
  async cycleThinkingLevel(): Promise<{ level: ThinkingLevel } | null> {
    return model.cycleThinkingLevel(this);
  }

  /** Manually trigger Pi's context compaction. */
  async compact(customInstructions?: string): Promise<CompactResult> {
    return lifecycle.compact(this, customInstructions);
  }

  /** Retrieve Pi's full conversation history for the current session. */
  async getMessages(): Promise<PiMessage[]> {
    return introspection.getMessages(this);
  }

  /** List all models available to Pi under the current provider configuration. */
  async getAvailableModels(): Promise<PiModel[]> {
    return model.getAvailableModels(this);
  }

  /**
   * Retrieve Pi's current session state: active model, thinking level, streaming/compaction
   * status, queue modes, and session identity. The only piece of Pi's RPC surface with no
   * other way to observe the *current* model or thinking level (as opposed to the full list).
   */
  async getState(): Promise<PiSessionState> {
    return introspection.getState(this);
  }

  /**
   * Whether a turn is running now, on any harness. Unlike `getState()`, which only Pi answers.
   * Rejects when the bridge does not answer.
   */
  async isBusy(): Promise<boolean> {
    return introspection.isBusy(this);
  }

  // --- env & lifecycle ---

  /**
   * Set or update env vars in the running container. Writes to /etc/alineo-env and restarts
   * the Pi subprocess so it picks up the new env. Waits until Pi is ready before returning.
   */
  async setEnv(vars: Record<string, string>): Promise<void> {
    return lifecycle.setEnv(this, vars);
  }

  /** Retrieve recent bridge logs (ring-buffered, last 200 entries). */
  async getLogs(): Promise<string> {
    return introspection.getLogs(this);
  }

  /** Delete the sandbox container and release all resources. Always call in a `finally` block. */
  async close(): Promise<void> {
    return lifecycle.close(this);
  }
}
