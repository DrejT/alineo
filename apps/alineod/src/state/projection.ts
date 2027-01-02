/**
 * The materialized projections over `ledger` — `agents` (the spawn tree, flat list + parent
 * pointers) and `handles` (one row per agent another agent can wait on).
 *
 * `apply()` is called on every appended row and is the ONLY writer of these two tables, so
 * they stay a pure function of the ledger and `rebuild()` can throw them away and refold.
 */
import {
  db,
  iterateAllLedger,
  forgetIdempotentCommandsFor,
  HAS_POST_FTS,
  type LedgerRow,
} from "./db";
import { applyTrigger, TRIGGER_PROJECTION_TABLES } from "./trigger-projection";
import { applyTask, TASK_PROJECTION_TABLES } from "./task-projection";
import { DEFAULT_PROVIDER_ID } from "alineo";
import type { AgentView } from "../schema";

// ── writers (ledger-driven only) ─────────────────────────────────────────────

const upsertAgent = db.query(
  `INSERT INTO agents
     (agent_id, run_id, parent_agent_id, depth, spawn_index, state, spec_name, spec_json, sandbox_id,
      spawn_budget, max_agents_budget, wait_for, prompt, loop, sandbox_owner, created_at)
   VALUES ($agentId, $runId, $parentAgentId, $depth, $spawnIndex, 'provisioning', $specName, $specJson, $sandboxId,
      $spawnBudget, $maxAgentsBudget, $waitFor, $prompt, $loop, $sandboxOwner, $createdAt)
   ON CONFLICT(agent_id) DO NOTHING`,
);

const setAgentState = db.query(`UPDATE agents SET state = $state WHERE agent_id = $agentId`);

const setPausedFrom = db.query(
  `UPDATE agents SET paused_from = $pausedFrom, paused_by = $pausedBy WHERE agent_id = $agentId`,
);

const clearPausedBy = db.query(`UPDATE agents SET paused_by = NULL WHERE agent_id = $agentId`);

const markReleased = db.query(
  `UPDATE agents SET released_at = $at WHERE agent_id = $agentId AND released_at IS NULL`,
);

const upsertSubscription = db.query(
  `INSERT INTO notify_subscriptions (subscriber_id, on_agent_id, run_id, wake)
   VALUES ($subscriber, $on, $runId, $wake)
   ON CONFLICT(subscriber_id, on_agent_id) DO UPDATE SET wake = excluded.wake`,
);

const insertPost = db.query(
  `INSERT OR IGNORE INTO posts
     (seq, run_id, agent_id, channel, reply_to, mentions, text, ts, idempotency_key, kind, refs)
   VALUES ($seq, $runId, $agentId, $channel, $replyTo, $mentions, $text, $ts, $key, $kind, $refs)`,
);

const insertRef = db.query(`INSERT OR IGNORE INTO post_refs (seq, ref) VALUES ($seq, $ref)`);

const indexPost = HAS_POST_FTS
  ? db.query(`INSERT INTO posts_fts (rowid, text) VALUES ($seq, $text)`)
  : null;

const insertMention = db.query(
  `INSERT OR IGNORE INTO post_mentions (agent_id, seq) VALUES ($agentId, $seq)`,
);

const countPost = db.query(
  `INSERT INTO post_counts (run_id, author, n) VALUES ($runId, $author, 1)
   ON CONFLICT (run_id, author) DO UPDATE SET n = n + 1`,
);

const insertInbox = db.query(
  `INSERT OR IGNORE INTO inbox
     (seq, run_id, agent_id, kind, about_agent_id, about_spec, outcome, result_ref, excerpt, again, text)
   VALUES ($seq, $runId, $agentId, $kind, $about, $aboutSpec, $outcome, $resultRef, $excerpt, $again, $text)`,
);

const settleInbox = db.query(
  `UPDATE inbox SET state = $state, delivered_as = $as, settled_at = $at
   WHERE seq = $seq AND state = 'pending'`,
);

const setAgentSandbox = db.query(
  `UPDATE agents SET sandbox_id = $sandboxId, provider = $provider WHERE agent_id = $agentId`,
);

const endAgentRow = db.query(
  `UPDATE agents SET state = $state, outcome = $outcome, ended_at = $endedAt WHERE agent_id = $agentId`,
);

const upsertHandlePending = db.query(
  `INSERT INTO handles (agent_id, run_id, state) VALUES ($agentId, $runId, 'pending')
   ON CONFLICT(agent_id) DO NOTHING`,
);

