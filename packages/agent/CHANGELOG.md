# @drej/agent

## 0.15.9

### Patch Changes

- Updated dependencies [c8c2d8e]
- Updated dependencies [9e4a577]
- Updated dependencies [9fdba69]
  - @alineo-labs/schema@0.14.1
  - @alineo-labs/core@0.9.7
  - @alineo-labs/sandbox@0.8.11
  - @alineo-labs/memory@0.3.15

## 0.15.8

### Patch Changes

- Updated dependencies [2d2e81e]
  - @alineo-labs/schema@0.14.0
  - @alineo-labs/core@0.9.6
  - @alineo-labs/sandbox@0.8.10
  - @alineo-labs/memory@0.3.14

## 0.15.7

### Patch Changes

- Updated dependencies [5db7b43]
  - @alineo-labs/schema@0.13.0
  - @alineo-labs/errors@0.5.0
  - @alineo-labs/core@0.9.5
  - @alineo-labs/sandbox@0.8.9
  - @alineo-labs/memory@0.3.13

## 0.15.6

### Patch Changes

- a5eb0a6: The README examples now point at marketplace.alineo.tech, which serves the AgentSpec schema and the registry listings. registry.alineo.tech no longer resolves.

## 0.15.5

### Patch Changes

- Updated dependencies [3ff78a8]
  - @alineo-labs/schema@0.12.0
  - @alineo-labs/core@0.9.4
  - @alineo-labs/sandbox@0.8.8
  - @alineo-labs/memory@0.3.12

## 0.15.4

### Patch Changes

- Updated dependencies [071c127]
  - @alineo-labs/schema@0.11.0
  - @alineo-labs/core@0.9.3
  - @alineo-labs/sandbox@0.8.7
  - @alineo-labs/memory@0.3.11

## 0.15.3

### Patch Changes

- Updated dependencies [21d5591]
  - @alineo-labs/schema@0.10.0
  - @alineo-labs/errors@0.4.0
  - @alineo-labs/core@0.9.2
  - @alineo-labs/sandbox@0.8.6
  - @alineo-labs/memory@0.3.10

## 0.15.2

### Patch Changes

- Updated dependencies [5df26c1]
  - @alineo-labs/schema@0.9.1
  - @alineo-labs/core@0.9.1
  - @alineo-labs/sandbox@0.8.5
  - @alineo-labs/memory@0.3.9

## 0.15.1

### Patch Changes

- b000afc: The `classify` permission action is stricter. A shell command is no longer read-only when a quote or backslash hides a flag (`find . "-exec" …`), when a variable is set in front of it (`GIT_EXTERNAL_DIFF=rm git diff`), when it names a file in the workspace (`./ls`), or in these forms: `git remote -v add`, `git symbolic-ref -d`, `echo x >&2f`, `tree -ofile`, `file -C -m`, `xxd in out`. The Claude Code gate now treats `Monitor` as `bash`, and reads the path of `NotebookEdit`, so `bash` and `edit` rules apply to them.
- 62055f6: A tool call is now held to every rate limit that applies to it, one per policy layer. Before, only the layer with the lowest rate was enforced, so a child could loosen its parent's limit with a rule that had a lower rate over a much longer window.

## 0.15.0

### Minor Changes

- 6a7c49f: Export `ClaudeTurnMapper` and `ClaudePermissionGate`, the code that turns Claude Agent SDK messages into harness events and holds tool calls for the permission policy. The in-sandbox bridge now uses them, with no change in what it sends. A loop that runs outside the sandbox can use the same code.

### Patch Changes

- 5bd6444: The `classify` permission action no longer treats some writing commands as read-only: a redirect of any descriptor to a file (`echo x 2>f`, `>&f`), `git config` with a value, `git branch`/`tag`/`remote`/`reflog`/`symbolic-ref` forms that change the repo, `--output` on a git command, `xxd -r` and `tree -o`.
- 505fdfd: The Claude Code bridge now holds every tool call to the permission policy in a `PreToolUse` hook, and passes the tools a policy disables as `disallowedTools`. Before, only `canUseTool` enforced the policy, and the Agent SDK approves some calls without asking it (a read in the working directory, a read-only shell command), so `deny`, `ask`, `disabledTools` and `restrictToTools` did not apply to them.
- 982bb13: `resume()` and `reattach()` now close every held credential host again (credential removed, egress denied) unless the ledger shows it approved with `allow-always`. Before, a host that was open for one turn when the host process stopped stayed open for good, and forks inherited it.
- d0b419e: Docs and a comment now say that under a policy Codex may run a command that it rates as safe without asking the permission gate.
- 67bce9c: A child forked while its parent holds a host approved for one turn no longer keeps that grant. The fork closes the host and removes its credential, and `spawn()` fails if it cannot.

## 0.14.0

### Minor Changes

- 59ff054: `agent.getMessages()` works on the Claude Code harness. The bridge keeps the messages of its newest turn, in Pi's shape (the prompt, each assistant message with its tool calls, each tool result, and a last assistant message with `stopReason: "error"` and the `errorMessage` when the turn failed), and serves them on `GET /messages`. `getMessages()` returns that turn only, not the whole session. It still rejects with `CAPABILITY_UNSUPPORTED` on Codex.

  alineod reads these when it stopped following a turn's stream. Before, the read failed without a sound for Claude Code, so a turn that ended on a model API error settled as `success` with its partial text, the turn's `agent_end` was missing from the transcript, and its tool calls were never recorded. A notification that could not be steered into a running turn (Claude Code cannot steer) now gets delivered when the turn ends. Before, it stayed pending until something else delivered it, and a run set to close when quiescent stayed open.

## 0.13.0

### Minor Changes

- 924c659: A new spec starts from a shared base snapshot of its harness. The harness install is the slowest step of a cold start (about 150 s for Claude Code, 2 to 3 minutes in all), and it is the same for every spec of one harness version. `Alineo.start()` now keeps a snapshot of a bare `node:22` sandbox with only the harness installed, one per harness and version, in the same store as the per-spec snapshots and under the same scope. A spec with no snapshot of its own restores it, then runs only its `packages` and `setup` steps. `rebuild` skips it. A base that cannot be restored is dropped and the harness is installed as before.

## 0.12.0

### Minor Changes

- 7e3cf26: `agent.isBusy()` says whether a turn is running, on any harness. `getState()` answers this for Pi only. The Claude Code and Codex bridges now report `active` on `/state`, and the Claude Code bridge reports `lastText`, the text of the last assistant message of the newest turn.

  alineod follows a turn that it lost the stream of by polling. It polled with `getState()`, so for a Claude Code agent every probe failed, and alineod restarted a healthy bridge about every 7 seconds, which killed the turn. It now polls with `isBusy()`. When it stopped reading the stream early, `getLastAssistantText()` now asks the bridge for the text, so the result of such a turn is not lost.

### Patch Changes

- 318ae63: A completed turn on the `claude-code` harness now carries its messages in `agent_end`, in the shape of Pi's: the user prompt, each assistant message with its text and tool calls, and each tool result. `transcript_get` showed no turns for a Claude Code agent because this was `[]`. A subagent's own messages stay out of the list.

## 0.11.5

### Patch Changes

- 08439ed: A turn on the `claude-code` or `codex` harness now has a result. `getLastAssistantText()` read Pi's RPC only, so alineod settled these turns as a success with an empty result. It now returns the text of the last assistant message that the harness streamed.

## 0.11.4

### Patch Changes

- Updated dependencies [c4e80b4]
  - @alineo-labs/core@0.9.0
  - @alineo-labs/sandbox@0.8.4
  - @alineo-labs/memory@0.3.8

## 0.11.3

### Patch Changes

- Updated dependencies [f47e21b]
  - @alineo-labs/schema@0.9.0
  - @alineo-labs/core@0.8.3
  - @alineo-labs/sandbox@0.8.3
  - @alineo-labs/memory@0.3.7

## 0.11.2

### Patch Changes

- f82d3a5: `sb.fork()` and `agent.spawn()` accept `snapshotId`: start the child from a snapshot that
  `checkpoint()` of the same sandbox already took, so several children can share one snapshot.
  alineod now does this for children that wait for the same parent, which makes a large fan-out much
  faster.
- Updated dependencies [b03551a]
- Updated dependencies [f82d3a5]
  - @alineo-labs/schema@0.8.0
  - @alineo-labs/core@0.8.2
  - @alineo-labs/sandbox@0.8.2
  - @alineo-labs/memory@0.3.6

## 0.11.1

### Patch Changes

- Updated dependencies [7042452]
  - @alineo-labs/schema@0.7.0
  - @alineo-labs/errors@0.3.0
  - @alineo-labs/core@0.8.1
  - @alineo-labs/sandbox@0.8.1
  - @alineo-labs/memory@0.3.5

## 0.11.0

### Minor Changes

- 07f014c: New experimental `harness` option on `Alineo.start()`, `resume()`, `reattach()` and `spawn()`: drive the agent with your own `HarnessAdapter` instead of the one the spec names. A program that runs the agent's loop itself gets a sandbox with the spec's setup, volumes and credential bindings, and no agent process in it. `legacyStream`, `evaluatePolicy` and `normalizePermissions` are exported for writing such a harness.
- 3d9a983: An agent's `env` is no longer kept in its setup snapshot. Before, the first agent started from a spec left its secrets in the snapshot, and every later agent with the same spec name and setup could read them, whoever started it. Setup steps still see the spec's `env`, and so does the agent.

  - Snapshots taken by earlier releases are not used again, so the first start of each spec does a full install once. They still hold the old secrets: delete them from OpenSandbox, and rotate keys if agents of different owners shared a spec name.
  - New `snapshotScope` option on `Alineo.start()`, `resume()` and `reattach()`: only agents with the same scope share a snapshot. alineod sets it to the run's tenant.
  - `agent.sandbox.exec()` no longer has the spec's `env` by accident. Use `. /etc/alineo-env && <command>`.

### Patch Changes

- 81e3023: `Alineo.reattach()`, `Alineo.resume()` and the restore of a lost sandbox now find a spawned child's volumes by its sandbox id. A child is filed in the ledger under its fork's name, so a lookup by the spec's name missed them, and a reconnected child forked grandchildren without its `/workspace`.
- 9b968c0: Export `toolAllowed()`, which says whether a permission policy lets the model see a tool
- e09e5c6: Requests to a server inside a sandbox no longer follow redirects. An agent could replace that server and redirect `readFile()`, or any other call, to an address only the host can reach, or to another sandbox. Such a call now fails. Session and command ids from the sandbox are also escaped before they are used in a URL.
- a186543: `Alineo.reattach()` and `Alineo.resume()` now keep the agent's volumes. Before, a reconnected agent with `checkpoint: true` forked children without copying its `/workspace` to them.
- Updated dependencies [5dfa8b0]
- Updated dependencies [497f4b0]
- Updated dependencies [6f4b7c4]
- Updated dependencies [a186543]
  - @alineo-labs/core@0.8.0
  - @alineo-labs/schema@0.6.0
  - @alineo-labs/sandbox@0.8.0
  - @alineo-labs/memory@0.3.4

## 0.10.0

### Minor Changes

