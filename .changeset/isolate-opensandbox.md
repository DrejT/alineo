---
"alineo-cli": minor
"alineo-mcp": minor
---

`alineo init` keeps OpenSandbox unreachable from sandboxes. OpenSandbox now runs on a private Docker network (`alineo-control`) and publishes its API on `127.0.0.1:8080` only. Before, a sandbox could reach it at the bridge gateway and at its container IP, create sandboxes alineod never counted, and reach other sandboxes through the server proxy. When alineod is not on host networking it joins `alineo-control` and reaches OpenSandbox as `http://alineo-opensandbox:8080` (also OpenSandbox's `eip`). `server.toml` gains `[proxy] resolve_internal = false`, so OpenSandbox's server proxy reaches a sandbox at `host_ip` and its published port, not at a container IP it can no longer reach. Re-running `alineo init` recreates an older OpenSandbox container in this layout; its snapshot data is kept.
