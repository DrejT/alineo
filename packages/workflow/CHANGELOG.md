# @drej/workflow

## 0.4.13

### Patch Changes

- Updated dependencies [9e4a577]
  - @alineo-labs/sandbox@0.8.11

## 0.4.12

### Patch Changes

- @alineo-labs/sandbox@0.8.10

## 0.4.11

### Patch Changes

- @alineo-labs/sandbox@0.8.9

## 0.4.10

### Patch Changes

- @alineo-labs/sandbox@0.8.8

## 0.4.9

### Patch Changes

- @alineo-labs/sandbox@0.8.7

## 0.4.8

### Patch Changes

- @alineo-labs/sandbox@0.8.6

## 0.4.7

### Patch Changes

- @alineo-labs/sandbox@0.8.5

## 0.4.6

### Patch Changes

- @alineo-labs/sandbox@0.8.4

## 0.4.5

### Patch Changes

- @alineo-labs/sandbox@0.8.3

## 0.4.4

### Patch Changes

- @alineo-labs/sandbox@0.8.2

## 0.4.3

### Patch Changes

- @alineo-labs/sandbox@0.8.1

## 0.4.2

### Patch Changes

- Updated dependencies [6f4b7c4]
  - @alineo-labs/sandbox@0.8.0

## 0.4.1

### Patch Changes

- @alineo-labs/sandbox@0.7.1

## 0.4.0

### Minor Changes

- 64ef72d: A workflow stage can start from a named environment: `workflow(client).sandbox({ environment: env }, fn)` (and the same in `.parallel()`). The first stage that uses the environment runs its setup and snapshots it, and later stages restore from the snapshot. The stage's own `env`, `timeout`, `hooks`, `shell`, `resourceId` and `teamId` apply to its sandbox only.

  `workflow(client, { startAttempts })` replaces a stage's sandbox whose exec daemon never becomes ready (`EXEC_NOT_READY`), up to `startAttempts` sandboxes. The default is 1, which keeps the old behavior: no readiness check and no retry.

  `EnvironmentSandboxOptions` gains `timeout`, the lifetime in seconds of a sandbox spawned from an environment.

### Patch Changes

- Updated dependencies [0d6421a]
- Updated dependencies [b1de24e]
- Updated dependencies [64ef72d]
  - @alineo-labs/sandbox@0.7.0

## 0.3.0

### Minor Changes

- 796d3b6: Hand a workflow's browser to a person for one step.

  - `@alineo-labs/workflow`: `sb.host(name, fn)` runs a step on the host with the live sandbox
    and the `vars` so far, between queued ops. `SandboxLike` now includes `proxy`. `HostStep` and
    `SandboxLike` are exported.
  - `@alineo-labs/agent-browser`: `handover(sb, b, { until, timeoutMs, onLive, onEnd })` starts
    the live view, waits until the page reaches a URL, selector, text or JavaScript condition, then stops the
    view. `b.waitForFn(expression)` waits for a JavaScript condition (`wait --fn`).
    `relayBrowserStream(stream, viewer)` relays the live view to a person's tab: it keeps the
    proxy headers on the server and passes only frame/status/url messages and input messages.
    `enableBrowserStream` and `disableBrowserStream` take a `session` option and need only
    `exec` and `proxy` from the sandbox.

## 0.2.0

### Minor Changes

- 93879a4: Add `readFileBytes`/`writeFileBytes`, `setCredential`, `patchEgress`/`deleteEgress`, per-command output capture (`exec(cmd, { as, parse })`), and step events (`workflow(client, { onEvent })`). Events never carry command text, file contents or credential values.

## 0.1.8

### Patch Changes

- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [ed0d9e6]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
  - @alineo-labs/sandbox@0.6.0

## 0.1.7

### Patch Changes

- Updated dependencies [c9c8f2f]
  - @alineo-labs/sandbox@0.5.0

## 0.1.6

### Patch Changes

- @alineo-labs/sandbox@0.4.3

## 0.1.5

### Patch Changes

- Updated dependencies [5ff090b]
  - @alineo-labs/sandbox@0.4.2

## 0.1.4

### Patch Changes

- 68a30c2: Narrow a few parameter types to the `SandboxHandle` / `Alineo` members they actually use, so
  callers (and tests) can pass a structural stand-in instead of a cast: `PiAdapter`'s
  `install`/`configure`/`startBridge` take `PiSandbox`, `EgressApprovalGate.bind()` takes
  `EgressApprovalSandbox`, the Flue `alineo()` factory takes `AlineoSandbox`, `flushOps()` takes
  `SandboxLike`, and `collectReply()` takes `Pick<Alineo, "prompt">`. Every existing call site still
  type-checks; there is no runtime change.
- @alineo-labs/sandbox@0.4.1

## 0.1.3

### Patch Changes

- Updated dependencies [87a9c39]
- Updated dependencies [87a9c39]
  - @alineo-labs/sandbox@0.4.0