const resetHandlePending = db.query(
  `UPDATE handles
   SET state = 'pending', outcome = NULL, result_ref = NULL, settled_at = NULL
   WHERE agent_id = $agentId AND state = 'settled'`,
);

const reopenAgentRow = db.query(
  `UPDATE agents SET outcome = NULL, ended_at = NULL
   WHERE agent_id = $agentId AND ended_at IS NOT NULL`,
);

/** Reopen an already-settled agent for a newly prompted turn so waiters block on it again. */
function reopenForTurn(agentId: string | null): void {
  if (!agentId) return;
  resetHandlePending.run({ $agentId: agentId });
  reopenAgentRow.run({ $agentId: agentId });
}

const insertRun = db.query(
  `INSERT INTO runs (run_id, close_when, state, tenant_id, actor, allow_shared_sandbox)
   VALUES ($runId, $closeWhen, 'open', $tenantId, $actor, $allowSharedSandbox)
   ON CONFLICT(run_id) DO NOTHING`,
);

// The only writer of `state`/`closed_at` — flips a run from open to closed, on every path
// (explicit or quiescent) and on replay alike. Runs exclusively from the `run.closed` event's
// own fold, which `finalizeRun` (lifecycle.ts) only reaches once every member's sandbox is
// actually released — see claimRunClose below for why that ordering matters.
const closeRunRow = db.query(
  `UPDATE runs SET state = 'closed', closed_at = $at WHERE run_id = $runId AND state = 'open'`,
);

// The one-shot CLAIM finalizeRun() takes before acting — deliberately NOT the same column as
// `closeRunRow` above. A run closing against a real sandbox takes real wall-clock time
// (agent.close() is a network call to OpenSandbox); if claiming the close also flipped `state`
// to closed immediately, `GET /runs/:id` would report "closed" while the root agent was still
// registered and spawnable — a client racing a spawn into that window got a live 202, not the
// 409 "closed means released" promises. Found live against a real sandbox (close() took
// ~2.6s); the unit tests never caught it because the fake SDK's close() resolves same-tick.
const claimRunClosing = db.query(
  `UPDATE runs SET closing_at = $at WHERE run_id = $runId AND closing_at IS NULL`,
);

const settleHandleRow = db.query(
  `UPDATE handles SET state = 'settled', outcome = $outcome, result_ref = $resultRef, settled_at = $settledAt
   WHERE agent_id = $agentId`,
);

// Safety net for an agent that ended without an explicit handle_settled — must NOT clobber a
// handle that a prior handle_settled already resolved (that one carries the real resultRef).
const settleHandleIfPending = db.query(
  `UPDATE handles SET state = 'settled', outcome = $outcome, settled_at = $settledAt
   WHERE agent_id = $agentId AND state = 'pending'`,
);

