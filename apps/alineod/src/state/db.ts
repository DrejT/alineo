/**
 * alineod's durable state — plain `bun:sqlite`, three tables (research/daemon.md §4).
 *
 * `ledger` is the source of truth (append-only); `agents` and `handles` are caches folded
 * from it by projection.ts and fully rebuildable. `seq` doubles as the SSE `Last-Event-ID`
 * marker.
 *
 * `ledger`'s reads/writes (durability-roadmap.md M3, 3.1b) go through `@alineo-labs/sqlite`'s
 * `SQLiteEngineLedger`, bound onto this exact table and its existing `run_id`/`agent_id`
 * columns (not renamed, not migrated onto a new schema) — the physical table is unchanged, but
 * the query/index logic is now the same shared, tested code the sandbox SDK's own ledger uses,
 * instead of an independently hand-rolled copy that can silently drift from it. Still
 * deliberately NOT `IStorageAdapter` (the sandbox SDK's full 14-method surface): this ledger's
 * partition shape (`run_id`/`agent_id`) and its other five tables (`agents`, `handles`,
 * idempotency, supervision counters, notify/inbox) have no sandbox-SDK equivalent and stay
 * exactly as hand-rolled `bun:sqlite` as before — see `plans/03-10-2026/
 * m3-survive-container-loss.md` for why those specifically stay out of scope here. `apps/
 * telemetry/db.ts` makes the same "not IStorageAdapter" call, for the same original reason,
 * and hasn't adopted `SQLiteEngineLedger` (out of scope for this chunk).
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { getLogger } from "@alineo-labs/logger";
import { SQLiteEngineLedger } from "@alineo-labs/sqlite";
import { DB_PATH } from "../../config";
import { migrateEventNames } from "./migrate-event-names";
import { migrateAgentSpecs } from "./migrate-agent-specs";

mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH, { create: true });
db.exec("PRAGMA journal_mode = WAL;");
// Pinned rather than inherited: Bun's bundled SQLite defaults to FULL, but the build default is
// what decides it (a system SQLite, or NORMAL under WAL, can drop the last commits on power
// loss). A ledger event is only "committed" if it survives that.
db.exec("PRAGMA synchronous = FULL;");
db.exec("PRAGMA foreign_keys = ON;");
// A second process can touch this file — an instance booting against it checks the lease
// (lease.ts). Wait out its brief write lock instead of failing with SQLITE_BUSY.
db.exec("PRAGMA busy_timeout = 5000;");

db.exec(`
CREATE TABLE IF NOT EXISTS ledger (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id    TEXT    NOT NULL,
  agent_id  TEXT,                         -- null for run-level events
  ts        INTEGER NOT NULL,             -- epoch ms
  event     TEXT    NOT NULL,             -- alineod agent_* event, or a forwarded harness event type
  payload   TEXT                          -- JSON
);
CREATE INDEX IF NOT EXISTS ledger_run ON ledger (run_id, seq);
CREATE INDEX IF NOT EXISTS ledger_agent_event ON ledger (agent_id, event, seq);

CREATE TABLE IF NOT EXISTS agents (
  agent_id        TEXT PRIMARY KEY,
  run_id          TEXT    NOT NULL,
  parent_agent_id TEXT,
  depth           INTEGER NOT NULL,
  spawn_index     INTEGER NOT NULL,
  state           TEXT    NOT NULL,       -- provisioning|running|spawning|paused|done|failed|aborted|lost
  spec_name       TEXT    NOT NULL,
  spec_json       TEXT    NOT NULL,
  sandbox_id      TEXT,
  -- Budget alineod passes to parent.spawn({ spawnDepth, maxAgents }) when THIS agent spawns.
  -- alineod owns this accounting because it drives .spawn() out-of-process -- the SDK's
  -- ALINEO_SPAWN_DEPTH env mechanism only works for in-sandbox "alineo spawn". Root gets it
  -- from its spec / the run budget; each child gets parent - 1. NULL means spawning disabled.
  spawn_budget      INTEGER,
  max_agents_budget INTEGER,
  -- Persisted so a spawn that's still pre-fork (waiting on waitFor, or -- for a root --
  -- still inside Alineo.start()) at crash time can be RETRIED on rehydrate instead of just
  -- marked lost. Before this, that intent only ever lived in the dead process's closure.
  wait_for        TEXT,                   -- JSON array of agentIds, or NULL
  prompt          TEXT,
  -- State before the most recent pause, restored on resume.
  paused_from     TEXT,
  -- Who paused it: operator (the target of a pause) or cascade (a descendant of one). NULL when not paused.
  paused_by       TEXT,
  created_at      INTEGER NOT NULL,
  ended_at        INTEGER,
  outcome         TEXT,                   -- success|failed|aborted|budget-exceeded|lost
  -- When a finished agent's sandbox was released (agent.released): stopped, its run deleted, or
  -- found gone on rehydrate. A released agent is never reconnected. NULL while it is still open.
  released_at     INTEGER
);
CREATE INDEX IF NOT EXISTS agents_run ON agents (run_id);
CREATE INDEX IF NOT EXISTS agents_parent ON agents (parent_agent_id);

CREATE TABLE IF NOT EXISTS handles (
  agent_id   TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL,
  state      TEXT NOT NULL,               -- pending|settled
  outcome    TEXT,
  result_ref TEXT,                        -- currently a local path; planned: fs://<agentId>/<path> (D-d)
  settled_at INTEGER
);

-- plans/07-10-2026/close-when.md: a run-level cache, same status as agents/handles above --
-- folded from run.started/run.closed by projection.ts's apply(), fully rebuildable. Nothing
-- else in this file stores anything at the run level; a run was previously only ever the set
-- of agents rows sharing one run_id.
CREATE TABLE IF NOT EXISTS runs (
  run_id     TEXT PRIMARY KEY,
  close_when TEXT    NOT NULL,   -- explicit|quiescent
  state      TEXT    NOT NULL,   -- open|closed
  closed_at  INTEGER,
  -- The one-shot CLAIM to close this run -- set the instant finalizeRun() is entered, well
  -- before state/closed_at above flip (those wait for the run.closed event, after every
  -- member's sandbox is actually released). Separate columns on purpose: see projection.ts's
  -- claimRunClose() for the race this separation fixes.
  closing_at INTEGER
);

-- D-f: client-supplied idempotency keys for POST /runs/:id/agents. Not ledger-backed (it's
-- request-dedup bookkeeping, not swarm history) -- rebuild() never touches this table.
CREATE TABLE IF NOT EXISTS spawn_idempotency (
  run_id   TEXT NOT NULL,
  key      TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  PRIMARY KEY (run_id, key)
);

-- Generalizes spawn_idempotency to pause/resume/stop/steer, which act on an existing agent
-- rather than minting one -- scoped by (agent_id, command, key), not (run_id, key). Same
-- non-ledger status as spawn_idempotency: request-dedup bookkeeping, not swarm history.
-- Reserve -> act -> record, per plan: a 'pending' row exists between the reserve and the
-- record, so a concurrent duplicate can see "in flight" rather than double-acting.
CREATE TABLE IF NOT EXISTS command_idempotency (
  agent_id      TEXT NOT NULL,
  command       TEXT NOT NULL,
  key           TEXT NOT NULL,
  status        TEXT NOT NULL,   -- pending | completed | failed
  response_json TEXT,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (agent_id, command, key)
);
`);

/** Additive column migrations — `ALTER TABLE ADD COLUMN` throws if the column already exists. */
for (const alter of [
  "ALTER TABLE agents ADD COLUMN spawn_budget INTEGER",
  "ALTER TABLE agents ADD COLUMN max_agents_budget INTEGER",
  "ALTER TABLE agents ADD COLUMN wait_for TEXT",
  "ALTER TABLE agents ADD COLUMN prompt TEXT",
  "ALTER TABLE agents ADD COLUMN paused_from TEXT",
  "ALTER TABLE agents ADD COLUMN paused_by TEXT",
  "ALTER TABLE agents ADD COLUMN released_at INTEGER",
  "ALTER TABLE agents ADD COLUMN provider TEXT",
  "ALTER TABLE agents ADD COLUMN loop TEXT",
  "ALTER TABLE runs ADD COLUMN closing_at INTEGER",
  "ALTER TABLE runs ADD COLUMN tenant_id TEXT",
  "ALTER TABLE runs ADD COLUMN actor TEXT",
  "ALTER TABLE agents ADD COLUMN sandbox_owner TEXT",
  "ALTER TABLE runs ADD COLUMN allow_shared_sandbox INTEGER",
]) {
  try {
    db.exec(alter);
  } catch {
    /* column already present */
  }
}

