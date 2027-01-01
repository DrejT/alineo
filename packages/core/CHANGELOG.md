# @drej/core

## 0.9.7

### Patch Changes

- 9e4a577: Track sandboxes created by a `Sandbox` client (excluding `connect()`), delete newly created sandboxes when startup fails after `createSandbox()`, coalesce concurrent `close()` calls and ensure `onClose` always runs even if ledger emission fails, and add `client.closeAll()` plus opt-in `closeOnSignal` for best-effort `SIGINT`/`SIGTERM` cleanup in scripts.
- Updated dependencies [c8c2d8e]
- Updated dependencies [9fdba69]
  - @alineo-labs/schema@0.14.1

## 0.9.6

### Patch Changes

- Updated dependencies [2d2e81e]
  - @alineo-labs/schema@0.14.0

## 0.9.5

### Patch Changes

- Updated dependencies [5db7b43]
  - @alineo-labs/schema@0.13.0
  - @alineo-labs/errors@0.5.0

## 0.9.4

### Patch Changes

- Updated dependencies [3ff78a8]
  - @alineo-labs/schema@0.12.0

## 0.9.3

### Patch Changes

- Updated dependencies [071c127]
  - @alineo-labs/schema@0.11.0

## 0.9.2

### Patch Changes

- Updated dependencies [21d5591]
  - @alineo-labs/schema@0.10.0
  - @alineo-labs/errors@0.4.0

## 0.9.1

### Patch Changes

- Updated dependencies [5df26c1]
  - @alineo-labs/schema@0.9.1

## 0.9.0

### Minor Changes

- c4e80b4: `sb.deleteCheckpoint(snapshotId)` deletes a snapshot that `sb.checkpoint()` took. A `SandboxProvider` may implement the new optional `deleteSnapshot`. The OpenSandbox provider does. alineod uses it to delete the snapshot of a fork when the last child that needs it has started.

### Patch Changes

- Updated dependencies [c4e80b4]
  - @alineo-labs/provider@0.4.0

## 0.8.3

### Patch Changes

- Updated dependencies [f47e21b]
  - @alineo-labs/schema@0.9.0

## 0.8.2

### Patch Changes

- f82d3a5: `sb.fork()` and `agent.spawn()` accept `snapshotId`: start the child from a snapshot that
  `checkpoint()` of the same sandbox already took, so several children can share one snapshot.
  alineod now does this for children that wait for the same parent, which makes a large fan-out much
  faster.
- Updated dependencies [b03551a]
  - @alineo-labs/schema@0.8.0

## 0.8.1

### Patch Changes

- Updated dependencies [7042452]
  - @alineo-labs/schema@0.7.0
  - @alineo-labs/errors@0.3.0

## 0.8.0

### Minor Changes

- 6f4b7c4: `sb.startCommand()` starts a command that does not depend on your process, and returns its id. Any process that reconnects to the sandbox can follow it with `commandStatus()` and `commandOutput()`, or end it with `stopCommand()`. `ExecChannel` has three new methods for this, which a custom provider must implement. `ExecClient.getCommandStatus()` now returns what OpenSandbox really sends (`running`, `exitCode`, `error`), and `undefined` for an unknown command.

### Patch Changes

- 5dfa8b0: Aborting an `exec()` now stops the command in the sandbox. Before, the interrupt request did not name a command, so OpenSandbox refused it and the command ran to its end. Only the aborted command, with the processes it started, is stopped. Others keep running. `ExecChannel.interruptCommand()` now takes the command's id, and so does `ExecClient.interruptCode()` its context's.
- Updated dependencies [5dfa8b0]
- Updated dependencies [497f4b0]
- Updated dependencies [6f4b7c4]
- Updated dependencies [a186543]
  - @alineo-labs/provider@0.3.0
  - @alineo-labs/schema@0.6.0

## 0.7.1

### Patch Changes

- Updated dependencies [5b3af91]
- Updated dependencies [bbebdb1]
  - @alineo-labs/schema@0.5.0

## 0.7.0

### Minor Changes

- b1de24e: `sb.fork()` boots the child with its parent's egress policy as it stands at the fork: the boot `networkPolicy` plus every live `sb.egress.patch()`/`.delete()`. A fork used to get an allow-all policy, or none at all, so a child could reach a host its parent was denied. New export `effectiveNetworkPolicy(entries)` rebuilds that policy from a sandbox's ledger. `Sandbox.resume()` now uses it too, with no change in behaviour.

### Patch Changes

- 0d6421a: Agents with `checkpoint: true` now keep `/workspace` and their harness session on persistent volumes instead of a tarball written after every turn.

  - **`alineo` (breaking):** a lost container is replaced by a new one that mounts the same volumes, so the harness continues its session with every file in `/workspace`, `node_modules` included. `agent.restore` is now `{ fromVolumes: boolean }` (was `{ checkpointTurn }`), and `agent.volumes` lists the agent's volumes. A `spawn()` child gets its own volumes, seeded with a copy of the parent's `/workspace`. Removed: `takeCheckpoint`, `checkpointsPath`, `pruneRemoteCheckpoints`, the checkpoint constants and `CheckpointRecord`, `findCheckpoints`, `findLatestCheckpoint`, `fetchCheckpoint`, `pickRestorable`, `extractCheckpoint`, `restoreCheckpoint`, and the `blobStore` option of `resume()` / `reattach()`. Files in `/root` outside the harness session dir are no longer kept. An agent from before this release whose container is gone comes back blank: its tarballs are not read.
  - **`@alineo-labs/provider` (breaking for provider implementers):** `CreateSandboxRequest.volumes` and a new required `volumes` capability.
  - **`@alineo-labs/schema`:** `agent.restored` carries `fromVolumes`. `checkpointTurn` is optional and kept for old rows. `agent.checkpointed` is no longer emitted.
  - **`alineo-cli`:** new `alineo volumes list|prune` removes the volumes of agents that were closed. OpenSandbox has no API to delete them. Run it on the sandbox host.
  - **`@alineo-labs/core`, `@alineo-labs/sandbox`:** `volumes` on `client.sandbox()`, `restoreSnapshot()` and `fork()`, recorded on `sandbox.created`; `SandboxDetails.volumes`; `volumeUsage()`.
  - **`@alineo-labs/opensandbox`:** maps volumes to `pvc` volumes that are created when missing and kept by default.
  - **`@alineo-labs/sqlite`, `@alineo-labs/postgres`:** read `volumes` into `SandboxDetails`.

  alineod: the per-turn checkpoint, `ALINEOD_CHECKPOINT_CONCURRENCY` and `ALINEOD_BACKUP_REMOTE_MIN_AGE_MS` are gone. The backup bucket holds alineod's databases, not agent files: losing the sandbox host restores agents with a blank session (`fromVolumes: false`).

