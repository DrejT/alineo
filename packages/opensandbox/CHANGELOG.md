# @drej/opensandbox

## 0.7.2

### Patch Changes

- Updated dependencies [5db7b43]
  - @alineo-labs/errors@0.5.0

## 0.7.1

### Patch Changes

- Updated dependencies [21d5591]
  - @alineo-labs/errors@0.4.0

## 0.7.0

### Minor Changes

- c4e80b4: `sb.deleteCheckpoint(snapshotId)` deletes a snapshot that `sb.checkpoint()` took. A `SandboxProvider` may implement the new optional `deleteSnapshot`. The OpenSandbox provider does. alineod uses it to delete the snapshot of a fork when the last child that needs it has started.

### Patch Changes

- Updated dependencies [c4e80b4]
  - @alineo-labs/provider@0.4.0

## 0.6.1

### Patch Changes

- Updated dependencies [7042452]
  - @alineo-labs/errors@0.3.0

## 0.6.0

### Minor Changes

- 5dfa8b0: Aborting an `exec()` now stops the command in the sandbox. Before, the interrupt request did not name a command, so OpenSandbox refused it and the command ran to its end. Only the aborted command, with the processes it started, is stopped. Others keep running. `ExecChannel.interruptCommand()` now takes the command's id, and so does `ExecClient.interruptCode()` its context's.
- 6f4b7c4: `sb.startCommand()` starts a command that does not depend on your process, and returns its id. Any process that reconnects to the sandbox can follow it with `commandStatus()` and `commandOutput()`, or end it with `stopCommand()`. `ExecChannel` has three new methods for this, which a custom provider must implement. `ExecClient.getCommandStatus()` now returns what OpenSandbox really sends (`running`, `exitCode`, `error`), and `undefined` for an unknown command.

### Patch Changes

- e09e5c6: Requests to a server inside a sandbox no longer follow redirects. An agent could replace that server and redirect `readFile()`, or any other call, to an address only the host can reach, or to another sandbox. Such a call now fails. Session and command ids from the sandbox are also escaped before they are used in a URL.
- Updated dependencies [5dfa8b0]
- Updated dependencies [6f4b7c4]
  - @alineo-labs/provider@0.3.0

## 0.5.0

### Minor Changes

- f2e3fbe: Support OpenSandbox release-1.3.0.

  - `alineo init` now pins `opensandbox/server`, `opensandbox/execd` and `opensandbox/egress` to `release-1.3.0`. Before, it pulled `opensandbox/server:latest`, so each install could get a different server. An existing install keeps its old images and `server.toml` until you remove the `alineo-opensandbox` container and the `execd_image` and egress `image` lines are updated (or the file is deleted) and you run `alineo init` again.
  - `@alineo-labs/opensandbox`: `CreateSandboxOptions.volumes` mounts a host directory or a `pvc` volume (a Docker named volume or a Kubernetes PVC) into a sandbox. `createSnapshot(sandboxId, { name, mode })` names a snapshot and picks `full` or `rootfsOnly`.
  - `@alineo-labs/opensandbox`: removed `ExecClient.getCommandOutput()`. It called a route that execd does not have, so it always failed.
  - `@alineo-labs/core`: a command stopped by `timeoutMs` reports `killed: true` and `timedOut: true` again on execd `release-1.3.0`, which changed how it reports a timeout.
  - `@alineo-labs/opensandbox`: a sandbox with `credentialProxy` sets `MITM_CA_STABILIZE_WINDOW=2`. execd `release-1.3.0` otherwise waits 15 seconds for the egress CA before it starts (about 3 s to ready before, 18 s after; 7 s with this setting). Set the variable in the sandbox's `env` to use another value.
  - `@alineo-labs/vault`: `credentials.set()` on a new sandbox retries for about 30 seconds, not 4.5, because execd `release-1.3.0` starts later on a sandbox with the credential proxy.
  - On execd `release-1.3.0` an interactive shell (`exec(cmd, { interactive: true })`) has a real terminal type, so its output includes terminal escape sequences (bracketed paste, window title) and the full echo of each typed line.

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

