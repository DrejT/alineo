# @alineo-labs/schema

## 0.14.1

### Patch Changes

- c8c2d8e: Add `HealthResponse`, the shape of alineod's `GET /health`: `{ ok, version, commit }`, where `commit` is the git commit of the alineod image, or `null` when alineod runs from source.
- 9fdba69: `TriggerView` has `harness` and `model`: the harness and model id of the spec that the trigger starts. `GET /triggers/:id` and `GET /triggers` return them. The rest of the spec stays hidden, because its `env` can hold literal values.

## 0.14.0

### Minor Changes

- 2d2e81e: `alineo init` now sets up a first agent when it runs in a terminal. It asks which harness (Pi, Claude Code or Codex) and which model provider to use, asks for the key when it is not in the environment, and saves the key to `~/.config/alineo/credentials` with mode 0600 (the file never exists with wider permissions). For Pi, "Other provider" lists the providers that Pi 1.12.0 reads a key for, and the Pi agents that `init` writes pin that version. Then it adds the agent spec to the new `agents` map of `alineo.config.json` under its name, makes it the new `defaultAgent`, and offers to send a first prompt. `alineo start --prompt "..."` with no spec path starts the default agent, and `alineo prompt` finds it again. Flags (`--harness`, `--provider`, `--model`, `--name`) answer the questions without a terminal, and `--no-agent` skips the setup. Every command reads the saved keys, and `init` now also forwards `CLAUDE_CODE_OAUTH_TOKEN` and `CODEX_API_KEY` to alineod, and warns when alineod was created without the agent's key. `alineo start --prompt <msg>` no longer reads the prompt as the spec path.

## 0.13.0

### Minor Changes

- 5db7b43: A task queue for each alineod run, and board posts that agents can rank.

  - `alineo task add|list|get|claim|release|complete|fail` inside a sandbox alineod made. A claim is
    exclusive: of two agents that claim one task, one gets it and the other gets `TASK_TAKEN`. An agent
    holds one task at a time, and its task goes back to the queue when it ends.
  - `alineo post --kind finding|failed|result|question --ref <post-id>`, and `alineo board search "<words>"`,
    which returns at most 8 posts ranked by relevance and by how often other posts cite them.
  - MCP tools `task_add`, `task_list`, `task_get` and `task_release`. `board_list` takes `q` and `kind`.
  - New event types `task.added`, `task.claimed`, `task.released`, `task.completed` and `task.failed`,
    and `kind` and `refs` on `board.posted`.
  - `GET /runs/:runId` returns `usage`: the model cost and tokens of the run's agents.

## 0.12.0

### Minor Changes

- 3ff78a8: `CreateTriggerResponse` has an optional `warnings` list. alineod fills it when a trigger's spec has a `spawnDepth` but the daemon has no agent API (`ALINEOD_AGENT_URL`), so spawns in its sandboxes would not go through alineod.

## 0.11.0

### Minor Changes

- 071c127: A per-trigger cost cap.

  - `@alineo-labs/schema`: `agent.ended` has an optional `usage` (`costUsd`, `tokens`), the running total of the agent's session as its harness reports it. A trigger policy takes `maxCostUsdPerDay`, a trigger view has `costUsd24h`, and `trigger.skipped` has the reason `cost`.
  - `alineo-mcp`: `trigger_add` takes `policy.maxCostUsdPerDay`.

## 0.10.0

### Minor Changes

- 21d5591: Triggers: alineod can start a run on a schedule, when a webhook arrives, or when another event is written.

  - `@alineo-labs/schema`: the `trigger` subject and the `fire` verb, the `trigger.added`, `removed`, `paused`, `resumed`, `fired`, `queued` and `skipped` events, an optional `triggerId` on `run.started`, and the trigger request and response shapes.
  - `@alineo-labs/errors`: `TRIGGER_NOT_FOUND`.
  - `alineo-mcp`: `trigger_add`, `trigger_list`, `trigger_get`, `trigger_remove`, `trigger_pause`, `trigger_resume` and `trigger_fire`.

## 0.9.1

### Patch Changes

- 5df26c1: `AgentSpecSchema` now carries a description for every field. The published JSON Schema is generated from it, so an editor explains each field on hover.

## 0.9.0

### Minor Changes

