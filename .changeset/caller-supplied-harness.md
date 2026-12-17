---
"alineo": minor
---

New experimental `harness` option on `Alineo.start()`, `resume()`, `reattach()` and `spawn()`: drive the agent with your own `HarnessAdapter` instead of the one the spec names. A program that runs the agent's loop itself gets a sandbox with the spec's setup, volumes and credential bindings, and no agent process in it. `legacyStream`, `evaluatePolicy` and `normalizePermissions` are exported for writing such a harness.
