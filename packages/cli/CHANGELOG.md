# drejx

## 0.10.2

### Patch Changes

- Updated dependencies [9e4a577]
  - @alineo-labs/sandbox@0.8.11
  - alineo@0.15.9
  - @alineo-labs/sqlite@0.3.16

## 0.10.1

### Patch Changes

- f0d1b7b: `init` no longer leaves you without alineod when it cannot reach the registry. If it recreates alineod to add a key while offline, it starts the new container from the local image. If there is no local image, it keeps the old container.
- 46c1067: `init` now updates an existing alineod container. It pulls `ghcr.io/drejt/alineod:latest` and recreates the container when its image is older or it lacks a model key that you have now, and the new container keeps the old one's keys. It leaves a running alineod with open runs as it is and says so. Before, `init` reused the container it first created, with the image and keys of that time.

  A telemetry opt-out is also kept in `~/.config/alineo/telemetry.json`, so a CLI older than 0.10 still respects it, and an opt-out written there by an older CLI applies to this one.

## 0.10.0

### Minor Changes

- 2d2e81e: `alineo init` now sets up a first agent when it runs in a terminal. It asks which harness (Pi, Claude Code or Codex) and which model provider to use, asks for the key when it is not in the environment, and saves the key to `~/.config/alineo/credentials` with mode 0600 (the file never exists with wider permissions). For Pi, "Other provider" lists the providers that Pi 1.12.0 reads a key for, and the Pi agents that `init` writes pin that version. Then it adds the agent spec to the new `agents` map of `alineo.config.json` under its name, makes it the new `defaultAgent`, and offers to send a first prompt. `alineo start --prompt "..."` with no spec path starts the default agent, and `alineo prompt` finds it again. Flags (`--harness`, `--provider`, `--model`, `--name`) answer the questions without a terminal, and `--no-agent` skips the setup. Every command reads the saved keys, and `init` now also forwards `CLAUDE_CODE_OAUTH_TOKEN` and `CODEX_API_KEY` to alineod, and warns when alineod was created without the agent's key. `alineo start --prompt <msg>` no longer reads the prompt as the spec path.
- bd64b2e: Remove the interactive TUI. Bare `alineo` now prints the help in a terminal too. Use `alineo agents`, `alineo stop`, `alineo logs`, `alineo list` and `alineo start` for what its screens did. `alineo prompt` sends one message per command: there is no interactive chat now. The `@opentui/core` dependency is gone.
- 6804d83: Move telemetry settings into the `telemetry` field of `~/.config/alineo/config.json`. Existing `telemetry.json` files are migrated once and removed, and other global config keys are preserved.

### Patch Changes

- alineo@0.15.8
  - @alineo-labs/sandbox@0.8.10
  - @alineo-labs/sqlite@0.3.15

## 0.9.0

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

### Patch Changes

- Updated dependencies [5db7b43]
  - @alineo-labs/errors@0.5.0
  - alineo@0.15.7
  - @alineo-labs/sandbox@0.8.9
  - @alineo-labs/sqlite@0.3.14

## 0.8.12

### Patch Changes

- 408041a: `alineo <command> --help` (or `-h`) now prints that command's usage and runs nothing. Before, no command read the flag, so `alineo init --help` ran a real init and recreated the OpenSandbox and alineod containers. `alineo --help` now exits 0.
- a5eb0a6: The README examples now point at marketplace.alineo.tech, which serves the AgentSpec schema and the registry listings. registry.alineo.tech no longer resolves.
- Updated dependencies [a5eb0a6]
  - alineo@0.15.6

## 0.8.11

### Patch Changes

- alineo@0.15.5
  - @alineo-labs/sandbox@0.8.8
  - @alineo-labs/sqlite@0.3.13

## 0.8.10

### Patch Changes

- alineo@0.15.4
  - @alineo-labs/sandbox@0.8.7
  - @alineo-labs/sqlite@0.3.12

## 0.8.9

### Patch Changes

- Updated dependencies [21d5591]
  - @alineo-labs/errors@0.4.0
  - alineo@0.15.3
  - @alineo-labs/sandbox@0.8.6
  - @alineo-labs/sqlite@0.3.11

## 0.8.8

### Patch Changes

- alineo@0.15.2
  - @alineo-labs/sandbox@0.8.5
  - @alineo-labs/sqlite@0.3.10

## 0.8.7

### Patch Changes

- Updated dependencies [b000afc]
- Updated dependencies [62055f6]
- Updated dependencies [d8bc011]
  - alineo@0.15.1
  - @alineo-labs/sqlite@0.3.9

## 0.8.6

### Patch Changes

- b0508d7: `alineo init` help text now says it starts alineod as well as OpenSandbox.
- Updated dependencies [5bd6444]
- Updated dependencies [505fdfd]
- Updated dependencies [6a7c49f]
- Updated dependencies [982bb13]
- Updated dependencies [d0b419e]
- Updated dependencies [67bce9c]
  - alineo@0.15.0

## 0.8.5

### Patch Changes

- Updated dependencies [59ff054]
  - alineo@0.14.0

## 0.8.4

### Patch Changes

- Updated dependencies [924c659]
  - alineo@0.13.0

## 0.8.3

### Patch Changes

- Updated dependencies [318ae63]
- Updated dependencies [7e3cf26]
  - alineo@0.12.0

## 0.8.2

### Patch Changes

- Updated dependencies [08439ed]
  - alineo@0.11.5

## 0.8.1

### Patch Changes

- @alineo-labs/sandbox@0.8.4
  - @alineo-labs/sqlite@0.3.8
  - alineo@0.11.4

## 0.8.0

### Minor Changes

- f47e21b: A child can run in its parent's sandbox: `sandbox: "parent"` on `POST /runs/:runId/agents` (`agent_spawn`, `alineo spawn --share-sandbox`), when the run was created with `allowSharedSandbox`. The agents share files, network rules and credentials, and have no isolation from each other. Only for agents whose loop runs in alineod.

### Patch Changes

- alineo@0.11.3
  - @alineo-labs/sandbox@0.8.3
  - @alineo-labs/sqlite@0.3.7

## 0.7.1

### Patch Changes

- Updated dependencies [f82d3a5]
  - alineo@0.11.2
  - @alineo-labs/sandbox@0.8.2
  - @alineo-labs/sqlite@0.3.6

## 0.7.0

### Minor Changes

- 7042452: A message board for the agents of an alineod run. `alineo post` and `alineo board` work inside a sandbox alineod
  made. Adds the `board.posted` event, the `board` subject, the `post` verb, the board's wire schemas and the
  `POST_NOT_FOUND` and `RUN_CLOSED` error codes.

