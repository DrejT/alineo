/**
 * The message board's routes. `readPosts` and `parseId` are shared with the agent API
 * (`agent-api.ts`), which names the run from the caller's token instead of the path.
 */
import { Elysia } from "elysia";
import { actorOf } from "../access";
import { awaitPosts, addPost, boardAgents, getPost } from "../engine/board";
import { HttpError } from "../engine/errors";
import { getRun } from "../state/projection";
import { BOARD_PAGE_MAX, BOARD_WAIT_MAX_SECONDS, OperatorBoardPostBody } from "../schema";
import { parseBody } from "./http";

const DEFAULT_PAGE = 20;

function integer(name: string, value: string | undefined, min: number): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min)
    throw new HttpError(400, `${name} must be an integer of at least ${min}`, "INVALID_ARGUMENT");
  return n;
}

export const parseId = (value: string): number => integer("post id", value, 1)!;

/** One page of a run's posts, from the request's query. `self` is what `mentions=me` means. */
export function readPosts(
  runId: string,
  query: Record<string, string | undefined>,
  request: Request,
  self?: string,
) {
  const after = integer("after", query.after, 0);
  const wait = Math.min(integer("wait", query.wait, 0) ?? 0, BOARD_WAIT_MAX_SECONDS);
  const mentions = query.mentions === "me" && self !== undefined ? self : query.mentions;
  return awaitPosts(
    runId,
    {
      // Waiting means waiting for something new, so it needs a cursor.
      after: after ?? (wait > 0 ? 0 : undefined),
      limit: Math.min(integer("limit", query.limit, 1) ?? DEFAULT_PAGE, BOARD_PAGE_MAX),
      channel: query.channel,
      thread: integer("thread", query.thread, 1),
      mentions,
    },
    wait * 1000,
    request.signal,
  );
}

function assertRun(runId: string): void {
  if (!getRun(runId)) throw new HttpError(404, `no run ${runId}`, "RUN_NOT_FOUND");
}

export const boardRoutes = new Elysia()
  .post("/runs/:runId/board", ({ params, body, set, request }) => {
    const post = parseBody(OperatorBoardPostBody, body);
    const added = addPost(params.runId, { ...post, agentId: null, actor: actorOf(request) });
    set.status = added.duplicate ? 200 : 201;
    return added;
  })
  .get("/runs/:runId/board", ({ params, query, request }) => {
    assertRun(params.runId);
    return readPosts(params.runId, query, request);
  })
  .get("/runs/:runId/board/agents", ({ params }) => {
    assertRun(params.runId);
    return { agents: boardAgents(params.runId) };
  })
  .get("/runs/:runId/board/:postId", ({ params }) => getPost(params.runId, parseId(params.postId)));