- 1e6a546: Codex under a permission policy: built-in web search is now off unless the policy allows the `web_search` tool outright (Codex never asks before a search, so an `ask` policy left it running unasked). A resumed Codex thread now gets the same approval policy, sandbox mode and web search setting as a new one. The harnesses page lists what Codex's gate covers.
- 93024ec: `Alineo.start()` takes `egressWebhookUrl`: the egress sidecar's deny webhook goes there instead of a listener the hold gate opens itself, and `EgressApprovalGate.notifyDenied(hostname)` feeds each denied host to the gate. alineod uses it to run specs with `approval: "hold"` credentials: the sidecar reports through the agent API, the hold appears as `permission.requested` (`requestId: "egress:<host>"`, `tool: "network"`), and `POST /agents/:id/permission` answers it with the answerer recorded on `permission.resolved`.

### Patch Changes

- Updated dependencies [5b3af91]
- Updated dependencies [bbebdb1]
  - @alineo-labs/schema@0.5.0
  - @alineo-labs/core@0.7.1
  - @alineo-labs/sandbox@0.7.1
  - @alineo-labs/memory@0.3.3

## 0.9.0

### Minor Changes

- 0d6421a: Agents with `checkpoint: true` now keep `/workspace` and their harness session on persistent volumes instead of a tarball written after every turn.

  - **`alineo` (breaking):** a lost container is replaced by a new one that mounts the same volumes, so the harness continues its session with every file in `/workspace`, `node_modules` included. `agent.restore` is now `{ fromVolumes: boolean }` (was `{ checkpointTurn }`), and `agent.volumes` lists the agent's volumes. A `spawn()` child gets its own volumes, seeded with a copy of the parent's `/workspace`. Removed: `takeCheckpoint`, `checkpointsPath`, `pruneRemoteCheckpoints`, the checkpoint constants and `CheckpointRecord`, `findCheckpoints`, `findLatestCheckpoint`, `fetchCheckpoint`, `pickRestorable`, `extractCheckpoint`, `restoreCheckpoint`, and the `blobStore` option of `resume()` / `reattach()`. Files in `/root` outside the harness session dir are no longer kept. An agent from before this release whose container is gone comes back blank: its tarballs are not read.
  - **`@alineo-labs/provider` (breaking for provider implementers):** `CreateSandboxRequest.volumes` and a new required `volumes` capability.
  - **`@alineo-labs/schema`:** `agent.restored` carries `fromVolumes`. `checkpointTurn` is optional and kept for old rows. `agent.checkpointed` is no longer emitted.
  - **`alineo-cli`:** new `alineo volumes list|prune` removes the volumes of agents that were closed. OpenSandbox has no API to delete them. Run it on the sandbox host.
  - **`@alineo-labs/core`, `@alineo-labs/sandbox`:** `volumes` on `client.sandbox()`, `restoreSnapshot()` and `fork()`, recorded on `sandbox.created`; `SandboxDetails.volumes`; `volumeUsage()`.
  - **`@alineo-labs/opensandbox`:** maps volumes to `pvc` volumes that are created when missing and kept by default.
  - **`@alineo-labs/sqlite`, `@alineo-labs/postgres`:** read `volumes` into `SandboxDetails`.

  alineod: the per-turn checkpoint, `ALINEOD_CHECKPOINT_CONCURRENCY` and `ALINEOD_BACKUP_REMOTE_MIN_AGE_MS` are gone. The backup bucket holds alineod's databases, not agent files: losing the sandbox host restores agents with a blank session (`fromVolumes: false`).

- b1de24e: A spawn budget override can only lower the budget an agent inherited, never raise it. `Alineo.spawn({ spawnDepth, maxAgents })` and `alineo spawn --depth N --max N` used to replace the inherited value outright, so any agent could give itself more children than its parent allowed. With no inherited value the override applies as before. The Pi extension's guidance no longer tells agents to override their budget.
- 2ba5a02: A spawned agent can tighten its parent's permissions, never loosen them. On spawn, the child keeps its own policy and gets an `inherited` chain: its parent's policy, then the parent's own chain. Every tool call gets the strictest answer of all the layers: `deny` over `ask` over `rate_limit` over `allow`. A tool that any layer disables or leaves out of `restrictToTools` is hidden. Whatever `inherited` a child spec brings is replaced from the parent, so an agent that writes its child's spec cannot drop a layer.

  This is a behaviour change. Before it, a child's own `permissions` replaced its parent's. Spawning a child that sets its own permissions under a parent that has some now logs a warning that explains the change. New exports: `narrowPermissions(parent, child)`, and `Alineo.permissions`. The Pi gate, the Claude Code bridge and the Codex bridge all apply the layers.

### Patch Changes

- b1de24e: The `classify` permission action and the `readonly` mode no longer pass a shell command that hides a second command inside a reader: `$(…)`, backticks, `<(…)`, a lone `&`, `&>file`, `find -exec/-execdir/-ok/-delete/-fprint*`, `rg --pre`, and `date -s`. Each of these now falls through to `ask`.
- 33960ea: The spawn warning about narrowed permissions no longer fires for a child spec that alineod already narrowed (one that carries `inherited`), so a child that set no permissions of its own is not warned about.
- Updated dependencies [33960ea]
- Updated dependencies [0d6421a]
- Updated dependencies [3ca8afc]
- Updated dependencies [b1de24e]
- Updated dependencies [2ba5a02]
- Updated dependencies [f2e3fbe]
- Updated dependencies [816c68a]
- Updated dependencies [64ef72d]
  - @alineo-labs/schema@0.4.0
  - @alineo-labs/core@0.7.0
  - @alineo-labs/sandbox@0.7.0
  - @alineo-labs/errors@0.2.0
  - @alineo-labs/memory@0.3.2

## 0.8.0

### Minor Changes

- bd29bac: A restore from a gone container now says what it restored. alineod emits `agent.restored` with `oldSandboxId` and `checkpointTurn` right after `agent.provisioned`. `checkpointTurn` is `null` when the agent had no checkpoint and came back with a blank session. Before this, a restore from a checkpoint and a restore with nothing looked the same in the event stream.

  The SDK adds `Alineo.restore` (`{ checkpointTurn: number | null }`), set by `resume()` and `reattach()` when they return an agent on a fresh sandbox, and the `AgentRestore` type.

- bd29bac: A turn checkpoint now includes `/workspace` when it exists, so a restored agent gets back the files it worked on and not only its Pi conversation. Before this, a checkpoint covered `/root` only, and `/workspace` is where most specs work.

  `node_modules` directories inside `/workspace` are left out. They are nearly all of the cost: a web app with 417 packages was 20 MB and 5 s with them, and 0.1 MB and 0.03 s without. The agent installs them again after a restore. A `node_modules` under `/root` is still included, because it can hold Pi's own packages.

  Checkpoints are larger for agents that keep a repository in `/workspace`. A cloned repository measured 3.5 MB and 0.5 s.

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

- d55be76: Put Pi behind a harness-neutral interface, so a second harness can sit beside it.

  - `HarnessAdapter`, `HarnessEvent` and `HarnessCapabilities` are new and `@experimental`.
    `createHarness(id)` is the one place an adapter is built. `FakeHarness` is an in-memory
    adapter for tests.
  - `agent.harness("pi")` returns Pi's own adapter, for what only Pi has.
  - `exportHtml`, `cycleModel`, `cycleThinkingLevel`, `getCommands`, `setSteeringMode`,
    `setFollowUpMode`, `setSessionName`, `setAutoRetry`, `abortRetry`, `abortBash`,
    `setAutoCompaction` and `bash` are deprecated on `Alineo`. They still work. Use
    `agent.harness("pi").<method>()`.
  - **Breaking:** `agent.adapter` is typed `HarnessAdapter`, not `PiAdapter`. Use
    `agent.harness("pi")` for Pi's methods.
  - **Behavior:** `agent.steer()` with no turn running now throws `no turn in progress`. Before, Pi
    queued the message for whatever turn came next. A steer sent while a turn runs is unchanged.
  - `prompt()` still yields `AgentEvent`, and a failed turn still throws the original error.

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

- 28f693f: `AgentSnapshotStore` now runs its writes one at a time. Two specs finishing their setup at the same moment used to read the same file and the second write dropped the first record. That showed up when many agents were restored together.
- ed0d9e6: Fix a fresh Pi 1.2.x install, and rebuild an environment whose snapshot image is gone.

  - `alineo`: installing Pi `1.2.x` named an AWS SDK version the npm registry no longer serves, so every fresh agent start failed with `ETARGET`. The install command now also names `@aws-sdk/credential-provider-http@3.972.76` for `1.2.x` specifiers.
  - `@alineo-labs/sandbox`: `env.sandbox()` threw `SANDBOX_IMAGE_PULL_FAILED` when the server still listed the snapshot but its image was gone. It now rebuilds the environment once, as alineod already does.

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

- d55be76: Add `@alineo-labs/errors`: stable error codes and an `AlineoError` base class.

  Every error alineo raises on purpose now carries a `code` (`SANDBOX_NOT_FOUND`,
  `EXEC_NOT_READY`, `PROVIDER_RATE_LIMITED`, and so on) plus `category`, `retryable`, `hint`, and
  `details`. Branch on `code`, not on the class name or the message.

  - `ExecConnectionError` keeps its name and leading message text, and now carries `cause`,
    `attempts`, and `waitedMs`, so a first-run failure says why execd never answered.
  - `OpenSandboxError.code` is now the alineo code. OpenSandbox's own code
    (`DOCKER::SANDBOX_NOT_FOUND`) moved to `OpenSandboxError.upstreamCode`. This is a breaking
    change for anything that read the old `.code`.
  - `WorkflowError`, `SandboxError`, `CommandError`, `StepTimeoutError`, and `SandboxClientError`
    extend `AlineoError`. `instanceof` and `err.name` are unchanged.
  - `isSandboxGone` decides by code first and keeps the message match as a fallback.
  - `@alineo-labs/core` re-exports `AlineoError`, `errorCodeOf`, and `isRetryable`.

- Updated dependencies [bd29bac]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [ed0d9e6]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [28f693f]
- Updated dependencies [ed0d9e6]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
  - @alineo-labs/schema@0.3.0
  - @alineo-labs/core@0.6.0
  - @alineo-labs/sandbox@0.6.0
  - @alineo-labs/errors@0.1.0
  - @alineo-labs/memory@0.3.1

## 0.7.0

### Minor Changes

- a5bd004: **BREAKING:** `AgentSpec.cli` → `AgentSpec.harness`, `cliVersion` → `harnessVersion`.

  ```diff
  -{ "name": "my-agent", "cli": "pi", "cliVersion": "1.2.3", "model": "…" }
  +{ "name": "my-agent", "harness": "pi", "harnessVersion": "1.2.3", "model": "…" }
  ```

  `cli: "pi"` said the agent-loop driver _is_ a CLI. True of Pi, accidental in general — Claude
  Code, Codex and opencode are the next drivers, and `cli: "claude-code"` would read as a category
  error the day one ships. Renaming now costs one field; renaming after three drivers ship costs a
  migration and a docs rewrite.

  There is no alias, but a spec that still uses `cli` gets told so by name rather than
  "must have a 'harness' field":

  ```
  ✖ Agent spec must have a 'harness' field. Supported values: pi

  This spec uses 'cli' and 'cliVersion', renamed to 'harness' and 'harnessVersion':
  the field names the agent-loop driver, which is not always a CLI.
  ```

  **Your cached snapshots survive.** `computeSetupHash()` deliberately keeps the old key names in
  the object it hashes — it is a cache key nobody reads, and changing the spelling would have
  invalidated every existing snapshot, turning a field rename into a ~90s rebuild of every agent.

  `alineo list` now heads that column `HARNESS`, and `alineo-mcp`'s `SpecSummary.cli` is
  `SpecSummary.harness`. The published JSON Schema at `registry.alineo.tech/spec/agent.json`
  requires `harness`, so an editor validating an old spec against `$schema` will flag it.

  Unchanged: telemetry's own `cliVersion`, which is the version of the alineo CLI itself — a
  different field that happens to share a name.

