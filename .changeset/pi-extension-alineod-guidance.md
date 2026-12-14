---
"alineo-cli": patch
---

The alineo Pi extension, in a sandbox alineod made, now suggests only `alineo spawn` (which goes through alineod). It no longer suggests `alineo agents`, `prompt`, `steer` or `stop` there: those call OpenSandbox directly, which a governed sandbox must not do.