- f47e21b: A child can run in its parent's sandbox: `sandbox: "parent"` on `POST /runs/:runId/agents` (`agent_spawn`, `alineo spawn --share-sandbox`), when the run was created with `allowSharedSandbox`. The agents share files, network rules and credentials, and have no isolation from each other. Only for agents whose loop runs in alineod.

## 0.8.0

### Minor Changes

- b03551a: `alineo-mcp` exposes the alineod routes it was missing: 17 new tools, 35 in all.

  - Waits: `agent_await` (subtree quiescence) and `run_await` (`settled` / `all` / `any` / `quorum`), so a client blocks server-side instead of polling `run_get`.
  - Records: `transcript_get`.
  - Messaging: `notify_add`, `inbox_list`, `inbox_deliver`.
  - Memory: `memory_list`, `memory_get`, `memory_set`, `memory_remove`, `fact_add`, `fact_list`, `compaction_start`.
  - Message board: `board_list`, `board_post`, `board_get`.
  - Permissions: `permission_answer`. `always` needs `ALINEO_MCP_ALLOW_ALWAYS=1`.
  - `agent_spawn` takes `notifyOn`, and `waitFor` as an object (`mode`, `k`, deadline) as well as a list.
  - `agent_steer`, `agent_pause`, `agent_resume` and `agent_stop` take an optional `scope: "subtree"`, which returns alineod's per-member result, and an `idempotencyKey`.

  `@alineo-labs/schema` adds `set` to `VERBS` for `memory_set` (`PUT /agents/:id/memory/:key`) and `answer` for `permission_answer`.

## 0.7.0

### Minor Changes

- 7042452: A message board for the agents of an alineod run. `alineo post` and `alineo board` work inside a sandbox alineod
  made. Adds the `board.posted` event, the `board` subject, the `post` verb, the board's wire schemas and the
  `POST_NOT_FOUND` and `RUN_CLOSED` error codes.

## 0.6.0

### Minor Changes

- 497f4b0: New event `agent.prompted`, with the message a turn was started with. alineod now retries a cut-off follow-up prompt with its own text. Before, it sent the prompt the agent was spawned with, and could report success for a task that was never finished.
- a186543: `agent.spawned` can carry `loop` (`sandbox` or `host`): where the agent's loop runs. `agent.prompted` can carry `turnId`: the name of a turn whose loop runs in alineod, so a restart reads on in the same turn.

## 0.5.0

### Minor Changes

- 5b3af91: `tool.started` and `tool.ended` gain an optional `backfilled` flag. alineod sets it on the tool calls it records from Pi's message history after it stopped reading a quiet stream, which before went unrecorded.
- bbebdb1: New event `agent.policy_narrowed`: alineod records it after `agent.spawned` when the parent's permissions changed the child's, with the child's `requested` and `effective` policy.

## 0.4.0

### Minor Changes

- 33960ea: `GET /agents/:agentId` (and every agent in `GET /runs/:runId`) shows what governs the agent: `spawnBudget` and `maxAgentsBudget`, the limits it has left after any clamp, and `permissions`, the policy it runs under with its `inherited` layers. New fields on `AgentView`.
- 0d6421a: Agents with `checkpoint: true` now keep `/workspace` and their harness session on persistent volumes instead of a tarball written after every turn.

  - **`alineo` (breaking):** a lost container is replaced by a new one that mounts the same volumes, so the harness continues its session with every file in `/workspace`, `node_modules` included. `agent.restore` is now `{ fromVolumes: boolean }` (was `{ checkpointTurn }`), and `agent.volumes` lists the agent's volumes. A `spawn()` child gets its own volumes, seeded with a copy of the parent's `/workspace`. Removed: `takeCheckpoint`, `checkpointsPath`, `pruneRemoteCheckpoints`, the checkpoint constants and `CheckpointRecord`, `findCheckpoints`, `findLatestCheckpoint`, `fetchCheckpoint`, `pickRestorable`, `extractCheckpoint`, `restoreCheckpoint`, and the `blobStore` option of `resume()` / `reattach()`. Files in `/root` outside the harness session dir are no longer kept. An agent from before this release whose container is gone comes back blank: its tarballs are not read.
  - **`@alineo-labs/provider` (breaking for provider implementers):** `CreateSandboxRequest.volumes` and a new required `volumes` capability.
  - **`@alineo-labs/schema`:** `agent.restored` carries `fromVolumes`. `checkpointTurn` is optional and kept for old rows. `agent.checkpointed` is no longer emitted.
  - **`alineo-cli`:** new `alineo volumes list|prune` removes the volumes of agents that were closed. OpenSandbox has no API to delete them. Run it on the sandbox host.
  - **`@alineo-labs/core`, `@alineo-labs/sandbox`:** `volumes` on `client.sandbox()`, `restoreSnapshot()` and `fork()`, recorded on `sandbox.created`; `SandboxDetails.volumes`; `volumeUsage()`.
  - **`@alineo-labs/opensandbox`:** maps volumes to `pvc` volumes that are created when missing and kept by default.
  - **`@alineo-labs/sqlite`, `@alineo-labs/postgres`:** read `volumes` into `SandboxDetails`.

  alineod: the per-turn checkpoint, `ALINEOD_CHECKPOINT_CONCURRENCY` and `ALINEOD_BACKUP_REMOTE_MIN_AGE_MS` are gone. The backup bucket holds alineod's databases, not agent files: losing the sandbox host restores agents with a blank session (`fromVolumes: false`).

