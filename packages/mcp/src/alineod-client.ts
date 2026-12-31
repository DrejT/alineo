/**
 * Thin HTTP + SSE client for alineod's wire contract. Still typed against the contract rather
 * than against the daemon's internals — alineod is "standalone by design" (its own README) and
 * this package talks to it the way any external MCP client would, over HTTP. The difference is
 * that the contract is now a published package (`@alineo-labs/schema/alineod`) instead of an
 * app's source file, so honouring that boundary no longer costs a second copy of every shape.
 *
 * `spec` fields below stay `Record<string, unknown>`, not `AgentSpec` — an MCP tool receives
 * arbitrary unvalidated JSON from a model, and typing it as an `AgentSpec` would claim a
 * guarantee this side of the wire cannot make. alineod validates it for real now (its wire
 * schema is `@alineo-labs/schema`'s `AgentSpecSchema`, no longer an opaque record), so an
 * invalid spec comes back as a 400 naming the bad field rather than failing later inside
 * `Alineo.start()`.
 *
 * The interfaces below still mirror alineod's wire contract by hand. Now that the contract
 * itself is a published package, pointing them at it would delete that duplication — the
 * original reason not to (alineod's schemas being internal) no longer holds.
 */

export class AlineodError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The stable error code alineod sent beside the message, when it sent a known one. */
    readonly code?: ErrorCode,
    /** What to do next, when alineod sent it beside the code. */
    readonly hint?: string,
  ) {
    super(message);
    this.name = "AlineodError";
  }
}

// The wire contract, from the package that defines it. These were eleven hand-written
// interfaces mirroring alineod's Zod schemas — deliberate while those schemas were an app's
// internals, and no longer defensible now the contract is published as
// `@alineo-labs/schema/alineod`. Nothing checked that the two agreed, which is the whole
// argument against keeping them.
//
// `spec` stays `Record<string, unknown>` on the way in: an MCP tool receives arbitrary
// unvalidated JSON from a model, and typing it as `AgentSpec` here would claim a guarantee
// this side of the wire cannot make. alineod validates it for real and answers with a 400
// naming the bad field.
import { isErrorCode } from "@alineo-labs/errors";
import type { ErrorCode } from "@alineo-labs/errors";
import type { z } from "zod";
import type {
  AgentDetail as AgentDetailSchema,
  BudgetOverride as BudgetOverrideSchema,
  BoardPage as BoardPageSchema,
  BoardPost as BoardPostSchema,
  BoardPostResponse as BoardPostResponseSchema,
  AddTaskBody as AddTaskBodySchema,
  TaskPage as TaskPageSchema,
  TaskView as TaskViewSchema,
  CloseWhen as CloseWhenSchema,
  OperatorBoardPostBody as OperatorBoardPostBodySchema,
  PermissionBody as PermissionBodySchema,
  WaitForSpec as WaitForSpecSchema,
  CreateRunResponse as CreateRunResponseSchema,
  CreateTriggerResponse as CreateTriggerResponseSchema,
  FireTriggerResponse as FireTriggerResponseSchema,
  ListTriggersResponse as ListTriggersResponseSchema,
  TriggerView as TriggerViewSchema,
  ListRunsResponse as ListRunsResponseSchema,
  QuiescenceView as QuiescenceViewSchema,
  ResultResponse as ResultResponseSchema,
  RunAwaitBody as RunAwaitBodySchema,
  RunAwaitResponse as RunAwaitResponseSchema,
  SpawnAgentResponse as SpawnAgentResponseSchema,
  TreeView as TreeViewSchema,
} from "@alineo-labs/schema/alineod";

