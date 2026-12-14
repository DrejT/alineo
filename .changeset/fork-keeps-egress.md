---
"@alineo-labs/core": minor
"@alineo-labs/sandbox": minor
---

`sb.fork()` boots the child with its parent's egress policy as it stands at the fork: the boot `networkPolicy` plus every live `sb.egress.patch()`/`.delete()`. A fork used to get an allow-all policy, or none at all, so a child could reach a host its parent was denied. New export `effectiveNetworkPolicy(entries)` rebuilds that policy from a sandbox's ledger. `Sandbox.resume()` now uses it too, with no change in behaviour.
