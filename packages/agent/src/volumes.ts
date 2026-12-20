import { LedgerEvent, type LedgerEntry } from "@alineo-labs/core";
import type { Volume } from "@alineo-labs/sandbox";

/** Where an agent's files live. Most specs and cookbooks use it as their working directory. */
export const WORKSPACE_DIR = "/workspace";

/** Every volume alineo creates starts with this, so `alineo volumes prune` can find them. */
export const VOLUME_PREFIX = "alineo-";

/**
 * The two persistent volumes of an agent with `checkpoint: true`: one for its files, one for
 * the harness's session.
 *
 * Two volumes, not one with two `subPath`s: on Docker a `subPath` must already exist when the
 * container is created, and a new volume has no subdirectories.
 *
 * `key` is the agent's own id, not a sandbox id: a sandbox id changes when a lost container is
 * replaced, and the replacement must mount the same volumes.
 */
export function agentVolumes(key: string, sessionDir: string): Volume[] {
  return [
    { name: "workspace", mountPath: WORKSPACE_DIR, claimName: `${VOLUME_PREFIX}${key}-ws` },
    { name: "session", mountPath: sessionDir, claimName: `${VOLUME_PREFIX}${key}-sess` },
  ];
}

/**
 * A file alineo writes on the session volume when it first mounts it. A volume that is recorded in
 * the ledger but missing on this host (a new host, or a pruned volume) is created again empty, so
 * the file's absence is how a restore knows the agent's state did not come back.
 */
const VOLUME_MARKER = ".alineo-volume";

/** The part of `SandboxHandle` the marker needs. */
interface MarkerEnd {
  exec(cmd: string, opts: { strict: false }): PromiseLike<{ exitCode: number }>;
  writeFile(path: string, content: string): Promise<void>;
}

const markerPath = (volumes: Volume[]) =>
  `${(volumes.find((v) => v.name === "session") ?? volumes[0]!).mountPath}/${VOLUME_MARKER}`;

/** Mark the agent's session volume as holding its state. */
export async function markVolumes(sb: MarkerEnd, volumes: Volume[]): Promise<void> {
  await sb.writeFile(markerPath(volumes), new Date().toISOString());
}

/** Whether the mounted session volume is one this agent wrote before, not a new empty one. */
export async function volumesHeldState(sb: MarkerEnd, volumes: Volume[]): Promise<boolean> {
  return (await sb.exec(`test -f ${markerPath(volumes)}`, { strict: false })).exitCode === 0;
}

/** The volumes a sandbox was created with, from its own `SandboxCreated` ledger entry. */
export function volumesOf(entries: LedgerEntry[]): Volume[] | undefined {
  const created = entries.find((e) => e.event === LedgerEvent.SandboxCreated);
  const volumes = (created?.payload as { volumes?: Volume[] } | undefined)?.volumes;
  return volumes && volumes.length > 0 ? volumes : undefined;
}

/** The part of `SandboxHandle` the workspace copy needs. */
interface CopyEnd {
  exec(cmd: string): PromiseLike<{ exitCode: number }>;
  readFileBytes(path: string): Promise<Uint8Array>;
  writeFileBytes(path: string, bytes: Uint8Array): Promise<void>;
}

/**
 * Copy `/workspace` from one sandbox into another, once. A fork is a snapshot of the parent, and
 * a snapshot does not include volume contents, so a child of an agent with volumes would
 * otherwise start with the setup snapshot's `/workspace`, not its parent's.
 *
 * The whole archive passes through this process's memory. That is one copy per fork, not one
 * per turn.
 */
export async function copyWorkspace(from: CopyEnd, to: CopyEnd): Promise<void> {
  const archive = `/tmp/alineo-workspace-${crypto.randomUUID()}.tar.gz`;
  await from.exec(`tar czf ${archive} -C ${WORKSPACE_DIR} .`);
  try {
    await to.writeFileBytes(archive, await from.readFileBytes(archive));
    await to.exec(
      `mkdir -p ${WORKSPACE_DIR} && tar xzf ${archive} -C ${WORKSPACE_DIR} && rm -f ${archive}`,
    );
  } finally {
    await from.exec(`rm -f ${archive}`);
  }
}
