---
"@alineo-labs/alineod": minor
---

alineod refuses to start with no authentication where something other than its host can reach the operator API. Outside a container the default address is now `127.0.0.1`, and a non-loopback address needs `ALINEOD_AUTH_TOKEN` or `ALINEOD_INSECURE=true`. In a container (the image sets `0.0.0.0`), alineod probes its own port from the Docker bridge gateway and `ALINEOD_AGENT_URL`'s host before it serves, and refuses if the port answers there. `alineo init` installs are unaffected. A `docker run -p 4600:4600` with no token is now refused: publish on `127.0.0.1` or set a token.
