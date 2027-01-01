---
"alineo-cli": patch
"alineo-mcp": patch
---

`init` no longer leaves you without alineod when it cannot reach the registry. If it recreates alineod to add a key while offline, it starts the new container from the local image. If there is no local image, it keeps the old container.
