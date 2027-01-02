/**
 * alineod's wire contract, as Zod.
 *
 * Here rather than inside `apps/alineod` because three things need it and only one of them
 * is the daemon: alineod's own route validators, the emitted `apps/alineod/spec/openapi.json`,
 * and `alineo-mcp`, which talks to alineod over HTTP like any other client.
 *
 * `alineo-mcp` used to mirror eleven of these shapes by hand, documented as deliberate —
 * "typed against the wire contract, not against alineod's internal Zod schemas". That was a
 * fair objection while the schemas were an app's internals. It stops being one now the
 * contract is a published package, which is the whole reason this file moved.
 *
 * Types and Zod only. The routes, the projections and the engine stay in `apps/alineod`.
 */
import { z } from "zod";
import { allEvents } from "./define";
// Side-effect import: `allEvents()` is empty until the definitions have loaded, and an empty
// registry silently derives an empty event union rather than failing. This entry point is a
// separate bundle, so it has to load them itself.
import "./events";
import { AgentSpecSchema } from "./agent-spec";

/** The real spec, not a re-model. See `agent-spec.ts`. */
export const AgentSpec = AgentSpecSchema;

export const BudgetOverride = z
  .object({
    spawnDepth: z.number().int().nonnegative().optional(),
    maxAgents: z.number().int().nonnegative().optional(),
  })
  .describe("Overrides the spec's own spawnDepth / maxAgents (flag-beats-config).");

// ── POST /runs ────────────────────────────────────────────────────────────────

export const CloseWhen = z
  .enum(["explicit", "quiescent"])
  .describe(
    '"explicit" (default): the run stays open until a client deletes it. "quiescent": the ' +
      "run closes itself the moment every agent in it is terminal and has nothing left to " +
      "deliver.",
  );
export type CloseWhen = z.infer<typeof CloseWhen>;

export const CreateRunBody = z.object({
  spec: AgentSpec,
  prompt: z.string().optional().describe("If set, drive one turn on the root agent after load."),
  useActiveRsiPrompt: z
    .boolean()
    .optional()
    .describe("Local operator only. Prepend the named spec's active RSI prompt to the first task."),
  budget: BudgetOverride.optional(),
  closeWhen: CloseWhen.default("explicit"),
  allowSharedSandbox: z
    .boolean()
    .optional()
    .describe(
      'Let agents of this run spawn children with sandbox: "parent". Such agents have no isolation from each other.',
    ),
});
export type CreateRunBody = z.infer<typeof CreateRunBody>;

export const CreateRunResponse = z.object({
  runId: z.string(),
  rootAgentId: z.string(),
  state: z
    .string()
    .describe(
      'Always "provisioning" at return time (the route is async) — poll for the real state.',
    ),
});

export const RunSummary = z.object({
  runId: z.string(),
  rootAgentId: z.string().nullable(),
  state: z.enum(["open", "closed"]),
  closeWhen: z.enum(["explicit", "quiescent"]),
  createdAt: z.number().nullable().describe("Epoch ms the root agent was created."),
  actor: z
    .string()
    .nullable()
    .describe(
      "Who started the run, as the deployer's authenticate function named them. Null with no authentication, or when it names no actor.",
    ),
});

export const HealthResponse = z.object({
  ok: z.literal(true),
  version: z.string().describe("alineod's version, from apps/alineod/package.json."),
  commit: z
    .string()
    .nullable()
    .describe(
      "The git commit the image was built from (its `sha-<commit>` tag). Null when alineod runs from source.",
    ),
});

export const ListRunsResponse = z.object({
  runs: z.array(RunSummary).describe("Newest first."),
});

// ── waits (spawn-time waitFor, POST /runs/:runId/await) ─────────────────────────

export const WaitMode = z
  .enum(["settled", "all", "any", "quorum"])
  .describe(
    "settled: every agent terminal, any outcome · all: every agent succeeded · any: the first to settle · quorum: k successes.",
  );

export const WaitForSpec = z.object({
  agents: z.array(z.string()).min(1),
  mode: WaitMode.optional(),
  k: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("quorum: how many successes are needed (default: all)."),
  onDepFailure: z
    .enum(["fail", "proceed"])
    .optional()
    .describe(
      "all / quorum: what a failed dependency (or an unreachable quorum) does. Default fail.",
    ),
  deadlineSec: z.number().positive().optional(),
  onDeadline: z
    .enum(["proceed", "fail"])
    .optional()
    .describe(
      "At the deadline: proceed with whatever settled (partial), or fail. Default proceed.",
    ),
});

