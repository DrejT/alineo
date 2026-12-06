import { SandboxStatus, type SandboxDetails } from "./ledger";

/** One persistent volume as the ledger sees it. */
export interface VolumeUsage {
  claimName: string;
  /** The newest sandbox that mounted it. */
  sandboxId: string;
  /**
   * False only when that newest sandbox was closed on purpose (`sandbox.closed`). A sandbox whose
   * container was lost is never closed in the ledger, so its volumes stay in use: they are what
   * a resume needs.
   */
  inUse: boolean;
}

/**
 * Which volumes the given sessions mounted, and whether each is still in use. A volume is judged by
 * the newest session that mounted it, because a session that replaced a lost one mounts the same
 * volumes and the lost one is never closed.
 */
export function volumeUsage(sandboxes: SandboxDetails[]): VolumeUsage[] {
  const newest = new Map<string, SandboxDetails>();
  for (const sb of sandboxes) {
    for (const v of sb.volumes ?? []) {
      const seen = newest.get(v.claimName);
      if (!seen || sb.startedAt > seen.startedAt) newest.set(v.claimName, sb);
    }
  }
  return [...newest].map(([claimName, sb]) => ({
    claimName,
    sandboxId: sb.sandboxId,
    inUse: sb.status !== SandboxStatus.Completed,
  }));
}