- f2e3fbe: Support OpenSandbox release-1.3.0.

  - `alineo init` now pins `opensandbox/server`, `opensandbox/execd` and `opensandbox/egress` to `release-1.3.0`. Before, it pulled `opensandbox/server:latest`, so each install could get a different server. An existing install keeps its old images and `server.toml` until you remove the `alineo-opensandbox` container and the `execd_image` and egress `image` lines are updated (or the file is deleted) and you run `alineo init` again.
  - `@alineo-labs/opensandbox`: `CreateSandboxOptions.volumes` mounts a host directory or a `pvc` volume (a Docker named volume or a Kubernetes PVC) into a sandbox. `createSnapshot(sandboxId, { name, mode })` names a snapshot and picks `full` or `rootfsOnly`.
  - `@alineo-labs/opensandbox`: removed `ExecClient.getCommandOutput()`. It called a route that execd does not have, so it always failed.
  - `@alineo-labs/core`: a command stopped by `timeoutMs` reports `killed: true` and `timedOut: true` again on execd `release-1.3.0`, which changed how it reports a timeout.
  - `@alineo-labs/opensandbox`: a sandbox with `credentialProxy` sets `MITM_CA_STABILIZE_WINDOW=2`. execd `release-1.3.0` otherwise waits 15 seconds for the egress CA before it starts (about 3 s to ready before, 18 s after; 7 s with this setting). Set the variable in the sandbox's `env` to use another value.
  - `@alineo-labs/vault`: `credentials.set()` on a new sandbox retries for about 30 seconds, not 4.5, because execd `release-1.3.0` starts later on a sandbox with the credential proxy.
  - On execd `release-1.3.0` an interactive shell (`exec(cmd, { interactive: true })`) has a real terminal type, so its output includes terminal escape sequences (bracketed paste, window title) and the full echo of each typed line.

- Updated dependencies [33960ea]
- Updated dependencies [0d6421a]
- Updated dependencies [3ca8afc]
- Updated dependencies [2ba5a02]
- Updated dependencies [816c68a]
  - @alineo-labs/schema@0.4.0
  - @alineo-labs/provider@0.2.0
  - @alineo-labs/errors@0.2.0

## 0.6.0

### Minor Changes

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

- d55be76: Core and the SDK now run on a `SandboxProvider`, not on OpenSandbox's HTTP clients.

  - `@alineo-labs/core` no longer imports `@alineo-labs/opensandbox`. `SandboxDeps.control` is
    `SandboxDeps.provider`, and `SandboxDeps.useServerProxy` is gone (it is the provider's own
    setting). `SandboxState` (a string union) replaces OpenSandbox's state enums, and `ExecEvent` replaces `SSEEvent`.
  - `resolveExecClient(control, id, ...)` is replaced by `resolveExecChannel(provider, id)`. The
    provider owns the wait. An `EXEC_NOT_READY` from it is re-thrown as `ExecConnectionError`.
  - `sb.egress.*` and `exec(cmd, { interactive: true })` throw `CAPABILITY_UNSUPPORTED` on a
    provider that has no egress control or no terminal.
  - `Sandbox` takes an optional `provider`. `baseUrl` is optional when one is given. Without it,
    `baseUrl`, `apiKey`, and `useServerProxy` build an `OpenSandboxProvider`, so existing callers
    change nothing.
  - `@alineo-labs/vault` takes any object with a `getEndpoint` (`EndpointSource`), and no longer
    depends on `@alineo-labs/opensandbox`.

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

### Patch Changes

- ed0d9e6: `CommandError` now carries the command's output. Before, a failed `sb.exec()` reported only the exit code and the command, so the reason (for example an npm `ETARGET` error) was lost. The error has new `stdout` and `stderr` fields, and its message ends with the last 2000 characters of `stderr` (or `stdout` when `stderr` is empty).
- d55be76: Stop reporting a command that never started as exit 0.

  When execd cannot start a command it sends an `error` event whose `evalue` is a message
  (`fork/exec /usr/bin/bash: argument list too long`), not an exit status. `ExecHandle` read only
  numeric values, so the result stayed at its default exit 0 with no output. It is now exit 126,
  with the message in `stderr`, so strict mode throws `CommandError`.

  The usual cause is size. Linux allows 131,071 bytes in one argument, and `sb.exec()` sends the
  command base64-encoded, so about 98 KB is the most it can carry. `ExecClient.executeCommand()`
  now refuses a longer command before it sends it, with `INVALID_ARGUMENT` and a hint to use
  `writeFile()`.

