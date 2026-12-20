/**
 * Swarm control-plane events — the run tree, its budgets, and how agents coordinate.
 *
 * Every one of these is durable. alineod's projections are rebuilt by folding them
 * (`state/projection.ts`'s `rebuild()`), so an event that is not written is state that does
 * not survive a restart — which is the whole basis of the daemon's crash-only design.
 *
 * Namespaced by subject rather than by the daemon that emits them: a user reads one mixed
 * stream and needs to know what an event is *about*. `agent.spawned`, not
 * `alineod.agent_spawned`.
 */
import { z } from "zod";
import { defineEvent } from "../define";

const WaitMode = z.enum(["all", "any", "quorum"]);

export const RunStarted = defineEvent({
  type: "run.started",
  durable: true,
  version: 1,
  description: "A swarm run was created. Was `run_started` — the name workflow also used.",
  schema: z.object({
    runId: z.string(),
    // `.default` rather than a version bump: every run before this field existed behaved
    // exactly as "explicit", so an old row missing it folds correctly with no migration.
    closeWhen: z.enum(["explicit", "quiescent"]).default("explicit"),
    // Optional, with no default: a run made with no authentication has no tenant, and an old row
    // is the same. A deployer who turns authentication on reads a missing tenant as the default one.
    tenantId: z.string().optional(),
    // Who started the run, when the deployer's authenticate function names someone. Every agent
    // of the run acts on their behalf.
    actor: z.string().optional(),
    allowSharedSandbox: z.boolean().optional(),
  }),
});

export const RunClosed = defineEvent({
  type: "run.closed",
  durable: true,
  version: 1,
  description:
    "The run finalized — a client deleted it (`explicit`), or it reached quiescence on its " +
    'own under closeWhen: "quiescent". Resources are released; the ledger is kept.',
  schema: z.object({
    agentId: z.string().nullable(),
    reason: z.enum(["explicit", "quiescent"]),
  }),
});

export const RunQuiescent = defineEvent({
  type: "run.quiescent",
  durable: true,
  version: 1,
  description:
    "The subtree rooted at this agent went quiescent. Only tracked while someone is " +
    "awaiting it. Was `subtree_quiescent`.",
  schema: z.object({
    agentId: z.string().nullable(),
    memberCount: z.number().int(),
    asOf: z.number(),
  }),
});

export const AgentSpawned = defineEvent({
  type: "agent.spawned",
  durable: true,
  version: 1,
  schema: z.object({
    agentId: z.string().nullable(),
    parentAgentId: z.string().nullable(),
    runId: z.string(),
    specName: z.string(),
    depth: z.number().int(),
    spawnIndex: z.number().int(),
    sandboxId: z.string().nullable(),
    /** The agent whose sandbox this one shares. Absent: it has its own. */
    sandboxOwner: z.string().optional(),
    waitFor: z
      .array(z.string())
      .nullable()
      .optional()
      .describe(
        "Persisted rather than left in the spec, so rehydrate() can retry a still-pending " +
          "spawn instead of losing it.",
      ),
    prompt: z.string().nullable().optional(),
    actor: z
      .string()
      .optional()
      .describe(
        "Who asked for this agent through the operator API. Absent for an agent's own spawn.",
      ),
    loop: z
      .enum(["sandbox", "host"])
      .optional()
      .describe(
        "Where the agent's loop runs: in its sandbox, or in alineod with the sandbox as a tool " +
          "(`ALINEOD_PI_LOOP=host`). Absent means `sandbox`.",
      ),
  }),
});

export const AgentProvisioned = defineEvent({
  type: "agent.provisioned",
  durable: true,
  version: 1,
  description:
    "The sandbox exists and the bridge is up — backfills what `agent.spawned` could not know yet.",
  schema: z.object({
    agentId: z.string().nullable(),
    sandboxId: z.string(),
    /**
     * The sandbox provider that owns `sandboxId`. Absent on events written before this field
     * existed, which all came from OpenSandbox.
     */
    provider: z.string().optional(),
  }),
});

