# @alineo-labs/memory

## 0.3.15

### Patch Changes

- Updated dependencies [9e4a577]
  - @alineo-labs/core@0.9.7

## 0.3.14

### Patch Changes

- @alineo-labs/core@0.9.6

## 0.3.13

### Patch Changes

- @alineo-labs/core@0.9.5

## 0.3.12

### Patch Changes

- @alineo-labs/core@0.9.4

## 0.3.11

### Patch Changes

- @alineo-labs/core@0.9.3

## 0.3.10

### Patch Changes

- @alineo-labs/core@0.9.2

## 0.3.9

### Patch Changes

- @alineo-labs/core@0.9.1

## 0.3.8

### Patch Changes

- Updated dependencies [c4e80b4]
  - @alineo-labs/core@0.9.0

## 0.3.7

### Patch Changes

- @alineo-labs/core@0.8.3

## 0.3.6

### Patch Changes

- Updated dependencies [f82d3a5]
  - @alineo-labs/core@0.8.2

## 0.3.5

### Patch Changes

- @alineo-labs/core@0.8.1

## 0.3.4

### Patch Changes

- Updated dependencies [5dfa8b0]
- Updated dependencies [6f4b7c4]
  - @alineo-labs/core@0.8.0

## 0.3.3

### Patch Changes

- @alineo-labs/core@0.7.1

## 0.3.2

### Patch Changes

- Updated dependencies [0d6421a]
- Updated dependencies [b1de24e]
- Updated dependencies [f2e3fbe]
  - @alineo-labs/core@0.7.0

## 0.3.1

### Patch Changes

- Updated dependencies [d55be76]
- Updated dependencies [ed0d9e6]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
  - @alineo-labs/core@0.6.0

## 0.3.0

### Minor Changes

- 228d8a6: Add two optional provider capabilities, in the same shape as `isPrunable` / `isBulkRememberable`:

  - `IRecentSemanticMemoryProvider` / `isRecentListable()` — `listRecent(ref, limit)`, the newest
    facts without enumerating the resource's whole set.
  - `IPagedWorkingMemoryProvider` / `isPageable()` — `listPage(ref, { after, limit })`, one page of
    working memory in ascending UTF-8 key order. It returns an ordered list of `[key, value]` pairs
    rather than a record, because a JavaScript object reorders integer-like keys (`"9"` before
    `"10"`) and so would scramble the order a page cursor depends on.

  Neither is required of a provider. A caller that wants a page asks with the guard and falls back to
  `listAll()` / `list()` when the backend can't answer directly, so a backend without the capability
  is slower, never wrong.

### Patch Changes

- Updated dependencies [daac497]
- Updated dependencies [79b74cc]
- Updated dependencies [e604a70]
- Updated dependencies [5f9c089]
- Updated dependencies [c9c8f2f]
- Updated dependencies [8734d5f]
  - @alineo-labs/core@0.5.0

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

- 223390e: Introduce `@alineo-labs/memory`, a provider-agnostic memory layer for alineo agents:

  - `ResourceRef` — a durable `resourceId`/`teamId` scoping identity, deliberately distinct from
    a sandbox session's `sandboxId`, so memory can survive past any one sandbox.
  - `IWorkingMemoryProvider` — required structured per-resource key/value memory, plus an
    `InMemoryWorkingMemoryProvider` reference implementation.
  - `ISemanticMemoryProvider` — optional vector recall, plus an `InMemorySemanticMemoryProvider`
    reference implementation (naive cosine similarity) and a minimal `EmbeddingProvider` shape.
    Omitting a semantic provider is a first-class, typed state: `Memory.remember()`/`recall()`
    throw `MemoryCapabilityError` rather than silently no-op'ing.
  - `episodicRecall()` — a pure function reading episodic memory back out of the existing
    `@alineo-labs/core` ledger via `IStorageAdapter`, reshaped by `resourceId`. No new storage,
    no ledger schema change.
  - `Memory` — the facade tying the three together.

  Real storage backends (Postgres/pgvector, SQLite/sqlite-vec, or similar) are a separate,
  later concern — this package owns memory concepts and scoping only.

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

- 223390e: Close the highest-leverage gaps against feature-parity frameworks (real vector indexing,
  LLM-based compaction, structured working memory, agent-callable tools, automatic pipeline
  orchestration):

  **Real native vector indexing (`@alineo-labs/sqlite-memory`)** — `SQLiteSemanticMemoryProvider`
  now ranks `recall()` using `sqlite-vec`'s native `vec0` virtual table (verified working on
  win32/x64) instead of a JS-level scan, scoped correctly via `vec0`'s partition-key mechanism
  rather than a post-join filter (the naive approach silently drops or misorders results once
  multiple resources share one table — caught and fixed via a regression test). Falls back to
  the previous in-JS cosine scan if the extension fails to load on a given platform; check
  `provider.hasVectorIndex`.

  **LLM-based compaction (`@alineo-labs/memory`)** — `compactSemanticMemory()` accepts a
  `summarize` callback: facts selected for removal are consolidated into fewer, denser
  replacement facts (caller-supplied, no dependency on a concrete model) before the originals
  are dropped, instead of only ever deleting.

  **Automatic compaction** — `Memory`'s new `autoCompact` option runs a compaction check after
  every `remember()` (or every Nth, via `checkEvery`), so the package can own compaction
  scheduling instead of requiring the caller to remember to call it.

  **Context injection pipeline** — `buildContextSnippet(memory, ref, opts)` assembles a
  plain-text block from working memory and (optionally) semantic recall, ready to prepend to a
  prompt.

  **Structured working memory** — `SchemaWorkingMemory<T>` wraps `IWorkingMemoryProvider` with a
  validated, typed profile merged and checked against a caller-supplied schema
  (`{parse(data): T}` — any Zod schema satisfies this with no new dependency).

  **Agent-callable memory tools** — `createMemoryTools(memory, ref)` returns tool definitions
  (name/description/JSON-Schema parameters/executor) in the shape most agent tool-calling
  conventions expect, so a model can decide to persist/retrieve memory mid-conversation. Actual
  registration into a running Pi session is left to the caller — `alineo`'s Pi bridge has no
  tool-registration hook yet.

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

- Updated dependencies [f987d00]
- Updated dependencies [223390e]
- Updated dependencies [84b7862]
  - @alineo-labs/core@0.3.0
