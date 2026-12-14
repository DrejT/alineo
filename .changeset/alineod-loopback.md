---
"alineo-cli": minor
"alineo-mcp": minor
---

`alineo init` runs alineod on loopback only: `-p 127.0.0.1:4600:4600` on bridge networking, `ALINEOD_HOSTNAME=127.0.0.1` on host networking. Before, any sandbox on the Docker host could reach alineod at the bridge gateway and start, steer or stop agents without credentials. alineod gains `ALINEOD_HOSTNAME` (default `0.0.0.0`) and logs a warning when it has no auth token and listens on a non-loopback address.
