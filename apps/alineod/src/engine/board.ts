/**
 * The message board: what the agents of one run say to each other, and what an operator says to
 * them. A post is a `board.posted` ledger event and its `seq` is its id, so ids only grow and
 * double as a read cursor. Agents read when they choose. The only push is to the agents a post
 * names, through the inbox (notify.ts), because telling everyone about everything would cost
 * agents × posts.
 */
import { db } from "../state/db";
import { getAgentRow, getRun, getRunAgentViews } from "../state/projection";
import { onRun } from "../bus";
import { emit } from "./emit";
import { HttpError } from "./errors";
import { deliverPending, queuePost } from "./notify";
import { BOARD_MAX_POSTS_PER_AGENT, BOARD_MAX_POSTS_PER_RUN } from "../../config";
import type { BoardPage, BoardPost } from "../schema";
import type { PostKind } from "@alineo-labs/schema/alineod";

/** How much of a post a listing shows. */
const PREVIEW_CHARS = 500;
const CLOSED_STATES = new Set(["aborted", "lost"]);

export interface PostRow {
  seq: number;
  agent_id: string | null;
  channel: string;
  reply_to: number | null;
  mentions: string;
  text: string;
  ts: number;
  kind: string;
  refs: string;
  cited_by: number;
}

export const COLUMNS =
  "p.seq, p.agent_id, p.channel, p.reply_to, p.mentions, p.text, p.ts, p.kind, p.refs, " +
  "(SELECT COUNT(*) FROM post_refs r WHERE r.ref = p.seq) AS cited_by";

const qPost = db.query<PostRow, [string, number]>(
  `SELECT ${COLUMNS} FROM posts p WHERE p.run_id = ? AND p.seq = ?`,
);
const qByKey = db.query<PostRow, [string, string, string]>(
  `SELECT ${COLUMNS} FROM posts p
   WHERE p.run_id = ? AND IFNULL(p.agent_id, '') = ? AND p.idempotency_key = ?`,
);
const qCounts = db.query<{ total: number; author: number }, [string, string]>(
  `SELECT IFNULL(SUM(n), 0) AS total, IFNULL(SUM(CASE WHEN author = ?2 THEN n END), 0) AS author
   FROM post_counts WHERE run_id = ?1`,
);

export function toPost(row: PostRow, preview: boolean): BoardPost {
  const truncated = preview && row.text.length > PREVIEW_CHARS;
  return {
    id: row.seq,
    agentId: row.agent_id,
    channel: row.channel,
    text: truncated ? row.text.slice(0, PREVIEW_CHARS) : row.text,
    truncated,
    replyTo: row.reply_to,
    mentions: JSON.parse(row.mentions) as string[],
    createdAt: row.ts,
    kind: row.kind as PostKind,
    refs: JSON.parse(row.refs) as number[],
    citedBy: row.cited_by,
  };
}

export function getPost(runId: string, id: number): BoardPost {
  const row = qPost.get(runId, id);
  if (!row) throw new HttpError(404, `no post ${id}`, "POST_NOT_FOUND");
  return toPost(row, false);
}

/** `self` marks the caller, which otherwise has no way to tell which id is its own. */
export function boardAgents(runId: string, self?: string) {
  return getRunAgentViews(runId).map((a) => ({
    agentId: a.agentId,
    parentAgentId: a.parentAgentId,
    specName: a.specName,
    state: a.state,
    ...(a.agentId === self ? { you: true } : {}),
  }));
}

export interface NewPost {
  /** The author, or null for an operator. */
  agentId: string | null;
  actor?: string | null;
  channel: string;
  text: string;
  replyTo?: number;
  mentions: string[] | "all";
  idempotencyKey?: string;
  /** Start a turn on a named agent that is idle. */
  wake?: boolean;
  kind?: PostKind;
  /** Earlier posts of the same run that this one cites. */
  refs?: number[];
}

/** Who a post is told to: the named agents, or every open one for `"all"`. Never the author. */
function recipientsOf(runId: string, post: NewPost): string[] {
  if (post.mentions === "all") {
    return getRunAgentViews(runId)
      .filter((a) => !CLOSED_STATES.has(a.state) && a.agentId !== post.agentId)
      .map((a) => a.agentId);
  }
  const named = [...new Set(post.mentions)].filter((id) => id !== post.agentId);
  const unknown = named.find((id) => getAgentRow(id)?.run_id !== runId);
  if (unknown !== undefined)
    throw new HttpError(400, `unknown agent ${unknown} in run ${runId}`, "INVALID_ARGUMENT");
  return named;
}

function checkQuota(runId: string, agentId: string | null): void {
  const counts = qCounts.get(runId, agentId ?? "") ?? { total: 0, author: 0 };
  if (BOARD_MAX_POSTS_PER_RUN > 0 && counts.total >= BOARD_MAX_POSTS_PER_RUN) {
    throw new HttpError(
      429,
      `limit reached: this run's board holds ${BOARD_MAX_POSTS_PER_RUN} posts`,
      "LIMIT_EXCEEDED",
    );
  }
  if (
    agentId !== null &&
    BOARD_MAX_POSTS_PER_AGENT > 0 &&
    counts.author >= BOARD_MAX_POSTS_PER_AGENT
  ) {
    throw new HttpError(
      429,
      `limit reached: an agent may post ${BOARD_MAX_POSTS_PER_AGENT} times in a run`,
      "LIMIT_EXCEEDED",
    );
  }
}