export const RunAwaitBody = z
  .object({
    agents: z.array(z.string()).min(1).optional(),
    subtree: z
      .string()
      .optional()
      .describe("Wait for this agent's subtree to become quiescent instead."),
    mode: WaitMode.optional(),
    k: z.number().int().positive().optional(),
    onDepFailure: z.enum(["fail", "proceed"]).optional(),
    wait: z
      .number()
      .min(0)
      .optional()
      .describe("Seconds to hold the request (capped server-side)."),
  })
  .refine((b) => (b.agents ? !b.subtree : !!b.subtree), {
    message: "give exactly one of agents or subtree",
  });

export const RunAwaitResponse = z.object({
  outcome: z.enum(["satisfied", "partial", "depfail", "pending"]),
  selected: z.array(z.string()),
  settled: z.array(z.object({ agentId: z.string(), outcome: z.string().nullable() })),
  pending: z.array(z.string()),
});

export const QuiescenceView = z.object({
  rootAgentId: z.string(),
  quiescent: z
    .boolean()
    .describe(
      "Every member terminal and none still being spawned. Paused members count as not quiescent.",
    ),
  asOf: z.number(),
  members: z.array(
    z.object({
      agentId: z.string(),
      state: z.string(),
      outcome: z.string().nullable(),
      resultRef: z.string().nullable(),
    }),
  ),
  blockedOnPaused: z.array(z.string()),
});

// ── POST /runs/:runId/agents ──────────────────────────────────────────────────

export const SpawnAgentBody = z.object({
  spec: AgentSpec,
  parentAgentId: z.string(),
  sandbox: z
    .enum(["own", "parent"])
    .optional()
    .describe(
      '"own" (default): the child gets its own sandbox, a copy of the parent\'s. "parent": it runs in the parent\'s sandbox, with the same files, network rules and credentials. Needs allowSharedSandbox on the run and both loops in alineod.',
    ),
  waitFor: z
    .union([z.array(z.string()), WaitForSpec])
    .optional()
    .describe(
      'Hold the spawn until the named agents resolve (hold-then-spawn, D-c). A plain array means mode "settled": every agent terminal, any outcome.',
    ),
  prompt: z.string().optional(),
  notifyOn: z
    .array(z.string())
    .optional()
    .describe(
      "Tell this child when each named agent finishes, without blocking it (per-agent inbox): steered in if it's running, held while paused, prepended to its next prompt if idle.",
    ),
  budget: BudgetOverride.optional(),
  idempotencyKey: z
    .string()
    .optional()
    .describe(
      "D-f: a retried POST with the same key returns the original spawn instead of creating a second child.",
    ),
});
export type SpawnAgentBody = z.infer<typeof SpawnAgentBody>;

export const SpawnAgentResponse = z.object({
  agentId: z.string(),
  state: z
    .string()
    .describe('"spawning" if waitFor is set, else "provisioning" — poll for the real state.'),
});

// ── agent / tree views ───────────────────────────────────────────────────────

export const AgentView = z.object({
  agentId: z.string(),
  runId: z.string(),
  parentAgentId: z.string().nullable(),
  depth: z.number().int(),
  spawnIndex: z.number().int(),
  state: z.string(),
  specName: z.string(),
  sandboxId: z.string().nullable(),
  provider: z
    .string()
    .nullable()
    .describe(
      "The sandbox provider that owns sandboxId, or null before the agent has a sandbox. " +
        "Absent in the ledger means OpenSandbox.",
    ),
  createdAt: z.number(),
  endedAt: z.number().nullable(),
  outcome: z.string().nullable(),
  pausedBy: z
    .string()
    .nullable()
    .describe(
      'While paused: "operator" (it was the target) or "cascade" (a subtree pause reached it).',
    ),
  spawnBudget: z
    .number()
    .nullable()
    .describe("How many more levels this agent may nest below it. Null: no limit."),
  maxAgentsBudget: z
    .number()
    .nullable()
    .describe("How many agents this agent may have below it in total. Null: no limit."),
  permissions: z
    .unknown()
    .describe(
      "The permission policy the agent runs under, as recorded: a mode, or a policy with its `inherited` layers. Null when it has none.",
    ),
});
export type AgentView = z.infer<typeof AgentView>;

// ── model usage ──────────────────────────────────────────────────────────────

