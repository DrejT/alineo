# Worked examples

Each one assumes the [quickstart](quickstart.md) ran. More, runnable:
[examples](https://github.com/DrejT/alineo/tree/main/examples) and
[cookbooks](https://github.com/DrejT/alineo/tree/main/cookbooks).

## One agent: watch tools and approve them

`permissions` decides which tool calls stop for a decision. Add to the spec:

```json
{
  "name": "careful-agent",
  "harness": { "id": "pi", "version": "1.2.0" },
  "model": { "provider": "nvidia", "id": "nvidia/nemotron-3.5-lightning-30b-a3b" },
  "env": { "NVIDIA_API_KEY": "${NVIDIA_API_KEY}" },
  "permissions": {
    "default": "ask",
    "rules": [
      { "tool": "read", "action": "allow" },
      { "tool": "bash", "action": "classify" },
      { "tool": "bash", "pattern": "*rm -rf*", "action": "deny" }
    ]
  }
}
```

The **last** matching rule wins.

```ts
import { Alineo, type PermissionDecision, type PermissionRequest } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";

const adapter = new SQLiteAdapter("./.alineo/ledger.db");
const spec = await Bun.file("./agents/careful-agent.json").json();
const agent = await Alineo.start(spec, { adapter });

async function onPermission(req: PermissionRequest): Promise<PermissionDecision> {
  if (/\binstall\b/.test(req.target)) {
    return { kind: "reject", feedback: "No installs. Use the standard library." };
  }
  return { kind: "once" };
}

try {
  for await (const ev of agent.prompt("Create hello.py and run it.", { onPermission })) {
    if (ev.type === "text") process.stdout.write(ev.text);
    else if (ev.type === "tool_start") console.log(`\n[${ev.toolName}]`, ev.args);
    else if (ev.type === "tool_end" && ev.isError) console.log("[blocked or failed]", ev.result);
  }
} finally {
  await agent.close();
}
```

## A secret the agent cannot read

An object in `env` is a credential binding. The value never enters the sandbox. It is added to
requests that leave for `host`.

```json
{
  "name": "github-agent",
  "harness": { "id": "pi", "version": "1.2.0" },
  "model": { "provider": "nvidia", "id": "nvidia/nemotron-3.5-lightning-30b-a3b" },
  "env": {
    "NVIDIA_API_KEY": "${NVIDIA_API_KEY}",
    "GITHUB_TOKEN": {
      "credential": "Bearer ${GH_TOKEN}",
      "host": "api.github.com",
      "injection": { "type": "header", "name": "Authorization" }
    }
  }
}
```

Tell the agent that the request is already authenticated, or it will look for a token.
`agent.sandbox.credentials.remove("GITHUB_TOKEN")` revokes it while the agent runs.

## Memory that outlives the sandbox

```bash
bun add @alineo-labs/memory @alineo-labs/sqlite-memory
```

```ts
import { Alineo } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import { Memory } from "@alineo-labs/memory";
import { SQLiteWorkingMemoryProvider } from "@alineo-labs/sqlite-memory";

const adapter = new SQLiteAdapter("./.alineo/ledger.db");
const memory = new Memory({
  workingMemory: new SQLiteWorkingMemoryProvider("./.alineo/memory.db"),
});
const spec = await Bun.file("./agents/my-agent.json").json();
const agent = await Alineo.start(spec, { adapter, memory });

try {
  await agent.memory!.workingMemory.set(agent.resourceRef, "plan", "pro");
  console.log(await agent.memory!.workingMemory.list(agent.resourceRef));
} finally {
  await agent.close();
}
```

Memory is keyed by `agent.resourceRef` (the spec's `name` unless `resourceId` is set), not by the
sandbox. The model sees it only if you put it in a prompt. `remember()` and `recall()` also need a
`semantic` provider with an embedding function:
[memory](https://docs.alineo.tech/docs/alineod/concepts/memory-model).

## A swarm over HTTP (alineod)

Fan out to two workers, gather their answers, read the result. No SDK is needed. A `${NAME}` in
`env` is read from **alineod's** environment.

```ts
const BASE = process.env.ALINEOD_URL ?? "http://127.0.0.1:4600";
const spec = (name: string, extra: object = {}) => ({
  name,
  harness: { id: "pi", version: "1.2.0" },
  model: { provider: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" },
  env: { NVIDIA_API_KEY: "${NVIDIA_API_KEY}" },
  resources: { cpu: "1000m", memory: "2Gi" },
  ...extra,
});

async function api(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(BASE + path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json?.code} ${json?.error}`);
  return json;
}

const run = await api("POST", "/runs", {
  spec: spec("lead", { spawnDepth: 1, maxAgents: 5 }),
  prompt: "Reply with exactly: READY",
});

try {
  // A parent needs a sandbox before it can spawn.
  for (;;) {
    const root = await api("GET", `/agents/${run.rootAgentId}`);
    if (root.sandboxId) break;
    if (root.outcome) throw new Error(`root ended: ${root.outcome}`);
    await Bun.sleep(2000);
  }

  const workers: string[] = [];
  for (const topic of ["the ocean", "mountains"]) {
    const child = await api("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec(`worker-${workers.length}`),
      prompt: `Write one haiku about ${topic}. Output only the poem.`,
      idempotencyKey: `haiku-${topic}`, // a retry does not spawn twice
    });
    workers.push(child.agentId);
  }

  const gather = await api("POST", `/runs/${run.runId}/agents`, {
    parentAgentId: run.rootAgentId,
    spec: spec("gather"),
    waitFor: workers,
    prompt: "Read /inputs.json and the files it lists. Join the haiku into one poem.",
  });

  let result: any;
  do result = await api("GET", `/agents/${gather.agentId}/result?wait=240`);
  while (result.state !== "settled");
  console.log(result.outcome, result.result);
} finally {
  await api("DELETE", `/runs/${run.runId}`);
}
```

Check `outcome` before you trust `result`. Routes and bodies:
[HTTP API](https://docs.alineo.tech/docs/alineod/api-reference/http-api).

## Spawning from inside an agent

The spec needs `spawnDepth` above 0, and a setup step that installs the CLI:

```json
{
  "name": "coordinator",
  "harness": { "id": "pi", "version": "1.2.0" },
  "model": { "provider": "nvidia", "id": "nvidia/nemotron-3.5-lightning-30b-a3b" },
  "env": { "NVIDIA_API_KEY": "${NVIDIA_API_KEY}" },
  "spawnDepth": 1,
  "maxAgents": 3,
  "setup": [
    {
      "name": "install bun (the CLI runs on it)",
      "run": "curl -fsSL https://bun.sh/install | bash && ln -sf /root/.bun/bin/bun /usr/local/bin/bun"
    },
    { "name": "install alineo CLI", "run": "npm install -g alineo-cli" },
    {
      "name": "add the child spec",
      "run": "printf '%s' '{\"name\":\"reviewer\",\"harness\":{\"id\":\"pi\",\"version\":\"1.2.0\"},\"model\":{\"provider\":\"nvidia\",\"id\":\"nvidia/nemotron-3.5-lightning-30b-a3b\"},\"env\":{\"NVIDIA_API_KEY\":\"${NVIDIA_API_KEY}\"}}' > child.json"
    }
  ]
}
```

The agent then runs these in its own shell. The child starts from a copy of the agent's sandbox.

```bash
alineo spawn self child.json --prompt "Review src/auth. Report the problems." --json
```

| Flag              | Effect                                                                 |
| ----------------- | ---------------------------------------------------------------------- |
| `--prompt <msg>`  | Run one turn on the child and print the reply                          |
| `--timeout <s>`   | With `--prompt`: fail if the reply has no activity for this long       |
| `--depth <n>`     | Depth budget for this spawn                                            |
| `--max <n>`       | Descendant cap for this spawn                                          |
| `--share-sandbox` | Run the child in this sandbox. alineod only, and the run must allow it |
| `--json`          | Machine-readable output                                                |

Inside an alineod run, `--json` prints an `agentId`. Use it with `alineo prompt`, `steer` and
`stop`. Outside a run it prints a `sandboxId`, and those commands take that.