### Patch Changes

- Updated dependencies [7042452]
  - @alineo-labs/errors@0.3.0
  - alineo@0.11.1
  - @alineo-labs/sandbox@0.8.1
  - @alineo-labs/sqlite@0.3.5

## 0.6.1

### Patch Changes

- Updated dependencies [6f4b7c4]
- Updated dependencies [07f014c]
- Updated dependencies [81e3023]
- Updated dependencies [9b968c0]
- Updated dependencies [e09e5c6]
- Updated dependencies [a186543]
- Updated dependencies [3d9a983]
  - @alineo-labs/sandbox@0.8.0
  - alineo@0.11.0
  - @alineo-labs/sqlite@0.3.4

## 0.6.0

### Minor Changes

- 913466d: Inside a sandbox alineod made, `alineo agents`, `alineo prompt`, `alineo steer` and `alineo stop` now go through alineod's agent API and take an agent id, as `alineo spawn` does. Since #417 a sandbox cannot reach OpenSandbox, so these commands no longer worked inside a run. A parent reaches only the agents below it. The Pi extension's guidance lists the four commands.
- bb6cd35: `alineo init` keeps OpenSandbox unreachable from sandboxes. OpenSandbox now runs on a private Docker network (`alineo-control`) and publishes its API on `127.0.0.1:8080` only. Before, a sandbox could reach it at the bridge gateway and at its container IP, create sandboxes alineod never counted, and reach other sandboxes through the server proxy. When alineod is not on host networking it joins `alineo-control` and reaches OpenSandbox as `http://alineo-opensandbox:8080` (also OpenSandbox's `eip`). `server.toml` gains `[proxy] resolve_internal = false`, so OpenSandbox's server proxy reaches a sandbox at `host_ip` and its published port, not at a container IP it can no longer reach. Re-running `alineo init` recreates an older OpenSandbox container in this layout; its snapshot data is kept.

### Patch Changes

- 2022ddf: `alineo init` no longer falls back to bridge networking on native Linux. It removed alineod with `docker rm -f`, which kills it without releasing its ledger lease, so the replacement waited up to 15 s before listening, and `init`'s 10 s host-networking probe gave up. Every `init` then flipped OpenSandbox's `eip` and recreated alineod again. `init` now stops a container gracefully before removing it, and waits up to 30 s for alineod.
- b29bdfb: The alineo Pi extension, in a sandbox alineod made, now suggests only `alineo spawn` (which goes through alineod). It no longer suggests `alineo agents`, `prompt`, `steer` or `stop` there: those call OpenSandbox directly, which a governed sandbox must not do.
- Updated dependencies [1e6a546]
- Updated dependencies [93024ec]
  - alineo@0.10.0
  - @alineo-labs/sandbox@0.7.1
  - @alineo-labs/sqlite@0.3.3

## 0.5.0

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

- b1de24e: `alineo init` runs alineod on loopback only: `-p 127.0.0.1:4600:4600` on bridge networking, `ALINEOD_HOSTNAME=127.0.0.1` on host networking. Before, any sandbox on the Docker host could reach alineod at the bridge gateway and start, steer or stop agents without credentials. alineod gains `ALINEOD_HOSTNAME` (default `0.0.0.0`) and logs a warning when it has no auth token and listens on a non-loopback address.
- 4cbc8e9: Inside a sandbox that alineod created, `alineo spawn` and `alineo start` create the new agent through alineod instead of calling OpenSandbox directly. alineod writes a run-scoped `ALINEO_AGENT_TOKEN` and `ALINEOD_AGENT_URL` into every agent. The CLI sends the child spec to alineod's agent API with that token. alineod takes the parent from the token, clamps budgets to the parent's, counts the child against every ancestor's `maxAgents`, and records it in the run's tree, where `run_get` and the event stream show it. Inside an alineod run, `alineo start` creates a child of the current agent and no longer creates an unbounded new root. Without the two env vars, both commands keep the direct path.

  `alineo init` publishes the agent API on port 4601 and sets `ALINEOD_AGENT_URL` to the Docker bridge gateway. Every request on that port needs an agent token. A token reaches only its own agent's subtree, and a child spec may read only the `${NAME}` env values its parent's spec reads.

### Patch Changes

- b1de24e: A spawn budget override can only lower the budget an agent inherited, never raise it. `Alineo.spawn({ spawnDepth, maxAgents })` and `alineo spawn --depth N --max N` used to replace the inherited value outright, so any agent could give itself more children than its parent allowed. With no inherited value the override applies as before. The Pi extension's guidance no longer tells agents to override their budget.
- f2e3fbe: Support OpenSandbox release-1.3.0.

  - `alineo init` now pins `opensandbox/server`, `opensandbox/execd` and `opensandbox/egress` to `release-1.3.0`. Before, it pulled `opensandbox/server:latest`, so each install could get a different server. An existing install keeps its old images and `server.toml` until you remove the `alineo-opensandbox` container and the `execd_image` and egress `image` lines are updated (or the file is deleted) and you run `alineo init` again.
  - `@alineo-labs/opensandbox`: `CreateSandboxOptions.volumes` mounts a host directory or a `pvc` volume (a Docker named volume or a Kubernetes PVC) into a sandbox. `createSnapshot(sandboxId, { name, mode })` names a snapshot and picks `full` or `rootfsOnly`.
  - `@alineo-labs/opensandbox`: removed `ExecClient.getCommandOutput()`. It called a route that execd does not have, so it always failed.
  - `@alineo-labs/core`: a command stopped by `timeoutMs` reports `killed: true` and `timedOut: true` again on execd `release-1.3.0`, which changed how it reports a timeout.
  - `@alineo-labs/opensandbox`: a sandbox with `credentialProxy` sets `MITM_CA_STABILIZE_WINDOW=2`. execd `release-1.3.0` otherwise waits 15 seconds for the egress CA before it starts (about 3 s to ready before, 18 s after; 7 s with this setting). Set the variable in the sandbox's `env` to use another value.
  - `@alineo-labs/vault`: `credentials.set()` on a new sandbox retries for about 30 seconds, not 4.5, because execd `release-1.3.0` starts later on a sandbox with the credential proxy.
  - On execd `release-1.3.0` an interactive shell (`exec(cmd, { interactive: true })`) has a real terminal type, so its output includes terminal escape sequences (bracketed paste, window title) and the full echo of each typed line.

- Updated dependencies [0d6421a]
- Updated dependencies [3ca8afc]
- Updated dependencies [b1de24e]
- Updated dependencies [b1de24e]
- Updated dependencies [b1de24e]
- Updated dependencies [33960ea]
- Updated dependencies [2ba5a02]
- Updated dependencies [64ef72d]
  - alineo@0.9.0
  - @alineo-labs/sandbox@0.7.0
  - @alineo-labs/sqlite@0.3.2
  - @alineo-labs/errors@0.2.0

## 0.4.1

### Patch Changes

- dfa8e7f: Update the TUI dependency `@opentui/core` from 0.4.5 to 0.5.11.
- d55be76: Refuse, before anything is sent, what the provider has declared it cannot do.

  - `requireCapability(provider, capability)` throws `CAPABILITY_UNSUPPORTED`, naming the capability
    and the provider. Only an explicit `false` is a refusal: `"unverified"` goes ahead and may still
    fail at the call, and a provider with no descriptor is not second-guessed.
  - `sb.checkpoint()` and `sb.fork()` check `snapshot`, `sb.pause()` checks `pause`, and `sb.egress.*`
    checks `egress`.
  - `Sandbox.sandbox()` refuses a `networkPolicy` with rules on a provider with no egress control and
    a `credentialProxy` on one with no credential injection, before a container exists.
  - `Sandbox.provider` exposes the provider. `alineo agents` uses it to list live sandboxes, and
    `alineo-cli` no longer depends on `@alineo-labs/opensandbox`.

  OpenSandbox declares egress and credentials as `"unverified"`, so nothing changes for it today.

- c33c848: Telemetry sends the spec's provider again for `start` and `spawn`. It was keyed on the old verbs `spawn` and `fork`, so after the rename `start` sent none and `spawn` read the parent sandbox id as a spec path.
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

- d55be76: Show the `hint` of an error where a person reads it.

  - The CLI prints `Hint: …` on its own line under the error message when the error carries one.
  - alineod's HTTP error body gains `hint` beside `code`, for an unhandled error that has one.
  - `alineo-mcp` tool errors end with a `Hint:` line when alineod sent a hint.

- d55be76: `alineo init` now pins `opensandbox/execd:release-1.1.1` instead of `v1.0.22`.

  `v1.0.22` emits one stdout event per line with the newline stripped, so a multi-line command's
  `ExecResult.stdout` lost its line breaks: `echo one; echo two` returned `"onetwo"`. From 1.1.1 the
  event text keeps its newline. The post-completion delay on `/command` also drops from about 1 s to
  about 0.2 s.

  An existing install keeps the `execd_image` in its `~/.config/alineo/server.toml`. To get the fix,
  change that line to `opensandbox/execd:release-1.1.1` and restart the OpenSandbox container.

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

- Updated dependencies [bd29bac]
- Updated dependencies [28f693f]
- Updated dependencies [d55be76]
- Updated dependencies [bd29bac]
- Updated dependencies [d55be76]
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
  - alineo@0.8.0
  - @alineo-labs/sandbox@0.6.0
  - @alineo-labs/errors@0.1.0
  - @alineo-labs/sqlite@0.3.1

## 0.4.0

### Minor Changes

- 157f974: **BREAKING:** the three session-lifecycle verbs are renamed so that one word means one thing
  across the CLI, the SDK and the MCP tools.

  | Before                            | Now                                  |
  | --------------------------------- | ------------------------------------ |
  | `alineo spawn <spec>`             | `alineo start <spec>`                |
  | `alineo fork <name> <child-spec>` | `alineo spawn <parent> <child-spec>` |
  | `alineo kill <sandbox-id>`        | `alineo stop <sandbox-id>`           |

  `spawn` used to mean the opposite of what `Alineo.spawn()` means: the CLI created a **root**
  agent, the SDK a **child**. Anyone who learned one and moved to the other was actively misled.
  It now means "child" on both.

  **There are deliberately no aliases.** `spawn` did not disappear — it changed meaning, so an
  alias would silently do the wrong thing with the right-looking command. `alineo spawn ./spec.json`
  now fails on its arguments instead, which is the outcome you want: its first argument is a
  parent session name. Use `alineo start ./spec.json`.

  Also updated so a running agent is told the truth: the Pi extension's injected guidance, the
  alineod operator-steer message, the TUI (`s` stops a session; `k` still works), and every help,
  error and doc string that quoted a verb. `scripts/check-vocabulary.ts` now fails CI on a command
  name that is not in `@alineo-labs/schema`'s `VERBS`, and on any text quoting a command that does
  not exist — the check that would have caught `alineo ps`, a command documented in the source for
  months that never existed.

### Patch Changes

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

- 31e97e5: `alineo init` now sets up the OpenSandbox server so a sandbox with a `networkPolicy` or
  `credentialProxy` can start.

  Before, a sandbox with a `networkPolicy` failed with `Egress sidecar did not become ready within
30s … Connection refused` although the sidecar was healthy. The server runs in a container and, with
  no `[docker].host_ip`, probed the sidecar at its own `127.0.0.1`. `init` now writes
  `host_ip = "host.docker.internal"` and starts the container with
  `--add-host host.docker.internal:host-gateway`. A `server.toml` from an earlier `init` gets the
  line added, and the OpenSandbox container is recreated to match (its snapshot db is in a bind
  mount, so nothing is lost).

  `init` also pulls `opensandbox/server:latest` when it creates the container. `docker run` reuses an
  image already on disk, however old, and an old `latest` can mismatch the pinned egress image.

  The docs now say that `networkPolicy` and `credentialProxy` are rejected by a server using the
  gVisor runtime.

- 14ecd92: `alineo init` now starts OpenSandbox and alineod with `--restart unless-stopped`, and sets that
  policy on containers an earlier `init` created. Before, a reboot or a Docker daemon restart left
  both down — OpenSandbox first, so nothing worked until `init` ran again, and alineod's crash
  recovery never got the chance to run because nothing restarted alineod. `docker stop` still
  sticks.
- 8baafa7: `ControlClient.listSandboxes()` now returns every sandbox, not just the first 20. OpenSandbox
  paginates with `page`/`pageSize` and ignores the `limit`/`offset` this client was sending, so every
  listing stopped at the server's default page. The visible symptom: `alineo agents` cross-checks the
  ledger against the live list, so with more than 20 sandboxes running it reported the rest as
  gone. `limit` and `offset` still work — they are applied after every page is fetched.
- Updated dependencies [a5bd004]
- Updated dependencies [daac497]
- Updated dependencies [548ba60]
- Updated dependencies [de786a7]
- Updated dependencies [5bbc193]
- Updated dependencies [79b74cc]
- Updated dependencies [6250860]
- Updated dependencies [8baafa7]
- Updated dependencies [b9afb28]
- Updated dependencies [228d8a6]
- Updated dependencies [bc8cb33]
- Updated dependencies [5f9c089]
- Updated dependencies [3b47fb1]
- Updated dependencies [c9c8f2f]
- Updated dependencies [06e7c2f]
- Updated dependencies [de786a7]
- Updated dependencies [7fb0241]
- Updated dependencies [8734d5f]
  - alineo@0.7.0
  - @alineo-labs/sqlite@0.3.0
  - @alineo-labs/opensandbox@0.3.2
  - @alineo-labs/sandbox@0.5.0

## 0.3.0

### Minor Changes

- 7f0d5c2: New `@alineo-labs/logger`: a dependency-free logger that is **silent by default**, with one switch to turn it on and child loggers for context (`getLogger("agent").child({ runId, agentId })`).

  **Behavior change — `alineo` (the agent SDK) no longer prints to stdout.** `Alineo.load()` / `.resume()` / `.reattach()` / `.spawn()` used to `console.log` progress lines (`[agent] starting sandbox…`, `[agent] bridge ready 3210ms`, …) unconditionally, with no way to silence them. They now go through the logger as component `agent`, which emits nothing until logging is on. To see them again, set `ALINEO_LOG_LEVEL=info` (no code change needed) or call `installLoggerFromEnv({ defaultLevel: "info" })` / `installLogger()` at your app's entrypoint. Output goes to **stderr** — pretty on a terminal, JSON lines otherwise (`ALINEO_LOG_FORMAT=pretty|json` overrides); `ALINEO_LOG=agent=debug,alineod=info` sets per-component levels and `ALINEO_LOG_FILE` writes to a file instead.

  Each of those lines now carries the agent's spec `name` (and the `runId` when the caller supplied one, as alineod does), so output from several agents loading at once is attributable. Best-effort cleanups that fail — most importantly closing a sandbox after a failed load, which can leak it — now log a `warn` instead of being swallowed, and an `onPermission` handler that throws is logged instead of vanishing.

  `alineo-cli` turns logging on at `info` for its subcommands, so `alineo spawn`, `alineo prompt`, … still show progress — now on stderr rather than stdout, which also keeps `--json` output on stdout free of progress lines. `ALINEO_LOG_LEVEL=warn` (or `silent`) quiets it. The interactive TUI is unaffected.

  `@alineo-labs/core`: `ILogger`, `LogLevel`, `ConsoleLogger` and `noopLogger` moved to `@alineo-labs/logger`. `@alineo-labs/core` keeps re-exporting them unchanged, so existing imports still work; prefer importing from `@alineo-labs/logger`.

### Patch Changes

- 7f2f39d: No behavior change: `alineo init`'s Docker orchestration, `alineo.config.json`/`server.toml` handling, and the Pi provider API key list were hand-copied between `alineo-cli` and `alineo-mcp` (justified at the time by `alineo-cli` only publishing its `bin`, not these internals as a library entry point) and had already drifted — the `alineo-mcp` copy was missing rationale comments the `alineo-cli` copy had, with no shared import or test to signal when one needed the same fix as the other. Both are now generated from one internal `@alineo-labs/cli-shared` module (private, never published — bundled into each consumer's own `dist` at build time), so `alineo init` and the `alineo_init` MCP tool can no longer silently diverge.
- 7f2f39d: Fix `alineo init` (and the `alineo_init` MCP tool) leaving alineod unreachable on Windows and Mac.

  alineod was started with `--network host` so it could reach OpenSandbox at the same `127.0.0.1` address a bare `bun run start` would — but Docker Desktop for Windows/Mac only publishes `--network host` container ports to the host behind an opt-in "Enable host networking" setting, so alineod would report healthy internally while `alineo_init`'s own health check (and everything else) timed out reaching it.

  On Windows/Mac, alineod now runs on the default bridge network with an explicit port mapping and reaches OpenSandbox via `host.docker.internal`, which Docker Desktop resolves without any special configuration; OpenSandbox's own `eip` is set to match so alineod can also follow the sandbox proxy URLs it hands back. Linux is unaffected — it keeps `--network host`, which works there natively. `alineo_init` also now detects and recreates a container that Docker reports as "running" but isn't actually reachable (the exact failure mode this fixes), and regenerates `server.toml` (restarting whatever's already running) when its `eip` no longer matches what the current platform needs, so existing installs pick up the fix on their next `init` rather than staying stuck.

  Trade-off on Windows/Mac: a host-based client talking to the _same_ `alineo init`-managed OpenSandbox directly (not through alineod) can no longer follow its sandbox proxy URLs, since the host can't reliably resolve `host.docker.internal` back to itself. Use `uvx opensandbox-server` instead for that case (see the root `CLAUDE.md`'s "Local OpenSandbox setup").

