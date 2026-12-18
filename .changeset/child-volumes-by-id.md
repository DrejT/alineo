---
"alineo": patch
---

`Alineo.reattach()`, `Alineo.resume()` and the restore of a lost sandbox now find a spawned child's volumes by its sandbox id. A child is filed in the ledger under its fork's name, so a lookup by the spec's name missed them, and a reconnected child forked grandchildren without its `/workspace`.
