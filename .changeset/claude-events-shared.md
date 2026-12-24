---
"alineo": minor
---

Export `ClaudeTurnMapper` and `ClaudePermissionGate`, the code that turns Claude Agent SDK messages into harness events and holds tool calls for the permission policy. The in-sandbox bridge now uses them, with no change in what it sends. A loop that runs outside the sandbox can use the same code.
