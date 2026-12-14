---
"alineo": patch
---

The `classify` permission action and the `readonly` mode no longer pass a shell command that hides a second command inside a reader: `$(…)`, backticks, `<(…)`, a lone `&`, `&>file`, `find -exec/-execdir/-ok/-delete/-fprint*`, `rg --pre`, and `date -s`. Each of these now falls through to `ask`.
