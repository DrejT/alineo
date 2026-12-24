---
"alineo": patch
---

A child forked while its parent holds a host approved for one turn no longer keeps that grant. The fork closes the host and removes its credential, and `spawn()` fails if it cannot.
