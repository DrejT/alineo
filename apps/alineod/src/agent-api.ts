/**
 * The agent API: what an agent inside a sandbox may ask alineod to do, on its own listener.
 *
 * Every request carries `Authorization: Bearer <ALINEO_AGENT_TOKEN>`, the run-scoped token alineod
 * wrote into the agent's env (`engine/agent-token.ts`). The token names one live `(run, agent)`.
 * From it, and never from the request body:
 *
 *   POST /agents                         spawn a child of the caller. The parent is the caller;
 *                                        budgets clamp to the caller's and every ancestor cap
 *                                        applies (`spawnAgent`).
 *   GET  /agents                         every agent below the caller
 *   GET  /agents/:agentId                an agent's view           ┐ the caller or an agent
 *   GET  /agents/:agentId/result?wait=N  an agent's settled result ┘ below it, nothing else
 *   POST /agents/:agentId/prompt         ┐ an agent strictly below the caller: the same
 *   POST /agents/:agentId/steer          │ routes as the operator API (`routes/control.ts`),
 *   POST /agents/:agentId/stop           ┘ so a parent controls only its own subtree
 *   POST /board, GET /board[/:id]        the run's message board: post, and read every agent's posts
 *   GET  /board/agents                   the agents of the run, so a post can name one
 *   GET  /board?q=…                      search the board: best first, at most 8
 *   POST /tasks, GET /tasks[/:id]        the run's task queue: add, and read every task
 *   POST /tasks/claim[?wait=N]           take the next ready task, waiting up to N s for one
 *   POST /tasks/:id/claim                take that task, if it is open and ready
 *   POST /tasks/:id/{release,complete,fail}   only for a task the caller holds
 *   POST /egress-deny?token=…            the caller's egress sidecar reports a denied host
 *                                        (`engine/egress.ts`). The sidecar sends no headers,
 *                                        so this one path takes the token from the query.
 *
 * `${NAME}` in a child spec's env resolves from alineod's own environment, as on the operator API.
 * So a child may read only the names its parent's spec already reads: an agent can pass on what it
 * was given, never ask for another secret alineod holds.
 *
 * A separate listener, not a route on the operator API, so the operator API can stay on loopback
 * while sandboxes reach this one, and so an agent token cannot call any operator route at all.
 * The request gets the same tenant, env allowlist and limits as an operator request for the run.
 */
import { Elysia } from "elysia";
import {
  AddTaskBody,
  BoardPostBody,
  CompleteTaskBody,
  FailTaskBody,
  SpawnAgentBody,
  TASK_WAIT_MAX_SECONDS,
} from "./schema";
import { bindRequestContext, type AccessOptions } from "./auth";
import { admitSpec, assertNotSuspended, limitsFor, specEnvGrants } from "./access";
import { verifyAgentToken } from "./engine/agent-token";
import { spawnAgent } from "./engine/spawn";
import { HttpError } from "./engine/errors";
import {
  ancestry,
  getAgentView,
  getRun,
  getRunAgentViews,
  type AgentRow,
} from "./state/projection";
import { parseBody, toErrorResponse } from "./routes/http";
import { resultsRoutes } from "./routes/results";
import { get } from "./engine/registry";
import { controlRoutes } from "./routes/control";
import { parseId, readPosts } from "./routes/board";
import { addPost, boardAgents, getPost } from "./engine/board";
import { parseTaskId, readTasks } from "./routes/tasks";
import {
  addTask,
  awaitClaim,
  claimTask,
  completeTask,
  failTask,
  getTask,
  releaseTask,
} from "./engine/tasks";
import { IDLE_TIMEOUT_SECONDS } from "../config";

const ChildBody = SpawnAgentBody.omit({ parentAgentId: true });

const callers = new WeakMap<Request, AgentRow>();

function callerOf(request: Request): AgentRow {
  const caller = callers.get(request);
  // onRequest refuses a request with no valid token, so this only guards a route added without it.
  if (!caller) throw new HttpError(401, "missing or invalid agent token");
  return caller;
}

/** Routes that act on another agent: never on the caller itself, which only an operator may do. */
const CONTROL = /^\/agents\/[^/]+\/(prompt|steer|stop)$/;

const EGRESS_DENY_PATH = "/egress-deny";

/** The sidecar's deny-webhook body: `{ hostname, sandboxId }`, as JSON or as raw text. */
function hostnameOf(body: unknown): string | undefined {
  let parsed = body;
  if (typeof body === "string") {
    try {
      parsed = JSON.parse(body);
    } catch {
      return undefined;
    }
  }
  const hostname = (parsed as { hostname?: unknown } | null)?.hostname;
  return typeof hostname === "string" && hostname.length > 0 ? hostname : undefined;
}

