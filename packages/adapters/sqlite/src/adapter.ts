import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  Volume,
  IStorageAdapter,
  LedgerEntry,
  LedgerEvent,
  SandboxDetails,
  ListSandboxOptions,
  EnvironmentRecord,
  CheckpointInfo,
} from "@alineo-labs/core";
import { DEFAULT_PROVIDER_ID, SandboxStatus } from "@alineo-labs/core";
import { MIGRATION_SQL } from "./migrations";
import { renameEventsStatement } from "@alineo-labs/ledger";

type EnvRow = {
  name: string;
  snapshot_id: string;
  image: string;
  built_at: number;
};

type Row = {
  sandbox_id: string;
  name: string;
  step_idx: number;
  branch: number | null;
  event: string;
  payload: string | null;
  error: string | null;
  ts: number;
};

type AggRow = {
  name: string;
  sandbox_id: string;
  started_at: number | null;
  completed_at: number | null;
  is_closed: number;
  exec_count: number;
  run_id: string | null;
  resource_id: string | null;
  team_id: string | null;
  parent_sandbox_id: string | null;
  provider: string | null;
  volumes: string | null;
};

const AGG_SQL = (whereClause: string) => `
  WITH agg AS (
    SELECT
      name,
      sandbox_id,
      MIN(CASE WHEN event = 'sandbox.created' THEN ts END) AS started_at,
      MAX(CASE WHEN event = 'sandbox.closed'  THEN ts END) AS completed_at,
      MAX(CASE WHEN event = 'sandbox.closed'  THEN 1 ELSE 0 END) AS is_closed,
      CAST(COUNT(CASE WHEN event = 'exec.completed' THEN 1 END) AS INTEGER) AS exec_count,
      MAX(CASE WHEN event = 'sandbox.created' THEN json_extract(payload, '$.runId') END) AS run_id,
      MAX(CASE WHEN event = 'sandbox.created' THEN json_extract(payload, '$.resourceId') END) AS resource_id,
      MAX(CASE WHEN event = 'sandbox.created' THEN json_extract(payload, '$.teamId') END) AS team_id,
      MAX(CASE WHEN event = 'sandbox.created' THEN json_extract(payload, '$.parentSandboxId') END) AS parent_sandbox_id,
      MAX(CASE WHEN event = 'sandbox.created' THEN json_extract(payload, '$.provider') END) AS provider,
      MAX(CASE WHEN event = 'sandbox.created' THEN json_extract(payload, '$.volumes') END) AS volumes
    FROM alineo_events
    ${whereClause}
    GROUP BY name, sandbox_id
  )
  SELECT * FROM agg WHERE started_at IS NOT NULL ORDER BY started_at DESC
`;

function aggRowToDetails(row: AggRow): SandboxDetails {
  if (row.started_at == null) {
    // AGG_SQL's WHERE clause already excludes rows with no started_at; this only
    // trips if that invariant is ever broken.
    throw new Error(
      `corrupt ledger: aggregated row for ${row.name}/${row.sandbox_id} has no started_at`,
    );
  }
  return {
    name: row.name,
    sandboxId: row.sandbox_id,
    status: row.is_closed ? SandboxStatus.Completed : SandboxStatus.Running,
    startedAt: row.started_at,
    completedAt: row.completed_at ?? undefined,
    execCount: row.exec_count,
    // Older ledger rows written before this field existed have no runId recorded at
    // all — fall back to the sandboxId itself so every session still has *some*
    // stable, unique identity rather than an empty string.
    runId: row.run_id ?? row.sandbox_id,
    resourceId: row.resource_id ?? undefined,
    teamId: row.team_id ?? undefined,
    parentSandboxId: row.parent_sandbox_id ?? undefined,
    // Rows written before provider ids existed recorded none, and all came from OpenSandbox.
    provider: row.provider ?? DEFAULT_PROVIDER_ID,
    ...(row.volumes ? { volumes: JSON.parse(row.volumes) as Volume[] } : {}),
  };
}

