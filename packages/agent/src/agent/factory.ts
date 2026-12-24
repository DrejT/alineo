import { clientFromConfig, type Volume } from "@alineo-labs/sandbox";
import { readFileSync } from "node:fs";
import {
  DEFAULT_PROVIDER_ID,
  requireCapability,
  LedgerEvent,
  type IStorageAdapter,
  type SandboxHandle,
} from "@alineo-labs/core";
import { getLogger, type Logger } from "@alineo-labs/logger";
import type { Memory, ResourceRef } from "@alineo-labs/memory";
import { resolveProjectConfig, type AlineoAgentConfig } from "../config";
import { resourceRefOf } from "@alineo-labs/schema";
import { validateAgentSpec, type AgentSpec } from "../schema";
import { narrowPermissions, normalizePermissions } from "../permissions";
import { createHarness, type HarnessAdapter, type HarnessSandbox } from "../harness";
import { resolveEnv, extractCredentialBindings, parseShellExports } from "../adapters/pi";
import {
  AgentSnapshotStore,
  baseSnapshotName,
  computeBaseHash,
  computeSetupHash,
  snapshotsPath,
} from "../snapshots";
import { isSandboxGone } from "../sandbox-gone";
import { agentVolumes, copyWorkspace, markVolumes, volumesHeldState, volumesOf } from "../volumes";
import {
  assertValidSpawnDepth,
  assertValidMaxAgents,
  resolveParentSpawnDepth,
  resolveParentMaxAgents,
  resolveChildResourceId,
} from "./validation";
import type { AgentInternal } from "./internal";
import { EgressApprovalGate, type EgressRequestHandler } from "./egress-approval";

const agentLog = getLogger("agent");

/** Best-effort cleanup that failed: say so — the sandbox may now be leaked. */
function cleanupFailed(
  log: Logger,
  which: { sandboxId?: string; resourceId?: string },
): (err: unknown) => void {
  return (err) => {
    log.warn("cleanup failed: could not close sandbox — it may be leaked", { ...which, err });
  };
}

/**
 * The spec's `packages`, installed with apt. The harness adapters run the same command first
 * thing in `install()`. It is here as well so a spec can start from a base that has no packages.
 */
async function installPackages(sb: HarnessSandbox, packages: readonly string[] | undefined) {
  const pkgs = [...new Set(packages ?? [])].filter((p) => p !== "nodejs_22" && p !== "nodejs");
  if (pkgs.length === 0) return;
  await sb.exec(
    `apt-get update -qq && apt-get install -y --no-install-recommends ${pkgs.join(" ")}`,
  );
}

function elapsed(t: number) {
  return `${Date.now() - t}ms`;
}

/** Constructor arguments for `Alineo` — returned by each factory function below so the actual
 * `new Alineo(...)` call stays inside `Alineo`'s own static methods, which alone have access to
 * its private constructor. */
export interface AgentConstructorArgs {
  sandbox: SandboxHandle;
  spec: AgentSpec;
  env: Record<string, string>;
  adapter: HarnessAdapter;
  fromSnapshot: boolean;
  /** Run-correlation ID for this agent's sandbox — see `SandboxDetails.runId`. */
  runId: string;
  /** Started when the spec has `approval: "hold"` bindings; stopped by `agent.close()`. */
  egressGate?: EgressApprovalGate;
  /** Set only when the sandbox was gone and a new one replaced it (`replaceLostSandbox`). */
  restore?: AgentRestore;
  /** The agent's persistent volumes, when it has any. */
  volumes?: Volume[];
}

export interface AgentRestore {
  /**
   * `true` when the new sandbox mounted the old one's volumes, so the files and the harness
   * session came back. `false` when the agent had none (`checkpoint` was not set) and came back
   * blank.
   */
  fromVolumes: boolean;
}

/**
 * Validate `specInput` and return everything needed to construct a fully initialised `Alineo`.
 * See `Alineo.start()` for the public-facing docs.
 */
