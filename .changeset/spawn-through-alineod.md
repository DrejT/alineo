---
"alineo-cli": minor
"alineo-mcp": minor
---

Inside a sandbox that alineod created, `alineo spawn` and `alineo start` create the new agent through alineod instead of calling OpenSandbox directly. alineod writes a run-scoped `ALINEO_AGENT_TOKEN` and `ALINEOD_AGENT_URL` into every agent. The CLI sends the child spec to alineod's agent API with that token. alineod takes the parent from the token, clamps budgets to the parent's, counts the child against every ancestor's `maxAgents`, and records it in the run's tree, where `run_get` and the event stream show it. Inside an alineod run, `alineo start` creates a child of the current agent and no longer creates an unbounded new root. Without the two env vars, both commands keep the direct path.

`alineo init` publishes the agent API on port 4601 and sets `ALINEOD_AGENT_URL` to the Docker bridge gateway. Every request on that port needs an agent token. A token reaches only its own agent's subtree, and a child spec may read only the `${NAME}` env values its parent's spec reads.