/** Fold one ledger row into the projections. Unknown / forwarded harness events are ignored. */
export function apply(row: LedgerRow): void {
  const p = row.payload ? (JSON.parse(row.payload) as Record<string, unknown>) : {};
  switch (row.event) {
    case "run.started":
      insertRun.run({
        $runId: row.run_id,
        $closeWhen: (p.closeWhen as string) ?? "explicit",
        $tenantId: (p.tenantId as string | undefined) ?? null,
        $actor: (p.actor as string | undefined) ?? null,
        $allowSharedSandbox: p.allowSharedSandbox === true ? 1 : 0,
      });
      break;
    case "run.closed":
      closeRunRow.run({ $runId: row.run_id, $at: row.ts });
      break;
    case "agent.spawned": {
      upsertAgent.run({
        $agentId: row.agent_id,
        $runId: row.run_id,
        $parentAgentId: (p.parentAgentId as string | null) ?? null,
        $depth: (p.depth as number) ?? 0,
        $spawnIndex: (p.spawnIndex as number) ?? 0,
        $specName: (p.specName as string) ?? "",
        $specJson: (p.specJson as string) ?? "{}",
        $sandboxId: (p.sandboxId as string | null) ?? null,
        $spawnBudget: (p.spawnBudget as number | null) ?? null,
        $maxAgentsBudget: (p.maxAgentsBudget as number | null) ?? null,
        $waitFor: p.waitFor ? JSON.stringify(p.waitFor) : null,
        $prompt: (p.prompt as string | null) ?? null,
        $loop: (p.loop as string | undefined) ?? null,
        $sandboxOwner: (p.sandboxOwner as string | undefined) ?? null,
        $createdAt: row.ts,
      });
      upsertHandlePending.run({ $agentId: row.agent_id, $runId: row.run_id });
      break;
    }
    case "agent.prompted":
      reopenForTurn(row.agent_id);
      break;
    case "agent.state_changed":
      setAgentState.run({ $agentId: row.agent_id, $state: p.to as string });
      if (p.to === "running" && (p.from !== "paused" || p.reason === "prompt")) {
        reopenForTurn(row.agent_id);
      }
      if (p.to === "paused") {
        setPausedFrom.run({
          $agentId: row.agent_id,
          $pausedFrom: (p.from as string) ?? null,
          $pausedBy: (p.pausedBy as string | undefined) ?? "operator",
        });
      } else if (p.from === "paused") {
        clearPausedBy.run({ $agentId: row.agent_id });
      }
      break;
    case "agent.provisioned":
      setAgentSandbox.run({
        $agentId: row.agent_id,
        $sandboxId: p.sandboxId as string,
        // Events written before provider ids existed record none, and all came from OpenSandbox.
        $provider: (p.provider as string | undefined) ?? DEFAULT_PROVIDER_ID,
      });
      break;
    case "handle.settled":
      settleHandleRow.run({
        $agentId: row.agent_id,
        $outcome: (p.outcome as string) ?? null,
        $resultRef: (p.resultRef as string | null) ?? null,
        $settledAt: row.ts,
      });
      break;
    case "notify.registered":
      for (const on of (p.on as string[] | undefined) ?? []) {
        upsertSubscription.run({
          $subscriber: row.agent_id,
          $on: on,
          $runId: row.run_id,
          $wake: p.wake ? 1 : 0,
        });
      }
      break;
    case "board.posted": {
      const mentions = (p.mentions as string[] | undefined) ?? [];
      const refs = (p.refs as number[] | undefined) ?? [];
      const added = insertPost.run({
        $seq: row.seq,
        $runId: row.run_id,
        $agentId: row.agent_id,
        $channel: p.channel as string,
        $replyTo: (p.replyTo as number | null) ?? null,
        $mentions: JSON.stringify(mentions),
        $text: p.text as string,
        $ts: row.ts,
        $key: (p.idempotencyKey as string | null) ?? null,
        $kind: (p.kind as string | undefined) ?? "note",
        $refs: JSON.stringify(refs),
      });
      if (added.changes === 0) break; // folded already
      for (const agentId of mentions) insertMention.run({ $agentId: agentId, $seq: row.seq });
      for (const ref of refs) insertRef.run({ $seq: row.seq, $ref: ref });
      indexPost?.run({ $seq: row.seq, $text: p.text as string });
      countPost.run({ $runId: row.run_id, $author: row.agent_id ?? "" });
      break;
    }
    case "inbox.queued":
      insertInbox.run({
        $seq: row.seq,
        $runId: row.run_id,
        $agentId: row.agent_id,
        $kind: (p.kind as string) ?? "notification",
        $about: (p.aboutAgentId as string | null) ?? null,
        $aboutSpec: (p.aboutSpec as string | null) ?? null,
        $outcome: (p.outcome as string | null) ?? null,
        $resultRef: (p.resultRef as string | null) ?? null,
        $excerpt: (p.excerpt as string | null) ?? null,
        $again: p.again ? 1 : 0,
        $text: (p.text as string | null) ?? null,
      });
      break;
    case "inbox.delivered":
    case "inbox.dropped":
      for (const seq of (p.seqs as number[] | undefined) ?? []) {
        settleInbox.run({
          $seq: seq,
          $state: row.event === "inbox.delivered" ? "delivered" : "dropped",
          $as: ((row.event === "inbox.delivered" ? p.as : p.reason) as string | undefined) ?? null,
          $at: row.ts,
        });
      }
      break;
    case "agent.released":
      if (row.agent_id) {
        markReleased.run({ $agentId: row.agent_id, $at: row.ts });
        // Retention for command_idempotency (pause/resume/stop/steer): rows for an agent that
        // is gone for good have nothing left to replay a response for. Known narrow edge case:
        // when the STOP command itself is what causes this release, this wipes stop's own
        // still-in-flight reservation for that (agentId, key) before idempotency.ts's
        // `completeIdempotentCommand` writes it — a retry with that key then re-derives "noop"
        // (the agent is already gone) rather than replaying the cached "released". Both are
        // truthful and there is no double side effect, so this is left as-is rather than adding
        // ordering complexity to prevent a command from ever observing its own release.
        forgetIdempotentCommandsFor(row.agent_id);
      }
      break;
    case "agent.ended":
      endAgentRow.run({
        $agentId: row.agent_id,
        $state: mapOutcomeToState((p.outcome as string) ?? "failed"),
        $outcome: (p.outcome as string) ?? "failed",
        $endedAt: row.ts,
      });
      settleHandleIfPending.run({
        $agentId: row.agent_id,
        $outcome: (p.outcome as string) ?? "failed",
        $settledAt: row.ts,
      });
      break;
  }
  // After the run tables: `run.closed` reads the root agent's outcome, folded above.
  if (row.event === "run.closed" || row.event === "agent.ended" || row.event.startsWith("trigger."))
    applyTrigger(row, p);
  if (row.event === "agent.ended" || row.event.startsWith("task.")) applyTask(row, p);
}