- d55be76: Carry the sandbox provider through to alineod's agent view.

  - `SandboxHandle.provider` reports the provider that owns the sandbox. The client that created the
    handle sets it. The `alineo` package re-exports `DEFAULT_PROVIDER_ID`.
  - `agent.provisioned` gains an optional `provider`. A event with none means `"opensandbox"`.
  - The `agents` projection gains a `provider` column, derived from the ledger on `rebuild()`, and
    `AgentView.provider` is in `GET /agents/:id` and the run tree (`null` until the agent has a sandbox).

- Updated dependencies [bd29bac]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [28f693f]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
  - @alineo-labs/schema@0.3.0
  - @alineo-labs/provider@0.1.0
  - @alineo-labs/errors@0.1.0

## 0.5.0

### Minor Changes

- e604a70: **BREAKING:** remove nine `LedgerEvent` members that nothing in alineo emits or reads:
  `RunStarted`, `StepStart`, `StepComplete`, `StepFailed`, `StepRolledBack`, `WorkflowComplete`,
  `WorkflowFailed`, `Checkpoint`, and the deprecated `Snapshot`.

  Workflow event names (`workflow.started`, `step.started`, and the rest) are defined in
  `@alineo-labs/schema`, not in this enum. Use `LedgerEvent.CheckpointCreated` in place of
  `LedgerEvent.Snapshot`.

- c9c8f2f: **BREAKING:** the SDK ledger's event names are namespaced. `LedgerEvent` members are unchanged;
  their **values** are not:

  ```
  sandbox_created    → sandbox.created        exec_start    → exec.started
  checkpoint_created → sandbox.checkpoint_created   exec_event    → exec.output
  credential_bound   → credential.bound       exec_complete → exec.completed
  run_started        → workflow.started       checkpoint    → step.checkpointed
  ```

  `run_started` meant a workflow run here and a _swarm_ run in alineod. It is `workflow.started`
  now, and `run.started` belongs to alineod alone.

  `LedgerEvent.Snapshot` is deprecated and emits `sandbox.checkpoint_created` — the same value
  `CheckpointCreated` has, because that is what it always recorded: a sandbox checkpoint the
  workflow engine happened to take.

  **Code using the `LedgerEvent` enum keeps compiling.** Code comparing `entry.event` against a
  raw string does not, and neither does a query filtering on one.

  **Existing databases migrate on `connect()`** — both the sqlite and postgres adapters run a
  one-time, idempotent rename of `alineo_events.event`. It matters that it runs before any read:
  `getSandboxDetails` aggregates on literal names, so an unmigrated row does not error, it
  silently stops existing. **One-way**: an older SDK reading a migrated database would find
  sessions it cannot see.

  Both adapters share one statement from `@alineo-labs/ledger` — a single `CASE` over one scan
  rather than ~25 `UPDATE`s, because `event` is unindexed on that table.

  `Sandbox` accepts an `@internal` `sink` that receives a `LedgerEnvelope` for every event,
  beside the ledger write. Synchronous, isolated, and it runs _before_ the ledger queue, so a
  slow or broken exporter can neither delay nor fail the operation it is exporting.

  Unchanged: the harness `AgentEvent` stream (`tool_start`, `text`, …). Those are the SDK's
  public streaming API, not what it stores; alineod translates them at its own boundary.

### Patch Changes

- daac497: Add `IEngineLedger`, a generic two-level-partition append-only ledger primitive (durability-roadmap.md M3, chunk 3.1b), and `SQLiteEngineLedger`, its `bun:sqlite` implementation. `apps/alineod`'s swarm ledger (`apps/alineod/src/state/db.ts`) now binds onto this shared, tested implementation instead of hand-rolling its own `bun:sqlite` queries — bound onto its _existing_ `ledger` table and `run_id`/`agent_id` columns via `SQLiteEngineLedgerSchema`, not a renamed one, so the physical schema and every other file addressing that table directly are unaffected.

  Purely additive — no existing export's signature changes.

