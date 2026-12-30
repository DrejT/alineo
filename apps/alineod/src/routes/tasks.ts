/**
 * The task queue's routes. `readTasks` and `parseTaskId` are shared with the agent API
 * (`agent-api.ts`), which names the run from the caller's token instead of the path.
 *
 * Operator: add tasks, read the queue, and release a claimed task (for a stuck agent). Claiming,
 * completing and failing are the agents' work, on the agent API.
 */
import { Elysia } from "elysia";
import { actorOf } from "../access";
import { addTask, getTask, listTasks, releaseTask } from "../engine/tasks";
import { HttpError } from "../engine/errors";
import { AddTaskBody, TASK_PAGE_MAX } from "../schema";
import { TASK_STATES, type TaskState } from "@alineo-labs/schema/alineod";
import { parseBody } from "./http";

const DEFAULT_PAGE = 50;

function integer(name: string, value: string | undefined, min: number): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min)
    throw new HttpError(400, `${name} must be an integer of at least ${min}`, "INVALID_ARGUMENT");
  return n;
}

export const parseTaskId = (value: string): number => integer("task id", value, 1)!;

function taskState(value: string | undefined): TaskState | undefined {
  if (value === undefined) return undefined;
  if (!(TASK_STATES as readonly string[]).includes(value))
    throw new HttpError(400, `state must be one of ${TASK_STATES.join(", ")}`, "INVALID_ARGUMENT");
  return value as TaskState;
}

/** One page of a run's tasks, from the request's query. `self` is what `owner=me` means. */
export function readTasks(runId: string, query: Record<string, string | undefined>, self?: string) {
  const owner = query.owner === "me" && self !== undefined ? self : query.owner;
  return listTasks(runId, {
    state: taskState(query.state),
    parent: integer("parent", query.parent, 1),
    owner,
    after: integer("after", query.after, 0),
    limit: Math.min(integer("limit", query.limit, 1) ?? DEFAULT_PAGE, TASK_PAGE_MAX),
  });
}

export const tasksRoutes = new Elysia()
  .post("/runs/:runId/tasks", ({ params, body, set, request }) => {
    const task = parseBody(AddTaskBody, body);
    const added = addTask(params.runId, { agentId: null, actor: actorOf(request) }, task);
    set.status = added.duplicate ? 200 : 201;
    return added;
  })
  .get("/runs/:runId/tasks", ({ params, query }) => readTasks(params.runId, query))
  .get("/runs/:runId/tasks/:taskId", ({ params }) =>
    getTask(params.runId, parseTaskId(params.taskId)),
  )
  .post("/runs/:runId/tasks/:taskId/release", ({ params, request }) => ({
    task: releaseTask(
      params.runId,
      { agentId: null, actor: actorOf(request) },
      parseTaskId(params.taskId),
    ),
  }));
