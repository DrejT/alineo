---
"alineo": patch
---

`Alineo.reattach()` and `Alineo.resume()` now keep the agent's volumes. Before, a reconnected agent with `checkpoint: true` forked children without copying its `/workspace` to them.