// agent-supervision.md: non-ledger bookkeeping, own table rather than columns on `agents` --
// same reason spawn_idempotency isn't columns on `agents` either: a fault-harness invariant
// snapshots `agents`/`handles` whole and replays the ledger to confirm they match exactly
// (tree-consistency.md #2). Mixing non-ledger counters into that table would make the invariant
// fail on a row that genuinely, correctly, doesn't survive a replay by design. Direct SQL writes,
// not replayed by rebuild(). A crash loses the exact count (worst case: a few extra retries
// before the circuit trips post-restart) -- the same bounded tolerance already accepted for a
// lost waitFor hold ("the operator just re-issues it").
db.exec(`
CREATE TABLE IF NOT EXISTS supervision_counters (
  agent_id             TEXT PRIMARY KEY,
  turn_retry_count     INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);
`);

// Tier 2 notifications (research/tier-1-2-plan.md #5) — both are ledger projections like
// agents/handles: rebuilt from notify_registered / inbox_* events, never written directly.
db.exec(`
CREATE TABLE IF NOT EXISTS notify_subscriptions (
  subscriber_id TEXT NOT NULL,
  on_agent_id   TEXT NOT NULL,
  run_id        TEXT NOT NULL,
  wake          INTEGER NOT NULL DEFAULT 0,  -- start a turn on an idle subscriber instead of queueing
  PRIMARY KEY (subscriber_id, on_agent_id)
);
CREATE INDEX IF NOT EXISTS notify_on ON notify_subscriptions (on_agent_id);

CREATE TABLE IF NOT EXISTS inbox (
  seq            INTEGER PRIMARY KEY,         -- the ledger seq of its inbox_queued event
  run_id         TEXT NOT NULL,
  agent_id       TEXT NOT NULL,               -- the recipient
  kind           TEXT NOT NULL,               -- notification | steer
  about_agent_id TEXT,
  about_spec     TEXT,
  outcome        TEXT,
  result_ref     TEXT,
  excerpt        TEXT,
  again          INTEGER NOT NULL DEFAULT 0,
  text           TEXT,                        -- steer: the message to deliver verbatim
  state          TEXT NOT NULL DEFAULT 'pending', -- pending | delivered | dropped
  delivered_as   TEXT,                        -- steer | turn | prompt, or the drop reason
  settled_at     INTEGER
);
CREATE INDEX IF NOT EXISTS inbox_agent ON inbox (agent_id, state);
`);

