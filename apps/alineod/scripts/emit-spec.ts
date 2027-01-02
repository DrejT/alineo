/**
 * Emit the language-neutral protocol artifacts from the Zod schemas:
 *
 *   apps/alineod/spec/openapi.json       — the routes
 *   apps/alineod/spec/events.schema.json  — the SSE event union
 *
 * These two files ARE alineo-as-a-protocol (research/daemon.md §2, §7, milestone L5). Run
 * with `bun run spec` from apps/alineod.
 *
 * Route ⇄ schema wiring is declared here rather than introspected from the Elysia app: the
 * routes validate with Zod directly (predictable at runtime) and the OpenAPI document is
 * generated from the same schemas here. One source of truth, two consumers.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  RegisterVersionSchema,
  VersionActionSchema,
  PromotionDecisionSchema,
  VerifyBodySchema,
  BudgetPatchSchema,
  MarketplaceBodySchema,
  ExperimentBodySchema,
} from "../src/rsi-schema";
import {
  CreateRunBody,
  CreateRunResponse,
  ListRunsResponse,
  HealthResponse,
  SpawnAgentBody,
  SpawnAgentResponse,
  TreeView,
  AgentDetail,
  StopAgentBody,
  ControlScopeBody,
  SubtreeOpResult,
  SubtreeSteerResponse,
  RunAwaitBody,
  RunAwaitResponse,
  QuiescenceView,
  NotifyOnBody,
  PromptBody,
  SteerBody,
  PermissionBody,
  ResultResponse,
  TranscriptResponse,
  AlineodEvent,
  BoardAgentsResponse,
  BoardPage,
  BoardPost,
  BoardPostResponse,
  OperatorBoardPostBody,
  CreateTriggerBody,
  CreateTriggerResponse,
  FireTriggerBody,
  FireTriggerResponse,
  ListTriggersResponse,
  TriggerView,
  AddFactBody,
  CompactionBody,
  CompactionResultView,
  FactsResponse,
  MemoryValueBody,
  MemoryValueResponse,
  MemoryView,
  AddTaskBody,
  TaskPage,
  TaskResponse,
  TaskView,
} from "../src/schema";

const OUT_DIR = join(import.meta.dir, "../spec");
mkdirSync(OUT_DIR, { recursive: true });

const json = (s: z.ZodType) => z.toJSONSchema(s, { target: "openapi-3.0" });

const rsiId = { name: "id", in: "path", required: true, schema: { type: "string" } };
const rsiSpec = { name: "specName", in: "query", schema: { type: "string" } };
function localRsi(summary: string, body?: z.ZodType, status = 200) {
  return {
    summary,
    "x-local-only": true,
    description: "Available only on the local operator daemon.",
    ...(body
      ? {
          requestBody: {
            required: body !== ExperimentBodySchema,
            content: { "application/json": { schema: json(body) } },
          },
        }
      : {}),
    responses: { [status]: { description: summary } },
  };
}

const openapi = {
  openapi: "3.1.0",
  info: {
    title: "alineod — swarm control API",
    version: "0.0.0",
    description:
      "Initiate and orchestrate agent swarms. alineod drives OpenSandbox through the alineo SDK; " +
      "this is the language-neutral wire contract.",
  },
  servers: [
    {
      url: "http://localhost:{port}",
      description: "A self-hosted alineod. There is no hosted alineo API.",
      variables: { port: { default: "4600", description: "ALINEOD_PORT" } },
    },
  ],
  paths: {
    "/rsi/summary": { get: localRsi("Get RSI status") },
    "/rsi/traces": {
      get: {
        ...localRsi("List recent RSI traces"),
        parameters: [
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 5000, default: 500 },
          },
        ],
      },
    },
    "/rsi/dashboard": {
      get: {
        ...localRsi("View the RSI dashboard"),
        responses: {
          200: {
            description: "Monitoring dashboard",
            content: { "text/html": { schema: { type: "string" } } },
          },
        },
      },
    },
    "/health": {
      get: {
        summary: "Liveness check, with alineod's version",
        description:
          "Open even when authentication is on, so a load balancer or a client can probe it.",
        responses: {
          "200": {
            description: "alineod is up",
            content: { "application/json": { schema: json(HealthResponse) } },
          },
        },
      },
    },
    "/rsi/versions": {
      get: { ...localRsi("List agent versions"), parameters: [rsiSpec] },
      post: localRsi("Register a version", RegisterVersionSchema, 201),
    },
    "/rsi/versions/{id}": { get: { ...localRsi("Get an agent version"), parameters: [rsiId] } },
    "/rsi/versions/{id}/set": {
      post: { ...localRsi("Update a version", VersionActionSchema), parameters: [rsiId] },
    },
    "/rsi/clusters": { get: { ...localRsi("List failure clusters"), parameters: [rsiSpec] } },
    "/rsi/opportunities": { get: localRsi("List improvement opportunities") },
    "/rsi/experiments": {
      get: { ...localRsi("List experiments"), parameters: [rsiSpec] },
      post: localRsi("Run an experiment cycle", ExperimentBodySchema),
    },
    "/rsi/promotions": {
      get: {
        ...localRsi("List promotions"),
        parameters: [
          {
            name: "status",
            in: "query",
            schema: { type: "string", enum: ["pending", "approved", "rejected"] },
          },
        ],
      },
    },
    "/rsi/promotions/{id}/answer": {
      post: { ...localRsi("Decide a promotion", PromotionDecisionSchema), parameters: [rsiId] },
    },
    "/rsi/budget": {
      get: localRsi("Get experiment budget"),
      post: localRsi("Update experiment limits", BudgetPatchSchema),
    },
    "/rsi/verify": { post: localRsi("Record a verification verdict", VerifyBodySchema) },
    "/rsi/pause": { post: localRsi("Pause RSI") },
    "/rsi/resume": { post: localRsi("Resume RSI") },
    "/rsi/marketplace": { post: localRsi("Aggregate shared strategies", MarketplaceBodySchema) },
    "/runs": {
      get: {
        summary: "List runs",
        parameters: [
          {
            name: "limit",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 500, default: 100 },
          },
          {
            name: "state",
            in: "query",
            required: false,
            schema: { type: "string", enum: ["open", "closed"] },
          },
        ],
        responses: {
          "200": {
            description: "Runs, newest first",
            content: { "application/json": { schema: json(ListRunsResponse) } },
          },
          "400": { description: "Bad limit or state" },
        },
      },
      post: {
        summary: "Create a run (load the root agent)",
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(CreateRunBody) } },
        },
        responses: {
          "200": {
            description: "Run created",
            content: { "application/json": { schema: json(CreateRunResponse) } },
          },
          "422": { description: "Spec load failed" },
        },
      },
    },
    "/runs/{runId}": {
      get: {
        summary: "The spawn tree",
        parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": {
            description: "Tree",
            content: { "application/json": { schema: json(TreeView) } },
          },
        },
      },
      delete: {
        summary: "Tear down the run (keeps the ledger)",
        parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "204": { description: "Torn down" } },
      },
    },
    "/runs/{runId}/events": {
      get: {
        summary: "SSE stream of the whole swarm",
        description:
          "text/event-stream. alineod agent_* events plus forwarded harness events, each tagged " +
          "with agentId. Honours Last-Event-ID (the ledger seq).",
        parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Event stream", content: { "text/event-stream": {} } } },
      },
    },
    "/runs/{runId}/agents": {
      post: {
        summary: "Spawn a child agent",
        parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(SpawnAgentBody) } },
        },
        responses: {
          "200": {
            description: "Spawned",
            content: { "application/json": { schema: json(SpawnAgentResponse) } },
          },
          "409": { description: "Budget denied / parent not live" },
        },
      },
    },
    "/agents/{agentId}": {
      get: {
        summary: "Inspect an agent",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": {
            description: "Agent",
            content: { "application/json": { schema: json(AgentDetail) } },
          },
        },
      },
    },
    "/agents/{agentId}/prompt": {
      post: {
        summary: "Drive a turn",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(PromptBody) } },
        },
        responses: { "202": { description: "Accepted" } },
      },
    },
    "/agents/{agentId}/steer": {
      post: {
        summary: "Redirect the agent's current turn",
        description:
          'Steer never broadcasts (research/swarm-control.md §8a). With scope: "subtree", the agent gets one message — the steer plus a roster of its direct children — and redirects them itself.',
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(SteerBody) } },
        },
        responses: {
          "200": {
            description: "scope: subtree — how the parent got the message, and its roster",
            content: { "application/json": { schema: json(SubtreeSteerResponse) } },
          },
          "202": { description: "Accepted (scope: agent)" },
          "409": { description: "Agent not live" },
          "502": { description: "The bridge rejected the steer" },
        },
      },
    },
    "/agents/{agentId}/permission": {
      post: {
        summary: "Answer a permission request from the agent's gate",
        description:
          "The harness emits permission.resolved next; alineod records it with the actor of the caller who answered.",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(PermissionBody) } },
        },
        responses: {
          "200": { description: "Answered" },
          "400": { description: "Not a valid decision" },
          "409": { description: "Agent not live" },
        },
      },
    },
    "/agents/{agentId}/pause": {
      post: {
        summary:
          "Freeze the agent's sandbox container (or, with scope: subtree, it and every descendant)",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: false,
          content: { "application/json": { schema: json(ControlScopeBody) } },
        },
        responses: {
          "200": {
            description: "scope: subtree — one result per member, parents paused first",
            content: { "application/json": { schema: json(SubtreeOpResult) } },
          },
          "202": { description: "Accepted (scope: agent)" },
          "409": { description: "Agent not live" },
          "502": { description: "The sandbox rejected the pause" },
        },
      },
    },
    "/agents/{agentId}/resume": {
      post: {
        summary:
          "Unfreeze the agent's sandbox container (or, with scope: subtree, it and every paused descendant)",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: false,
          content: { "application/json": { schema: json(ControlScopeBody) } },
        },
        responses: {
          "200": {
            description: "scope: subtree — one result per member, children resumed first",
            content: { "application/json": { schema: json(SubtreeOpResult) } },
          },
          "202": { description: "Accepted (scope: agent)" },
          "409": { description: "Agent not paused, or not live" },
          "502": { description: "The sandbox rejected the resume" },
        },
      },
    },
    "/agents/{agentId}/stop": {
      post: {
        summary: "Abort + close an agent (or, with scope: subtree, it and every descendant)",
        description:
          "Stopping an agent that already finished closes its sandbox and emits agent_released, keeping its outcome.",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { content: { "application/json": { schema: json(StopAgentBody) } } },
        responses: {
          "200": {
            description: "scope: subtree — one result per member, leaves stopped first",
            content: { "application/json": { schema: json(SubtreeOpResult) } },
          },
          "202": { description: "Accepted (scope: agent)" },
        },
      },
    },
    "/agents/{agentId}/await": {
      get: {
        summary: "Wait until the agent's subtree is quiescent",
        parameters: [
          { name: "agentId", in: "path", required: true, schema: { type: "string" } },
          { name: "scope", in: "query", schema: { type: "string", enum: ["subtree"] } },
          {
            name: "wait",
            in: "query",
            description: "Seconds to hold the request (max 240).",
            schema: { type: "number" },
          },
        ],
        responses: {
          "200": {
            description: "The subtree's quiescence — returned early once it's quiescent",
            content: { "application/json": { schema: json(QuiescenceView) } },
          },
          "404": { description: "No such agent" },
        },
      },
    },
    "/runs/{runId}/await": {
      post: {
        summary: "Wait on a set of agents (waitFor modes) or a subtree, without spawning",
        parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(RunAwaitBody) } },
        },
        responses: {
          "200": {
            description: "Resolved, or pending once `wait` ran out",
            content: { "application/json": { schema: json(RunAwaitResponse) } },
          },
          "400": { description: "Invalid body, k, or an agent not in this run" },
        },
      },
    },
    "/agents/{agentId}/notify-on": {
      post: {
        summary: "Tell this agent when each listed agent finishes (per-agent inbox)",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(NotifyOnBody) } },
        },
        responses: {
          "200": { description: "Subscribed" },
          "400": { description: "Unknown agent, or self-subscription" },
          "404": { description: "No such agent" },
        },
      },
    },
    "/agents/{agentId}/inbox": {
      get: {
        summary: "This agent's pending and delivered notifications",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "{ agentId, pending, delivered }" } },
      },
    },
    "/agents/{agentId}/inbox/deliver": {
      post: {
        summary: "Deliver pending notifications now (a new turn if the agent is idle)",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "{ delivery: steer | turn | held | dropped | none }" },
        },
      },
    },
    "/runs/{runId}/board": {
      get: {
        summary: "Read the run's message board",
        parameters: [
          { name: "runId", in: "path", required: true, schema: { type: "string" } },
          ...[
            ["after", "Only posts with a larger id. Without it, the newest page."],
            ["limit", "Posts in the page. Default 20, at most 100."],
            ["channel", "Only this channel."],
            ["thread", "The post with this id and its replies."],
            ["mentions", "Only posts that name this agent id."],
            ["wait", "Seconds to wait for a matching post when there is none. At most 60."],
            ["kind", "Only posts of this kind: note, finding, failed, result or question."],
            [
              "q",
              "Search the posts' text. The best matches come first, at most 8, and the other " +
                "filters except kind and limit are not used.",
            ],
          ].map(([name, description]) => ({
            name,
            in: "query",
            required: false,
            description,
            schema: {
              type: ["channel", "mentions", "kind", "q"].includes(name!) ? "string" : "integer",
            },
          })),
        ],
        responses: {
          "200": {
            description: "One page, oldest first",
            content: { "application/json": { schema: json(BoardPage) } },
          },
          "404": { description: "Unknown run" },
        },
      },
      post: {
        summary: "Post on the run's message board as an operator",
        parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(OperatorBoardPostBody) } },
        },
        responses: {
          "201": {
            description: "Posted",
            content: { "application/json": { schema: json(BoardPostResponse) } },
          },
          "200": { description: "The idempotency key was already used; the first post" },
          "404": { description: "Unknown run" },
          "409": { description: "The run is closed" },
          "429": { description: "The board is full" },
        },
      },
    },
    "/runs/{runId}/board/agents": {
      get: {
        summary: "The run's agents, to name one in a post",
        parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": {
            description: "Every agent of the run",
            content: { "application/json": { schema: json(BoardAgentsResponse) } },
          },
        },
      },
    },
    "/runs/{runId}/board/{postId}": {
      get: {
        summary: "One post in full",
        parameters: [
          { name: "runId", in: "path", required: true, schema: { type: "string" } },
          { name: "postId", in: "path", required: true, schema: { type: "integer" } },
        ],
        responses: {
          "200": {
            description: "The post",
            content: { "application/json": { schema: json(BoardPost) } },
          },
          "404": { description: "Unknown post" },
        },
      },
    },
    "/runs/{runId}/tasks": {
      get: {
        summary: "Read the run's task queue",
        parameters: [
          { name: "runId", in: "path", required: true, schema: { type: "string" } },
          ...[
            ["state", "Only tasks in this state."],
            ["parent", "Only the subtasks of this task id."],
            ["owner", "Only tasks held by this agent id."],
            ["after", "Only tasks with a larger id."],
            ["limit", "Tasks in the page. Default 50."],
          ].map(([name, description]) => ({
            name,
            in: "query",
            required: false,
            description,
            schema: { type: ["state", "owner"].includes(name!) ? "string" : "integer" },
          })),
        ],
        responses: {
          "200": {
            description: "One page, oldest first, and the counts by state",
            content: { "application/json": { schema: json(TaskPage) } },
          },
          "400": { description: "A query value is not valid" },
        },
      },
      post: {
        summary: "Add a task to the run's queue as an operator",
        parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(AddTaskBody) } },
        },
        responses: {
          "201": {
            description: "Added",
            content: { "application/json": { schema: json(TaskResponse) } },
          },
          "200": { description: "The idempotency key was already used; the first task" },
          "404": { description: "Unknown run or parent task" },
          "409": { description: "The run is closed, or the parent task is not open" },
          "429": { description: "The queue is full, or the parent task is too deep" },
        },
      },
    },
    "/runs/{runId}/tasks/{taskId}": {
      get: {
        summary: "One task",
        parameters: [
          { name: "runId", in: "path", required: true, schema: { type: "string" } },
          { name: "taskId", in: "path", required: true, schema: { type: "integer" } },
        ],
        responses: {
          "200": {
            description: "The task",
            content: { "application/json": { schema: json(TaskView) } },
          },
          "404": { description: "Unknown task" },
        },
      },
    },
    "/runs/{runId}/tasks/{taskId}/release": {
      post: {
        summary: "Put a claimed task back in the queue, for an agent that is stuck",
        parameters: [
          { name: "runId", in: "path", required: true, schema: { type: "string" } },
          { name: "taskId", in: "path", required: true, schema: { type: "integer" } },
        ],
        responses: {
          "200": {
            description: "The task, ready again",
            content: { "application/json": { schema: json(TaskResponse) } },
          },
          "404": { description: "Unknown task" },
          "409": { description: "The task is not claimed" },
        },
      },
    },
    "/triggers": {
      post: {
        summary: "Store a trigger",
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(CreateTriggerBody) } },
        },
        responses: {
          "201": {
            description: "Stored. A webhook trigger's webhookPath is shown only here",
            content: { "application/json": { schema: json(CreateTriggerResponse) } },
          },
          "400": { description: "Invalid, or the spec waits for a person and allowHolds is off" },
        },
      },
      get: {
        summary: "List triggers",
        parameters: [{ name: "limit", in: "query", required: false, schema: { type: "integer" } }],
        responses: {
          "200": {
            description: "Newest first",
            content: { "application/json": { schema: json(ListTriggersResponse) } },
          },
        },
      },
    },
    "/triggers/{triggerId}": {
      get: {
        summary: "One trigger and its recent fires",
        parameters: [
          { name: "triggerId", in: "path", required: true, schema: { type: "string" } },
          {
            name: "fires",
            in: "query",
            required: false,
            description: "How many recent fires to include. Default 20, at most 200.",
            schema: { type: "integer" },
          },
        ],
        responses: {
          "200": {
            description: "The trigger",
            content: { "application/json": { schema: json(TriggerView) } },
          },
          "404": { description: "Unknown trigger" },
        },
      },
      delete: {
        summary: "Remove a trigger",
        parameters: [{ name: "triggerId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "204": { description: "Removed" }, "404": { description: "Unknown trigger" } },
      },
    },
    "/triggers/{triggerId}/pause": {
      post: {
        summary: "Stop a trigger firing",
        parameters: [{ name: "triggerId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": {
            description: "The trigger",
            content: { "application/json": { schema: json(TriggerView) } },
          },
        },
      },
    },
    "/triggers/{triggerId}/resume": {
      post: {
        summary: "Let a paused trigger fire again",
        parameters: [{ name: "triggerId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": {
            description: "The trigger",
            content: { "application/json": { schema: json(TriggerView) } },
          },
        },
      },
    },
    "/triggers/{triggerId}/fire": {
      post: {
        summary: "Fire a trigger now",
        parameters: [{ name: "triggerId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: false,
          content: { "application/json": { schema: json(FireTriggerBody) } },
        },
        responses: {
          "202": {
            description: "Fired, queued, skipped or a duplicate",
            content: { "application/json": { schema: json(FireTriggerResponse) } },
          },
        },
      },
    },
    "/triggers/{triggerId}/events": {
      get: {
        summary: "Stream a trigger's events",
        parameters: [{ name: "triggerId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "text/event-stream" } },
      },
    },
    "/hooks/{key}": {
      post: {
        summary: "Receive a webhook for a trigger",
        parameters: [{ name: "key", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { required: false, content: { "application/json": { schema: {} } } },
        responses: {
          "202": {
            description: "Fired, skipped or ignored by the filter",
            content: { "application/json": { schema: json(FireTriggerResponse) } },
          },
          "200": { description: "A duplicate delivery" },
          "401": { description: "A signature is required and missing or wrong" },
          "404": { description: "Unknown key" },
          "413": { description: "The body is larger than 1 MiB" },
          "429": { description: "Too many fires this minute" },
        },
      },
    },
    "/agents/{agentId}/memory": {
      get: {
        summary: "The agent's working memory, and the scope it lives under",
        description:
          "Keyed by the agent spec's resourceId (default: its name) and teamId, read from the persisted spec — so it works after the agent ended, and across an alineod restart. A spawned child starts with a copy of its parent's memory.",
        parameters: [
          { name: "agentId", in: "path", required: true, schema: { type: "string" } },
          {
            name: "limit",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 1000, default: 100 },
            description: "Entries per page, in sorted key order.",
          },
          {
            name: "after",
            in: "query",
            required: false,
            schema: { type: "string" },
            description: "Return keys after this one — the previous page's `nextAfter`.",
          },
        ],
        responses: {
          "200": {
            description: "One page of working memory",
            content: { "application/json": { schema: json(MemoryView) } },
          },
          "400": { description: "Bad limit" },
          "404": { description: "No such agent" },
          "501": { description: "Memory is disabled on this alineod" },
        },
      },
    },
    "/agents/{agentId}/memory/{key}": {
      get: {
        summary: "One working-memory value",
        parameters: [
          { name: "agentId", in: "path", required: true, schema: { type: "string" } },
          { name: "key", in: "path", required: true, schema: { type: "string", maxLength: 256 } },
        ],
        responses: {
          "200": {
            description: "The value",
            content: { "application/json": { schema: json(MemoryValueResponse) } },
          },
          "400": { description: "Key is empty or longer than 256 characters" },
          "404": { description: "No such agent, or no such key" },
          "501": { description: "Memory is disabled on this alineod" },
        },
      },
      put: {
        summary: "Set a working-memory value (any JSON, at most 64 KiB)",
        parameters: [
          { name: "agentId", in: "path", required: true, schema: { type: "string" } },
          { name: "key", in: "path", required: true, schema: { type: "string", maxLength: 256 } },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(MemoryValueBody) } },
        },
        responses: {
          "200": {
            description: "Stored",
            content: { "application/json": { schema: json(MemoryValueResponse) } },
          },
          "400": { description: "Bad key, or a value that is missing, too large or not JSON" },
          "404": { description: "No such agent" },
          "501": { description: "Memory is disabled on this alineod" },
        },
      },
      delete: {
        summary: "Remove a working-memory key (idempotent)",
        parameters: [
          { name: "agentId", in: "path", required: true, schema: { type: "string" } },
          { name: "key", in: "path", required: true, schema: { type: "string", maxLength: 256 } },
        ],
        responses: {
          "204": { description: "Removed, or never there" },
          "400": { description: "Key is empty or longer than 256 characters" },
          "404": { description: "No such agent" },
          "501": { description: "Memory is disabled on this alineod" },
        },
      },
    },
    "/agents/{agentId}/facts": {
      post: {
        summary: "Remember a fact (semantic memory)",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: json(AddFactBody) } },
        },
        responses: {
          "201": { description: "Remembered" },
          "400": { description: "Invalid body" },
          "404": { description: "No such agent" },
          "501": { description: "Memory disabled, or no embeddings endpoint configured" },
          "502": { description: "The embeddings provider failed" },
        },
      },
      get: {
        summary: "Recall facts by meaning (?query=), or list every fact newest-first",
        parameters: [
          { name: "agentId", in: "path", required: true, schema: { type: "string" } },
          { name: "query", in: "query", required: false, schema: { type: "string" } },
          {
            name: "topK",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 100, default: 5 },
            description: "With ?query= only.",
          },
          {
            name: "limit",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 1000, default: 100 },
            description: "Without ?query= only.",
          },
        ],
        responses: {
          "200": {
            description: "Facts",
            content: { "application/json": { schema: json(FactsResponse) } },
          },
          "400": { description: "Bad topK or limit" },
          "404": { description: "No such agent" },
          "501": { description: "Memory disabled, or no embeddings endpoint configured" },
          "502": { description: "The embeddings provider failed" },
        },
      },
    },
    "/agents/{agentId}/compactions": {
      post: {
        summary: "Prune old or excess facts now",
        description:
          "Age-based removal runs first, then the count cap. Neither set removes nothing. Independent of the automatic pass ALINEOD_MEMORY_MAX_FACTS / ALINEOD_MEMORY_MAX_AGE_MS run after each remembered fact.",
        parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: false,
          content: { "application/json": { schema: json(CompactionBody) } },
        },
        responses: {
          "200": {
            description: "What was removed",
            content: { "application/json": { schema: json(CompactionResultView) } },
          },
          "400": { description: "Invalid body" },
          "404": { description: "No such agent" },
          "501": { description: "Memory disabled, or no embeddings endpoint configured" },
        },
      },
    },
    "/agents/{agentId}/transcript": {
      get: {
        summary: "What the agent said and did, turn by turn (messages, tool calls, errors)",
        parameters: [
          { name: "agentId", in: "path", required: true, schema: { type: "string" } },
          {
            name: "full",
            in: "query",
            required: false,
            schema: { type: "string", enum: ["1"] },
            description: "Don't shorten long text; include the model's thinking.",
          },
        ],
        responses: {
          "200": {
            description: "One entry per finished turn",
            content: { "application/json": { schema: json(TranscriptResponse) } },
          },
          "404": { description: "No such agent" },
        },
      },
    },
    "/agents/{agentId}/result": {
      get: {
        summary: "Resolve a handle",
        parameters: [
          { name: "agentId", in: "path", required: true, schema: { type: "string" } },
          {
            name: "wait",
            in: "query",
            required: false,
            schema: { type: "integer" },
            description: "Long-poll seconds.",
          },
        ],
        responses: {
          "200": {
            description: "Settled",
            content: { "application/json": { schema: json(ResultResponse) } },
          },
          "202": {
            description: "Still pending",
            content: { "application/json": { schema: json(ResultResponse) } },
          },
        },
      },
    },
  },
};

/**
 * Every operation's `operationId` and `description`. Agents that turn an OpenAPI spec into
 * function-calling tools use the id as the tool name and the description as its prompt, so each
 * must be unique and say when to call the operation. Keyed `METHOD /path`; the loop below throws
 * if an operation has no entry or an entry has no operation.
 */
