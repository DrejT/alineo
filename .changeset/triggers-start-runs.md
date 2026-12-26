---
"@alineo-labs/schema": minor
"@alineo-labs/errors": minor
"alineo-mcp": minor
---

Triggers: alineod can start a run on a schedule, when a webhook arrives, or when another event is written.

- `@alineo-labs/schema`: the `trigger` subject and the `fire` verb, the `trigger.added`, `removed`, `paused`, `resumed`, `fired`, `queued` and `skipped` events, an optional `triggerId` on `run.started`, and the trigger request and response shapes.
- `@alineo-labs/errors`: `TRIGGER_NOT_FOUND`.
- `alineo-mcp`: `trigger_add`, `trigger_list`, `trigger_get`, `trigger_remove`, `trigger_pause`, `trigger_resume` and `trigger_fire`.
