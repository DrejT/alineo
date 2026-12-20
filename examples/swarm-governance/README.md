# swarm-governance

The rules alineod enforces on a swarm, shown over plain HTTP with no SDK:

| Step | What happens                                                                                                                                                                                    |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | A run starts with a lead agent: `spawnDepth: 2`, `maxAgents: 2`, `permissions: { default: "ask", disabledTools: ["write"] }`.                                                                   |
| 2    | A child asks for a budget of 50 / 50 and an allow-all policy with an empty `inherited` chain. `GET /agents/:id` shows it recorded with 1 / 1, and with the lead's policy as an inherited layer. |
| 3    | A second child is accepted. A third gets `409 LIMIT_EXCEEDED`: the lead allows two agents below it in total.                                                                                    |
| 4    | With `NVIDIA_API_KEY` set, the lead's `bash` call waits for approval. The script reads `permission.requested` from the run's event stream and answers it with `POST /agents/:id/permission`.    |

Steps 1–3 make no model call. See [Governance](https://docs.alineo.tech/docs/alineod/concepts/governance) for the rules.

## Setup

```bash
bunx alineo-cli init   # starts OpenSandbox and alineod in Docker (one-time setup)
```

`alineo init` passes `NVIDIA_API_KEY` from your shell into alineod, so set it first to run step 4.

## Run

```bash
bun examples/swarm-governance/index.ts
```

Set `ALINEOD_URL` when alineod is not on `http://localhost:4600`.

## Expected output

```
run r_…, lead a_…: provisioning...

child asked for 50 / 50, recorded with 1 / 1
child's permissions: {"default":"allow","rules":[],"disabledTools":[],"restrictToTools":[],"inherited":[{"default":"ask","rules":[],"disabledTools":["write"],"restrictToTools":[]}]}

second child: 202
third child: 409 LIMIT_EXCEEDED: limit reached: agent a_… allows 2 agents below it, and 2 already exist.

lead asks to run: echo governed
approved: 200
lead's reply (success): governed

closed r_…
```
