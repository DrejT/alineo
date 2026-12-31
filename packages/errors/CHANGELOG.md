# @alineo-labs/errors

## 0.5.0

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

## 0.4.0

### Minor Changes

- 21d5591: Triggers: alineod can start a run on a schedule, when a webhook arrives, or when another event is written.

  - `@alineo-labs/schema`: the `trigger` subject and the `fire` verb, the `trigger.added`, `removed`, `paused`, `resumed`, `fired`, `queued` and `skipped` events, an optional `triggerId` on `run.started`, and the trigger request and response shapes.
  - `@alineo-labs/errors`: `TRIGGER_NOT_FOUND`.
  - `alineo-mcp`: `trigger_add`, `trigger_list`, `trigger_get`, `trigger_remove`, `trigger_pause`, `trigger_resume` and `trigger_fire`.

## 0.3.0

### Minor Changes

- 7042452: A message board for the agents of an alineod run. `alineo post` and `alineo board` work inside a sandbox alineod
  made. Adds the `board.posted` event, the `board` subject, the `post` verb, the board's wire schemas and the
  `POST_NOT_FOUND` and `RUN_CLOSED` error codes.

## 0.2.0

### Minor Changes

- 3ca8afc: alineod can now require authentication and keep tenants apart, so anyone can serve alineo's MCP to their own users.

  `@alineo-labs/schema`: the `run.started` event takes an optional `tenantId`, and the wire contract adds `RunSummary` and `ListRunsResponse` for the new `GET /runs`.

  `alineo-mcp`: a new `run_list` tool lists your runs, newest first. The client sends `Authorization: Bearer` from `ALINEOD_API_KEY` when it is set, and `AlineodClient` takes `apiKey` or a per-call `authorization` function. With neither set, nothing changes.

  `alineo-mcp` can now be served to other people. `alineo-mcp --http` serves streamable HTTP in a remote mode: no `init`, no local files in `spec_add` (an inline `spec`, or a public https `url` that is checked against private addresses, redirects and size), specs kept in a `SpecStore`, and the caller's own `Authorization` header forwarded to alineod. A request with no header is refused unless `--allow-anonymous` is set. There is a new `spec_get` tool. `alineo-mcp/server` exports `buildServer`, `createHttpMcp`, `serveHttp`, `MemorySpecStore` and `fetchPublicJson` for a program that serves the MCP itself.

  `@alineo-labs/errors`: two new codes, `LIMIT_EXCEEDED` (429) and `TENANT_SUSPENDED` (403), for alineod's optional per-tenant limits and kill switch.

## 0.1.0

### Minor Changes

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

- d55be76: Give the errors that had no code a code.

  - `AGENT_NOT_FOUND`, `RUN_NOT_FOUND`, `AGENT_NOT_LIVE` and `AGENT_BUSY` are new codes. alineod's
    404 and 409 answers for a missing agent, a missing run, an agent that is not live and an agent
    still finishing a turn now carry them in `code`. Its 400 validation answers carry
    `INVALID_ARGUMENT`, and a disabled memory store (501) carries `CAPABILITY_UNSUPPORTED`. Before,
    only an unhandled error that was already an `AlineoError` had a `code` on the wire.
  - A failure from the execd client (a command or a file call on a sandbox the server no longer
    has, a failed upload or download) is an `OpenSandboxError` with an alineo code and the upstream
    code in `.upstreamCode`. It was a plain `Error` whose message was the raw response body.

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
