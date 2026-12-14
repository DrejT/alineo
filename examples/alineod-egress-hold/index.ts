/**
 * A network hold answered through alineod, over plain HTTP:
 *
 *   1. a run whose agent holds a credential for api.github.com (`approval: "hold"`): the host
 *      starts denied at the sandbox's egress sidecar, and the credential is not in the vault
 *   2. the agent runs curl against api.github.com: denied (`000`), and alineod records
 *      `permission.requested` with `requestId: "egress:api.github.com"`, `tool: "network"`
 *   3. this script answers it with POST /agents/:id/permission (`once`)
 *   4. the agent runs the same curl again: it reaches GitHub, with the credential injected at
 *      the sidecar. The demo credential is not a real token, so GitHub answers 401.
 *
 * Needs alineod and OpenSandbox (`bunx alineo-cli init` starts both, with `egress.mode = "dns+nft"`),
 * and NVIDIA_API_KEY in alineod's environment.
 */
const BASE = process.env.ALINEOD_URL ?? "http://localhost:4600";
const HOST = "api.github.com";
const CURL = `curl -s -o /dev/null -w '%{http_code}' --max-time 10 https://${HOST}/user`;

const spec = {
  name: "egress-hold",
  harness: { id: "pi", version: "1.2.0" },
  model: { provider: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" },
  packages: ["curl"],
  env: {
    NVIDIA_API_KEY: "${NVIDIA_API_KEY}",
    GITHUB_TOKEN: {
      // A literal so the demo runs anywhere. Use "${GITHUB_TOKEN}" to read alineod's own env.
      credential: "demo-token-not-real",
      host: HOST,
      injection: { type: "header", name: "Authorization" },
      approval: "hold",
    },
  },
  resources: { cpu: "500m", memory: "1Gi" },
};

interface Reply {
  status: number;
  // oxlint-disable-next-line typescript/no-explicit-any -- a tiny untyped client for the demo
  body: any;
}

async function call(method: string, path: string, body?: unknown): Promise<Reply> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null };
}

async function waitForSandbox(agentId: string): Promise<void> {
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    const { body } = await call("GET", `/agents/${agentId}`);
    if (body.sandboxId) return;
    if (body.outcome) throw new Error(`${agentId} ended before it was ready: ${body.outcome}`);
    await Bun.sleep(2_000);
  }
  throw new Error(`${agentId} was not ready in time`);
}

/** Prompt the agent and return its reply once the turn ends. */
async function turn(agentId: string, text: string): Promise<string> {
  const sent = await call("POST", `/agents/${agentId}/prompt`, { text });
  if (sent.status !== 202) throw new Error(`prompt: ${sent.status} ${JSON.stringify(sent.body)}`);
  // POST /prompt sets the agent to "running" before it answers, so this waits for this turn,
  // not the result of an earlier one.
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    const { body } = await call("GET", `/agents/${agentId}`);
    if (body.state !== "running") break;
    await Bun.sleep(2_000);
  }
  const { body } = await call("GET", `/agents/${agentId}/result`);
  return String(body.result ?? "").trim();
}

/** The first `permission.requested` event on the run's stream (it replays from the start). */
async function permissionRequest(
  runId: string,
): Promise<{ requestId: string; tool: string; target: string }> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 60_000);
  const res = await fetch(`${BASE}/runs/${runId}/events`, { signal: abort.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("event stream ended");
      buffer += value;
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (event === "permission.requested" && data) {
          return JSON.parse(data) as { requestId: string; tool: string; target: string };
        }
      }
    }
  } finally {
    clearTimeout(timer);
    // Close the connection itself: cancelling the reader alone leaves the socket, and the
    // process, open.
    abort.abort();
  }
}

const run = await call("POST", "/runs", { spec });
if (run.status !== 202) throw new Error(`POST /runs: ${run.status} ${JSON.stringify(run.body)}`);
const { runId, rootAgentId: agentId } = run.body as { runId: string; rootAgentId: string };
console.log(`run ${runId}, agent ${agentId}: provisioning...`);

try {
  await waitForSandbox(agentId);
  const ask = `Run exactly this shell command with your bash tool and reply with only its output: ${CURL}`;
  console.log(`\nbefore approval: ${await turn(agentId, ask)}`);

  const request = await permissionRequest(runId);
  console.log(
    `alineod recorded: ${request.tool} ${request.target} (requestId ${request.requestId})`,
  );

  const answer = await call("POST", `/agents/${agentId}/permission`, {
    requestId: request.requestId,
    decision: { kind: "once" },
  });
  console.log(`approved once: ${answer.status}`);

  console.log(
    `after approval: ${await turn(agentId, "Run the same curl command again and reply with only its output.")}`,
  );
} finally {
  await call("DELETE", `/runs/${runId}`);
  console.log(`\nclosed ${runId}`);
}