export const UsageView = z.object({
  costUsd: z.number().describe("Model cost so far, as the harnesses report it."),
  tokens: z.number().int(),
  agents: z
    .array(z.object({ agentId: z.string(), costUsd: z.number(), tokens: z.number().int() }))
    .describe("Only agents whose harness reported usage when a turn ended."),
});
export type UsageView = z.infer<typeof UsageView>;

export const TreeView = z.object({
  runId: z.string(),
  rootAgentId: z.string().nullable(),
  agents: z.array(AgentView),
  asOf: z.number().describe("Highest ledger seq reflected in this projection."),
  closeWhen: CloseWhen,
  state: z
    .enum(["open", "closed"])
    .describe(
      '"closed": a client deleted it, or it reached quiescence under closeWhen: "quiescent".',
    ),
  actor: z.string().nullable().describe("Who started the run. See `RunSummary.actor`."),
  usage: UsageView.describe(
    "Model cost and tokens of the run's agents, from each agent's last ended turn.",
  ),
});

export const AgentDetail = AgentView.extend({
  sessionStats: z.unknown().optional(),
});

// ── POST /agents/:id/{pause,resume} ─────────────────────────────────────────

export const ControlScopeBody = z
  .object({
    scope: z
      .enum(["agent", "subtree"])
      .default("agent")
      .describe(
        '"agent" (default): the named agent only. "subtree": the agent and every descendant — pause parents-first, resume children-first.',
      ),
    idempotencyKey: z
      .string()
      .optional()
      .describe(
        "A retried request with the same key returns the original response instead of acting " +
          'twice. scope: "agent" only — a subtree op does not support per-request idempotency.',
      ),
  })
  .default({ scope: "agent" });

export const SubtreeOpResult = z
  .object({
    asOf: z.number().describe("Highest ledger seq when the subtree's membership was resolved."),
    results: z.array(
      z.object({
        agentId: z.string(),
        outcome: z.enum(["applied", "skipped", "failed"]),
        reason: z.string().optional(),
      }),
    ),
  })
  .describe("Best-effort, per member: one member failing doesn't undo or block the rest.");
export type SubtreeOpResult = z.infer<typeof SubtreeOpResult>;

// ── notifications (POST /agents/:id/notify-on, GET /agents/:id/inbox) ───────────

export const NotifyOnBody = z.object({
  agents: z.array(z.string()).min(1),
  wake: z
    .boolean()
    .optional()
    .describe(
      "If the subscriber is idle when a notification arrives, start a turn with it instead of queueing it.",
    ),
});

// ── POST /agents/:id/stop ────────────────────────────────────────────────────

export const StopAgentBody = z
  .object({
    mode: z.enum(["abort", "drain"]).default("abort"),
    scope: z
      .enum(["agent", "subtree"])
      .default("agent")
      .describe(
        '"subtree": the agent and every descendant, leaves first, with one result per member.',
      ),
    idempotencyKey: z
      .string()
      .optional()
      .describe(
        "A retried request with the same key returns the original response instead of acting " +
          'twice. scope: "agent" only — a subtree op does not support per-request idempotency.',
      ),
  })
  .default({ mode: "abort", scope: "agent" });

// ── POST /agents/:id/prompt ──────────────────────────────────────────────────

export const PromptBody = z.object({ text: z.string().min(1) });

// ── POST /agents/:id/permission ──────────────────────────────────────────────

export const PermissionBody = z.object({
  requestId: z
    .string()
    .min(1)
    .describe("The `requestId` of a `permission.requested` event from this agent."),
  decision: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("once") }),
    z.object({ kind: z.literal("always") }),
    z.object({ kind: z.literal("reject"), feedback: z.string().optional() }),
  ]),
});
export type PermissionBody = z.infer<typeof PermissionBody>;

// ── POST /agents/:id/steer ───────────────────────────────────────────────────

export const SteerBody = z
  .object({
    message: z.string().min(1),
    scope: z
      .enum(["agent", "subtree"])
      .default("agent")
      .describe(
        '"subtree": deliver ONE message to this agent — your text plus a roster of its direct children — so it re-plans and redirects each child itself. Never a broadcast.',
      ),
    idempotencyKey: z
      .string()
      .optional()
      .describe(
        "A retried delivery with the same key is not delivered twice, and returns the same " +
          'acknowledgement. scope: "agent" only — a subtree steer does not support ' +
          "per-request idempotency.",
      ),
  })
  .describe("Injected into the agent's current turn (research/swarm-control.md §8).");

