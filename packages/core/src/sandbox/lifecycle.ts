import type { Volume } from "@alineo-labs/provider";
import { SandboxError } from "../errors";
import type { CheckpointInfo } from "../ledger";
import { LedgerEvent, type LedgerEntry } from "../ledger";
import {
  reconstructBoundCredentials,
  resolveBoundCredential,
  type CredentialResolver,
} from "../credentials";
import { effectiveNetworkPolicy } from "../egress";
import { requireCapability } from "./capabilities";
import type { SandboxInternal } from "./internal";
import type { SandboxHandle } from "./sandbox";

/** Return all checkpoints for this sandbox in creation order. */
export function listCheckpoints(sb: SandboxInternal): Promise<CheckpointInfo[]> {
  return sb.deps.adapter.listCheckpoints(sb.name, sb.sandboxId);
}

/**
 * Freeze the sandbox container. Releases compute on Kubernetes; on Docker it
 * is a cgroup freeze that preserves in-memory state.
 *
 * All pending exec calls will throw `SandboxError` until `resume()` is called.
 * `close()` remains valid on a paused sandbox.
 */
export async function pause(sb: SandboxInternal): Promise<void> {
  requireCapability(sb.deps.provider, "pause", sb.sandboxId);
  await sb.deps.provider.pauseSandbox(sb.sandboxId);
  sb.setPaused(true);
  // Same dangling-connection concern as close() — the paused container can't respond
  // to a lingering exec stream anyway, and the next exec() re-resolves a fresh client.
  sb.disposeExecClient();
  sb.clearExecClient();
  await sb.emit(LedgerEvent.SandboxPaused, -1);
  sb.deps.hooks?.onSandboxPaused?.(sb.sandboxId);
}

/**
 * Restore a paused sandbox to Running state. The execd endpoint is not
 * re-resolved here — `pause()` clears the cached client, so it's lazily
 * re-resolved on the next call that needs it (e.g. the next `exec()`).
 *
 * On Docker, this unfreezes the container instantly. On Kubernetes, a new pod
 * is created from the OCI snapshot — in-memory process state is not preserved.
 * Polls until the sandbox reports Running before returning.
 */
export async function resume(sb: SandboxInternal): Promise<void> {
  requireCapability(sb.deps.provider, "pause", sb.sandboxId);
  await sb.deps.provider.resumeSandbox(sb.sandboxId);
  sb.setPaused(false);
  await sb.waitForRunning();
  await sb.emit(LedgerEvent.SandboxResumed, -1);
  sb.deps.hooks?.onSandboxResumed?.(sb.sandboxId);
}

/**
 * Capture a snapshot of the sandbox's current filesystem state.
 *
 * Writes a `checkpoint_created` event to the ledger with the snapshot ID and
 * returns the snapshot ID. Use `Sandbox.resume(sandboxId)` to restore from
 * the latest checkpoint, or pass the returned ID to `Sandbox.restoreSnapshot()`.
 */
export async function checkpoint(sb: SandboxInternal, name?: string): Promise<string> {
  requireCapability(sb.deps.provider, "snapshot", sb.sandboxId);
  const snap = await sb.deps.provider.createSnapshot(sb.sandboxId);
  await sb.waitForSnapshot(snap.id);
  await sb.emit(LedgerEvent.CheckpointCreated, -1, { snapshotId: snap.id, name });
  sb.deps.hooks?.onCheckpoint?.(sb.sandboxId, snap.id, name);
  return snap.id;
}

/**
 * Delete a snapshot that `checkpoint()` of this sandbox took. Children already started from it keep
 * running. Returns `false` when the provider cannot delete snapshots.
 */
export async function deleteCheckpoint(sb: SandboxInternal, snapshotId: string): Promise<boolean> {
  if (!sb.deps.provider.deleteSnapshot) return false;
  const entries = await sb.deps.adapter.readAll(sb.name, sb.sandboxId);
  if (!hasCheckpoint(entries, snapshotId)) {
    throw new SandboxError(
      `Snapshot ${snapshotId} is not a checkpoint of this sandbox`,
      sb.sandboxId,
      "SNAPSHOT_FAILED",
    );
  }
  await sb.deps.provider.deleteSnapshot(snapshotId);
  return true;
}

const hasCheckpoint = (entries: LedgerEntry[], snapshotId: string): boolean =>
  entries.some(
    (e) =>
      e.event === LedgerEvent.CheckpointCreated &&
      (e.payload as { snapshotId?: string } | undefined)?.snapshotId === snapshotId,
  );

