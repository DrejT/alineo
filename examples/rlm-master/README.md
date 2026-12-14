# rlm-master

A reusable RLM orchestrator master. Unlike `examples/rlm-repo-fanout`, this
isn't tied to any one task: start it as an alineod run with whatever goal you
actually want done.

## Setup

```bash
bunx alineo-cli init   # starts OpenSandbox and alineod in Docker (one-time setup)
```

`alineo init` passes `NVIDIA_API_KEY` from your shell into alineod (or
whichever provider your own copy of `agents/master.json` is configured for),
and starts alineod's agent API, which `alineo spawn` uses from inside the
master's sandbox.

## Run

Start the master as an alineod run, with your goal as its first prompt:

```bash
curl -s localhost:4600/runs -H 'content-type: application/json' \
  -d "$(jq -n --slurpfile spec examples/rlm-master/agents/master.json \
        --arg goal '<your actual goal>' '{spec: $spec[0], prompt: $goal}')"
```

The reply has the `runId` and the master's `rootAgentId`. Wait for its answer
with `curl -s 'localhost:4600/agents/<rootAgentId>/result?wait=300'`, and close
the run with `curl -X DELETE localhost:4600/runs/<runId>`. From an MCP client,
`alineo-mcp`'s `run_start` and `result_get` tools do the same.

The master runs inside alineod, so it is governed: it may nest children two
levels deep (`spawnDepth: 2`) and have at most 10 agents below it in total
(`maxAgents: 10`), counted across every branch. alineod refuses a spawn past
either limit. See
[Governance](https://docs.alineo.tech/docs/alineod/concepts/governance).

The master's sandbox has the alineo Pi extension installed (baked in by a
setup step). Inside an alineod run, the extension injects guidance for
`alineo spawn` only: see `ALINEOD_SPAWN_GUIDANCE` in
`packages/cli/pi-extension/alineo.ts`. The master decides for itself whether
the goal is worth decomposing. Nothing forces it to spawn anything.

## Customizing the master's mindset

The master's system prompt gets an RLM-orchestrator mindset appended
automatically (`ALINEO_RLM_MASTER: "1"` in its `env` — see
`DEFAULT_RLM_MINDSET` in the extension). To use your own wording instead, set
`ALINEO_RLM_SYSTEM_PROMPT` before spawning:

```bash
export ALINEO_RLM_SYSTEM_PROMPT="Your own custom orchestrator instructions..."
```

## What's still a placeholder

- **Context gathering isn't wired up yet.** Per `plans/pi-extension-rlm-flow.md`'s
  open questions, dynamically injecting "spawn an explorer first" guidance
  based on a user-supplied hint (rather than the master figuring it out
  entirely on its own) hasn't been built.
- **Live-verify before trusting this for anything real.** This has not yet
  had the same live-run debugging pass `examples/rlm-repo-fanout` went
  through — treat it as a first cut, not a proven path.