export const AgentRestored = defineEvent({
  type: "agent.restored",
  durable: true,
  version: 1,
  description:
    "The agent's sandbox was gone, so a new one replaced it. `fromVolumes` is true when the new " +
    "sandbox mounted the old one's volumes, so its files and harness session came back, and " +
    "false when the agent had none and came back blank. Follows `agent.provisioned`, which " +
    "carries the new `sandboxId`. Rows written before volumes carry `checkpointTurn` instead: " +
    "the turn restored from a tarball, or `null` for a blank session.",
  schema: z.object({
    agentId: z.string().nullable(),
    oldSandboxId: z.string(),
    fromVolumes: z.boolean().optional(),
    checkpointTurn: z.number().int().nullable().optional(),
  }),
});

export const AgentPolicyNarrowed = defineEvent({
  type: "agent.policy_narrowed",
  durable: true,
  version: 1,
  description:
    "A spawn's permission policy was narrowed by its parent's: the child keeps what it asked " +
    "for, and the parent's policy is added as a layer it cannot drop. Follows `agent.spawned`, " +
    "only when the effective policy differs from the requested one.",
  schema: z.object({
    agentId: z.string().nullable(),
    parentAgentId: z.string(),
    requested: z
      .unknown()
      .describe("The child spec's own `permissions`, as sent. `null` when it set none."),
    effective: z
      .unknown()
      .describe("The `permissions` the child runs with: its own, plus the inherited layers."),
  }),
});

export const AgentStateChanged = defineEvent({
  type: "agent.state_changed",
  durable: true,
  version: 1,
  schema: z.object({
    agentId: z.string().nullable(),
    from: z.string(),
    to: z.string(),
    reason: z.string().optional(),
    pausedBy: z
      .enum(["operator", "cascade"])
      .optional()
      .describe(
        "On a transition to paused: whether this agent was the target, or was reached by a " +
          "subtree pause.",
      ),
  }),
});

export const AgentPrompted = defineEvent({
  type: "agent.prompted",
  durable: true,
  version: 1,
  description:
    "alineod is about to send this message to the agent and start a turn: a caller's prompt, with " +
    "any notifications delivered along with it, or an automatic retry of one. Recorded so a turn " +
    "that is cut off can be sent again as it was, also after alineod itself restarts.",
  schema: z.object({
    agentId: z.string().nullable(),
    message: z.string(),
    turnId: z
      .string()
      .optional()
      .describe(
        "The turn's name, for an agent whose loop runs in alineod. After a restart the same name " +
          "reads on in the same turn instead of starting the message again.",
      ),
  }),
});

export const AgentSteered = defineEvent({
  type: "agent.steered",
  durable: true,
  version: 1,
  schema: z.object({
    agentId: z.string().nullable(),
    message: z.string(),
    scope: z.enum(["agent", "subtree"]).optional(),
    roster: z.array(z.string()).optional(),
    deliveredAs: z.enum(["steer", "turn", "queued"]).optional(),
  }),
});

export const AgentReleased = defineEvent({
  type: "agent.released",
  durable: true,
  version: 1,
  description:
    "A finished agent's still-open sandbox was closed, or a fork landed after its spawn was " +
    "stopped. The recorded outcome is unchanged.",
  schema: z.object({ agentId: z.string().nullable(), reason: z.string() }),
});

export const AgentEnded = defineEvent({
  type: "agent.ended",
  durable: true,
  version: 1,
  schema: z.object({
    agentId: z.string().nullable(),
    outcome: z.string(),
    endedAt: z.number(),
    error: z.string().optional(),
    /** A stable `ErrorCode` for `error`, when one is known. See `@alineo-labs/errors`. */
    errorCode: z.string().optional(),
  }),
});

