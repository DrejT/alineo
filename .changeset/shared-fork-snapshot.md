---
"@alineo-labs/core": patch
"alineo": patch
---

`sb.fork()` and `agent.spawn()` accept `snapshotId`: start the child from a snapshot that
`checkpoint()` of the same sandbox already took, so several children can share one snapshot.
alineod now does this for children that wait for the same parent, which makes a large fan-out much
faster.
