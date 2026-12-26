---
"@alineo-labs/schema": minor
"alineo-mcp": minor
---

A per-trigger cost cap.

- `@alineo-labs/schema`: `agent.ended` has an optional `usage` (`costUsd`, `tokens`), the running total of the agent's session as its harness reports it. A trigger policy takes `maxCostUsdPerDay`, a trigger view has `costUsd24h`, and `trigger.skipped` has the reason `cost`.
- `alineo-mcp`: `trigger_add` takes `policy.maxCostUsdPerDay`.