// The message board — projections folded from board.posted. `post_counts` backs the quotas, so a
// check does not count rows.
db.exec(`
CREATE TABLE IF NOT EXISTS posts (
  seq             INTEGER PRIMARY KEY,  -- the ledger seq of its board.posted event: the post id
  run_id          TEXT    NOT NULL,
  agent_id        TEXT,                 -- the author; null for an operator
  channel         TEXT    NOT NULL,
  reply_to        INTEGER,
  mentions        TEXT    NOT NULL,     -- JSON array of agent ids
  text            TEXT    NOT NULL,
  ts              INTEGER NOT NULL,
  idempotency_key TEXT,
  kind            TEXT    NOT NULL DEFAULT 'note',
  refs            TEXT    NOT NULL DEFAULT '[]'  -- JSON array of cited post ids
);
CREATE INDEX IF NOT EXISTS posts_run ON posts (run_id, seq);
CREATE INDEX IF NOT EXISTS posts_channel ON posts (run_id, channel, seq);
CREATE INDEX IF NOT EXISTS posts_thread ON posts (run_id, reply_to, seq);
CREATE UNIQUE INDEX IF NOT EXISTS posts_key
  ON posts (run_id, IFNULL(agent_id, ''), idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS post_mentions (
  agent_id TEXT    NOT NULL,
  seq      INTEGER NOT NULL,
  PRIMARY KEY (agent_id, seq)
);

CREATE TABLE IF NOT EXISTS post_counts (
  run_id TEXT    NOT NULL,
  author TEXT    NOT NULL,              -- an agent id, or '' for operators
  n      INTEGER NOT NULL,
  PRIMARY KEY (run_id, author)
);

-- One row per citation: post seq cites post ref. Search ranks a post by its citations.
CREATE TABLE IF NOT EXISTS post_refs (
  seq INTEGER NOT NULL,
  ref INTEGER NOT NULL,
  PRIMARY KEY (seq, ref)
);
CREATE INDEX IF NOT EXISTS post_refs_ref ON post_refs (ref, seq);
`);

