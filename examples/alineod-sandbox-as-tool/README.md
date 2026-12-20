# alineod-sandbox-as-tool

Run a Pi agent's loop in alineod and use the sandbox only as a tool. The sandbox is made at the agent's first tool call, and the model key never enters it.

## Setup

```bash
bunx alineo-cli init   # starts OpenSandbox in Docker (one-time setup)
```

Start alineod with the loop in alineod, from the repo root:

```bash
ALINEOD_PI_LOOP=host NVIDIA_API_KEY=... bun apps/alineod/server.ts
```

## Run

```bash
bun install
ALINEOD_URL=http://localhost:4600 bun start
```

## What it does

1. Starts a run whose first turn calls no tool. The turn settles, and the agent has no sandbox.
2. Prompts the agent to run a command. alineod makes the sandbox now, at the first tool call.
3. The command prints a variable from the spec's `env` and the model key. The spec variable is there. The model key is `unset`: it stays in alineod.
4. Deletes the run, which closes the sandbox and deletes the stored conversation.

See [Where the loop runs](https://docs.alineo.tech/docs/alineod/concepts/where-the-loop-runs).
