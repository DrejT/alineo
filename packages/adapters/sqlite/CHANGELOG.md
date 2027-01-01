# @drej/sqlite

## 0.3.16

### Patch Changes

- Updated dependencies [9e4a577]
  - @alineo-labs/core@0.9.7
  - @alineo-labs/ledger@0.2.14

## 0.3.15

### Patch Changes

- @alineo-labs/core@0.9.6
  - @alineo-labs/ledger@0.2.13

## 0.3.14

### Patch Changes

- @alineo-labs/core@0.9.5
  - @alineo-labs/ledger@0.2.12

## 0.3.13

### Patch Changes

- @alineo-labs/core@0.9.4
  - @alineo-labs/ledger@0.2.11

## 0.3.12

### Patch Changes

- @alineo-labs/core@0.9.3
  - @alineo-labs/ledger@0.2.10

## 0.3.11

### Patch Changes

- @alineo-labs/core@0.9.2
  - @alineo-labs/ledger@0.2.9

## 0.3.10

### Patch Changes

- @alineo-labs/core@0.9.1
  - @alineo-labs/ledger@0.2.8

## 0.3.9

### Patch Changes

- d8bc011: `SQLiteEngineLedger` has `iterateAllRawSync()`, which yields every row one at a time, oldest first, so a replay of a long ledger does not hold it all in memory.

## 0.3.8

### Patch Changes

- Updated dependencies [c4e80b4]
  - @alineo-labs/core@0.9.0

## 0.3.7

### Patch Changes

- @alineo-labs/core@0.8.3
  - @alineo-labs/ledger@0.2.7

## 0.3.6

### Patch Changes

- Updated dependencies [f82d3a5]
  - @alineo-labs/core@0.8.2
  - @alineo-labs/ledger@0.2.6

## 0.3.5

### Patch Changes

- @alineo-labs/core@0.8.1
  - @alineo-labs/ledger@0.2.5

## 0.3.4

### Patch Changes

- Updated dependencies [5dfa8b0]
- Updated dependencies [6f4b7c4]
  - @alineo-labs/core@0.8.0
  - @alineo-labs/ledger@0.2.4

## 0.3.3

### Patch Changes

- @alineo-labs/core@0.7.1
  - @alineo-labs/ledger@0.2.3

## 0.3.2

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
- Updated dependencies [b1de24e]
- Updated dependencies [f2e3fbe]
  - @alineo-labs/core@0.7.0
  - @alineo-labs/ledger@0.2.2

## 0.3.1

### Patch Changes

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

- Updated dependencies [d55be76]
- Updated dependencies [ed0d9e6]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
  - @alineo-labs/core@0.6.0
  - @alineo-labs/ledger@0.2.1

## 0.3.0

### Minor Changes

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

- 6250860: Replace `alineo_events`'s two single-column indexes (`sandbox_id`, `name`) with one composite
  index on `(name, sandbox_id, ts, id)`, matching the shape every hot read actually queries
  (`WHERE name = ? AND sandbox_id = ? ORDER BY ts`) instead of forcing SQLite/Postgres to pick one
  index, filter the rest, and sort separately. `id` is a tie-breaker only — `ts` stays the primary
  sort key, since callers can append entries out of timestamp order.

  `@alineo-labs/sqlite`'s table definition also drops `AUTOINCREMENT` from `alineo_events.id` —
  an append-only log doesn't need SQLite's no-rowid-reuse guarantee, and `AUTOINCREMENT` pays for
  it with an extra `sqlite_sequence` write on every insert. Only affects freshly-created
  databases; an existing one keeps its current `id` column as-is (SQLite can't retroactively
  strip `AUTOINCREMENT` from a table that already has it, and it's a minor insert-cost
  difference, not a correctness one).

  The old indexes are dropped on `connect()` for an already-existing database of either backend,
  not just skipped on a new one.

- 7fb0241: `SQLiteAdapter` now sets `PRAGMA synchronous = FULL` explicitly alongside WAL. Bun's bundled
  SQLite already defaults to `FULL`, so nothing changes there — but the setting was inherited from
  whichever SQLite build loaded the file, and under WAL a `NORMAL` default can drop the most recent
  commits on power loss. `resume()` replays from this ledger, so a lost commit is a lost step.
- Updated dependencies [daac497]
- Updated dependencies [79b74cc]
- Updated dependencies [c2a9c22]
- Updated dependencies [e604a70]
- Updated dependencies [5f9c089]
- Updated dependencies [c9c8f2f]
- Updated dependencies [8734d5f]
  - @alineo-labs/core@0.5.0
  - @alineo-labs/ledger@0.2.0

