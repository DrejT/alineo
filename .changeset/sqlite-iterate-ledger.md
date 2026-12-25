---
"@alineo-labs/sqlite": patch
---

`SQLiteEngineLedger` has `iterateAllRawSync()`, which yields every row one at a time, oldest first, so a replay of a long ledger does not hold it all in memory.
