/**
 * Sandbox as a tool: with ALINEOD_PI_LOOP=host, a Pi agent's loop runs in alineod and the sandbox
 * is made only when the agent first calls a tool.
 *   1. a turn with no tool call         POST /runs             -> settles with no sandbox
 *   2. a turn that runs a command        POST /agents/:id/prompt -> the sandbox is made now
 *   3. the model key is not in it        the command prints what the sandbox sees
 *   4. tear the run down                 DELETE /runs/:runId
 *
 * Needs: alineod started with ALINEOD_PI_LOOP=host and NVIDIA_API_KEY in *its* environment
 * (see README).
 */
const BASE = process.env.ALINEOD_URL ?? "http://localhost:4600";

const spec = {
  name: "sandbox-as-tool",
  harness: "pi",
  model: { provider: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" },
  env: { NVIDIA_API_KEY: "${NVIDIA_API_KEY}", GREETING: "hello-from-the-spec" },
  resources: { cpu: "1000m", memory: "2Gi" },
};

// oxlint-disable-next-line typescript/no-explicit-any -- a tiny untyped client for the demo
async function api(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(BASE + path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  if (res.status >= 400) throw new Error(`${method} ${path} → ${res.status}: ${parsed?.error}`);
  return parsed;
}

/** Waits for the agent's current turn to end, then returns its answer. */
async function answer(agentId: string): Promise<string> {
  for (;;) {
    const agent = await api("GET", `/agents/${agentId}`);
    if (agent.state === "done" || agent.state === "failed") break;
    await Bun.sleep(1_000);
  }
  const r = await api("GET", `/agents/${agentId}/result`);
  if (r.outcome !== "success") throw new Error(`turn ended with ${r.outcome}: ${r.error ?? ""}`);
  return String(r.result ?? "").trim();
}

const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(1)} s`;

console.log("── 1. a turn with no tool call ──────────────────────────────");
let t = performance.now();
const run = await api("POST", "/runs", {
  spec,
  prompt: "Reply with exactly the word: ready. Do not use any tool.",
});
const id: string = run.rootAgentId;

try {
  console.log(`answer: ${await answer(id)}  (${seconds(t)})`);
  console.log(`sandbox: ${(await api("GET", `/agents/${id}`)).sandboxId ?? "none"}`);

  console.log("\n── 2. a turn that runs a command ────────────────────────────");
  t = performance.now();
  await api("POST", `/agents/${id}/prompt`, {
    text:
      'Use bash to run exactly: echo "GREETING=$GREETING"; echo "NVIDIA_API_KEY=${NVIDIA_API_KEY:-unset}" . ' +
      "Then reply with the two lines it printed, and nothing else.",
  });
  const printed = await answer(id);
  const agent = await api("GET", `/agents/${id}`);
  console.log(`sandbox: ${agent.sandboxId} on "${agent.provider}"  (${seconds(t)})`);

  console.log("\n── 3. what the command saw ──────────────────────────────────");
  console.log(printed);
} finally {
  console.log("\n── 4. tear down ─────────────────────────────────────────────");
  await api("DELETE", `/runs/${run.runId}`);
  console.log("run closed");
}
