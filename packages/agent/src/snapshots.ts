import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DEFAULT_PROVIDER_ID } from "@alineo-labs/core";
import type { AgentSpec } from "./schema";

export interface AgentSnapshotRecord {
  specName: string;
  setupHash: string;
  /**
   * The sandbox provider that owns `snapshotId`. A snapshot id is meaningless to any other
   * provider, so it is part of the cache key. Absent on records written before this field
   * existed, which all came from OpenSandbox.
   */
  provider?: string;
  /** OpenSandbox snapshot ID returned by `sb.checkpoint()`. Pass to `client.restoreSnapshot()`. */
  snapshotId: string;
  createdAt: number;
  /** Who may reuse this snapshot. Absent: anyone sharing the file. See `AgentSnapshotStore`. */
  scope?: string;
}

/**
 * Part of every setup hash. Raise it when snapshots taken by older releases must not be used
 * again. `2`: earlier ones kept the env of the agent they were built for, secrets included.
 */
const SNAPSHOT_FORMAT = 2;

/**
 * Hash of the fields that require re-installing the harness or rerunning
 * setup: harness, harnessVersion, packages, and setup. Excludes env (hot-reloadable),
 * model/provider (harness flags only), and cosmetic fields.
 *
 * The hashed object deliberately keeps the **old** key names. This is a cache key, not a
 * vocabulary surface — nobody reads it — and changing the keys would change every existing
 * snapshot's hash, costing every user a ~90s rebuild of every agent instead of a ~3s snapshot
 * restore. To force that rebuild on purpose, raise `SNAPSHOT_FORMAT`.
 *
 * `harness` is the id of the adapter that did the install, when it is not the spec's own. A
 * snapshot without Pi in it must not be what a Pi agent with the same setup starts from.
 */
export function computeSetupHash(spec: AgentSpec, harness: string = spec.harness): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        format: SNAPSHOT_FORMAT,
        cli: harness,
        cliVersion: spec.harnessVersion ?? "latest",
        packages: [...(spec.packages ?? [])].sort(),
        setup: spec.setup ?? [],
      }),
    )
    .digest("hex")
    .slice(0, 12);
}

/**
 * The store name of a harness's base snapshot. A spec name is free text, so this one is spelled
 * so that no real spec is likely to pick it. The hash differs from every spec hash anyway.
 */
export function baseSnapshotName(harness: string): string {
  return `__alineo-base__:${harness}`;
}

/**
 * Hash of what a base snapshot holds: the harness, at its version, installed into a bare
 * `node:22` sandbox. Packages and setup steps are not in it. They run on top of the base, and
 * the full per-spec snapshot (see `computeSetupHash`) is taken after them.
 */
export function computeBaseHash(spec: AgentSpec, harness: string = spec.harness): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        format: SNAPSHOT_FORMAT,
        base: harness,
        version: spec.harnessVersion?.trim() || "latest",
      }),
    )
    .digest("hex")
    .slice(0, 12);
}

/** Derive the agent-snapshots.json path from the ledger adapter path. */
export function snapshotsPath(adapterPath: string): string {
  return `${dirname(adapterPath)}/agent-snapshots.json`;
}

/**
 * File-backed store for agent snapshot records, keyed by specName + setupHash.
 *
 * With a `scope`, the store reads, replaces and deletes only that scope's records. A spec's setup
 * steps can leave private data in the snapshot (a cloned repository), so agents of different
 * owners that share one file must not start from each other's.
 */
export class AgentSnapshotStore {
  constructor(
    private readonly path: string,
    private readonly scope?: string,
  ) {}

  private async _read(): Promise<Record<string, AgentSnapshotRecord>> {
    try {
      return JSON.parse(await readFile(this.path, "utf-8")) as Record<string, AgentSnapshotRecord>;
    } catch {
      return {};
    }
  }

  private async _write(data: Record<string, AgentSnapshotRecord>): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, JSON.stringify(data, null, 2));
  }

  /**
   * OpenSandbox keeps the key it always had, so every existing file keeps working. Another
   * provider's records get its id as a prefix, so two providers sharing one file never read
   * or replace each other's snapshot ids.
   */
  private _key(specName: string, setupHash: string, provider: string) {
    const key =
      provider === DEFAULT_PROVIDER_ID
        ? `${specName}:${setupHash}`
        : `${provider}:${specName}:${setupHash}`;
    return this.scope === undefined ? key : `@${encodeURIComponent(this.scope)}:${key}`;
  }

  async get(
    specName: string,
    setupHash: string,
    provider: string = DEFAULT_PROVIDER_ID,
  ): Promise<AgentSnapshotRecord | null> {
    const record = (await this._read())[this._key(specName, setupHash, provider)];
    // A spec name is free text, so one could be spelled like another scope's key.
    return record && record.scope === this.scope ? record : null;
  }

  /**
   * Writes are read-modify-write on one file. Two at once (several specs finishing their setup
   * together, as when alineod restores a whole swarm onto a new machine) would each read the old
   * file and the second write would drop the first record. This chain runs them one at a time.
   * It guards one process: a second process on the same file is not supported.
   */
  private writing: Promise<unknown> = Promise.resolve();

  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writing.then(fn, fn);
    this.writing = run.catch(() => {});
    return run;
  }

  save(record: AgentSnapshotRecord): Promise<void> {
    return this.serialized(async () => {
      const data = await this._read();
      const provider = record.provider ?? DEFAULT_PROVIDER_ID;
      // Remove stale records for the same spec (different hash = old packages), for this provider
      // only. Another provider's snapshot of the same spec is still valid.
      for (const k of Object.keys(data)) {
        if (
          data[k].specName === record.specName &&
          data[k].scope === this.scope &&
          (data[k].provider ?? DEFAULT_PROVIDER_ID) === provider
        ) {
          delete data[k];
        }
      }
      data[this._key(record.specName, record.setupHash, provider)] = {
        ...record,
        ...(this.scope !== undefined ? { scope: this.scope } : {}),
      };
      await this._write(data);
    });
  }

  /** Remove all snapshot records for the given spec name. */
  delete(specName: string): Promise<void> {
    return this.serialized(async () => {
      const data = await this._read();
      for (const k of Object.keys(data)) {
        if (data[k].specName === specName && data[k].scope === this.scope) delete data[k];
      }
      await this._write(data);
    });
  }

  async list(): Promise<AgentSnapshotRecord[]> {
    return Object.values(await this._read());
  }
}