- 3ca8afc: alineod can now require authentication and keep tenants apart, so anyone can serve alineo's MCP to their own users.

  `@alineo-labs/schema`: the `run.started` event takes an optional `tenantId`, and the wire contract adds `RunSummary` and `ListRunsResponse` for the new `GET /runs`.

  `alineo-mcp`: a new `run_list` tool lists your runs, newest first. The client sends `Authorization: Bearer` from `ALINEOD_API_KEY` when it is set, and `AlineodClient` takes `apiKey` or a per-call `authorization` function. With neither set, nothing changes.

  `alineo-mcp` can now be served to other people. `alineo-mcp --http` serves streamable HTTP in a remote mode: no `init`, no local files in `spec_add` (an inline `spec`, or a public https `url` that is checked against private addresses, redirects and size), specs kept in a `SpecStore`, and the caller's own `Authorization` header forwarded to alineod. A request with no header is refused unless `--allow-anonymous` is set. There is a new `spec_get` tool. `alineo-mcp/server` exports `buildServer`, `createHttpMcp`, `serveHttp`, `MemorySpecStore` and `fetchPublicJson` for a program that serves the MCP itself.

  `@alineo-labs/errors`: two new codes, `LIMIT_EXCEEDED` (429) and `TENANT_SUSPENDED` (403), for alineod's optional per-tenant limits and kill switch.

- 2ba5a02: A spawned agent can tighten its parent's permissions, never loosen them. On spawn, the child keeps its own policy and gets an `inherited` chain: its parent's policy, then the parent's own chain. Every tool call gets the strictest answer of all the layers: `deny` over `ask` over `rate_limit` over `allow`. A tool that any layer disables or leaves out of `restrictToTools` is hidden. Whatever `inherited` a child spec brings is replaced from the parent, so an agent that writes its child's spec cannot drop a layer.

  This is a behaviour change. Before it, a child's own `permissions` replaced its parent's. Spawning a child that sets its own permissions under a parent that has some now logs a warning that explains the change. New exports: `narrowPermissions(parent, child)`, and `Alineo.permissions`. The Pi gate, the Claude Code bridge and the Codex bridge all apply the layers.

- 816c68a: alineod records who did what. `authenticate` may return `actor` (an email or user id) alongside `tenantId`. `run.started` records the actor, and `GET /runs` and `GET /runs/:runId` (and so MCP `run_get`) return it. `agent.spawned` records the actor of an operator-API spawn. New route `POST /agents/:agentId/permission` answers a permission request from an agent's gate, which alineod could not do before. The `permission.resolved` event that follows records the actor who answered. New schema: `PermissionBody`. New optional event fields: `run.started.actor`, `agent.spawned.actor`, `permission.resolved.actor`. New field: `actor` on `RunSummary` and `TreeView`.

## 0.3.0

### Minor Changes

- bd29bac: A restore from a gone container now says what it restored. alineod emits `agent.restored` with `oldSandboxId` and `checkpointTurn` right after `agent.provisioned`. `checkpointTurn` is `null` when the agent had no checkpoint and came back with a blank session. Before this, a restore from a checkpoint and a restore with nothing looked the same in the event stream.

  The SDK adds `Alineo.restore` (`{ checkpointTurn: number | null }`), set by `resume()` and `reattach()` when they return an agent on a fresh sandbox, and the `AgentRestore` type.

