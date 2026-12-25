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
import { withAdmission } from "./admission";
import { trackSnapshot } from "./snapshot-release";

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
        return await withAdmission(
          first.runId,
          first.childId,
          async () => {
            close();
            if (!wanted()) return null;
            const id = await source.sandbox.checkpoint();
            // The group is closed, so `members` is final: each member calls `releaseSnapshot` once.
            trackSnapshot(id, source, members.length);
            return id;
          },
          () => !wanted(),
        );
      } finally {
        close();
      }
    }),
  };
  open.set(sandboxId, group);
  return group.snapshot;
}