export const SubtreeSteerResponse = z.object({
  deliveredAs: z
    .enum(["steer", "turn", "queued"])
    .describe(
      "steer: into its running turn · turn: a new turn (it was idle) · queued: it's paused; delivered on resume",
    ),
  roster: z.array(
    z.object({
      agentId: z.string(),
      sandboxId: z.string().nullable(),
      specName: z.string(),
      state: z.string(),
      outcome: z.string().nullable(),
    }),
  ),
});

// ── GET /agents/:id/result ───────────────────────────────────────────────────

export const ResultResponse = z.object({
  agentId: z.string(),
  state: z.enum(["pending", "settled"]),
  outcome: z.string().nullable(),
  resultRef: z.string().nullable(),
  result: z.string().nullable().describe("The result text, inline."),
});

// ── /agents/:id/memory, /facts, /compactions ─────────────────────────────────

/** Bounds enforced at the wire, so one request can't park an unbounded blob in the store. */
export const MEMORY_KEY_MAX_CHARS = 256;
export const MEMORY_VALUE_MAX_BYTES = 64 * 1024;
export const FACT_CONTENT_MAX_CHARS = 8 * 1024;

const ResourceRefView = z.object({
  resourceId: z.string(),
  teamId: z.string().optional(),
});

export const MemoryView = z.object({
  agentId: z.string(),
  resourceRef: ResourceRefView.describe(
    "The scope every memory call below is keyed by: the agent spec's `resourceId` (default: its " +
      "`name`) and `teamId`. Memory outlives the sandbox, so it stays readable after the agent ends.",
  ),
  semantic: z.boolean().describe("Whether semantic memory (facts) is configured on this alineod."),
  working: z
    .record(z.string(), z.unknown())
    .describe("One page of entries, in sorted key order. See `nextAfter`."),
  nextAfter: z
    .string()
    .optional()
    .describe("Present when more keys follow: pass it as `?after=` to read the next page."),
});

export const MemoryValueBody = z.object({
  // One `superRefine`, so the (potentially 64 KiB) value is serialized once for both checks.
  value: z.unknown().superRefine((v, ctx) => {
    if (v === undefined) {
      ctx.addIssue({ code: "custom", message: "value is required" });
      return;
    }
    let json: string | undefined;
    try {
      json = JSON.stringify(v);
    } catch {
      json = undefined;
    }
    if (json === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "value must be JSON-serializable",
      });
    } else if (new TextEncoder().encode(json).byteLength > MEMORY_VALUE_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `value must be at most ${MEMORY_VALUE_MAX_BYTES} bytes as JSON`,
      });
    }
  }),
});

export const MemoryValueResponse = z.object({
  key: z.string(),
  value: z.unknown(),
});

export const AddFactBody = z.object({
  content: z.string().min(1).max(FACT_CONTENT_MAX_CHARS),
  sourceRef: z
    .object({
      sandboxId: z.string().min(1),
      entryIndex: z.number().int().nonnegative(),
    })
    .optional()
    .describe(
      "Ties the fact to the ledger entry it came from. Only a fact with a `sourceRef` is " +
        "`verified` — that flag is computed, never caller-set.",
    ),
});

export const FactView = z.object({
  id: z.string().optional(),
  content: z.string(),
  sourceRef: z.object({ sandboxId: z.string(), entryIndex: z.number().int() }).optional(),
  verified: z.boolean().optional(),
  rememberedAt: z
    .number()
    .optional()
    .describe(
      "Epoch ms the fact was remembered. The shipped providers set it on every fact they " +
        "return, recall and listing alike; optional only because the contract doesn't promise " +
        "it of every possible provider.",
    ),
});

export const FactsResponse = z.object({
  agentId: z.string(),
  query: z.string().nullable().describe("Echo of `?query=`; null when listing every fact."),
  facts: z.array(FactView),
});

export const CompactionBody = z
  .object({
    maxFacts: z.number().int().positive().optional(),
    maxAgeMs: z.number().int().positive().optional(),
  })
  .describe("Both optional and combinable; neither set removes nothing.");

export const CompactionResultView = z.object({
  removed: z.number().int(),
  remaining: z.number().int(),
  summarized: z.number().int(),
});

// ── GET /agents/:id/transcript ───────────────────────────────────────────────

export const TranscriptMessage = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), text: z.string() }),
  z.object({
    role: z.literal("assistant"),
    text: z.string(),
    toolCalls: z.array(z.object({ name: z.string(), arguments: z.unknown() })),
    stopReason: z.string().nullable(),
    errorMessage: z.string().nullable(),
    thinking: z.string().optional().describe("Only with `?full=1`."),
  }),
  z.object({
    role: z.literal("tool"),
    toolName: z.string(),
    text: z.string(),
    isError: z.boolean(),
  }),
]);

