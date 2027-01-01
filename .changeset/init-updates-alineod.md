---
"alineo-cli": patch
"alineo-mcp": patch
---

`init` now updates an existing alineod container. It pulls `ghcr.io/drejt/alineod:latest` and recreates the container when its image is older or it lacks a model key that you have now, and the new container keeps the old one's keys. It leaves a running alineod with open runs as it is and says so. Before, `init` reused the container it first created, with the image and keys of that time.

A telemetry opt-out is also kept in `~/.config/alineo/telemetry.json`, so a CLI older than 0.10 still respects it, and an opt-out written there by an older CLI applies to this one.