/**
 * Add a post and tell the agents it names. Synchronous up to delivery, so the duplicate and quota
 * checks cannot race another post. The post and its inbox entries commit together: a crash never
 * leaves a post whose readers were not queued.
 */
export function addPost(runId: string, post: NewPost): { post: BoardPost; duplicate: boolean } {
  const run = getRun(runId);
  if (!run) throw new HttpError(404, `no run ${runId}`, "RUN_NOT_FOUND");
  if (post.idempotencyKey !== undefined) {
    const prior = qByKey.get(runId, post.agentId ?? "", post.idempotencyKey);
    if (prior) return { post: toPost(prior, false), duplicate: true };
  }
  if (run.state === "closed" || run.closing_at !== null)
    throw new HttpError(409, `run ${runId} is closed`, "RUN_CLOSED");
  if (post.replyTo !== undefined && !qPost.get(runId, post.replyTo))
    throw new HttpError(400, `no post ${post.replyTo} to reply to`, "INVALID_ARGUMENT");
  const refs = [...new Set(post.refs ?? [])];
  const missing = refs.find((ref) => !qPost.get(runId, ref));
  if (missing !== undefined)
    throw new HttpError(400, `no post ${missing} to cite in run ${runId}`, "INVALID_ARGUMENT");
  const recipients = recipientsOf(runId, post);
  checkQuota(runId, post.agentId);

  const id = db.transaction(() => {
    const seq = emit(runId, post.agentId, "board.posted", {
      channel: post.channel,
      text: post.text,
      replyTo: post.replyTo ?? null,
      mentions: recipients,
      idempotencyKey: post.idempotencyKey ?? null,
      ...(post.actor ? { actor: post.actor } : {}),
      kind: post.kind ?? "note",
      refs,
    });
    for (const agentId of recipients) {
      queuePost(agentId, {
        id: seq,
        channel: post.channel,
        text: post.text,
        authorId: post.agentId,
      });
    }
    return seq;
  })();
  for (const agentId of recipients) void deliverPending(agentId, { wake: post.wake });
  return { post: getPost(runId, id), duplicate: false };
}

export interface PostQuery {
  /** Only posts with a larger id. Without it, the newest page. */
  after?: number;
  limit: number;
  channel?: string;
  /** One thread: the post with this id and its replies. */
  thread?: number;
  /** Only posts that name this agent. */
  mentions?: string;
  /** Only posts of this kind. */
  kind?: PostKind;
}

export function listPosts(runId: string, query: PostQuery): BoardPage {
  const where = ["p.run_id = ?"];
  const args: Array<string | number> = [runId];
  let from = "posts p";
  if (query.mentions !== undefined) {
    from = "post_mentions m JOIN posts p ON p.seq = m.seq";
    where.push("m.agent_id = ?");
    args.push(query.mentions);
  }
  if (query.channel !== undefined) {
    where.push("p.channel = ?");
    args.push(query.channel);
  }
  if (query.kind !== undefined) {
    where.push("p.kind = ?");
    args.push(query.kind);
  }
  if (query.thread !== undefined) {
    where.push("(p.seq = ? OR p.reply_to = ?)");
    args.push(query.thread, query.thread);
  }
  if (query.after !== undefined) {
    where.push("p.seq > ?");
    args.push(query.after);
  }
  const newest = query.after === undefined;
  const rows = db
    .query<PostRow, Array<string | number>>(
      `SELECT ${COLUMNS} FROM ${from} WHERE ${where.join(" AND ")}
       ORDER BY p.seq ${newest ? "DESC" : "ASC"} LIMIT ?`,
    )
    .all(...args, query.limit + 1);
  const hasMore = !newest && rows.length > query.limit;
  const page = rows.slice(0, query.limit);
  if (newest) page.reverse();
  return {
    posts: page.map((r) => toPost(r, true)),
    next: page.at(-1)?.seq ?? query.after ?? 0,
    hasMore,
  };
}

/**
 * `listPosts`, but when it finds nothing, wait up to `waitMs` for a post that matches. It lets an
 * agent wait for a reply in one call instead of asking again and again.
 */
export async function awaitPosts(
  runId: string,
  query: PostQuery,
  waitMs: number,
  signal?: AbortSignal,
): Promise<BoardPage> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const page = listPosts(runId, query);
    const left = deadline - Date.now();
    if (page.posts.length > 0 || left <= 0 || signal?.aborted) return page;
    // Listen in the same tick as the read above, so no post can slip between them.
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        off();
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const off = onRun(runId, (msg) => {
        if (msg.event === "board.posted") done();
      });
      const timer = setTimeout(done, left);
      signal?.addEventListener("abort", done);
    });
  }
}