export const TranscriptResponse = z.object({
  agentId: z.string(),
  turns: z.array(
    z.object({
      seq: z.number().int().describe("Ledger seq of the turn's `agent_end`."),
      ts: z.number().int().describe("Epoch ms."),
      messages: z.array(TranscriptMessage),
    }),
  ),
});

// ── the message board: /board (agents) and /runs/:runId/board (operator) ─────

export const BOARD_TEXT_MAX_CHARS = 4_000;
export const BOARD_MENTIONS_MAX = 20;
export const BOARD_PAGE_MAX = 100;
export const BOARD_WAIT_MAX_SECONDS = 60;
export const BOARD_REFS_MAX = 32;
/** The most posts one search returns, whatever the run's size, so a read stays bounded. */
export const BOARD_SEARCH_MAX = 8;

export const POST_KINDS = ["note", "finding", "failed", "result", "question"] as const;
export const PostKind = z
  .enum(POST_KINDS)
  .describe(
    "`note`: anything. `finding`: something found that others can use. `failed`: an approach " +
      "that did not work, so nobody repeats it. `result`: a finished task's result. " +
      "`question`: anyone may answer.",
  );
export type PostKind = z.infer<typeof PostKind>;

const boardPostFields = {
  text: z.string().min(1).max(BOARD_TEXT_MAX_CHARS),
  channel: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "lowercase letters, digits, - and _, at most 64")
    .default("general"),
  replyTo: z.number().int().positive().optional().describe("The id of the post this answers."),
  idempotencyKey: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Posting again with the same key returns the first post instead of adding one."),
  kind: PostKind.default("note"),
  refs: z
    .array(z.number().int().positive())
    .max(BOARD_REFS_MAX)
    .default([])
    .describe("Earlier posts this one builds on. Each citation raises that post in search."),
};

export const BoardPostBody = z.object({
  ...boardPostFields,
  mentions: z
    .array(z.string().min(1))
    .max(BOARD_MENTIONS_MAX)
    .default([])
    .describe("Agent ids to tell about this post. Nobody else is told."),
});
export type BoardPostBody = z.infer<typeof BoardPostBody>;

export const OperatorBoardPostBody = z.object({
  ...boardPostFields,
  mentions: z
    .union([z.literal("all"), z.array(z.string().min(1)).max(500)])
    .default([])
    .describe('Agent ids to tell about this post, or `"all"` for every open agent in the run.'),
  wake: z
    .boolean()
    .default(false)
    .describe("Start a turn on a named agent that is idle, instead of waiting for its next one."),
});
export type OperatorBoardPostBody = z.infer<typeof OperatorBoardPostBody>;

export const BoardPost = z.object({
  id: z.number().int().describe("The ledger seq of the post."),
  agentId: z.string().nullable().describe("The author, or null for an operator."),
  channel: z.string(),
  text: z.string(),
  truncated: z
    .boolean()
    .describe("True when `text` is a preview. Read the post by id for all of it."),
  replyTo: z.number().int().nullable(),
  mentions: z.array(z.string()),
  createdAt: z.number().int().describe("Epoch ms."),
  kind: PostKind,
  refs: z.array(z.number().int()),
  citedBy: z.number().int().describe("How many later posts cite this one."),
  score: z
    .number()
    .optional()
    .describe(
      `Only on a search (\`q\`): citation weight + relevance. Best first, at most ${BOARD_SEARCH_MAX}.`,
    ),
});
export type BoardPost = z.infer<typeof BoardPost>;

export const BoardPostResponse = z.object({
  post: BoardPost,
  duplicate: z.boolean().describe("True when the idempotency key had already been used."),
});

export const BoardPage = z.object({
  posts: z.array(BoardPost).describe("Oldest first."),
  next: z.number().int().describe("Pass as `after` to read what comes next."),
  hasMore: z.boolean(),
});
export type BoardPage = z.infer<typeof BoardPage>;

export const BoardAgentsResponse = z.object({
  agents: z.array(
    z.object({
      agentId: z.string(),
      parentAgentId: z.string().nullable(),
      specName: z.string(),
      state: z.string(),
      /** Set on the caller's own entry, on the agent API. */
      you: z.boolean().optional(),
    }),
  ),
});

