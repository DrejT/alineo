/**
 * `POST /agents/:agentId/steer` — inject a message into a currently-running turn, redirecting
 * it without waiting for the turn to finish (unlike `/prompt`'s queued follow-up). A thin
 * wrapper over `Alineo.steer()` — a fire-and-forget ack to the bridge's `/steer` endpoint;
 * Pi's own RPC layer owns what "redirect" actually means turn-to-turn, not alineod — plus a
 * ledger event so it shows up in the audit trail and the SSE stream.
 *
 * Scope: steer never broadcasts (research/swarm-control.md §8a) — the same words rarely fit a
 * parent and its workers. `steerSubtree` is the subtree form (research/tier-1-2-plan.md #6): it
 * delivers ONE message to the parent — the operator's text plus a roster of its direct children —
 * and the parent re-plans and redirects each child itself, with the CLI it already has.
 */
import { get } from "./registry";
import { getAgentRow, resolveSubtree } from "../state/projection";
import { emit } from "./emit";
import { HttpError } from "./errors";
import { isTurnActive } from "./stream";
import { queueSteer, promptWithInbox } from "./notify";
import { withIdempotency } from "./idempotency";
import { AGENT_URL } from "../../config";
import { errorMessage } from "../util";
import { errorCodeOf } from "@alineo-labs/errors";

/**
 * `steerAgent` does NOT run under agent-lock.ts's per-agent queue — a steer isn't a state
 * transition (idempotent-commands.md's semantics table), and serializing it behind an unrelated
 * concurrent resume's bridge-probe/restart chain would block a legitimate steer for no reason.
 * `idempotencyKey`, when given, still dedupes a retried delivery via `command_idempotency` —
 * `withIdempotency`'s atomic reserve is what makes that safe without the lock.
 */
export function steerAgent(
  agentId: string,
  message: string,
  opts: { idempotencyKey?: string } = {},
): Promise<void> {
  return withIdempotency(agentId, "steer", opts.idempotencyKey, async () => {
    const row = getAgentRow(agentId);
    if (!row) throw new HttpError(404, `no agent ${agentId}`, "AGENT_NOT_FOUND");

    const agent = get(agentId);
    if (!agent)
      throw new HttpError(409, `agent ${agentId} is not live (cannot steer it)`, "AGENT_NOT_LIVE");

    try {
      await agent.steer(message);
    } catch (err) {
      throw steerFailure(err);
    }

    emit(row.run_id, agentId, "agent.steered", { message });
  });
}

/**
 * The HTTP error for a steer that the harness did not take. A harness that cannot steer at all
 * (`claude-code`) is 501 with its code: no retry will help, and a client that sees a bare 502 may
 * retry. A turn that ended first is the caller's timing, 409. Anything else is the harness failing.
 */
function steerFailure(err: unknown): HttpError {
  const msg = errorMessage(err);
  const code = errorCodeOf(err);
  if (code === "CAPABILITY_UNSUPPORTED") return new HttpError(501, `steer failed: ${msg}`, code);
  return new HttpError(/no turn/.test(msg) ? 409 : 502, `steer failed: ${msg}`);
}

export interface RosterEntry {
  agentId: string;
  sandboxId: string | null;
  specName: string;
  state: string;
  outcome: string | null;
}

export interface SubtreeSteerResult {
  deliveredAs: "steer" | "turn" | "queued";
  roster: RosterEntry[];
}

const PROMPT_EXCERPT = 200;

/**
 * Steer a parent about its whole subtree. The parent gets one message — the operator's text, its
 * direct children, and instructions to re-plan — delivered by its state:
 *
 *   running → steer (lands after its current tool call)
 *   idle    → a new turn (its handle settles again when that turn ends)
 *   paused  → queued in its inbox, delivered on resume
 *
 * Children see nothing directly. The parent acts on them with the CLI it already has. With
 * `ALINEOD_AGENT_URL` set, that CLI goes through alineod's agent API and names an agent by its
 * `agentId`. Without it, the CLI talks to OpenSandbox directly and takes a `sandboxId`: those
 * actions aren't in alineod's ledger, and children it forks itself aren't part of alineod's tree.
 */
export async function steerSubtree(parentId: string, message: string): Promise<SubtreeSteerResult> {
  const row = getAgentRow(parentId);
  if (!row) throw new HttpError(404, `no agent ${parentId}`, "AGENT_NOT_FOUND");
  const agent = get(parentId);
  if (!agent)
    throw new HttpError(409, `agent ${parentId} is not live (cannot steer it)`, "AGENT_NOT_LIVE");

  const children = resolveSubtree(parentId).filter((m) => m.parent_agent_id === parentId);
  const roster: RosterEntry[] = children.map((c) => ({
    agentId: c.agent_id,
    sandboxId: c.sandbox_id,
    specName: c.spec_name,
    state: c.state,
    outcome: c.outcome,
  }));
  const envelope = composeEnvelope(message, children);

  let deliveredAs: SubtreeSteerResult["deliveredAs"];
  if (row.state === "paused") {
    queueSteer(parentId, envelope);
    deliveredAs = "queued";
  } else if (row.state === "running" || isTurnActive(parentId)) {
    try {
      await agent.steer(envelope);
    } catch (err) {
      throw steerFailure(err);
    }
    deliveredAs = "steer";
  } else {
    promptWithInbox(parentId, envelope);
    deliveredAs = "turn";
  }

  emit(row.run_id, parentId, "agent.steered", {
    message,
    scope: "subtree",
    roster: roster.map((r) => r.agentId),
    deliveredAs,
  });
  return { deliveredAs, roster };
}

function composeEnvelope(
  message: string,
  children: {
    agent_id: string;
    sandbox_id: string | null;
    spec_name: string;
    state: string;
    outcome: string | null;
    prompt: string | null;
  }[],
): string {
  const rows = children.map((c) => {
    const prompt = (c.prompt ?? "").replace(/\s+/g, " ").trim();
    const excerpt = prompt.length > PROMPT_EXCERPT ? `${prompt.slice(0, PROMPT_EXCERPT)}…` : prompt;
    return `| ${c.agent_id} | ${c.sandbox_id ?? "(no sandbox yet)"} | ${c.spec_name} | ${c.state} | ${c.outcome ?? "—"} | ${excerpt || "—"} |`;
  });
  const roster =
    rows.length > 0
      ? [
          "You delegated work to these sub-agents:",
          "",
          "| agentId | sandboxId | spec | state | outcome | what you asked it to do |",
          "|---|---|---|---|---|---|",
          ...rows,
        ].join("\n")
      : "You have no sub-agents yet.";
  // The id the parent's `alineo steer` and `alineo stop` accept — see steerSubtree's comment.
  const id = AGENT_URL ? "<agentId>" : "<sandboxId>";
  return [
    "## Operator steer for you and your sub-agents",
    "",
    message,
    "",
    roster,
    "",
    "Re-plan against this: update your task list, then decide for EACH sub-agent whether to redirect it,",
    "stop it, or leave it — and whether the new direction needs new sub-agents. Write each child a",
    "message for ITS task, not a copy of this one. Use:",
    `  alineo steer ${id} "<message for that child>"`,
    `  alineo stop ${id}`,
    '  alineo spawn self <child-spec.json> --prompt "<task>"',
  ].join("\n");
}
