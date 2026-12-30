/**
 * The task queue's projection (plans/30-12-2026/swarm-collaboration.md): `tasks`, folded from
 * `task.*` events, and `agent_usage`, folded from the `usage` an `agent.ended` carries.
 *
 * `applyTask()` is called from `projection.ts`'s `apply()`, which stays the one entry point that
 * folds a ledger row, so `rebuild()` refolds these tables with the others. Nothing here decides
 * whether a change is allowed: `engine/tasks.ts` checks that, in the same transaction as the emit.
 */
import { db, type LedgerRow } from "./db";
import type { TaskState, TaskView, UsageView } from "../schema";

const insertTask = db.query(
  `INSERT OR IGNORE INTO tasks
     (seq, run_id, parent, title, detail, blocked_by, state, owner, author, summary, result_post,
      idempotency_key, ts, updated_at)
   VALUES ($seq, $runId, $parent, $title, $detail, $blockedBy, 'open', NULL, $author, NULL, NULL,
      $key, $ts, $ts)`,
);

const setTaskState = db.query(
  `UPDATE tasks SET state = $state, owner = $owner, summary = $summary, result_post = $resultPost,
     updated_at = $ts
   WHERE seq = $taskId`,
);

const upsertUsage = db.query(
  `INSERT INTO agent_usage (run_id, agent_id, cost_usd, tokens) VALUES ($runId, $agentId, $cost, $tokens)
   ON CONFLICT(agent_id) DO UPDATE SET cost_usd = MAX(cost_usd, excluded.cost_usd),
     tokens = MAX(tokens, excluded.tokens)`,
);

/** Fold one ledger row into the task and usage tables. A row of another kind is ignored. */
export function applyTask(row: LedgerRow, p: Record<string, unknown>): void {
  switch (row.event) {
    case "task.added":
      insertTask.run({
        $seq: row.seq,
        $runId: row.run_id,
        $parent: (p.parent as number | null | undefined) ?? null,
        $title: p.title as string,
        $detail: (p.detail as string | undefined) ?? "",
        $blockedBy: JSON.stringify((p.blockedBy as number[] | undefined) ?? []),
        $author: row.agent_id,
        $key: (p.idempotencyKey as string | null | undefined) ?? null,
        $ts: row.ts,
      });
      break;
    case "task.claimed":
      setTaskState.run({
        $taskId: p.taskId as number,
        $state: "claimed",
        $owner: row.agent_id,
        $summary: null,
        $resultPost: null,
        $ts: row.ts,
      });
      break;
    case "task.released":
      setTaskState.run({
        $taskId: p.taskId as number,
        $state: "open",
        $owner: null,
        $summary: null,
        $resultPost: null,
        $ts: row.ts,
      });
      break;
    case "task.completed":
      setTaskState.run({
        $taskId: p.taskId as number,
        $state: "completed",
        $owner: row.agent_id,
        $summary: (p.summary as string | undefined) ?? null,
        $resultPost: (p.resultPost as number | null | undefined) ?? null,
        $ts: row.ts,
      });
      break;
    case "task.failed":
      setTaskState.run({
        $taskId: p.taskId as number,
        $state: "failed",
        $owner: row.agent_id,
        $summary: (p.reason as string | undefined) ?? null,
        $resultPost: (p.resultPost as number | null | undefined) ?? null,
        $ts: row.ts,
      });
      break;
    case "agent.ended": {
      const usage = p.usage as { costUsd?: unknown; tokens?: unknown } | undefined;
      if (row.agent_id && typeof usage?.costUsd === "number" && Number.isFinite(usage.costUsd)) {
        upsertUsage.run({
          $runId: row.run_id,
          $agentId: row.agent_id,
          $cost: usage.costUsd,
          $tokens: typeof usage.tokens === "number" ? Math.round(usage.tokens) : 0,
        });
      }
      break;
    }
  }
}

/** For `rebuild()`: the tables these folds write. */
export const TASK_PROJECTION_TABLES = ["tasks", "agent_usage"];

// ── readers ─────────────────────────────────────────────────────────────────

export interface TaskRow {
  seq: number;
  run_id: string;
  parent: number | null;
  title: string;
  detail: string;
  blocked_by: string;
  state: TaskState;
  owner: string | null;
  author: string | null;
  summary: string | null;
  result_post: number | null;
  idempotency_key: string | null;
  ts: number;
  updated_at: number;
}

const TASK_COLUMNS =
  "seq, run_id, parent, title, detail, blocked_by, state, owner, author, summary, result_post, " +
  "idempotency_key, ts, updated_at";