- 7f2f39d: Fix regressions from the Windows/Mac `alineo init` networking fix: `server.toml` is no longer clobbered on every `init` (only its `eip` line is patched in place, preserving hand-edited `networkPolicy`/`credentialProxy`/egress settings), the alineod reachability probe no longer false-negatives a healthy-but-slow-to-answer container into a destructive recreate, a wrong host-networking platform guess now falls back to bridge networking + `host.docker.internal` automatically instead of leaving alineod permanently unreachable, `readConfig()` no longer crashes on a partial `defaults` block in `alineo.config.json`, and `alineo add`'s `registryDependencies` resolution now detects circular dependencies instead of looping forever.
- Updated dependencies [7f0d5c2]
- Updated dependencies [ab58cce]
  - @alineo-labs/logger@0.1.0
  - alineo@0.6.0
  - @alineo-labs/opensandbox@0.3.1
  - @alineo-labs/sqlite@0.2.3
  - @alineo-labs/sandbox@0.4.3

## 0.2.1

### Patch Changes

- Updated dependencies [5ff090b]
- Updated dependencies [5ff090b]
- Updated dependencies [5ff090b]
  - alineo@0.5.1
  - @alineo-labs/sandbox@0.4.2

## 0.2.0

### Minor Changes

- b9c30e7: New `alineo steer <sandbox-id> <message>` — redirect a running session without restarting it.
  Uses the new `Alineo.reattach()` (see the sibling `alineo` changeset), so a mid-turn session
  isn't interrupted the way `alineo prompt` (which goes through `Alineo.resume()`) would. Meant
  to be run by one session to redirect another it doesn't own the control plane for — a parent
  redirecting a child it forked being the common case.

  Pi extension guidance (`pi-extension/alineo.ts`) updated to mention it alongside `fork`/
  `prompt`/`kill`, including the timing caveat: steer lands after the target's current tool call
  finishes, before its next decision — it does not interrupt work already in progress. Use
  `alineo kill` instead for an immediate stop.

