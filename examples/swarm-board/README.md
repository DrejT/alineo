# Swarms that share work through the task queue and the board

Two versions of marketplace swarms, rewritten so the workers coordinate with each other instead of
working alone:

| File              | Based on                                               | What changes                                                                                         |
| ----------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `pr-review.json`  | `apps/marketplace/public/agents/pr-review-swarm.json`  | The lead puts one task per group of files on the queue. 3 reviewers claim tasks until none is left.  |
| `repo-audit.json` | `apps/marketplace/public/agents/repo-audit-swarm.json` | The lead puts the dependency scan, the secret search and one task per source directory on the queue. |

In both, a worker:

1. claims the next task (`alineo task claim --wait 10`), so no two workers do the same piece,
2. searches the board for `failed` and `finding` posts about it before it starts,
3. posts a `finding` when a peer needs it, and a `failed` post when an approach does not work,
4. completes the task with its findings as the summary, which is posted as a `result`.

The lead merges the completed tasks and the shared findings into one report.

## Run one

These specs need an `alineo-cli` that has `alineo task`. Until that is on npm, rewrite the spec to
install this checkout's CLI:

```bash
bun scripts/local-cli-spec.ts examples/swarm-board/pr-review.json /tmp/pr-review.local.json
```

Then start it like any other spec, for example with the `run_start` MCP tool or `POST /runs`.

## Compare them

`apps/alineod/scripts/swarm-study.ts` runs each arm on the same inputs, one run after another, and
writes one JSON line per run: wall time, model cost and tokens, posts by kind, tasks by state,
tasks claimed more than once, duplicate findings, and the root agent's reply.

```bash
bun apps/alineod/scripts/swarm-study.ts examples/swarm-board/study.json /tmp/study.jsonl
```

`study.json` compares the isolated PR Review swarm with this one. Until `alineo task` is on npm,
point the `board+queue` arm at the spec that `local-cli-spec.ts` wrote. Every run uses real models
and sandboxes, and costs money.
