---
"alineo": patch
---

The Claude Code bridge now holds every tool call to the permission policy in a `PreToolUse` hook, and passes the tools a policy disables as `disallowedTools`. Before, only `canUseTool` enforced the policy, and the Agent SDK approves some calls without asking it (a read in the working directory, a read-only shell command), so `deny`, `ask`, `disabledTools` and `restrictToTools` did not apply to them.
