/**
 * The run's task queue (plans/30-12-2026/swarm-collaboration.md, phase 1).
 *
 * The board lets agents say who has which piece of work, but reading and then posting is not
 * atomic: in a five-agent run two tasks were taken twice. Notes do not fix that (Stateless
 * Language Agents, arXiv 2610.07625, saw agents overlap after a claim note was posted). The queue
 * does: a claim is checked and written in one SQLite transaction, so of two agents that claim one
 * task, exactly one gets it and the other gets `409 TASK_TAKEN`.
 *
 * Rules:
 * - An agent holds at most `TASK_MAX_CLAIMS_PER_AGENT` tasks (default 1), as in DeLM.
 * - A task can be claimed only when it is open and every task in `blockedBy` is completed.
 * - The owner of a task may split it: add tasks with it as `parent`. A parent completes only when
 *   none of its children is open or claimed.
 * - When an agent ends, for any reason, every task it holds goes back to open (`task.released`,
 *   reason `ended`). Nothing waits on one agent.
 * - Completing or failing a task posts its summary on the board as a `result` or `failed` post,
 *   so the board and the queue stay one record.
 *
 * Like `addPost`, every function is synchronous up to its emit: no `await` between a check and the
 * write that depends on it.
 */
import { db } from "../state/db";
import { getAgentRow, getRun } from "../state/projection";
import {
  claimedBy,
  depthOf,
  getTaskByKey,
  getTaskRow,
  isReady,
  listTaskRows,
  openTasks,
  taskCount,
  taskCounts,
  toTaskView,
  unfinishedChildren,
  type TaskQuery,
  type TaskRow,
} from "../state/task-projection";
import { onRun } from "../bus";
import { emit, onEmit } from "./emit";
import { HttpError } from "./errors";
import { addPost } from "./board";
import { TASK_MAX_CLAIMS_PER_AGENT, TASK_MAX_DEPTH, TASK_MAX_PER_RUN } from "../../config";
import type { TaskPage, TaskView } from "../schema";

/** Who acts on a task: an agent of the run, or an operator (`agentId: null`). */
export interface TaskActor {
  agentId: string | null;
  actor?: string | null;
}

export interface NewTask {
  title: string;
  detail: string;
  parent?: number;
  blockedBy: number[];
  idempotencyKey?: string;
}

function openRun(runId: string): void {
  const run = getRun(runId);
  if (!run) throw new HttpError(404, `no run ${runId}`, "RUN_NOT_FOUND");
  if (run.state === "closed" || run.closing_at !== null)
    throw new HttpError(409, `run ${runId} is closed`, "RUN_CLOSED");
}

function taskOf(runId: string, id: number): TaskRow {
  const row = getTaskRow(id);
  if (!row || row.run_id !== runId)
    throw new HttpError(404, `no task ${id} in run ${runId}`, "TASK_NOT_FOUND");
  return row;
}

function actorFields(who: TaskActor): Record<string, unknown> {
  return who.actor ? { actor: who.actor } : {};
}

export function getTask(runId: string, id: number): TaskView {
  return toTaskView(taskOf(runId, id));
}

export function addTask(
  runId: string,
  who: TaskActor,
  task: NewTask,
): { task: TaskView; duplicate: boolean } {
  openRun(runId);
  if (task.idempotencyKey !== undefined) {
    const prior = getTaskByKey(runId, who.agentId, task.idempotencyKey);
    if (prior) return { task: toTaskView(prior), duplicate: true };
  }
  if (task.parent !== undefined) {
    const parent = taskOf(runId, task.parent);
    // Splitting is the owner's call: another agent adding under a task it does not hold would
    // change work that someone else is doing.
    if (who.agentId !== null && parent.owner !== who.agentId)
      throw new HttpError(
        409,
        `only the owner of task ${task.parent} may split it`,
        "TASK_NOT_HELD",
      );
    if (parent.state === "completed" || parent.state === "failed")
      throw new HttpError(409, `task ${task.parent} is ${parent.state}`, "TASK_TAKEN");
    if (TASK_MAX_DEPTH > 0 && depthOf(task.parent) + 1 > TASK_MAX_DEPTH)
      throw new HttpError(
        429,
        `limit reached: the task tree is at most ${TASK_MAX_DEPTH} levels deep`,
        "LIMIT_EXCEEDED",
      );
  }
  const blockedBy = [...new Set(task.blockedBy)];
  for (const id of blockedBy) taskOf(runId, id);
  if (TASK_MAX_PER_RUN > 0 && taskCount(runId) >= TASK_MAX_PER_RUN)
    throw new HttpError(
      429,
      `limit reached: this run's task queue holds ${TASK_MAX_PER_RUN} tasks`,
      "LIMIT_EXCEEDED",
    );

  const seq = emit(runId, who.agentId, "task.added", {
    title: task.title,
    detail: task.detail,
    parent: task.parent ?? null,
    blockedBy,
    idempotencyKey: task.idempotencyKey ?? null,
    ...actorFields(who),
  });
  return { task: getTask(runId, seq), duplicate: false };
}

/**
 * Claim task `id`, or with no id the oldest open task that is ready. Returns null when no task is
 * ready. The check and the `task.claimed` emit run in one transaction.
 */