export async function loadAgent(
  specInput: AgentSpec | Record<string, unknown>,
  opts: {
    adapter: IStorageAdapter;
    /**
     * Skip `alineo.config.json` discovery and use this instead — for embedded callers and
     * tests that must not depend on the working directory.
     */
    config?: AlineoAgentConfig;
    rebuild?: boolean;
    spawnDepth?: number;
    maxAgents?: number;
    runId?: string;
    /** Required when the spec has `approval: "hold"` credential bindings — decides each
     *  first outbound request to a held host. See `EgressApprovalGate`. */
    onEgressRequest?: EgressRequestHandler;
    /** Where the sidecar sends its deny webhook, instead of a listener the gate opens itself.
     *  See `EgressApprovalGateOptions.webhookUrl`. */
    egressWebhookUrl?: string;
    /**
     * Mount these volumes instead of creating new ones. Set when a lost sandbox is replaced, so
     * the new one sees the old one's files and harness session.
     */
    volumes?: Volume[];
    /** Start the harness on its existing session (`configure({ resume: true })`). */
    resume?: boolean;
    /** See `Alineo.start()`. */
    snapshotScope?: string;
    /** See `Alineo.start()`. */
    harness?: HarnessAdapter;
  },
): Promise<AgentConstructorArgs> {
  const t0 = Date.now();
  const spec = validateAgentSpec(specInput);
  const config = resolveProjectConfig(opts.config);
  const resolvedEnv = resolveEnv(spec.env ?? {});
  const effectiveSpawnDepth = opts.spawnDepth ?? spec.spawnDepth;
  if (effectiveSpawnDepth !== undefined) {
    assertValidSpawnDepth(effectiveSpawnDepth, "Alineo.start()");
    resolvedEnv.ALINEO_SPAWN_DEPTH = String(effectiveSpawnDepth);
  }
  const effectiveMaxAgents = opts.maxAgents ?? spec.maxAgents;
  if (effectiveMaxAgents !== undefined) {
    assertValidMaxAgents(effectiveMaxAgents, "Alineo.start()");
    resolvedEnv.ALINEO_MAX_AGENTS = String(effectiveMaxAgents);
  }
  // Unlike spawnDepth/maxAgents (which stay unset unless the spec/caller opts in), runId is
  // always present — call-time only, never a spec field: a run identity is inherently
  // per-invocation.
  const runId = opts.runId ?? crypto.randomUUID();
  const log = agentLog.child(opts.runId ? { name: spec.name, runId } : { name: spec.name });
  resolvedEnv.ALINEO_RUN_ID = runId;
  const resources = { ...config.defaults.resources, ...(spec.resources ?? {}) };

  const credentialBindings = extractCredentialBindings(spec.env ?? {});
  const needsCredentialProxy = credentialBindings.length > 0;

  // Credential bindings gated behind human approval (`approval: "hold"`). Their host starts
  // denied at the sidecar and the credential is NOT registered — the gate does both on
  // approval (the vault refuses a binding whose host isn't allowed).
  const heldCredentials = credentialBindings.filter((b) => b.approval === "hold");
  // Normalize the same way `EgressApprovalGate` does, so the `deny` rule created here and the
  // `allow` rule the gate patches on approval name the exact same target.
  const heldHosts = [
    ...new Set(heldCredentials.map((b) => b.binding.host.trim().replace(/\.$/, "").toLowerCase())),
  ];
  if (heldCredentials.length > 0 && !opts.onEgressRequest) {
    throw new Error(
      `AgentSpec.env has ${heldCredentials.length} credential binding(s) with approval: "hold" ` +
        `(${heldHosts.join(", ")}) but Alineo.start() was called without an onEgressRequest handler.`,
    );
  }

  // `credentialProxy` requires `networkPolicy` to also be set (see SandboxOptions docs).
  // `defaultAction: "allow"` — the point is to make injection available, not lockdown; held
  // hosts get an explicit `deny` rule (and `defaultAction: "allow"` is also what keeps the
  // sidecar's own deny-webhook POST able to leave the network).
  const networkPolicy =
    needsCredentialProxy || heldHosts.length > 0
      ? {
          defaultAction: "allow" as const,
          egress: heldHosts.map((target) => ({ action: "deny" as const, target })),
        }
      : undefined;

  const client = clientFromConfig(config, { adapter: opts.adapter });

  // Refuse before the listener starts, so a provider that cannot enforce egress does not leave
  // one running behind a create that is about to be refused.
  if (heldCredentials.length > 0 && opts.onEgressRequest) {
    requireCapability(client.provider, "egress");
  }

  // Start the listener before creating the sandbox — its URL goes into the sidecar env.
  // `gate.bind(sb)` attaches the handle once it exists.
  const egressGate =
    heldCredentials.length > 0 && opts.onEgressRequest
      ? new EgressApprovalGate({
          heldCredentials: heldCredentials.map((b) => ({
            name: b.name,
            value: b.value,
            binding: b.binding,
            source: b.source,
          })),
          handler: opts.onEgressRequest,
          webhookUrl: opts.egressWebhookUrl,
        })
      : undefined;
  const egressEnv: Record<string, string> = {};
  if (egressGate) {
    await egressGate.start();
    egressEnv.OPENSANDBOX_EGRESS_DENY_WEBHOOK = egressGate.webhookUrl;
  }

  const store = new AgentSnapshotStore(snapshotsPath(config.adapterPath), opts.snapshotScope);
  const setupHash = computeSetupHash(spec, opts.harness?.id);

  const adapter = opts.harness ?? createHarness(spec.harness);
  let sb: SandboxHandle | undefined;
  let fromSnapshot = false;

  // `checkpoint: true` keeps the agent's files and harness session on volumes that outlive the
  // container. A snapshot does not carry volume contents, so the agent's sandbox always comes
  // from a snapshot restore with the volumes mounted, never from the install sandbox itself.
  const volumes =
    opts.volumes ??
    (spec.checkpoint ? agentVolumes(crypto.randomUUID(), adapter.sessionDir) : undefined);
  const restoreFrom = (snapshotId: string, withVolumes = true) =>
    client.restoreSnapshot(snapshotId, spec.name, resources, runId, {
      networkPolicy,
      // Sidecar-scoped, process-specific — the sidecar is fresh on every restore, so the
      // deny-webhook URL must be re-supplied (never stored in the container).
      ...(egressEnv.OPENSANDBOX_EGRESS_DENY_WEBHOOK ? { env: egressEnv } : {}),
      credentialProxy: needsCredentialProxy,
      // Kept consistent with `Alineo.resourceRef` — see `AgentSpec.teamId`'s doc comment
      // for why this matters (episodicRecall() enforces teamId strictly).
      resourceId: resourceRefOf(spec).resourceId,
      teamId: spec.teamId,
      ...(volumes && withVolumes ? { volumes } : {}),
    });

  // ── Snapshot fast path ────────────────────────────────────────────────────
  if (!opts.rebuild) {
    const record = await store.get(spec.name, setupHash);
    if (record) {
      try {
        log.info("restoring from snapshot");
        const t1 = Date.now();
        sb = await restoreFrom(record.snapshotId);
        log.info("snapshot ready", { elapsed: elapsed(t1), sandboxId: sb.sandboxId });
        fromSnapshot = true;
      } catch (err) {
        // Surface the real reason instead of a bare "stale" — a genuinely stale record
        // (e.g. the spec's setup actually changed) looks identical from here to the
        // OpenSandbox server having lost its snapshot store entirely (issue #20), and
        // only the underlying error tells them apart.
        const reason = err instanceof Error ? err.message : String(err);
        log.warn("snapshot restore failed, rebuilding", { reason });
        await store.delete(spec.name);
      }
    }
  }

  // ── Full install path ─────────────────────────────────────────────────────
  if (!fromSnapshot) {
    // The harness install is the slowest step of a cold start (about 150 s for Claude Code), and
    // it is the same for every spec of one harness version. It is kept as a base snapshot, so a
    // spec that has no snapshot of its own restores that and runs only its packages and setup.
    // The base holds nothing of any spec, and setup runs without volumes, so it is restored
    // without them. `rebuild` skips it, as it skips the per-spec snapshot.
    const baseId = opts.harness?.id ?? spec.harness;
    const baseName = baseSnapshotName(baseId);
    const baseHash = computeBaseHash(spec, baseId);
    let fromBase = false;
    if (!opts.rebuild) {
      const base = await store.get(baseName, baseHash);
      if (base) {
        try {
          log.info("restoring harness base");
          const tb = Date.now();
          sb = await restoreFrom(base.snapshotId, false);
          log.info("harness base ready", { elapsed: elapsed(tb), sandboxId: sb.sandboxId });
          fromBase = true;
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          log.warn("harness base restore failed, installing the harness", { reason });
          await store.delete(baseName);
        }
      }
    }
    if (!sb) {
      log.info("starting sandbox");
      const t1 = Date.now();
      // No `env` here. A snapshot keeps the env its sandbox was created with, and every later agent
      // with this spec name and setup starts from that snapshot, so the secrets of whoever came
      // first would be in all of them. The harness reads its env from the file `configure()` writes.
      sb = await client.sandbox({
        image: "node:22",
        resources,
        name: spec.name,
        runId,
        networkPolicy,
        credentialProxy: needsCredentialProxy,
        // Kept consistent with `Alineo.resourceRef` — see `AgentSpec.teamId`'s doc comment for
        // why this matters (episodicRecall() enforces teamId strictly).
        resourceId: resourceRefOf(spec).resourceId,
        teamId: spec.teamId,
      });
      log.info("sandbox ready", { elapsed: elapsed(t1), sandboxId: sb.sandboxId });
    }

    const created = sb;
    // The install and the setup steps still see the spec's env (a registry token, a proxy), but
    // only for as long as each command runs.
    const installer: HarnessSandbox = {
      exec: (cmd, o) => created.exec(cmd, { ...o, env: { ...resolvedEnv, ...o?.env } }),
      proxy: (...args) => created.proxy(...args),
      writeFile: (...args) => created.writeFile(...args),
    };
    try {
      const t2 = Date.now();
      if (fromBase) {
        // The harness is in the base. Only the spec's own packages are left.
        await installPackages(installer, spec.packages);
      } else if (opts.rebuild) {
        log.info("installing the harness");
        await adapter.install(installer, spec);
        log.info("harness ready", { elapsed: elapsed(t2) });
      } else {
        log.info("installing the harness");
        await adapter.install(installer, { ...spec, packages: [] });
        log.info("harness ready", { elapsed: elapsed(t2) });
        // Keep it as the base for every spec of this harness. A failure here costs only the
        // saving, so it never fails the start.
        try {
          const tbs = Date.now();
          const baseSnapshotId = await created.checkpoint();
          await store.save({
            specName: baseName,
            setupHash: baseHash,
            provider: DEFAULT_PROVIDER_ID,
            snapshotId: baseSnapshotId,
            createdAt: Date.now(),
          });
          log.info("harness base saved", { elapsed: elapsed(tbs) });
        } catch (err) {
          log.warn("harness base not saved", {
            reason: err instanceof Error ? err.message : String(err),
          });
        }
        await installPackages(installer, spec.packages);
      }

      for (const step of spec.setup ?? []) {
        log.info("setup step", { step: step.name });
        const ts = Date.now();
        const cmd = step.cwd ? `cd ${step.cwd} && ${step.run}` : step.run;
        await installer.exec(cmd);
        log.info("setup step done", { step: step.name, elapsed: elapsed(ts) });
      }

      log.info("checkpointing");
      const t3 = Date.now();
      const snapshotId = await created.checkpoint();
      await store.save({
        specName: spec.name,
        setupHash,
        provider: DEFAULT_PROVIDER_ID,
        snapshotId,
        createdAt: Date.now(),
      });
      log.info("checkpoint done", { elapsed: elapsed(t3) });

      if (volumes || egressGate) {
        // The deny webhook's address can carry this agent's token, and only a sandbox's creation
        // env reaches its sidecar. So it goes to the restored sandbox, not into the snapshot.
        //
        // Setup ran without volumes, so what it wrote to /workspace is in the snapshot every
        // later agent with this spec starts from. Now start this agent's own sandbox from that
        // snapshot with its volumes mounted. On Docker a new volume is filled from the image's
        // directory the first time it is mounted, so setup's /workspace files are there.
        await created.close();
        sb = await restoreFrom(snapshotId);
        log.info("agent sandbox ready", { sandboxId: sb.sandboxId });
      }
    } catch (err) {
      // Nothing else holds this sandbox yet — don't leave it running.
      await created.close().catch(cleanupFailed(log, { sandboxId: created.sandboxId }));
      await egressGate?.stop().catch(() => {});
      throw err;
    }
  }

  // Both paths above (snapshot fast path setting fromSnapshot=true, or the full
  // install path just above) assign sb before getting here — this only trips if
  // that invariant is ever broken.
  if (!sb) throw new Error("internal error: sandbox was neither restored nor created");
  egressGate?.bind(sb);

  // Applied on every start() (fresh or from-snapshot) — the vault is sidecar-runtime-only, so
  // whichever path just created `sb` needs these re-registered against its own sandboxId.
  // `approval: "hold"` bindings are skipped here — their host is denied, so the vault would
  // reject them; the gate registers them on approval instead.
  try {
    for (const cb of credentialBindings) {
      if (cb.approval === "hold") continue;
      await sb.credentials.set(cb.name, cb.value, cb.binding, cb.source);
    }

    // ── Always: write fresh config + start bridge ───────────────────────────
    resolvedEnv.ALINEO_SANDBOX_ID = sb.sandboxId;
    await adapter.configure(sb, spec, resolvedEnv, opts.resume ? { resume: true } : undefined);
    if (volumes && !opts.resume) await markVolumes(sb, volumes);

    log.info("starting bridge");
    const t4 = Date.now();
    await adapter.start(sb);
    await adapter.waitReady();
    log.info("bridge ready", { elapsed: elapsed(t4) });
  } catch (err) {
    await sb.close().catch(cleanupFailed(log, { sandboxId: sb.sandboxId }));
    await egressGate?.stop().catch(() => {});
    if (!fromSnapshot) throw err;
    // The snapshot restored, but the agent inside it doesn't start — e.g. a snapshot taken on a
    // runtime whose commits don't capture the container's filesystem (gVisor with its default
    // rootfs overlay), which restores without the harness. A cache hit must never be worse than
    // a miss: drop the record and do the full install.
    const reason = err instanceof Error ? err.message : String(err);
    log.warn("restored snapshot didn't start — discarding it and rebuilding", { reason });
    await store.delete(spec.name);
    return loadAgent(specInput, { ...opts, rebuild: true });
  }
  log.info("total", { elapsed: elapsed(t0), fromSnapshot });

  return {
    sandbox: sb,
    spec,
    env: resolvedEnv,
    adapter,
    fromSnapshot,
    runId,
    egressGate,
    ...(volumes ? { volumes } : {}),
  };
}

