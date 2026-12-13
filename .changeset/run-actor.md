---
"@alineo-labs/schema": minor
---

alineod records who did what. `authenticate` may return `actor` (an email or user id) alongside `tenantId`. `run.started` records the actor, and `GET /runs` and `GET /runs/:runId` (and so MCP `run_get`) return it. `agent.spawned` records the actor of an operator-API spawn. New route `POST /agents/:agentId/permission` answers a permission request from an agent's gate, which alineod could not do before. The `permission.resolved` event that follows records the actor who answered. New schema: `PermissionBody`. New optional event fields: `run.started.actor`, `agent.spawned.actor`, `permission.resolved.actor`. New field: `actor` on `RunSummary` and `TreeView`.
