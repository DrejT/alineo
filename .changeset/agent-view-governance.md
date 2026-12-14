---
"@alineo-labs/schema": minor
---

`GET /agents/:agentId` (and every agent in `GET /runs/:runId`) shows what governs the agent: `spawnBudget` and `maxAgentsBudget`, the limits it has left after any clamp, and `permissions`, the policy it runs under with its `inherited` layers. New fields on `AgentView`.
