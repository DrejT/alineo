---
"@alineo-labs/schema": patch
---

`TriggerView` has `harness` and `model`: the harness and model id of the spec that the trigger starts. `GET /triggers/:id` and `GET /triggers` return them. The rest of the spec stays hidden, because its `env` can hold literal values.
