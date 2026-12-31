---
"alineo-cli": minor
---

Remove the interactive TUI. Bare `alineo` now prints the help in a terminal too. Use `alineo agents`, `alineo stop`, `alineo logs`, `alineo list` and `alineo start` for what its screens did. `alineo prompt` sends one message per command: there is no interactive chat now. The `@opentui/core` dependency is gone.