/**
 * The volumes a sandbox was created with, from its ledger. The ledger files a sandbox under the
 * name it was made with: the spec's name for a started agent, and the fork's own name
 * (`fork-...`) for a spawned child. A caller that knows only the spec's name finds a child under
 * its id instead.
 */
async function ledgerVolumes(
  adapter: IStorageAdapter,
  name: string,
  sandboxId: string,
): Promise<Volume[] | undefined> {
  const entries = await adapter.readAll(name, sandboxId);
  if (entries.length > 0) return volumesOf(entries);
  const filed = (await adapter.listAllSandboxDetails()).find((d) => d.sandboxId === sandboxId);
  return filed && filed.name !== name
    ? volumesOf(await adapter.readAll(filed.name, sandboxId))
    : undefined;
}

/**
 * `resumeAgent()`/`reattachAgent()`'s fallback when the sandbox itself is gone
 * (`isSandboxGone`), not merely unreachable. Starts a new sandbox from the cached setup snapshot
 * with the old sandbox's volumes, read from its ledger, and starts the harness on its existing
 * session. An agent without volumes comes back blank: losing the conversation is still better
 * than losing the agent.
 *
 * Known gap: `loadAgent()` throws if the spec has `approval: "hold"` credential bindings and no
 * `onEgressRequest` is given, which neither `resumeAgent()` nor `reattachAgent()` accepts today.
 */
