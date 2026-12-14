---
"alineo": minor
"@alineo-labs/schema": minor
---

A spawned agent can tighten its parent's permissions, never loosen them. On spawn, the child keeps its own policy and gets an `inherited` chain: its parent's policy, then the parent's own chain. Every tool call gets the strictest answer of all the layers: `deny` over `ask` over `rate_limit` over `allow`. A tool that any layer disables or leaves out of `restrictToTools` is hidden. Whatever `inherited` a child spec brings is replaced from the parent, so an agent that writes its child's spec cannot drop a layer.

This is a behaviour change. Before it, a child's own `permissions` replaced its parent's. Spawning a child that sets its own permissions under a parent that has some now logs a warning that explains the change. New exports: `narrowPermissions(parent, child)`, and `Alineo.permissions`. The Pi gate, the Claude Code bridge and the Codex bridge all apply the layers.
