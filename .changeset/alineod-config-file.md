---
"alineo-cli": minor
"alineo-mcp": minor
---

`alineo init` (and `alineo-mcp`'s `init` tool) now mounts `~/.config/alineo/config.json` read-only at `/etc/alineo/config.json` inside the `alineod` container when it exists as a regular file (or a symlink to one), so non-secret settings in its optional `alineod` section apply automatically.