- b9c30e7: `alineo init` now also pulls and starts `alineod` (`ghcr.io/drejt/alineod:latest`) alongside
  OpenSandbox, on `--network host` so it can reach OpenSandbox at the same `127.0.0.1:8080` a bare
  `bun run start` would — a bridge-network container can't resolve the sandbox proxy URLs
  OpenSandbox hands back, which are built from its own configured `eip`. No model API key is
  required to start; agents whose spec references a missing one will fail at spawn time, not at
  daemon startup. Re-running `init` is idempotent: an already-running or stopped `alineo-alineod`
  container is left running or restarted, never recreated.

  Model-agnostic: `init` forwards whichever of Pi's ~30 supported provider API key env vars
  (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, ... — see
  `packages/cli/src/pi-model-keys.ts`) are already set in the operator's shell into the container,
  not just `NVIDIA_API_KEY`. An `AgentSpec`'s env map is resolved from `process.env` inside
  whichever process calls `Alineo.load()`/`.spawn()`, so any Pi-supported provider works as long
  as its key is set locally. Amazon Bedrock and Google Vertex aren't covered yet — both need a
  mounted credentials file or IAM role chain, not just an env var.

### Patch Changes

- 68a30c2: Narrow a few parameter types to the `SandboxHandle` / `Alineo` members they actually use, so
  callers (and tests) can pass a structural stand-in instead of a cast: `PiAdapter`'s
  `install`/`configure`/`startBridge` take `PiSandbox`, `EgressApprovalGate.bind()` takes
  `EgressApprovalSandbox`, the Flue `alineo()` factory takes `AlineoSandbox`, `flushOps()` takes
  `SandboxLike`, and `collectReply()` takes `Pick<Alineo, "prompt">`. Every existing call site still
  type-checks; there is no runtime change.
