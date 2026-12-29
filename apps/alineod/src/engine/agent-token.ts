/**
 * Run-scoped agent tokens: the credential an agent inside a sandbox uses to call alineod's agent
 * API (`src/agent-api.ts`).
 *
 * Why: a rule enforced inside a sandbox is advisory, because the agent can edit its own env,
 * files and CLI flags. So every agent alineod creates gets a token naming exactly one
 * `(run, agent)`. The agent API derives the parent from the token, never from the request, and
 * checks budgets and caps against alineod's own spawn tree. A token cannot reach another run or
 * an agent outside its own subtree, and it does not work on the operator API.
 *
 * Format: `v1.<hex(JSON {r, a})>.<hex(HMAC-SHA256)>`. Stateless: the same inputs give
 * the same token, so a resumed or rehydrated agent gets its token back with nothing stored. The
 * agent row must still exist and not have ended for a token to be accepted (see the exceptions
 * on `verifyAgentToken`).
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { AGENT_TOKEN_SECRET, AGENT_URL, DB_PATH } from "../../config";
import { getAgentRow, getRun, type AgentRow } from "../state/projection";

let secret: string | null = null;

/** The signing key: `ALINEOD_AGENT_TOKEN_SECRET`, else a random key kept next to the db. */
function key(): string {
  if (secret) return secret;
  if (AGENT_TOKEN_SECRET) {
    secret = AGENT_TOKEN_SECRET;
  } else if (DB_PATH === ":memory:") {
    secret = randomBytes(32).toString("hex");
  } else {
    const file = `${DB_PATH}.agent-key`;
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
    secret = readFileSync(file, "utf8").trim();
  }
  return secret;
}

const sign = (body: string) => createHmac("sha256", key()).update(`v1.${body}`).digest("hex");
const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"));

/** The token for one agent of one run. */
export function issueAgentToken(runId: string, agentId: string): string {
  const body = Buffer.from(JSON.stringify({ r: runId, a: agentId }), "utf8").toString("hex");
  return `v1.${body}.${sign(body)}`;
}

/**
 * The live agent a token names, or `null` for a malformed, forged or stale token. Stale means the
 * agent no longer exists, belongs to another run, or has ended.
 *
 * Three exceptions, all bounded the same way: the agent must have ended in success and its run
 * must be open and not closing. An agent that ended well keeps its sandbox and can be woken by
 * a post, so it may still use the message board (`board`). It may also spawn a child (`spawn`)
 * and read that child's result (`result`), so a spawn dispatched before its turn ended can
 * finish and be collected; spawn stays bounded by the caller's budgets and result by the
 * caller's subtree, both enforced after this check.
 */
export function verifyAgentToken(
  token: string,
  use: { board?: boolean; spawn?: boolean; result?: boolean } = {},
): AgentRow | null {
  const [version, body, mac] = token.split(".");
  if (version !== "v1" || !body || !mac) return null;
  const given = bytes(mac);
  const expected = bytes(sign(body));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let claims: { r?: unknown; a?: unknown };
  try {
    claims = JSON.parse(Buffer.from(body, "hex").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof claims.r !== "string" || typeof claims.a !== "string") return null;
  const row = getAgentRow(claims.a);
  if (!row || row.run_id !== claims.r) return null;
  if (row.ended_at == null) return row;
  if ((!use.board && !use.spawn && !use.result) || row.outcome !== "success") return null;
  const run = getRun(row.run_id);
  return run?.state === "open" && run.closing_at == null ? row : null;
}

/**
 * `spec` with the agent's identity added to its env: `ALINEO_AGENT_TOKEN` and `ALINEOD_AGENT_URL`.
 * Unchanged when `ALINEOD_AGENT_URL` is not set, so the feature is off by default.
 *
 * Call it on the spec handed to the SDK, never on the spec recorded in the ledger: the token is a
 * credential. Every path that writes an agent's env must call it (start, fork, resume), or a
 * restarted bridge loses its token.
 */
export function withAgentIdentity<T extends Record<string, unknown>>(
  spec: T,
  runId: string,
  agentId: string,
): T {
  if (!AGENT_URL) return spec;
  const env = (spec.env ?? {}) as Record<string, unknown>;
  return {
    ...spec,
    env: {
      ...env,
      ALINEO_AGENT_TOKEN: issueAgentToken(runId, agentId),
      ALINEOD_AGENT_URL: AGENT_URL,
    },
  };
}
