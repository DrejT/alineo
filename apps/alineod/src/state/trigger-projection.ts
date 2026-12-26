/**
 * The trigger projections: `triggers` (one row per stored trigger) and `trigger_fires` (one row per
 * occurrence a trigger claimed, queued or skipped). Folded from `trigger.*` events, plus
 * `run.closed`, which records the outcome of a run a trigger started, and `agent.ended`, whose
 * `usage` gives `trigger_run_costs` the model cost of the agents in those runs.
 *
 * `applyTrigger()` is called from `projection.ts`'s `apply()`, which stays the one entry point that
 * folds a ledger row, so `rebuild()` refolds these tables with the others.
 */
import { db, type LedgerRow } from "./db";

// ── writers (ledger-driven only) ─────────────────────────────────────────────

const insertTrigger = db.query(
  `INSERT INTO triggers
     (trigger_id, name, tenant_id, actor, kind, definition, state, paused_reason, next_fire_at,
      key_hash, queued, created_seq, created_at)
   VALUES ($id, $name, $tenant, $actor, $kind, $definition, $state, NULL, $next, $keyHash, NULL,
      $seq, $at)
   ON CONFLICT(trigger_id) DO NOTHING`,
);
const deleteTrigger = db.query(`DELETE FROM triggers WHERE trigger_id = $id`);
const setTriggerState = db.query(
  `UPDATE triggers SET state = $state, paused_reason = $reason WHERE trigger_id = $id`,
);
const setCountedFrom = db.query(`UPDATE triggers SET counted_from = $seq WHERE trigger_id = $id`);
const setNextFireAt = db.query(`UPDATE triggers SET next_fire_at = $next WHERE trigger_id = $id`);
const setQueued = db.query(`UPDATE triggers SET queued = $queued WHERE trigger_id = $id`);
const clearQueuedIf = db.query(
  `UPDATE triggers SET queued = NULL
   WHERE trigger_id = $id AND json_extract(queued, '$.fireId') = $fireId`,
);
const upsertFired = db.query(
  `INSERT INTO trigger_fires
     (trigger_id, fire_id, seq, source, status, reason, run_id, scheduled_for, origin, at)
   VALUES ($id, $fireId, $seq, $source, 'fired', NULL, $runId, $scheduledFor, $origin, $at)
   ON CONFLICT(trigger_id, fire_id) DO UPDATE SET
     status = 'fired', seq = excluded.seq, run_id = excluded.run_id, at = excluded.at
   WHERE trigger_fires.status = 'queued'`,
);
const insertFire = db.query(
  `INSERT OR IGNORE INTO trigger_fires
     (trigger_id, fire_id, seq, source, status, reason, run_id, scheduled_for, origin, at)
   VALUES ($id, $fireId, $seq, $source, $status, $reason, NULL, $scheduledFor, $origin, $at)`,
);
const skipQueued = db.query(
  `UPDATE trigger_fires SET status = 'skipped', reason = $reason, seq = $seq, at = $at
   WHERE trigger_id = $id AND fire_id = $fireId AND status = 'queued'`,
);
const recordOutcome = db.query(
  `UPDATE trigger_fires SET outcome = COALESCE(
     (SELECT COALESCE(outcome, 'unknown') FROM agents WHERE run_id = $runId AND parent_agent_id IS NULL),
     'unknown')
   WHERE run_id = $runId`,
);

// A running total only grows. MAX keeps a late or replayed smaller total from lowering it.
const upsertRunCost = db.query(
  `INSERT INTO trigger_run_costs (run_id, agent_id, cost_usd)
   SELECT $runId, $agentId, $cost WHERE EXISTS (SELECT 1 FROM trigger_fires WHERE run_id = $runId)
   ON CONFLICT(run_id, agent_id) DO UPDATE SET cost_usd = MAX(cost_usd, excluded.cost_usd)`,
);