- d55be76: Add Claude Code as a second harness, driven through the Claude Agent SDK.

  - Set `"harness": "claude-code"` in an agent spec. `harnessVersion` pins the
    `@anthropic-ai/claude-agent-sdk` version. `model` is a Claude model id and the API key goes in
    `env` as `ANTHROPIC_API_KEY`.
  - A permission policy gates tool calls: `canUseTool` is parked as a `permission_request`, and
    `agent.resolvePermission()` answers it. Claude's own read-only tools do not ask in `"ask"` mode.
  - `steer`, `followUp` and `compact` are not available (the adapter declares them `false`).
    `fork` is: `adapter.forkAt(messageId)`, with the `messageId` of a `message_start`.
  - `ClaudeCodeAdapter` and `CLAUDE_CODE_CAPABILITIES` are exported and `@experimental`.
  - `HarnessAdapter` gains `forkAt`, present when `capabilities.fork` is `true`.

- d55be76: Add Codex as a third harness, driven through `codex app-server`.

  - Set `"harness": "codex"` in an agent spec. `harnessVersion` pins `@openai/codex`. `model` is an
    OpenAI model id and the key goes in `env` as `OPENAI_API_KEY`.
  - `steer` (`turn/steer`), `compact` (`thread/compact/start`) and `forkAt` (`thread/fork`) work.
    Fork granularity is the turn: every message of a turn has the turn id as its `messageId`.
    `followUp` is not available.
  - A permission policy gates command and file-change approvals. Codex asks for each one and the
    bridge answers from the same policy as the other harnesses, parking the ones that need a human
    as a `permission_request`.
  - `HarnessAdapter` gains an optional `compact`, present when `capabilities.compact` is `true`.
  - `CodexAdapter` and `CODEX_CAPABILITIES` are exported and `@experimental`.

- 28f693f: Checkpoints can now be kept off the machine. Pass a `BlobStore` to `takeCheckpoint()` and each tarball is uploaded to it as well as written to the host disk, and `agent.checkpointed` gains `remoteRef` (where the object is) and `uploadError` (why an upload failed, when one was tried). `S3BlobStore` covers S3, R2 and MinIO through `Bun.S3Client`. `MemoryBlobStore` is a fake for tests.

  `Alineo.resume()` and `Alineo.reattach()` take the same `blobStore` option. When the sandbox is gone and the host's own checkpoint file is gone too, the restore downloads the checkpoint, and if it cannot read the newest one it tries the next older one before it falls back to a blank session.

  New exports: `BlobStore`, `S3BlobStore`, `MemoryBlobStore`, `findCheckpoints`, `fetchCheckpoint`, `pickRestorable`, `extractCheckpoint`, `pruneRemoteCheckpoints`.

  Nothing changes unless you pass a store. A failed upload never fails a checkpoint.

- d55be76: Let `harness` and `model` in an agent spec carry their own version and provider.

  ```json
  {
    "harness": { "id": "codex", "version": "0.162.1" },
    "model": { "provider": "openai", "id": "gpt-5-codex" }
  }
  ```

  - `harness` is an id or `{ id, version }`. `model` is an id or `{ provider, id }`. The string forms
    are unchanged and not deprecated.
  - The top-level `harnessVersion` and `provider` still work and are **deprecated**: use
    `harness.version` and `model.provider`. `validateAgentSpec()` logs one warning per spec and field.
  - Setting both spellings to different values is an error, not a silent pick.
  - `claude-code` runs on `anthropic` models and `codex` on `openai`. A spec that names another
    provider with one of those harnesses is rejected, where it was ignored before. Pi is unchanged.
  - `validateAgentSpec()` returns the flat `AgentSpec` the runtime reads. The new `AgentSpecInput`
    is what an author may write, and `normalizeAgentSpec()` converts one to the other.

### Patch Changes

- d55be76: Carry error codes across the alineod wire.

  - `agent.ended`, `agent.turn_failed`, and `agent.supervision_needed` events gain an optional
    `errorCode` beside `error`. The old fields are unchanged.
  - alineod HTTP error bodies gain an optional `code` beside `error`. A response with no
    applicable code is unchanged.
  - A failure that arrives only as text, such as a model provider's `429`, is classified with
    `errorCodeFromText()` into `MODEL_RATE_LIMITED` or `MODEL_UNAVAILABLE`.
  - `alineo-cli` telemetry reports the alineo error code as `errorClass` when the error has one,
    and the class name otherwise.
  - `alineo-mcp` surfaces `code` on `AlineodError` and names it in a tool's error text.