const OPERATIONS: Record<string, { operationId: string; description: string }> = {
  "GET /rsi/summary": {
    operationId: "getRsiSummary",
    description: "Inspect configuration, guidance statistics and current experiments.",
  },
  "GET /rsi/traces": {
    operationId: "listRsiTraces",
    description: "Read recent sanitized turn, guidance and verification records.",
  },
  "GET /rsi/dashboard": {
    operationId: "getRsiDashboard",
    description: "Open the local operator's HTML monitoring dashboard.",
  },
  "GET /rsi/versions": {
    operationId: "listRsiVersions",
    description: "List registered versions, optionally filtered by spec name.",
  },
  "POST /rsi/versions": {
    operationId: "registerRsiVersion",
    description: "Register a candidate or seed the first active baseline.",
  },
  "GET /rsi/versions/{id}": {
    operationId: "getRsiVersion",
    description: "Read one stored version and its approval status.",
  },
  "POST /rsi/versions/{id}/set": {
    operationId: "setRsiVersion",
    description: "Approve, reject, promote or roll back an agent version.",
  },
  "GET /rsi/clusters": {
    operationId: "listRsiClusters",
    description: "Inspect recurring failures for one spec or all specs.",
  },
  "GET /rsi/opportunities": {
    operationId: "listRsiOpportunities",
    description: "Find clusters that meet the thresholds for an experiment.",
  },
  "GET /rsi/experiments": {
    operationId: "listRsiExperiments",
    description: "Inspect planned and completed experiment records.",
  },
  "POST /rsi/experiments": {
    operationId: "runRsiExperiments",
    description: "Plan eligible experiments and evaluate them when an evaluator is configured.",
  },
  "GET /rsi/promotions": {
    operationId: "listRsiPromotions",
    description: "List promotion requests, optionally filtered by decision status.",
  },
  "POST /rsi/promotions/{id}/answer": {
    operationId: "answerRsiPromotion",
    description: "Record an operator's approval or rejection of a pending request.",
  },
  "GET /rsi/budget": {
    operationId: "getRsiBudget",
    description: "Inspect limits and usage over the rolling 24-hour window.",
  },
  "POST /rsi/budget": {
    operationId: "updateRsiBudget",
    description: "Persist overrides for the specified experiment limits.",
  },
  "POST /rsi/verify": {
    operationId: "verifyRsiTurn",
    description: "Record an independent verdict for the specified agent.",
  },
  "POST /rsi/pause": {
    operationId: "pauseRsi",
    description: "Prevent new experiment cycles from running.",
  },
  "POST /rsi/resume": {
    operationId: "resumeRsi",
    description: "Allow experiment cycles again after a pause.",
  },
  "POST /rsi/marketplace": {
    operationId: "aggregateRsiPatterns",
    description: "Aggregate opted-in contributions that meet the sharing thresholds.",
  },
  "GET /health": {
    operationId: "getHealth",
    description:
      "Check that alineod is up, and which build it is: its version and the git commit of its image (null when run from source). Needs no credential, even when authentication is on.",
  },
  "POST /runs": {
    operationId: "createRun",
    description:
      "Start a run by loading a root agent from an agent spec. Returns the run id and the root agent id. Call this first; every other operation needs the ids it returns.",
  },
  "GET /runs": {
    operationId: "listRuns",
    description:
      "List runs, newest first. When the daemon requires authentication, this returns only the caller's runs. Use it to find a run id you no longer have. Filter with state=open or state=closed.",
  },
  "GET /runs/{runId}/board": {
    operationId: "listBoardPosts",
    description:
      "Read what the agents of a run have told each other. Page forward with `after`, or leave it out for the newest posts.",
  },
  "POST /runs/{runId}/board": {
    operationId: "createBoardPost",
    description:
      "Say something to the run's agents. Name agents in `mentions` to tell them; set `wake` to start a turn on idle ones.",
  },
  "GET /runs/{runId}/board/agents": {
    operationId: "listBoardAgents",
    description: "List the run's agents, to find the id to name in a post.",
  },
  "GET /runs/{runId}/board/{postId}": {
    operationId: "getBoardPost",
    description: "Read one post in full. Listings cut long posts short.",
  },
  "GET /runs/{runId}/tasks": {
    operationId: "listTasks",
    description:
      "Read a run's task queue, with the count of tasks in each state. Filter by state, parent or owner.",
  },
  "POST /runs/{runId}/tasks": {
    operationId: "addTask",
    description:
      "Add a task for the run's agents to claim. Name other tasks in `blockedBy` to hold it until they are done.",
  },
  "GET /runs/{runId}/tasks/{taskId}": {
    operationId: "getTask",
    description: "Read one task, with its state, owner and summary.",
  },
  "POST /runs/{runId}/tasks/{taskId}/release": {
    operationId: "releaseTask",
    description:
      "Take a claimed task back from its agent and make it ready again, so that another agent can claim it.",
  },
  "POST /triggers": {
    operationId: "createTrigger",
    description:
      "Store a rule that starts a run from a spec when a schedule comes due, a webhook arrives, or an event is written. maxActiveRuns and maxRunsPerDay are required. Webhook and event triggers start paused: resume them to start.",
  },
  "GET /triggers": {
    operationId: "listTriggers",
    description:
      "List triggers, newest first, with each one's state, next fire time and open runs. With authentication on, only the caller's.",
  },
  "GET /triggers/{triggerId}": {
    operationId: "getTrigger",
    description:
      "Return one trigger with its recent fires: what each started, or why it was skipped, and how each run ended.",
  },
  "DELETE /triggers/{triggerId}": {
    operationId: "deleteTrigger",
    description:
      "Remove a trigger. Runs it started keep running. Its history stays in the ledger, and its webhook key stops working.",
  },
  "POST /triggers/{triggerId}/pause": {
    operationId: "pauseTrigger",
    description: "Stop a trigger firing until it is resumed. Its open runs keep running.",
  },
  "POST /triggers/{triggerId}/resume": {
    operationId: "resumeTrigger",
    description:
      "Let a paused trigger fire again. A schedule continues from now and an event source reads events from now: nothing missed while paused fires.",
  },
  "POST /triggers/{triggerId}/fire": {
    operationId: "fireTrigger",
    description:
      "Start the trigger's run now, with an optional test payload. Works while the trigger is paused. maxActiveRuns and the tenant's limits still apply.",
  },
  "GET /triggers/{triggerId}/events": {
    operationId: "streamTriggerEvents",
    description:
      "Open a server-sent event stream of the trigger's own events: added, fired, queued, skipped, paused, resumed. Each run it starts has its own stream.",
  },
  "POST /hooks/{key}": {
    operationId: "receiveWebhook",
    description:
      "The URL a webhook sender posts to. The key in the path is the credential, so this takes no operator token. Not for agents: give the URL to the sending service.",
  },
  "GET /runs/{runId}": {
    operationId: "getRunTree",
    description:
      "Return the whole spawn tree of a run: each agent, its parent, and its state. Use it to see what is running before you steer, pause, or stop.",
  },
  "DELETE /runs/{runId}": {
    operationId: "deleteRun",
    description:
      "Tear down every sandbox in the run. The ledger is kept, so the run can still be read and replayed afterward.",
  },
  "GET /runs/{runId}/events": {
    operationId: "streamRunEvents",
    description:
      "Open a server-sent event stream of everything the swarm does. Reconnect with Last-Event-ID to resume without gaps.",
  },
  "POST /runs/{runId}/agents": {
    operationId: "spawnAgent",
    description:
      "Spawn a child agent under a parent in this run. The budget (spawnDepth, maxAgents) is checked first and a denied spawn returns 409.",
  },
  "GET /agents/{agentId}": {
    operationId: "getAgent",
    description:
      "Return one agent's state, spec, parent, and sandbox. Use it to check whether an agent is live before you send it a command.",
  },
  "POST /agents/{agentId}/prompt": {
    operationId: "promptAgent",
    description:
      "Send a prompt to an agent and start a turn. The call returns at once with 202. Read progress from the event stream and the final output from getAgentResult.",
  },
  "POST /agents/{agentId}/steer": {
    operationId: "steerAgent",
    description:
      "Redirect an agent in the middle of a turn. With scope subtree, the agent gets the steer and a list of its children and passes it on itself. Nothing is broadcast.",
  },
  "POST /agents/{agentId}/permission": {
    operationId: "answerPermission",
    description:
      "Answer a permission request that an agent's gate is holding: once, always, or reject with feedback. The ledger records who answered.",
  },
  "POST /agents/{agentId}/pause": {
    operationId: "pauseAgent",
    description:
      "Freeze the agent's sandbox container. With scope subtree, freeze every descendant too, parents first. Undo with resumeAgent.",
  },
  "POST /agents/{agentId}/resume": {
    operationId: "resumeAgent",
    description:
      "Unfreeze a paused agent's sandbox. With scope subtree, unfreeze every paused descendant too, children first.",
  },
  "POST /agents/{agentId}/stop": {
    operationId: "stopAgent",
    description:
      "Abort the agent's turn and close its sandbox. With scope subtree, stop every descendant too, leaves first. A finished agent keeps its outcome.",
  },
  "GET /agents/{agentId}/await": {
    operationId: "awaitAgentQuiescent",
    description:
      "Hold the request until the agent's subtree has no work left, or until wait seconds pass. Use it instead of polling.",
  },
  "POST /runs/{runId}/await": {
    operationId: "awaitRun",
    description:
      "Wait on a set of agents with a waitFor mode (all, any, or k of n), or on a subtree, without spawning anything.",
  },
  "POST /agents/{agentId}/notify-on": {
    operationId: "subscribeAgentNotifications",
    description:
      "Tell this agent when each listed agent finishes. Notices go into the agent's inbox and are delivered between turns.",
  },
  "GET /agents/{agentId}/inbox": {
    operationId: "getAgentInbox",
    description: "List an agent's pending and delivered notifications.",
  },
  "POST /agents/{agentId}/inbox/deliver": {
    operationId: "deliverAgentInbox",
    description:
      "Deliver pending notifications now. If the agent is idle, this starts a new turn. The response says how each was delivered.",
  },
  "GET /agents/{agentId}/memory": {
    operationId: "listAgentMemory",
    description:
      "List an agent's working-memory entries in key order, one page at a time. Pass nextAfter from the last page as after to continue.",
  },
  "GET /agents/{agentId}/memory/{key}": {
    operationId: "getAgentMemoryValue",
    description: "Read one working-memory value by key. Returns 404 if the key is not set.",
  },
  "PUT /agents/{agentId}/memory/{key}": {
    operationId: "setAgentMemoryValue",
    description: "Write one working-memory value. The value can be any JSON up to 64 KiB.",
  },
  "DELETE /agents/{agentId}/memory/{key}": {
    operationId: "deleteAgentMemoryValue",
    description: "Delete one working-memory key. The call succeeds if the key was never set.",
  },
  "POST /agents/{agentId}/facts": {
    operationId: "addAgentFact",
    description:
      "Store a fact in the agent's semantic memory. Needs an embeddings endpoint configured on this alineod.",
  },
  "GET /agents/{agentId}/facts": {
    operationId: "recallAgentFacts",
    description:
      "Find facts by meaning with ?query=, or list every fact newest-first without it. Use topK with a query and limit without one.",
  },
  "POST /agents/{agentId}/compactions": {
    operationId: "compactAgentFacts",
    description:
      "Remove old or excess facts now. Age-based removal runs first, then the count cap. Returns what was removed.",
  },
  "GET /agents/{agentId}/transcript": {
    operationId: "getAgentTranscript",
    description:
      "Return what the agent said and did, one entry per finished turn: messages, tool calls, and errors. Pass full=1 for untruncated text and the model's thinking.",
  },
  "GET /agents/{agentId}/result": {
    operationId: "getAgentResult",
    description:
      "Resolve an agent's result. Returns 200 when settled and 202 while pending. Pass wait to long-poll for up to that many seconds.",
  },
};

