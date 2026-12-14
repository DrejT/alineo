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
  opts: { prompt?: string; depth?: number; max?: number; timeoutSeconds?: number },
): Promise<SpawnedChild> {
  const budget: Record<string, number> = {};
  if (opts.depth !== undefined) budget.spawnDepth = opts.depth;
  if (opts.max !== undefined) budget.maxAgents = opts.max;
  const created = await request(api, "POST", "/agents", {
    spec,
    ...(opts.prompt !== undefined ? { prompt: opts.prompt } : {}),
    ...(Object.keys(budget).length > 0 ? { budget } : {}),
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
  await request(api, "POST", `/agents/${encodeURIComponent(agentId)}/steer`, { message });
}

/** Stop an agent below this one. alineod closes its sandbox. */
export async function stopThroughAlineod(api: AlineodAgentEnv, agentId: string): Promise<void> {
  await request(api, "POST", `/agents/${encodeURIComponent(agentId)}/stop`, {});
}
