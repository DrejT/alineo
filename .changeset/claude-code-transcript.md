---
"alineo": patch
---

A completed turn on the `claude-code` harness now carries its messages in `agent_end`, in the shape of Pi's: the user prompt, each assistant message with its text and tool calls, and each tool result. `transcript_get` showed no turns for a Claude Code agent because this was `[]`. A subagent's own messages stay out of the list.
