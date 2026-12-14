/**
 * Egress holds answered through alineod.
 *
 * A credential bound with `approval: "hold"` starts with its host denied at the sandbox's egress
 * sidecar. When the agent tries that host, the SDK's `EgressApprovalGate` asks a handler whether
 * to open it. Under alineod that handler parks the question here:
 *
 *   1. it records `permission.requested` with `requestId: "egress:<host>"`, `tool: "network"`;
 *   2. a caller answers with `POST /agents/:agentId/permission`, the same route as a tool call:
 *      `once` → allow-once (closed again at the end of the turn), `always` → allow-always,
 *      `reject` → deny;
 *   3. alineod records `permission.resolved` with the `actor` who answered, then the gate opens
 *      the host and registers the held credential.
 *
 * A question nobody answers stays open until the agent ends, and is then denied. The gate asks
 * once per host while a question is open, so the agent is never blocked on it: its request to the
 * host fails at once, and it can retry after the approval.
 *
 * The sidecar's deny webhook reaches the gate through the agent API (`POST /egress-deny`), not a
 * listener of the gate's own: see `agent-api.ts`.
 */
import type { EgressDecision, EgressRequestHandler } from "alineo";
import type { PermissionBody } from "../schema";
import { emitHarness } from "./emit";
import { getAgentRow } from "../state/projection";
import { AGENT_URL } from "../../config";
import { issueAgentToken } from "./agent-token";
import { noteAnswerer } from "./permission";
import { HttpError } from "./errors";

const EGRESS_REQUEST_PREFIX = "egress:";

/** Open questions, keyed `agentId requestId`. */
const pending = new Map<string, (decision: EgressDecision) => void>();
const keyOf = (agentId: string, requestId: string) => `${agentId} ${requestId}`;

const DECISIONS: Record<PermissionBody["decision"]["kind"], EgressDecision> = {
  once: "allow-once",
  always: "allow-always",
  reject: "deny",
};

/** The handler alineod gives `Alineo.start()` for one agent. */
export function egressHandler(runId: string, agentId: string): EgressRequestHandler {
  return ({ host }) =>
    new Promise<EgressDecision>((resolve) => {
      const requestId = `${EGRESS_REQUEST_PREFIX}${host}`;
      pending.set(keyOf(agentId, requestId), resolve);
      emitHarness(runId, agentId, {
        type: "permission_request",
        requestId,
        tool: "network",
        target: host,
      });
    });
}

/**
 * Where the agent's sidecar sends its deny webhook: the agent API, with the agent's own token in
 * the query (the sidecar sends no headers of its own). The token is already in the sandbox's env,
 * so this shows the sandbox nothing new. `undefined` when the agent API is off: the gate then opens
 * its own listener, which works when alineod shares the host's network.
 */
export function egressWebhookUrl(runId: string, agentId: string): string | undefined {
  if (!AGENT_URL) return undefined;
  const token = encodeURIComponent(issueAgentToken(runId, agentId));
  return `${AGENT_URL.replace(/\/+$/, "")}/egress-deny?token=${token}`;
}

/** Whether a `POST /agents/:id/permission` request id names an egress hold, not a tool call. */
export function isEgressRequestId(requestId: string): boolean {
  return requestId.startsWith(EGRESS_REQUEST_PREFIX);
}

/** Answer an open egress question, and record who answered on `permission.resolved`. */
export function answerEgress(agentId: string, body: PermissionBody, actor: string | null): void {
  const key = keyOf(agentId, body.requestId);
  const resolve = pending.get(key);
  if (!resolve) {
    throw new HttpError(
      409,
      `no open egress request ${body.requestId} for ${agentId}: it was answered, or never asked`,
    );
  }
  pending.delete(key);
  noteAnswerer(agentId, body.requestId, actor);
  const runId = getAgentRow(agentId)?.run_id;
  if (runId) {
    emitHarness(runId, agentId, {
      type: "permission_resolved",
      requestId: body.requestId,
      decision: body.decision.kind,
    });
  }
  resolve(DECISIONS[body.decision.kind]);
}

/** Deny every open question of an agent that is ending. */
export function denyPendingEgress(agentId: string): void {
  const prefix = `${agentId} `;
  const runId = getAgentRow(agentId)?.run_id;
  for (const [key, resolve] of pending) {
    if (!key.startsWith(prefix)) continue;
    pending.delete(key);
    if (runId) {
      emitHarness(runId, agentId, {
        type: "permission_resolved",
        requestId: key.slice(prefix.length),
        decision: "reject",
      });
    }
    resolve("deny");
  }
}