/** Fold one row. Ignores every event that is not a trigger event, `run.closed` or `agent.ended`. */
export function applyTrigger(row: LedgerRow, p: Record<string, unknown>): void {
  const id = row.run_id;
  const nextFireAt = () => {
    if (p.nextFireAt !== undefined) {
      setNextFireAt.run({ $id: id, $next: (p.nextFireAt as number | null) ?? null });
    }
  };
  switch (row.event) {
    case "trigger.added": {
      const t = (p.trigger ?? {}) as Record<string, unknown>;
      insertTrigger.run({
        $id: id,
        $name: (t.name as string) ?? id,
        $tenant: (t.tenantId as string | null | undefined) ?? null,
        $actor: (t.actor as string | null | undefined) ?? null,
        $kind: ((t.source as { kind?: string } | undefined)?.kind as string) ?? "schedule",
        $definition: JSON.stringify({ source: t.source, action: t.action, policy: t.policy }),
        $state: t.paused === true ? "paused" : "active",
        $next: (t.nextFireAt as number | null | undefined) ?? null,
        $keyHash: (t.keyHash as string | null | undefined) ?? null,
        $seq: row.seq,
        $at: row.ts,
      });
      if (t.paused === true)
        setTriggerState.run({ $id: id, $state: "paused", $reason: "operator" });
      break;
    }
    case "trigger.removed":
      deleteTrigger.run({ $id: id });
      break;
    case "trigger.paused":
      setTriggerState.run({
        $id: id,
        $state: "paused",
        $reason: (p.reason as string) ?? "operator",
      });
      break;
    case "trigger.resumed":
      setTriggerState.run({ $id: id, $state: "active", $reason: null });
      setCountedFrom.run({ $id: id, $seq: row.seq });
      nextFireAt();
      break;
    case "trigger.fired":
      upsertFired.run({
        $id: id,
        $fireId: p.fireId as string,
        $seq: row.seq,
        $source: (p.source as string) ?? "schedule",
        $runId: p.runId as string,
        $scheduledFor: (p.scheduledFor as number | undefined) ?? null,
        $origin: JSON.stringify(p.origin ?? [id]),
        $at: row.ts,
      });
      clearQueuedIf.run({ $id: id, $fireId: p.fireId as string });
      nextFireAt();
      break;
    case "trigger.queued":
      insertFire.run({
        $id: id,
        $fireId: p.fireId as string,
        $seq: row.seq,
        $source: (p.source as string) ?? "schedule",
        $status: "queued",
        $reason: null,
        $scheduledFor: (p.scheduledFor as number | undefined) ?? null,
        $origin: JSON.stringify(p.origin ?? [id]),
        $at: row.ts,
      });
      setQueued.run({ $id: id, $queued: JSON.stringify({ ...p, agentId: undefined }) });
      nextFireAt();
      break;
    case "trigger.skipped": {
      const fireId = (p.fireId as string | undefined) ?? `skip:${row.seq}`;
      // A queued occurrence that is replaced, or refused when its turn comes, keeps its row.
      const wasQueued = skipQueued.run({
        $id: id,
        $fireId: fireId,
        $reason: (p.reason as string) ?? null,
        $seq: row.seq,
        $at: row.ts,
      }).changes;
      if (wasQueued > 0) {
        clearQueuedIf.run({ $id: id, $fireId: fireId });
      } else {
        insertFire.run({
          $id: id,
          $fireId: fireId,
          $seq: row.seq,
          $source: (p.source as string | undefined) ?? "schedule",
          $status: "skipped",
          $reason: (p.reason as string) ?? null,
          $scheduledFor: (p.scheduledFor as number | undefined) ?? null,
          $origin: null,
          $at: row.ts,
        });
      }
      nextFireAt();
      break;
    }
    case "run.closed":
      recordOutcome.run({ $runId: row.run_id });
      break;
    case "agent.ended": {
      const usage = p.usage as { costUsd?: unknown } | undefined;
      if (row.agent_id && typeof usage?.costUsd === "number" && usage.costUsd > 0) {
        upsertRunCost.run({ $runId: row.run_id, $agentId: row.agent_id, $cost: usage.costUsd });
      }
      break;
    }
  }
}

/** For `rebuild()`: the tables these folds write. The cursors are not folded and stay. */
export const TRIGGER_PROJECTION_TABLES = ["triggers", "trigger_fires", "trigger_run_costs"];

// ── readers ─────────────────────────────────────────────────────────────────