export type BudgetOverride = z.infer<typeof BudgetOverrideSchema>;
export type CloseWhen = z.infer<typeof CloseWhenSchema>;
export type CreateRunResponse = z.infer<typeof CreateRunResponseSchema>;
export type ListRunsResponse = z.infer<typeof ListRunsResponseSchema>;
export type SpawnAgentResponse = z.infer<typeof SpawnAgentResponseSchema>;
export type AgentDetail = z.infer<typeof AgentDetailSchema>;
export type TreeView = z.infer<typeof TreeViewSchema>;
export type ResultResponse = z.infer<typeof ResultResponseSchema>;
/** "subtree" fans the control out to the agent and every descendant. */
export type ControlScope = "agent" | "subtree";
export interface ControlOptions {
  scope?: ControlScope;
  /** A retried call with the same key is not applied twice. */
  idempotencyKey?: string;
}
export type BoardPage = z.infer<typeof BoardPageSchema>;
export type BoardPost = z.infer<typeof BoardPostSchema>;
export type BoardPostResponse = z.infer<typeof BoardPostResponseSchema>;
export type BoardPostInput = z.input<typeof OperatorBoardPostBodySchema>;
export type TaskInput = z.input<typeof AddTaskBodySchema>;
export type TaskPage = z.infer<typeof TaskPageSchema>;
export type TaskView = z.infer<typeof TaskViewSchema>;
export interface TaskQuery {
  state?: "open" | "claimed" | "completed" | "failed";
  parent?: number;
  owner?: string;
  after?: number;
  limit?: number;
}
export type PermissionInput = z.input<typeof PermissionBodySchema>;
export type WaitForInput = z.input<typeof WaitForSpecSchema>;
export interface BoardQuery {
  after?: number;
  limit?: number;
  channel?: string;
  thread?: number;
  mentions?: string;
  wait?: number;
  kind?: string;
  /** Search instead of a page: best first, at most 8. */
  q?: string;
}
export type QuiescenceView = z.infer<typeof QuiescenceViewSchema>;
export type TriggerView = z.infer<typeof TriggerViewSchema>;
export type CreateTriggerResponse = z.infer<typeof CreateTriggerResponseSchema>;
export type ListTriggersResponse = z.infer<typeof ListTriggersResponseSchema>;
export type FireTriggerResponse = z.infer<typeof FireTriggerResponseSchema>;
/** The trigger body, with the spec kept loose for the same reason as `CreateRunBody`. */
export interface CreateTriggerBody {
  name: string;
  source: Record<string, unknown>;
  action: { spec: Record<string, unknown>; prompt?: string; budget?: BudgetOverride };
  policy: Record<string, unknown>;
  paused?: boolean;
}
export type RunAwaitInput = z.input<typeof RunAwaitBodySchema>;
export type RunAwaitResponse = z.infer<typeof RunAwaitResponseSchema>;

/**
 * The two request bodies keep `spec: Record<string, unknown>` rather than reusing the wire
 * schema's `AgentSpec`, for the reason above. Everything else about them comes from the
 * contract.
 */
export interface CreateRunBody {
  spec: Record<string, unknown>;
  prompt?: string;
  budget?: BudgetOverride;
  /** Omitted means "explicit" — the run stays open until a client deletes it. */
  closeWhen?: CloseWhen;
  /** Let agents of this run spawn children with `sandbox: "parent"`. */
  allowSharedSandbox?: boolean;
}

export interface SpawnAgentBody {
  spec: Record<string, unknown>;
  parentAgentId: string;
  /** `parent` runs the child in the parent's sandbox. Default: its own. */
  sandbox?: "own" | "parent";
  waitFor?: string[] | WaitForInput;
  notifyOn?: string[];
  prompt?: string;
  budget?: BudgetOverride;
  idempotencyKey?: string;
}

/** An SSE frame off `GET /runs/:runId/events`. Not a schema — it is the transport's shape. */
export interface AlineodSseEvent {
  id?: number;
  event: string;
  data: unknown;
}

export interface AlineodClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /**
   * A bearer token for an alineod that requires one. Defaults to `ALINEOD_API_KEY`. Unset sends
   * no `Authorization` header, which is right for a local alineod with no authentication.
   */
  apiKey?: string;
  /**
   * The full `Authorization` header value to send on each request, read at call time. A server that
   * serves this client to several users passes the caller's own header here, so the client holds no
   * credential of its own. Wins over `apiKey`. Return `undefined` to send none.
   */
  authorization?: () => string | undefined;
}

const DEFAULT_BASE_URL = "http://127.0.0.1:4600";

/** Drop trailing `/`s with a loop, not `/\/+$/`, which runs in quadratic time on many slashes. */
function stripTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

