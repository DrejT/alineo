---
name: alineo
description: >-
  Use when working with the alineo agent SDK (the `Alineo` class — start/resume/reattach/attach/
  spawn, prompt/bash streaming, session control, permissions, supervision, agent volumes) or
  the alineo CLI (init/add/list/remove/start/prompt/spawn/steer/post/board/agents/stop/logs/volumes/telemetry),
  writing or debugging agent specs for the Pi, Claude Code or Codex harness, working with storage adapters (SQLite/Postgres) an agent
  requires, authoring agent-related examples or integration tests, or diagnosing issues with the
  OpenSandbox server or the alineod swarm daemon `alineo init` also starts (runs, fan-out/gather,
  failure policy, crash recovery, memory, the message board, triggers, the alineo-mcp server). Covers the full local dev
  workflow: server startup, agent lifecycle, spawning child agents, ledger querying, alineod's
  Docker/registry distribution, and Windows-specific gotchas.
metadata:
  version: "2.3"
---

# Alineo Skill Reference

## Product Summary

The bare `alineo` package is the **agent SDK**. It runs a coding agent inside a sandbox container:
[Pi](https://pi.ai), Claude Code or Codex (the agent's **harness**), with a durable SQL audit ledger.
Pi is the most complete of the three. A CLI (`alineo-cli`) wraps common agent operations, and also
starts **alineod**, a separate swarm daemon built on the same SDK (own Docker image, own HTTP API,
own MCP server `alineo-mcp`). See [alineod](rules/alineod.md).

> **New to alineo? Start with the [quickstart](rules/quickstart.md).**
>
> This skill is for people who build **with** alineo. It does not cover the `@alineo-labs/sandbox`
> client SDK or `@alineo-labs/workflow`. Full docs: <https://docs.alineo.tech>. Paths such as
> `packages/...` and `apps/...` are files in <https://github.com/DrejT/alineo>. If this skill and
> the source disagree, the source wins.

---

## Skill Index

This skill is organized into modular files. Depending on what you are doing, read the corresponding file in the `rules/` directory:

- **[Quickstart](rules/quickstart.md)** — install, start the servers, write a spec, run a first agent.
- **[Examples](rules/examples.md)** — permissions, credentials, memory, a swarm over HTTP, spawning from inside an agent.
- **[Error codes](rules/errors.md)** — what each code means and which ones to retry.
- **[Architecture](rules/architecture.md)** — Core concepts: the agent SDK, CLI, storage adapters, the event ledger, and its vocabulary.
- **[Agent SDK](rules/agent-sdk.md)** — `Alineo.start/resume/reattach/attach/spawn`, agent specs, harnesses, streaming, session control, permissions and agent volumes.
- **[alineod](rules/alineod.md)** — the swarm daemon: runs, spawn budgets, fan-out/gather, failure policy, the agent API, access control, the durability contract, memory, triggers, `alineo-mcp`.
- **[Storage Adapters](rules/adapters.md)** — SQLite/Postgres adapter setup an agent's `opts.adapter` requires, and known issues.
- **[CLI Reference](rules/cli.md)** — `alineo-cli` commands and config files.
- **[Development & Testing](rules/development.md)** (for contributors to the alineo repo) — Unit tests, integration tests, building, changesets, and the verification checklist.
- **[Troubleshooting & Resources](rules/troubleshooting.md)** — Common errors, Windows gotchas, and external links.
