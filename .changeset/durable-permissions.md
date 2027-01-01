---
"alineo": patch
---

Handle expired and dropped permission requests as individual tool-call denials without failing the entire agent turn. Preserve correct completion, abort, and error outcomes across Pi, Claude, and Codex harnesses.