const seen = new Set<string>();
for (const [path, item] of Object.entries(openapi.paths)) {
  for (const [method, op] of Object.entries(item)) {
    const key = `${method.toUpperCase()} ${path}`;
    const doc = OPERATIONS[key];
    if (!doc) throw new Error(`emit-spec: no operationId/description for ${key}`);
    if (seen.has(doc.operationId))
      throw new Error(`emit-spec: duplicate operationId ${doc.operationId}`);
    seen.add(doc.operationId);
    // Keep any longer note already written on the operation; the new text leads.
    const prior = (op as { description?: string }).description;
    Object.assign(op, {
      operationId: doc.operationId,
      description: prior ? `${doc.description} ${prior}` : doc.description,
    });
  }
}
for (const key of Object.keys(OPERATIONS)) {
  const [method, path] = key.split(" ");
  if (!(openapi.paths as Record<string, Record<string, unknown>>)[path]?.[method.toLowerCase()]) {
    throw new Error(`emit-spec: OPERATIONS has ${key} but the spec has no such operation`);
  }
}

writeFileSync(join(OUT_DIR, "openapi.json"), JSON.stringify(openapi, null, 2) + "\n");
writeFileSync(
  join(OUT_DIR, "events.schema.json"),
  JSON.stringify(json(AlineodEvent), null, 2) + "\n",
);

console.log(`wrote ${join(OUT_DIR, "openapi.json")}`);
console.log(`wrote ${join(OUT_DIR, "events.schema.json")}`);
