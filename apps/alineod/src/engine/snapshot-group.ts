/**
 * The snapshots that alineod takes of a parent's sandbox to make its children.
 *
 * The children that wait for the same parent share one snapshot: the first of them opens a group,
 * the rest join it, and the group closes when its snapshot starts. A child that arrives after that
 * waits for the next one. So a child's snapshot always starts after the request for the child, and
 * nothing here has to know whether the parent changed.
 *
 * Two snapshots of one sandbox never overlap (opensandbox-group/OpenSandbox#1831): on the Docker
 * runtime, two `docker commit`s of one container can each come back `Ready` while silently missing
 * files. Starting several children from one finished snapshot is not a commit, so those run side by
 * side, as many as admission lets through.
 *
 * The snapshot is only a way to start the children, but OpenSandbox refuses to delete it while a
 * sandbox made from it exists (`SNAPSHOT::DELETE_CONFLICT`). So the last child of a group deletes
 * it when that child closes, and a run does not leave one image behind for each fork. A restart
 * of alineod forgets which snapshots are in use, so those stay.
 */
import type { Alineo } from "alineo";
import { getLogger } from "@alineo-labs/logger";
import { withAdmission } from "./admission";

const log = getLogger("alineod");

const queues = new Map<string, Promise<unknown>>();

/** Run `task` when everything queued for this sandbox before it has settled, well or not. */
export function inSandboxQueue<T>(sandboxId: string, task: () => Promise<T>): Promise<T> {
  const prior = queues.get(sandboxId) ?? Promise.resolve();
  const run = prior.then(task, task);
  const tail = run.then(
    () => {},
    () => {},
  );
  queues.set(sandboxId, tail);
  // Forget the key after the last task, so the map does not grow for the life of the process.
  void tail.finally(() => {
    if (queues.get(sandboxId) === tail) queues.delete(sandboxId);
  });
  return run;
}

interface Member {
  runId: string;
  childId: string;
}

interface Group {
  members: Member[];
  snapshot: Promise<string | null>;
}

/** A snapshot that still has children that use it. */
const pending = new Map<string, { source: Alineo; left: number }>();

/** The snapshot each live child started from. */
const byChild = new Map<string, string>();

/** The groups whose snapshot has not started, by sandbox. */
const open = new Map<string, Group>();

/**
 * The id of the next snapshot of `source`'s sandbox, shared with the other children that ask before
 * it starts. `null` when every child that asked was stopped first, so none was taken. A failed
 * snapshot fails each child of its group.
 */
export function sharedSnapshot(
  source: Alineo,
  member: Member,
  isCancelled: (childId: string) => boolean,
): Promise<string | null> {
  const sandboxId = source.sandboxId;
  const joined = open.get(sandboxId);
  if (joined) {
    joined.members.push(member);
    return joined.snapshot;
  }

  const members = [member];
  const group: Group = {
    members,
    snapshot: inSandboxQueue(sandboxId, async () => {
      const wanted = () => members.find((m) => !isCancelled(m.childId));
      const close = () => {
        if (open.get(sandboxId) === group) open.delete(sandboxId);
      };
      try {
        const first = wanted();
        if (!first) return null;
        // The group stays open while it waits for the slot, so later children still join.
        return await withAdmission(first.runId, first.childId, async () => {
          close();
          if (!wanted()) return null;
          const id = await source.sandbox.checkpoint();
          // The group is closed, so `members` is final: each member calls `releaseSnapshot` once.
          pending.set(id, { source, left: members.length });
          return id;
        });
      } finally {
        close();
      }
    }),
  };
  open.set(sandboxId, group);
  return group.snapshot;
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