export class AlineodClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly authorization: () => string | undefined;

  constructor(opts: AlineodClientOptions = {}) {
    this.baseUrl = stripTrailingSlashes(
      opts.baseUrl ?? process.env.ALINEOD_URL ?? DEFAULT_BASE_URL,
    );
    this.fetchImpl = opts.fetchImpl ?? fetch;
    const apiKey = opts.apiKey ?? process.env.ALINEOD_API_KEY;
    this.authorization = opts.authorization ?? (() => (apiKey ? `Bearer ${apiKey}` : undefined));
  }

  /** Headers every request carries, plus `extra`. */
  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const authorization = this.authorization();
    return authorization ? { ...extra, authorization } : extra;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: this.headers(body !== undefined ? { "content-type": "application/json" } : {}),
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new AlineodError(
        0,
        `Could not reach alineod at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}. ` +
          `Is it running? Try the init tool, or set ALINEOD_URL.`,
      );
    }

    if (res.status === 204) return undefined as T;

    const text = await res.text();
    const data = text.length > 0 ? (JSON.parse(text) as unknown) : undefined;

    if (!res.ok) {
      const body = data as { error?: string; code?: unknown; hint?: unknown } | undefined;
      const message = body?.error ?? res.statusText;
      // Only a code this build knows. A newer alineod may send one this client has not heard of,
      // and passing it through as an ErrorCode would be a claim this side cannot back.
      throw new AlineodError(
        res.status,
        message,
        isErrorCode(body?.code) ? body.code : undefined,
        typeof body?.hint === "string" ? body.hint : undefined,
      );
    }
    return data as T;
  }

  createRun(body: CreateRunBody): Promise<CreateRunResponse> {
    return this.request("POST", "/runs", body);
  }

  listRuns(opts: { limit?: number; state?: "open" | "closed" } = {}): Promise<ListRunsResponse> {
    const qs = new URLSearchParams();
    if (opts.limit !== undefined) qs.set("limit", String(opts.limit));
    if (opts.state !== undefined) qs.set("state", opts.state);
    const query = qs.size > 0 ? `?${qs.toString()}` : "";
    return this.request("GET", `/runs${query}`);
  }

  getRun(runId: string): Promise<TreeView> {
    return this.request("GET", `/runs/${encodeURIComponent(runId)}`);
  }

  deleteRun(runId: string): Promise<void> {
    return this.request("DELETE", `/runs/${encodeURIComponent(runId)}`);
  }

  createTrigger(body: CreateTriggerBody): Promise<CreateTriggerResponse> {
    return this.request("POST", "/triggers", body);
  }

  listTriggers(limit?: number): Promise<ListTriggersResponse> {
    const qs = limit !== undefined ? `?limit=${limit}` : "";
    return this.request("GET", `/triggers${qs}`);
  }

  getTrigger(triggerId: string, fires?: number): Promise<TriggerView> {
    const qs = fires !== undefined ? `?fires=${fires}` : "";
    return this.request("GET", `/triggers/${encodeURIComponent(triggerId)}${qs}`);
  }

  deleteTrigger(triggerId: string): Promise<void> {
    return this.request("DELETE", `/triggers/${encodeURIComponent(triggerId)}`);
  }

  pauseTrigger(triggerId: string): Promise<TriggerView> {
    return this.request("POST", `/triggers/${encodeURIComponent(triggerId)}/pause`);
  }

  resumeTrigger(triggerId: string): Promise<TriggerView> {
    return this.request("POST", `/triggers/${encodeURIComponent(triggerId)}/resume`);
  }

  fireTrigger(
    triggerId: string,
    body: { payload?: unknown; idempotencyKey?: string } = {},
  ): Promise<FireTriggerResponse> {
    return this.request("POST", `/triggers/${encodeURIComponent(triggerId)}/fire`, defined(body));
  }

  spawnAgent(runId: string, body: SpawnAgentBody): Promise<SpawnAgentResponse> {
    return this.request("POST", `/runs/${encodeURIComponent(runId)}/agents`, body);
  }

  getAgent(agentId: string): Promise<AgentDetail> {
    return this.request("GET", `/agents/${encodeURIComponent(agentId)}`);
  }

  promptAgent(agentId: string, text: string): Promise<void> {
    return this.request("POST", `/agents/${encodeURIComponent(agentId)}/prompt`, { text });
  }

  /** Resolves with the per-member result for `scope: "subtree"`, and `undefined` (a 202) otherwise. */
  steerAgent(agentId: string, message: string, opts: ControlOptions = {}): Promise<unknown> {
    return this.request("POST", `/agents/${encodeURIComponent(agentId)}/steer`, {
      message,
      ...defined({ ...opts }),
    });
  }

  pauseAgent(agentId: string, opts: ControlOptions = {}): Promise<unknown> {
    return this.control(agentId, "pause", { ...opts });
  }

  resumeAgent(agentId: string, opts: ControlOptions = {}): Promise<unknown> {
    return this.control(agentId, "resume", { ...opts });
  }

  stopAgent(
    agentId: string,
    mode?: "abort" | "drain",
    opts: ControlOptions = {},
  ): Promise<unknown> {
    return this.control(agentId, "stop", { mode, ...opts });
  }

  private control(
    agentId: string,
    verb: "pause" | "resume" | "stop",
    fields: Record<string, unknown>,
  ): Promise<unknown> {
    const body = defined(fields);
    return this.request(
      "POST",
      `/agents/${encodeURIComponent(agentId)}/${verb}`,
      Object.keys(body).length > 0 ? body : undefined,
    );
  }

  answerPermission(agentId: string, body: PermissionInput): Promise<unknown> {
    return this.request("POST", `/agents/${encodeURIComponent(agentId)}/permission`, body);
  }

  listBoardPosts(runId: string, query: BoardQuery = {}): Promise<BoardPage> {
    const qs = new URLSearchParams();
    for (const [name, value] of Object.entries(defined({ ...query }))) qs.set(name, String(value));
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    return this.request("GET", `/runs/${encodeURIComponent(runId)}/board${suffix}`);
  }

  createBoardPost(runId: string, body: BoardPostInput): Promise<BoardPostResponse> {
    return this.request("POST", `/runs/${encodeURIComponent(runId)}/board`, body);
  }

  getBoardPost(runId: string, postId: number): Promise<BoardPost> {
    return this.request("GET", `/runs/${encodeURIComponent(runId)}/board/${postId}`);
  }

  addTask(runId: string, body: TaskInput): Promise<{ task: TaskView; duplicate: boolean }> {
    return this.request("POST", `/runs/${encodeURIComponent(runId)}/tasks`, body);
  }

  listTasks(runId: string, query: TaskQuery = {}): Promise<TaskPage> {
    const qs = new URLSearchParams();
    for (const [name, value] of Object.entries(defined({ ...query }))) qs.set(name, String(value));
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    return this.request("GET", `/runs/${encodeURIComponent(runId)}/tasks${suffix}`);
  }

  getTask(runId: string, taskId: number): Promise<TaskView> {
    return this.request("GET", `/runs/${encodeURIComponent(runId)}/tasks/${taskId}`);
  }

  releaseTask(runId: string, taskId: number): Promise<{ task: TaskView }> {
    return this.request("POST", `/runs/${encodeURIComponent(runId)}/tasks/${taskId}/release`, {});
  }

  getResult(agentId: string, waitSeconds?: number): Promise<ResultResponse> {
    const qs = waitSeconds ? `?wait=${encodeURIComponent(String(waitSeconds))}` : "";
    return this.request("GET", `/agents/${encodeURIComponent(agentId)}/result${qs}`);
  }

  /** Long-polls until the agent's whole subtree is quiescent, or `waitSeconds` elapses. */
  awaitAgent(agentId: string, waitSeconds?: number): Promise<QuiescenceView> {
    const qs = new URLSearchParams({ scope: "subtree" });
    if (waitSeconds) qs.set("wait", String(waitSeconds));
    return this.request("GET", `/agents/${encodeURIComponent(agentId)}/await?${qs}`);
  }

  awaitRun(runId: string, body: RunAwaitInput): Promise<RunAwaitResponse> {
    return this.request("POST", `/runs/${encodeURIComponent(runId)}/await`, body);
  }

  getTranscript(agentId: string, full?: boolean): Promise<unknown> {
    const qs = full ? "?full=1" : "";
    return this.request("GET", `/agents/${encodeURIComponent(agentId)}/transcript${qs}`);
  }

  getInbox(agentId: string): Promise<unknown> {
    return this.request("GET", `/agents/${encodeURIComponent(agentId)}/inbox`);
  }

  deliverInbox(agentId: string): Promise<unknown> {
    return this.request("POST", `/agents/${encodeURIComponent(agentId)}/inbox/deliver`);
  }

  notifyOn(agentId: string, body: { agents: string[]; wake?: boolean }): Promise<unknown> {
    return this.request("POST", `/agents/${encodeURIComponent(agentId)}/notify-on`, body);
  }

  listMemory(agentId: string, opts: { limit?: number; after?: string } = {}): Promise<unknown> {
    const qs = new URLSearchParams();
    if (opts.limit !== undefined) qs.set("limit", String(opts.limit));
    if (opts.after !== undefined) qs.set("after", opts.after);
    const suffix = qs.size > 0 ? `?${qs}` : "";
    return this.request("GET", `/agents/${encodeURIComponent(agentId)}/memory${suffix}`);
  }

  getMemory(agentId: string, key: string): Promise<unknown> {
    return this.request(
      "GET",
      `/agents/${encodeURIComponent(agentId)}/memory/${encodeURIComponent(key)}`,
    );
  }

  setMemory(agentId: string, key: string, value: unknown): Promise<unknown> {
    return this.request(
      "PUT",
      `/agents/${encodeURIComponent(agentId)}/memory/${encodeURIComponent(key)}`,
      { value },
    );
  }

  deleteMemory(agentId: string, key: string): Promise<void> {
    return this.request(
      "DELETE",
      `/agents/${encodeURIComponent(agentId)}/memory/${encodeURIComponent(key)}`,
    );
  }

  addFact(
    agentId: string,
    body: {
      content: string;
      sourceRef?: { sandboxId: string; entryIndex: number };
    },
  ): Promise<unknown> {
    return this.request("POST", `/agents/${encodeURIComponent(agentId)}/facts`, body);
  }

  /** With `query`, a semantic recall of the top `topK`; without, the newest `limit` facts. */
  listFacts(
    agentId: string,
    opts: { query?: string; topK?: number; limit?: number } = {},
  ): Promise<unknown> {
    const qs = new URLSearchParams();
    if (opts.query) qs.set("query", opts.query);
    if (opts.topK !== undefined) qs.set("topK", String(opts.topK));
    if (opts.limit !== undefined) qs.set("limit", String(opts.limit));
    const suffix = qs.size > 0 ? `?${qs}` : "";
    return this.request("GET", `/agents/${encodeURIComponent(agentId)}/facts${suffix}`);
  }

  compactMemory(agentId: string, body: { maxFacts?: number; maxAgeMs?: number }): Promise<unknown> {
    return this.request("POST", `/agents/${encodeURIComponent(agentId)}/compactions`, body);
  }

  /**
   * Collects SSE events from `/runs/:runId/events` for at most `maxWaitMs` (default 20s, capped
   * at 120s) or until `maxEvents` (default 50) have been read, whichever comes first — an MCP
   * tool call is request/response, so this turns the daemon's open-ended stream into a bounded
   * poll-and-collect instead of hanging the connection indefinitely.
   */
  async watchEvents(
    runId: string,
    opts: {
      sinceEventId?: number;
      maxWaitMs?: number;
      maxEvents?: number;
    } = {},
  ): Promise<AlineodSseEvent[]> {
    const maxWaitMs = Math.min(opts.maxWaitMs ?? 20_000, 120_000);
    const maxEvents = opts.maxEvents ?? 50;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, maxWaitMs);

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/runs/${encodeURIComponent(runId)}/events`, {
        headers: this.headers({
          "last-event-id": String(opts.sinceEventId ?? 0),
        }),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof Error && err.name === "AbortError") return [];
      throw new AlineodError(
        0,
        `Could not reach alineod at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}.`,
      );
    }
    if (!res.ok || !res.body) {
      clearTimeout(timer);
      throw new AlineodError(res.status, `Failed to open event stream (${res.status})`);
    }

    const events: AlineodSseEvent[] = [];
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (events.length < maxEvents) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let sep: number;
        while ((sep = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const parsed = parseSseFrame(frame);
          if (parsed) events.push(parsed);
          if (events.length >= maxEvents) break;
        }
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === "AbortError")) throw err;
    } finally {
      clearTimeout(timer);
      controller.abort();
      reader.releaseLock();
    }
    return events;
  }
}

/** `fields` without the ones that were not given. */
function defined(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function parseSseFrame(frame: string): AlineodSseEvent | null {
  let id: number | undefined;
  let event = "message";
  const dataLines: string[] = [];

  for (const line of frame.split("\n")) {
    if (line.startsWith(":")) continue; // heartbeat comment
    if (line.startsWith("id:")) id = Number(line.slice(3).trim()) || undefined;
    else if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return null;

  let data: unknown;
  try {
    data = JSON.parse(dataLines.join("\n"));
  } catch {
    data = dataLines.join("\n");
  }
  return { id, event, data };
}