- Updated dependencies [b9c30e7]
- Updated dependencies [68a30c2]
- Updated dependencies [b9c30e7]
  - alineo@0.5.0
  - @alineo-labs/sqlite@0.2.2
  - @alineo-labs/sandbox@0.4.1

## 0.1.5

### Patch Changes

- Updated dependencies [87a9c39]
- Updated dependencies [87a9c39]
- Updated dependencies [87a9c39]
- Updated dependencies [c4e64df]
  - alineo@0.4.0
  - @alineo-labs/sandbox@0.4.0
  - @alineo-labs/opensandbox@0.3.0
  - @alineo-labs/sqlite@0.2.1

## 0.1.4

### Patch Changes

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
- Updated dependencies [84b7862]
  - @alineo-labs/opensandbox@0.2.0
  - @alineo-labs/sandbox@0.3.0
  - alineo@0.3.0
  - @alineo-labs/sqlite@0.2.0

## 0.1.3

### Patch Changes

- 964eff4: Remove the unused `typebox` devDependency — leftover from `pi-extension/alineo.ts`'s typed tools
  (`alineo_spawn`/`alineo_prompt`/`alineo_agents`/`alineo_kill`), which were already removed in favor
  of bash-only CLI usage. No source file in this package imports it. No behavior change.
- Updated dependencies [3ce92a3]
- Updated dependencies [31d59b0]
- Updated dependencies [8bfd7c6]
- Updated dependencies [d628de4]
- Updated dependencies [d628de4]
  - alineo@0.2.0
  - @alineo-labs/sandbox@0.2.0
  - @alineo-labs/sqlite@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [0163e7c]
  - @alineo-labs/sqlite@0.1.2

## 0.1.1

### Patch Changes

- a8ace55: Bump the `execd` image `alineo init` pins in the generated `server.toml` from `v1.0.19` to
  `v1.0.22`. v1.0.19 predates cached bwrap-archive support, so every sandbox logged "bwrap
  archive not cached for linux/amd64 -- isolation will be unavailable" and the warning's own
  suggested fix ("upgrade execd image to v1.1.0+") pointed at a tag that was never actually
  published. Per OpenSandbox's docs, `execd` >=v1.0.20 has base isolation-session support and

  > =v1.0.21 is recommended for full functionality; v1.0.22 is the latest published patch.

  Note: this resolves the stale-image warning and lets execd's own isolation probe run cleanly,
  but does not by itself enable bwrap isolation end-to-end -- that additionally requires the
  sandbox-creation request to opt into `bootstrap.execd.isolation`, which grants the container
  `CAP_SYS_ADMIN` and unconfined apparmor/seccomp. This SDK does not do that by default (and
  deliberately doesn't turn it on unconditionally, since it would weaken every sandbox's default
  container security posture just to support a rarely-used feature) -- pause()/resume() and
  isolation-session-dependent features remain unavailable out of the box pending a real opt-in
  API for this.

- 9eb1081: Fix `alineo spawn`/`fork`/`prompt` (and every other subcommand) hanging indefinitely instead
  of exiting after printing their result. The underlying SDK's exec client keeps a connection
  open on the `Agent`/`Sandbox` object to support further calls on it, which left the CLI
  process's event loop non-empty forever -- every `--prompt --json` invocation needed an
  external `timeout` wrapper to actually terminate. Calling `agent.close()` isn't the fix: `spawn`
  and `fork` deliberately leave their sandbox running (that's the whole point -- `alineo agents`/
  `alineo prompt <id>` interact with it afterward), so closing the `Agent` object would delete
  the very sandbox the command just reported. Added an explicit `process.exit(0)` after a
  subcommand completes instead -- it ends only this CLI invocation, with no effect on the
  remote sandbox.

  Verified via a real `alineo spawn ... --prompt ... --json` run: previously hung until killed
  externally; now exits naturally within a second of printing its result (measured: total wall
  time matched the CLI's own reported work duration almost exactly).

- Updated dependencies [0240c0f]
- Updated dependencies [3649a55]
  - @alineo-labs/agent@0.1.1
  - @alineo-labs/sqlite@0.1.1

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

- 425d9bc: Add anonymous CLI usage telemetry: which subcommand ran, a small per-command allowlist of
  boolean flag presence (never values or raw argv), success/failure, timing, and — for
  `spawn`/`fork` only — the target spec's own `provider` id. Default-off for this release (no
  production endpoint deployed yet — flips on once one is), opt-out via
  `alineo telemetry disable`/`status`/`enable` or the `ALINEO_TELEMETRY_DISABLED`/`DO_NOT_TRACK`
  env vars either way. Transport is a plain, bounded (500ms timeout) `fetch()` POST to a new,
  completely standalone ingest app, `apps/telemetry` — no OpenTelemetry, no dependency on any
  other app in this repo, in either direction. Server-side re-validates every event against the
  same allowlisted shape (never trusts the client), with a body-size cap and a per-anonymous-ID
  rate limit on its one unauthenticated route.