- 79b74cc: A permission request still pending when a session resumes (its parked tool call died with the
  previous Pi process, and can't be recovered) is now recorded with `decision: { kind: "dropped" }`
  instead of `decision: { kind: "reject" }`. The old value claimed a human rejected the request;
  none did — nobody could, since the call it was about no longer exists. `"dropped"` says what
  actually happened. If anything reads `decision.kind` from `permission.resolved` ledger entries
  looking specifically for a human rejection, it should no longer match this case.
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

- Updated dependencies [f9d1c2e]
- Updated dependencies [e8756ae]
- Updated dependencies [228d8a6]
- Updated dependencies [316dd94]
- Updated dependencies [c2a9c22]
- Updated dependencies [d22672b]
- Updated dependencies [8baafa7]
- Updated dependencies [b9afb28]
- Updated dependencies [e604a70]
- Updated dependencies [e185452]
- Updated dependencies [3b47fb1]
- Updated dependencies [680bced]
- Updated dependencies [8734d5f]
- Updated dependencies [f5f9999]
- Updated dependencies [be6be44]
  - @alineo-labs/schema@0.2.0
  - @alineo-labs/opensandbox@0.3.2

## 0.4.2

### Patch Changes

- 7f0d5c2: New `@alineo-labs/logger`: a dependency-free logger that is **silent by default**, with one switch to turn it on and child loggers for context (`getLogger("agent").child({ runId, agentId })`).

  **Behavior change — `alineo` (the agent SDK) no longer prints to stdout.** `Alineo.load()` / `.resume()` / `.reattach()` / `.spawn()` used to `console.log` progress lines (`[agent] starting sandbox…`, `[agent] bridge ready 3210ms`, …) unconditionally, with no way to silence them. They now go through the logger as component `agent`, which emits nothing until logging is on. To see them again, set `ALINEO_LOG_LEVEL=info` (no code change needed) or call `installLoggerFromEnv({ defaultLevel: "info" })` / `installLogger()` at your app's entrypoint. Output goes to **stderr** — pretty on a terminal, JSON lines otherwise (`ALINEO_LOG_FORMAT=pretty|json` overrides); `ALINEO_LOG=agent=debug,alineod=info` sets per-component levels and `ALINEO_LOG_FILE` writes to a file instead.

  Each of those lines now carries the agent's spec `name` (and the `runId` when the caller supplied one, as alineod does), so output from several agents loading at once is attributable. Best-effort cleanups that fail — most importantly closing a sandbox after a failed load, which can leak it — now log a `warn` instead of being swallowed, and an `onPermission` handler that throws is logged instead of vanishing.

  `alineo-cli` turns logging on at `info` for its subcommands, so `alineo spawn`, `alineo prompt`, … still show progress — now on stderr rather than stdout, which also keeps `--json` output on stdout free of progress lines. `ALINEO_LOG_LEVEL=warn` (or `silent`) quiets it. The interactive TUI is unaffected.

  `@alineo-labs/core`: `ILogger`, `LogLevel`, `ConsoleLogger` and `noopLogger` moved to `@alineo-labs/logger`. `@alineo-labs/core` keeps re-exporting them unchanged, so existing imports still work; prefer importing from `@alineo-labs/logger`.

- Updated dependencies [7f0d5c2]
- Updated dependencies [ab58cce]
  - @alineo-labs/logger@0.1.0
  - @alineo-labs/opensandbox@0.3.1

## 0.4.1

### Patch Changes

- 68a30c2: Narrow a few parameter types to the `SandboxHandle` / `Alineo` members they actually use, so
  callers (and tests) can pass a structural stand-in instead of a cast: `PiAdapter`'s
  `install`/`configure`/`startBridge` take `PiSandbox`, `EgressApprovalGate.bind()` takes
  `EgressApprovalSandbox`, the Flue `alineo()` factory takes `AlineoSandbox`, `flushOps()` takes
  `SandboxLike`, and `collectReply()` takes `Pick<Alineo, "prompt">`. Every existing call site still
  type-checks; there is no runtime change.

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

- 87a9c39: Egress network policy: CIDR/IP targets, and runtime policy changes on a live sandbox.

  - **`NetworkRule.target` now documents (and the SDK validates) IP and CIDR targets** —
    `"10.0.0.5"`, `"10.0.0.0/8"`, plus IPv6 — alongside FQDNs and `*.` wildcards. IP/CIDR rules
    are enforced at the nftables layer (so they need `egress.mode = "dns+nft"`) and gate raw-IP
    egress only, not name resolution. A malformed `networkPolicy` target now throws
    `SandboxClientError` locally instead of failing on a server round-trip
    (`isValidEgressTarget` is exported from `@alineo-labs/opensandbox`).
  - **`sb.egress.patch(rules)` / `sb.egress.delete(targets)` / `sb.egress.get()`** adjust a
    running sandbox's egress policy through its sidecar — merge in allow/deny rules (an incoming
    rule replaces any rule with the same `target`) or remove them by target. Changes apply
    immediately and are recorded to the ledger (`EgressRuleAdded` / `EgressRuleRemoved`), so
    `Sandbox.resume()` re-applies a still-wanted allowance — egress policy is sidecar-local and
    does not survive a resume on its own. New `EgressClient` in `@alineo-labs/opensandbox` and
    `reconstructEgressRules` in `@alineo-labs/core`.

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
  - @alineo-labs/opensandbox@0.3.0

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
- Updated dependencies [84b7862]
  - @alineo-labs/opensandbox@0.2.0

## 0.2.0

### Minor Changes

- d628de4: **Breaking:** the `Sandbox` class is renamed to `SandboxHandle`. Part of the naming inversion
  tracked in [#182](https://github.com/DrejT/alineo/issues/182): the top-level `alineo` package
  becomes the sandboxed-agent API and `@alineo-labs/sandbox` becomes the sandbox-client API, which
  frees up `Sandbox` for the client's own class name — this package's per-instance class needed a
  new name to avoid colliding with it, and `SandboxHandle` was chosen to match the existing
  `ExecHandle`/`InteractiveExecHandle` convention.

  ```diff
  -import type { Sandbox } from "@alineo-labs/core";
  +import type { SandboxHandle } from "@alineo-labs/core";
  ```

  Most consumers get this type through `alineo` or `@alineo-labs/sandbox`'s re-export rather than
  importing `@alineo-labs/core` directly — see those packages' own changeset entries.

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

- a9564e1: Add `composeHooks(hooks, opts?)` to merge multiple `SandboxHooks` into one, so more than one
  hooks-based adapter (e.g. `otelHooks(tracer)` plus a future billing hook) can attach to the
  same sandbox without hand-writing a merged object. Each hook invocation is isolated in its
  own try/catch — a throwing hook can't break sibling hooks or the sandbox operation that
  triggered them; failures are reported via the optional `onHookError` callback.
- 637b678: Add `runId` — a first-class way to correlate sandboxes belonging to the same logical run, surfaced through `SandboxDetails.runId` and filterable via `client.sandboxes.list({ runId })`/`listByName({ runId })`.

  - `SandboxOptions.runId` (optional, defaults to a fresh `crypto.randomUUID()` if omitted) is recorded on every sandbox-creation path (`client.sandbox()`, `client.resume()`, `client.restoreSnapshot()`, `sb.fork()`, environment-backed sandboxes) — a resumed, restored, or forked sandbox always inherits its origin's `runId` rather than getting a new one.
  - `sb.fork(tag?, runId?)` gains an optional explicit override, needed across a process boundary (e.g. `alineo fork`, which re-`Agent.attach()`es in a brand-new CLI process with no access to the original in-memory closure) — same reasoning `ALINEO_SPAWN_DEPTH` already established, generalized to run identity.
  - `Agent.load()`/`Agent.resume()` accept an optional `runId`, bake `ALINEO_RUN_ID` into the sandbox's env alongside `ALINEO_SPAWN_DEPTH`/`ALINEO_MAX_AGENTS`/`ALINEO_OBSERVABILITY`, and expose it as `agent.runId`. `Agent.spawn()`/`alineo fork` force-inherit it into every forked child, tamper-resistant like the existing budget fields. `alineo spawn` gains a `--run-id` flag.
  - `runId` also rides along in `SandboxOptions.metadata`/`CreateSandboxOptions.metadata` at every creation path, since the ledger alone can't correlate sandboxes across separate adapter instances (e.g. a forked child writing to its own in-container ledger file) — the OpenSandbox control plane is the one channel every caller shares regardless of adapter, and its `Sandbox` type already declares (and, verified against a live server, actually echoes back) `metadata`.
  - Both storage adapters (`@alineo-labs/sqlite`, `@alineo-labs/postgres`) extend their aggregation query to surface `runId` on `SandboxDetails` and support it as a `ListSandboxOptions` filter — no schema migration needed, read out of the existing JSON payload.

### Patch Changes

- b03ae19: Fix `Sandbox.close()` (and `pause()`) not disposing of exec-stream connections left
  deliberately open by `parseSSE`'s early-return optimization (see its comment, and
  opensandbox-group/OpenSandbox#1277 — execd's `/command` handler doesn't terminate its
  chunked response until a fixed post-completion sleep elapses). Without an explicit
  teardown, one of these dangling connections could still be ESTABLISHED by the time a
  script called `close()`, keeping the host process's event loop alive indefinitely
  instead of exiting. `ExecClient` now tracks these readers and force-cancels them via a
  new `disposeConnections()` method, called from `Sandbox.close()`/`pause()` once the
  sandbox is being torn down anyway and nobody cares if the (already broken) upstream
  proxy relay errors out.
