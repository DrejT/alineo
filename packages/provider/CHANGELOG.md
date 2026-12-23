# @alineo-labs/provider

## 0.4.0

### Minor Changes

- c4e80b4: `sb.deleteCheckpoint(snapshotId)` deletes a snapshot that `sb.checkpoint()` took. A `SandboxProvider` may implement the new optional `deleteSnapshot`. The OpenSandbox provider does. alineod uses it to delete the snapshot of a fork when the last child that needs it has started.

## 0.3.0

### Minor Changes

- 5dfa8b0: Aborting an `exec()` now stops the command in the sandbox. Before, the interrupt request did not name a command, so OpenSandbox refused it and the command ran to its end. Only the aborted command, with the processes it started, is stopped. Others keep running. `ExecChannel.interruptCommand()` now takes the command's id, and so does `ExecClient.interruptCode()` its context's.
- 6f4b7c4: `sb.startCommand()` starts a command that does not depend on your process, and returns its id. Any process that reconnects to the sandbox can follow it with `commandStatus()` and `commandOutput()`, or end it with `stopCommand()`. `ExecChannel` has three new methods for this, which a custom provider must implement. `ExecClient.getCommandStatus()` now returns what OpenSandbox really sends (`running`, `exitCode`, `error`), and `undefined` for an unknown command.

## 0.2.0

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

## 0.1.0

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

### Patch Changes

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
