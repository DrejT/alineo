---
"alineo": minor
---

An agent's `env` is no longer kept in its setup snapshot. Before, the first agent started from a spec left its secrets in the snapshot, and every later agent with the same spec name and setup could read them, whoever started it. Setup steps still see the spec's `env`, and so does the agent.

- Snapshots taken by earlier releases are not used again, so the first start of each spec does a full install once. They still hold the old secrets: delete them from OpenSandbox, and rotate keys if agents of different owners shared a spec name.
- New `snapshotScope` option on `Alineo.start()`, `resume()` and `reattach()`: only agents with the same scope share a snapshot. alineod sets it to the run's tenant.
- `agent.sandbox.exec()` no longer has the spec's `env` by accident. Use `. /etc/alineo-env && <command>`.
