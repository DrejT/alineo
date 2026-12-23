---
"alineo": minor
---

A new spec starts from a shared base snapshot of its harness. The harness install is the slowest step of a cold start (about 150 s for Claude Code, 2 to 3 minutes in all), and it is the same for every spec of one harness version. `Alineo.start()` now keeps a snapshot of a bare `node:22` sandbox with only the harness installed, one per harness and version, in the same store as the per-spec snapshots and under the same scope. A spec with no snapshot of its own restores it, then runs only its `packages` and `setup` steps. `rebuild` skips it. A base that cannot be restored is dropped and the harness is installed as before.