export interface TriggerRow {
  trigger_id: string;
  name: string;
  tenant_id: string | null;
  actor: string | null;
  kind: "schedule" | "webhook" | "event";
  definition: string;
  state: "active" | "paused";
  paused_reason: string | null;
  next_fire_at: number | null;
  key_hash: string | null;
  queued: string | null;
  created_seq: number;
  counted_from: number;
  created_at: number;
}

export interface TriggerFireRow {
  trigger_id: string;
  fire_id: string;
  seq: number;
  source: string;
  status: "fired" | "queued" | "skipped";
  reason: string | null;
  run_id: string | null;
  scheduled_for: number | null;
  origin: string | null;
  at: number;
  outcome: string | null;
}

const qTrigger = db.query<TriggerRow, [string]>(`SELECT * FROM triggers WHERE trigger_id = ?`);
const qTriggerByKey = db.query<TriggerRow, [string]>(`SELECT * FROM triggers WHERE key_hash = ?`);
const qTriggers = db.query<TriggerRow, { $tenant: string | null; $legacy: string; $limit: number }>(
  `SELECT * FROM triggers
   WHERE ($tenant IS NULL OR COALESCE(tenant_id, $legacy) = $tenant)
   ORDER BY created_seq DESC LIMIT $limit`,
);
const qDue = db.query<TriggerRow, [number, number]>(
  `SELECT * FROM triggers
   WHERE kind = 'schedule' AND state = 'active' AND next_fire_at IS NOT NULL AND next_fire_at <= ?
   ORDER BY next_fire_at LIMIT ?`,
);
const qWithQueued = db.query<TriggerRow, []>(
  `SELECT * FROM triggers WHERE queued IS NOT NULL AND state = 'active'`,
);
const qActiveEventTriggers = db.query<TriggerRow, []>(
  `SELECT * FROM triggers WHERE kind = 'event' AND state = 'active'`,
);
const qFire = db.query<TriggerFireRow, [string, string]>(
  `SELECT * FROM trigger_fires WHERE trigger_id = ? AND fire_id = ?`,
);
const qFireOfRun = db.query<TriggerFireRow, [string]>(
  `SELECT * FROM trigger_fires WHERE run_id = ? AND status = 'fired'`,
);
// A claim and its run are made in the same tick, so a claim with no run is one a crash cut off.
// Boot creates its run, and until then it does not count as open.
const qOpenRuns = db.query<{ run_id: string }, [string]>(
  `SELECT f.run_id FROM trigger_fires f JOIN runs r ON r.run_id = f.run_id
   WHERE f.trigger_id = ? AND f.status = 'fired' AND r.state = 'open'
   ORDER BY f.at`,
);
const qStartedSince = db.query<{ n: number }, [string, number]>(
  `SELECT COUNT(*) AS n FROM trigger_fires f JOIN runs r ON r.run_id = f.run_id
   WHERE f.trigger_id = ? AND f.status = 'fired' AND f.at >= ?`,
);
const qFiredSince = db.query<{ n: number }, [string, number]>(
  `SELECT COUNT(*) AS n FROM trigger_fires
   WHERE trigger_id = ? AND status = 'fired' AND at >= ?`,
);
const qLastRateSkip = db.query<{ at: number }, [string]>(
  `SELECT MAX(at) AS at FROM trigger_fires WHERE trigger_id = ? AND status = 'skipped' AND reason = 'rate'`,
);
const qClosedFires = db.query<TriggerFireRow, [string, number, number]>(
  `SELECT * FROM trigger_fires
   WHERE trigger_id = ? AND status = 'fired' AND source != 'manual' AND outcome IS NOT NULL
     AND seq > ?
   ORDER BY seq DESC LIMIT ?`,
);
const qRecentFires = db.query<TriggerFireRow, [string, number]>(
  `SELECT * FROM trigger_fires WHERE trigger_id = ? ORDER BY seq DESC LIMIT ?`,
);
const qUnstarted = db.query<TriggerFireRow, []>(
  `SELECT f.* FROM trigger_fires f LEFT JOIN runs r ON r.run_id = f.run_id
   WHERE f.status = 'fired' AND r.run_id IS NULL ORDER BY f.seq`,
);