- 548ba60: New `BridgeDisconnectedError`, thrown by a `prompt()`/`bash()` stream when the underlying
  connection closes without the bridge's own `[DONE]` sentinel ever arriving — the bridge process
  died mid-stream, not Pi genuinely finishing the turn. Previously this looked identical to a
  clean finish at the stream level (a raw TCP EOF and an application-level `[DONE]` both just end
  the generator with no error), so a crashed bridge's partial turn could be silently recorded as a
  successful one with whatever text happened to be read back. Verified live on `my-vps`
  (durability-roadmap M2.1 follow-up, 2026-10-03): `kill -9`ing the bridge process mid-tool-call
  settled the turn as a false `success` with no text, in under 20 seconds.
- de786a7: Config is now found, merged and validated in one place.

  `alineo.config.json` is located by walking up from the working directory (bounded by a `.git`
  directory, `$HOME`, or the filesystem root) instead of being read only from the exact working
  directory. Running a script from a subdirectory previously fell back to built-in defaults in
  silence, which looked identical to having no config at all.

  Sources are merged lowest-first — `~/.config/alineo/config.json`, then `alineo.config.json`,
  then `ALINEO_CONFIG_CONTENT` (inline JSON), then `ALINEO_SERVER_URL` / `ALINEO_API_KEY` /
  `ALINEO_USE_SERVER_PROXY`, then explicit options — validated once, then frozen. A malformed file
  or a bad value now fails with the offending key and file named, rather than being dropped.

  `Alineo.load()`, `.resume()`, `.reattach()` and `.attach()` accept `opts.config` to skip file and
  environment discovery entirely, for embedded callers and tests that must not depend on the
  working directory. The config is also read once per working directory now, not on every call.

  Three behaviour changes worth noting.

  A project config found by walking up will now apply where defaults were previously used.

  A global `~/.config/alineo/config.json` is merged under a project config instead of being ignored
  whenever a project config exists. The SDK previously ignored the global config entirely while
  `alineo-cli` already read it, so on a machine with a global config and no project config the two
  disagreed about `adapterPath` — and therefore used different agent snapshot caches. They now
  agree. If that describes your setup, the first `Alineo.load()` of each spec after upgrading
  rebuilds its snapshot at the new location instead of reusing the old one; nothing is lost, but
  expect one slow run per spec.

  A spec that relied on the built-in `adapterPath`/`agentsDir` defaults while a global config set
  different ones will now follow the global config. Pass `opts.config`, or set the value explicitly
  in a project `alineo.config.json`, to pin it.

- 5bbc193: Add checkpoint retention (durability-roadmap.md M3, chunk 3.5). `takeCheckpoint()` now prunes
  a sandbox's own checkpoint directory down to the newest `DEFAULT_CHECKPOINT_RETENTION` (3)
  files after every successful write — restore (3.3) only ever reads the latest one, so older
  checkpoints are just disk use with no live purpose. Sorted by file mtime (set at write time,
  monotonic regardless of process restarts), not by the `turn` number embedded in the filename,
  since `turn` resets to 0 across a resume/reattach.

  Overridable per call via `takeCheckpoint(sb, dir, { turn, retain })`. A pruning failure is
  swallowed, not thrown — the checkpoint the call was actually for already succeeded, and a
  cleanup failure must never retroactively turn that into an error.

- 5f9c089: Add resume-from-checkpoint (durability-roadmap.md M3, chunk 3.3). `Alineo.resume()` and
  `Alineo.reattach()` now fall through to provisioning a fresh container from the cached setup
  snapshot and restoring the latest turn checkpoint into it (3.2) when the sandbox itself is gone
  entirely — not just unreachable. Previously both only ever called `client.connect()` against
  the existing sandbox and threw if it was gone, with no fallback at all.

  New in `alineo`: `isSandboxGone()` (promoted from `apps/alineod`'s own private copy and
  extended — it now also recognizes an `Exited`-after-reboot container, a `200 OK` with `state:
"Terminated"`/`"Failed"`, not only a 404), `findLatestCheckpoint()`, `restoreCheckpoint()`.

  New in `@alineo-labs/core`: `SandboxHandle.writeFileBytes()` — the write-side counterpart to
  3.2's `readFileBytes()`, byte-safe for uploading binary content (a gzip tarball) that
  `writeFile()`'s string-typed signature isn't safe for.

  If the agent was never checkpointed, falls back to a fresh (blank) session rather than failing —
  losing the conversation is still better than losing the agent. Known gap: a spec with
  `approval: "hold"` credential bindings isn't restorable through this path yet (`resumeAgent`/
  `reattachAgent` don't accept an `onEgressRequest` handler).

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

- 06e7c2f: **BREAKING:** four `Alineo` methods are renamed so that one word means one thing across the
  CLI, the SDK and the daemon.

  | Before                    | Now                            | Why                                                                                                        |
  | ------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------- |
  | `Alineo.load(spec, opts)` | `Alineo.start(spec, opts)`     | "load" reads like parsing a file. It provisions a container and a harness — and takes ~90s the first time. |
  | `agent.fork(entryId)`     | `agent.branchSession(entryId)` | it branches a **conversation** and never leaves the container                                              |
  | `agent.clone()`           | `agent.duplicateSession()`     | same — unqualified `clone` reads like a sandbox operation                                                  |
  | `agent.getForkMessages()` | `agent.getBranchPoints()`      | it returns where a conversation can branch, and feeds `branchSession()`                                    |

  `fork` was doing three jobs: `sb.fork()` copies a filesystem, `agent.fork()` branched a Pi
  conversation, and the CLI's `alineo fork` was really a spawn. It now means exactly one thing —
  the sandbox-level copy — and `sandbox.fork()` is unchanged.

  The Pi adapter keeps Pi's own names (`/fork`, `/clone` are its bridge endpoints). The adapter
  speaks the harness's vocabulary; alineo speaks its own on the way out.

  No aliases, per the same reasoning as the CLI rename: `Alineo.load` is gone rather than
  deprecated, so an upgrade fails at the type level instead of at runtime.

- de786a7: **Breaking:** `AgentSpec.model` is now required.

  It was optional, and a spec that omitted it silently inherited Pi's own default. That meant a
  run's results could not be attributed to a model afterwards — the same class of problem as an
  agent reporting success without having done the work. The model an agent runs on is part of what
  the agent _is_, so the spec has to name it.

  A spec without `model` now fails validation with `Agent spec must have a 'model' string — name
the model this agent runs on`, alongside any other problems in the same spec. To migrate, add the
  model you were relying on Pi to pick, for example `"model": "nvidia/nemotron-3-super-120b-a12b"`.

  `Alineo.attach()` builds a stub spec for a sandbox it did not create; it now reads the model back
  from the sandbox's own `/etc/alineo-pi.json` rather than inventing one, and reports `"unknown"`
  for sandboxes created before that file existed.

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

### Patch Changes