// Posts written before kinds and references existed. The CREATE above has them for a new db.
for (const alter of [
  "ALTER TABLE posts ADD COLUMN kind TEXT NOT NULL DEFAULT 'note'",
  "ALTER TABLE posts ADD COLUMN refs TEXT NOT NULL DEFAULT '[]'",
]) {
  try {
    db.exec(alter);
  } catch {
    /* column already present */
  }
}

/**
 * Full-text search over posts, when this SQLite has FTS5. Without it, board search falls back to
 * a plain substring match (engine/board-search.ts), so a build without FTS5 still boots.
 */
export const HAS_POST_FTS = (() => {
  try {
    db.exec(
      "CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(text, content='', tokenize='porter')",
    );
    return true;
  } catch (err) {
    getLogger("alineod").warn("FTS5 is not available: board search uses a substring match", {
      err: String(err),
    });
    return false;
  }
})();

// The task queue (plans/30-12-2026/swarm-collaboration.md) — folded from task.* events. A claim
// is checked and written in one transaction (engine/tasks.ts), so two agents never hold one task.
db.exec(`
CREATE TABLE IF NOT EXISTS tasks (
  seq             INTEGER PRIMARY KEY,  -- the ledger seq of its task.added event: the task id
  run_id          TEXT    NOT NULL,
  parent          INTEGER,              -- split from this task; null for a root task
  title           TEXT    NOT NULL,
  detail          TEXT    NOT NULL,
  blocked_by      TEXT    NOT NULL,     -- JSON array of task ids that must be completed first
  state           TEXT    NOT NULL,     -- open | claimed | completed | failed
  owner           TEXT,                 -- the holder, or who completed or failed it
  author          TEXT,                 -- an agent id, or null for an operator
  summary         TEXT,                 -- completion summary or failure reason
  result_post     INTEGER,
  idempotency_key TEXT,
  ts              INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_run_state ON tasks (run_id, state, seq);
CREATE INDEX IF NOT EXISTS tasks_owner ON tasks (owner, state);
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks (parent);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_key
  ON tasks (run_id, IFNULL(author, ''), idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Model usage per agent, from the latest agent.ended that carried it. A session's stats are
-- cumulative, so the latest value is the agent's total.
CREATE TABLE IF NOT EXISTS agent_usage (
  run_id   TEXT    NOT NULL,
  agent_id TEXT    NOT NULL PRIMARY KEY,
  cost_usd REAL    NOT NULL,
  tokens   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_usage_run ON agent_usage (run_id);
`);

// Triggers (plans/26-12-2026/triggers.md) — projections folded from trigger.* events, which are
// written with the trigger id as their ledger scope. `trigger_fires` is also the claim: one row per
// (trigger, fire id), so an occurrence that already has a row never starts a second run.
db.exec(`
CREATE TABLE IF NOT EXISTS triggers (
  trigger_id    TEXT PRIMARY KEY,
  name          TEXT    NOT NULL,
  tenant_id     TEXT,
  actor         TEXT,
  kind          TEXT    NOT NULL,          -- schedule|webhook|event
  definition    TEXT    NOT NULL,          -- JSON: source, action, policy
  state         TEXT    NOT NULL,          -- active|paused
  paused_reason TEXT,
  next_fire_at  INTEGER,                   -- schedule: the next occurrence (epoch ms)
  key_hash      TEXT,                      -- webhook: SHA-256 hex of the secret path key
  queued        TEXT,                      -- JSON of the waiting trigger.queued payload, or NULL
  created_seq   INTEGER NOT NULL,          -- the trigger.added seq: an event source starts after it
  counted_from  INTEGER NOT NULL DEFAULT 0, -- the last trigger.resumed seq: older failures do not count
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS triggers_due ON triggers (kind, state, next_fire_at);
CREATE UNIQUE INDEX IF NOT EXISTS triggers_key ON triggers (key_hash) WHERE key_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS trigger_fires (
  trigger_id    TEXT    NOT NULL,
  fire_id       TEXT    NOT NULL,
  seq           INTEGER NOT NULL,          -- the ledger seq of the event that made the row
  source        TEXT    NOT NULL,          -- schedule|webhook|event|manual
  status        TEXT    NOT NULL,          -- fired|queued|skipped
  reason        TEXT,                      -- skipped: why
  run_id        TEXT,                      -- fired: the run it started
  scheduled_for INTEGER,
  origin        TEXT,                      -- JSON array of trigger ids, this one last
  at            INTEGER NOT NULL,
  outcome       TEXT,                      -- the root agent's outcome, once the run closed
  PRIMARY KEY (trigger_id, fire_id)
);
CREATE INDEX IF NOT EXISTS trigger_fires_run ON trigger_fires (run_id);
CREATE INDEX IF NOT EXISTS trigger_fires_at ON trigger_fires (trigger_id, at);

-- The model cost of each agent in a run a trigger started: the newest running total from its
-- agent.ended events. A run's cost is the sum over its agents.
CREATE TABLE IF NOT EXISTS trigger_run_costs (
  run_id   TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  cost_usd REAL NOT NULL,
  PRIMARY KEY (run_id, agent_id)
);
`);