- f7c04f7: Point CLI telemetry at the deployed ingest endpoint (`https://telemetry.alineo.tech`) and flip
  the default from off to on, now that the endpoint is actually live. Opt out any time with
  `alineo telemetry disable`, `ALINEO_TELEMETRY_DISABLED=1`, or `DO_NOT_TRACK=1`. See
  `alineo telemetry` in the docs for exactly what's collected.
- 637b678: Add `runId` — a first-class way to correlate sandboxes belonging to the same logical run, surfaced through `SandboxDetails.runId` and filterable via `client.sandboxes.list({ runId })`/`listByName({ runId })`.

  - `SandboxOptions.runId` (optional, defaults to a fresh `crypto.randomUUID()` if omitted) is recorded on every sandbox-creation path (`client.sandbox()`, `client.resume()`, `client.restoreSnapshot()`, `sb.fork()`, environment-backed sandboxes) — a resumed, restored, or forked sandbox always inherits its origin's `runId` rather than getting a new one.
  - `sb.fork(tag?, runId?)` gains an optional explicit override, needed across a process boundary (e.g. `alineo fork`, which re-`Agent.attach()`es in a brand-new CLI process with no access to the original in-memory closure) — same reasoning `ALINEO_SPAWN_DEPTH` already established, generalized to run identity.
  - `Agent.load()`/`Agent.resume()` accept an optional `runId`, bake `ALINEO_RUN_ID` into the sandbox's env alongside `ALINEO_SPAWN_DEPTH`/`ALINEO_MAX_AGENTS`/`ALINEO_OBSERVABILITY`, and expose it as `agent.runId`. `Agent.spawn()`/`alineo fork` force-inherit it into every forked child, tamper-resistant like the existing budget fields. `alineo spawn` gains a `--run-id` flag.
  - `runId` also rides along in `SandboxOptions.metadata`/`CreateSandboxOptions.metadata` at every creation path, since the ledger alone can't correlate sandboxes across separate adapter instances (e.g. a forked child writing to its own in-container ledger file) — the OpenSandbox control plane is the one channel every caller shares regardless of adapter, and its `Sandbox` type already declares (and, verified against a live server, actually echoes back) `metadata`.
  - Both storage adapters (`@alineo-labs/sqlite`, `@alineo-labs/postgres`) extend their aggregation query to surface `runId` on `SandboxDetails` and support it as a `ListSandboxOptions` filter — no schema migration needed, read out of the existing JSON payload.

### Patch Changes

- 9fb6550: Document the alineo telemetry command in packages/cli/README.md and the docs site. No behavior change.
- 735ecf7: `alineo fork`/`spawn`/`prompt` now accept `--timeout SECONDS` to bound how long a `--prompt`
  waits for activity before failing with a clear error, instead of hanging forever if the
  underlying agent process ever goes silent. `--json` output also now includes `toolCalls`
  alongside `reply`, so a turn that made tool calls but produced no final text is distinguishable
  from one that did nothing.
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
- 94dfc3d: Remove `pi-extension/alineo.ts`'s typed `alineo_spawn`/`alineo_prompt`/`alineo_agents`/`alineo_kill`
  tools. They sat next to `alineo fork` — deliberately never a typed tool, since forking is a
  judgment call about task decomposition that belongs in a real shell command — and that
  asymmetry measurably steered models toward the wrong primitive (issue #21 Bug B: a run picked
  the typed `alineo_spawn` tool over the `alineo fork` shell command the guidance text recommended
  for that exact scenario). All five subcommands are bash-only now, guided by the same prose
  guidance the extension already injected. The extension itself stays in place, deprecated,
  for its remaining `before_agent_start` guidance injection and `ensureAlineoReady()` bootstrap.
- acc51e3: Update package.json repository fields to the renamed GitHub repo (DrejT/drej -> DrejT/alineo). No behavior change.
- Updated dependencies [b03ae19]
- Updated dependencies [e1f6621]
- Updated dependencies [bd95393]
- Updated dependencies [735ecf7]
- Updated dependencies [2a61e0c]
- Updated dependencies [637b678]
- Updated dependencies [acc51e3]
  - @alineo-labs/opensandbox@1.0.0
  - @alineo-labs/agent@1.0.0
  - @alineo-labs/sqlite@1.0.0
  - alineo@1.0.0

## 0.7.2

### Patch Changes

- Updated dependencies [cc5059a]
  - @drej/opensandbox@0.3.1
  - drej@0.10.4
  - @drej/sqlite@0.3.8
  - @drej/agent@0.6.2

## 0.7.1

### Patch Changes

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
- Updated dependencies [5a01e36]
  - @drej/agent@0.6.1
  - drej@0.10.3
  - @drej/sqlite@0.3.7

## 0.7.0

### Minor Changes

- 7bd8e5d: Renamed CLI commands: `drejx run` → `drejx spawn` (start a fresh, independent agent sandbox from a spec), and the previous `drejx spawn` (fork a running session's own live sandbox into a child) → `drejx fork`. "Spawn" now consistently means "create," matching how it reads; "fork" now names the operation that actually forks live state, matching `Agent.spawn()`'s own doc language.

  Renamed `--spawn-depth` to `--depth` on `spawn`/`fork` (POSIX-style, and paired now with the new `--max` flag below).

  Added a `--max` flag (and matching `maxAgents` spec field) — a separate, optional ceiling on total descendants for a lineage, distinct from `--depth`'s nesting-depth limit. Unset means uncapped for this dimension; `--depth` alone still gates whether spawning/forking is allowed at all. Enforced per-lineage only — sibling branches forked in parallel don't share or coordinate this budget with each other. Implemented the same tamper-resistant env-counter pattern as `spawnDepth`/`DREJX_SPAWN_DEPTH`, via a new `DREJX_MAX_AGENTS` env var.

  `drejx prompt`/`drejx kill`'s `--spec`-adjacent internals and the Pi extension's `drejx_run` tool are updated to `drejx_spawn` to match the rename.

  `drejx agents` now cross-checks the ledger's "Running" sandboxes against the live OpenSandbox control plane before listing them — a sandbox that died ungracefully (crashed, expired via OpenSandbox's own TTL, deleted outside drej) previously stayed listed as "Running" forever, since nothing ever told the ledger otherwise.

