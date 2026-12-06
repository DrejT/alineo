# durable-agent

An agent's container is removed. The agent comes back on a new container with the same Pi
session and the same files, because both live on persistent volumes.

## Setup

```bash
bunx alineo-cli init   # starts OpenSandbox in Docker (one-time setup)
export NVIDIA_API_KEY=...
```

If your account no longer serves the default model, set `NVIDIA_MODEL` to one it does serve.

## Run

```bash
bun install
bun start
```

## What it does

1. Starts a Pi agent with `"checkpoint": true` and runs a turn that writes
   `/workspace/work/note.txt`. The agent has two volumes: one at `/workspace`, one at Pi's
   session dir (`/root/.pi/agent/sessions`).
2. Removes the container with `docker rm -f`.
3. Calls `Alineo.resume()`. It finds the sandbox gone and provisions a new one from the cached
   setup snapshot, with the same volumes. `agent.restore` is `{ fromVolumes: true }`.
4. Shows that the Pi `sessionId` is unchanged and that the agent can read the file.

## With alineod

alineod does step 3 for you. Set `"checkpoint": true` in the agent spec. After the container is
lost, restart alineod: it restores the agent at boot and records `agent.restored` with
`fromVolumes: true`.

## What the volumes cover

- **Covered:** all of `/workspace`, `node_modules` included, and the harness's session dir.
  Nothing is copied after a turn: the files are on the volume as soon as they are written.
- **Not covered:** files anywhere else, including the rest of `/root`. A turn that was still
  running when the container was lost is not finished for you. Side effects of that turn may
  happen again if it is retried.
- **Where they live:** Docker volumes on the host that runs OpenSandbox. Losing that host's disk
  loses them.
- **No volumes:** an agent without `"checkpoint": true` comes back with a blank session, and
  `agent.restore` is `{ fromVolumes: false }`.
- **Cleanup:** volumes outlive the agent. `alineo volumes prune` removes those of agents that
  were closed.

The integration tests `tests/integration/volumes-restore.test.ts` and
`tests/integration/alineod-container-loss.test.ts` run these steps and assert the result.