async function replaceLostSandbox(
  originalSandboxId: string,
  spec: AgentSpec,
  opts: {
    adapter: IStorageAdapter;
    config?: AlineoAgentConfig;
    snapshotScope?: string;
    harness?: HarnessAdapter;
  },
  runId: string,
  log: Logger,
): Promise<AgentConstructorArgs> {
  const volumes = await ledgerVolumes(opts.adapter, spec.name, originalSandboxId);
  if (!volumes) {
    log.warn("sandbox is gone and had no volumes — continuing with a blank session", {
      originalSandboxId,
    });
    const fresh = await loadAgent(spec, {
      adapter: opts.adapter,
      config: opts.config,
      snapshotScope: opts.snapshotScope,
      harness: opts.harness,
      runId,
    });
    return { ...fresh, restore: { fromVolumes: false } };
  }
  log.warn("sandbox is gone — starting a new one on the same volumes", { originalSandboxId });
  const fresh = await loadAgent(spec, {
    adapter: opts.adapter,
    config: opts.config,
    snapshotScope: opts.snapshotScope,
    harness: opts.harness,
    runId,
    volumes,
    resume: true,
  });
  // A volume missing on this host was just created again, empty. Say so instead of claiming a
  // restore, and mark it, so the session the agent starts now is what a later restore finds.
  const held = await volumesHeldState(fresh.sandbox, volumes);
  if (!held) {
    log.warn("the agent's volumes were empty — continuing with a blank session", {
      originalSandboxId,
    });
    await markVolumes(fresh.sandbox, volumes);
  }
  return { ...fresh, restore: { fromVolumes: held } };
}

/**
 * Reconnect to a previously-created agent whose host process has exited. See
 * `Alineo.resume()` for the public-facing docs.
 */