## 0.2.3

### Patch Changes

- Updated dependencies [7f0d5c2]
  - @alineo-labs/core@0.4.2

## 0.2.2

### Patch Changes

- Updated dependencies [68a30c2]
  - @alineo-labs/core@0.4.1

## 0.2.1

### Patch Changes

- Updated dependencies [87a9c39]
- Updated dependencies [87a9c39]
- Updated dependencies [c4e64df]
  - @alineo-labs/core@0.4.0

## 0.2.0

### Minor Changes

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
- Updated dependencies [223390e]
- Updated dependencies [84b7862]
  - @alineo-labs/core@0.3.0

## 0.1.3

### Patch Changes

- Updated dependencies [d628de4]
  - @alineo-labs/core@0.2.0

## 0.1.2

### Patch Changes

- 0163e7c: Fix a race in `SQLiteAdapter`'s constructor where `mkdirSync` on an already-existing parent
  directory (e.g. two adapters opened concurrently against the same DB dir) threw `EEXIST`
  instead of being treated as a no-op.

## 0.1.1

### Patch Changes

- 3649a55: `SQLiteAdapter`'s constructor now creates missing parent directories before opening the
  database file. `bun:sqlite`'s `create: true` only creates the db _file_, not its containing
  directory, so the common `new SQLiteAdapter("./.alineo/ledger.db")` pattern threw
  `SQLITE_CANTOPEN` on a fresh checkout unless `.alineo/` already happened to exist -- hit this
  independently on three separate examples (`pi-agent`, `sandbox-extensions`,
  `rlm-repo-fanout`) that all use exactly this pattern.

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

- bd95393: Remove `private: true` from the 10 publishable packages so they can actually be published to
  npm. No functional or API changes — this is the last step of npm-publish readiness (repository
  URLs, `publishConfig`, and `bin`/`repository` fields were already correct).
- acc51e3: Update package.json repository fields to the renamed GitHub repo (DrejT/drej -> DrejT/alineo). No behavior change.
- Updated dependencies [a9564e1]
- Updated dependencies [b03ae19]
- Updated dependencies [7acdf32]
- Updated dependencies [bd95393]
- Updated dependencies [2a61e0c]
- Updated dependencies [637b678]
- Updated dependencies [acc51e3]
  - @alineo-labs/core@1.0.0

## 0.3.8

### Patch Changes

- Updated dependencies [cc5059a]
  - @drej/core@0.6.3

## 0.3.7

### Patch Changes

- Updated dependencies [5a01e36]
  - @drej/core@0.6.2

## 0.3.6

### Patch Changes

- Updated dependencies [e343eab]
  - @drej/core@0.6.1

## 0.3.5

### Patch Changes

- Updated dependencies [fa18120]
  - @drej/core@0.6.0

## 0.3.4

### Patch Changes

- a4856f1: Fix every published package that depends on a sibling workspace package shipping a literal `"workspace:*"` version string instead of a real semver range.

  `changeset publish` always shells out to plain `npm publish`, which has no concept of the `workspace:` protocol — unlike `bun publish`/`pnpm publish`, which resolve it automatically. Every currently published version of `drej`, `@drej/agent`, `@drej/workflow`, and `drejx` has `"workspace:*"` in its `dependencies`, which `npm install` cannot resolve at all (`EUNSUPPORTEDPROTOCOL`). Installing any of these packages from npm fails outright.

  Added `scripts/resolve-workspace-protocol.ts`, run in CI immediately before `npm publish`, which rewrites every `workspace:*`/`workspace:^`/`workspace:~` dependency range to the corresponding package's already-resolved version before the tarball is packed.

- Updated dependencies [a4856f1]
  - @drej/core@0.5.3

## 0.3.3

### Patch Changes

- a91651c: Fix npm publish failures and a broken `drejx` CLI build:

  - Add the missing `repository` field to every published package's `package.json`. Without it, npm rejects publishes with `provenance: true` enabled (added previously) — every package failed to publish with a 422 "Error verifying sigstore provenance bundle" (see the last "Version Packages" release run).
  - Add `packages/cli` to the root `build` script. It was never built by CI before publish, so every previously-published `drejx` version (up to and including 0.2.1 on npm) shipped with no `dist/` folder at all — the CLI has never actually worked when installed from npm.
  - Remove a duplicate shebang in `packages/cli/tsdown.config.ts`'s `banner` config (the source file already has its own `#!/usr/bin/env bun`), which produced a syntactically broken `dist/index.mjs` whenever the package _was_ built manually.
  - Add `packages/agent` and `packages/cli` to the root `typecheck` script — both were previously only checked ad hoc.

