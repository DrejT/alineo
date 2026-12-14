---
"alineo-cli": minor
---

Inside a sandbox alineod made, `alineo agents`, `alineo prompt`, `alineo steer` and `alineo stop` now go through alineod's agent API and take an agent id, as `alineo spawn` does. Since #417 a sandbox cannot reach OpenSandbox, so these commands no longer worked inside a run. A parent reaches only the agents below it. The Pi extension's guidance lists the four commands.
