---
"alineo": patch
---

`resume()` and `reattach()` now close every held credential host again (credential removed, egress denied) unless the ledger shows it approved with `allow-always`. Before, a host that was open for one turn when the host process stopped stayed open for good, and forks inherited it.