// Not ledger-backed: how far an event source has read the ledger. A lost or stale cursor costs a
// re-read and nothing else, because a fire id that already has a row never fires again.
db.exec(`
CREATE TABLE IF NOT EXISTS trigger_cursors (
  trigger_id TEXT PRIMARY KEY,
  seq        INTEGER NOT NULL
);
`);

// RSI persistent state (non-ledger tables, so agents/handles replay invariants remain untouched).
db.exec(`
CREATE TABLE IF NOT EXISTS rsi_versions (
  version_id TEXT PRIMARY KEY,
  spec_name  TEXT NOT NULL,
  status     TEXT NOT NULL,
  json       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rsi_versions_spec ON rsi_versions (spec_name, created_at);

CREATE TABLE IF NOT EXISTS rsi_clusters (
  cluster_id   TEXT PRIMARY KEY,
  spec_name    TEXT NOT NULL,
  json         TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rsi_experiments (
  experiment_id TEXT PRIMARY KEY,
  spec_name     TEXT NOT NULL,
  status        TEXT NOT NULL,
  json          TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rsi_promotions (
  promotion_id TEXT PRIMARY KEY,
  spec_name    TEXT NOT NULL,
  status       TEXT NOT NULL,
  json         TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rsi_budget_ledger (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id TEXT NOT NULL,
  tokens        INTEGER NOT NULL,
  calls         INTEGER NOT NULL,
  verify_ms     INTEGER NOT NULL,
  ts            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rsi_budget_ts ON rsi_budget_ledger (ts);

CREATE TABLE IF NOT EXISTS rsi_budget_policy (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  overrides TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rsi_replay (
  mode TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  errors TEXT NOT NULL
);
`);

// Rename the `event` column to the namespaced names. Runs at boot, after the tables exist
// and before anything reads them — a projection folding on the new names would silently skip
// every old row, which presents as an empty swarm rather than as an error.
const renamed = migrateEventNames(db);
if (renamed > 0) {
  getLogger("alineod").info("migrated ledger event names", { rows: renamed });
}

// And the spec each `agent.spawned` row carries. Same moment, same reason: `rehydrate()`
// folds that spec back out and validates it, so one still spelling `cli` fails every
// reattach and marks each still-running agent `lost` on the first boot after the upgrade.
const respecced = migrateAgentSpecs(db);
if (respecced > 0) {
  getLogger("alineod").info("migrated stored agent spec fields", {
    rows: respecced,
  });
}

export interface LedgerRow {
  seq: number;
  run_id: string;
  agent_id: string | null;
  ts: number;
  event: string;
  payload: string | null;
}

// Bound onto the `ledger` table above, not a renamed/new one — see this file's header comment.
const engineLedger = new SQLiteEngineLedger(db, {
  table: "ledger",
  scopeColumn: "run_id",
  subScopeColumn: "agent_id",
});