// ── the task queue: /tasks (agents) and /runs/:runId/tasks (operator) ────────

export const TASK_TITLE_MAX_CHARS = 200;
export const TASK_DETAIL_MAX_CHARS = 4_000;
/**
 * A completed task's summary is also posted as its `result` post, as
 * `Task <id> completed: <title>` and the summary, so it must fit in `BOARD_TEXT_MAX_CHARS` with
 * the longest title. In a live run, summaries of 8 findings were over 800 characters: 800 made
 * `complete` fail, and the worker kept the task.
 */
export const TASK_SUMMARY_MAX_CHARS = 3_500;
export const TASK_BLOCKED_BY_MAX = 20;
export const TASK_PAGE_MAX = 200;
export const TASK_WAIT_MAX_SECONDS = 60;

export const TASK_STATES = ["open", "claimed", "completed", "failed"] as const;
export const TaskState = z.enum(TASK_STATES);
export type TaskState = z.infer<typeof TaskState>;

export const AddTaskBody = z.object({
  title: z.string().min(1).max(TASK_TITLE_MAX_CHARS),
  detail: z.string().max(TASK_DETAIL_MAX_CHARS).default(""),
  parent: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Split from this task. Only the task's owner, or an operator, may add under it."),
  blockedBy: z
    .array(z.number().int().positive())
    .max(TASK_BLOCKED_BY_MAX)
    .default([])
    .describe("Tasks that must be completed before this one can be claimed."),
  idempotencyKey: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Adding again with the same key returns the first task instead of adding one."),
});
export type AddTaskBody = z.infer<typeof AddTaskBody>;

export const CompleteTaskBody = z.object({
  summary: z
    .string()
    .min(1)
    .max(TASK_SUMMARY_MAX_CHARS)
    .describe("What was done, short. It is posted on the board as a `result` post."),
});
export type CompleteTaskBody = z.infer<typeof CompleteTaskBody>;

export const FailTaskBody = z.object({
  reason: z
    .string()
    .min(1)
    .max(TASK_SUMMARY_MAX_CHARS)
    .describe("Why it did not work. It is posted on the board as a `failed` post."),
});
export type FailTaskBody = z.infer<typeof FailTaskBody>;