export async function resumeAgent(
  sandboxId: string,
  opts: {
    adapter: IStorageAdapter;
    spec?: AgentSpec | Record<string, unknown>;
    specPath?: string;
    runId?: string;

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
): Promise<AgentConstructorArgs> {
  const t0 = Date.now();
  const config = resolveProjectConfig(opts.config);

  const client = clientFromConfig(config, { adapter: opts.adapter });

  // Three-way fallback, in order of preference: an already-parsed object (no I/O at all) >
  // an explicit path (one read) > guessing the path from the ledger's own record of this
  // sandbox's name (see #184 -- unlike start(), resume() has no spec object to fall back to
  // when the caller genuinely doesn't have one on hand, so this guess stays load-bearing).
  let spec: AgentSpec;
  if (opts.spec) {
    spec = validateAgentSpec(opts.spec);
  } else if (opts.specPath) {
    spec = validateAgentSpec(await Bun.file(opts.specPath).json());
  } else {
    const sessions = await client.sandboxes.list();
    const session = sessions.find((s) => s.sandboxId === sandboxId);
    if (!session)
      throw new Error(
        `No ledger record for sandbox ${sandboxId} — pass opts.spec or opts.specPath explicitly`,
      );
    spec = validateAgentSpec(await Bun.file(`./agents/${session.name}.json`).json());
  }

  const resolvedEnv = resolveEnv(spec.env ?? {});
  if (spec.maxAgents !== undefined) {
    assertValidMaxAgents(spec.maxAgents, "Alineo.resume()");
    resolvedEnv.ALINEO_MAX_AGENTS = String(spec.maxAgents);
  }
  if (spec.spawnDepth !== undefined) {
    assertValidSpawnDepth(spec.spawnDepth, "Alineo.resume()");
    resolvedEnv.ALINEO_SPAWN_DEPTH = String(spec.spawnDepth);
  }
  // Same "recompute, don't preserve" convention as spawnDepth/maxAgents above: a resumed
  // agent that doesn't get an explicit override starts a fresh run identity rather than
  // trying to recover the original invocation's exact value.
  const runId = opts.runId ?? crypto.randomUUID();
  const log = agentLog.child(opts.runId ? { name: spec.name, runId } : { name: spec.name });
  resolvedEnv.ALINEO_RUN_ID = runId;

  log.info("reconnecting", { sandboxId });
  const t1 = Date.now();
  let sb: SandboxHandle;
  try {
    sb = await client.connect(sandboxId, spec.name, {
      runId,
      // client.connect()'s `fork` dependency is only wired up when `resources` is passed
      // (see its own comment) -- omit this and a resumed/reattached agent's .spawn() throws
      // "fork() is not supported on this sandbox". Reuse the spec's own sizing so a resumed
      // agent can keep spawning children exactly as it could before the restart.
      resources: spec.resources ?? config.defaults.resources,
      // Kept consistent with `Alineo.resourceRef` — see `AgentSpec.teamId`'s doc comment for
      // why this matters (episodicRecall() enforces teamId strictly). Unlike `sandbox()`/
      // `restoreSnapshot()`, `connect()` can't discover a running sandbox's *original*
      // resourceId/teamId from the ledger on its own — but resume() already has `spec` in hand
      // here, so it can still supply the right values for any later `.fork()` off this handle.
      resourceId: resourceRefOf(spec).resourceId,
      teamId: spec.teamId,
    });
  } catch (err) {
    if (isSandboxGone(err)) return replaceLostSandbox(sandboxId, spec, opts, runId, log);
    throw err;
  }
  log.info("connected", { elapsed: elapsed(t1) });

  // Kill any stale bridge process before starting a fresh one.
  await sb.exec("pkill -f 'node /alineo-bridge.js' 2>/dev/null; sleep 0.1; true", {
    strict: false,
  });

  const adapter = opts.harness ?? createHarness(spec.harness);
  resolvedEnv.ALINEO_SANDBOX_ID = sandboxId;
  await adapter.configure(sb, spec, resolvedEnv, { resume: true });

  log.info("starting bridge");
  const t2 = Date.now();
  await adapter.start(sb);
  await adapter.waitReady();
  log.info("bridge ready", { elapsed: elapsed(t2) });

  // Resuming starts a fresh Pi process — any tool call that was parked awaiting a human
  // decision in the old process is gone (OpenSandbox restore is rootfs-only). Close out
  // those ledger entries so `alineo logs` doesn't show them dangling forever.
  await reconcileDroppedPermissions(opts.adapter, sb, spec.name, sandboxId);
  await closeHeldHostsAfterRestart(opts.adapter, sb, spec, sandboxId, log);

  log.info("total", { elapsed: elapsed(t0) });

  // The volumes it was made with, from its ledger: a fork copies /workspace only when it knows the
  // parent has them. Without this, an agent reconnected after its host process restarted forked
  // children that did not have its files.
  const volumes = await ledgerVolumes(opts.adapter, spec.name, sandboxId);
  return {
    sandbox: sb,
    spec,
    env: resolvedEnv,
    adapter,
    fromSnapshot: false,
    runId,
    ...(volumes ? { volumes } : {}),
  };
}

/**
 * durability-roadmap.md M1.3: this used to resolve a dropped request with
 * `decision: { kind: "reject" }` — `PermissionDecision`'s `"reject"` is documented as *a
 * human's answer*, and no human answered this one. Nobody could: the tool call it was about
 * died with the old Pi process (OpenSandbox restore is rootfs-only, so it isn't still parked
 * anywhere to answer). `"dropped"` says what actually happened instead of fabricating a
 * decision nobody made.
 *
 * This is the narrow fix — an honest ledger, not a re-opened decision. The better path forward
 * is giving a human an actual chance to weigh in: alineod has no live route to answer a
 * permission request at all today (`driveTurn` calls `agent.prompt()` with no `onPermission`),
 * so there's nothing yet for a "re-issue this to an operator" version of this function to
 * re-issue *into*. Once that live path exists, this should queue the same way
 * `agent.supervision_needed` already does, instead of resolving anything here.
 */
export async function reconcileDroppedPermissions(
  adapter: IStorageAdapter,
  sb: SandboxHandle,
  name: string,
  sandboxId: string,
): Promise<void> {
  try {
    const events = await adapter.readAll(name, sandboxId);
    const resolved = new Set<string>();
    for (const e of events) {
      if (e.event === LedgerEvent.PermissionResolved) {
        const rid = (e.payload as { requestId?: string } | undefined)?.requestId;
        if (rid) resolved.add(rid);
      }
    }
    for (const e of events) {
      if (e.event !== LedgerEvent.PermissionRequested) continue;
      const rid = (e.payload as { requestId?: string } | undefined)?.requestId;
      if (rid && !resolved.has(rid)) {
        await sb.emit(LedgerEvent.PermissionResolved, -1, {
          requestId: rid,
          decision: { kind: "dropped" },
          note: "session resumed — the tool call this was about is gone; no one answered it",
        });
      }
    }
  } catch {
    // Best-effort audit hygiene; never block a resume on it.
  }
}

/**
 * A host that the spec holds for approval, and that a person opened for one turn, must be closed
 * again when the turn ends. That is the job of the `EgressApprovalGate`, and `resume()` and
 * `reattach()` build no gate, so after a restart nothing would ever close it: the allow rule and the
 * credential stay in the sandbox's sidecar. Close every held host here, except one that the ledger
 * shows as approved for good (`allow-always`). Best effort: a failure is logged, because losing the
 * agent over it would be worse.
 */
export async function closeHeldHostsAfterRestart(
  adapter: IStorageAdapter,
  sb: SandboxHandle,
  spec: AgentSpec,
  sandboxId: string,
  log: { warn: (msg: string, fields?: Record<string, unknown>) => void },
): Promise<void> {
  const held = extractCredentialBindings(spec.env ?? {}).filter((b) => b.approval === "hold");
  if (held.length === 0) return;
  const norm = (h: string) => h.trim().replace(/\.$/, "").toLowerCase();
  const always = new Set<string>();
  try {
    for (const e of await adapter.readAll(spec.name, sandboxId)) {
      if (e.event !== LedgerEvent.PermissionResolved) continue;
      const p = e.payload as { requestId?: string; decision?: { kind?: string } } | undefined;
      if (!p?.requestId?.startsWith("egress:")) continue;
      const host = p.requestId.slice("egress:".length);
      if (p.decision?.kind === "allow-always") always.add(host);
      else always.delete(host);
    }
  } catch (err) {
    log.warn("could not read the ledger; closing every held host", { error: String(err) });
  }
  for (const host of new Set(held.map((b) => norm(b.binding.host)))) {
    if (always.has(host)) continue;
    try {
      for (const b of held.filter((x) => norm(x.binding.host) === host)) {
        await sb.credentials.remove(b.name).catch(() => {});
      }
      await sb.egress.patch([{ action: "deny", target: host }]);
    } catch (err) {
      log.warn("could not close a held host after the restart", { host, error: String(err) });
    }
  }
}

/**
 * Reconnect to a previously-created agent WITHOUT restarting its bridge. See
 * `Alineo.reattach()` for the public-facing docs. Structurally `resumeAgent()` minus its two
 * destructive steps (the `pkill` and the fresh `startBridge()`) — everything else (spec
 * resolution, env, `client.connect()`) is identical.
 */
export async function reattachAgent(
  sandboxId: string,
  opts: {
    adapter: IStorageAdapter;
    spec?: AgentSpec | Record<string, unknown>;
    specPath?: string;
    runId?: string;
    skipReadyCheck?: boolean;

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
): Promise<AgentConstructorArgs> {
  const t0 = Date.now();
  const config = resolveProjectConfig(opts.config);

  const client = clientFromConfig(config, { adapter: opts.adapter });

  // Same three-way spec fallback as resumeAgent() — see its comment for why.
  let spec: AgentSpec;
  if (opts.spec) {
    spec = validateAgentSpec(opts.spec);
  } else if (opts.specPath) {
    spec = validateAgentSpec(await Bun.file(opts.specPath).json());
  } else {
    const sessions = await client.sandboxes.list();
    const session = sessions.find((s) => s.sandboxId === sandboxId);
    if (!session)
      throw new Error(
        `No ledger record for sandbox ${sandboxId} — pass opts.spec or opts.specPath explicitly`,
      );
    spec = validateAgentSpec(await Bun.file(`./agents/${session.name}.json`).json());
  }

  const resolvedEnv = resolveEnv(spec.env ?? {});
  if (spec.maxAgents !== undefined) {
    assertValidMaxAgents(spec.maxAgents, "Alineo.reattach()");
    resolvedEnv.ALINEO_MAX_AGENTS = String(spec.maxAgents);
  }
  if (spec.spawnDepth !== undefined) {
    assertValidSpawnDepth(spec.spawnDepth, "Alineo.reattach()");
    resolvedEnv.ALINEO_SPAWN_DEPTH = String(spec.spawnDepth);
  }
  const runId = opts.runId ?? crypto.randomUUID();
  const log = agentLog.child(opts.runId ? { name: spec.name, runId } : { name: spec.name });
  resolvedEnv.ALINEO_RUN_ID = runId;
  resolvedEnv.ALINEO_SANDBOX_ID = sandboxId;

  log.info("reattaching", { sandboxId });
  const t1 = Date.now();
  let sb: SandboxHandle;
  try {
    sb = await client.connect(sandboxId, spec.name, {
      runId,
      resourceId: resourceRefOf(spec).resourceId,
      teamId: spec.teamId,
      // Same reason as resumeAgent() — client.connect() only wires up the `fork` dependency
      // when `resources` is passed, so a reattached agent needs this too if it's going to
      // keep spawning children.
      resources: spec.resources ?? config.defaults.resources,
      // A caller that skips the ready probe may be reconnecting to a PAUSED sandbox (its bridge
      // can't answer until resumed). The endpoint lookup below works on a paused sandbox too
      // (verified against OpenSandbox); the handle comes back marked paused until resume().
      allowPaused: opts.skipReadyCheck === true,
    });
  } catch (err) {
    // Same fallback as resumeAgent() — a standalone caller of Alineo.reattach() gets
    // restore-from-checkpoint too, not just alineod's own reattach→resume ladder.
    if (isSandboxGone(err)) return replaceLostSandbox(sandboxId, spec, opts, runId, log);
    throw err;
  }
  log.info("connected", { elapsed: elapsed(t1) });

  // No pkill, no configure(), no startBridge() — the bridge (and everything it's holding in
  // memory: the Pi conversation, any tool call parked awaiting a human decision) is exactly
  // as this agent's previous host process left it. `waitReady()` is the only check that it's
  // actually still there; a short timeout because there's nothing to wait out (it either
  // answers immediately or the bridge process is gone and the caller should fall back to
  // `Alineo.resume()`).
  const adapter = opts.harness ?? createHarness(spec.harness);
  await adapter.reattach(sb);
  const t2 = Date.now();
  // `skipReadyCheck`: the caller knows the bridge can't answer right now (a paused sandbox's
  // container is frozen) and will check it itself once it can — e.g. after `sandbox.resume()`.
  if (!opts.skipReadyCheck) await adapter.waitReady(5_000);
  log.info("bridge reattached", { elapsed: elapsed(t2), probed: !opts.skipReadyCheck });
  await closeHeldHostsAfterRestart(opts.adapter, sb, spec, sandboxId, log);
  log.info("total", { elapsed: elapsed(t0) });

  // The volumes it was made with, from its ledger: a fork copies /workspace only when it knows the
  // parent has them. Without this, an agent reconnected after its host process restarted forked
  // children that did not have its files.
  const volumes = await ledgerVolumes(opts.adapter, spec.name, sandboxId);
  return {
    sandbox: sb,
    spec,
    env: resolvedEnv,
    adapter,
    fromSnapshot: false,
    runId,
    ...(volumes ? { volumes } : {}),
  };
}

/**
 * Connect to an already-running sandbox WITHOUT touching its Pi bridge. See
 * `Alineo.attach()` for the public-facing docs.
 */
export async function attachAgent(
  sandboxId: string,
  opts: {
    adapter: IStorageAdapter;
    name: string;
    resources?: { cpu: string; memory: string; gpu?: string };

    /**
     * Skip `alineo.config.json` discovery and use this instead — for embedded callers and
     * tests that must not depend on the working directory.
     */
    config?: AlineoAgentConfig;
  },
): Promise<AgentConstructorArgs> {
  const config = resolveProjectConfig(opts.config);
  const client = clientFromConfig(config, { adapter: opts.adapter });
  const resources = opts.resources ?? config.defaults.resources;
  const sb = await client.connect(sandboxId, opts.name, { resources });
  let envFile: string;
  try {
    envFile =
      sandboxId === process.env.ALINEO_SANDBOX_ID
        ? readFileSync("/etc/alineo-env", "utf8")
        : await sb.readFile("/etc/alineo-env");
  } catch {
    envFile = "";
  }
  const env = parseShellExports(envFile);
  // Falls back to a fresh UUID only when attaching to a sandbox created before this
  // field existed — every sandbox created going forward always has ALINEO_RUN_ID baked in.
  // parseShellExports()'s Record<string, string> is optimistic about which keys are
  // actually present; this specific key genuinely may be missing.
  const runId = (env.ALINEO_RUN_ID as string | undefined) ?? crypto.randomUUID();
  // `configure()` wrote the model into the sandbox when this agent was created, so read it
  // back rather than inventing one — an attached agent's spec should say what it is actually
  // running on. Sandboxes created before that file existed report "unknown".
  let model = "unknown";
  try {
    const piConfig = JSON.parse(await sb.readFile("/etc/alineo-pi.json")) as { model?: string };
    if (piConfig.model) model = piConfig.model;
  } catch {
    // No file, or unreadable — keep "unknown" rather than failing the attach.
  }
  const stubSpec: AgentSpec = { name: opts.name, harness: "pi", model };
  return {
    sandbox: sb,
    spec: stubSpec,
    env,
    adapter: createHarness(stubSpec.harness),
    fromSnapshot: false,
    runId,
  };
}

/**
 * Fork `self`'s live sandbox into a brand-new independent sandbox running its
 * own Pi bridge, per `childSpecPath`. See `Alineo.spawn()` for the public-facing docs.
 */
export async function spawnChild(
  self: AgentInternal,
  childSpecPath: string,
  opts: {
    spawnDepth?: number;
    maxAgents?: number;
    harness?: HarnessAdapter;
    snapshotId?: string;
  } = {},
): Promise<AgentConstructorArgs> {
  const parentDepth = resolveParentSpawnDepth(process.env.ALINEO_SPAWN_DEPTH, opts.spawnDepth);
  const parentMax = resolveParentMaxAgents(process.env.ALINEO_MAX_AGENTS, opts.maxAgents);
  if (parentMax !== undefined && parentMax <= 0) {
    throw new Error(`Alineo.spawn() refused: max-agents budget exhausted (0 remaining).`);
  }

  const requested = validateAgentSpec(await Bun.file(childSpecPath).json());
  // The child may tighten its parent's permissions, never loosen them (see narrowPermissions).
  const permissions = narrowPermissions(self.permissions, requested.permissions);
  const childSpec: AgentSpec =
    permissions === undefined
      ? (({ permissions: _p, ...rest }) => rest)(requested)
      : { ...requested, permissions };
  const childEnv = resolveEnv(childSpec.env ?? {});
  // A spec that already carries `inherited` was narrowed by alineod (or an earlier spawn) and is not
  // a child setting its own policy, so it gets no warning.
  const ownPolicy = normalizePermissions(requested.permissions);
  if (ownPolicy && ownPolicy.inherited === undefined && normalizePermissions(self.permissions)) {
    // Behaviour change in this release: before it, the child's own policy replaced its parent's.
    agentLog.warn(
      `spawned agent "${requested.name}" sets its own permissions under a parent that has some: ` +
        "each tool call now gets the stricter answer of the two, so the child cannot loosen " +
        "what its parent allows.",
    );
  }
  childEnv.ALINEO_SPAWN_DEPTH = String(parentDepth - 1);
  if (parentMax !== undefined) childEnv.ALINEO_MAX_AGENTS = String(parentMax - 1);
  // Resolved once and used for both the child's own env AND the fork call's ledger
  // record — read from process.env, not self.env, since this code runs as a real CLI
  // process inside the parent's sandbox (same reasoning as ALINEO_SPAWN_DEPTH above),
  // and passed explicitly to fork() because a freshly-`Alineo.attach()`ed self (the
  // `alineo spawn` self-attach case) has no in-memory closure carrying it forward.
  const runId = process.env.ALINEO_RUN_ID ?? crypto.randomUUID();
  const log = agentLog.child(
    process.env.ALINEO_RUN_ID ? { name: childSpec.name, runId } : { name: childSpec.name },
  );
  childEnv.ALINEO_RUN_ID = runId;

  // Distinct from whatever `self` (the parent) already has bound — `fork()` carries the
  // parent's own bound credentials over on its own; this is for bindings that only exist in
  // the *child's* spec, which `fork()` has no way to know about on its own.
  const childCredentialBindings = extractCredentialBindings(childSpec.env ?? {});
  if (childCredentialBindings.some((b) => b.approval === "hold")) {
    throw new Error(
      `Spawned agent "${childSpec.name}" has a credential binding with approval: "hold" — ` +
        `egress approval gating is not supported for spawned agents yet (no handler is wired ` +
        `on the spawn path). Remove approval: "hold" from the child spec.`,
    );
  }

  const childResourceId = resolveChildResourceId(childSpec);

  const adapter = opts.harness ?? createHarness(childSpec.harness);
  // The child is a different agent, so it gets its own volumes, never the parent's.
  const childVolumes = childSpec.checkpoint
    ? agentVolumes(crypto.randomUUID(), adapter.sessionDir)
    : undefined;

  log.info("forking sandbox for spawn");
  const t0 = Date.now();
  const forkedSb = await self.sandbox.fork(childSpec.name, runId, {
    credentialProxy: childCredentialBindings.length > 0,
    resourceId: childResourceId,
    teamId: childSpec.teamId,
    ...(childVolumes ? { volumes: childVolumes } : {}),
    ...(opts.snapshotId !== undefined ? { snapshotId: opts.snapshotId } : {}),
  });
  log.info("fork ready", { elapsed: elapsed(t0), sandboxId: forkedSb.sandboxId });

  try {
    // A parent with volumes keeps /workspace outside its container, so the fork above did not
    // carry it. Copy it once, so the child starts from the parent's files as it did before.
    if (self.volumes) {
      const t2 = Date.now();
      await copyWorkspace(self.sandbox, forkedSb);
      log.info("workspace copied to child", { elapsed: elapsed(t2) });
    }
    // A host that the operator opened for this turn only is open in the copy too.
    await self.egressGate?.revokeOnceIn(forkedSb);
    for (const { name, value, binding, source } of childCredentialBindings) {
      await forkedSb.credentials.set(name, value, binding, source);
    }

    childEnv.ALINEO_SANDBOX_ID = forkedSb.sandboxId;
    await adapter.configure(forkedSb, childSpec, childEnv);
    if (childVolumes) await markVolumes(forkedSb, childVolumes);

    log.info("starting bridge");
    const t1 = Date.now();
    await adapter.start(forkedSb, { unsetVars: Object.keys(self.env) });
    await adapter.waitReady();
    log.info("bridge ready", { elapsed: elapsed(t1) });
  } catch (err) {
    // The fork exists but the child never became usable — nothing else will ever close it.
    await forkedSb.close().catch(cleanupFailed(log, { sandboxId: forkedSb.sandboxId }));
    throw err;
  }

  // The forked sandbox's actual ledger name (auto-generated by fork, not
  // childSpec.name) is what `alineo agents` displays and what future forks
  // would derive a `fork-<name>-<id>` label from — report that as this
  // Alineo's name, not the spec's own. `resourceId` is NOT renamed alongside it — it stays
  // `childResourceId` (computed above, before the fork), which is also what was actually
  // passed to `self.sandbox.fork()`'s override, so the ledger record and `child.resourceRef`
  // (which reads `AgentConstructorArgs.spec.resourceId`) agree.
  const namedChildSpec: AgentSpec = {
    ...childSpec,
    name: forkedSb.name,
    resourceId: childResourceId,
  };
  return {
    sandbox: forkedSb,
    spec: namedChildSpec,
    env: childEnv,
    adapter,
    fromSnapshot: false,
    runId,
    ...(childVolumes ? { volumes: childVolumes } : {}),
  };
}

/**
 * Seed a just-constructed spawn child's memory from its parent — the memory-layer
 * counterpart to `spawnChild()`'s sandbox-level fork above. Called from `Alineo.spawn()`
 * after the child is constructed (not from `spawnChild()` itself, which runs before the
 * child exists and so has no `child.resourceRef` to fork into yet).
 *
 * A no-op when `parentMemory` is `undefined` — most agents don't have `.memory` configured.
 * Otherwise forks an independent snapshot copy the child can mutate on its own, not a live
 * share of the parent's scope (`child.resourceRef` already names a different resource — the
 * child spec's own name — so this seeds that scope rather than overwriting the parent's).
 *
 * The sandbox fork has already succeeded by the time this runs (`child.sandbox` is live) —
 * if the memory-layer fork throws, close the child sandbox before rethrowing rather than
 * leaving it orphaned with nothing left to close it.
 */
export async function forkChildMemory(
  parentMemory: Memory | undefined,
  parentRef: ResourceRef,
  child: { resourceRef: ResourceRef; close: () => Promise<void> },
): Promise<void> {
  if (!parentMemory) return;
  try {
    await parentMemory.fork(parentRef, child.resourceRef.resourceId);
  } catch (err) {
    await child
      .close()
      .catch(cleanupFailed(agentLog, { resourceId: child.resourceRef.resourceId }));
    throw err;
  }
}
