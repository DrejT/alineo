---
"@alineo-labs/schema": minor
"alineo-mcp": minor
"alineo-cli": minor
---

A child can run in its parent's sandbox: `sandbox: "parent"` on `POST /runs/:runId/agents` (`agent_spawn`, `alineo spawn --share-sandbox`), when the run was created with `allowSharedSandbox`. The agents share files, network rules and credentials, and have no isolation from each other. Only for agents whose loop runs in alineod.
