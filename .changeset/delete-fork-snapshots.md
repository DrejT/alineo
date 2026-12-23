---
"@alineo-labs/provider": minor
"@alineo-labs/opensandbox": minor
"@alineo-labs/core": minor
---

`sb.deleteCheckpoint(snapshotId)` deletes a snapshot that `sb.checkpoint()` took. A `SandboxProvider` may implement the new optional `deleteSnapshot`. The OpenSandbox provider does. alineod uses it to delete the snapshot of a fork when the last child that needs it has started.
