# Quickstart

From nothing to a first agent. You need [Docker](https://docs.docker.com/get-docker/) running and
[Bun](https://bun.sh).

## 1. Install

```bash
bun add alineo @alineo-labs/sqlite
```

## 2. Start the servers

Export your model key **first**: `init` passes it to the alineod container only when it creates the
container. These examples use an NVIDIA key.

```bash
export NVIDIA_API_KEY=nvapi-...
bunx alineo-cli init      # OpenSandbox on :8080, alineod on :4600
```

## 3. Write a spec

Save as `agents/my-agent.json`. `name`, `harness` and `model` are required.

```json
{
  "$schema": "https://marketplace.alineo.tech/spec/agent.json",
  "name": "my-agent",
  "harness": { "id": "pi", "version": "1.2.0" },
  "model": { "provider": "nvidia", "id": "nvidia/nemotron-3.5-lightning-30b-a3b" },
  "env": { "NVIDIA_API_KEY": "${NVIDIA_API_KEY}" },
  "packages": ["git", "python3"],
  "resources": { "cpu": "1000m", "memory": "2Gi" }
}
```

- `${NVIDIA_API_KEY}` is read from the host's environment. Never write a key into the file.
- Keep the Pi version pinned. Pi 1.3.0 fails on NVIDIA models with an empty reply.
- Every field: [AgentSpec](https://docs.alineo.tech/docs/agent/api-reference/agent-spec).

## 4. Run it

Save as `index.ts`, then `bun index.ts`.

```ts
import { Alineo, textOnly } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";

const adapter = new SQLiteAdapter("./.alineo/ledger.db");
const spec = await Bun.file("./agents/my-agent.json").json();
const agent = await Alineo.start(spec, { adapter });

try {
  for await (const chunk of textOnly(agent.prompt("Write and run a Python hello world."))) {
    process.stdout.write(chunk);
  }
  const { stdout } = await agent.sandbox.exec("ls -la");
  console.log(stdout);
} finally {
  await agent.close(); // always, or the container stays
}
```

The first start installs the harness and takes longer. Later starts restore a snapshot.

The same from the shell:

```bash
bunx alineo-cli start agents/my-agent.json --prompt "Write and run a Python hello world."
```

That leaves the sandbox running. List it with `bunx alineo-cli agents`, stop it with
`bunx alineo-cli stop <sandbox-id>`.

## Next

- [Examples](examples.md): permissions, credentials, memory, swarms, spawning.
- [Error codes](errors.md): what to retry.
