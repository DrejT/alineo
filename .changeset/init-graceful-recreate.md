---
"alineo-cli": patch
"alineo-mcp": patch
---

`alineo init` no longer falls back to bridge networking on native Linux. It removed alineod with `docker rm -f`, which kills it without releasing its ledger lease, so the replacement waited up to 15 s before listening, and `init`'s 10 s host-networking probe gave up. Every `init` then flipped OpenSandbox's `eip` and recreated alineod again. `init` now stops a container gracefully before removing it, and waits up to 30 s for alineod.