function mapOutcomeToState(outcome: string): string {
  switch (outcome) {
    case "success":
      return "done";
    case "aborted":
      return "aborted";
    case "lost":
      return "lost";
    case "budget-exceeded":
      return "failed";
    default:
      return "failed";
  }
}

/**
 * Wipe and refold from the whole ledger. Called once at boot. One transaction: a commit per event
 * waits for the disk each time, which made a boot take minutes on a long ledger. It also means a
 * crash part way leaves the old projections, not half-built ones.
 */
export function rebuild(): void {
  db.transaction(() => {
    db.exec(
      "DELETE FROM runs; DELETE FROM agents; DELETE FROM handles; DELETE FROM notify_subscriptions; DELETE FROM inbox; " +
        "DELETE FROM posts; DELETE FROM post_mentions; DELETE FROM post_counts; DELETE FROM post_refs; " +
        [...TRIGGER_PROJECTION_TABLES, ...TASK_PROJECTION_TABLES]
          .map((t) => `DELETE FROM ${t};`)
          .join(" "),
    );
    // A contentless FTS5 table takes no DELETE: it is emptied with its own command.
    if (HAS_POST_FTS) db.exec("INSERT INTO posts_fts (posts_fts) VALUES ('delete-all')");
    for (const row of iterateAllLedger()) apply(row);
  })();
}

// ── readers ─────────────────────────────────────────────────────────────────

const rowToView = (r: AgentRow): AgentView => ({
  agentId: r.agent_id,
  runId: r.run_id,
  parentAgentId: r.parent_agent_id,
  depth: r.depth,
  spawnIndex: r.spawn_index,
  state: r.state,
  specName: r.spec_name,
  sandboxId: r.sandbox_id,
  provider: r.sandbox_id ? (r.provider ?? DEFAULT_PROVIDER_ID) : null,
  createdAt: r.created_at,
  endedAt: r.ended_at,
  outcome: r.outcome,
  pausedBy: r.paused_by,
  spawnBudget: r.spawn_budget,
  maxAgentsBudget: r.max_agents_budget,
  permissions: permissionsOf(r.spec_json),
});

/** The `permissions` of a recorded spec, or `null`. */
function permissionsOf(specJson: string): unknown {
  try {
    return (JSON.parse(specJson) as { permissions?: unknown }).permissions ?? null;
  } catch {
    return null;
  }
}

export interface AgentRow {
  agent_id: string;
  run_id: string;
  parent_agent_id: string | null;
  depth: number;
  spawn_index: number;
  state: string;
  spec_name: string;
  spec_json: string;
  sandbox_id: string | null;
  provider: string | null;
  spawn_budget: number | null;
  max_agents_budget: number | null;
  wait_for: string | null;
  prompt: string | null;
  /** `host` when alineod runs the agent's loop. `null` for the default, a loop in the sandbox. */
  loop: string | null;
  /** The agent whose sandbox this one shares. `null`: it has its own. */
  sandbox_owner: string | null;
  paused_from: string | null;
  paused_by: string | null;
  created_at: number;
  ended_at: number | null;
  outcome: string | null;
  released_at: number | null;
}

const qAgent = db.query<AgentRow, [string]>(`SELECT * FROM agents WHERE agent_id = ?`);
const qRunAgents = db.query<AgentRow, [string]>(
  `SELECT * FROM agents WHERE run_id = ? ORDER BY depth ASC, spawn_index ASC`,
);
const qChildCount = db.query<{ n: number }, [string]>(
  `SELECT COUNT(*) AS n FROM agents WHERE parent_agent_id = ?`,
);
const qMaxSeq = db.query<{ m: number | null }, [string]>(
  `SELECT MAX(seq) AS m FROM ledger WHERE run_id = ?`,
);
const qAgentsByState = db.query<AgentRow, []>(`SELECT * FROM agents`);

