---
"@alineo-labs/schema": minor
---

New event `agent.policy_narrowed`: alineod records it after `agent.spawned` when the parent's permissions changed the child's, with the child's `requested` and `effective` policy.