export const HandleSettled = defineEvent({
  type: "handle.settled",
  durable: true,
  version: 1,
  schema: z.object({
    agentId: z.string().nullable(),
    outcome: z.string(),
    resultRef: z.string().nullable(),
  }),
});

export const WaitResolved = defineEvent({
  type: "wait.resolved",
  durable: true,
  version: 1,
  description:
    "A held spawn's waitFor resolved. A depfail or deadline outcome ends the child failed, " +
    "without ever forking it.",
  schema: z.object({
    agentId: z.string().nullable(),
    mode: WaitMode,
    outcome: z.enum(["satisfied", "partial", "deadline", "depfail"]),
    selected: z.array(z.string()),
    settled: z.array(z.object({ agentId: z.string(), outcome: z.string().nullable() })),
    pending: z.array(z.string()),
  }),
});

export const WaitBlocked = defineEvent({
  type: "wait.blocked",
  durable: true,
  version: 1,
  description:
    "A held spawn is waiting on a paused dependency — one event per dependency. Was " +
    "`wait_blocked_on_paused`.",
  schema: z.object({ agentId: z.string().nullable(), blockedOn: z.string() }),
});

export const NotifyRegistered = defineEvent({
  type: "notify.registered",
  durable: true,
  version: 1,
  description: "This agent asked to be told when each agent in `on` finishes.",
  schema: z.object({
    agentId: z.string().nullable(),
    on: z.array(z.string()),
    wake: z.boolean(),
  }),
});

export const InboxQueued = defineEvent({
  type: "inbox.queued",
  durable: true,
  version: 1,
  description:
    "Something for this agent to be told — a notification, a steer waiting for it to resume, " +
    "a child needing a supervision decision, or a board post that names it.",
  schema: z.object({
    agentId: z.string().nullable(),
    kind: z.enum(["notification", "steer", "supervision", "post"]),
    aboutAgentId: z.string().nullable().optional(),
    aboutSpec: z.string().nullable().optional(),
    outcome: z.string().nullable().optional(),
    resultRef: z.string().nullable().optional(),
    excerpt: z.string().nullable().optional(),
    again: z.boolean().optional(),
    text: z.string().optional(),
  }),
});

export const InboxDelivered = defineEvent({
  type: "inbox.delivered",
  durable: true,
  version: 1,
  schema: z.object({
    agentId: z.string().nullable(),
    seqs: z.array(z.number().int()),
    as: z.enum(["steer", "turn", "prompt"]),
  }),
});

export const InboxDropped = defineEvent({
  type: "inbox.dropped",
  durable: true,
  version: 1,
  schema: z.object({
    agentId: z.string().nullable(),
    seqs: z.array(z.number().int()),
    reason: z.string(),
  }),
});

export const BoardPosted = defineEvent({
  type: "board.posted",
  durable: true,
  version: 1,
  description:
    "A post on the run's message board. Its `seq` is the post's id. `agentId` is the author, " +
    "or null for an operator.",
  schema: z.object({
    agentId: z.string().nullable(),
    channel: z.string(),
    text: z.string(),
    replyTo: z.number().int().nullable(),
    mentions: z.array(z.string()),
    idempotencyKey: z.string().nullable(),
    actor: z.string().nullable().optional(),
  }),
});

export const BudgetDenied = defineEvent({
  type: "budget.denied",
  durable: true,
  version: 1,
  schema: z.object({
    agentId: z.string().nullable(),
    dimension: z.enum(["spawnDepth", "maxAgents"]),
    remaining: z.number().int(),
  }),
});

// ── admission control (backpressure on provisioning) ────────────────────────
//
// Scope: provisioning only (Alineo.start()/parent.spawn(), cold-fork, CPU/IO-heavy) — composes
// with, does not replace, per-parent fork serialization. Namespaced under `agent`, not a
// standalone "admission" subject: these describe something happening to the spawning agent's own
// provisioning, the same way `budget.denied` above is namespaced by what it's about.