export function getAgentRow(agentId: string): AgentRow | null {
  return qAgent.get(agentId) ?? null;
}

export function getAgentView(agentId: string): AgentView | null {
  const r = qAgent.get(agentId);
  return r ? rowToView(r) : null;
}

export function getRunAgentViews(runId: string): AgentView[] {
  return qRunAgents.all(runId).map(rowToView);
}

const qRunRoot = db.query<AgentRow, [string]>(
  `SELECT * FROM agents WHERE run_id = ? AND parent_agent_id IS NULL`,
);

/** The run's one root agent (D1: a run has exactly one root). */
export function getRunRoot(runId: string): AgentRow | null {
  return qRunRoot.get(runId) ?? null;
}

export interface RunRow {
  run_id: string;
  close_when: "explicit" | "quiescent";
  state: "open" | "closed";
  closed_at: number | null;
  /** 1 when children of the run may be spawned with `sandbox: "parent"`. */
  allow_shared_sandbox: number | null;
  /** When closing began, before `state` turns `closed`. */
  closing_at: number | null;
  /** The tenant that created the run. `null` for a run made with no authentication. */
  tenant_id: string | null;
  /** Who started the run (`Principal.actor`). `null` when no one was named. */
  actor: string | null;
}

const qRun = db.query<RunRow, [string]>(`SELECT * FROM runs WHERE run_id = ?`);

export function getRun(runId: string): RunRow | null {
  return qRun.get(runId) ?? null;
}

// What a tenant is using, for the limits in limits.ts. The tenant filter is the one `listRuns`
// uses: `$tenant` null counts everyone (authentication off), and a run with no recorded tenant
// counts as `$legacy`'s.
const TENANT_FILTER = `($tenant IS NULL OR COALESCE(r.tenant_id, $legacy) = $tenant)`;
// An agent holds a sandbox from when it starts provisioning until it is released. A finished
// agent keeps its sandbox open (see `reconnectableTerminalAgents`), so "done" does not free it.
// A spawn waiting on `waitFor` is `spawning` and has no sandbox yet, but it will take one the
// moment its dependencies settle, so it counts. Leaving it out would let a tenant queue any number.
// An agent whose loop runs in alineod counts with no sandbox: it may make one at any tool call.
const HOLDS_SANDBOX = `a.released_at IS NULL
  AND COALESCE(a.outcome, '') NOT IN ('aborted', 'lost')
  AND (a.sandbox_id IS NOT NULL OR a.state IN ('provisioning', 'spawning') OR a.loop = 'host')`;

type CountParams = Record<string, string | number | null>;
const qOpenRunCount = db.query<{ n: number }, CountParams>(
  `SELECT COUNT(*) AS n FROM runs r WHERE r.state = 'open' AND ${TENANT_FILTER}`,
);
const qSandboxAgentCount = db.query<{ n: number }, CountParams>(
  `SELECT COUNT(*) AS n FROM agents a JOIN runs r ON r.run_id = a.run_id
   WHERE ${HOLDS_SANDBOX} AND ${TENANT_FILTER}`,
);
const qAgentsSinceCount = db.query<{ n: number }, CountParams>(
  `SELECT COUNT(*) AS n FROM agents a JOIN runs r ON r.run_id = a.run_id
   WHERE a.created_at >= $since AND ${TENANT_FILTER}`,
);
const qOpenRunsOldestFirst = db.query<
  { run_id: string; tenant: string; created_at: number | null },
  CountParams
>(
  `SELECT r.run_id, COALESCE(r.tenant_id, $legacy) AS tenant, MIN(a.created_at) AS created_at
   FROM runs r LEFT JOIN agents a ON a.run_id = r.run_id
   WHERE r.state = 'open' GROUP BY r.run_id ORDER BY created_at`,
);

export interface TenantScope {
  /** `null` counts every run. */
  tenant: string | null;
  /** The tenant a run with no recorded tenant belongs to. */
  legacyTenant: string;
}

const scopeParams = (scope: TenantScope): CountParams => ({
  $tenant: scope.tenant,
  $legacy: scope.legacyTenant,
});

