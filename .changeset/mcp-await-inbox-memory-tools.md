---
"alineo-mcp": minor
"@alineo-labs/schema": minor
---

`alineo-mcp` exposes the alineod routes it was missing: 17 new tools, 35 in all.

- Waits: `agent_await` (subtree quiescence) and `run_await` (`settled` / `all` / `any` / `quorum`), so a client blocks server-side instead of polling `run_get`.
- Records: `transcript_get`.
- Messaging: `notify_add`, `inbox_list`, `inbox_deliver`.
- Memory: `memory_list`, `memory_get`, `memory_set`, `memory_remove`, `fact_add`, `fact_list`, `compaction_start`.
- Message board: `board_list`, `board_post`, `board_get`.
- Permissions: `permission_answer`. `always` needs `ALINEO_MCP_ALLOW_ALWAYS=1`.
- `agent_spawn` takes `notifyOn`, and `waitFor` as an object (`mode`, `k`, deadline) as well as a list.
- `agent_steer`, `agent_pause`, `agent_resume` and `agent_stop` take an optional `scope: "subtree"`, which returns alineod's per-member result, and an `idempotencyKey`.

`@alineo-labs/schema` adds `set` to `VERBS` for `memory_set` (`PUT /agents/:id/memory/:key`) and `answer` for `permission_answer`.