export const AgentAdmissionQueued = defineEvent({
  type: "agent.admission_queued",
  durable: true,
  version: 1,
  description:
    "No free provisioning slot was available, so the fork is held instead of run immediately. " +
    "Only emitted when a real wait happens — the common uncontended case emits nothing, to keep " +
    "this a signal for genuinely stuck spawns, not noise on every spawn.",
  schema: z.object({
    agentId: z.string().nullable(),
    capacity: z.number().int(),
  }),
});

export const AgentAdmissionGranted = defineEvent({
  type: "agent.admission_granted",
  durable: true,
  version: 1,
  description: "A held provisioning request got its slot and is proceeding.",
  schema: z.object({ agentId: z.string().nullable() }),
});

export const AgentAdmissionTimeout = defineEvent({
  type: "agent.admission_timeout",
  durable: true,
  version: 1,
  description:
    "A held provisioning request never got a slot within the bound and failed loudly instead " +
    "of hanging silently.",
  schema: z.object({
    agentId: z.string().nullable(),
    waitedMs: z.number().int(),
  }),
});

// ── agent supervision (failure policy) ───────────────────────────────────────

export const AgentTurnFailed = defineEvent({
  type: "agent.turn_failed",
  durable: true,
  version: 1,
  description:
    "A turn concluded in failure -- recorded before the failure-policy decision (settle, " +
    "auto-retry, or hold) is made, so the circuit breaker's consecutive-failure count is " +
    "accurate regardless of what's decided next.",
  schema: z.object({
    agentId: z.string().nullable(),
    error: z.string(),
    /** A stable `ErrorCode` for `error`, when one is known. See `@alineo-labs/errors`. */
    errorCode: z.string().optional(),
    consecutiveFailures: z.number().int(),
  }),
});

export const AgentTurnRetried = defineEvent({
  type: "agent.turn_retried",
  durable: true,
  version: 1,
  description:
    "A turn failed with a transient model-provider error (a 429 or a 5xx) and alineod is " +
    "re-sending it after a backoff. This is not a supervision failure: it does not count toward " +
    "the circuit breaker. After `maxAttempts` the failure is recorded as `agent.turn_failed`.",
  schema: z.object({
    agentId: z.string().nullable(),
    error: z.string(),
    errorCode: z.string(),
    /** 1-based number of this retry. */
    attempt: z.number().int(),
    maxAttempts: z.number().int(),
    /** The wait before the turn is re-sent, in milliseconds. */
    delayMs: z.number().int(),
  }),
});

export const AgentTurnInterrupted = defineEvent({
  type: "agent.turn_interrupted",
  durable: true,
  version: 1,
  description:
    "alineod found this agent still `running` on boot — its turn died with the previous " +
    "process, mid-stream, with no SDK around to report it. Recorded before the catch-up poll " +
    "that follows (`rehydrate.ts`'s `wasRunning` checks), so a turn a crash interrupted carries " +
    "an audit trail distinct from one that ran straight through, whatever catch-up later finds. " +
    "Named under `agent`, not `turn`: `turn.*` is reserved for events the harness itself " +
    "reports, and the harness has nothing to report here — the same reasoning that renamed " +
    "`turn.failed` to `agent.turn_failed`.",
  schema: z.object({ agentId: z.string().nullable() }),
});

export const AgentSupervisionNeeded = defineEvent({
  type: "agent.supervision_needed",
  durable: true,
  version: 1,
  description:
    "The agent is held (state: blocked) awaiting an operator decision: POST .../prompt to " +
    "retry (optionally with corrective text), POST .../stop to give up.",
  schema: z.object({
    agentId: z.string().nullable(),
    reason: z.enum(["ask", "retries-exhausted", "circuit-tripped"]),
    error: z.string(),
    /** A stable `ErrorCode` for `error`, when one is known. See `@alineo-labs/errors`. */
    errorCode: z.string().optional(),
  }),
});
