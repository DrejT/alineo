---
"alineo": patch
---

A tool call is now held to every rate limit that applies to it, one per policy layer. Before, only the layer with the lowest rate was enforced, so a child could loosen its parent's limit with a rule that had a lower rate over a much longer window.