- 7acdf32: Increase `resolveExecClient()`'s default retry budget from ~11s (15 retries, capped at 1s) to
  ~80s (45 retries, capped at 2s). A live `alineo fork` failure (issue #32) showed a child forked
  while its parent sandbox was busy running a real Chrome session took ~35s just to reach
  `Running`, then immediately exhausted the old budget before execd inside it had started
  accepting connections. An isolated repro of the identical fork from an idle parent (no
  concurrent browser load) reached execd-ready in under 400ms — the parent's own host-resource
  contention at fork time, not snapshot size, is what actually eats the budget, and that can't be
  scheduled around from here. Affording substantially more patience before giving up is the fix.
- bd95393: Remove `private: true` from the 10 publishable packages so they can actually be published to
  npm. No functional or API changes — this is the last step of npm-publish readiness (repository
  URLs, `publishConfig`, and `bin`/`repository` fields were already correct).
- acc51e3: Update package.json repository fields to the renamed GitHub repo (DrejT/drej -> DrejT/alineo). No behavior change.
- Updated dependencies [b03ae19]
- Updated dependencies [bd95393]
- Updated dependencies [2a61e0c]
- Updated dependencies [acc51e3]
  - @alineo-labs/opensandbox@1.0.0

## 0.6.3

### Patch Changes

- cc5059a: Cancel the exec/code SSE stream as soon as the terminal event (`execution_complete` or `error`) arrives instead of reading until the server closes the connection. execd holds the HTTP stream open for a fixed interval after sending its last event, so every `exec()`/`execCode()`/session command was paying that delay on top of the real round trip — this cuts steady-state exec latency from roughly 1 second to tens of milliseconds.

  Also switch the fixed-interval polling in `waitForRunning`, `waitForSnapshot`, and `resolveExecClient` to start fast and back off toward the original interval, instead of sleeping the full interval on every tick regardless of how quickly the real state change lands. Measured against a local OpenSandbox server, this cut checkpoint latency from ~2s to ~300-500ms.

- Updated dependencies [cc5059a]
  - @drej/opensandbox@0.3.1

## 0.6.2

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

## 0.6.1

### Patch Changes

- e343eab: Internal restructure: split `packages/core/src/sandbox.ts` (869 lines, one
  class with 29 methods) into `packages/core/src/sandbox/` — `types.ts`,
  `resolve.ts`, `internal.ts` (a package-private `SandboxInternal` facade),
  `core.ts` (state + the exec-stream methods most tightly coupled to it),
  `files.ts`, `lifecycle.ts`, `observability.ts`, `bash-session.ts`, and a
  thin `sandbox.ts` composing them via delegation.

  No public API change — `Sandbox`'s method signatures, return types, and
  behavior are identical. Part of the codebase restructure plan
  (plans/codebase-restructure.md, Phase 2).

## 0.6.0

### Minor Changes

- fa18120: Add `sb.exec(cmd, { interactive: true })` for live, bidirectional PTY sessions — human-in-the-loop CLI access inside a sandbox. Returns an `InteractiveExecHandle` with `write()`, `resize()`, `signal()`, `close()`, and `attach()` in addition to the usual `stdout()`/`pipe()`/`result()`/`await` surface.

  Every `write()` is logged to the ledger alongside output, so a session still open at the last checkpoint is reconstructed on resume by replaying its recorded stdin for real against the freshly restored filesystem (OpenSandbox snapshots are rootfs-only — the original process is gone after resume, so this is the only way to re-derive shell state like exported vars or `cd`s).

  `@drej/opensandbox` gains a `PtyClient` wrapping execd's `/pty` REST + WebSocket protocol.

### Patch Changes

- Updated dependencies [fa18120]
- Updated dependencies [b2d7096]
  - @drej/opensandbox@0.3.0

## 0.5.3

### Patch Changes

- a4856f1: Fix every published package that depends on a sibling workspace package shipping a literal `"workspace:*"` version string instead of a real semver range.

  `changeset publish` always shells out to plain `npm publish`, which has no concept of the `workspace:` protocol — unlike `bun publish`/`pnpm publish`, which resolve it automatically. Every currently published version of `drej`, `@drej/agent`, `@drej/workflow`, and `drejx` has `"workspace:*"` in its `dependencies`, which `npm install` cannot resolve at all (`EUNSUPPORTEDPROTOCOL`). Installing any of these packages from npm fails outright.

  Added `scripts/resolve-workspace-protocol.ts`, run in CI immediately before `npm publish`, which rewrites every `workspace:*`/`workspace:^`/`workspace:~` dependency range to the corresponding package's already-resolved version before the tarball is packed.

- Updated dependencies [a4856f1]
  - @drej/opensandbox@0.2.3

## 0.5.2

### Patch Changes

- a91651c: Fix npm publish failures and a broken `drejx` CLI build:

  - Add the missing `repository` field to every published package's `package.json`. Without it, npm rejects publishes with `provenance: true` enabled (added previously) — every package failed to publish with a 422 "Error verifying sigstore provenance bundle" (see the last "Version Packages" release run).
  - Add `packages/cli` to the root `build` script. It was never built by CI before publish, so every previously-published `drejx` version (up to and including 0.2.1 on npm) shipped with no `dist/` folder at all — the CLI has never actually worked when installed from npm.
  - Remove a duplicate shebang in `packages/cli/tsdown.config.ts`'s `banner` config (the source file already has its own `#!/usr/bin/env bun`), which produced a syntactically broken `dist/index.mjs` whenever the package _was_ built manually.
  - Add `packages/agent` and `packages/cli` to the root `typecheck` script — both were previously only checked ad hoc.

- Updated dependencies [a91651c]
  - @drej/opensandbox@0.2.2

## 0.5.1

### Patch Changes

- 34cfa8b: Add the missing `license` field (Apache-2.0) to every published package's `package.json`, matching the repo's root `LICENSE` file.
- bca2a6b: Fix JSDoc comments that no longer matched the code they document (stale `DrejClient` references, incorrect claims about `DrejError`, `watchMetrics()`, `resume()`, `exec()` ledger logging, `CommandError`, `computeSetupHash`, `bash()` streaming, and the `when()` predicate context), and flag two fields (`AgentSpec.cliVersion`, `.metadata`, `.registryDependencies`) and one known concurrency limitation (`FlushContext` under `forEach({ concurrency > 1 })`) that are currently no-ops/buggy rather than doing what they were documented to do. No behavior changes — doc-only.
- 3f362d1: Enable npm provenance for published packages.
- Updated dependencies [34cfa8b]
- Updated dependencies [3f362d1]
  - @drej/opensandbox@0.2.1

## 0.5.0

### Minor Changes

- f803858: Agent snapshotting: `Agent.load()` checkpoints the sandbox after Pi install and restores from the snapshot on subsequent loads, reducing startup from ~90s to ~8s. `checkpoint()` now returns the snapshot ID. New `Drej.restoreSnapshot(snapshotId, name, resources)` creates a sandbox from a snapshot without exec replay. `Agent.load()` accepts `{ rebuild: true }` to force reinstall.
- c81c77d: Sandbox API extensions: `pause()` / `resume()`, `createSession()` / `BashSession` persistent shell sessions, `diagnosticLogs()` / `diagnosticEvents()`, `watchMetrics()` streaming, and `Drej.connect()` for attaching to an already-running container. Agent: `Agent.resume(sandboxId)` to reconnect a new host process to a live agent sandbox (restarts the bridge with `--continue`).

### Patch Changes

- Updated dependencies [c81c77d]
  - @drej/opensandbox@0.2.0

## 0.4.0

### Minor Changes

- 2bbd8dc: refactor: pivot drej to sandbox execution substrate

  **`drej`**

  - Remove `client.run()`, `WorkflowRun`, builder API
  - Add `client.sandbox()` returning a live `Sandbox` object; `sandboxId` is the OpenSandbox container ID and ledger key
  - Add `client.resume(sandboxId)` for checkpoint-based replay
  - Add `client.sandboxes.*` for listing and managing sandbox history

  **`@drej/core`**

  - Remove `steps/`, `workflow.ts`, `validate.ts`
  - Add `Sandbox` class with `exec()`, `execCode()`, `writeFile()`, `readFile()`, `checkpoint()`, `close()`, and more
  - Add `ExecHandle` — `PromiseLike<ExecResult>` with `pipe()`, `stdout()`, `result()`; supports streaming and ledger-replay modes
  - Add `SandboxHooks` for observability (`onSandboxCreated`, `onExecStart`, `onExecComplete`, `onCheckpoint`, `onSandboxClosed`, `onSandboxFailed`)
  - New `LedgerEvent` variants: `sandbox_created`, `exec_start`, `exec_event`, `exec_complete`, `checkpoint_created`, `sandbox_closed`
  - Rename `RunStatus` → `SandboxStatus`, `RunDetails` → `SandboxDetails`, `ListRunsOptions` → `ListSandboxOptions`
  - `LedgerEntry` fields: `workflowName` → `name`, `runId` → `sandboxId`

  **`@drej/sqlite` / `@drej/postgres`**

  - Schema: columns `run_id` → `sandbox_id`, `wf_name` → `name`
  - AGG query now derives status from `sandbox_created` / `sandbox_closed` events and counts `exec_complete` for `execCount`
  - `lastCheckpoint()` now queries `checkpoint_created` (was querying the old `checkpoint` event)
  - Adapter methods renamed: `listRunDetails` → `listSandboxDetails`, `listAllRunDetails` → `listAllSandboxDetails`, `getRunDetails` → `getSandboxDetails`, `deleteRun` → `deleteSandbox`

  **`@drej/workflow`**

  - New package: lazy `WorkflowBuilder` with `sandbox()`, `parallel()`, `sequence()`
  - Synchronous `SandboxBuilder` queues `exec`, `checkpoint`, `retry`, `when`, `forEach` ops; flushed at `.pipe()` time

  **`@drej/otel`**

  - Rewrite hooks from workflow-step model to sandbox/exec model (`SandboxHooks`)
  - OTel span attribute `drej.run.id` → `drej.sandbox.id`

### Patch Changes

- 10417e3: feat: add drejx CLI with Docker-based OpenSandbox init and registry support; add useServerProxy option to Drej client
- 416bc72: Remove `SandboxStatus.Failed` and `SandboxStatus.Cancelled` enum values and `SandboxDetails.error` field — these were never derivable from ledger events and could not be produced by any code path.
- Updated dependencies [10417e3]
  - @drej/opensandbox@0.1.4

## 0.3.0

### Minor Changes

- 22b8a32: feat: concurrency limits

  Add `maxConcurrency` to `DrejClientOptions` to cap simultaneous workflow runs — `run()` awaits a slot before starting when at capacity. Add `maxConcurrency` to `parallel` and `loop` StepDefs so branches and loop iterations are throttled via a worker-pool; the `parallel()` and `forEach()` builders expose this as an `opts.concurrency` argument.

- 799b6dd: Add file ops steps and `ref()` builder API

  New step types: `deleteFile`, `moveFile`, `listDirectory`, `searchFiles`.

  `listDirectory` stores `DirectoryEntry[]` in state under the given key; `searchFiles` stores `string[]` which can be passed directly to `forEach`.

  New `ref<T>(name)` function creates a typed state reference. Use it instead of raw `"{{name}}"` strings anywhere the builder accepts a captured value:

  ```ts
  const sha = ref<string>("sha");
  const tsFiles = ref<string[]>("tsFiles");

  workflow("build").sandbox({ image: { uri: "node:20" } }, (s) =>
    s
      .exec("git rev-parse HEAD", { capture: sha })
      .searchFiles("**/*.ts", { as: tsFiles })
      .forEach(tsFiles, (s, file) => s.exec(`tsc ${file}`))
      .exec("deploy.sh", { envs: { GIT_SHA: sha } }),
  );
  ```

  `Ref<T>` objects also work naturally in template literals: `` `echo ${sha}` `` expands to `"echo {{sha}}"` at build time.

  Also fixes: `cwd` and `envs` values in `exec()` are now interpolated against workflow state at runtime (previously passed verbatim).

- 8d9d8bb: refactor: split large source files into focused modules

  `@drej/core`: `steps.ts` (428 lines) split into `steps/` directory — `types.ts`, `utils.ts`, `sandbox.ts`, `exec.ts`, `file.ts`, `snapshot.ts`, `control-flow.ts`, `index.ts`. `buildStep` becomes a thin router that delegates to per-step-type builders; no circular dependencies.

  `drej` SDK: `client.ts` split into `types.ts` (DrejError, WorkflowRun, option interfaces) and `stream.ts` (makeStream standalone function). `workflow.ts` split into `builder/` directory — `types.ts`, `sandbox-step.ts`, `workflow.ts`, `index.ts`. No public API changes.

- 2fd33e0: feat: run management API

  Add `RunStatus` enum, `RunDetails` type, and `ListRunsOptions` for filtering. Replace `listRuns()` with `listRunDetails()`, `listAllRunDetails()`, `getRunDetails()`, and `deleteRun()` on both `IStorageAdapter` and `DrejClient`. Add `WorkflowRun.status` property that tracks execution state as events are consumed.

- 0d94c2a: Add per-step timeout and AbortSignal cancellation

  **Per-step timeouts**: steps now accept `timeoutMs` to cap execution time. A
  global fallback can be set via `RunOptions.stepTimeoutMs`. When exceeded, the
  step fails with `StepTimeoutError` and rollback runs automatically.

  **Cancellation**: `WorkflowRun.cancel()` aborts the run immediately. Breaking
  out of the `for await` loop does the same. Pass `RunOptions.signal` to wire in
  an external `AbortController` or `AbortSignal.timeout()`.

  Both features share the same internal mechanism: a per-step `AbortController`
  scoped to both `ControlClient` and `ExecClient` via `withSignal()`, so
  in-flight HTTP calls and SSE exec streams are cancelled cleanly at the fetch
  level. Rollback still runs with unscoped clients to ensure cleanup always
  completes.

### Patch Changes

- Updated dependencies [0d94c2a]
  - @drej/opensandbox@0.1.3

## 0.2.0

### Minor Changes

- 4c0ad93: Add `capture` option to `exec()` for storing stdout in workflow state

  Pass `{ capture: "key" }` to store a command's stdout under that key in
  workflow state. The value is immediately available for interpolation in
  subsequent steps via `{{key}}`, or accessible on `WorkflowState` after
  the run. Trailing newlines are trimmed.

  ```ts
  workflow("deploy").sandbox({ image: { uri: "node:20-slim" } }, (s) =>
    s.exec("git rev-parse HEAD", { capture: "sha" }).exec("echo deploying commit {{sha}}"),
  );
  ```

- a971b7b: Add `s.readFile(path, { as })` step to read sandbox files into workflow state

  File contents are stored under the given key and immediately available for
  interpolation in subsequent steps via `{{key}}`, or accessible on the final
  workflow state after the run. Supports `utf8` (default) and `base64` encoding.

  ```ts
  workflow("build").sandbox({ image: { uri: "node:20-slim" } }, (s) =>
    s
      .exec('node -e "process.version" > /tmp/version.txt')
      .readFile("/tmp/version.txt", { as: "version" })
      .exec("echo Node version: {{version}}"),
  );
  ```

- ce173be: Make sandbox lifecycle explicit — no more implicit deletion

  Previously `workflow().sandbox(opts, fn)` automatically deleted the sandbox
  at the end of the workflow and on rollback. Sandbox lifecycle is now the
  caller's responsibility.

  **What changed:**

  - `sandbox()` no longer appends a `delete_sandbox` step or rolls back on failure
  - `sandbox()` now accepts an existing `Sandbox` object in place of `SandboxOpts`,
    letting you pass a sandbox you created and manage yourself
  - Call `client.deleteSandbox(id)` explicitly when you are done with a sandbox

  ```ts
  // Create a fresh sandbox — stays alive after the workflow
  const run = await client.run(
    workflow("build").sandbox({ image: { uri: "node:20-slim" } }, (s) =>
      s.exec("npm ci").exec("npm test"),
    ),
  );
  for await (const ev of run) { ... }
  await client.deleteSandbox(run.sandboxId); // explicit cleanup

  // Or manage the sandbox yourself
  const sb = await client.createSandbox({ image: { uri: "node:20-slim" } });
  await client.run(workflow("build").sandbox(sb, (s) => s.exec("npm test")));
  await client.run(workflow("lint").sandbox(sb, (s) => s.exec("npm run lint")));
  await client.deleteSandbox(sb.id);
  ```

- 86c2dde: Add `s.snapshot()` as a first-class workflow step

  Previously, capturing a sandbox snapshot required passing `snapshotConfig: { afterSteps: [N] }` to `client.run()` — which meant counting step indices upfront and re-counting whenever steps were reordered.

  `s.snapshot()` declares the checkpoint inline, where it belongs:

  ```ts
  workflow("build").sandbox({ image: { uri: "node:20-slim" } }, (s) =>
    s
      .exec("npm ci")
      .snapshot() // checkpoint: deps installed
      .exec("npm test"),
  );
  ```

  The snapshot ID is persisted to the ledger and stored in workflow state as `snapshotId`. `client.replayFromSnapshot()` works the same way regardless of which method was used to take the snapshot.

  `snapshotConfig` on `client.run()` remains supported — it is useful when you need to snapshot a workflow you didn't write, or snapshot on a cadence (`everyNSteps`) rather than at a fixed point.

- 82094ae: Add typed workflow errors: `SandboxError`, `ExecConnectionError`, `CommandError`.

  Infra failures (sandbox boot failure, execd connection timeout) now throw typed errors instead of generic `Error`. Add `strict` option to `exec()` — when enabled, a non-zero exit code throws `CommandError` with the exit code attached. Errors propagate through the `WorkflowRun` async iterator so callers can catch them with a standard `try/catch` around the `for await` loop. All failures continue to be recorded in the ledger via `LedgerEvent.StepFailed`.

### Patch Changes

- b04f8eb: Add `execCode()` to the workflow builder and expose exit code in workflow state.

  `SandboxStepBuilder.execCode()` lets you run code directly (Python, Node.js, etc.)
  via execd's code interpreter — with optional stateful context to share variables
  across calls. Previously only shell commands (`exec()`) were available in the builder.

  `exec()` now captures the command exit code from the SSE stream and sets
  `exitCode` on workflow state after each step. This makes `when({ field: "exitCode" })`
  predicates actually useful for branching on command success or failure.

  `CodeContext` is now exported from the `drej` package for consumers who want to
  type context options explicitly.

- Updated dependencies [b04f8eb]
  - @drej/opensandbox@0.1.2

## 0.1.1

### Patch Changes

- 0ea4c33: Rename npm scope from `@drej/*` to `@drej/*` and add TSDoc to all public API surfaces.

  - All workspace packages now published under `@drej/*` (e.g. `@drej/sqlite`, `@drej/postgres`)
  - `DrejClient`, `WorkflowBuilder`, `SandboxStepBuilder`, `IStorageAdapter`, `LedgerEvent`, `SandboxOpts` and all their members now have hover documentation visible in VS Code

- Updated dependencies [0ea4c33]
  - @drej/opensandbox@0.1.1

## 0.1.0

### Minor Changes

- 82e77fd: Introduce pluggable storage adapter system.

  - `ILedger` renamed to `IStorageAdapter` with optional `connect()` and `close()` lifecycle methods
  - `DrejClientOptions.adapter` accepts any `IStorageAdapter` implementation; `DrejClient` exposes matching `connect()` and `close()` methods
  - New `@drej/postgres` package: `PostgresAdapter` backed by a user-supplied Postgres connection string; owns its schema and runs migrations on `connect()`

- 5d77498: Bundle SDK, publish workspace packages publicly, and make adapter required.

  - `@drej/core` and `@drej/opensandbox` are now published public packages (previously private workspace-only)
  - `drej` SDK ships a pre-built `dist/` with a bundled ESM JS file and TypeScript declarations; `"main"` now points to `./dist/index.js`
  - `WorkflowDeps.ledger` field renamed to `WorkflowDeps.adapter`
  - `DrejClientOptions.adapter` is now **required** — callers must supply a storage adapter (`@drej/sqlite`, `@drej/postgres`, or a custom `IStorageAdapter`)
  - `MemoryAdapter`, `NdjsonAdapter`, and the `ledgerDir` shorthand have been removed; drej has no built-in storage opinion
  - Root `build` script added: generates declarations for workspace packages then runs tsup for the SDK

### Patch Changes

- Updated dependencies [5d77498]
  - @drej/opensandbox@0.1.0
