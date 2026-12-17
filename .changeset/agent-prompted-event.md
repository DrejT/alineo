---
"@alineo-labs/schema": minor
---

New event `agent.prompted`, with the message a turn was started with. alineod now retries a cut-off follow-up prompt with its own text. Before, it sent the prompt the agent was spawned with, and could report success for a task that was never finished.
