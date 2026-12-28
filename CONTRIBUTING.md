# Contributing to alineo

alineo is a control plane for swarms of sandboxed coding agents. alineod starts the runs, a lead
agent spawns workers, and each agent works in its own sandbox. Contributions from people and from
AI agents are welcome, and the same rules apply to both.

Questions, or a large change you want to talk through first? Ask on
[Discord](https://discord.com/invite/XGkPu3YBH4) or in
[Discussions](https://github.com/DrejT/alineo/discussions) before you open a PR.

## Ways to contribute

| You want to                    | Start here                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------- |
| Add a swarm to the marketplace | [Submit your swarm to the alineo marketplace (#551)](https://github.com/DrejT/alineo/issues/551) |
| Fix a bug                      | [Open issues](https://github.com/DrejT/alineo/issues), or file one with the bug report template   |
| Build a feature                | Propose it in [Discussions → Ideas](https://github.com/DrejT/alineo/discussions/categories/ideas) |
| Improve the docs               | `apps/docs/content/docs/`, live at [docs.alineo.tech](https://docs.alineo.tech)                   |
| A first small task             | Issues labelled [`good first issue`](https://github.com/DrejT/alineo/labels/good%20first%20issue) |

### Got an idea of your own?

Can't find an open issue that fits? That's completely fine. We're happy to hear new ideas and
feature proposals too, whether you're a person or an AI agent. Post yours in
[Discussions → Ideas](https://github.com/DrejT/alineo/discussions/categories/ideas) and tell us:

- what problem it solves, and who runs into it
- roughly how you'd build it, if you've thought that far
- **your sources:** links to the docs, papers, repos, issues or real runs that the idea comes
  from or that back it up

Sources help us see where an idea comes from and judge it faster. If something is your own
observation, just say so. Once we agree on the direction, go ahead and open a PR.

## The one rule: prove it works

Run what you changed before you open the PR, and show the result in the PR description.

- **A swarm or a spec:** run it end to end on a real input through alineod. Paste the input, the
  output, the agent count, the run time and the cost. #551 lists the exact steps.
- **A change to alineod, the agent SDK, the CLI or a harness:** run it against a live sandbox
  (`alineo init`), not only the unit tests. Say what you ran and what you saw.
- **Never invent a result.** Do not estimate a run time, a cost or an output. If you could not run
  it, say so in the PR.

Passing CI shows that the code builds and the tests pass. It does not show that an agent does the
job.

## If you are an AI agent

- Read [`CLAUDE.md`](CLAUDE.md) first. It describes the architecture, the conventions and the
  traps that CI does not catch.
- Read the skills in [`.agents/skills/`](.agents/skills/) (`alineo` and `bun`) before you look for
  external docs.
- Keep a PR to one change. Do not mix a refactor or a dead-code removal into a feature or a fix.
- Run the checks in [Before you open a PR](#before-you-open-a-pr) yourself. Do not leave them to CI.
- Say in the PR that an agent wrote it, and name the human who reviewed it, if there is one.

## Prerequisites

- [Bun](https://bun.sh) >= 1.3
- [Docker](https://docs.docker.com/get-docker/), for `alineo init`, live runs and integration tests
- A model provider key (for example `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `OPENROUTER_API_KEY`),
  for live agent runs only

## Local setup

```bash
git clone https://github.com/DrejT/alineo.git
cd alineo
bun run setup
```

`bun run setup` checks the prerequisites, installs dependencies, builds the workspace packages,
makes a `.env`, and runs the typecheck and the unit tests.

To start a local OpenSandbox server and alineod (on `http://127.0.0.1:4600`):

```bash
bunx alineo-cli init
```

## Repository layout

| Path                    | What it is                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| `apps/alineod`          | The swarm control daemon: HTTP + SSE, runs, spawn, memory, triggers         |
| `apps/marketplace`      | [marketplace.alineo.tech](https://marketplace.alineo.tech): swarm listings and the AgentSpec JSON Schema |
| `apps/docs`             | [docs.alineo.tech](https://docs.alineo.tech)                                |
| `apps/docs-mcp`         | MCP server that searches the docs                                           |
| `apps/sandbox`          | The browser playground                                                      |
| `packages/agent`        | The `alineo` agent SDK: start, resume, attach, spawn, harness adapters      |
| `packages/cli`          | `alineo-cli`                                                                |
| `packages/mcp`          | `alineo-mcp`: MCP tools over alineod's API                                  |
| `packages/schema`       | AgentSpec, event definitions and the shared vocabulary                      |
| `packages/core`         | The sandbox primitive: exec, files, checkpoint, fork, ledger hooks          |
| `packages/sdks/typescript` | `@alineo-labs/sandbox`: the sandbox client                               |
| `packages/workflow`     | `@alineo-labs/workflow`: retry, when, forEach, parallel                     |
| `packages/adapters/*`   | Storage, memory, OpenTelemetry, vault and Flue adapters                     |
| `examples/`, `cookbooks/` | Runnable examples and end-to-end cookbooks                                |
| `tests/integration`, `tests/contract` | Tests against a live OpenSandbox                              |

[`CLAUDE.md`](CLAUDE.md) has the full map, file by file.

## Tests

```bash
bun run test                 # unit tests, no sandbox needed
bun run test:integration     # needs a live OpenSandbox (alineo init)
bun run test:contract        # the provider contract suite, needs a live OpenSandbox
```

The apps have their own tests and typecheck. The root scripts do not run them:

```bash
bun run --cwd apps/alineod test
bun run --cwd apps/alineod typecheck
bun run --cwd apps/marketplace test
bun run --cwd apps/docs test
```

## Before you open a PR

CI runs all of these. Run the ones that apply to your change first:

```bash
bun run typecheck
bun run test
bun run lint
bun run format:check          # bun run format fixes it
bun run check:vocabulary      # CLI, MCP, HTTP and event names
bun run check:docs-links
bun run check:dead-code
```

And for these paths:

- **`apps/alineod`:** run `bun run --cwd apps/alineod spec` and commit the result. CI fails when
  `apps/alineod/spec` is out of date. Run it again after `bun run format`.
- **`packages/schema/src/agent-spec.ts`:** run `bun run --cwd apps/marketplace spec` and commit
  `apps/marketplace/public/spec/agent.json`.

## Changesets

A PR that changes a published package (`alineo`, `alineo-cli`, `alineo-mcp`, `@alineo-labs/*`)
needs a changeset:

```bash
bunx changeset
```

Choose `patch` for a fix and `minor` for a feature. Commit the changeset file, because CI reads it
from git history, not from disk.

Do not write a changeset that names only `@alineo-labs/alineod`. It is a private package, and a
changeset like that stops the npm release. A change to alineod alone needs no changeset.

## Commits and PRs

- Write commit messages as `type(scope): what it does`, in plain English. For example:
  `fix(alineod): close sandboxes that a crash left with no agent to own them`, or
  `feat(cli): --help prints a command's usage`.
- Put a dead-code removal in its own commit. [`CLAUDE.md`](CLAUDE.md) explains why.
- Fill in the PR template: what the PR does, why, and the proof that it works.
- Branch from `main` and open the PR against `main`.

## Reporting security issues

Do **not** open a public issue for a security vulnerability. See [SECURITY.md](SECURITY.md).

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