- d55be76: Say how a command ended, and let a caller abort it.

  - `ExecResult` gains optional `durationMs`, `killed`, `signal`, and `timedOut`. A command that a
    signal ended is `killed` with the `signal` execd reported. It is `timedOut` when it was killed
    after running for `timeoutMs`. A timeout and a kill from inside look the same on the wire, so
    `timedOut` is a best guess from the elapsed time: a kill that lands close to the limit reads as a timeout. A command that exits non-zero on its own is none
    of these.
  - `ExecOptions.signal`: an `AbortSignal`. On abort the call rejects with the signal's reason
    (`AbortError` by default) and execd is asked to interrupt the command, best effort. A signal that
    is already aborted rejects before anything is sent.
  - `exec.completed` records `durationMs`, `killed`, `signal`, and `timedOut` when they apply.
    A row for an ordinary command is unchanged.
  - `SSEEvent.error` types `ename` and `traceback`, which execd was already sending.

- d55be76: Pick the sandbox provider from `alineo.config.json`, in the CLI and in alineod.

  - `alineo.config.json` gains `provider`. It defaults to `"opensandbox"`, which is the only
    provider today, so a file without the key behaves as before. `ALINEO_PROVIDER` overrides it.
    `alineo init` writes the key into a new file and never rewrites an existing one.
  - `@alineo-labs/sandbox` exports `providerFromConfig()` and `clientFromConfig()`. An unknown id
    throws `INVALID_ARGUMENT` and names the known ids.
  - Every CLI command and the agent runtime build their client through `clientFromConfig()`, so no
    call site names OpenSandbox.
  - A provider that declares it cannot enforce egress is refused before the approval listener
    starts, with `CAPABILITY_UNSUPPORTED`.
  - The leak check (`apps/alineod/scripts/sandbox-leaks.ts`) lists and deletes sandboxes through
    the provider instead of calling the OpenSandbox REST API.

- d55be76: Carry the sandbox provider through to alineod's agent view.

  - `SandboxHandle.provider` reports the provider that owns the sandbox. The client that created the
    handle sets it. The `alineo` package re-exports `DEFAULT_PROVIDER_ID`.
  - `agent.provisioned` gains an optional `provider`. A event with none means `"opensandbox"`.
  - The `agents` projection gains a `provider` column, derived from the ledger on `rebuild()`, and
    `AgentView.provider` is in `GET /agents/:id` and the run tree (`null` until the agent has a sandbox).

- d55be76: Record which sandbox provider owns each sandbox.

  - `sandbox.created` gains an optional `provider` (`"opensandbox"` today). A row with no
    `provider` means `"opensandbox"`. There is no migration: readers apply the default.
  - `SandboxDetails.provider` and `ListSandboxOptions.provider` (core). Both SQLite and Postgres
    adapters derive it from the `sandbox.created` payload, the same way they derive `runId`.
    `DEFAULT_PROVIDER_ID` is exported from core.
  - `Sandbox.resume()` throws `PROVIDER_MISMATCH` (409) when the session was created on another
    provider, instead of sending a sandbox id to a server that has never heard of it.
  - `AgentSnapshotStore` includes the provider in its key. OpenSandbox keeps the legacy key, so
    an existing `agent-snapshots.json` keeps working, and saving for one provider no longer
    deletes another provider's snapshot of the same spec.

- d55be76: alineod re-sends a turn that failed on a transient model-provider error.

  A turn that ends on a `429` or a `5xx` is now retried before the agent's `onFailure` policy runs: up
  to `ALINEOD_TRANSIENT_RETRY_MAX` times (default `3`), with a doubling backoff from
  `ALINEOD_TRANSIENT_RETRY_BASE_MS` (default 2 s, 25% jitter, capped at 30 s). Each retry emits a
  new `agent.turn_retried` event and does not count toward the circuit breaker. Set
  `ALINEOD_TRANSIENT_RETRY_MAX=0` to restore the old behavior.

  In a 20-agent test on a 1 vCPU host, half the turns failed on `429` with no retry; with a
  concurrency cap and retry, 19 of 20 succeeded.