export function countOpenRuns(scope: TenantScope): number {
  return qOpenRunCount.get(scopeParams(scope))?.n ?? 0;
}

/** Agents that hold a sandbox right now. */
export function countSandboxAgents(scope: TenantScope): number {
  return qSandboxAgentCount.get(scopeParams(scope))?.n ?? 0;
}

/** Agents created at or after `sinceMs` (epoch ms). */
export function countAgentsSince(scope: TenantScope, sinceMs: number): number {
  return qAgentsSinceCount.get({ ...scopeParams(scope), $since: sinceMs })?.n ?? 0;
}

/** Every open run with its tenant and when its first agent was created. Oldest first. */
export function openRunsWithAge(
  legacyTenant: string,
): Array<{ runId: string; tenant: string; createdAt: number | null }> {
  return qOpenRunsOldestFirst.all({ $legacy: legacyTenant }).map((r) => ({
    runId: r.run_id,
    tenant: r.tenant,
    createdAt: r.created_at,
  }));
}

export interface RunListRow {
  run_id: string;
  close_when: "explicit" | "quiescent";
  state: "open" | "closed";
  root_id: string | null;
  created_at: number | null;
  actor: string | null;
}

const qListRuns = db.query<RunListRow, Record<string, string | number | null>>(
  `SELECT r.run_id, r.close_when, r.state, a.agent_id AS root_id, a.created_at, r.actor
   FROM runs r
   LEFT JOIN agents a ON a.run_id = r.run_id AND a.parent_agent_id IS NULL
   WHERE ($tenant IS NULL OR COALESCE(r.tenant_id, $legacy) = $tenant)
     AND ($state IS NULL OR r.state = $state)
   ORDER BY a.created_at DESC, r.run_id
   LIMIT $limit`,
);

/**
 * Runs, newest first. `tenant: null` lists every run (authentication off). Otherwise only that
 * tenant's, where a run with no recorded tenant counts as `legacyTenant`'s.
 */
export function listRuns(opts: {
  tenant: string | null;
  legacyTenant: string;
  state: "open" | "closed" | null;
  limit: number;
}): RunListRow[] {
  return qListRuns.all({
    $tenant: opts.tenant,
    $legacy: opts.legacyTenant,
    $state: opts.state,
    $limit: opts.limit,
  });
}

/**
 * Atomically claim the right to close a run. Returns whether THIS call won — so two
 * near-simultaneous triggers (e.g. two siblings ending in the same tick, or a client's DELETE
 * racing an auto-close) race harmlessly: only one proceeds to release agents and emit
 * `run.closed`. Does NOT itself flip `state` to closed — that's `closeRunRow`, reached only
 * once release is actually done. See `claimRunClosing`'s comment for why the two are separate.
 */
export function claimRunClose(runId: string): boolean {
  return claimRunClosing.run({ $runId: runId, $at: Date.now() }).changes > 0;
}

export function childCount(parentAgentId: string): number {
  return qChildCount.get(parentAgentId)?.n ?? 0;
}

// An agent plus every descendant, parents before children (`depth`, then `spawn_index`).
const qSubtree = db.query<AgentRow, [string]>(
  `WITH RECURSIVE sub(agent_id) AS (
     SELECT agent_id FROM agents WHERE agent_id = ?
     UNION ALL
     SELECT a.agent_id FROM agents a JOIN sub ON a.parent_agent_id = sub.agent_id
   )
   SELECT agents.* FROM agents JOIN sub USING (agent_id) ORDER BY depth ASC, spawn_index ASC`,
);

/** `subtree(agentId)` (research/swarm-control.md §5a): the agent and all its descendants. */
export function resolveSubtree(agentId: string): AgentRow[] {
  return qSubtree.all(agentId);
}

const qDescendantCount = db.query<{ n: number }, [string]>(
  `WITH RECURSIVE sub(agent_id) AS (
     SELECT agent_id FROM agents WHERE parent_agent_id = ?
     UNION ALL
     SELECT a.agent_id FROM agents a JOIN sub ON a.parent_agent_id = sub.agent_id
   )
   SELECT COUNT(*) AS n FROM sub`,
);

/** How many agents sit below `agentId` in the spawn tree, at any depth. */
export function descendantCount(agentId: string): number {
  return qDescendantCount.get(agentId)?.n ?? 0;
}

/**
 * The agent and every ancestor up to the run's root, nearest first. Stops early at a row that is
 * missing, so a broken parent pointer cannot loop.
 */
