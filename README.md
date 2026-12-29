<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/wordmark-dark.png">
  <img alt="alineo" src=".github/assets/wordmark-light.png" width="240">
</picture>

**A control plane for swarms of sandboxed agents.**

[Docs](https://docs.alineo.tech/docs/agent) ·
[Quickstart](https://docs.alineo.tech/docs/agent/quickstart) ·
[Cookbooks](https://docs.alineo.tech/docs/cookbooks) ·
[Discord](https://discord.com/invite/XGkPu3YBH4)

[![npm](https://img.shields.io/npm/v/alineo)](https://www.npmjs.com/package/alineo)
[![CI](https://github.com/DrejT/alineo/actions/workflows/ci.yml/badge.svg)](https://github.com/DrejT/alineo/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

</div>

![A lead agent clones expressjs/cors, forks three reviewer agents from its live sandbox, pauses one and steers another mid-review, then an editor waits for all three and merges their findings.](.github/assets/demo.gif)

<sub>A swarm code review driven through alineod: one checkout, three forked reviewers, one merged
report. Sped-up replay of a real run of the
[swarm-code-review cookbook](https://docs.alineo.tech/docs/cookbooks/swarm-code-review).</sub>

## Quickstart

You need [Docker](https://docs.docker.com/get-docker/) and [Bun](https://bun.sh). Get a free Gemini key at
[aistudio.google.com](https://aistudio.google.com/apikey), then run:

```bash
export GEMINI_API_KEY=your-key
bunx alineo-cli init
bunx alineo-cli add https://marketplace.alineo.tech/agents/hello-agent.json
bunx alineo-cli start agents/hello-agent.json --prompt "Say hello and list the files in your working directory."
```

- `init` starts OpenSandbox and alineod in Docker.
- `add` saves the [hello-agent](https://marketplace.alineo.tech) spec to `agents/`.
- `start` makes a sandbox, runs [Pi](https://github.com/earendil-works/pi) in it, sends the prompt and prints the
  reply. The first start builds the sandbox, so it takes a few minutes. Later starts use a snapshot.

`start` leaves the sandbox running. Stop it with the sandbox ID that `start` prints:

```bash
bunx alineo-cli stop <sandbox-id>
```

More ready-to-run agents and swarms are in the [marketplace](https://marketplace.alineo.tech).

### Drive it from your coding agent

Add the alineo MCP server, so that your agent can start runs and spawn agents through alineod:

```bash
claude mcp add alineo -- npx -y alineo-mcp     # Claude Code
codex mcp add alineo -- npx -y alineo-mcp      # Codex CLI
```

See [MCP server](https://docs.alineo.tech/docs/alineod/mcp) for the tools it gives.

### Use it from code

Run `init` first, then:

```bash
bun add alineo @alineo-labs/sqlite
export NVIDIA_API_KEY=nvapi-...     # free key from build.nvidia.com
```

```ts
import { Alineo, textOnly, type AgentSpec } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";

const spec: AgentSpec = {
  name: "hello-agent",
  harness: "pi",
  harnessVersion: "1.2.0",
  provider: "nvidia",
  model: "nvidia/nemotron-3.5-lightning-30b-a3b",
  packages: ["python3"],
  env: { NVIDIA_API_KEY: "${NVIDIA_API_KEY}" }, // resolved from your shell
  resources: { cpu: "1000m", memory: "2Gi" },
};

const adapter = new SQLiteAdapter("./.alineo/ledger.db");
const agent = await Alineo.start(spec, { adapter });
try {
  for await (const chunk of textOnly(agent.prompt("Write and run a Python hello world script."))) {
    process.stdout.write(chunk);
  }
} finally {
  await agent.close();
}
```

Agents run Pi inside [OpenSandbox](https://opensandbox.ai) containers.
[Full quickstart →](https://docs.alineo.tech/docs/agent/quickstart)

## What you get

- **[Fork a live sandbox](https://docs.alineo.tech/docs/alineod/concepts/fan-out-gather)** — spawn a
  child agent from a running one, with the checkout and installed packages already on disk.
- **[Steer, pause, resume](https://docs.alineo.tech/docs/alineod/concepts/steering-and-pausing)** —
  redirect or freeze an agent mid-turn, no restart.
- **[Survive a crash](https://docs.alineo.tech/docs/alineod)** — alineod replays its ledger and
  reattaches to in-flight turns, so the daemon can die without losing the swarm.
- **[Gate what agents can do](https://docs.alineo.tech/docs/agent/concepts/permissions)** —
  hold risky tool calls and network egress for human approval.
- **[Audit everything](https://docs.alineo.tech/docs/core)** — every exec and tool call lands in a
  durable SQLite or Postgres ledger.

<details>
<summary><b>Packages</b></summary>

| Package                                               | Description                                                 |
| ----------------------------------------------------- | ----------------------------------------------------------- |
| [`alineo`](packages/agent)                            | Run Pi coding agents in sandbox containers                  |
| [`alineo-cli`](packages/cli)                          | Local setup, spec management, agent session lifecycle       |
| [`@alineo-labs/sandbox`](packages/sdks/typescript)    | Sandbox client — `Sandbox`, `SandboxHandle`, `ExecHandle`   |
| [`@alineo-labs/workflow`](packages/workflow)          | Lazy pipeline builder — retry, branching, fan-out, parallel |
| [`@alineo-labs/sqlite`](packages/adapters/sqlite)     | SQLite storage adapter (local dev, zero infra)              |
| [`@alineo-labs/postgres`](packages/adapters/postgres) | Postgres storage adapter (production)                       |
| [`@alineo-labs/otel`](packages/adapters/otel)         | OpenTelemetry hooks adapter                                 |
| [`@alineo-labs/flue`](packages/adapters/flue)         | Flue runtime adapter — run Flue workflows against a sandbox |

</details>

<details>
<summary><b>Agent Skills</b></summary>

alineo ships a `SKILL.md` at `.agents/skills/alineo/` — a curated SDK/CLI reference that AI coding
agents can load directly, installable with the [Skills CLI](https://skills.sh):

```bash
npx skills add DrejT/alineo --skill alineo
```

</details>

Agent products give you one agent. Sandbox providers give you a box. alineo is the layer between them: it runs many agents, keeps a record of what each one did, and lets a person stay in control. It is fully open source under Apache 2.0, runs locally with no account, and has no closed control plane.

## Community

[Discord](https://discord.com/invite/XGkPu3YBH4) ·
[Issues](https://github.com/DrejT/alineo/issues) ·
[Contributing](CONTRIBUTING.md) · Apache 2.0