- Updated dependencies [a91651c]
  - @drej/core@0.5.2

## 0.3.2

### Patch Changes

- 34cfa8b: Add the missing `license` field (Apache-2.0) to every published package's `package.json`, matching the repo's root `LICENSE` file.
- 3f362d1: Enable npm provenance for published packages.
- Updated dependencies [34cfa8b]
- Updated dependencies [bca2a6b]
- Updated dependencies [3f362d1]
  - @drej/core@0.5.1

## 0.3.1

### Patch Changes

- a0c1eee: Add README to each published package so npm shows documentation on the package page.
- Updated dependencies [f803858]
- Updated dependencies [c81c77d]
  - @drej/core@0.5.0

## 0.3.0

### Minor Changes

- 5a63143: Add named checkpoints: `sb.listCheckpoints()` returns all checkpoints in creation order with `snapshotId`, `tag`, and `createdAt`. `client.resume(id, { tag })` resumes from a specific named checkpoint instead of the most recent. New exported types: `CheckpointInfo`, `ResumeOptions`. Storage adapters gain `listCheckpoints()`.
- 2ed4de7: Add sandbox environments: define a named environment with a setup recipe, build it once into a snapshot, and spawn cheap isolated sandboxes from it on demand. New API: `client.environment(name, opts)` returns an `Environment` with `.sandbox()`, `.rebuild()`, and `.info()`. `client.environments.list/delete` manage cached records. Storage adapters gain `getEnvironment`, `saveEnvironment`, `deleteEnvironment`, `listEnvironments`.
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

- Updated dependencies [10417e3]
- Updated dependencies [416bc72]
- Updated dependencies [2bbd8dc]
  - @drej/core@0.4.0

## 0.2.0

### Minor Changes

- 2fd33e0: feat: run management API

  Add `RunStatus` enum, `RunDetails` type, and `ListRunsOptions` for filtering. Replace `listRuns()` with `listRunDetails()`, `listAllRunDetails()`, `getRunDetails()`, and `deleteRun()` on both `IStorageAdapter` and `DrejClient`. Add `WorkflowRun.status` property that tracks execution state as events are consumed.

### Patch Changes

- Updated dependencies [22b8a32]
- Updated dependencies [799b6dd]
- Updated dependencies [8d9d8bb]
- Updated dependencies [2fd33e0]
- Updated dependencies [0d94c2a]
  - @drej/core@0.3.0

## 0.1.2

### Patch Changes

- Updated dependencies [4c0ad93]
- Updated dependencies [b04f8eb]
- Updated dependencies [a971b7b]
- Updated dependencies [ce173be]
- Updated dependencies [86c2dde]
- Updated dependencies [82094ae]
  - @drej/core@0.2.0

## 0.1.1

### Patch Changes

- 0ea4c33: Rename npm scope from `@drej/*` to `@drej/*` and add TSDoc to all public API surfaces.

  - All workspace packages now published under `@drej/*` (e.g. `@drej/sqlite`, `@drej/postgres`)
  - `DrejClient`, `WorkflowBuilder`, `SandboxStepBuilder`, `IStorageAdapter`, `LedgerEvent`, `SandboxOpts` and all their members now have hover documentation visible in VS Code

- Updated dependencies [0ea4c33]
  - @drej/core@0.1.1

## 0.1.0

### Minor Changes

- 5d77498: Introduce `@drej/sqlite` storage adapter.

  `SQLiteAdapter` implements `IStorageAdapter` via Bun's built-in `bun:sqlite` — zero extra dependencies and no infrastructure required. Data persists across restarts, making it suitable for local development and single-process production workloads.

  ```ts
  import { DrejClient } from "drej";
  import { SQLiteAdapter } from "@drej/sqlite";

  const client = new DrejClient({
    baseUrl: "http://localhost:8080",
    adapter: new SQLiteAdapter("./drej.db"),
  });
  await client.connect();
  ```

  WAL mode is enabled on `connect()` for safe concurrent reads alongside ongoing writes.

### Patch Changes

- Updated dependencies [82e77fd]
- Updated dependencies [5d77498]
  - @drej/core@0.1.0