export function ancestry(agentId: string): AgentRow[] {
  const chain: AgentRow[] = [];
  const seen = new Set<string>();
  let row = getAgentRow(agentId);
  while (row && !seen.has(row.agent_id)) {
    chain.push(row);
    seen.add(row.agent_id);
    row = row.parent_agent_id ? getAgentRow(row.parent_agent_id) : null;
  }
  return chain;
}

/** True if any ancestor of the agent (not the agent itself) is paused. */
export function hasPausedAncestor(agentId: string): boolean {
  let parentId = getAgentRow(agentId)?.parent_agent_id ?? null;
  while (parentId) {
    const parent = getAgentRow(parentId);
    if (!parent) return false;
    if (parent.state === "paused") return true;
    parentId = parent.parent_agent_id;
  }
  return false;
}

export function runAsOf(runId: string): number {
  return qMaxSeq.get(runId)?.m ?? 0;
}

// "blocked" (agent-supervision.md): held awaiting an operator decision after a failed turn --
// live, reconnectable, sandbox open, same posture as "paused".
const LIVE_STATES = new Set(["provisioning", "running", "spawning", "paused", "blocked"]);

/**
 * Agents rehydrate has to drive. A released agent is excluded even if its state still says live:
 * its sandbox is gone, so there is nothing to reconnect (a row left `running` after it ended —
 * seen on the VPS from Sep 11 code — was otherwise retried and re-released on every boot).
 */
export function liveAgents(): AgentRow[] {
  return qAgentsByState.all().filter((r) => LIVE_STATES.has(r.state) && r.released_at === null);
}

/**
 * Finished agents whose sandbox is still open — a turn that ended in `done` or `failed`
 * does NOT close the sandbox (see stream.ts's driveTurn), so it stays promptable and usable as
 * a spawn parent for the rest of the process's life. `liveAgents()` alone misses these on a
 * fresh process (their state isn't "live"), which is what rehydrate.ts uses this for: without
 * it, a restarted alineod has no connection object for them at all, and every route that
 * checks `registry.get(agentId)` — prompt, steer, pause, spawn-as-parent — would 409 forever,
 * even though the container is right there.
 *
 * Excludes `aborted` (stop/deleteRun call `agent.close()` — the sandbox really is gone) and
 * `lost` (rehydrate itself already gave up on it; retried the same way next boot, not this one).
 */
const CLOSED_OUTCOMES = new Set(["aborted", "lost"]);

export function reconnectableTerminalAgents(): AgentRow[] {
  return qAgentsByState.all().filter(
    (r) =>
      !LIVE_STATES.has(r.state) &&
      // A loop in alineod is promptable with no sandbox: it makes one at its next tool call.
      (r.sandbox_id !== null || r.loop === "host") &&
      r.released_at === null &&
      !CLOSED_OUTCOMES.has(r.outcome ?? "") &&
      // A closed run is over: its agents are not brought back to be prompted. The sweep closes
      // what is left of their sandboxes (`abortedWithOpenSandbox`).
      !inClosedRun(r),
  );
}

function inClosedRun(r: AgentRow): boolean {
  return getRun(r.run_id)?.state === "closed";
}

/**
 * Agents that were stopped but never ended: a stop writes `aborted` first and `agent.ended` after it
 * has closed the sandbox, so a crash in between leaves state `aborted` with no outcome.
 */
export function abortedNotEnded(): AgentRow[] {
  return qAgentsByState.all().filter((r) => r.state === "aborted" && r.ended_at === null);
}

/**
 * Aborted agents, and finished agents of a closed run, whose sandbox may still be running: a `DELETE` writes `aborted` for every member
 * first and closes sandboxes after, so a crash in between leaves them open, and nothing
 * reconnects an aborted agent. A sandbox that a live or reconnectable agent still holds (a
 * shared one) is left out.
 */
export function abortedWithOpenSandbox(): AgentRow[] {
  const all = qAgentsByState.all();
  // An agent of a closed run that ended but was never released (it was unreachable when the run
  // closed) has an open sandbox too.
  const abandoned = (r: AgentRow) =>
    r.outcome === "aborted" || (r.ended_at !== null && inClosedRun(r));
  const held = new Set(
    all
      .filter((r) => r.sandbox_id !== null && r.released_at === null && !abandoned(r))
      .map((r) => r.sandbox_id),
  );
  return all.filter(
    (r) =>
      r.sandbox_id !== null && r.released_at === null && abandoned(r) && !held.has(r.sandbox_id),
  );
}

