/**
 * The agent's side of alineod's agent API: how `alineo spawn` (and `alineo start`) run inside a
 * sandbox that alineod created.
 *
 * alineod writes `ALINEO_AGENT_TOKEN` and `ALINEOD_AGENT_URL` into the env of every agent it
 * creates. With both set, a new agent is created by alineod, as a child of this one: alineod reads
 * the parent from the token, clamps budgets to this agent's, counts the child against every
 * ancestor's `maxAgents`, and records it in the run's tree. Without them (an agent the SDK started
 * on its own, or an older alineod) the CLI keeps the direct path.
 */

export interface AlineodAgentEnv {
  url: string;
  token: string;
}

/** The agent API this process may use, or `undefined` when alineod did not create this agent. */
export function alineodAgentEnv(env: NodeJS.ProcessEnv = process.env): AlineodAgentEnv | undefined {
  const url = env.ALINEOD_AGENT_URL;
  const token = env.ALINEO_AGENT_TOKEN;
  return url && token ? { url: url.replace(/\/+$/, ""), token } : undefined;
}

export interface SpawnedChild {
  agentId: string;
  name: string;
  /** The child's reply to `prompt`, when one was given and it settled before the deadline. */
  reply?: string | null;
  /** How the child's turn settled (`success`, `failed`, ...), when it did. */
  outcome?: string;
}

