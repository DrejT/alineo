/**
 * SQLite-backed persistence helpers for Alineo's RSI registry, failure clusters,
 * experiments, promotions, and budget spend ledger.
 *
 * Uses dedicated non-ledger tables in `db.ts` so `agents`/`handles` replay invariants
 * stay completely untouched.
 */
import type {
  AgentVersion,
  BudgetSpendRecord,
  ExperimentRecord,
  FailureCluster,
  PromotionRequest,
  VersionStore,
} from "@alineo-labs/rsi";
import { db } from "./db";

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
