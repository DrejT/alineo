/**
 * Swarm governance in alineod, over plain HTTP:
 *
 *   1. a run whose lead agent has spawnDepth 2, maxAgents 2, and a permission policy
 *   2. a child that asks for a budget of 50 / 50 and an allow-all policy:
 *      recorded with 1 / 1, and with the lead's policy as an inherited layer
 *   3. a second child is accepted, a third is refused: 409 LIMIT_EXCEEDED
 *   4. (with NVIDIA_API_KEY) the lead's bash call waits for approval, and this script answers it
 *      through POST /agents/:id/permission
 *
 * Needs alineod and OpenSandbox (`bunx alineo-cli init` starts both). Steps 1-3 make no model call.
 */
const BASE = process.env.ALINEOD_URL ?? "http://localhost:4600";
const MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";

function agentSpec(name: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    harness: { id: "pi", version: "1.2.0" },
    model: { provider: "nvidia", id: MODEL },
    env: { NVIDIA_API_KEY: "${NVIDIA_API_KEY}" },
    resources: { cpu: "500m", memory: "1Gi" },
    ...extra,
  };
}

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

/** The first `permission.requested` event on the run's stream. */
async function nextPermissionRequest(
  runId: string,
): Promise<{ requestId: string; target: string }> {
  const abort = new AbortController();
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
          return JSON.parse(data) as { requestId: string; target: string };
        }
      }
    }
  } finally {
    // Close the connection itself: cancelling the reader alone leaves the socket, and the
    // process, open.
    abort.abort();
  }
}

const lead = await call("POST", "/runs", {
  spec: agentSpec("lead", {
    spawnDepth: 2,
    maxAgents: 2,
    permissions: { default: "ask", disabledTools: ["write"] },
  }),
});
if (lead.status !== 202) throw new Error(`POST /runs: ${lead.status} ${JSON.stringify(lead.body)}`);
const { runId, rootAgentId } = lead.body as { runId: string; rootAgentId: string };
console.log(`run ${runId}, lead ${rootAgentId}: provisioning...`);

try {
  await waitForSandbox(rootAgentId);

  // 2. A child that asks for more than the lead has, and for no permission checks at all.
  const greedy = await call("POST", `/runs/${runId}/agents`, {
    parentAgentId: rootAgentId,
    spec: agentSpec("greedy", { permissions: { default: "allow", inherited: [] } }),
    budget: { spawnDepth: 50, maxAgents: 50 },
  });
  const child = (await call("GET", `/agents/${greedy.body.agentId}`)).body;
  console.log(
    `\nchild asked for 50 / 50, recorded with ${child.spawnBudget} / ${child.maxAgentsBudget}`,
  );
  console.log("child's permissions:", JSON.stringify(child.permissions));

  // 3. The lead allows two agents below it, in total.
  const second = await call("POST", `/runs/${runId}/agents`, {
    parentAgentId: rootAgentId,
    spec: agentSpec("second"),
  });
  const third = await call("POST", `/runs/${runId}/agents`, {
    parentAgentId: rootAgentId,
    spec: agentSpec("third"),
  });
  console.log(`\nsecond child: ${second.status}`);
  console.log(`third child: ${third.status} ${third.body.code}: ${third.body.error}`);

  // 4. An approval, answered through alineod. Needs a model.
  if (process.env.NVIDIA_API_KEY) {
    const request = nextPermissionRequest(runId);
    await call("POST", `/agents/${rootAgentId}/prompt`, {
      text: "Use the bash tool to run exactly: echo governed . Then reply with its output.",
    });
    const { requestId, target } = await request;
    console.log(`\nlead asks to run: ${target}`);
    const answer = await call("POST", `/agents/${rootAgentId}/permission`, {
      requestId,
      decision: { kind: "once" },
    });
    console.log(`approved: ${answer.status}`);
    const result = await call("GET", `/agents/${rootAgentId}/result?wait=120`);
    console.log(`lead's reply (${result.body.outcome}): ${result.body.result}`);
  } else {
    console.log("\nset NVIDIA_API_KEY to also run the approval step");
  }
} finally {
  await call("DELETE", `/runs/${runId}`);
  console.log(`\nclosed ${runId}`);
}