- 79b74cc: A permission request still pending when a session resumes (its parked tool call died with the
  previous Pi process, and can't be recovered) is now recorded with `decision: { kind: "dropped" }`
  instead of `decision: { kind: "reject" }`. The old value claimed a human rejected the request;
  none did — nobody could, since the call it was about no longer exists. `"dropped"` says what
  actually happened. If anything reads `decision.kind` from `permission.resolved` ledger entries
  looking specifically for a human rejection, it should no longer match this case.
- 228d8a6: Resolve an agent's memory identity through `resourceRefOf()` from `@alineo-labs/schema` instead of
  five inline copies of `spec.resourceId ?? spec.name` (the `Alineo` constructor, a spawned child's
  frozen `resourceId`, and the ledger threading in `load`/`resume`/`attach`/`spawn`). No behaviour
  change; it exists so alineod, which resolves a scope from a persisted spec with no live `Alineo` to
  ask, applies the same rule rather than its own reading of it.
- bc8cb33: Fix a container leak in `resumeAgent()`/`reattachAgent()`'s restore-from-checkpoint fallback
  (3.3): if a step after provisioning the fresh container (extracting the checkpoint, restarting
  the bridge) failed, the already-running fresh container was never closed, and a caller's own
  retry provisioned yet another one on top of it. Found live on `my-vps` during M3's end-to-end
  verification — two orphaned containers from one restore attempt.
- Updated dependencies [f9d1c2e]
- Updated dependencies [e8756ae]
- Updated dependencies [daac497]
- Updated dependencies [228d8a6]
- Updated dependencies [316dd94]
- Updated dependencies [79b74cc]
- Updated dependencies [c2a9c22]
- Updated dependencies [d22672b]
- Updated dependencies [228d8a6]
- Updated dependencies [e604a70]
- Updated dependencies [e604a70]
- Updated dependencies [5f9c089]
- Updated dependencies [e185452]
- Updated dependencies [3b47fb1]
- Updated dependencies [680bced]
- Updated dependencies [c9c8f2f]
- Updated dependencies [8734d5f]
- Updated dependencies [f5f9999]
- Updated dependencies [be6be44]
  - @alineo-labs/schema@0.2.0
  - @alineo-labs/core@0.5.0
  - @alineo-labs/memory@0.3.0
  - @alineo-labs/sandbox@0.5.0

## 0.6.0

### Minor Changes

- 7f0d5c2: New `@alineo-labs/logger`: a dependency-free logger that is **silent by default**, with one switch to turn it on and child loggers for context (`getLogger("agent").child({ runId, agentId })`).

  **Behavior change — `alineo` (the agent SDK) no longer prints to stdout.** `Alineo.load()` / `.resume()` / `.reattach()` / `.spawn()` used to `console.log` progress lines (`[agent] starting sandbox…`, `[agent] bridge ready 3210ms`, …) unconditionally, with no way to silence them. They now go through the logger as component `agent`, which emits nothing until logging is on. To see them again, set `ALINEO_LOG_LEVEL=info` (no code change needed) or call `installLoggerFromEnv({ defaultLevel: "info" })` / `installLogger()` at your app's entrypoint. Output goes to **stderr** — pretty on a terminal, JSON lines otherwise (`ALINEO_LOG_FORMAT=pretty|json` overrides); `ALINEO_LOG=agent=debug,alineod=info` sets per-component levels and `ALINEO_LOG_FILE` writes to a file instead.

  Each of those lines now carries the agent's spec `name` (and the `runId` when the caller supplied one, as alineod does), so output from several agents loading at once is attributable. Best-effort cleanups that fail — most importantly closing a sandbox after a failed load, which can leak it — now log a `warn` instead of being swallowed, and an `onPermission` handler that throws is logged instead of vanishing.

  `alineo-cli` turns logging on at `info` for its subcommands, so `alineo spawn`, `alineo prompt`, … still show progress — now on stderr rather than stdout, which also keeps `--json` output on stdout free of progress lines. `ALINEO_LOG_LEVEL=warn` (or `silent`) quiets it. The interactive TUI is unaffected.

  `@alineo-labs/core`: `ILogger`, `LogLevel`, `ConsoleLogger` and `noopLogger` moved to `@alineo-labs/logger`. `@alineo-labs/core` keeps re-exporting them unchanged, so existing imports still work; prefer importing from `@alineo-labs/logger`.

### Patch Changes

- Updated dependencies [7f0d5c2]
  - @alineo-labs/logger@0.1.0
  - @alineo-labs/core@0.4.2
  - @alineo-labs/memory@0.2.3
  - @alineo-labs/sandbox@0.4.3

## 0.5.1

### Patch Changes

- 5ff090b: `Alineo.load()` and `.spawn()` no longer leave a sandbox running when they fail partway: the sandbox is closed before the error is rethrown. A load whose cached snapshot restores but won't start (e.g. a snapshot taken on a runtime that didn't capture the container's filesystem) now discards that snapshot and rebuilds instead of failing.
- 5ff090b: `Alineo.reattach()` accepts `skipReadyCheck: true` to reconnect to a sandbox without probing its bridge, including a Paused one — for a paused sandbox, whose frozen bridge can't answer until it's resumed.
- Updated dependencies [5ff090b]
  - @alineo-labs/sandbox@0.4.2

## 0.5.0

### Minor Changes

- b9c30e7: New `Alineo.reattach(sandboxId, opts)` — reconnects to a previously-created agent WITHOUT
  restarting its bridge, unlike `Alineo.resume()`. `sb.proxy()` is a pure URL lookup against the
  sandbox's control plane, so as long as the bridge process inside the sandbox is still running
  (the caller's own host process is what exited/restarted, not the sandbox), `reattach()` rebinds
  to it with zero side effects: no killed process, no dropped in-flight turn, no reset Pi
  conversation state. Fails fast (5s) if the bridge doesn't answer, so callers who aren't sure
  which case they're in can try `reattach()` first and fall back to `resume()`:

  ```ts
  let agent: Alineo;
  try {
    agent = await Alineo.reattach(savedSandboxId, { adapter });
  } catch {
    agent = await Alineo.resume(savedSandboxId, { adapter }); // bridge really is gone
  }
  ```

  Motivated by a control-plane daemon (`apps/alineod`, prototype) restarting and needing to
  reconnect to every live agent without dropping their in-flight turns.

### Patch Changes

- 68a30c2: Narrow a few parameter types to the `SandboxHandle` / `Alineo` members they actually use, so
  callers (and tests) can pass a structural stand-in instead of a cast: `PiAdapter`'s
  `install`/`configure`/`startBridge` take `PiSandbox`, `EgressApprovalGate.bind()` takes
  `EgressApprovalSandbox`, the Flue `alineo()` factory takes `AlineoSandbox`, `flushOps()` takes
  `SandboxLike`, and `collectReply()` takes `Pick<Alineo, "prompt">`. Every existing call site still
  type-checks; there is no runtime change.
- b9c30e7: Fix `Alineo.resume()` (and the new `Alineo.reattach()`) losing the ability to `.spawn()`
  children. `client.connect()`'s `fork` dependency is only wired up when `resources` is passed
  to it — `resumeAgent()` never passed it, so any agent reconnected via `resume()` (or
  `reattach()`) threw `"fork() is not supported on this sandbox"` on its first `.spawn()` call.
  Both now pass `spec.resources` (falling back to `alineo.config.json`'s `defaults.resources`,
  same as `Alineo.load()`), so a resumed or reattached agent can keep spawning children exactly
  as it could before the reconnect.

  Found by testing `Alineo.reattach()` (see the sibling changeset) against a multi-agent tree
  where a reconnected root needed to spawn a child that had been queued behind it at crash time.

- Updated dependencies [68a30c2]
  - @alineo-labs/core@0.4.1
  - @alineo-labs/memory@0.2.2
  - @alineo-labs/sandbox@0.4.1

## 0.4.0

### Minor Changes

- 87a9c39: Credential injection: replace the placeholder `query` / `path` shapes with a working
  `substitution` type.

  `CredentialBinding.injection` (and `AgentSpec.env`'s `CredentialEnvBinding.injection`) is now:

  ```ts
  | { type: "header"; name: string }
  | { type: "substitution"; placeholder: string; in: Array<"path" | "query" | "header" | "body"> }
  ```

  `substitution` maps onto the egress sidecar's real `passthrough` + `substitutions` auth model:
  the sidecar replaces every literal occurrence of `placeholder` in the listed request surfaces
  with the credential value. **The outbound request must already contain `placeholder` verbatim**
  — put it in a base URL, e.g. `https://api.example.com/v1?key=__API_KEY__`. `header` injection
  is unchanged and stays the recommended default.

  **Migration** — the old `{ type: "query"; param }` / `{ type: "path"; segment }` shapes are
  removed (they only ever threw `UnsupportedInjectionError`). Replace
  `{ type: "query"; param: "k" }` with `{ type: "substitution"; placeholder: "__CRED__"; in: ["query"] }`
  and add `?k=__CRED__` to the request. `sb.credentials.listBindings()` is lossy for
  substitution bindings (the vault does not echo `substitutions` back) — `resume()` / `fork()`
  recover the full shape from the ledger instead.

- 87a9c39: Approve-on-egress hold for agents: `approval: "hold"` on a credential env binding.

  A `CredentialEnvBinding` in `AgentSpec.env` can now carry `approval: "hold"`. The agent's
  sandbox starts with that host **denied** at the egress sidecar and the credential **not
  registered in the vault at all** (the vault refuses a binding whose host isn't allowed);
  everything else, including the agent's own model traffic, keeps working. The first outbound
  request to the held host pauses and calls the `onEgressRequest` handler you pass to
  `Alineo.load()`, which returns `"allow-once"` (reversed when the turn ends), `"allow-always"`
  (permanent for the agent's life), or `"deny"`. Only on approval does the gate open the egress
  rule and _then_ register the credential — so the secret literally does not exist inside the
  sandbox until a human approves. Enforcement is entirely out-of-process at the sidecar — a
  compromised in-sandbox agent cannot skip it.

  - New `EgressApprovalGate` (exported from `alineo`): a small host-side listener for the
    sidecar's deny webhook that, on approval, calls `sb.egress.patch()` then
    `sb.credentials.set()` (and reverses both on an `allow-once` at turn end). `Alineo` starts
    one automatically for `hold` bindings and stops it on `close()`;
    `agent.pendingEgressRequests()` lists what is waiting. `agent.egressGate` is exposed for
    direct control. Ledger: `PermissionRequested` / `PermissionResolved` with `tool: "network"`.
  - The webhook host defaults to the Docker bridge gateway (`172.17.0.1`); override via
    `ALINEO_EGRESS_APPROVAL_HOST` for other topologies.
  - `@alineo-labs/sandbox`: `restoreSnapshot()` gains an `env` option (for re-supplying
    `OPENSANDBOX_EGRESS_*` sidecar vars on a restore — the sidecar is not snapshotted).

  Deferred: the deny-webhook signal is not yet unified into the Pi tool-permission stream (so
  network approvals do not appear in `listPendingPermissions()` alongside tool permissions or
  in the chat UI), and there is no automatic re-run of the request that hit the denial — the
  model retries on its own (the retry window is effectively instant). Both are follow-ups.

- c4e64df: Add a human-in-the-loop permission gate for sandboxed agents.

  `AgentSpec.permissions` — a mode shorthand (`"auto"` (default), `"ask"`, `"readonly"`) or
  a full `PermissionPolicy` with ordered per-tool / per-pattern rules (last match wins;
  actions `allow` / `ask` / `deny` / `rate_limit` / `classify`, plus `disabledTools` and
  `restrictToTools`) — is enforced by a bundled Pi extension (`pi-permission-gate.js`, loaded
  via `-e` only when a policy is set).

  - Gated tool calls emit a `permission_request` `AgentEvent`; resolve each with
    `agent.resolvePermission(requestId, { kind: "once" | "always" | "reject" })`. A `reject`
    can carry `feedback` that becomes the reason the model reads. `always` / `reject`
    auto-clear other still-pending requests for the same tool.
  - `prompt(msg, { onPermission })` auto-resolves each request with the handler's decision —
    no hand-wired `resolvePermission` loop.
  - `agent.listPendingPermissions()` reports tool calls currently paused; a reconnecting
    operator (`/permission-stream`) is replayed the outstanding requests and the auto-deny
    timeout is suspended while attached.
  - `restrictToTools` / `disabledTools` are applied via Pi's `setActiveTools` at session
    start, so the model never sees a tool it may not use. `"readonly"` restricts the toolset
    to the read tools and `classify`-triages any `bash` call left reachable.
  - `classify` does a conservative read-vs-write triage of a `bash` command (split on
    `&&`/`||`/`;`/`|`, checked against a safe-reader list) — read-only → allow, else ask.
  - Every request/resolution is written to the ledger (`permission_requested` /
    `permission_resolved`, metadata only — never raw tool args). `Alineo.resume()` closes out
    approvals dropped when the old Pi process ended.
  - `abort()` auto-rejects any pending approvals; `steer()` leaves them open.
  - Enforcement is in-process (Pi's `tool_call` hook) — it stops a misbehaving model, not a
    process with shell access inside the sandbox actively defeating the gate (that's the
    deferred proxy tier). Ambient user extensions (`settings.json`, `.pi/extensions/`) still
    load and cannot bypass the gate (Pi's first-block-wins hook semantics).
  - Default behavior is unchanged: no `permissions` (or `"auto"`) loads no gate.

  See `examples/human-in-the-loop` and `plans/human-in-the-loop.md`. Fully durable pauses
  across `sb.pause()` / checkpoint (Phase 3c, needs an upstream Pi change) and the
  credential-proxy enforcement tier (Phase 4) are tracked as follow-ups in that plan.

### Patch Changes

- Updated dependencies [87a9c39]
- Updated dependencies [87a9c39]
- Updated dependencies [87a9c39]
- Updated dependencies [c4e64df]
  - @alineo-labs/core@0.4.0
  - @alineo-labs/sandbox@0.4.0
  - @alineo-labs/memory@0.2.1

## 0.3.0

### Minor Changes

- f987d00: Credential injection: sandboxes can now register credentials that get injected into outbound
  requests via OpenSandbox's Credential Vault, without the sandbox process ever holding the real
  value.

  - New `@alineo-labs/vault` package — `OpenSandboxCredentialBroker`, the default `CredentialBroker`
    implementation, wired up automatically by `@alineo-labs/sandbox` unless overridden.
  - `@alineo-labs/core`: new `CredentialBroker`/`CredentialBinding`/`CredentialSource` interfaces
    (mirrors `IStorageAdapter`'s shape), `sb.credentials.set()/patch()/remove()/listBindings()` on
    `SandboxHandle`, `SandboxHooks.onCredentialInjected`, and two new `LedgerEvent`s
    (`CredentialBound`/`CredentialRevoked`, binding metadata only — never the credential value).
    `CredentialSource` (`{ type: "env", varName }` vs. `{ type: "external" }`) lets `resume()` and
    `sb.fork()` resolve env-backed credentials automatically; anything else requires an explicit
    `resolveCredential` callback, and both now **throw** rather than silently drop a bound
    credential if one isn't resolvable.
  - `@alineo-labs/opensandbox`: `NetworkPolicy`/`NetworkRule`/`CredentialProxyConfig` types, and
    `networkPolicy`/`credentialProxy` on `CreateSandboxOptions`.
  - `@alineo-labs/sandbox`: `SandboxOptions.networkPolicy`/`credentialProxy`,
    `SandboxClientOptions.credentialBroker`, and `ResumeOptions.resolveCredential`. `sb.fork()`
    now also carries over the parent's own bound credentials to the child automatically (previously
    silently dropped), and takes an optional `{ resolveCredential, credentialProxy }`.
  - `alineo` (agent package): `AgentSpec.env` values can now be a `CredentialEnvBinding`
    (`{ credential, host, injection }`) instead of a plain string — that key never becomes a
    container env var at all; `Alineo.load()`/`.resume()`/`.spawn()` register it with the broker
    instead (including for a spawned child's own newly-declared bindings, previously dropped).
  - `alineo-cli`: `alineo init` now configures `[egress]` (`opensandbox/egress:v1.1.7`,
    `mode = "dns+nft"`) in the generated local server config by default — inert for any sandbox
    that doesn't request `networkPolicy`, but required before `credentialProxy: true` works at all
    against a fresh `alineo init` server.

  See `plans/credential-injection.md` for the full design (issue #203). Verified end-to-end against
  a live `opensandbox/server:latest` + `opensandbox/egress:v1.1.7`: registration, transparent
  injection, revocation, and `fork()` credential carrying. Two known limitations, both from the
  real Credential Vault API rather than this package: only `{ type: "header" }` credential bindings
  are supported for now (`query`/`path` injection has no direct equivalent in the sidecar's `Auth`
  model), and `OpenSandboxCredentialBroker.patch()` requires both `value` and `binding` together
  (the vault never echoes a credential's value back, so a partial update can't preserve the
  unspecified half).

- 223390e: Fill out the `@alineo-labs/memory` provider-agnostic layer introduced in a prior release:

  **Ledger scoping (`@alineo-labs/core`, `@alineo-labs/sandbox`, `@alineo-labs/sqlite`,
  `@alineo-labs/postgres`)** — `SandboxOptions.resourceId` threads a durable resource identity
  through the ledger's existing `sandbox_created` payload, the same additive mechanism `runId`
  already used (no schema migration). `resume()`, `restoreSnapshot()`, and `sb.fork()` inherit it
  automatically. `sb.fork()` also now records `parentSandboxId`, letting episodic memory walk a
  fork's ancestry. Both fields are optional and exposed on `SandboxDetails`/`ListSandboxOptions`.

  **Real persistence backends** — two new packages, `@alineo-labs/sqlite-memory` (file-based, via
  `bun:sqlite`, zero infrastructure) and `@alineo-labs/postgres-memory` (shared, multi-process,
  with row-level-security team isolation), each implementing `IWorkingMemoryProvider` and the
  new `IPrunableSemanticMemoryProvider` capability. Both rank semantic recall with an in-JS
  cosine scan (no vector index); the Postgres package's `vector` column is a plain array today,
  documented with the `pgvector` upgrade path.

  **Compaction** — `compactSemanticMemory()` (and `Memory.compactSemanticMemory()`) prunes old or
  excess facts via the new optional `IPrunableSemanticMemoryProvider` capability
  (`listAll`/`forget`, keyed by a stable per-fact `id`), supported by all three semantic
  providers now shipping (in-memory, SQLite, Postgres).

  **Lifecycle binding** — `createMemoryLifecycleHooks(memory, ref)` returns a composable
  `SandboxHooks` object that records the most recent checkpoint and active session into working
  memory, using `@alineo-labs/core`'s existing hooks extension point rather than any change to
  sandbox lifecycle internals.

  **Episodic memory** — `episodicRecall()`'s default session resolver now matches on
  `resourceId` directly (falling back to the old name-matching convention for pre-existing
  ledger data), and gains a `branch: "lineage"` option that walks `parentSandboxId` ancestry.

  **Agent wiring (`alineo`)** — `Alineo.load()`/`.resume()`/`.attach()` accept an optional
  `memory: Memory`; `.spawn()` carries it over to the child automatically. `agent.resourceRef`
  defaults to `{ resourceId: agent.name }`, matching `episodicRecall()`'s own naming convention.

  **Embeddings (`@alineo-labs/model-providers`, unpublished/private)** — `createNvidiaEmbeddingProvider()`
  wraps NVIDIA NIM's embeddings endpoint, duck-typed to `EmbeddingProvider`'s shape with no
  dependency on `@alineo-labs/memory`.

- 223390e: Build the four differentiators no capability-matching framework can structurally replicate,
  since each depends on alineo's own execution ledger or sandbox substrate:

  **Verified memory, actually enforced** — every `MemoryFact` returned by `recall()`/`listAll()`
  now carries a `verified` flag, computed (never caller-set) as `sourceRef != null` at
  `remember()` time by all three semantic providers (in-memory, SQLite, Postgres — no schema
  change, derived from the existing `source_sandbox_id` column). A fact traceable to a real
  ledger entry is now distinguishable from a free-form one.

  **True forkable memory** — `Memory.fork(parentRef, childResourceId)` copies a resource's
  working memory (always) and semantic memory (when the provider supports the pruning
  capability) into a brand-new, independently mutable resource scope — the memory-layer
  counterpart to `sb.fork()`'s copy-on-write sandbox snapshot. `Alineo.spawn()` now calls this
  automatically when the parent agent has `.memory` configured.

  **Branch-true episodic memory** — `episodicTree()` reconstructs the actual fork tree from
  `parentSandboxId` (each session as its own node, forked sessions nested under their parent)
  instead of `episodicRecall`'s flattened chronological stream, so an agent can distinguish "what
  happened on this branch" from "what happened on a sibling branch forked from the same point."

  **Team access control extended to every backend** — `withTeamAccessControl()` /
  `withTeamAccessControlSemantic()` wrap any provider with app-layer `teamId` enforcement
  (checked via a caller-supplied `TeamAccessChecker`, throwing `MemoryAccessDeniedError` before
  the wrapped provider is touched), closing the gap where only `@alineo-labs/postgres-memory`'s
  row-level security was a real access-control boundary — every other provider only isolated
  `teamId` structurally. Composable with Postgres's own RLS for defense-in-depth.

  88 memory package tests (was 63), 18 sqlite-memory tests (was 17). Full workspace typecheck
  (17/17) and lint pass.

### Patch Changes

- 84b7862: Internal: enabled Oxlint's type-aware linting repo-wide and fixed every finding it surfaced
  (681 → 0). Almost entirely non-behavioral (removing unnecessary type assertions, replacing
  non-null assertions with real invariant checks, fixing tsconfig gaps that were masking latent
  type errors) — flagged the couple of exceptions below since they do change observable behavior.

  - `alineo-cli`'s Pi bootstrap extension (`pi-extension/alineo.ts`) no longer replaces an
    empty-but-present `stderr` string with a generic fallback message in its install/init failure
    notifications — only a genuinely missing `stderr` falls back now.
  - `@alineo-labs/core`'s `SandboxCore` gained a couple of small correctness fixes surfaced along the
    way: `bun:sqlite`'s deprecated `exec()` alias replaced with `run()`, and a `finally`-block cleanup
    path in a test that could previously mask a real assertion failure with an unrelated error now
    logs instead of throwing.
  - `packages/cli/src/tui/chat.ts`'s `AgentEvent` switch now lists all 14 previously-implicit
    "ignored" event kinds explicitly instead of a bare `default`, so a future new event kind fails
    exhaustiveness and forces a conscious decision, rather than silently landing in "ignored".

  No public API changes. Full `typecheck`/`test`/`build` suite passes for every package.

- Updated dependencies [f987d00]
- Updated dependencies [223390e]
- Updated dependencies [223390e]
- Updated dependencies [223390e]
- Updated dependencies [223390e]
- Updated dependencies [84b7862]
  - @alineo-labs/core@0.3.0
  - @alineo-labs/sandbox@0.3.0
  - @alineo-labs/memory@0.2.0

## 0.2.0

### Minor Changes

- 31d59b0: **Breaking:** `Alineo.load()` no longer does its own file I/O — see
  [#184](https://github.com/DrejT/alineo/issues/184).

  `load()`'s first argument is now the spec object itself, not a file path. `specPath` was read
  exactly once and never touched again — coupling the SDK to `Bun.file()` and the local filesystem
  for something that has nothing to do with what `load()` actually does (spin up a sandbox, install
  Pi, run setup, checkpoint). Anyone who already had the spec — fetched over HTTP, pulled from a
  database, generated programmatically — previously had to write a temp file just to call it.

  ```diff
  -const agent = await Alineo.load("./agents/my-agent.json", { adapter });
  +const spec = await Bun.file("./agents/my-agent.json").json();
  +const agent = await Alineo.load(spec, { adapter });
  ```

  The spec is still validated internally regardless (via `validateAgentSpec()`) — a raw
  `JSON.parse()`'d object works fine, you don't need to call `validateAgentSpec()` yourself first
  unless you want validation errors to surface before any sandbox/network work starts.

  `Alineo.resume()` keeps accepting a bare path (`opts.specPath`) since it has a genuine
  filesystem-coupled fallback `load()` doesn't: when neither `opts.spec` nor `opts.specPath` is
  set, it queries the ledger for the sandbox's name and reads `./agents/<name>.json`. It also gains
  `opts.spec` for the same no-I/O path as `load()`:

  ```ts
  const agent = await Alineo.resume(savedSandboxId, { adapter, spec }); // no file read at all
  ```

  `Alineo.spawn()`/`alineo fork` are unaffected — out of scope for this change (they still take a
  child spec path, per issue #184's own scope note).

  Surveyed via DeepWiki against crewAI (Pydantic — separate file-path and object entry points),
  Flue (Valibot — `parseFlueConfig(value: unknown)` decoupled from `loadFlueConfig(path)`), and
  vercel/eve (Zod — `compileAgentConfig(..., { definition?: unknown })`) while researching this:
  every comparable spec-loading system keeps the validator I/O-free and splits the path-based
  convenience wrapper out separately, rather than unioning `path | object` into one signature. This
  change follows the same shape.

- 8bfd7c6: `validateAgentSpec()` is now backed by a real schema (Zod) instead of a handful of hand-rolled
  `if`/`throw` checks — see [#185](https://github.com/DrejT/alineo/issues/185).

  - **Every field is now validated**, not just `name`/`cli`/`spawnDepth`/`maxAgents` — `resources`,
    `env`, `setup`, `packages`, and the rest were previously passed through with zero runtime
    checking (`item as unknown as AgentSpec`). A malformed `resources.cpu` or a non-string `env`
    value now fails fast at `validateAgentSpec()` instead of surfacing later, mid-`loadAgent()`,
    as a much less legible error.
  - **Every problem is reported in one throw, not just the first.** A spec with three unrelated
    issues used to require three fix-and-retry rounds; it now reports all three at once.
  - **New export: `AgentSpecValidationError`** (thrown in place of a bare `Error`) — carries a
    pre-formatted, human-readable `.message` plus a structured `.issues: { path, message, code }[]`
    array for callers that want to handle failures programmatically (e.g. highlight the offending
    field in a UI) instead of parsing the message string.

  Unknown top-level fields on a spec are still passed through untouched (not stripped, not
  rejected) — same forward-compatible behavior as before, now explicit via `.loose()` rather than
  an implicit side effect of the old type cast.

  ```ts
  import { Alineo, AgentSpecValidationError } from "alineo";

  try {
    const spec = await Bun.file("./agent.json").json();
    const agent = await Alineo.load(spec, { adapter });
  } catch (e) {
    if (e instanceof AgentSpecValidationError) {
      for (const issue of e.issues) console.error(`${issue.path.join(".")}: ${issue.message}`);
    }
    throw e;
  }
  ```

- d628de4: **Breaking:** this package is now published as `alineo` (was `@alineo-labs/agent`). The sandboxed
  coding agent — `import { Agent } from "@alineo-labs/agent"` — moves to the top-level `alineo`
  package name as `Alineo`, per the naming inversion tracked in
  [#182](https://github.com/DrejT/alineo/issues/182): `alineo` is the package most people install
  first, so it should hand them the sandboxed agent, not the lower-level sandbox client.

  ```diff
  -import { Agent } from "@alineo-labs/agent";
  -const agent = await Agent.load("./agent.json", { adapter });
  +import { Alineo } from "alineo";
  +const spec = await Bun.file("./agent.json").json();
  +const agent = await Alineo.load(spec, { adapter });
  ```

  `Agent.resume()`/`Agent.spawn()`/`Agent.attach()` become `Alineo.resume()`/`Alineo.spawn()`/
  `Alineo.attach()` — same signatures, except `load()`/`resume()` also stop accepting a bare path
  in this same release, see [#184](https://github.com/DrejT/alineo/issues/184)'s own changeset
  entry. Every other exported type keeps its name (`AgentSpec`, `AgentEvent`, `AgentStream`,
  `AgentSnapshotStore`, etc.) — only the class itself is renamed.

  The package formerly published as `alineo` (the sandbox client) moves to `@alineo-labs/sandbox` —
  see that package's own changeset entry. If you depended on both, both import specifiers change.

### Patch Changes

- 3ce92a3: Fix `Alineo`-based scripts hanging after `agent.close()` instead of exiting — see [#189](https://github.com/DrejT/alineo/issues/189).

  `sseStream()` (backing `agent.prompt()`/`agent.bash()`) deliberately leaves its connection to the
  Pi bridge open when `[DONE]` arrives mid-stream, same reasoning as `ExecClient.parseSSE`
  (avoids upsetting the OpenSandbox proxy relaying it — see that method's own comment). Unlike
  execd's exec/code streams, though, the bridge's `: ping` heartbeat means there's no bounded
  server-side timeout to ever resolve one of these on its own — so with nothing disposing of it,
  the dangling connection kept the process alive indefinitely, even after the sandbox itself was
  already torn down.

  `agent.close()` now force-closes any dangling prompt/bash stream via a new
  `PiAdapter.disposeConnections()`, mirroring `ExecClient.disposeConnections()`'s existing pattern.
  Uses `AbortController` rather than `reader.cancel()` — the latter was observed to leave the
  underlying socket referenced (keeping Bun's event loop alive) on this bridge's specific
  long-lived, heartbeat-pinged connections, even though it works fine for execd's own
  bounded-lifetime streams.

  This fully resolves the hang for a script making exactly one `prompt()`/`bash()` call before
  closing. A script making two or more such calls before `close()` can still hang intermittently,
  even though every connection's `abort()` fires correctly client-side — not deterministic (fast,
  back-to-back calls reproduced it consistently in testing; a real, slower multi-call flow like
  `cookbooks/ai-agent-bugfix`'s did not). The timing-dependence points to the same "race at close"
  class of bug as [opensandbox-group/OpenSandbox#1277](https://github.com/opensandbox-group/OpenSandbox/issues/1277)
  (execd's malformed chunked-SSE termination confusing the OpenSandbox control server's own proxy
  relay, which every bridge connection is routed through under `useServerProxy: true`) — not
  fixable from this package alone. Tracked in #189.

- Updated dependencies [d628de4]
- Updated dependencies [d628de4]
  - @alineo-labs/core@0.2.0
  - @alineo-labs/sandbox@0.2.0

## 0.1.1

### Patch Changes

- 0240c0f: Raise `sseStream`'s default inactivity timeout from 60s to 3 minutes. Pi's own `bash` tool is
  not incrementally streamed, so a single tool call that spins up a whole child sandbox (e.g. a
  master session running `alineo fork` on itself, as in `examples/rlm-repo-fanout`) produces zero
  `AgentEvent`s for as long as that call takes — child sandbox provisioning plus Pi CLI install
  alone routinely took 30-150s+ in testing, regularly exceeding the old 60s default and killing
  otherwise-healthy sessions mid-run. Confirmed via a real `examples/rlm-repo-fanout` run: the
  exact `alineo fork` tool call that previously crashed the host script with `PromptTimeoutError`
  at 60s now completes normally under the new default. Callers needing something tighter or
  looser can still pass `inactivityTimeoutMs` explicitly to `prompt()`.

## 0.1.0

### Major Changes

- 2a61e0c: Rename the project from drej to alineo. Breaking change: every published package's name
  changed.

  - SDK: `drej` → `alineo` (`import { Drej } from "drej"` → `import { Alineo } from "alineo"`).
    `DrejError`/`DrejOptions` → `AlineoError`/`AlineoOptions`.
  - CLI: `drejx` → `alineo-cli` (npm package name), binary command `drejx` → `alineo`
    (`drejx init` → `alineo init`, etc). `~/.config/drejx/` → `~/.config/alineo/`,
    project-local `drej.config.json` → `alineo.config.json`, `.drej/` → `.alineo/`.
  - Scoped packages: `@drej/*` → `@alineo-labs/*` across all 14 previously-scoped packages.
  - Environment variables: `DREJ_*`/`DREJX_*` → `ALINEO_*` (the two-prefix split collapses to
    one now that the CLI binary and SDK class share the same root name).

  This is a code-level rename only — package/CLI/env-var/config-path identifiers. GitHub
  org/repo, deploy domains, and Cloudflare project names are unchanged in this pass (that
  infra isn't provisioned under the new name yet).

### Minor Changes

- 637b678: Add `runId` — a first-class way to correlate sandboxes belonging to the same logical run, surfaced through `SandboxDetails.runId` and filterable via `client.sandboxes.list({ runId })`/`listByName({ runId })`.

  - `SandboxOptions.runId` (optional, defaults to a fresh `crypto.randomUUID()` if omitted) is recorded on every sandbox-creation path (`client.sandbox()`, `client.resume()`, `client.restoreSnapshot()`, `sb.fork()`, environment-backed sandboxes) — a resumed, restored, or forked sandbox always inherits its origin's `runId` rather than getting a new one.
  - `sb.fork(tag?, runId?)` gains an optional explicit override, needed across a process boundary (e.g. `alineo fork`, which re-`Agent.attach()`es in a brand-new CLI process with no access to the original in-memory closure) — same reasoning `ALINEO_SPAWN_DEPTH` already established, generalized to run identity.
  - `Agent.load()`/`Agent.resume()` accept an optional `runId`, bake `ALINEO_RUN_ID` into the sandbox's env alongside `ALINEO_SPAWN_DEPTH`/`ALINEO_MAX_AGENTS`/`ALINEO_OBSERVABILITY`, and expose it as `agent.runId`. `Agent.spawn()`/`alineo fork` force-inherit it into every forked child, tamper-resistant like the existing budget fields. `alineo spawn` gains a `--run-id` flag.
  - `runId` also rides along in `SandboxOptions.metadata`/`CreateSandboxOptions.metadata` at every creation path, since the ledger alone can't correlate sandboxes across separate adapter instances (e.g. a forked child writing to its own in-container ledger file) — the OpenSandbox control plane is the one channel every caller shares regardless of adapter, and its `Sandbox` type already declares (and, verified against a live server, actually echoes back) `metadata`.
  - Both storage adapters (`@alineo-labs/sqlite`, `@alineo-labs/postgres`) extend their aggregation query to surface `runId` on `SandboxDetails` and support it as a `ListSandboxOptions` filter — no schema migration needed, read out of the existing JSON payload.

### Patch Changes

- e1f6621: Fix `alineo init`'s Docker container silently losing every cached agent snapshot whenever it's
  removed and recreated (host reboot with no restart policy, `docker system prune`, a stray
  `docker rm`) — not just restarted. OpenSandbox itself persists snapshot metadata durably in a
  SQLite db meant to survive the server process restarting, but `alineo init` never bind-mounted
  that db's directory to the host, so it only ever survived alongside the container's own
  lifecycle. `~/.config/alineo/opensandbox-data` is now bind-mounted into the container at `/data`,
  with `[store].path` pinned explicitly in the generated `server.toml`, so the durability
  guarantee OpenSandbox already provides actually holds (fixes #20).

  Also: `Agent.load()`'s snapshot-restore fallback now logs the real error instead of a bare
  "snapshot stale, rebuilding..." — useful for any other reason a cached snapshot might fail to
  restore, not just this one.

- bd95393: Remove `private: true` from the 10 publishable packages so they can actually be published to
  npm. No functional or API changes — this is the last step of npm-publish readiness (repository
  URLs, `publishConfig`, and `bin`/`repository` fields were already correct).
- 735ecf7: `Agent.prompt()`'s SSE stream had no timeout at all — if the underlying Pi process ever went
  silent (the bridge's own keep-alive heartbeat kept the raw connection alive regardless), every
  caller up the chain blocked forever with zero visibility. Added an inactivity timeout, keyed off
  real `AgentEvent`s rather than raw stream activity so the heartbeat can't mask a genuine stall,
  via a new `inactivityTimeoutMs` option (default 60s) and a new `PromptTimeoutError`. `alineo
fork`/`spawn`/`prompt --prompt` now also expose this as `--timeout SECONDS`, and their `--json`
  output reports `toolCalls` alongside `reply` so a turn that made tool calls but produced no
  final text isn't indistinguishable from one that did nothing at all.
- acc51e3: Update package.json repository fields to the renamed GitHub repo (DrejT/drej -> DrejT/alineo). No behavior change.
- Updated dependencies [a9564e1]
- Updated dependencies [b03ae19]
- Updated dependencies [7acdf32]
- Updated dependencies [bd95393]
- Updated dependencies [2a61e0c]
- Updated dependencies [637b678]
- Updated dependencies [acc51e3]
  - @alineo-labs/core@1.0.0
  - alineo@1.0.0

## 0.6.2

### Patch Changes

- Updated dependencies [cc5059a]
  - @drej/core@0.6.3
  - drej@0.10.4

## 0.6.1

### Patch Changes

- 5a01e36: Docs only, no behavior change. Fixed JSDoc comments that had drifted from the
  code they document — mostly leftovers from the `sandbox.ts`/`agent.ts` module
  split:

  - `SandboxCore.exec()`'s interactive-mode doc was missing `close()` from the
    `InteractiveExecHandle` method list.
  - `fork()` (both the `Sandbox` method and the underlying `lifecycle.ts`
    function) claimed to be equivalent to `checkpoint()` + `Drej.resume()`; it's
    actually equivalent to `checkpoint()` + `Drej.restoreSnapshot()` — no exec
    history is replayed, unlike `resume()`.
  - `SandboxInternal`'s doc referenced a nonexistent `_replayCache` field (the
    real field is `replayCache`, not private).
  - `SandboxError`'s doc said it's only thrown for create/boot/`Running`
    failures; it's also thrown for the paused-sandbox guard, unsupported
    `fork()`, and snapshot failures.
  - `StepTimeoutError`'s doc referenced a nonexistent `RunOptions.stepTimeoutMs`
    and a rollback behavior that was never implemented — this class is
    currently unused; the doc now says so instead of describing a mechanism
    that doesn't exist.
  - `SandboxOptions.name`'s doc referenced a "shortRunId" that isn't a real
    concept in this codebase; the actual default uses the first 8 characters of
    `sandboxId`.
  - `Agent`'s class-level `@example` called `Agent.load()` without the required
    `opts.adapter` argument.
  - `Agent.attach()`'s doc said its main caller is `drejx spawn`; it's actually
    `drejx fork` (`drejx spawn` calls `Agent.load()`, not `attach()`).
  - `Agent.spawn()`'s doc referenced `fork()`/`clone()` as being "above" it in
    the file; they're below.

  Docs site (`apps/docs/`, not a published package) updated to match, plus a
  broader sweep found unrelated pre-existing drift fixed in the same pass:

  - `core/api-reference/errors.mdx`'s `SandboxError` hierarchy summary was
    narrower than its own detailed section below it — broadened to match.
  - `core/patterns/fork.mdx` now calls out that `fork()` matches
    `restoreSnapshot()`, not `resume()`.
  - Added `restoreSnapshot()` and `connect()` sections to
    `core/api-reference/drej-client.mdx` — both are public `Drej` client
    methods that had no documentation anywhere on the site. `resume()`'s
    signature was also missing its `opts?: { tag?: string }` param.
  - `core/concepts/sandboxes.mdx` showed `SandboxOptions.resources` as fully
    optional (`{ cpu?, memory?, gpu? }`); `cpu`/`memory` are actually required.
  - `core/building/exec.mdx`'s `execCode()` example omitted the `entrypoint`
    override that `opensandbox/code-interpreter` requires to actually start,
    and its "stateful execution" example hand-rolled a context object instead
    of calling `createCodeContext()` (contradicting the code's own docstring).
  - `core/building/file-ops.mdx` claimed all file operations are queueable in
    `SandboxBuilder`; only `writeFile`/`readFile`/`deleteFile`/`moveFile` are.
  - `core/api-reference/index.mdx` and `core/concepts/storage-adapters.mdx`
    said "`Drej` has no `connect()`" — false, conflating the storage adapter's
    optional `connect()`/`close()` with the client's own real `connect()`
    method. Reworded to distinguish the two.
  - `core/adapters/custom.mdx` and `core/adapters/postgres.mdx` overstated
    adapter `close()` as running "when the process exits" — it only runs on
    `beforeExit`, which long-running servers never reach.
  - `agent/api-reference/agent.mdx`: `ThinkingLevel` documented as
    `"low" | "medium" | "high"`, missing `"none"`; default `serverUrl` shown as
    `http://localhost:8080` instead of the actual `http://127.0.0.1:8080`
    (the source has an explicit comment warning against `"localhost"` due to
    IPv6/IPv4 resolution issues on some hosts).
  - `workflow/building/parallel-sequence.mdx`'s `SequenceStep` interface
    omitted `env`/`timeout` fields, showed `resources` as optional when it's
    required, and claimed `prev` is `{ stdout: "", vars: {} }` on the first
    step when it's actually `undefined`.
  - `workflow/building/control-flow.mdx` reused the name `FlushContext` for a
    3-field shape that doesn't match the real (4-field) exported
    `FlushContext` interface — renamed to avoid the collision.
  - `drejx/commands/add.mdx` claimed `add` throws without a prior `drejx init`;
    it actually falls back to an auto-created global config.
  - `drejx/registry/schema.mdx` said spec validation only checks `name`/`cli`;
    it also validates `spawnDepth`/`maxAgents`.
  - `drejx/commands/index.mdx` claimed every agent-lifecycle command addresses
    sessions by sandbox ID; `fork`/`logs` actually address by name.
  - Fixed a broken same-page anchor link in `drejx/commands/fork.mdx`, and two
    more `localhost:8080` → `127.0.0.1:8080` corrections in
    `drejx/commands/init.mdx` and `drejx/getting-started/quickstart.mdx`.

- 5a01e36: Docs only, no code change. `packages/cli/README.md` had drifted badly — it
  documented only 4 of 10 commands (`init`/`add`/`list`/`remove`), leaving the
  entire "Agent — session lifecycle" group (`spawn`/`prompt`/`fork`/`agents`/
  `kill`/`logs`) undocumented, and described `drejx list`/`drejx remove` as
  operating on a `.drej/sandboxes.json` file that no longer exists. Rewrote it
  to cover every command, the `spawnDepth`/`maxAgents` recursive-spawning
  semantics, and the `pi install npm:drejx` distribution path.

  `packages/agent/README.md` was missing `Agent.attach()` and `agent.spawn()`
  entirely — the sandbox-level forking capability — despite otherwise being
  accurate. Added both, plus the `spawnDepth`/`maxAgents` spec fields to the
  Agent spec table.

  Root `README.md`'s packages table was missing `@drej/flue` — same drift
  pattern already fixed in `CLAUDE.md` during the codebase restructure, just
  never applied here.

  Also fixed a longstanding bug (present since the README's first commit, well
  before this session): every `Agent.load()`/`Agent.resume()` example across
  `packages/agent/README.md` and the docs site omitted the required
  `opts.adapter` field, so copy-pasting any of them would fail to compile.
  `@drej/agent` deliberately has no storage-adapter dependency of its own — the
  fix is docs-only (construct a `SQLiteAdapter`/`PostgresAdapter` explicitly in
  every example), not a behavior change to the SDK itself.

  Docs site (`apps/docs/`, not a published package) also updated to match:
  added the 6 missing `drejx` command pages (`spawn`/`prompt`/`fork`/`agents`/
  `kill`/`logs`), `Agent.attach()`/`agent.spawn()` in the API reference, and
  corrected several pages that still claimed "drejx never touches a sandbox" —
  no longer true since it gained a full agent-session-lifecycle command group.

- Updated dependencies [5a01e36]
  - @drej/core@0.6.2
  - drej@0.10.3

## 0.6.0

### Minor Changes

- 7bd8e5d: Renamed CLI commands: `drejx run` → `drejx spawn` (start a fresh, independent agent sandbox from a spec), and the previous `drejx spawn` (fork a running session's own live sandbox into a child) → `drejx fork`. "Spawn" now consistently means "create," matching how it reads; "fork" now names the operation that actually forks live state, matching `Agent.spawn()`'s own doc language.

  Renamed `--spawn-depth` to `--depth` on `spawn`/`fork` (POSIX-style, and paired now with the new `--max` flag below).

  Added a `--max` flag (and matching `maxAgents` spec field) — a separate, optional ceiling on total descendants for a lineage, distinct from `--depth`'s nesting-depth limit. Unset means uncapped for this dimension; `--depth` alone still gates whether spawning/forking is allowed at all. Enforced per-lineage only — sibling branches forked in parallel don't share or coordinate this budget with each other. Implemented the same tamper-resistant env-counter pattern as `spawnDepth`/`DREJX_SPAWN_DEPTH`, via a new `DREJX_MAX_AGENTS` env var.

  `drejx prompt`/`drejx kill`'s `--spec`-adjacent internals and the Pi extension's `drejx_run` tool are updated to `drejx_spawn` to match the rename.

  `drejx agents` now cross-checks the ledger's "Running" sandboxes against the live OpenSandbox control plane before listing them — a sandbox that died ungracefully (crashed, expired via OpenSandbox's own TTL, deleted outside drej) previously stayed listed as "Running" forever, since nothing ever told the ledger otherwise.

### Patch Changes

- e343eab: Internal restructure: extract the ~540-line Node.js bridge script out of
  `packages/agent/src/adapters/pi.ts`'s `BRIDGE_SCRIPT` template literal into a
  real file, `packages/agent/src/adapters/pi-bridge.js` — it now gets actual
  lint/format coverage instead of living as an opaque string with zero tooling
  support. Read at runtime relative to its own module location and copied
  into `dist/` alongside `index.mjs` by tsdown's `copy` config, so resolution
  works identically in dev and the published package. (Bun's native text
  import attribute was tried first but isn't understood by rolldown, the
  bundler this package's publish build actually uses.)

  No behavior change — the bridge script's content is byte-identical, verified
  by evaluating the original template literal and diffing against the
  extracted file before making the switch. Part of the codebase restructure
  plan (plans/codebase-restructure.md, Phase 4).

- e78be8b: Fix the Pi bridge's `/prompt` and `/bash` SSE responses dying on OpenSandbox's generic port-proxy: that endpoint proxies through an httpx client with no configured read timeout (defaults to 5s), so any gap that long between bytes written — model thinking time, a slow tool call — got the proxy's connection killed, surfacing as a 500 or a silently-truncated stream. A periodic `: ping` SSE comment now keeps that idle timer from firing during long-running prompts and bash calls.
- e78be8b: Fix the Pi bridge silently dropping a rejected `/prompt` call. When Pi rejects a prompt outright (e.g. no API key configured for the provider), its ack isn't tracked the way `/bash` results are, so the bridge previously just discarded it — the client's SSE stream would sit open indefinitely (kept alive by the heartbeat) instead of ever completing. The bridge now forwards the rejection as an error and ends the stream immediately.
- e78be8b: Fix `drejx spawn` when run from inside its own sandbox (the actual `Agent.spawn()` use case): it previously looked up the caller's own running session by name in the local ledger, but a session created via `Agent.load()` from a host process has its `sandbox_created` event recorded in a different `IStorageAdapter` than whatever `drejx spawn` opens from `drej.config.json` inside the container — two independent SQLite files that can never see each other. `drejx spawn` now resolves its own sandbox ID from `DREJ_SANDBOX_ID`, an env var every agent-creation path (`Agent.load()`, `Agent.resume()`, `Agent.spawn()`) now writes to `/etc/drej-env`, falling back to the old ledger lookup only when that's unset.

  Also fixes `Agent.attach()` throwing "Unable to connect" on this same self-attach path: it read `/etc/drej-env` via a network exec call to the sandbox's own externally-facing endpoint, which Docker's default bridge network can't hairpin a container back to itself through. When the target sandbox ID matches this process's own `DREJ_SANDBOX_ID`, it now reads the file from the local filesystem directly instead.

- e343eab: Internal restructure: split `packages/agent/src/agent.ts` (688 lines, one
  class with ~30 methods) into `packages/agent/src/agent/` — `validation.ts`
  (spawn-depth/max-agents helpers, moved verbatim), `internal.ts` (a
  package-private `AgentInternal` facade), `factory.ts` (the `load`/`resume`/
  `attach`/`spawn` bodies, which own nearly all of the real complexity —
  snapshot restore, env resolution, spawn-depth/max-agents enforcement),
  `session-control.ts`, `model.ts`, `introspection.ts`, `lifecycle.ts` (the
  ~20 thin `_adapter` delegator methods, grouped by concern), and a thin
  `agent.ts` composing them.

  No public API change — `Agent`'s method signatures, return types, and
  behavior are identical. Part of the codebase restructure plan
  (plans/codebase-restructure.md, Phase 3).

- Updated dependencies [e343eab]
  - @drej/core@0.6.1
  - drej@0.10.2

## 0.5.0

### Minor Changes

- dd89d67: Add `Agent.spawn()`: fork a running agent's live sandbox — filesystem, installed packages, checked-out state — into an independent child running its own Pi bridge, instead of always starting a child from a spec's own snapshot. Exposed via `drejx spawn <name> <child-spec> [--prompt] [--spawn-depth N] [--json]`.

  - `AgentSpec` gains an optional `spawnDepth` field, translated by `Agent.load()`/`Agent.resume()` into `DREJX_SPAWN_DEPTH`. `Agent.spawn()` refuses unless this is a positive integer, and force-computes `depth - 1` into the child regardless of what the child's own spec says — a tamper-resistant counter, not something a spec author or the model can hand-propagate incorrectly.
  - The child's environment is resolved fresh from its own spec, then every name the parent's own env declares is explicitly `unset` in the exact shell command that starts the child's bridge — verified live that `sb.fork()`'s forked container otherwise carries the parent's env vars forward regardless of what's written to `/etc/drej-env`.
  - `Agent.attach()`: connects to a running sandbox without touching its Pi bridge, unlike `resume()` — needed because `drejx spawn` runs as a CLI process invoked by the very Pi bash-tool call it's attaching to; going through `resume()` there would kill the bridge running the process making the call.
  - Fixes two pre-existing gaps in `drej`'s `client.restoreSnapshot()` and `client.connect()`, found while building this: neither wired up the `fork` dependency on the `Sandbox` it returned, so `.fork()` (and now `Agent.spawn()`) would throw "fork() is not supported on this sandbox" for any agent loaded from its snapshot fast path, or attached to via `Agent.attach()`. `client.connect()` now accepts an optional `resources` param to enable this.

### Patch Changes

- Updated dependencies [dd89d67]
  - drej@0.10.1

## 0.4.0

### Minor Changes

- b7aaa2f: Add `agent.getState()`, wrapping Pi's `get_state` RPC command. Returns the current model, thinking level, streaming/compaction status, queue modes, and session identity — the only piece of Pi's RPC surface that wasn't already exposed (every other method already had an `Agent` wrapper). Needed to show live agent status (current model, thinking level, auto-compaction) without guessing from side effects of other calls.

### Patch Changes

- 5055755: `AgentSpec.cliVersion` now actually pins the installed Pi CLI version. Previously it was only used as a setup-hash cache-key input — `install()` always ran `npm install -g @earendil-works/pi-coding-agent` with no version qualifier, so setting `cliVersion` had no effect on which version got installed. `install()` now runs `npm install -g @earendil-works/pi-coding-agent@<cliVersion>` when `cliVersion` is set (accepts an exact version, a semver range, or a dist-tag like `"latest"`), and falls back to the bare package name when omitted.
- 9cc6b08: Default `serverUrl` (in `drej.config.json` / `readProjectConfig`) is now `http://127.0.0.1:8080` instead of `http://localhost:8080`. On hosts where `localhost` resolves to `::1` first but OpenSandbox only listens on IPv4, the old default caused every request — including `Agent.load()`'s sandbox creation — to fail with a socket error instead of connecting.
- Updated dependencies [13b826b]
- Updated dependencies [fa18120]
  - drej@0.10.0
  - @drej/core@0.6.0

## 0.3.2

### Patch Changes

- a4856f1: Fix every published package that depends on a sibling workspace package shipping a literal `"workspace:*"` version string instead of a real semver range.

  `changeset publish` always shells out to plain `npm publish`, which has no concept of the `workspace:` protocol — unlike `bun publish`/`pnpm publish`, which resolve it automatically. Every currently published version of `drej`, `@drej/agent`, `@drej/workflow`, and `drejx` has `"workspace:*"` in its `dependencies`, which `npm install` cannot resolve at all (`EUNSUPPORTEDPROTOCOL`). Installing any of these packages from npm fails outright.

  Added `scripts/resolve-workspace-protocol.ts`, run in CI immediately before `npm publish`, which rewrites every `workspace:*`/`workspace:^`/`workspace:~` dependency range to the corresponding package's already-resolved version before the tarball is packed.

- Updated dependencies [a4856f1]
  - @drej/core@0.5.3
  - drej@0.9.3
  - @drej/sqlite@0.3.4

## 0.3.1

### Patch Changes

- a91651c: Fix npm publish failures and a broken `drejx` CLI build:

  - Add the missing `repository` field to every published package's `package.json`. Without it, npm rejects publishes with `provenance: true` enabled (added previously) — every package failed to publish with a 422 "Error verifying sigstore provenance bundle" (see the last "Version Packages" release run).
  - Add `packages/cli` to the root `build` script. It was never built by CI before publish, so every previously-published `drejx` version (up to and including 0.2.1 on npm) shipped with no `dist/` folder at all — the CLI has never actually worked when installed from npm.
  - Remove a duplicate shebang in `packages/cli/tsdown.config.ts`'s `banner` config (the source file already has its own `#!/usr/bin/env bun`), which produced a syntactically broken `dist/index.mjs` whenever the package _was_ built manually.
  - Add `packages/agent` and `packages/cli` to the root `typecheck` script — both were previously only checked ad hoc.

- Updated dependencies [a91651c]
  - @drej/core@0.5.2
  - drej@0.9.2
  - @drej/sqlite@0.3.3

## 0.3.0

### Minor Changes

- fdc25db: Complete Pi RPC coverage: forward all Pi stdout events and implement all remaining RPC commands.

  **New `AgentEvent` variants (11):** `agent_start`, `agent_end`, `turn_start`, `turn_end`, `message_start`, `message_update` (with `delta` field renaming Pi's `assistantMessageEvent`), `message_end`, `queue_update`, `compaction_start`, `compaction_end`, `extension_error`.

  **New `Agent` methods (9):**

  - `abortBash()` — stop a running bash command without cancelling the whole prompt
  - `getSessionStats()` — token usage, cost, and message counts (`SessionStats`)
  - `getLastAssistantText()` — retrieve the last Pi response without iterating a stream
  - `getForkMessages()` — list fork entry points in the current session
  - `getCommands()` — introspect Pi slash commands, skills, and prompt templates (`PiSlashCommand[]`)
  - `setSessionName(name)` — set a display name for the current session
  - `setSteeringMode(mode)` — control how queued steers are applied (`"all" | "one-at-a-time"`)
  - `setFollowUpMode(mode)` — control how queued follow-ups are sent (`"all" | "one-at-a-time"`)
  - `exportHtml(outputPath?)` — export an HTML transcript to the sandbox filesystem

  **New exported types:** `SessionStats`, `PiSlashCommand`.

### Patch Changes

- 34cfa8b: Add the missing `license` field (Apache-2.0) to every published package's `package.json`, matching the repo's root `LICENSE` file.
- cf9af70: Fix extension_ui_request bug and add auto-retry API

  - **Bug fix**: `extension_ui_request` events from Pi extensions were silently dropped by the bridge. Dialog requests (select/confirm/input/editor) now receive an immediate `cancelled` response so Pi never stalls indefinitely. All extension UI events are forwarded through the stream as a new `extension_ui` AgentEvent.

  - **New**: `agent.setAutoRetry(enabled)` — enable or disable Pi's built-in exponential-backoff retry on transient errors (429, 5xx). On by default (3 attempts, 2 s / 4 s / 8 s).

  - **New**: `agent.abortRetry()` — abort an in-progress retry immediately.

  - **New events**: `auto_retry_start` and `auto_retry_end` are now forwarded through the AgentStream with full context (attempt, maxAttempts, delayMs, errorMessage, finalError).

- bca2a6b: Fix JSDoc comments that no longer matched the code they document (stale `DrejClient` references, incorrect claims about `DrejError`, `watchMetrics()`, `resume()`, `exec()` ledger logging, `CommandError`, `computeSetupHash`, `bash()` streaming, and the `when()` predicate context), and flag two fields (`AgentSpec.cliVersion`, `.metadata`, `.registryDependencies`) and one known concurrency limitation (`FlushContext` under `forEach({ concurrency > 1 })`) that are currently no-ops/buggy rather than doing what they were documented to do. No behavior changes — doc-only.
- 7fb9d35: Reword `AgentSpec.cliVersion`/`.metadata`/`.registryDependencies` JSDoc to state their current behavior as plain fact instead of flag-style "NOT YET IMPLEMENTED" annotations. No behavior change.
- 3f362d1: Enable npm provenance for published packages.
- Updated dependencies [34cfa8b]
- Updated dependencies [bca2a6b]
- Updated dependencies [3f362d1]
  - @drej/core@0.5.1
  - drej@0.9.1
  - @drej/sqlite@0.3.2

## 0.2.0

### Minor Changes

- f803858: Agent snapshotting: `Agent.load()` checkpoints the sandbox after Pi install and restores from the snapshot on subsequent loads, reducing startup from ~90s to ~8s. `checkpoint()` now returns the snapshot ID. New `Drej.restoreSnapshot(snapshotId, name, resources)` creates a sandbox from a snapshot without exec replay. `Agent.load()` accepts `{ rebuild: true }` to force reinstall.
- 3f55f48: Surface Pi tool call events through `AgentStream`

  `Agent.prompt()` and `Agent.bash()` now return `AgentStream` (an
  `AsyncIterable<AgentEvent>`) instead of `AsyncIterable<string>`. Each
  `AgentEvent` is a discriminated union:

  - `{ type: "text"; text: string }` — Pi's response text (as before)
  - `{ type: "tool_start"; toolCallId; toolName; args }` — Pi began a tool call
  - `{ type: "tool_update"; toolCallId; toolName; partialResult }` — streaming tool progress
  - `{ type: "tool_end"; toolCallId; toolName; result; isError }` — tool finished

  Use the new `textOnly(stream)` helper to filter to text only (drop-in for old
  `PromptStream` loops). `PromptStream` is kept as a deprecated type alias.

- e9a9110: Add `setup` steps to `AgentSpec`: declarative bash commands that run after Pi CLI install and are baked into the snapshot. Any change to the steps automatically invalidates the snapshot cache.
- b773030: Pi adapter: SSE streaming on prompt/bash responses, bash via ack-based pendingCmds (output extracted from RPC response data field), streamingBehavior support for mid-flight injection, steer acknowledgment, and 13 additional RPC commands (setModel, cycleModel, setThinkingLevel, cycleThinkingLevel, setAutoCompaction, compact, getMessages, getAvailableModels, clone, fork, followUp, abort, getLogs).
- c81c77d: Sandbox API extensions: `pause()` / `resume()`, `createSession()` / `BashSession` persistent shell sessions, `diagnosticLogs()` / `diagnosticEvents()`, `watchMetrics()` streaming, and `Drej.connect()` for attaching to an already-running container. Agent: `Agent.resume(sandboxId)` to reconnect a new host process to a live agent sandbox (restarts the bridge with `--continue`).

### Patch Changes

- a0c1eee: Add README to each published package so npm shows documentation on the package page.
- Updated dependencies [a0c1eee]
- Updated dependencies [f803858]
- Updated dependencies [c81c77d]
  - drej@0.9.0
  - @drej/sqlite@0.3.1
  - @drej/core@0.5.0

## 0.1.1

### Patch Changes

- 2c2eb16: Add JSDoc to all public exports: `Agent` class, `AgentSpec` interface fields, `PromptStream` type, `DrejAgentConfig`, and `readProjectConfig`.
- Updated dependencies [10417e3]
- Updated dependencies [5a63143]
- Updated dependencies [416bc72]
- Updated dependencies [f83ccf2]
- Updated dependencies [0398728]
- Updated dependencies [4f79c8e]
- Updated dependencies [2ed4de7]
- Updated dependencies [02bcb01]
- Updated dependencies [2bbd8dc]
- Updated dependencies [599d707]
  - drej@0.8.0
  - @drej/core@0.4.0
  - @drej/sqlite@0.3.0
