---
"alineo": patch
---

A turn on the `claude-code` or `codex` harness now has a result. `getLastAssistantText()` read Pi's RPC only, so alineod settled these turns as a success with an empty result. It now returns the text of the last assistant message that the harness streamed.