async function request(
  api: AlineodAgentEnv,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${api.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${api.token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { error: text };
  }
  if (res.status >= 400) {
    const code = typeof parsed.code === "string" ? ` (${parsed.code})` : "";
    const message = typeof parsed.error === "string" ? parsed.error : res.statusText;
    throw new Error(`alineod refused: ${message}${code}`);
  }
  return { status: res.status, body: parsed };
}

/**
 * Create a child of this agent through alineod. With `prompt`, wait for the child's first turn to
 * settle (at most `timeoutSeconds`, default 30 minutes) and return its reply.
 */
export async function spawnThroughAlineod(
  api: AlineodAgentEnv,
  spec: Record<string, unknown>,
  opts: {
    prompt?: string;
    depth?: number;
    max?: number;
    timeoutSeconds?: number;
    shareSandbox?: boolean;
  },
): Promise<SpawnedChild> {
  const budget: Record<string, number> = {};
  if (opts.depth !== undefined) budget.spawnDepth = opts.depth;
  if (opts.max !== undefined) budget.maxAgents = opts.max;
  const created = await request(api, "POST", "/agents", {
    spec,
    ...(opts.prompt !== undefined ? { prompt: opts.prompt } : {}),
    ...(Object.keys(budget).length > 0 ? { budget } : {}),
    ...(opts.shareSandbox ? { sandbox: "parent" } : {}),
  });
  const agentId = String(created.body.agentId);
  const child: SpawnedChild = { agentId, name: String(spec.name ?? "agent") };
  if (opts.prompt === undefined) return child;

  const deadline = Date.now() + (opts.timeoutSeconds ?? 1800) * 1000;
  while (Date.now() < deadline) {
    const wait = Math.max(1, Math.min(60, Math.ceil((deadline - Date.now()) / 1000)));
    const res = await request(
      api,
      "GET",
      `/agents/${encodeURIComponent(agentId)}/result?wait=${wait}`,
    );
    if (res.status === 200) {
      child.reply = (res.body.result as string | null) ?? null;
      child.outcome = String(res.body.outcome);
      return child;
    }
  }
  return child;
}

/** An agent below this one, as alineod sees it. */
export interface SubtreeAgent {
  agentId: string;
  parentAgentId: string | null;
  specName: string;
  state: string;
  outcome: string | null;
}

/** Every agent below this one, at any depth. */
export async function listThroughAlineod(api: AlineodAgentEnv): Promise<SubtreeAgent[]> {
  const res = await request(api, "GET", "/agents");
  return (res.body.agents as SubtreeAgent[] | undefined) ?? [];
}

/**
 * Send a prompt to an agent below this one, then wait for that turn to settle (at most
 * `timeoutSeconds`, default 30 minutes) and return its reply.
 */
export async function promptThroughAlineod(
  api: AlineodAgentEnv,
  agentId: string,
  text: string,
  opts: { timeoutSeconds?: number } = {},
): Promise<{ reply: string | null; outcome?: string }> {
  const id = encodeURIComponent(agentId);
  await request(api, "POST", `/agents/${id}/prompt`, { text });
  const deadline = Date.now() + (opts.timeoutSeconds ?? 1800) * 1000;
  while (Date.now() < deadline) {
    const wait = Math.max(1, Math.min(60, Math.ceil((deadline - Date.now()) / 1000)));
    const res = await request(api, "GET", `/agents/${id}/result?wait=${wait}`);
    if (res.status === 200) {
      return {
        reply: (res.body.result as string | null) ?? null,
        outcome: String(res.body.outcome),
      };
    }
  }
  return { reply: null };
}

/** Steer an agent below this one: delivered after its current tool call. */
export async function steerThroughAlineod(
  api: AlineodAgentEnv,
  agentId: string,
  message: string,
): Promise<void> {
  await request(api, "POST", `/agents/${encodeURIComponent(agentId)}/steer`, {
    message,
  });
}

/** Stop an agent below this one. alineod closes its sandbox. */
export async function stopThroughAlineod(api: AlineodAgentEnv, agentId: string): Promise<void> {
  await request(api, "POST", `/agents/${encodeURIComponent(agentId)}/stop`, {});
}

/** A post on the run's message board, as alineod returns it. */
export interface BoardPost {
  id: number;
  agentId: string | null;
  channel: string;
  text: string;
  truncated: boolean;
  replyTo: number | null;
  mentions: string[];
  createdAt: number;
  kind: PostKind;
  refs: number[];
  citedBy: number;
  /** Only on a search: the rank, best first. */
  score?: number;
}

export const POST_KINDS = ["note", "finding", "failed", "result", "question"] as const;
export type PostKind = (typeof POST_KINDS)[number];

export interface BoardPage {
  posts: BoardPost[];
  next: number;
  hasMore: boolean;
}

/** The fields a post always has, under what alineod sent. */
const emptyPost: Omit<BoardPost, "id"> = {
  agentId: null,
  channel: "general",
  text: "",
  truncated: false,
  replyTo: null,
  mentions: [],
  createdAt: 0,
  kind: "note",
  refs: [],
  citedBy: 0,
};

/** Times a post is sent when alineod does not answer. */
const POST_ATTEMPTS = 3;

/**
 * Post on the run's message board. A request that gets no answer is sent again with the same
 * idempotency key, so it never posts twice.
 */
export async function postThroughAlineod(
  api: AlineodAgentEnv,
  post: {
    text: string;
    channel?: string;
    replyTo?: number;
    mentions?: string[];
    idempotencyKey?: string;
    kind?: PostKind;
    refs?: number[];
  },
): Promise<BoardPost> {
  const body = {
    ...post,
    idempotencyKey: post.idempotencyKey ?? crypto.randomUUID(),
  };
  for (let attempt = 1; ; attempt++) {
    try {
      return (await request(api, "POST", "/board", body)).body.post as BoardPost;
    } catch (err) {
      // `fetch` throws a TypeError when no answer came. A refusal is final.
      if (!(err instanceof TypeError) || attempt >= POST_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 500));
    }
  }
}

/** One page of the board. `wait` holds the request until a matching post arrives. */
export async function readBoardThroughAlineod(
  api: AlineodAgentEnv,
  query: {
    after?: number;
    limit?: number;
    channel?: string;
    thread?: number;
    mentionsMe?: boolean;
    wait?: number;
    kind?: PostKind;
    /** Search instead: best first, at most 8, no cursor. */
    q?: string;
  } = {},
): Promise<BoardPage> {
  const params = new URLSearchParams();
  for (const key of ["after", "limit", "channel", "thread", "wait", "kind", "q"] as const) {
    if (query[key] !== undefined) params.set(key, String(query[key]));
  }
  if (query.mentionsMe) params.set("mentions", "me");
  const suffix = params.size > 0 ? `?${params}` : "";
  const { posts, next, hasMore } = (await request(api, "GET", `/board${suffix}`)).body;
  return {
    posts: posts as BoardPost[],
    next: Number(next),
    hasMore: hasMore === true,
  };
}

