# alineod-egress-hold

A network hold answered through alineod, over plain HTTP with no SDK:

| Step | What happens                                                                                                                                                                                                                       |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | A run starts with an agent whose `GITHUB_TOKEN` binding has `approval: "hold"`. `api.github.com` starts denied at the sandbox's egress sidecar, and the credential is not registered.                                              |
| 2    | The agent runs `curl` against `api.github.com`. The sidecar denies it (`000`) and reports the host to alineod's agent API. alineod records `permission.requested` with `requestId: "egress:api.github.com"` and `tool: "network"`. |
| 3    | The script reads that event from the run's stream and answers it with `POST /agents/:id/permission` (`once`).                                                                                                                      |
| 4    | The agent runs the same `curl` again. It reaches GitHub, with the credential injected at the sidecar: the secret is never in the sandbox. The demo credential is not a real token, so GitHub answers `401`.                        |

The ledger records who answered on `permission.resolved` when your `authenticate` function returns an `actor`. See
[Governance](https://docs.alineo.tech/docs/alineod/concepts/governance#network-holds).

## Setup

```bash
bunx alineo-cli init   # starts OpenSandbox and alineod in Docker (one-time setup)
```

`alineo init` passes `NVIDIA_API_KEY` from your shell into alineod, so set it first. OpenSandbox's
`~/.config/alineo/server.toml` must have `egress.mode = "dns+nft"`, the `alineo init` default.

To hold a real token, set `credential` to `"${GITHUB_TOKEN}"` in `index.ts` and give alineod a `GITHUB_TOKEN`.

## Run

```bash
bun examples/alineod-egress-hold/index.ts
```

Set `ALINEOD_URL` when alineod is not on `http://localhost:4600`.

## Expected output

```
run r_…, agent a_…: provisioning...

before approval: 000
alineod recorded: network api.github.com (requestId egress:api.github.com)
approved once: 200
after approval: 401

closed r_…
```

`tests/integration/alineod-egress-hold.test.ts` runs this script against a fresh alineod and checks each line.