- 6e6fbfa: Adds `drejx --version`/`-v`/`version`.

  `packages/cli/package.json` now declares a `"pi": { "extensions": [...] }` manifest, so `pi install npm:drejx` resolves `pi-extension/drejx.ts` as the extension entry point (Pi's own package manager reads this field — see `resolveExtensionEntries()` in `@earendil-works/pi-coding-agent`'s `package-manager.js`). This is the intended host-level install path: `pi install npm:drejx` puts the extension at Pi's user/global scope, available in every session afterward, rather than the project-local copy `examples/rlm-repo-fanout` still uses today.

  The Pi extension itself (`packages/cli/pi-extension/drejx.ts`) gained:

  - A `session_start` handler that bootstraps `drejx` (installs it via npm, runs `drejx init`) so a user never has to do either step manually — this extension is meant to be the whole distribution/setup path, not just a tool-wrapper.
  - A `before_agent_start` handler that injects `drejx` CLI usage guidance into the system prompt every turn — different guidance depending on whether the current session is itself running inside a drej-managed sandbox (`DREJ_SANDBOX_ID` set, so `drejx fork` is meaningful) or is a host-level session (only `drejx spawn` makes sense). Deliberately dynamic per-turn rather than a static prompt blob baked into one spec.
  - An opt-in RLM-orchestrator mindset prompt, gated on a spec setting `DREJX_RLM_MASTER` in its own `env` (so ordinary one-off coding sessions aren't told "you are an orchestrator" unconditionally), with `DREJX_RLM_SYSTEM_PROMPT` as a full override for specs wanting their own wording.

  Adds `examples/rlm-master` — a reusable, non-task-specific RLM master spec, in contrast to `examples/rlm-repo-fanout`'s README-backfill-specific one.

### Patch Changes

- e343eab: Internal restructure: replace the hand-maintained `switch` + separately
  hand-written help-text string in `packages/cli/src/index.ts` with a command
  registry (`packages/cli/src/commands/{types,args,registry}.ts`). Each
  command file now exports its own `xCommand: CliCommand` (argv parsing,
  usage, and summary colocated with its logic), and `index.ts` dispatches and
  generates help text from a single `commands` list — a rename or flag change
  can no longer leave the help text saying something different from what the
  command actually does, which happened at least once this session.

  `registry.ts` keeps command metadata (name/group/usage/summary) as plain
  data with a `run` that dynamically imports each command's implementation
  only when invoked, preserving the original per-command lazy-loaded chunks —
  an earlier version of this change statically imported every command
  up front, which measured ~3x slower for something as trivial as
  `drejx --version` (every command's own dependencies, e.g. `@drej/agent`,
  loading eagerly on every invocation). Verified no regression after the fix.

  No behavior change to any command's flags, argument order, or output.
  Generated help text matches the old hand-written version's content (column
  widths are now computed per-section instead of hand-tuned).

  Part of the codebase restructure plan (plans/codebase-restructure.md,
  Phase 5).

- 7bd8e5d: `drejx prompt` and `drejx kill` now take a sandbox ID instead of a session name. Session names aren't unique — running `drejx run` twice on the same spec produces two sandboxes with the same name — and a name-based lookup could hand back a sandbox that already died ungracefully (crashed before its `close()` ran, expired via OpenSandbox's own TTL), since nothing tells the ledger it stopped. Addressing by sandbox ID removes the ledger detour entirely; the live control-plane check inside `connect()`/`resume()` is the only check, not a second opinion after an already-stale one.

  `drejx prompt` also gains `--spec <path>` to skip its own ledger lookup for the spec file, needed when prompting a sandbox whose `sandbox_created` event lives in a different ledger than the CLI's own (e.g. a child spawned via `drejx spawn` from inside another sandbox).

  The Pi extension (`pi-extension/drejx.ts`)'s `drejx_prompt`/`drejx_kill` tools are updated to match.

- e78be8b: Fix `drejx spawn` when run from inside its own sandbox (the actual `Agent.spawn()` use case): it previously looked up the caller's own running session by name in the local ledger, but a session created via `Agent.load()` from a host process has its `sandbox_created` event recorded in a different `IStorageAdapter` than whatever `drejx spawn` opens from `drej.config.json` inside the container — two independent SQLite files that can never see each other. `drejx spawn` now resolves its own sandbox ID from `DREJ_SANDBOX_ID`, an env var every agent-creation path (`Agent.load()`, `Agent.resume()`, `Agent.spawn()`) now writes to `/etc/drej-env`, falling back to the old ledger lookup only when that's unset.

  Also fixes `Agent.attach()` throwing "Unable to connect" on this same self-attach path: it read `/etc/drej-env` via a network exec call to the sandbox's own externally-facing endpoint, which Docker's default bridge network can't hairpin a container back to itself through. When the target sandbox ID matches this process's own `DREJ_SANDBOX_ID`, it now reads the file from the local filesystem directly instead.

- Updated dependencies [7bd8e5d]
- Updated dependencies [e343eab]
- Updated dependencies [e78be8b]
- Updated dependencies [e78be8b]
- Updated dependencies [e78be8b]
- Updated dependencies [e343eab]
  - @drej/agent@0.6.0
  - @drej/sqlite@0.3.6
  - drej@0.10.2

## 0.6.0

### Minor Changes

- dd89d67: Add `Agent.spawn()`: fork a running agent's live sandbox — filesystem, installed packages, checked-out state — into an independent child running its own Pi bridge, instead of always starting a child from a spec's own snapshot. Exposed via `drejx spawn <name> <child-spec> [--prompt] [--spawn-depth N] [--json]`.

  - `AgentSpec` gains an optional `spawnDepth` field, translated by `Agent.load()`/`Agent.resume()` into `DREJX_SPAWN_DEPTH`. `Agent.spawn()` refuses unless this is a positive integer, and force-computes `depth - 1` into the child regardless of what the child's own spec says — a tamper-resistant counter, not something a spec author or the model can hand-propagate incorrectly.
  - The child's environment is resolved fresh from its own spec, then every name the parent's own env declares is explicitly `unset` in the exact shell command that starts the child's bridge — verified live that `sb.fork()`'s forked container otherwise carries the parent's env vars forward regardless of what's written to `/etc/drej-env`.
  - `Agent.attach()`: connects to a running sandbox without touching its Pi bridge, unlike `resume()` — needed because `drejx spawn` runs as a CLI process invoked by the very Pi bash-tool call it's attaching to; going through `resume()` there would kill the bridge running the process making the call.
  - Fixes two pre-existing gaps in `drej`'s `client.restoreSnapshot()` and `client.connect()`, found while building this: neither wired up the `fork` dependency on the `Sandbox` it returned, so `.fork()` (and now `Agent.spawn()`) would throw "fork() is not supported on this sandbox" for any agent loaded from its snapshot fast path, or attached to via `Agent.attach()`. `client.connect()` now accepts an optional `resources` param to enable this.