/**
 * `payload` stays the raw stored string here, never parsed by `SQLiteEngineLedger` itself —
 * every existing reader of `LedgerRow` in this codebase (`projection.ts`'s `apply()`, the
 * migration scripts, the transcript route) parses it, with its own error handling, at the
 * point of use. Parsing eagerly here would turn one historically-malformed row into a hard
 * failure for every other row read alongside it — exactly what
 * `apps/alineod/test/transcript.test.ts`'s "skips a damaged row" guards against. Using the
 * `*RawSync` methods (not the plain `*Sync` ones, which do parse) is what keeps this working.
 */
function toLedgerRow(row: {
  seq: number;
  scope: string;
  subScope: string | null;
  ts: number;
  event: string;
  payload: string | null;
}): LedgerRow {
  return {
    seq: row.seq,
    run_id: row.scope,
    agent_id: row.subScope,
    ts: row.ts,
    event: row.event,
    payload: row.payload,
  };
}

/** Append one event and return its `seq`. Callers should also run projection.apply() on the row. */
export function appendRow(
  runId: string,
  agentId: string | null,
  event: string,
  payload: unknown,
): LedgerRow {
  const ts = Date.now();
  const { seq } = engineLedger.appendSync({
    scope: runId,
    subScope: agentId,
    ts,
    event,
    payload,
  });
  return {
    seq,
    run_id: runId,
    agent_id: agentId,
    ts,
    event,
    payload: payload === undefined ? null : JSON.stringify(payload),
  };
}

