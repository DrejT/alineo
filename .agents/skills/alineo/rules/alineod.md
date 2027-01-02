# alineod (the swarm daemon)

alineod is a separate HTTP+SSE process (Bun + Elysia + `bun:sqlite`, image `ghcr.io/drejt/alineod`,
port 4600) that drives the `Alineo` SDK server-side to run many agents as one swarm. `alineo init`
starts it. Full docs: <https://docs.alineo.tech/docs/alineod>
(`apps/docs/content/docs/alineod/`), API detail: `apps/alineod/README.md`.

The wire contract is Zod in `apps/alineod/src/schema.ts`, derived from `@alineo-labs/schema`.
From outside, use `curl`, a script (`apps/alineod/scripts/`) or the MCP server below: there is no
`alineo run` command. From **inside** a sandbox that alineod made, the CLI does talk to it (see
[Agent API](#agent-api-calls-from-inside-a-sandbox)).

## Model

- **Run** — a tree of agents under one root. `POST /runs {spec, prompt?, budget?, closeWhen?}`.
  The response returns `provisioning`; poll for the real state.
- **Agent** — a node in the tree. Children are spawned by the parent (or by a client) with
  `POST /runs/:runId/agents`.
- **Ledger** — a single append-only `ledger` table is the source of truth. `agents` and `handles`
  are caches rebuilt from it by `projection.ts` (crash-only design). Every state change goes
  through `engine/emit.ts`; changes there stay strictly additive.

## HTTP surface

Paths follow `/{subjects}/:id/{verb}` and are checked in CI.

| Route                                                                                     | Does                                                                                                                                          |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /runs`, `GET /runs`, `GET /runs/:id`, `DELETE /runs/:id`                            | create / list / inspect / close a run                                                                                                         |
| `GET /runs/:id/events`                                                                    | SSE stream of the run's events (`Last-Event-ID` resumes)                                                                                      |
| `POST /runs/:id/await`                                                                    | wait on a set of agents (`settled`/`all`/`any`/`quorum`)                                                                                      |
| `POST /runs/:id/agents`                                                                   | spawn an agent (optionally with `waitFor`, `notifyOn`)                                                                                        |
| `GET /agents/:id`, `/agents/:id/transcript`, `/agents/:id/await`, `/agents/:id/result`    | inspect / read / wait                                                                                                                         |
| `POST /agents/:id/prompt` · `steer` · `pause` · `resume` · `stop`                         | drive an agent. `pause`/`resume`/`stop`/`steer` take `idempotencyKey`; `pause`/`resume`/`stop` take `scope: "agent"` (default) or `"subtree"` |
| `POST /agents/:id/permission`                                                             | answer a `permission.requested`                                                                                                               |
| `POST/GET /runs/:id/board`, `GET /runs/:id/board/agents`, `.../board/:postId`             | the run's message board                                                                                                                       |
| `POST /agents/:id/notify-on`, `GET /agents/:id/inbox`, `POST .../inbox/deliver`           | parent notification                                                                                                                           |
| `GET/PUT/DELETE /agents/:id/memory[/:key]`, `POST/GET .../facts`, `POST .../compactions`  | agent memory                                                                                                                                  |
| `POST/GET /triggers`, `GET/DELETE /triggers/:id`, `.../pause`, `resume`, `fire`, `events` | [triggers](#triggers). `POST /hooks/:key` is the webhook URL                                                                                  |
| `GET /health`                                                                             | liveness                                                                                                                                      |

## Budgets and run lifetime

- `budget: { spawnDepth, maxAgents }` on `POST /runs` overrides the spec's own values.
- `budget` on a **spawn** can only lower what the parent has left. The child gets the value minus 1,
  so `spawnDepth: 0` refuses the child.
- `maxAgents` counts the whole subtree under every ancestor. A spawn past it is refused with
  `409 LIMIT_EXCEEDED`. A spawn with no depth left returns `202` and the child ends
  `budget-exceeded`.
- `closeWhen: "explicit"` (default) keeps a run open until `DELETE`. `"quiescent"` closes it the
  moment every agent is terminal with nothing left to deliver.
- Provisioning goes through admission control, so a fan-out cannot exceed what the host can start.
  `ALINEOD_ADMISSION_MIN_FREE_MB` also holds a spawn until the host has that much free memory.
- `pause`/`resume`/`stop` against the same agent are serialized; the `idempotencyKey` makes a
  retried command (or a retried spawn) return the original result instead of repeating it.
  `scope: "subtree"` acts on an agent and every descendant (pause parents-first, resume
  children-first, stop leaves-first).
- `steer` with `scope: "subtree"` sends one message to the parent, which redirects its children.
  A `claude-code` agent cannot be steered (`501`, or `502` when its loop runs in alineod).

## Agent API (calls from inside a sandbox)

With `ALINEOD_AGENT_URL` set (`alineo init` sets it), alineod gives each agent that URL and a
run-scoped `ALINEO_AGENT_TOKEN`, served on port 4601. The `alineo` CLI in the sandbox then uses it:
`spawn`, `agents`, `prompt`, `steer`, `stop`, `post` and `board`. Those commands take an
**`agentId`**, not a `sandboxId`. An agent reaches only itself and the agents below it, and budgets
and tenant limits apply. Without the variable, the CLI calls OpenSandbox directly.

## Where the loop runs

By default the harness loop runs in the sandbox. With `ALINEOD_LOOP=host` (experimental), the loop of
a Pi or Claude Code agent runs in alineod, and the sandbox is made at the first tool call. A prompt
sent during a turn is refused with `AGENT_BUSY`. Page: <https://docs.alineo.tech/docs/alineod/concepts/where-the-loop-runs>.

## Access control

With `ALINEOD_AUTH_TOKEN`, every request except `GET /health` needs a bearer token. Everyone with
that one secret is one tenant. An embedding app can name tenants, and then a tenant sees only its own
runs. With authentication off, anyone who reaches alineod controls every run. See
<https://docs.alineo.tech/docs/alineod/deployment>.

## Triggers

A trigger is a stored rule: when its source fires, alineod starts a run from a fixed spec, with no one
watching. There is no CLI command. Use the HTTP API or the `trigger_*` MCP tools.

```bash
curl -X POST localhost:4600/triggers -H 'content-type: application/json' -d '{
  "name": "nightly-triage",
  "source": { "kind": "schedule", "cron": "0 2 * * *", "timezone": "Europe/Berlin" },
  "action": {
    "spec": {
      "name": "triage",
      "harness": "pi",
      "model": { "provider": "nvidia", "id": "nvidia/nemotron-3.5-lightning-30b-a3b" },
      "env": { "NVIDIA_API_KEY": "${NVIDIA_API_KEY}" }
    },
    "prompt": "Triage the issues opened since {{scheduledFor}}."
  },
  "policy": { "maxActiveRuns": 1, "maxRunsPerDay": 2 }
}'
```

- Sources: `schedule` (`cron` or `everyMs` of at least 60000), `webhook` and `event`.
- Webhook and event triggers **start paused**: `POST /triggers/:id/resume`.
- A webhook trigger returns a secret `webhookPath` once. Add `hmac` to also require a signature.
- `maxActiveRuns` and `maxRunsPerDay` are required. They cap runs, **not cost**.
- A spec that waits for a person is refused unless `policy.allowHolds` is `true`.
- `{{payload}}` in the prompt takes the incoming body. It is data, not a security boundary.
- `POST /triggers/:id/fire` tests one, also while paused. `GET /triggers/:id` lists fires and skips.
- A trigger pauses itself after repeated failed runs.

Full page: <https://docs.alineo.tech/docs/alineod/concepts/triggers>.

## Fan-out and gather

`waitFor: { agents, mode, k?, onDepFailure?, deadlineSec?, onDeadline? }` on a spawn (or
`POST /runs/:id/await`). Modes: `settled` (all terminal, any outcome), `all` (all succeeded),
`any` (first to settle), `quorum` (k successes). Dependency outputs are written into the waiting
agent's sandbox at `/inputs/*.txt` and `/inputs.json`. `notifyOn` delivers a notice to a parent's
inbox when a child settles or is blocked.

## Supervision

`onFailure` / `maxRetries` / `maxConsecutiveFailures` on the spec — see
[Agent SDK § Failure policy](agent-sdk.md#failure-policy). Under alineod a `blocked` agent holds
its sandbox and connection; resolve with `prompt` (retry, optionally with corrective text) or
`stop`, and the **parent** is told through its inbox. A dead bridge is restarted in place, a
reattach is retried once, and an agent that cannot be brought back ends `lost`.

An upstream API error ends a turn early. alineod must record that as a failure, not `success`
(fixed in #296) — if a run "succeeds" with empty output, check the transcript and the model
(see [Troubleshooting](troubleshooting.md)) before trusting the status.

## The durability contract

Do not say "durable" where the docs say "resumable". The table below is the claim; anything not
in it is not built. Authoritative page: <https://docs.alineo.tech/docs/alineod/concepts/durability-contract>.

| Layer                             | alineod crash | Container loss / reboot                                                                                                                  | Disk or host loss                                                   |
| --------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Sandbox session (`client.resume`) | yes           | yes, to last `sb.checkpoint()`                                                                                                           | no                                                                  |
| Agent SDK (`reattach`/`resume`)   | yes           | yes, to last completed turn, from the agent's volumes                                                                                    | no                                                                  |
| alineod swarm                     | yes           | yes, to last completed turn **for specs with `checkpoint: true`**; otherwise the agent returns on a fresh container with a blank session | no                                                                  |
| Agent memory                      | yes           | yes (keyed by agent identity)                                                                                                            | no — one SQLite file, back it up (`apps/alineod/scripts/backup.ts`) |

Known gaps: agents' volumes are not backed up, so a new machine restores them blank; one alineod
instance per database; specs with `approval: "hold"` credential bindings cannot be restored onto a
fresh container (agent ends `lost`); volumes are owned by root, so non-root agents may not write them. Side effects
are **at-least-once**, not exactly-once.

### The three "snapshots"

| Name              | Taken                                  | Carries                                               |
| ----------------- | -------------------------------------- | ----------------------------------------------------- |
| Setup snapshot    | once per spec, by `Alineo.start()`     | packages + setup steps; an _empty_ conversation       |
| Agent volumes     | always current when `checkpoint: true` | `/workspace` + harness session — **the conversation** |
| `sb.checkpoint()` | explicitly, Core SDK                   | whole container, for exec replay                      |

## Memory

Every agent alineod starts, resumes or reattaches is handed one shared, durable `@alineo-labs/memory`
(SQLite working memory plus optional semantic store) via `engine/memory.ts`. A spawned child gets a
fork of its parent's scope. Scope is the agent's identity (`resourceId`, `teamId`), not its sandbox,
which is why it survives container loss.

## MCP server (`alineo-mcp`)

`packages/mcp` exposes alineod to MCP clients as `{subject}_{verb}` tools: `init`, `spec_add`,
`spec_list`, `spec_get`, `spec_remove`, `run_start`, `run_list`, `run_get`, `run_watch`, `run_stop`, `agent_spawn`,
`agent_get`, `agent_prompt`, `agent_steer`, `agent_pause`, `agent_resume`, `agent_stop`,
`result_get`, `agent_await`, `run_await`, `transcript_get`, `notify_add`, `inbox_list`,
`inbox_deliver`, `memory_list`, `memory_get`, `memory_set`, `memory_remove`, `fact_add`,
`fact_list`, `compaction_start`, `trigger_add`, `trigger_list`, `trigger_get`, `trigger_remove`,
`trigger_pause`, `trigger_resume`, `trigger_fire`, `board_list`, `board_post`, `board_get`, `task_add`, `task_list`, `task_get`, `task_release`, `permission_answer`
(`always` only with `ALINEO_MCP_ALLOW_ALWAYS=1`). It needs alineod reachable at `ALINEOD_URL` (default `http://127.0.0.1:4600`);
`init` starts OpenSandbox + alineod locally. Its stdout is the JSON-RPC channel, so anything it
logs is collected, never printed.

## Docs-for-agents

`apps/docs-mcp` (`alineo-docs`) serves `search_docs` / `get_doc` / `list_docs` over
docs.alineo.tech. Read-only — it does not run sandboxes.