export const TaskView = z.object({
  id: z.number().int().describe("The ledger seq of the task's `task.added` event."),
  runId: z.string(),
  title: z.string(),
  detail: z.string(),
  parent: z.number().int().nullable(),
  blockedBy: z.array(z.number().int()),
  state: TaskState,
  owner: z.string().nullable().describe("The agent that holds it, or that completed or failed it."),
  author: z.string().nullable().describe("Who added it, or null for an operator."),
  summary: z.string().nullable().describe("The completion summary or the failure reason."),
  resultPost: z.number().int().nullable(),
  ready: z.boolean().describe("Open, and every task it is blocked by is completed."),
  children: z.number().int().describe("How many tasks were split from this one."),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type TaskView = z.infer<typeof TaskView>;

export const TaskResponse = z.object({
  task: TaskView,
  duplicate: z
    .boolean()
    .optional()
    .describe("True when the idempotency key had already been used."),
});

export const TaskPage = z.object({
  tasks: z.array(TaskView).describe("Oldest first."),
  counts: z.record(TaskState, z.number().int()).describe("Every task of the run, by state."),
});
export type TaskPage = z.infer<typeof TaskPage>;

export const ClaimTaskResponse = z.object({
  task: TaskView.nullable().describe(
    "The task now held by the caller, or null when none is ready.",
  ),
});

// ── triggers ─────────────────────────────────────────────────────────────────

/** The longest prompt a trigger may give its run, after a payload is filled in. */
export const TRIGGER_PROMPT_MAX_BYTES = 64 * 1024;
/** The largest webhook body alineod reads. */
export const TRIGGER_WEBHOOK_BODY_MAX_BYTES = 1024 * 1024;
/** The shortest `everyMs` a schedule may have. */
export const TRIGGER_EVERY_MIN_MS = 60_000;

const Scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
/** Field path (dots for nesting) to the exact value it must have. Equality only. */
const Where = z
  .record(z.string().min(1).max(200), Scalar)
  .refine((w) => Object.keys(w).length <= 20, "at most 20 fields");

export const ScheduleSource = z
  .object({
    kind: z.literal("schedule"),
    cron: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        'Five fields: minute hour day-of-month month day-of-week, for example "0 9 * * 1-5".',
      ),
    everyMs: z
      .number()
      .int()
      .min(TRIGGER_EVERY_MIN_MS)
      .optional()
      .describe("Fire every this many milliseconds instead of on a cron expression."),
    timezone: z
      .string()
      .min(1)
      .max(100)
      .default("UTC")
      .describe('An IANA zone, for example "Europe/Berlin". The cron fields are read in it.'),
  })
  .refine((s) => (s.cron === undefined) !== (s.everyMs === undefined), {
    message: "give exactly one of cron and everyMs",
  });

export const WebhookSource = z.object({
  kind: z.literal("webhook"),
  hmac: z
    .object({
      secretEnv: z
        .string()
        .regex(/^[A-Z_][A-Z0-9_]*$/)
        .describe(
          "The alineod environment variable that holds the signing secret. Read per request.",
        ),
      scheme: z
        .enum(["github", "standard"])
        .describe(
          '"github": X-Hub-Signature-256 over the body. "standard": Standard Webhooks ' +
            "(webhook-id, webhook-timestamp, webhook-signature), with a 300 s replay window.",
        ),
    })
    .optional()
    .describe("Require a signature as well as the secret URL."),
  filter: Where.optional().describe("Fire only for a JSON body whose fields have these values."),
});

export const EventSource = z.object({
  kind: z.literal("event"),
  events: z
    .array(z.string().regex(/^[a-z]+\.[a-z_]+$/))
    .min(1)
    .max(20)
    .describe('Event types to fire on, for example ["run.closed"].'),
  triggerId: z
    .string()
    .optional()
    .describe("Only events of runs that this trigger started, or of this trigger itself."),
  where: Where.optional().describe("Only events whose payload fields have these values."),
});

export const TriggerSource = z.union([ScheduleSource, WebhookSource, EventSource]);

export const TriggerAction = z.object({
  spec: AgentSpec,
  prompt: z
    .string()
    .max(TRIGGER_PROMPT_MAX_BYTES)
    .optional()
    .describe(
      "The root agent's first prompt. {{payload}} is replaced with the webhook body, the " +
        "source event or the test payload, fenced as untrusted. {{scheduledFor}} and {{fireId}} " +
        "are replaced too. A payload with no {{payload}} in the prompt is added at the end.",
    ),
  budget: BudgetOverride.optional(),
});

export const TriggerPolicy = z.object({
  maxActiveRuns: z
    .number()
    .int()
    .min(1)
    .max(100)
    .describe("Runs of this trigger open at once. Required: there is no default."),
  maxRunsPerDay: z
    .number()
    .int()
    .min(1)
    .max(10_000)
    .describe("Runs started in any 24 hours. Required: there is no default."),
  overlap: z
    .enum(["skip", "queue"])
    .default("skip")
    .describe('At maxActiveRuns: "skip" the occurrence, or "queue" one (the newest wins).'),
  maxLatenessMs: z
    .number()
    .int()
    .min(0)
    .max(7 * 24 * 3_600_000)
    .default(300_000)
    .describe(
      "A schedule occurrence missed while alineod was down fires only if this late at most.",
    ),
  maxFiresPerMinute: z
    .number()
    .int()
    .min(1)
    .max(600)
    .default(30)
    .describe("Webhook and event sources: fires per minute, then refused."),
  allowHolds: z
    .boolean()
    .default(false)
    .describe(
      "Allow a spec that waits for a person (an egress approval hold, ask permissions, " +
        'onFailure "ask" or "retry"). Off by default: nobody watches a triggered run.',
    ),
  maxCostUsdPerDay: z
    .number()
    .positive()
    .max(100_000)
    .optional()
    .describe(
      "Model cost, in US dollars, of the runs this trigger started in any 24 hours, then every " +
        "source is refused, manual fires too. The cost is what each harness reports. A run " +
        "that is open when the cap is reached runs to its end.",
    ),
});

export const CreateTriggerBody = z.object({
  name: z.string().min(1).max(100),
  source: TriggerSource,
  action: TriggerAction,
  policy: TriggerPolicy,
  paused: z
    .boolean()
    .optional()
    .describe("Start paused. Default: true for a webhook or event source, false for a schedule."),
});
export type CreateTriggerBody = z.infer<typeof CreateTriggerBody>;

export const FireTriggerBody = z
  .object({
    payload: z.unknown().optional().describe("A test payload, filled in as {{payload}}."),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .default({});
export type FireTriggerBody = z.infer<typeof FireTriggerBody>;

export const TriggerFireView = z.object({
  fireId: z.string(),
  source: z.string(),
  status: z.enum(["fired", "queued", "skipped"]),
  reason: z.string().nullable(),
  runId: z.string().nullable(),
  scheduledFor: z.number().nullable(),
  at: z.number(),
  /** The root agent's outcome, once the run closed. */
  outcome: z.string().nullable(),
});
export type TriggerFireView = z.infer<typeof TriggerFireView>;

export const TriggerView = z.object({
  triggerId: z.string(),
  name: z.string(),
  state: z.enum(["active", "paused"]),
  pausedReason: z.string().nullable(),
  source: z.record(z.string(), z.unknown()),
  specName: z.string(),
  harness: z
    .string()
    .describe("The harness of the spec the trigger starts, such as `claude-code`."),
  model: z.string().describe("The model id of the spec the trigger starts."),
  prompt: z.string().nullable(),
  policy: TriggerPolicy,
  nextFireAt: z.number().nullable(),
  openRuns: z.number().int(),
  queued: z.boolean(),
  costUsd24h: z
    .number()
    .describe("Model cost of the runs this trigger started in the last 24 hours, in US dollars."),
  createdAt: z.number(),
  actor: z.string().nullable(),
  fires: z.array(TriggerFireView).optional(),
});
export type TriggerView = z.infer<typeof TriggerView>;

export const CreateTriggerResponse = TriggerView.extend({
  webhookPath: z
    .string()
    .optional()
    .describe("Webhook source: POST here. The path holds the key. It is shown only once."),
  warnings: z
    .array(z.string())
    .optional()
    .describe("What was stored but will not work as the definition suggests."),
});

export const ListTriggersResponse = z.object({ triggers: z.array(TriggerView) });

export const FireTriggerResponse = z.object({
  fired: z.boolean(),
  status: z.enum(["fired", "queued", "skipped", "duplicate", "ignored"]),
  fireId: z.string().optional(),
  runId: z.string().optional(),
  reason: z.string().optional(),
  detail: z.string().optional(),
});
export type FireTriggerResponse = z.infer<typeof FireTriggerResponse>;

// ── the event union (research/daemon.md §7) ─────────────────────────────────
//
// Derived from `@alineo-labs/schema`'s definitions rather than restated here. It used to be a
// second hand-maintained copy of the same sixteen events, and nothing checked that the two
// agreed — which is the duplication the schema package exists to end.
//
// Its only consumer is `scripts/emit-spec.ts`, so this is what puts alineod's events into
// `apps/alineod/spec/events.schema.json`: a definition added to the schema shows up in the spec without
// anyone touching this file.
//
// Forwarded harness events (`tool.started`, `message.updated`, …) ride the same SSE stream
// tagged with `agentId`. They are defined in the schema too, under their own subjects, and
// are deliberately not in this union — it describes alineod's own agent-lifecycle events.

const ALINEOD_SUBJECTS = [
  "run",
  "agent",
  "handle",
  "wait",
  "inbox",
  "notify",
  "budget",
  "board",
  "trigger",
  "rsi",
  "task",
];

/**
 * Every control-plane definition, as `{ event: "<type>", ...data }`.
 *
 * `definition.schema` is typed `z.ZodType` because a definition may hold any schema; every
 * event's is in fact an object, and `.extend()` needs that. Narrowed with `instanceof` rather
 * than an assertion, so a definition that ever stops being an object schema fails here loudly
 * instead of at parse time.
 */
function alineodEventMembers(): z.ZodObject[] {
  const members: z.ZodObject[] = [];
  for (const definition of allEvents()) {
    if (!ALINEOD_SUBJECTS.includes(definition.type.split(".")[0]!)) continue;
    if (!(definition.schema instanceof z.ZodObject)) {
      throw new Error(
        `Event "${definition.type}" is not defined with an object schema, so it cannot carry ` +
          `the "event" discriminator this union is built on.`,
      );
    }
    members.push(definition.schema.extend({ event: z.literal(definition.type) }));
  }
  if (members.length === 0) {
    // The registry is filled by import side effects, and an empty one derives an empty union
    // rather than failing — which once emptied `apps/alineod/spec/events.schema.json` silently.
    throw new Error(
      "No alineod event definitions are registered. Did this module load without ./events?",
    );
  }
  return members;
}

const [firstMember, ...restMembers] = alineodEventMembers();

export const AlineodEvent = z.discriminatedUnion("event", [firstMember!, ...restMembers]);
export type AlineodEvent = z.infer<typeof AlineodEvent>;