## 0.2.0

### Minor Changes

- f9d1c2e: Three new alineod control-plane events: `agent.admission_queued`, `agent.admission_granted`,
  `agent.admission_timeout`. Backs admission control (backpressure on provisioning): a spawn held
  for a free provisioning slot is now visible in the ledger, including when it fails loudly instead
  of hanging silently.
- e8756ae: `AgentSpec` gains `onFailure?: "ask" | "retry" | "fail"`, `maxRetries?: number`, and
  `maxConsecutiveFailures?: number` — a unified policy for what happens when a turn fails,
  replacing the separately-proposed `onInterrupt` field before it was built twice under two names.
  Default is `"fail"` (unchanged from today's behavior — supervision is opt-in). Two new events:
  `agent.turn_failed`, `agent.supervision_needed`. `InboxQueued`'s `kind` enum gains `"supervision"`
  for the automatic (non-opt-in) parent notification.
- 228d8a6: Add `resourceRefOf(spec)` — the one rule for an agent's memory scope, `resourceId ?? name` plus
  `teamId`, shared by the SDK and alineod — and the `memory` and `fact` subjects to the shared vocabulary, and the wire shapes for alineod's new
  agent-memory routes (`MemoryView`, `MemoryValueBody`, `AddFactBody`, `FactsResponse`,
  `CompactionBody`, …) in `@alineo-labs/schema/alineod`.

  alineod now builds one durable `@alineo-labs/memory` store and hands it to every agent it starts,
  resumes or reattaches, so `Alineo.spawn()` forks a parent's memory into each child — as it already
  did for an SDK caller who set `opts.memory`, but which alineod never did. The routes
  `GET|PUT|DELETE /agents/:id/memory[/:key]`, `GET|POST /agents/:id/facts` and
  `POST /agents/:id/compactions` expose it; the vocabulary check needed the two new subjects to
  accept those paths.

- 316dd94: `ControlScopeBody` (pause/resume), `StopAgentBody`, and `SteerBody` gain an optional
  `idempotencyKey` field, mirroring `SpawnAgentBody`'s existing one. A retried request with the
  same key returns the original response instead of acting twice — `pause`/`resume`/`stop`/`steer`
  previously had no protection against a lost-response retry double-acting. Scope: the named agent
  only — a subtree op does not support per-request idempotency.
- c2a9c22: The ledger envelope, every event definition, and a package that does something with them.

  **`@alineo-labs/schema`** gains the envelope and the event registry:

  ```ts
  interface LedgerEnvelope<T, D> {
    v: 1;
    ts: number;
    type: T;
    runId?: string;
    agentId?: string;
    turnId?: string;
    causedBy?: EventRef;
    durable?: { aggregate: string; seq: number; version: number };
    data: D;
  }
  ```

  Before it, the same idea was written three ways — the SDK's `LedgerEntry` (ordered by
  timestamp), alineod's ledger row (ordered by `seq`), and the harness's bare
  `{ type, ...fields }` stream. A consumer reading one run end to end had to know all three.

  59 events are now defined, namespaced **by subject rather than by emitting layer** —
  `agent.spawned`, not `alineod.agent_spawned`. Someone reading one mixed stream needs to know
  what an event is _about_, not which process produced it. `defineEvent` refuses a name outside
  `<subject>.<past_tense_verb>`, a subject outside `SUBJECTS`, and a duplicate type.

  A second entry point, `@alineo-labs/schema/types`, carries the types with no Zod in the graph,
  so a package with no validator dependency can take the envelope's shape and have it erase at
  compile time.

  **`@alineo-labs/ledger`** is new: `EventSink`, `composeSinks`, `memorySink`, `jsonlSink`,
  `LedgerStorage` + `MemoryStorage`, and the fold helpers the equivalence gate uses.

  A sink is **synchronous and must not throw**. Both constraints come from where sinks sit — on
  the write path of a sandbox operation. An async sink invites a caller to await it, so a slow
  export becomes sandbox backpressure; a throwing sink fails the operation that emitted the
  event, which is exactly backwards.

  Nothing emits envelopes yet. This is the shape, its definitions, and the machinery — the SDK
  and alineod adopt it next.