/** The agent id a path is about, for the subtree check, or null for `/agents`. */
/**
 * The path as the router sees it, for a check that must not be got around by spelling: repeated
 * slashes, a trailing slash, and percent-encoded letters all reach the same route.
 */
function canonicalPath(pathname: string): string {
  let p = pathname;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    /* an invalid escape: test the raw path */
  }
  return p.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
}

function targetOf(pathname: string): string | null {
  const m = /^\/agents\/([^/]+)/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

/**
 * Env names that change where a model call goes or which login it uses: a base URL, or the switch to
 * a cloud provider. A loop in alineod makes the model call from alineod itself, outside the
 * sandbox's egress rules, so a child that sets one could send its parent's key to a host of its
 * choice, or call a model with the host's own cloud login. An agent may repeat what its parent
 * already has, with the same value, and nothing else.
 */
const REDIRECTING_ENV = /_BASE_URL$|^CLAUDE_CODE_USE_/;

function refuseRedirectingEnv(childSpec: unknown, parentSpecJson: string): void {
  const env = (childSpec as { env?: unknown } | null)?.env;
  if (!env || typeof env !== "object") return;
  const parentEnv = (JSON.parse(parentSpecJson) as { env?: Record<string, unknown> }).env ?? {};
  for (const [name, value] of Object.entries(env)) {
    if (!REDIRECTING_ENV.test(name)) continue;
    if (JSON.stringify(parentEnv[name]) === JSON.stringify(value)) continue;
    throw new HttpError(
      400,
      `an agent cannot set ${name} on a child unless its own spec has it with the same value`,
      "INVALID_ARGUMENT",
    );
  }
}

/** CPU as a number of cores: `"500m"` is 0.5, `"2"` is 2. `null` when it is not a number. */
function cpuCores(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = /^(\d+(?:\.\d+)?)(m?)$/.exec(v.trim());
  if (!m) return null;
  return Number(m[1]) / (m[2] === "m" ? 1000 : 1);
}

const MEMORY_UNITS: Record<string, number> = {
  "": 1,
  K: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
};

/** Memory in bytes: `"1Gi"` is 1073741824. `null` when it is not a quantity. */
function memoryBytes(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = /^(\d+(?:\.\d+)?)([KMGT]i?)?$/.exec(v.trim());
  if (!m) return null;
  return Number(m[1]) * (MEMORY_UNITS[m[2] ?? ""] ?? 1);
}

/**
 * A child's CPU, memory and GPU may not exceed its parent's. A fork ignores them, but a sandbox
 * that is lost is rebuilt from the child's own spec, and then it would get what it asked for. A
 * parent with no `resources` of its own gives nothing to compare CPU and memory with, so those are
 * not checked then. A GPU is refused unless the parent has the same.
 */
function refuseLargerResources(childSpec: unknown, parentSpecJson: string): void {
  const child = (
    childSpec as { resources?: { cpu?: unknown; memory?: unknown; gpu?: unknown } } | null
  )?.resources;
  if (!child) return;
  const parent = (
    JSON.parse(parentSpecJson) as { resources?: { cpu?: unknown; memory?: unknown; gpu?: unknown } }
  ).resources;
  const refuse = (what: string): never => {
    throw new HttpError(
      400,
      `an agent cannot give a child more ${what} than its own spec has`,
      "INVALID_ARGUMENT",
    );
  };
  if (child.gpu !== undefined && child.gpu !== null && child.gpu !== parent?.gpu) refuse("gpu");
  if (!parent) return;
  const cc = cpuCores(child.cpu);
  const pc = cpuCores(parent.cpu);
  if (child.cpu !== undefined && (cc === null || pc === null || cc > pc)) refuse("cpu");
  const cm = memoryBytes(child.memory);
  const pm = memoryBytes(parent.memory);
  if (child.memory !== undefined && (cm === null || pm === null || cm > pm)) refuse("memory");
}

/** The hosts that a spec holds for approval (`approval: "hold"`), in lowercase. */
function heldHosts(env: unknown): Set<string> {
  const hosts = new Set<string>();
  if (!env || typeof env !== "object") return hosts;
  for (const v of Object.values(env)) {
    const b = v as { approval?: unknown; host?: unknown } | null;
    if (b && typeof b === "object" && b.approval === "hold" && typeof b.host === "string") {
      hosts.add(b.host.trim().replace(/\.$/, "").toLowerCase());
    }
  }
  return hosts;
}

/**
 * A host that the parent holds for approval stays held for every child. A child that is forked
 * inherits the parent's egress rules, but a child that starts with no sandbox of its own gets only
 * what its own spec says, so a child that left the hold out would reach the host with no approval.
 * An agent may add holds. It may not drop one.
 */
function refuseDroppedHolds(childSpec: unknown, parentSpecJson: string): void {
  const parent = heldHosts((JSON.parse(parentSpecJson) as { env?: unknown }).env);
  if (parent.size === 0) return;
  const child = heldHosts((childSpec as { env?: unknown } | null)?.env);
  const dropped = [...parent].filter((h) => !child.has(h));
  if (dropped.length === 0) return;
  throw new HttpError(
    400,
    `an agent cannot drop a hold that its own spec has: ${dropped.join(", ")} must stay approval: "hold" on the child`,
    "INVALID_ARGUMENT",
  );
}

/** `specEnvAllow` is not read: an agent's allowlist is always its own spec's names (see above). */
export function createAgentApp(options: Pick<AccessOptions, "limits">) {
  return (
    new Elysia({ serve: { idleTimeout: IDLE_TIMEOUT_SECONDS } })
      .onError(({ error, request, code }) => toErrorResponse(error, { request, code }))
      .onRequest(async ({ request }) => {
        const url = new URL(request.url);
        const header = request.headers.get("authorization") ?? "";
        const token = header.startsWith("Bearer ")
          ? header.slice(7).trim()
          : url.pathname === EGRESS_DENY_PATH
            ? (url.searchParams.get("token") ?? "")
            : "";
        const board = url.pathname === "/board" || url.pathname.startsWith("/board/");
        const spawn = request.method === "POST" && canonicalPath(url.pathname) === "/agents";
        const result =
          request.method === "GET" && /^\/agents\/[^/]+\/result$/.test(canonicalPath(url.pathname));
        const caller = token ? verifyAgentToken(token, { board, spawn, result }) : null;
        if (!caller) {
          return Response.json(
            { error: "missing or invalid agent token", code: "UNAUTHENTICATED" },
            { status: 401 },
          );
        }
        const target = targetOf(url.pathname);
        if (target !== null && !ancestry(target).some((a) => a.agent_id === caller.agent_id)) {
          // Same answer as a missing agent, so a token cannot probe which ids exist elsewhere.
          return Response.json(
            { error: `no agent ${target}`, code: "AGENT_NOT_FOUND" },
            { status: 404 },
          );
        }
        if (target === caller.agent_id && CONTROL.test(canonicalPath(url.pathname))) {
          return Response.json(
            { error: "an agent cannot prompt, steer or stop itself", code: "FORBIDDEN" },
            { status: 403 },
          );
        }
        callers.set(request, caller);
        const tenantId = getRun(caller.run_id)?.tenant_id ?? null;
        const grants = specEnvGrants(JSON.parse(caller.spec_json) as Record<string, unknown>);
        bindRequestContext(request, {
          principal: tenantId !== null ? { tenantId } : null,
          specEnvAllow: grants.plain,
          specEnvBindings: grants.bindings,
          limits: options.limits ?? null,
        });
        // The operator API refuses writes from a suspended tenant. So does this one, with the same
        // exceptions, or a suspended tenant's agents keep spawning until the sweeper ends the run.
        await assertNotSuspended(request);
        return;
      })
      .post("/agents", async ({ body, set, request }) => {
        const caller = callerOf(request);
        const parsed = parseBody(ChildBody, body);
        // A child's memory starts as a copy of its parent's, written into the scope the child
        // names. An agent that names a scope can overwrite keys in a scope of another run. Only
        // an operator picks a scope, so a child takes the one that its name gives it.
        const scoped = parsed.spec as { resourceId?: unknown; teamId?: unknown };
        if (scoped.resourceId !== undefined || scoped.teamId !== undefined) {
          throw new HttpError(
            400,
            "an agent cannot set resourceId or teamId on a child; the child's memory scope follows its name and its run",
            "INVALID_ARGUMENT",
          );
        }
        refuseRedirectingEnv(parsed.spec, caller.spec_json);
        refuseDroppedHolds(parsed.spec, caller.spec_json);
        refuseLargerResources(parsed.spec, caller.spec_json);
        const admitted = admitSpec(request, parsed.spec);
        // The memory scope follows the name, and an agent picks the name of its child. So that it
        // cannot name a scope that another agent's child uses, the parent's id goes on the end of it.
        const spec = {
          ...admitted,
          resourceId: `${String(admitted.resourceId ?? admitted.name ?? "agent")}@${caller.agent_id}`,
        };
        // `waitFor` and `notifyOn` deliver an agent's result into the child's sandbox. An agent
        // may read results only inside its own subtree, so it may name only agents there. The
        // answer is the same as for a missing agent, so an id cannot be probed.
        const waited = Array.isArray(parsed.waitFor)
          ? parsed.waitFor
          : (parsed.waitFor?.agents ?? []);
        for (const id of [...waited, ...(parsed.notifyOn ?? [])]) {
          if (!ancestry(id).some((a) => a.agent_id === caller.agent_id)) {
            throw new HttpError(404, `no agent ${id}`, "AGENT_NOT_FOUND");
          }
        }
        const check = await limitsFor(request);
        check({ runs: 0, agents: 1 }); // no `await` between this check and spawnAgent's emit
        set.status = 202;
        // With no `spawnDepth` of its own an agent may not spawn at all. A request budget could
        // only lower a depth, but with no parent value the clamp took the request as it was, so an
        // agent could grant itself any depth. Drop the request's depth and the spawn is refused.
        const { spawnDepth: _ignored, ...rest } = parsed.budget ?? {};
        const budget = caller.spawn_budget === null && parsed.budget ? rest : parsed.budget;
        return spawnAgent(caller.run_id, {
          ...parsed,
          budget,
          spec,
          parentAgentId: caller.agent_id,
        });
      })
      .get("/agents", ({ request }) => {
        const caller = callerOf(request);
        const agents = getRunAgentViews(caller.run_id).filter(
          (a) =>
            a.agentId !== caller.agent_id &&
            ancestry(a.agentId).some((x) => x.agent_id === caller.agent_id),
        );
        return { agents };
      })
      .get("/agents/:agentId", ({ params }) => {
        const view = getAgentView(params.agentId);
        if (!view) throw new HttpError(404, `no agent ${params.agentId}`, "AGENT_NOT_FOUND");
        return view;
      })
      .post(EGRESS_DENY_PATH, ({ body, request }) => {
        const caller = callerOf(request);
        const hostname = hostnameOf(body);
        // Always 200: the sidecar retries on anything else, and fires once per DNS query anyway.
        if (hostname) get(caller.agent_id)?.egressGate?.notifyDenied(hostname);
        return "ok";
      })
      // The run is the token's, so an agent reads and writes only its own run's board.
      .post("/board", ({ body, set, request }) => {
        const caller = callerOf(request);
        const post = parseBody(BoardPostBody, body);
        const added = addPost(caller.run_id, { ...post, agentId: caller.agent_id });
        set.status = added.duplicate ? 200 : 201;
        return added;
      })
      .get("/board", ({ query, request }) => {
        const caller = callerOf(request);
        return readPosts(caller.run_id, query, request, caller.agent_id);
      })
      .get("/board/agents", ({ request }) => {
        const caller = callerOf(request);
        return { agents: boardAgents(caller.run_id, caller.agent_id) };
      })
      .get("/board/:postId", ({ params, request }) =>
        getPost(callerOf(request).run_id, parseId(params.postId)),
      )
      // The run is the token's, so an agent works only on its own run's queue.
      .post("/tasks", ({ body, set, request }) => {
        const caller = callerOf(request);
        const added = addTask(
          caller.run_id,
          { agentId: caller.agent_id },
          parseBody(AddTaskBody, body),
        );
        set.status = added.duplicate ? 200 : 201;
        return added;
      })
      .get("/tasks", ({ query, request }) => {
        const caller = callerOf(request);
        return readTasks(caller.run_id, query, caller.agent_id);
      })
      // Before `/tasks/:taskId`, so `claim` is not read as a task id.
      .post("/tasks/claim", async ({ query, request }) => {
        const caller = callerOf(request);
        const wait = Math.min(Math.max(Number(query.wait ?? "0") || 0, 0), TASK_WAIT_MAX_SECONDS);
        const task =
          wait > 0
            ? await awaitClaim(caller.run_id, caller.agent_id, wait * 1000, request.signal)
            : claimTask(caller.run_id, caller.agent_id);
        return { task };
      })
      .get("/tasks/:taskId", ({ params, request }) =>
        getTask(callerOf(request).run_id, parseTaskId(params.taskId)),
      )
      .post("/tasks/:taskId/claim", ({ params, request }) => {
        const caller = callerOf(request);
        return { task: claimTask(caller.run_id, caller.agent_id, parseTaskId(params.taskId)) };
      })
      .post("/tasks/:taskId/release", ({ params, request }) => {
        const caller = callerOf(request);
        return {
          task: releaseTask(
            caller.run_id,
            { agentId: caller.agent_id },
            parseTaskId(params.taskId),
          ),
        };
      })
      .post("/tasks/:taskId/complete", ({ params, body, request }) => {
        const caller = callerOf(request);
        const { summary } = parseBody(CompleteTaskBody, body);
        return {
          task: completeTask(caller.run_id, caller.agent_id, parseTaskId(params.taskId), summary),
        };
      })
      .post("/tasks/:taskId/fail", ({ params, body, request }) => {
        const caller = callerOf(request);
        const { reason } = parseBody(FailTaskBody, body);
        return {
          task: failTask(caller.run_id, caller.agent_id, parseTaskId(params.taskId), reason),
        };
      })
      .use(resultsRoutes)
      .use(controlRoutes)
  );
}
