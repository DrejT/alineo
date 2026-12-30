---
"alineo-cli": minor
"alineo-mcp": minor
"@alineo-labs/schema": minor
"@alineo-labs/errors": minor
---

A task queue for each alineod run, and board posts that agents can rank.

- `alineo task add|list|get|claim|release|complete|fail` inside a sandbox alineod made. A claim is
  exclusive: of two agents that claim one task, one gets it and the other gets `TASK_TAKEN`. An agent
  holds one task at a time, and its task goes back to the queue when it ends.
- `alineo post --kind finding|failed|result|question --ref <post-id>`, and `alineo board search "<words>"`,
  which returns at most 8 posts ranked by relevance and by how often other posts cite them.
- MCP tools `task_add`, `task_list`, `task_get` and `task_release`. `board_list` takes `q` and `kind`.
- New event types `task.added`, `task.claimed`, `task.released`, `task.completed` and `task.failed`,
  and `kind` and `refs` on `board.posted`.
- `GET /runs/:runId` returns `usage`: the model cost and tokens of the run's agents.