- Updated dependencies [0d6421a]
- Updated dependencies [3ca8afc]
  - @alineo-labs/provider@0.2.0
  - @alineo-labs/errors@0.2.0

## 0.4.0

### Minor Changes

- d55be76: Add `@alineo-labs/provider`: the interface a sandbox provider implements, and the provider-neutral
  types it speaks in. `@alineo-labs/opensandbox` gains `OpenSandboxProvider`, which implements it.

  - `SandboxProvider`: `createSandbox`, `getSandbox`, `listSandboxes`, `deleteSandbox`,
    `pauseSandbox`, `resumeSandbox`, `createSnapshot`, `getSnapshot`, `getEndpoint`, diagnostics,
    `connectExec`, and optionally `connectPty` and `egress`.
  - States are `SandboxState`, a plain string union, not a provider's enum. A state a provider cannot place is
    `provisioning`, never `running`.
  - `connectExec(sandboxId, { signal })` resolves once the sandbox accepts a connection, stops waiting
    when the signal aborts, and rejects with
    `EXEC_NOT_READY`, with the attempt count and the wait in `details`, when it never does.
  - `SandboxProviderDescriptor` declares what a provider can do as plain data.

  Nothing consumes it yet. Core and the SDK move onto it next.

  `CodeLanguage` is one definition now: a const object in `@alineo-labs/provider` (`CodeLanguage.Python`
  and the type `CodeLanguage` both work), re-exported unchanged by `@alineo-labs/opensandbox` and
  `@alineo-labs/sandbox`. It replaces OpenSandbox's enum of the same name.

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

- d55be76: Stop reporting a command that never started as exit 0.

  When execd cannot start a command it sends an `error` event whose `evalue` is a message
  (`fork/exec /usr/bin/bash: argument list too long`), not an exit status. `ExecHandle` read only
  numeric values, so the result stayed at its default exit 0 with no output. It is now exit 126,
  with the message in `stderr`, so strict mode throws `CommandError`.

  The usual cause is size. Linux allows 131,071 bytes in one argument, and `sb.exec()` sends the
  command base64-encoded, so about 98 KB is the most it can carry. `ExecClient.executeCommand()`
  now refuses a longer command before it sends it, with `INVALID_ARGUMENT` and a hint to use
  `writeFile()`.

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

- d55be76: Give the errors that had no code a code.

  - `AGENT_NOT_FOUND`, `RUN_NOT_FOUND`, `AGENT_NOT_LIVE` and `AGENT_BUSY` are new codes. alineod's
    404 and 409 answers for a missing agent, a missing run, an agent that is not live and an agent
    still finishing a turn now carry them in `code`. Its 400 validation answers carry
    `INVALID_ARGUMENT`, and a disabled memory store (501) carries `CAPABILITY_UNSUPPORTED`. Before,
    only an unhandled error that was already an `AlineoError` had a `code` on the wire.
  - A failure from the execd client (a command or a file call on a sandbox the server no longer
    has, a failed upload or download) is an `OpenSandboxError` with an alineo code and the upstream
    code in `.upstreamCode`. It was a plain `Error` whose message was the raw response body.

- d55be76: Restore line endings that `execd` before 1.1.1 dropped from stdout and stderr.

  `execd` v1.0.22 sends one event per line with the newline removed, and `ExecHandle` joined the
  events with `""`, so `echo one; echo two` returned `"onetwo"`. An existing install keeps the
  `execd_image` in its `server.toml`, so changing the pin only reaches new installs.

  `OpenSandboxProvider` now recognises the dropped-ending shape and restores the endings in command
  and session output, before core sees it. Core joins events as they are.

  A stream with two or more ending-less events of one kind and no event of that kind that has an
  ending can only be a server that dropped them, so those events are held until the stream's terminal
  event and released with `\n`. The first event that carries an ending proves the server keeps them:
  nothing is held, and nothing is changed. A lone ending-less event, a trailing fragment, a line split
  across events (`"abc"` then `"def\n"`), and `\r`-terminated progress output are all left alone.
  Each channel learns once: after a stream has proved the server drops endings, later output is
  repaired as it arrives and not held.

  Limit: on a server that drops endings, a final fragment printed on purpose without a newline gets
  one added once the channel has learned. The events alone cannot tell the two apart.

- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
  - @alineo-labs/provider@0.1.0
  - @alineo-labs/errors@0.1.0

## 0.3.2

### Patch Changes

- 8baafa7: `ControlClient.listSandboxes()` now returns every sandbox, not just the first 20. OpenSandbox
  paginates with `page`/`pageSize` and ignores the `limit`/`offset` this client was sending, so every
  listing stopped at the server's default page. The visible symptom: `alineo agents` cross-checks the
  ledger against the live list, so with more than 20 sandboxes running it reported the rest as
  gone. `limit` and `offset` still work — they are applied after every page is fetched.
- b9afb28: `ControlClient.renewExpiration(id, expiresAt)` now sends the new expiry. It used to POST an empty
  body, which OpenSandbox rejects — its `RenewSandboxExpirationRequest` requires an RFC 3339
  `expiresAt` — so the method could never succeed. It takes a `Date` or an ISO string.

  Worth knowing when you reach for it: a sandbox created **without** a `timeout` never expires, so
  there is nothing to renew. The agent SDK creates its sandboxes that way.

## 0.3.1

### Patch Changes

- ab58cce: `OpenSandboxError` now carries a readable message. OpenSandbox answers an error with a JSON body such as `{"code":"DOCKER::SANDBOX_NOT_FOUND","message":"Sandbox sb-1 not found."}`, and the client used to put that raw text in `message`, so it showed up as JSON in logs and error output. `message` is now the sentence followed by the code (`Sandbox sb-1 not found. (DOCKER::SANDBOX_NOT_FOUND)`), the code is on a new `error.code` field, and a body that isn't that shape is used as it was. If you parsed `error.message` as JSON, read `error.code` and `error.status` instead.

## 0.3.0

### Minor Changes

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

## 0.2.0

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
- bd95393: Remove `private: true` from the 10 publishable packages so they can actually be published to
  npm. No functional or API changes — this is the last step of npm-publish readiness (repository
  URLs, `publishConfig`, and `bin`/`repository` fields were already correct).
- acc51e3: Update package.json repository fields to the renamed GitHub repo (DrejT/drej -> DrejT/alineo). No behavior change.

## 0.3.1

### Patch Changes

- cc5059a: Cancel the exec/code SSE stream as soon as the terminal event (`execution_complete` or `error`) arrives instead of reading until the server closes the connection. execd holds the HTTP stream open for a fixed interval after sending its last event, so every `exec()`/`execCode()`/session command was paying that delay on top of the real round trip — this cuts steady-state exec latency from roughly 1 second to tens of milliseconds.

  Also switch the fixed-interval polling in `waitForRunning`, `waitForSnapshot`, and `resolveExecClient` to start fast and back off toward the original interval, instead of sleeping the full interval on every tick regardless of how quickly the real state change lands. Measured against a local OpenSandbox server, this cut checkpoint latency from ~2s to ~300-500ms.

## 0.3.0

### Minor Changes

- fa18120: Add `sb.exec(cmd, { interactive: true })` for live, bidirectional PTY sessions — human-in-the-loop CLI access inside a sandbox. Returns an `InteractiveExecHandle` with `write()`, `resize()`, `signal()`, `close()`, and `attach()` in addition to the usual `stdout()`/`pipe()`/`result()`/`await` surface.

  Every `write()` is logged to the ledger alongside output, so a session still open at the last checkpoint is reconstructed on resume by replaying its recorded stdin for real against the freshly restored filesystem (OpenSandbox snapshots are rootfs-only — the original process is gone after resume, so this is the only way to re-derive shell state like exported vars or `cd`s).

  `@drej/opensandbox` gains a `PtyClient` wrapping execd's `/pty` REST + WebSocket protocol.

### Patch Changes

- b2d7096: Fix `ControlClient.listSandboxes()` and `listSnapshots()` returning the raw `{ items: [...] }` pagination envelope instead of a bare array — the declared return type was `Sandbox[]`/`Snapshot[]` but the methods never unwrapped `.items`, so `result.length` was `undefined` and array methods threw. Neither method had a caller anywhere else in the codebase, so this was previously untested dead code; surfaced by `examples/pi-agent/test-spawn-child.ts`, which uses `listSandboxes()` directly against the live OpenSandbox API.