const qTask = db.query<TaskRow, [number]>(`SELECT ${TASK_COLUMNS} FROM tasks WHERE seq = ?`);
const qTaskByKey = db.query<TaskRow, [string, string, string]>(
  `SELECT ${TASK_COLUMNS} FROM tasks
   WHERE run_id = ? AND IFNULL(author, '') = ? AND idempotency_key = ?`,
);
const qChildren = db.query<{ n: number }, [number]>(
  "SELECT COUNT(*) AS n FROM tasks WHERE parent = ?",
);
const qOpenChildren = db.query<{ n: number }, [number]>(
  "SELECT COUNT(*) AS n FROM tasks WHERE parent = ? AND state IN ('open', 'claimed')",
);
const qClaimedBy = db.query<TaskRow, [string]>(
  `SELECT ${TASK_COLUMNS} FROM tasks WHERE owner = ? AND state = 'claimed' ORDER BY seq`,
);
const qOpen = db.query<TaskRow, [string]>(
  `SELECT ${TASK_COLUMNS} FROM tasks WHERE run_id = ? AND state = 'open' ORDER BY seq`,
);
const qCounts = db.query<{ state: TaskState; n: number }, [string]>(
  "SELECT state, COUNT(*) AS n FROM tasks WHERE run_id = ? GROUP BY state",
);
const qTotal = db.query<{ n: number }, [string]>(
  "SELECT COUNT(*) AS n FROM tasks WHERE run_id = ?",
);
const qUsage = db.query<{ agent_id: string; cost_usd: number; tokens: number }, [string]>(
  "SELECT agent_id, cost_usd, tokens FROM agent_usage WHERE run_id = ? ORDER BY agent_id",
);

export function getTaskRow(id: number): TaskRow | null {
  return qTask.get(id) ?? null;
}

export function getTaskByKey(runId: string, author: string | null, key: string): TaskRow | null {
  return qTaskByKey.get(runId, author ?? "", key) ?? null;
}

export function claimedBy(agentId: string): TaskRow[] {
  return qClaimedBy.all(agentId);
}

export function openTasks(runId: string): TaskRow[] {
  return qOpen.all(runId);
}

export function unfinishedChildren(id: number): number {
  return qOpenChildren.get(id)?.n ?? 0;
}

export function taskCount(runId: string): number {
  return qTotal.get(runId)?.n ?? 0;
}

/** Every task this one waits on is completed. */
export function isReady(row: TaskRow): boolean {
  if (row.state !== "open") return false;
  const blockers = JSON.parse(row.blocked_by) as number[];
  return blockers.every((id) => qTask.get(id)?.state === "completed");
}

/** Depth in the task tree: 0 for a root task. */
export function depthOf(id: number): number {
  let depth = 0;
  for (let row = qTask.get(id); row?.parent != null; row = qTask.get(row.parent)) depth++;
  return depth;
}

export function toTaskView(row: TaskRow): TaskView {
  return {
    id: row.seq,
    runId: row.run_id,
    title: row.title,
    detail: row.detail,
    parent: row.parent,
    blockedBy: JSON.parse(row.blocked_by) as number[],
    state: row.state,
    owner: row.owner,
    author: row.author,
    summary: row.summary,
    resultPost: row.result_post,
    ready: isReady(row),
    children: qChildren.get(row.seq)?.n ?? 0,
    createdAt: row.ts,
    updatedAt: row.updated_at,
  };
}

export interface TaskQuery {
  state?: TaskState;
  parent?: number;
  owner?: string;
  /** Only tasks changed after this ledger seq or time, for a cursor. */
  after?: number;
  limit: number;
}

export function listTaskRows(runId: string, query: TaskQuery): TaskRow[] {
  const where = ["run_id = ?"];
  const args: Array<string | number> = [runId];
  if (query.state !== undefined) {
    where.push("state = ?");
    args.push(query.state);
  }
  if (query.parent !== undefined) {
    where.push("parent = ?");
    args.push(query.parent);
  }
  if (query.owner !== undefined) {
    where.push("owner = ?");
    args.push(query.owner);
  }
  if (query.after !== undefined) {
    where.push("seq > ?");
    args.push(query.after);
  }
  return db
    .query<TaskRow, Array<string | number>>(
      `SELECT ${TASK_COLUMNS} FROM tasks WHERE ${where.join(" AND ")} ORDER BY seq LIMIT ?`,
    )
    .all(...args, query.limit);
}

export function taskCounts(runId: string): Record<TaskState, number> {
  const counts: Record<TaskState, number> = { open: 0, claimed: 0, completed: 0, failed: 0 };
  for (const { state, n } of qCounts.all(runId)) counts[state] = n;
  return counts;
}

export function runUsage(runId: string): UsageView {
  const agents = qUsage
    .all(runId)
    .map((r) => ({ agentId: r.agent_id, costUsd: r.cost_usd, tokens: r.tokens }));
  return {
    costUsd: agents.reduce((sum, a) => sum + a.costUsd, 0),
    tokens: agents.reduce((sum, a) => sum + a.tokens, 0),
    agents,
  };
}