## 0.1.2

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
  - @alineo-labs/sandbox@0.3.0

## 0.1.1

### Patch Changes

- d628de4: Internal dependency update only, no behavior change: now depends on `@alineo-labs/sandbox`
  instead of `alineo` for the `Sandbox`/`ExecOptions`/`ExecCodeOptions`/`ExecResult` types
  `SandboxBuilder` is built on, per the naming inversion in
  [#182](https://github.com/DrejT/alineo/issues/182). `SandboxBuilder`'s own public API is
  unchanged.
- Updated dependencies [d628de4]
  - @alineo-labs/sandbox@0.2.0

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

- bd95393: Remove `private: true` from the 10 publishable packages so they can actually be published to
  npm. No functional or API changes — this is the last step of npm-publish readiness (repository
  URLs, `publishConfig`, and `bin`/`repository` fields were already correct).
- acc51e3: Update package.json repository fields to the renamed GitHub repo (DrejT/drej -> DrejT/alineo). No behavior change.
- Updated dependencies [bd95393]
- Updated dependencies [2a61e0c]
- Updated dependencies [637b678]
- Updated dependencies [acc51e3]
  - alineo@1.0.0

## 1.1.9

### Patch Changes

- Updated dependencies [cc5059a]
  - drej@0.10.4

## 1.1.8

### Patch Changes

- Updated dependencies [5a01e36]
  - drej@0.10.3

## 1.1.7

### Patch Changes

- drej@0.10.2

## 1.1.6

### Patch Changes

- Updated dependencies [dd89d67]
  - drej@0.10.1

## 1.1.5

### Patch Changes

- Updated dependencies [13b826b]
- Updated dependencies [fa18120]
  - drej@0.10.0

## 1.1.4

### Patch Changes

- a4856f1: Fix every published package that depends on a sibling workspace package shipping a literal `"workspace:*"` version string instead of a real semver range.

  `changeset publish` always shells out to plain `npm publish`, which has no concept of the `workspace:` protocol — unlike `bun publish`/`pnpm publish`, which resolve it automatically. Every currently published version of `drej`, `@drej/agent`, `@drej/workflow`, and `drejx` has `"workspace:*"` in its `dependencies`, which `npm install` cannot resolve at all (`EUNSUPPORTEDPROTOCOL`). Installing any of these packages from npm fails outright.

  Added `scripts/resolve-workspace-protocol.ts`, run in CI immediately before `npm publish`, which rewrites every `workspace:*`/`workspace:^`/`workspace:~` dependency range to the corresponding package's already-resolved version before the tarball is packed.

- Updated dependencies [a4856f1]
  - drej@0.9.3

## 1.1.3

### Patch Changes

- a91651c: Fix npm publish failures and a broken `drejx` CLI build:

  - Add the missing `repository` field to every published package's `package.json`. Without it, npm rejects publishes with `provenance: true` enabled (added previously) — every package failed to publish with a 422 "Error verifying sigstore provenance bundle" (see the last "Version Packages" release run).
  - Add `packages/cli` to the root `build` script. It was never built by CI before publish, so every previously-published `drejx` version (up to and including 0.2.1 on npm) shipped with no `dist/` folder at all — the CLI has never actually worked when installed from npm.
  - Remove a duplicate shebang in `packages/cli/tsdown.config.ts`'s `banner` config (the source file already has its own `#!/usr/bin/env bun`), which produced a syntactically broken `dist/index.mjs` whenever the package _was_ built manually.
  - Add `packages/agent` and `packages/cli` to the root `typecheck` script — both were previously only checked ad hoc.

- Updated dependencies [a91651c]
  - drej@0.9.2

## 1.1.2

### Patch Changes

- 34cfa8b: Add the missing `license` field (Apache-2.0) to every published package's `package.json`, matching the repo's root `LICENSE` file.
- bca2a6b: Fix JSDoc comments that no longer matched the code they document (stale `DrejClient` references, incorrect claims about `DrejError`, `watchMetrics()`, `resume()`, `exec()` ledger logging, `CommandError`, `computeSetupHash`, `bash()` streaming, and the `when()` predicate context), and flag two fields (`AgentSpec.cliVersion`, `.metadata`, `.registryDependencies`) and one known concurrency limitation (`FlushContext` under `forEach({ concurrency > 1 })`) that are currently no-ops/buggy rather than doing what they were documented to do. No behavior changes — doc-only.
- 3f362d1: Enable npm provenance for published packages.
- Updated dependencies [34cfa8b]
- Updated dependencies [bca2a6b]
- Updated dependencies [3f362d1]
  - drej@0.9.1

## 1.1.1

### Patch Changes

- a0c1eee: Add README to each published package so npm shows documentation on the package page.
- Updated dependencies [a0c1eee]
- Updated dependencies [f803858]
- Updated dependencies [c81c77d]
  - drej@0.9.0

## 1.1.0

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