const selectLedgerPage = db.query<LedgerRow, [string, number, number]>(
  `SELECT seq, run_id, agent_id, ts, event, payload FROM ledger
   WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
);

/** A run's events after `afterSeq`, oldest first, at most `limit` of them. */
export function readLedgerPage(runId: string, afterSeq: number, limit: number): LedgerRow[] {
  return selectLedgerPage.all(runId, afterSeq, limit);
}

export function readRunLedger(runId: string): LedgerRow[] {
  return engineLedger.readByScopeRawSync(runId).map(toLedgerRow);
}

/** One agent's rows of a single event type, oldest first (e.g. every `agent_end` it emitted). */
export function readAgentEvents(agentId: string, event: string): LedgerRow[] {
  return engineLedger.readBySubScopeRawSync(agentId, event).map(toLedgerRow);
}

/** Replay the entire ledger, oldest first — used once at boot to rebuild the projections. */
export function readAllLedger(): LedgerRow[] {
  return engineLedger.readAllRawSync().map(toLedgerRow);
}

/** The same rows, one at a time, for a replay that does not need them all at once. */
export function* iterateAllLedger(): Generator<LedgerRow> {
  for (const row of engineLedger.iterateAllRawSync()) yield toLedgerRow(row);
}

// ── spawn idempotency (D-f) ──────────────────────────────────────────────────

const insertIdempotent = db.query<unknown, [string, string, string]>(
  `INSERT INTO spawn_idempotency (run_id, key, agent_id) VALUES (?, ?, ?)
   ON CONFLICT (run_id, key) DO NOTHING`,
);
const selectIdempotent = db.query<{ agent_id: string }, [string, string]>(
  `SELECT agent_id FROM spawn_idempotency WHERE run_id = ? AND key = ?`,
);

export function recordIdempotent(runId: string, key: string, agentId: string): void {
  insertIdempotent.run(runId, key, agentId);
}

export function findIdempotent(runId: string, key: string): string | null {
  return selectIdempotent.get(runId, key)?.agent_id ?? null;
}

// ── command idempotency (pause/resume/stop/steer) ────────────────────────────

export type CommandIdempotentStatus = "pending" | "completed" | "failed";

export type ReserveCommandResult =
  | { won: true }
  | { won: false; status: CommandIdempotentStatus; response: unknown };

const insertCommandIdempotent = db.query<unknown, [string, string, string, number]>(
  `INSERT INTO command_idempotency (agent_id, command, key, status, created_at)
   VALUES (?, ?, ?, 'pending', ?)
   ON CONFLICT (agent_id, command, key) DO NOTHING`,
);
const selectCommandIdempotent = db.query<
  { status: CommandIdempotentStatus; response_json: string | null },
  [string, string, string]
>(
  `SELECT status, response_json FROM command_idempotency
   WHERE agent_id = ? AND command = ? AND key = ?`,
);
const completeCommandIdempotent = db.query<
  unknown,
  [CommandIdempotentStatus, string | null, string, string, string]
>(
  `UPDATE command_idempotency SET status = ?, response_json = ?
   WHERE agent_id = ? AND command = ? AND key = ?`,
);
const deleteCommandIdempotentForAgent = db.query<unknown, [string]>(
  `DELETE FROM command_idempotency WHERE agent_id = ?`,
);

const deletePendingCommandIdempotent = db.query<unknown, []>(
  `DELETE FROM command_idempotency WHERE status = 'pending'`,
);

/**
 * Drop every `pending` reservation. Only one alineod holds the lease, so at boot a pending row can
 * only come from the process that died with the command in flight. Left in place, the retry of that
 * command would find it and answer `409 still in flight` for ever.
 */
export function clearPendingCommands(): void {
  deletePendingCommandIdempotent.run();
}

/**
 * Atomically reserve (agentId, command, key) — `won: true` if this call's insert landed (the
 * caller should now act and call `completeIdempotentCommand`), `won: false` with the existing
 * row's status/response otherwise (someone else already reserved or finished it).
 */
export function reserveIdempotentCommand(
  agentId: string,
  command: string,
  key: string,
): ReserveCommandResult {
  const { changes } = insertCommandIdempotent.run(agentId, command, key, Date.now());
  if (changes === 1) return { won: true };
  // The row must exist: our insert conflicted with it. Falling back to a fresh "pending" read is
  // just defensive shape-safety for the type checker, not a real branch this can take.
  const row = selectCommandIdempotent.get(agentId, command, key) ?? {
    status: "pending" as const,
    response_json: null,
  };
  return {
    won: false,
    status: row.status,
    response: row.response_json ? JSON.parse(row.response_json) : null,
  };
}

export function completeIdempotentCommand(
  agentId: string,
  command: string,
  key: string,
  status: "completed" | "failed",
  response: unknown,
): void {
  completeCommandIdempotent.run(status, JSON.stringify(response ?? null), agentId, command, key);
}

/** Retention: a released agent's own command-idempotency rows are gone for good with it. */
export function forgetIdempotentCommandsFor(agentId: string): void {
  deleteCommandIdempotentForAgent.run(agentId);
}

// ── supervision counters (agent-supervision.md) ──────────────────────────────
//
// Non-ledger bookkeeping, own table -- see this file's migration comment above for why.

const incrementConsecutiveFailures = db.query<{ consecutive_failures: number }, [string]>(
  `INSERT INTO supervision_counters (agent_id, consecutive_failures) VALUES (?, 1)
   ON CONFLICT (agent_id) DO UPDATE SET consecutive_failures = consecutive_failures + 1
   RETURNING consecutive_failures`,
);
const incrementTurnRetryCount = db.query<{ turn_retry_count: number }, [string]>(
  `INSERT INTO supervision_counters (agent_id, turn_retry_count) VALUES (?, 1)
   ON CONFLICT (agent_id) DO UPDATE SET turn_retry_count = turn_retry_count + 1
   RETURNING turn_retry_count`,
);
const resetFailureCountersQuery = db.query<unknown, [string]>(
  `INSERT INTO supervision_counters (agent_id, turn_retry_count, consecutive_failures)
   VALUES (?, 0, 0)
   ON CONFLICT (agent_id) DO UPDATE SET turn_retry_count = 0, consecutive_failures = 0`,
);
const selectSupervisionCounters = db.query<
  { turn_retry_count: number; consecutive_failures: number },
  [string]
>(`SELECT turn_retry_count, consecutive_failures FROM supervision_counters WHERE agent_id = ?`);

/** Record one more consecutive failed turn; returns the new count. */
export function recordConsecutiveFailure(agentId: string): number {
  return incrementConsecutiveFailures.get(agentId)?.consecutive_failures ?? 0;
}

/** Record one more automatic retry attempt; returns the new count. */
export function recordTurnRetry(agentId: string): number {
  return incrementTurnRetryCount.get(agentId)?.turn_retry_count ?? 0;
}

/** A turn succeeded: clear the slate for next time. */
export function resetFailureCounters(agentId: string): void {
  resetFailureCountersQuery.run(agentId);
}

export function getSupervisionCounters(agentId: string): {
  turnRetryCount: number;
  consecutiveFailures: number;
} {
  const row = selectSupervisionCounters.get(agentId);
  return {
    turnRetryCount: row?.turn_retry_count ?? 0,
    consecutiveFailures: row?.consecutive_failures ?? 0,
  };
}