function applyOpts(details: SandboxDetails[], opts?: ListSandboxOptions): SandboxDetails[] {
  let result = details;
  if (opts?.before != null) {
    const before = opts.before;
    result = result.filter((d) => d.startedAt < before);
  }
  if (opts?.status != null) result = result.filter((d) => d.status === opts.status);
  if (opts?.runId != null) result = result.filter((d) => d.runId === opts.runId);
  if (opts?.resourceId != null) result = result.filter((d) => d.resourceId === opts.resourceId);
  if (opts?.teamId != null) result = result.filter((d) => d.teamId === opts.teamId);
  if (opts?.provider != null) result = result.filter((d) => d.provider === opts.provider);
  if (opts?.limit != null) result = result.slice(0, opts.limit);
  return result;
}

function rowToEntry(row: Row): LedgerEntry {
  return {
    sandboxId: row.sandbox_id,
    name: row.name,
    stepIndex: row.step_idx,
    branch: row.branch ?? undefined,
    event: row.event as LedgerEvent,
    payload: row.payload !== null ? (JSON.parse(row.payload) as unknown) : undefined,
    error: row.error ?? undefined,
    ts: row.ts,
  };
}

export class SQLiteAdapter implements IStorageAdapter {
  private readonly db: Database;

  constructor(path: string) {
    // create: true only creates the db *file* -- bun:sqlite doesn't create missing parent
    // directories, so a fresh checkout using the common `new SQLiteAdapter("./.alineo/ledger.db")`
    // pattern throws SQLITE_CANTOPEN before ever getting a chance to write anything. Safe to
    // call unconditionally: dirname(":memory:") is ".", and mkdirSync(".", {recursive:true}) is
    // a no-op.
    try {
      mkdirSync(dirname(path), { recursive: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    this.db = new Database(path, { create: true });
  }

  async connect(): Promise<void> {
    // Superseded by MIGRATION_SQL's composite alineo_events_name_sandbox_ts index -- drop them
    // on an existing database too, not just skip creating them on a fresh one, since a stale
    // single-column index still costs a write on every append for no read anything uses anymore.
    this.db.run("DROP INDEX IF EXISTS alineo_events_sandbox_id;");
    this.db.run("DROP INDEX IF EXISTS alineo_events_name;");
    this.db.run(MIGRATION_SQL);
    // Rename any pre-namespacing rows. Runs after the table exists and before any read —
    // `getSandboxDetails` aggregates on `event = 'sandbox.created'`, so an unmigrated row
    // would present as a session that never started rather than as an error.
    const rename = renameEventsStatement();
    this.db.run(rename.sql, rename.params);
    // WAL mode prevents writer from blocking readers on concurrent access
    this.db.run("PRAGMA journal_mode = WAL;");
    // Pinned rather than inherited from the SQLite build: under WAL, NORMAL can lose the last
    // commits on power loss, and resume replays from this ledger.
    this.db.run("PRAGMA synchronous = FULL;");
  }

  async close(): Promise<void> {
    this.db.close();
  }

  async append(entry: LedgerEntry): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO alineo_events (sandbox_id, name, step_idx, branch, event, payload, error, ts)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.sandboxId,
        entry.name,
        entry.stepIndex,
        entry.branch ?? null,
        entry.event,
        entry.payload !== undefined ? JSON.stringify(entry.payload) : null,
        entry.error ?? null,
        entry.ts,
      );
  }

  async readAll(name: string, sandboxId: string): Promise<LedgerEntry[]> {
    const rows = this.db
      .prepare<Row, [string, string]>(
        `SELECT sandbox_id, name, step_idx, branch, event, payload, error, ts
         FROM alineo_events
         WHERE name = ? AND sandbox_id = ?
         ORDER BY ts ASC, id ASC`,
      )
      .all(name, sandboxId);
    return rows.map(rowToEntry);
  }

  async lastCheckpoint(name: string, sandboxId: string): Promise<LedgerEntry | null> {
    const row = this.db
      .prepare<Row, [string, string]>(
        `SELECT sandbox_id, name, step_idx, branch, event, payload, error, ts
         FROM alineo_events
         WHERE name = ? AND sandbox_id = ? AND event = 'sandbox.checkpoint_created'
         ORDER BY ts DESC, id DESC
         LIMIT 1`,
      )
      .get(name, sandboxId);
    return row ? rowToEntry(row) : null;
  }

  async listSandboxDetails(name: string, opts?: ListSandboxOptions): Promise<SandboxDetails[]> {
    const rows = this.db.prepare<AggRow, [string]>(AGG_SQL("WHERE name = ?")).all(name);
    return applyOpts(rows.map(aggRowToDetails), opts);
  }

  async listAllSandboxDetails(opts?: ListSandboxOptions): Promise<SandboxDetails[]> {
    const rows = this.db.prepare<AggRow, []>(AGG_SQL("")).all();
    return applyOpts(rows.map(aggRowToDetails), opts);
  }

  async getSandboxDetails(name: string, sandboxId: string): Promise<SandboxDetails | null> {
    const row = this.db
      .prepare<AggRow, [string, string]>(AGG_SQL("WHERE name = ? AND sandbox_id = ?"))
      .get(name, sandboxId);
    return row ? aggRowToDetails(row) : null;
  }

  async deleteSandbox(name: string, sandboxId: string): Promise<void> {
    this.db
      .prepare<void, [string, string]>(
        `DELETE FROM alineo_events WHERE name = ? AND sandbox_id = ?`,
      )
      .run(name, sandboxId);
  }

  async listCheckpoints(name: string, sandboxId: string): Promise<CheckpointInfo[]> {
    const rows = this.db
      .prepare<Row, [string, string]>(
        `SELECT sandbox_id, name, step_idx, branch, event, payload, error, ts
         FROM alineo_events
         WHERE name = ? AND sandbox_id = ? AND event = 'sandbox.checkpoint_created'
         ORDER BY ts ASC, id ASC`,
      )
      .all(name, sandboxId);
    return rows.map((r) => {
      const p =
        r.payload !== null
          ? (JSON.parse(r.payload) as { snapshotId: string; name?: string })
          : { snapshotId: "" };
      return { snapshotId: p.snapshotId, tag: p.name, createdAt: r.ts };
    });
  }

  async getEnvironment(name: string): Promise<EnvironmentRecord | null> {
    const row = this.db
      .prepare<EnvRow, [string]>(
        "SELECT name, snapshot_id, image, built_at FROM alineo_environments WHERE name = ?",
      )
      .get(name);
    return row
      ? { name: row.name, snapshotId: row.snapshot_id, image: row.image, builtAt: row.built_at }
      : null;
  }

  async saveEnvironment(record: EnvironmentRecord): Promise<void> {
    this.db
      .prepare<void, [string, string, string, number]>(
        `INSERT INTO alineo_environments (name, snapshot_id, image, built_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET snapshot_id = excluded.snapshot_id, image = excluded.image, built_at = excluded.built_at`,
      )
      .run(record.name, record.snapshotId, record.image, record.builtAt);
  }

  async deleteEnvironment(name: string): Promise<void> {
    this.db.prepare<void, [string]>("DELETE FROM alineo_environments WHERE name = ?").run(name);
  }

  async listEnvironments(): Promise<EnvironmentRecord[]> {
    const rows = this.db
      .prepare<EnvRow, []>(
        "SELECT name, snapshot_id, image, built_at FROM alineo_environments ORDER BY built_at DESC",
      )
      .all();
    return rows.map((r) => ({
      name: r.name,
      snapshotId: r.snapshot_id,
      image: r.image,
      builtAt: r.built_at,
    }));
  }
}