export async function readPostThroughAlineod(api: AlineodAgentEnv, id: number): Promise<BoardPost> {
  const { body } = await request(api, "GET", `/board/${id}`);
  if (typeof body.id !== "number") throw new Error("alineod sent no post");
  return { ...emptyPost, ...body, id: body.id };
}

/** Every agent of the run, so a post can name one that is not below the caller. */
export async function boardAgentsThroughAlineod(
  api: AlineodAgentEnv,
): Promise<Array<SubtreeAgent & { you?: boolean }>> {
  const res = await request(api, "GET", "/board/agents");
  return (res.body.agents as Array<SubtreeAgent & { you?: boolean }> | undefined) ?? [];
}

/** A task on the run's task queue, as alineod returns it. */
export interface Task {
  id: number;
  runId: string;
  title: string;
  detail: string;
  parent: number | null;
  blockedBy: number[];
  state: "open" | "claimed" | "completed" | "failed";
  owner: string | null;
  author: string | null;
  summary: string | null;
  resultPost: number | null;
  ready: boolean;
  children: number;
  createdAt: number;
  updatedAt: number;
}

export interface TaskPage {
  tasks: Task[];
  counts: Record<Task["state"], number>;
}

/**
 * Add a task. A request that gets no answer is sent again with the same idempotency key, so it is
 * never added twice.
 */
export async function addTaskThroughAlineod(
  api: AlineodAgentEnv,
  task: {
    title: string;
    detail?: string;
    parent?: number;
    blockedBy?: number[];
    idempotencyKey?: string;
  },
): Promise<Task> {
  const body = { ...task, idempotencyKey: task.idempotencyKey ?? crypto.randomUUID() };
  for (let attempt = 1; ; attempt++) {
    try {
      return (await request(api, "POST", "/tasks", body)).body.task as Task;
    } catch (err) {
      if (!(err instanceof TypeError) || attempt >= POST_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 500));
    }
  }
}

export async function listTasksThroughAlineod(
  api: AlineodAgentEnv,
  query: { state?: string; parent?: number; mine?: boolean; after?: number; limit?: number } = {},
): Promise<TaskPage> {
  const params = new URLSearchParams();
  for (const key of ["state", "parent", "after", "limit"] as const) {
    if (query[key] !== undefined) params.set(key, String(query[key]));
  }
  if (query.mine) params.set("owner", "me");
  const suffix = params.size > 0 ? `?${params}` : "";
  const { body } = await request(api, "GET", `/tasks${suffix}`);
  return { tasks: (body.tasks as Task[]) ?? [], counts: body.counts as TaskPage["counts"] };
}

export async function getTaskThroughAlineod(api: AlineodAgentEnv, id: number): Promise<Task> {
  // GET /tasks/:taskId returns the task itself, not wrapped in `{ task }`.
  const task: unknown = (await request(api, "GET", `/tasks/${id}`)).body;
  return task as Task;
}

/** Claim task `id`, or with no id the next ready task. Null when none is ready. */
export async function claimTaskThroughAlineod(
  api: AlineodAgentEnv,
  opts: { id?: number; wait?: number } = {},
): Promise<Task | null> {
  const path =
    opts.id !== undefined
      ? `/tasks/${opts.id}/claim`
      : `/tasks/claim${opts.wait ? `?wait=${opts.wait}` : ""}`;
  return ((await request(api, "POST", path, {})).body.task as Task | null) ?? null;
}

export async function moveTaskThroughAlineod(
  api: AlineodAgentEnv,
  id: number,
  verb: "release" | "complete" | "fail",
  body: { summary?: string; reason?: string } = {},
): Promise<Task> {
  return (await request(api, "POST", `/tasks/${id}/${verb}`, body)).body.task as Task;
}
