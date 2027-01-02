/**
 * SQLite-backed persistence helpers for Alineo's RSI registry, failure clusters,
 * experiments, promotions, and budget spend ledger.
 *
 * Uses dedicated non-ledger tables in `db.ts` so `agents`/`handles` replay invariants
 * stay completely untouched.
 */
import type {
  AgentVersion,
  BudgetPolicy,
  BudgetSpendRecord,
  ExperimentRecord,
  FailureCluster,
  PromotionRequest,
  VersionStore,
} from "@alineo-labs/rsi";
import { db, type LedgerRow } from "./db";

function parseJson<T>(raw: string): T | undefined {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

const selectAllVersions = db.query<{ json: string }, []>(
  `SELECT json FROM rsi_versions ORDER BY created_at DESC`,
);
const selectVersion = db.query<{ json: string }, [string]>(
  `SELECT json FROM rsi_versions WHERE version_id = ?`,
);
const upsertVersion = db.query<unknown, [string, string, string, string, number]>(
  `INSERT INTO rsi_versions (version_id, spec_name, status, json, created_at)
   VALUES (?, ?, ?, ?, ?)
   ON CONFLICT (version_id) DO UPDATE SET
     spec_name = excluded.spec_name,
     status = excluded.status,
     json = excluded.json`,
);

export class SqliteVersionStore implements VersionStore {
  list(): AgentVersion[] {
    return selectAllVersions
      .all()
      .map((r) => parseJson<AgentVersion>(r.json))
      .filter((v): v is AgentVersion => Boolean(v));
  }

  get(versionId: string): AgentVersion | undefined {
    const row = selectVersion.get(versionId);
    return row ? parseJson<AgentVersion>(row.json) : undefined;
  }

  save(version: AgentVersion): void {
    upsertVersion.run(
      version.versionId,
      version.specName,
      version.status,
      JSON.stringify(version),
      version.createdAt,
    );
  }

  switchActive(previous: AgentVersion, next: AgentVersion): void {
    db.transaction(() => {
      this.save(previous);
      this.save(next);
    })();
  }
}

const selectAllClusters = db.query<{ json: string }, []>(
  `SELECT json FROM rsi_clusters ORDER BY last_seen_at DESC`,
);
const upsertCluster = db.query<unknown, [string, string, string, number]>(
  `INSERT INTO rsi_clusters (cluster_id, spec_name, json, last_seen_at)
   VALUES (?, ?, ?, ?)
   ON CONFLICT (cluster_id) DO UPDATE SET
     json = excluded.json,
     last_seen_at = excluded.last_seen_at`,
);

export function loadRsiClusters(): FailureCluster[] {
  return selectAllClusters
    .all()
    .map((r) => parseJson<FailureCluster>(r.json))
    .filter((c): c is FailureCluster => Boolean(c));
}

export function saveRsiCluster(cluster: FailureCluster): void {
  upsertCluster.run(
    cluster.clusterId,
    cluster.specName,
    JSON.stringify(cluster),
    cluster.lastSeenAt,
  );
}

const selectAllExperiments = db.query<{ json: string }, []>(
  `SELECT json FROM rsi_experiments ORDER BY created_at DESC`,
);
const upsertExperiment = db.query<unknown, [string, string, string, string, number]>(
  `INSERT INTO rsi_experiments (experiment_id, spec_name, status, json, created_at)
   VALUES (?, ?, ?, ?, ?)
   ON CONFLICT (experiment_id) DO UPDATE SET
     status = excluded.status,
     json = excluded.json`,
);

export function loadRsiExperiments(): ExperimentRecord[] {
  return selectAllExperiments
    .all()
    .map((r) => parseJson<ExperimentRecord>(r.json))
    .filter((e): e is ExperimentRecord => Boolean(e));
}

export function saveRsiExperiment(experiment: ExperimentRecord): void {
  upsertExperiment.run(
    experiment.experimentId,
    experiment.specName,
    experiment.status,
    JSON.stringify(experiment),
    experiment.createdAt,
  );
}

const selectAllPromotions = db.query<{ json: string }, []>(
  `SELECT json FROM rsi_promotions ORDER BY created_at DESC`,
);
const upsertPromotion = db.query<unknown, [string, string, string, string, number]>(
  `INSERT INTO rsi_promotions (promotion_id, spec_name, status, json, created_at)
   VALUES (?, ?, ?, ?, ?)
   ON CONFLICT (promotion_id) DO UPDATE SET
     status = excluded.status,
     json = excluded.json`,
);

export function loadRsiPromotions(): PromotionRequest[] {
  return selectAllPromotions
    .all()
    .map((r) => parseJson<PromotionRequest>(r.json))
    .filter((p): p is PromotionRequest => Boolean(p));
}

export function saveRsiPromotion(promotion: PromotionRequest): void {
  upsertPromotion.run(
    promotion.promotionId,
    promotion.specName,
    promotion.status,
    JSON.stringify(promotion),
    promotion.createdAt,
  );
}

const selectBudgetSince = db.query<
  { experiment_id: string; tokens: number; calls: number; verify_ms: number; ts: number },
  [number]
>(
  `SELECT experiment_id, tokens, calls, verify_ms, ts FROM rsi_budget_ledger
   WHERE ts >= ? ORDER BY ts ASC`,
);
const insertBudget = db.query<unknown, [string, number, number, number, number]>(
  `INSERT INTO rsi_budget_ledger (experiment_id, tokens, calls, verify_ms, ts)
   VALUES (?, ?, ?, ?, ?)`,
);

export function loadRsiBudgetRecords(sinceMs = 0): BudgetSpendRecord[] {
  return selectBudgetSince.all(sinceMs).map((r) => ({
    experimentId: r.experiment_id,
    tokens: r.tokens,
    calls: r.calls,
    verifyMs: r.verify_ms,
    ts: r.ts,
  }));
}

export function recordRsiBudgetSpend(record: BudgetSpendRecord): void {
  insertBudget.run(record.experimentId, record.tokens, record.calls, record.verifyMs, record.ts);
}

// Only save explicit overrides. Unchanged limits continue to follow daemon configuration.
export function loadRsiBudgetPolicy(): Partial<BudgetPolicy> {
  const row = db
    .query<{ overrides: string }, []>("SELECT overrides FROM rsi_budget_policy WHERE id = 1")
    .get();
  return row ? (JSON.parse(row.overrides) as Partial<BudgetPolicy>) : {};
}

export function updateRsiBudgetPolicy(patch: Partial<BudgetPolicy>): void {
  db.query(`INSERT INTO rsi_budget_policy (id, overrides) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET overrides = json_patch(overrides, excluded.overrides)`).run(
    JSON.stringify(patch),
  );
}

export function loadRsiCheckpoint(mode: string) {
  const row = db
    .query<{ seq: number; errors: string }, [string]>(
      "SELECT seq, errors FROM rsi_replay WHERE mode = ?",
    )
    .get(mode);
  return {
    seq: row?.seq ?? 0,
    errors: new Map<string, number>(row ? (JSON.parse(row.errors) as [string, number][]) : []),
  };
}

export function saveRsiCheckpoint(mode: string, seq: number, errors: [string, number][]): void {
  db.query(`INSERT INTO rsi_replay (mode, seq, errors) VALUES (?, ?, ?)
    ON CONFLICT(mode) DO UPDATE SET seq = excluded.seq, errors = excluded.errors
    WHERE excluded.seq > rsi_replay.seq`).run(mode, seq, JSON.stringify(errors));
}

export function replayRows(after: number) {
  return db
    .query<LedgerRow, [number]>(`SELECT seq, run_id, agent_id, ts, event, payload FROM ledger
    WHERE seq > ? AND agent_id IS NOT NULL AND event IN ('agent.ended', 'rsi.turn_verified', 'tool.ended')
    ORDER BY seq`)
    .iterate(after);
}