export function getTriggerRow(triggerId: string): TriggerRow | null {
  return qTrigger.get(triggerId) ?? null;
}

export function getTriggerByKeyHash(keyHash: string): TriggerRow | null {
  return qTriggerByKey.get(keyHash) ?? null;
}

/** `tenant: null` lists every trigger. A trigger with no recorded tenant is `legacyTenant`'s. */
export function listTriggerRows(
  tenant: string | null,
  legacyTenant: string,
  limit: number,
): TriggerRow[] {
  return qTriggers.all({ $tenant: tenant, $legacy: legacyTenant, $limit: limit });
}

export function dueSchedules(now: number, limit: number): TriggerRow[] {
  return qDue.all(now, limit);
}

export function triggersWithQueued(): TriggerRow[] {
  return qWithQueued.all();
}

export function activeEventTriggers(): TriggerRow[] {
  return qActiveEventTriggers.all();
}

export function getFire(triggerId: string, fireId: string): TriggerFireRow | null {
  return qFire.get(triggerId, fireId) ?? null;
}

/** The fire that started this run, if a trigger started it. */
export function fireOfRun(runId: string): TriggerFireRow | null {
  return qFireOfRun.get(runId) ?? null;
}

/** Runs of the trigger that are open. Oldest first. */
export function openTriggerRuns(triggerId: string): string[] {
  return qOpenRuns.all(triggerId).map((r) => r.run_id);
}

/** Runs the trigger started at or after `sinceMs`. A claim whose run never started is not one. */
export function runsStartedSince(triggerId: string, sinceMs: number): number {
  return qStartedSince.get(triggerId, sinceMs)?.n ?? 0;
}

const qCostSince = db.query<{ cost: number | null }, [string, number]>(
  `SELECT SUM(c.cost_usd) AS cost FROM trigger_run_costs c
   JOIN trigger_fires f ON f.run_id = c.run_id
   WHERE f.trigger_id = ? AND f.status = 'fired' AND f.at >= ?`,
);

/** The model cost, in US dollars, of the runs the trigger started at or after `sinceMs`. */
export function costSince(triggerId: string, sinceMs: number): number {
  return qCostSince.get(triggerId, sinceMs)?.cost ?? 0;
}

/** Fires at or after `sinceMs`, started or not. */
export function firesSince(triggerId: string, sinceMs: number): number {
  return qFiredSince.get(triggerId, sinceMs)?.n ?? 0;
}

export function lastRateSkipAt(triggerId: string): number | null {
  return qLastRateSkip.get(triggerId)?.at ?? null;
}

/**
 * The newest `n` fires after `afterSeq` whose run closed, newest first. Manual fires are left out:
 * a person testing a trigger must not pause it.
 */
export function closedFires(triggerId: string, afterSeq: number, n: number): TriggerFireRow[] {
  return qClosedFires.all(triggerId, afterSeq, n);
}

export function recentFires(triggerId: string, n: number): TriggerFireRow[] {
  return qRecentFires.all(triggerId, n);
}

/** Every fire whose run was never created: a crash came between the claim and the start. */
export function unstartedFires(): TriggerFireRow[] {
  return qUnstarted.all();
}

// ── the event-source cursor (not ledger-backed) ──────────────────────────────

const qCursor = db.query<{ seq: number }, [string]>(
  `SELECT seq FROM trigger_cursors WHERE trigger_id = ?`,
);
const upsertCursor = db.query(
  `INSERT INTO trigger_cursors (trigger_id, seq) VALUES ($id, $seq)
   ON CONFLICT(trigger_id) DO UPDATE SET seq = MAX(seq, excluded.seq)`,
);
const deleteCursor = db.query(`DELETE FROM trigger_cursors WHERE trigger_id = $id`);

export function getCursor(triggerId: string): number | null {
  return qCursor.get(triggerId)?.seq ?? null;
}

export function setCursor(triggerId: string, seq: number): void {
  upsertCursor.run({ $id: triggerId, $seq: seq });
}

export function forgetCursor(triggerId: string): void {
  deleteCursor.run({ $id: triggerId });
}
