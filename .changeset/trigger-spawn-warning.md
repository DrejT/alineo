---
"@alineo-labs/schema": minor
---

`CreateTriggerResponse` has an optional `warnings` list. alineod fills it when a trigger's spec has a `spawnDepth` but the daemon has no agent API (`ALINEOD_AGENT_URL`), so its runs could not spawn children.
