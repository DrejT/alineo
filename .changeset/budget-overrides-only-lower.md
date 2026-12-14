---
"alineo": minor
"alineo-cli": patch
---

A spawn budget override can only lower the budget an agent inherited, never raise it. `Alineo.spawn({ spawnDepth, maxAgents })` and `alineo spawn --depth N --max N` used to replace the inherited value outright, so any agent could give itself more children than its parent allowed. With no inherited value the override applies as before. The Pi extension's guidance no longer tells agents to override their budget.
