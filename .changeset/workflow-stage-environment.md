---
"@alineo-labs/workflow": minor
"@alineo-labs/sandbox": minor
---

A workflow stage can start from a named environment: `workflow(client).sandbox({ environment: env }, fn)` (and the same in `.parallel()`). The first stage that uses the environment runs its setup and snapshots it, and later stages restore from the snapshot. The stage's own `env`, `timeout`, `hooks`, `shell`, `resourceId` and `teamId` apply to its sandbox only.

`workflow(client, { startAttempts })` replaces a stage's sandbox whose exec daemon never becomes ready (`EXEC_NOT_READY`), up to `startAttempts` sandboxes. The default is 1, which keeps the old behavior: no readiness check and no retry.

`EnvironmentSandboxOptions` gains `timeout`, the lifetime in seconds of a sandbox spawned from an environment.