/**
 * Snapshot the current sandbox and return a new independent `SandboxHandle` from that state.
 *
 * The original sandbox keeps running. Both operate on separate containers restored
 * from the same snapshot. Equivalent to `checkpoint()` followed by `Sandbox.restoreSnapshot()`
 * into a new sandbox, but without closing the original.
 *
 * @param runId  Override the forked sandbox's run correlation ID instead of inheriting
 *   whatever this sandbox's own creation closed over. Needed when forking across a process
 *   boundary (e.g. `alineo spawn`, which re-`Alineo.attach()`es in a brand-new CLI process with
 *   no access to the original in-memory closure) — the caller reads the correct value from
 *   `process.env.ALINEO_RUN_ID` and passes it explicitly rather than relying on this sandbox's
 *   own (possibly unknown) default.
 * @param opts.resolveCredential  Resolves values for credentials this sandbox has bound whose
 *   `CredentialSource` isn't `"env"` (or whose env var has since become unset) — the vault is
 *   sidecar-runtime-only, so it never survives the fork on its own. Only relevant if this
 *   sandbox has ever called `sb.credentials.set()`; a no-op otherwise. Throws `SandboxError`
 *   if a bound credential can't be resolved rather than silently omitting it from the child.
 * @param opts.credentialProxy  Force-enables the child's credential proxy even if this sandbox
 *   has no bound credentials of its own to carry over — for a caller that plans to register
 *   brand-new credentials on the child right after `fork()` returns (this sandbox's own bound
 *   credentials, if any, always enable it regardless of this flag).
 * @param opts.resourceId  Override the forked sandbox's resource scope (see
 *   `SandboxOptions.resourceId`) instead of inheriting this sandbox's own default — for a fork
 *   that's a *different* resource, not a continuation of this one's memory (e.g.
 *   `alineo`'s `Alineo.spawn()`, where the child is a semantically different agent).
 * @param opts.teamId  Same override, for team scope (see `SandboxOptions.teamId`). Independent
 *   of `opts.resourceId` — pass either, both, or neither.
 * @param opts.snapshotId  Start the child from a snapshot that `checkpoint()` of **this** sandbox
 *   already took, instead of taking a new one. Several forks can share one snapshot. The network
 *   policy and credentials are still the ones this sandbox has now.
 */
export async function fork(
  sb: SandboxInternal,
  tag?: string,
  runId?: string,
  opts?: {
    resolveCredential?: CredentialResolver;
    credentialProxy?: boolean;
    resourceId?: string;
    teamId?: string;
    volumes?: Volume[];
    snapshotId?: string;
  },
): Promise<SandboxHandle> {
  if (!sb.deps.fork)
    throw new SandboxError(
      "fork() is not supported on this sandbox",
      sb.sandboxId,
      "CAPABILITY_UNSUPPORTED",
      { details: { capability: "fork" } },
    );
  const snapshotId = opts?.snapshotId ?? (await checkpoint(sb, tag));

  // Reconstructed from this sandbox's own ledger, not some in-memory "currently bound" set —
  // the vault (the actual source of truth) doesn't expose a cheap way to ask "everything
  // that's live right now," and the ledger is already the mechanism `resume()` relies on for
  // the same reason.
  const entries = await sb.deps.adapter.readAll(sb.name, sb.sandboxId);
  // Only this sandbox's own snapshot: another one's filesystem would start under this sandbox's
  // credentials and network policy.
  if (opts?.snapshotId !== undefined && !hasCheckpoint(entries, opts.snapshotId)) {
    throw new SandboxError(
      `Snapshot ${opts.snapshotId} is not a checkpoint of this sandbox`,
      sb.sandboxId,
      "SNAPSHOT_FAILED",
    );
  }
  const boundCredentials = reconstructBoundCredentials(entries);
  const needsCredentialProxy = boundCredentials.size > 0 || opts?.credentialProxy === true;
  // The child boots with its parent's egress policy as it stands now (boot policy plus live
  // `sb.egress.*` changes), so a fork cannot reach a host its parent was denied. Before this, a
  // fork got allow-all or no policy at all. With no parent policy and a credential to inject,
  // the child still gets the old "wide open, not lockdown" sidecar, which only exists to make
  // the bound host(s) reachable.
  const parentPolicy = effectiveNetworkPolicy(entries);
  const networkPolicy =
    parentPolicy ??
    (needsCredentialProxy ? { defaultAction: "allow" as const, egress: [] } : undefined);

  const child = await sb.deps.fork(snapshotId, tag, runId, {
    networkPolicy,
    credentialProxy: needsCredentialProxy,
    resourceId: opts?.resourceId,
    teamId: opts?.teamId,
    volumes: opts?.volumes,
  });

  for (const [name, { binding, source }] of boundCredentials) {
    const value = await resolveBoundCredential(name, source, opts?.resolveCredential, sb.sandboxId);
    await child.credentials.set(name, value, binding, source);
  }

  return child;
}

const inFlightCloses = new WeakMap<SandboxInternal, Promise<void>>();

/**
 * Delete the sandbox container and release its resources.
 *
 * Always call `close()` when done — even on error — to avoid leaking containers.
 * Idempotent: concurrent calls wait for the in-flight close, and subsequent calls are no-ops.
 */
export function close(sb: SandboxInternal): Promise<void> {
  const existing = inFlightCloses.get(sb);
  if (existing) return existing;
  if (sb.isClosed()) return Promise.resolve();
  sb.setClosed(true);

  const run = (async () => {
    // Close open bash sessions (best-effort — container is being deleted anyway).
    await Promise.allSettled([...sb.openSessionClosers].map((fn) => fn()));
    sb.openSessionClosers.clear();
    // Force-cancel any exec streams parseSSE deliberately left open (see its comment
    // and ExecClient.disposeConnections()) — otherwise the underlying connection sits
    // ESTABLISHED until execd's own post-completion sleep elapses, which can outlive
    // this call and leave the host process's event loop alive with nothing left to do.
    sb.disposeExecClient();
    try {
      await sb.deps.provider.deleteSandbox(sb.sandboxId);
    } finally {
      try {
        await sb.emit(LedgerEvent.SandboxClosed, -1);
      } finally {
        sb.deps.hooks?.onSandboxClosed?.(sb.sandboxId);
        sb.deps.onClose?.();
      }
    }
  })();

  inFlightCloses.set(sb, run);
  void run.then(
    () => inFlightCloses.delete(sb),
    () => inFlightCloses.delete(sb),
  );
  return run;
}
