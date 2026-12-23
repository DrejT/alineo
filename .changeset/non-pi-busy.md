---
"alineo": minor
---

`agent.isBusy()` says whether a turn is running, on any harness. `getState()` answers this for Pi only. The Claude Code and Codex bridges now report `active` on `/state`, and the Claude Code bridge reports `lastText`, the text of the last assistant message of the newest turn.

alineod follows a turn that it lost the stream of by polling. It polled with `getState()`, so for a Claude Code agent every probe failed, and alineod restarted a healthy bridge about every 7 seconds, which killed the turn. It now polls with `isBusy()`. When it stopped reading the stream early, `getLastAssistantText()` now asks the bridge for the text, so the result of such a turn is not lost.
