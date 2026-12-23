/**
 * Which snapshots of a fork still have children, and the delete when the last child closes. See
 * `snapshot-group.ts` for why the delete waits for the close. This file imports nothing from the
 * engine, so the registry and lifecycle can call it without an import cycle.
 */
import type { Alineo } from "alineo";
import { getLogger } from "@alineo-labs/logger";

const log = getLogger("alineod");

/** A snapshot that still has children that use it. */
const pending = new Map<string, { source: Alineo; left: number }>();

/** The snapshot each live child started from. */
const byChild = new Map<string, string>();

/** `count` children of one group will each call `releaseSnapshot` once. */
export function trackSnapshot(snapshotId: string, source: Alineo, count: number): void {
  pending.set(snapshotId, { source, left: count });
}

/** The child started from `snapshotId`. Its sandbox keeps the snapshot until `releaseChild`. */
export function holdSnapshot(childId: string, snapshotId: string): void {
  byChild.set(childId, snapshotId);
}

/** The child is closed. Call this for every agent: it does nothing for one that held no snapshot. */
export async function releaseChild(childId: string): Promise<void> {
  const snapshotId = byChild.get(childId);
  if (snapshotId === undefined) return;
  byChild.delete(childId);
  await releaseSnapshot(snapshotId);
}

const DELETE_TRIES = 3;

/**
 * One child of the group no longer needs `snapshotId`. The last child deletes the snapshot. A
 * failed delete only leaves an image behind, so it never fails the child.
 */
export async function releaseSnapshot(snapshotId: string): Promise<void> {
  const entry = pending.get(snapshotId);
  if (!entry || --entry.left > 0) return;
  pending.delete(snapshotId);
  for (let attempt = 1; attempt <= DELETE_TRIES; attempt++) {
    try {
      await entry.source.sandbox.deleteCheckpoint(snapshotId);
      return;
    } catch (err) {
      // The provider may still count a sandbox that is closing.
      if (attempt === DELETE_TRIES) {
        log.warn(`could not delete snapshot ${snapshotId}: ${(err as Error).message}`);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
}
