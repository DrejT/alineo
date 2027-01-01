---
"@alineo-labs/schema": patch
---

Add `HealthResponse`, the shape of alineod's `GET /health`: `{ ok, version, commit }`, where `commit` is the git commit of the alineod image, or `null` when alineod runs from source.