### Patch Changes

- Updated dependencies [dd89d67]
  - drej@0.10.1
  - @drej/agent@0.5.0

## 0.5.0

### Minor Changes

- 4cfe868: Restructure `drejx` into three clean layers per `plans/drejx-layers.md`:

  - **CLI**: renamed `ps` → `agents`, removed the interactive `attach` REPL, added
    `drejx prompt <name> <message>` (send one message to a running session, get the
    reply, no terminal needed), and `--json` on `run`/`prompt`/`agents`/`logs` for
    machine-readable output. `run` no longer attaches interactively — it starts a
    session, optionally sends a first prompt via `--prompt`, and exits.
  - **TUI**: bare `drejx` now includes a new-session launcher (browse local specs +
    the registry.drej.dev catalog, pick one, it fetches and runs) and a logs view,
    alongside the existing dashboard and chat view. The dashboard also gains a
    `k` kill action.
  - **Pi extension**: `packages/cli/pi-extension/drejx.ts`, shipped with the npm
    package, registers `drejx_run`/`drejx_prompt`/`drejx_agents`/`drejx_kill` as
    typed Pi tools — lets a Pi agent orchestrate child drejx sessions without
    hand-rolling `osb` bash commands.

  Breaking CLI changes (`ps` renamed, `attach` removed) — low-stakes since `drejx`
  has no meaningful external adoption yet.

## 0.4.0

### Minor Changes

- 9181b8e: Add tmux-style session commands: `drejx run <spec> [--detach] [--rebuild]`, `drejx ps`, `drejx attach <name>`, `drejx kill <name>`, `drejx logs <name>`. Bare `drejx` in a terminal now launches an interactive TUI (built on `@opentui/core`) with a dashboard of running sessions and a chat view. Existing `init`/`add`/`list`/`remove` commands are unchanged.

## 0.3.0

### Minor Changes

- 2adcea6: Add tmux-style session commands: `drejx run <spec> [--detach] [--rebuild]`, `drejx ps`, `drejx attach <name>`, `drejx kill <name>`, `drejx logs <name>`. Bare `drejx` in a terminal now launches an interactive TUI (built on `@opentui/core`) with a dashboard of running sessions and a chat view. Existing `init`/`add`/`list`/`remove` commands are unchanged.

### Patch Changes

- Updated dependencies [b7aaa2f]
- Updated dependencies [5055755]
- Updated dependencies [9cc6b08]
- Updated dependencies [13b826b]
- Updated dependencies [fa18120]
- Updated dependencies [b2d7096]
  - @drej/agent@0.4.0
  - drej@0.10.0
  - @drej/opensandbox@0.3.0
  - @drej/sqlite@0.3.5

## 0.2.4

### Patch Changes

- a4856f1: Fix every published package that depends on a sibling workspace package shipping a literal `"workspace:*"` version string instead of a real semver range.

  `changeset publish` always shells out to plain `npm publish`, which has no concept of the `workspace:` protocol — unlike `bun publish`/`pnpm publish`, which resolve it automatically. Every currently published version of `drej`, `@drej/agent`, `@drej/workflow`, and `drejx` has `"workspace:*"` in its `dependencies`, which `npm install` cannot resolve at all (`EUNSUPPORTEDPROTOCOL`). Installing any of these packages from npm fails outright.

  Added `scripts/resolve-workspace-protocol.ts`, run in CI immediately before `npm publish`, which rewrites every `workspace:*`/`workspace:^`/`workspace:~` dependency range to the corresponding package's already-resolved version before the tarball is packed.

- Updated dependencies [a4856f1]
  - drej@0.9.3
  - @drej/sqlite@0.3.4
  - @drej/agent@0.3.2

## 0.2.3

### Patch Changes

- a91651c: Fix npm publish failures and a broken `drejx` CLI build:

  - Add the missing `repository` field to every published package's `package.json`. Without it, npm rejects publishes with `provenance: true` enabled (added previously) — every package failed to publish with a 422 "Error verifying sigstore provenance bundle" (see the last "Version Packages" release run).
  - Add `packages/cli` to the root `build` script. It was never built by CI before publish, so every previously-published `drejx` version (up to and including 0.2.1 on npm) shipped with no `dist/` folder at all — the CLI has never actually worked when installed from npm.
  - Remove a duplicate shebang in `packages/cli/tsdown.config.ts`'s `banner` config (the source file already has its own `#!/usr/bin/env bun`), which produced a syntactically broken `dist/index.mjs` whenever the package _was_ built manually.
  - Add `packages/agent` and `packages/cli` to the root `typecheck` script — both were previously only checked ad hoc.

- Updated dependencies [a91651c]
  - drej@0.9.2
  - @drej/sqlite@0.3.3
  - @drej/agent@0.3.1

## 0.2.2

### Patch Changes

- 34cfa8b: Add the missing `license` field (Apache-2.0) to every published package's `package.json`, matching the repo's root `LICENSE` file.
- 3f362d1: Enable npm provenance for published packages.
- Updated dependencies [34cfa8b]
- Updated dependencies [fdc25db]
- Updated dependencies [cf9af70]
- Updated dependencies [bca2a6b]
- Updated dependencies [7fb9d35]
- Updated dependencies [3f362d1]
  - drej@0.9.1
  - @drej/sqlite@0.3.2
  - @drej/agent@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies [a0c1eee]
- Updated dependencies [f803858]
- Updated dependencies [3f55f48]
- Updated dependencies [e9a9110]
- Updated dependencies [b773030]
- Updated dependencies [c81c77d]
  - drej@0.9.0
  - @drej/agent@0.2.0
  - @drej/sqlite@0.3.1

## 0.2.0

### Minor Changes

- 10417e3: feat: add drejx CLI with Docker-based OpenSandbox init and registry support; add useServerProxy option to Drej client

### Patch Changes

- Updated dependencies [2c2eb16]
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
  - @drej/agent@0.1.1
  - drej@0.8.0
  - @drej/sqlite@0.3.0