// ── notifications ───────────────────────────────────────────────────────────

interface SubscriptionRow {
  subscriber_id: string;
  on_agent_id: string;
  run_id: string;
  wake: number;
}

export interface InboxRow {
  seq: number;
  run_id: string;
  agent_id: string;
  kind: "notification" | "steer" | "supervision" | "post";
  about_agent_id: string | null;
  about_spec: string | null;
  outcome: string | null;
  result_ref: string | null;
  excerpt: string | null;
  again: number;
  text: string | null;
  state: "pending" | "delivered" | "dropped";
  delivered_as: string | null;
  settled_at: number | null;
}

const qSubscribersOf = db.query<SubscriptionRow, [string]>(
  `SELECT * FROM notify_subscriptions WHERE on_agent_id = ?`,
);
const qSubscription = db.query<SubscriptionRow, [string, string]>(
  `SELECT * FROM notify_subscriptions WHERE subscriber_id = ? AND on_agent_id = ?`,
);
const qInbox = db.query<InboxRow, [string]>(`SELECT * FROM inbox WHERE agent_id = ? ORDER BY seq`);
const qPendingInbox = db.query<InboxRow, [string]>(
  `SELECT * FROM inbox WHERE agent_id = ? AND state = 'pending' ORDER BY seq`,
);
const qNotifiedBefore = db.query<{ n: number }, [string, string]>(
  `SELECT COUNT(*) AS n FROM inbox WHERE agent_id = ? AND about_agent_id = ? AND kind = 'notification'`,
);
const qAgentsWithPending = db.query<{ agent_id: string }, []>(
  `SELECT DISTINCT agent_id FROM inbox WHERE state = 'pending'`,
);

export const subscribersOf = (agentId: string) => qSubscribersOf.all(agentId);
export const subscription = (subscriberId: string, onAgentId: string) =>
  qSubscription.get(subscriberId, onAgentId) ?? null;
export const inboxOf = (agentId: string) => qInbox.all(agentId);
export const pendingInbox = (agentId: string) => qPendingInbox.all(agentId);
export const notifiedBefore = (subscriberId: string, aboutId: string) =>
  (qNotifiedBefore.get(subscriberId, aboutId)?.n ?? 0) > 0;
export const agentsWithPendingInbox = () => qAgentsWithPending.all().map((r) => r.agent_id);

// ── handles ─────────────────────────────────────────────────────────────────

export interface HandleRow {
  agent_id: string;
  run_id: string;
  state: "pending" | "settled";
  outcome: string | null;
  result_ref: string | null;
  settled_at: number | null;
}

const qHandle = db.query<HandleRow, [string]>(`SELECT * FROM handles WHERE agent_id = ?`);

export function getHandle(agentId: string): HandleRow | null {
  return qHandle.get(agentId) ?? null;
}

const qLastTurnEvent = db.query<{ event: string }, [string]>(
  `SELECT event FROM ledger WHERE agent_id = ? AND event IN ('agent.prompted', 'handle.settled')
   ORDER BY seq DESC LIMIT 1`,
);

/**
 * Whether the agent's LATEST turn has settled. Kept against the ledger as well as `handles`
 * for pre-existing ledgers replayed in place.
 */
export function isTurnSettled(agentId: string): boolean {
  return qLastTurnEvent.get(agentId)?.event === "handle.settled";
}

const qLastPrompted = db.query<{ payload: string }, [string]>(
  `SELECT payload FROM ledger WHERE agent_id = ? AND event = 'agent.prompted'
   ORDER BY seq DESC LIMIT 1`,
);

/**
 * The message the agent's latest turn was started with. `null` when that isn't known: the turn
 * began under a release that didn't record it, and an earlier turn has already settled, so it
 * isn't the spawn prompt either.
 */
/** The latest `agent.prompted` of an agent: its message and, for a loop in alineod, its turn's name. */
export function lastPrompted(agentId: string): { message: string; turnId?: string } | null {
  const prompted = qLastPrompted.get(agentId);
  return prompted ? (JSON.parse(prompted.payload) as { message: string; turnId?: string }) : null;
}

export function lastPrompt(row: Pick<AgentRow, "agent_id" | "prompt">): string | null {
  const prompted = qLastPrompted.get(row.agent_id);
  if (prompted) return (JSON.parse(prompted.payload) as { message: string }).message;
  return getHandle(row.agent_id)?.state === "settled" ? null : row.prompt;
}