export function claimTask(runId: string, agentId: string, id?: number): TaskView | null {
  openRun(runId);
  const agent = getAgentRow(agentId);
  if (!agent || agent.run_id !== runId)
    throw new HttpError(404, `no agent ${agentId} in run ${runId}`, "AGENT_NOT_FOUND");
  return db.transaction((): TaskView | null => {
    const held = claimedBy(agentId);
    if (TASK_MAX_CLAIMS_PER_AGENT > 0 && held.length >= TASK_MAX_CLAIMS_PER_AGENT) {
      const ids = held.map((t) => t.seq).join(", ");
      throw new HttpError(
        429,
        `limit reached: you hold task ${ids}. Complete, fail or release it first`,
        "LIMIT_EXCEEDED",
      );
    }
    let row: TaskRow | undefined;
    if (id === undefined) {
      row = openTasks(runId).find(isReady);
      if (!row) return null;
    } else {
      row = taskOf(runId, id);
      if (row.state !== "open")
        throw new HttpError(
          409,
          `task ${id} is ${row.state}${row.owner ? ` by ${row.owner}` : ""}`,
          "TASK_TAKEN",
        );
      if (!isReady(row))
        throw new HttpError(
          409,
          `task ${id} waits on tasks that are not completed`,
          "TASK_NOT_READY",
        );
    }
    emit(runId, agentId, "task.claimed", { taskId: row.seq });
    return getTask(runId, row.seq);
  })();
}

function heldBy(runId: string, id: number, who: TaskActor): TaskRow {
  const row = taskOf(runId, id);
  if (row.state !== "claimed")
    throw new HttpError(409, `task ${id} is ${row.state}, not claimed`, "TASK_NOT_HELD");
  // An operator may act on any claimed task. An agent only on its own.
  if (who.agentId !== null && row.owner !== who.agentId)
    throw new HttpError(409, `task ${id} is held by ${row.owner}, not you`, "TASK_NOT_HELD");
  return row;
}

export function releaseTask(runId: string, who: TaskActor, id: number): TaskView {
  openRun(runId);
  db.transaction(() => {
    const row = heldBy(runId, id, who);
    emit(runId, who.agentId, "task.released", {
      taskId: id,
      owner: row.owner!,
      reason: who.agentId === null ? "operator" : "released",
      ...actorFields(who),
    });
  })();
  return getTask(runId, id);
}

export function completeTask(
  runId: string,
  agentId: string,
  id: number,
  summary: string,
): TaskView {
  openRun(runId);
  const row = heldBy(runId, id, { agentId });
  if (unfinishedChildren(id) > 0)
    throw new HttpError(
      409,
      `task ${id} has child tasks that are open or claimed`,
      "TASK_NOT_READY",
    );
  const { post } = addPost(runId, {
    agentId,
    channel: "tasks",
    kind: "result",
    text: `Task ${id} completed: ${row.title}\n\n${summary}`,
    mentions: [],
  });
  db.transaction(() => {
    heldBy(runId, id, { agentId }); // still ours after the post
    emit(runId, agentId, "task.completed", { taskId: id, summary, resultPost: post.id });
  })();
  return getTask(runId, id);
}

export function failTask(runId: string, agentId: string, id: number, reason: string): TaskView {
  openRun(runId);
  const row = heldBy(runId, id, { agentId });
  const { post } = addPost(runId, {
    agentId,
    channel: "tasks",
    kind: "failed",
    text: `Task ${id} failed: ${row.title}\n\n${reason}`,
    mentions: [],
  });
  db.transaction(() => {
    heldBy(runId, id, { agentId });
    emit(runId, agentId, "task.failed", { taskId: id, reason, resultPost: post.id });
  })();
  return getTask(runId, id);
}

export function listTasks(runId: string, query: TaskQuery): TaskPage {
  if (!getRun(runId)) throw new HttpError(404, `no run ${runId}`, "RUN_NOT_FOUND");
  return {
    tasks: listTaskRows(runId, query).map(toTaskView),
    counts: taskCounts(runId),
  };
}

/**
 * `claimTask` with no id, but when no task is ready, wait up to `waitMs` for one to become ready:
 * a task added, released, or completed (which can unblock another).
 */
export async function awaitClaim(
  runId: string,
  agentId: string,
  waitMs: number,
  signal?: AbortSignal,
): Promise<TaskView | null> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const task = claimTask(runId, agentId);
    const left = deadline - Date.now();
    if (task || left <= 0 || signal?.aborted) return task;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        off();
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const off = onRun(runId, (msg) => {
        if (
          msg.event === "task.added" ||
          msg.event === "task.released" ||
          msg.event === "task.completed" ||
          msg.event === "run.closed"
        )
          done();
      });
      const timer = setTimeout(done, left);
      signal?.addEventListener("abort", done);
    });
  }
}

// When an agent ends, it is no longer working on what it holds: give it back.
onEmit((runId, agentId, event) => {
  if (event !== "agent.ended" || agentId === null) return;
  const held = claimedBy(agentId);
  if (held.length === 0) return;
  // A closed run keeps its tasks as they were: nobody can claim them any more.
  const run = getRun(runId);
  if (!run || run.state === "closed") return;
  db.transaction(() => {
    for (const task of held) {
      emit(runId, agentId, "task.released", { taskId: task.seq, owner: agentId, reason: "ended" });
    }
  })();
});
