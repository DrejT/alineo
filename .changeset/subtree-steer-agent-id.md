---
"@alineo-labs/alineod": patch
---

A subtree steer now names the id that the parent's CLI accepts. With `ALINEOD_AGENT_URL` set (as `alineo init` sets it), the message told the parent to run `alineo steer <sandboxId>` and `alineo stop <sandboxId>`, which alineod answers with `404 AGENT_NOT_FOUND`. It now says `<agentId>`.
