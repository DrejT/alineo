---
"alineo": patch
---

Do not count paused time toward the permission approval timeout in the Pi, Claude Code and Codex bridges or the alineod Claude host loop. Alineod suspends permission timers when pausing an agent and resumes them with the remaining time. In the Pi bridge, a client leaving the permission stream now keeps the time left on an existing permission instead of restarting the full timeout.