## 0.2.3

### Patch Changes

- a4856f1: Fix every published package that depends on a sibling workspace package shipping a literal `"workspace:*"` version string instead of a real semver range.

  `changeset publish` always shells out to plain `npm publish`, which has no concept of the `workspace:` protocol — unlike `bun publish`/`pnpm publish`, which resolve it automatically. Every currently published version of `drej`, `@drej/agent`, `@drej/workflow`, and `drejx` has `"workspace:*"` in its `dependencies`, which `npm install` cannot resolve at all (`EUNSUPPORTEDPROTOCOL`). Installing any of these packages from npm fails outright.

  Added `scripts/resolve-workspace-protocol.ts`, run in CI immediately before `npm publish`, which rewrites every `workspace:*`/`workspace:^`/`workspace:~` dependency range to the corresponding package's already-resolved version before the tarball is packed.

## 0.2.2

### Patch Changes

- a91651c: Fix npm publish failures and a broken `drejx` CLI build:

  - Add the missing `repository` field to every published package's `package.json`. Without it, npm rejects publishes with `provenance: true` enabled (added previously) — every package failed to publish with a 422 "Error verifying sigstore provenance bundle" (see the last "Version Packages" release run).
  - Add `packages/cli` to the root `build` script. It was never built by CI before publish, so every previously-published `drejx` version (up to and including 0.2.1 on npm) shipped with no `dist/` folder at all — the CLI has never actually worked when installed from npm.
  - Remove a duplicate shebang in `packages/cli/tsdown.config.ts`'s `banner` config (the source file already has its own `#!/usr/bin/env bun`), which produced a syntactically broken `dist/index.mjs` whenever the package _was_ built manually.
  - Add `packages/agent` and `packages/cli` to the root `typecheck` script — both were previously only checked ad hoc.

## 0.2.1

### Patch Changes

- 34cfa8b: Add the missing `license` field (Apache-2.0) to every published package's `package.json`, matching the repo's root `LICENSE` file.
- 3f362d1: Enable npm provenance for published packages.

## 0.2.0

### Minor Changes

- c81c77d: Sandbox API extensions: `pause()` / `resume()`, `createSession()` / `BashSession` persistent shell sessions, `diagnosticLogs()` / `diagnosticEvents()`, `watchMetrics()` streaming, and `Drej.connect()` for attaching to an already-running container. Agent: `Agent.resume(sandboxId)` to reconnect a new host process to a live agent sandbox (restarts the bridge with `--continue`).

## 0.1.4

### Patch Changes

- 10417e3: feat: add drejx CLI with Docker-based OpenSandbox init and registry support; add useServerProxy option to Drej client

## 0.1.3

### Patch Changes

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

## 0.1.2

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

## 0.1.1

### Patch Changes

- 0ea4c33: Rename npm scope from `@drej/*` to `@drej/*` and add TSDoc to all public API surfaces.

  - All workspace packages now published under `@drej/*` (e.g. `@drej/sqlite`, `@drej/postgres`)
  - `DrejClient`, `WorkflowBuilder`, `SandboxStepBuilder`, `IStorageAdapter`, `LedgerEvent`, `SandboxOpts` and all their members now have hover documentation visible in VS Code

## 0.1.0

### Minor Changes

- 5d77498: Bundle SDK, publish workspace packages publicly, and make adapter required.

  - `@drej/core` and `@drej/opensandbox` are now published public packages (previously private workspace-only)
  - `drej` SDK ships a pre-built `dist/` with a bundled ESM JS file and TypeScript declarations; `"main"` now points to `./dist/index.js`
  - `WorkflowDeps.ledger` field renamed to `WorkflowDeps.adapter`
  - `DrejClientOptions.adapter` is now **required** — callers must supply a storage adapter (`@drej/sqlite`, `@drej/postgres`, or a custom `IStorageAdapter`)
  - `MemoryAdapter`, `NdjsonAdapter`, and the `ledgerDir` shorthand have been removed; drej has no built-in storage opinion
  - Root `build` script added: generates declarations for workspace packages then runs tsup for the SDK