- d22672b: **BREAKING:** every MCP tool is renamed to `{subject}_{verb}`, dropping the `alineod_` /
  `alineo_` prefixes that named _which binary_ rather than _what the tool acts on_.

  | Before                                                                                                                     | Now                                                                                                          |
  | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
  | `alineod_create_run` · `alineod_get_run` · `alineod_delete_run` · `alineod_watch_events`                                   | `run_start` · `run_get` · `run_stop` · `run_watch`                                                           |
  | `alineod_spawn_agent` · `_get_agent` · `_prompt_agent` · `_steer_agent` · `_pause_agent` · `_resume_agent` · `_stop_agent` | `agent_spawn` · `agent_get` · `agent_prompt` · `agent_steer` · `agent_pause` · `agent_resume` · `agent_stop` |
  | `alineod_get_result`                                                                                                       | `result_get`                                                                                                 |
  | `alineo_add_spec` · `_list_specs` · `_remove_spec` · `alineo_init`                                                         | `spec_add` · `spec_list` · `spec_remove` · `init`                                                            |

  An LLM picking a tool should be able to guess the name. `alineod_create_run` required knowing
  that a daemon called alineod exists.

  `run_stop`, not `run_delete`: the route aborts and closes every live agent but **keeps the
  ledger**. HTTP keeps `DELETE /runs/:runId` — the method carries the verb there; a tool name has
  to say it out loud.

  `@alineo-labs/schema` gains three subjects — `event`, `result`, `transcript` — and one verb,
  `deliver`. All four were already on the wire (`GET /agents/:id/transcript`,
  `GET /runs/:id/events`, `POST /agents/:id/inbox/deliver`); they were vocabulary in use, just not
  written down.

  `scripts/check-vocabulary.ts` now also checks MCP tool names and alineod's HTTP routes, so all
  four surfaces fail CI on an invented name.

- e604a70: **BREAKING:** remove the `StepCheckpointed` event definition (`step.checkpointed`) and the
  `checkpoint → step.checkpointed` entry in the rename table. Nothing writes or reads this event.
  It was the workflow's per-step resumption point, which an early version wrote and later versions
  do not. The matching `LedgerEvent.Checkpoint` member in `@alineo-labs/core` was already removed.

  A store may still hold rows named `checkpoint`. The one-time rename no longer touches them.

- e185452: Add `closeWhen` to a run (plans/07-10-2026/close-when.md). `POST /runs` accepts
  `closeWhen: "explicit" | "quiescent"` (default `"explicit"`, today's exact behavior — a run
  stays open until a client deletes it). A run created with `closeWhen: "quiescent"` closes
  itself, with no client call, the moment every agent in it is terminal and has nothing left to
  deliver — alineod now tracks each run's open/closed state (a new `runs` projection table,
  folded from the new `run.closed` event) and reacts to it.

  New in `@alineo-labs/schema`: `CloseWhen`, the `closeWhen` field on `CreateRunBody` and
  `RunStarted`, the `RunClosed` event, and `closeWhen`/`state` on `TreeView` (`GET /runs/:id`).

  New in `alineo-mcp`: `run_start`'s `closeWhen` parameter, passed straight through to alineod.

  Also fixes a correctness gap in `apps/alineod`'s existing quiescence detection
  (`GET`/`POST /runs/:runId/await`, used by both the bare `closeWhen: "quiescent"` path and
  anyone already polling it): a `done`/`failed` member holding a pending inbox entry (held for
  its next prompt — not the same as a `paused` member, which was already excluded) could read as
  quiescent, even though something is still waiting to be delivered to it. `quiescence()` now
  requires a member's pending inbox to be empty too, not just its state to be terminal.

- 3b47fb1: `AgentSpec` and the permission-policy types move to `@alineo-labs/schema`.

  Both remain re-exported from `alineo`, so every existing import keeps working. What stays in
  `alineo` is what actually does something: `validateAgentSpec()`, `normalizePermissions()`,
  `evaluatePolicy()` and the safe-command lists.

  **alineod stops modelling `AgentSpec` as `z.record(z.string(), z.unknown())`.** It was an
  opaque pass-through on the reasoning that the SDK owns validation — true for validation, and
  not for the wire contract: `apps/alineod/spec/openapi.json` documented the daemon's most important
  request body as "some object". It now carries the real shape, and an invalid spec comes back
  from `POST /runs` as a 400 naming the bad field rather than failing later inside
  `Alineo.start()`. That is a behaviour change: a spec alineod used to accept and fail on is now
  refused up front.

  `AgentSpec` is still kept twice — a documented `interface` and a Zod schema — because the
  interface's doc comments are what a reader sees on hover and `z.infer<>` would erase them. A
  type-level assertion now makes the pair provably identical, failing the build if a field is
  added to one and not the other. It has to read the schema's `shape` rather than `z.infer` of
  the schema: `AgentSpecSchema` is `.loose()`, and an index signature makes every structural
  comparison vacuously true.

