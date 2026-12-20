# rlm-repo-fanout

The showcase example for `plans/alineo-rlm-substrate.md`: a master agent clones
a repo, decides how to split a task across it, and spawns child agents with
`alineo spawn` that each work on one slice, starting from the _exact same
checked-out commit_ as the master, not a fresh clone. This is the "shared live
state" fan-out shape (pattern b in the plan).

The master runs as an alineod run, and every child goes through alineod. No
sandbox talks to OpenSandbox directly. So each child counts against the
master's budget (`spawnDepth: 1`), can never get looser permissions than the
master, and is recorded in the run's ledger. See
[Governance](https://docs.alineo.tech/docs/alineod/concepts/governance).

See `RUBRIC.md` for the full gate-by-gate evidence packet against the
[RLM rubric](https://github.com/rawwerks/recursive-coding-agents/blob/main/rlm-rubric/rlm-rubric.md).
The rubric was written when the master called OpenSandbox directly. Its
debugging history describes that older setup.

## Setup

```bash
bunx alineo-cli init   # starts OpenSandbox and alineod in Docker (one-time setup)
```

`alineo init` passes `NVIDIA_API_KEY` from your shell into alineod, and starts
alineod's agent API, which `alineo spawn` uses from inside the master's
sandbox. Set the key before you run it. Master and worker both use NVIDIA
NIM's `nvidia/nemotron-3.5-lightning-30b-a3b`. The models the `RUBRIC.md` "Why
this model" benchmark settled on have since reached end-of-life on the NIM API,
so that benchmark is a record of what was measured, not advice about what to
run today.

Set `ALINEOD_URL` when alineod is not on `http://localhost:4600`.

## Run

```bash
bun examples/rlm-repo-fanout/index.ts
```

## What it does

1. Starts the master (`agents/master.json`) as an alineod run. Its setup steps
   clone this repo, install the `alineo` CLI, add a worker spec, and write
   `TASK.md` (the actual goal, see below).
2. Sends the master one short prompt: "read TASK.md and do it." The goal
   itself lives in a file, not in the prompt string (G2: externalized
   context, not pasted into the root context).
3. The master inspects the repo, decides how many children to spawn and how
   to split the work (G6: left to the model, not scripted), then runs
   `alineo spawn rlm-fanout-master ./agents/worker.json --prompt "<slice>" --json`
   once per slice (G5: code inside the sandbox calling sub-agents over
   constructed slices). `alineo spawn` sees the run-scoped token alineod
   injected and asks alineod for the child. Each child starts from the
   master's exact live filesystem: same commit, same working tree.
4. Each child writes its one file, runs `git diff`, and reports the diff as
   its own final answer (G7: the artifact stays as a file; only the diff
   text, not full repo contents, comes back to the master).
5. The master combines the diffs it collected and reports the patch set as
   its own final answer. It does not apply, commit, or push anything, and
   neither does any child.
6. The script then verifies the run from what alineod recorded, not from the
   model's summary: the children alineod recorded under the master, each
   child's remaining budget (0), and every tool call with its real result,
   replayed from the run's event stream. The master must have run
   `alineo spawn` and must not have written a README or made a commit. Each
   child must have written a README, and the write must have succeeded.

   With `INSPECT_SANDBOXES=1`, it also opens each sandbox before closing the
   run: each child's `repo` is at the master's commit, the master's secret is
   absent from the child's environment, and the child's `ALINEO_SPAWN_DEPTH`
   is 0. That needs a host that can follow OpenSandbox's endpoint URLs, which
   the `alineo init` setup does not give a process on the host (Docker
   Desktop, or `uvx opensandbox-server`, does). Set `OPEN_SANDBOX_SERVER_PROXY=true`
   for Docker Desktop.

## The task

`TASK.md` (baked into the master's sandbox by a setup step — see the file in
this directory for the exact text): find every `examples/*` folder in the
cloned repo missing a `README.md`, and have forked children write the
missing ones, each describing what that example demonstrates based on its
`index.ts`.

This isn't the point of the exercise — it's a task that's cheap, safe (never
touches this actual repository, only sandboxed clones), and naturally
decomposes into an unpredictable number of independent slices, which is
exactly what's needed to observe G6 honestly.

## Cleanup

The script closes the run in a `finally` block, whether the run passed or
failed. alineod then closes the master and every child sandbox.

## Known limitations

- Model-driven runs can still fail on ordinary model noise (a wrong command,
  a child that answers without writing its file). That is expected variance,
  not a structural issue.
