/**
 * Answering a permission request through alineod: `POST /agents/:agentId/permission`.
 *
 * The permission gate parks a tool call and emits `permission.requested`. Until this route, an
 * agent run by alineod had no way to be answered, so an `ask` policy could only time out. The
 * answer goes to the agent's harness (`Alineo.resolvePermission`), which then emits
 * `permission.resolved`. alineod records that event with the `actor` who answered, so the ledger
 * says who approved each tool call.
 */
import type { PermissionBody } from "../schema";
import { get } from "./registry";
import { HttpError } from "./errors";
import { errorMessage } from "../util";

/** Who answered each request, until its `permission.resolved` arrives. Keyed `agentId requestId`. */
const answeredBy = new Map<string, string>();
const keyOf = (agentId: string, requestId: string) => `${agentId} ${requestId}`;

export async function answerPermission(
  agentId: string,
  body: PermissionBody,
  actor: string | null,
): Promise<void> {
  const agent = get(agentId);
  if (!agent) {
    throw new HttpError(409, `agent ${agentId} is not live`, "AGENT_NOT_LIVE");
  }
  const key = keyOf(agentId, body.requestId);
  // Before the answer goes out: the harness can emit `permission.resolved` before this resolves.
  if (actor !== null) answeredBy.set(key, actor);
  try {
    await agent.resolvePermission(body.requestId, body.decision);
  } catch (err) {
    answeredBy.delete(key);
    // Answered already, or its turn ended. Both loops say it in their own words.
    if (/no (such )?pending permission|no longer waiting/.test(errorMessage(err))) {
      throw new HttpError(409, `no pending permission request ${body.requestId}`);
    }
    throw err;
  }
}

/** Note who answered a request alineod resolves itself (an egress hold, `engine/egress.ts`). */
export function noteAnswerer(agentId: string, requestId: string, actor: string | null): void {
  if (actor !== null) answeredBy.set(keyOf(agentId, requestId), actor);
}

/** Who answered `requestId`, once: `emitHarness` reads it into the `permission.resolved` row. */
export function takeAnswerer(agentId: string, requestId: unknown): string | undefined {
  if (typeof requestId !== "string") return undefined;
  const key = keyOf(agentId, requestId);
  const actor = answeredBy.get(key);
  answeredBy.delete(key);
  return actor;
}