- 680bced: alineod's wire contract and `ProjectConfig` move to `@alineo-labs/schema`.

  The wire contract gets its own entry point, `@alineo-labs/schema/alineod` — its `AgentSpec`
  would collide with the root's, and a consumer that only wants the vocabulary has no business
  importing a daemon's request bodies.

  **`alineo-mcp` deletes eleven hand-mirrored interfaces.** They were documented as deliberate —
  "typed against the wire contract, not against alineod's internal Zod schemas" — which was a
  fair objection while those schemas were an app's internals and stops being one now the contract
  is published. The boundary still holds: mcp talks to alineod over HTTP like any other client,
  and the two request bodies keep `spec: Record<string, unknown>`, because an MCP tool receives
  arbitrary JSON from a model and typing it as an `AgentSpec` would claim a guarantee that side
  of the wire cannot make.

  `ProjectConfig` (the shape of `alineo.config.json`) is now published, so someone writing that
  file by hand can get the type from the same place the tooling does. `@alineo-labs/config-shared`
  re-exports it and keeps the mechanism — discovery, precedence, the env overlay.

  Not done: `apps/telemetry` sharing `CliTelemetryEvent`. It has no dependencies at all and is
  deployed by hand onto a VPS, so a workspace dependency would make a standalone service need the
  monorepo built to start — a worse trade than thirteen fields written twice.

- f5f9999: New alineod control-plane event: `agent.turn_interrupted`. Emitted when alineod finds an agent
  still `running` on boot — its turn died with the previous process — before the catch-up poll that
  follows. A crash-interrupted turn now carries a durable record distinct from one that ran
  straight through, whatever catch-up later finds (durability-roadmap.md M1.2).
- be6be44: New package: `@alineo-labs/schema`, holding the `SUBJECTS` and `VERBS` lists that every alineo
  surface derives its names from, plus `isSubject`, `isVerb` and `parseName`.

  Vocabulary only — no event definitions and no wire types yet. The checks that enforce the lists
  land with the surfaces they police (CLI commands and help strings, MCP tools, HTTP routes, event
  types), so a surface cannot ship a name without also shipping the thing that would reject it.

### Patch Changes

- 8734d5f: Add turn-level checkpointing (durability-roadmap.md M3, chunk 3.2) — opt-in via
  `AgentSpec.checkpoint: true`. After every turn that genuinely finishes (never one alineod
  gave up waiting on, even if recorded as a success from leftover partial text — that doesn't
  mean the session file finished flushing), alineod tars the agent's workspace + Pi session file,
  stores it on disk, and records a new `agent.checkpointed { turn, snapshotRef }` ledger event —
  written only once the tarball is confirmed stored, since an event with no file behind it is
  unreachable garbage.

  New in `@alineo-labs/core`: `LedgerEvent.AgentCheckpointed`, and `SandboxHandle.readFileBytes()` —
  a byte-safe file read (no `TextDecoder`) for binary content like a gzip tarball, which the
  existing `readFile()` would corrupt.

  New in `alineo`: `takeCheckpoint()`, `checkpointsPath()`, `CHECKPOINT_ROOT`, and
  `DEFAULT_CHECKPOINT_EXCLUDES`, exported as public API for a standalone SDK caller to use
  directly (`alineo` gets a `minor` bump for this — pre-1.0, so a public API addition is a
  `minor`, not `major`, per the project's own versioning convention).

  Deliberately not `sb.checkpoint()` — that calls OpenSandbox's own snapshot primitive, which on
  the Docker runtime is literally `docker commit` (confirmed against OpenSandbox's source,
  M3's 3.1 research) and measured at 44.3s for a 236MB container. This mechanism tars a few
  directories via `sb.exec()` instead, measured at well under 2s even unfiltered.
