# CLI Reference (`alineo-cli`)

Run via `bunx alineo-cli <command>` or `alineo <command>` after global install.

| Command                                    | What it does                                                                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `alineo init`                              | Start OpenSandbox **and alineod** in Docker (see [below](#alineod-the-swarm-daemon)), write `alineo.config.json`                                             |
| `alineo agents`                            | List running agent sessions (ledger + live control-plane)                                                                                                    |
| `alineo start <spec> [--prompt <msg>]`     | Start a fresh agent sandbox from a spec file, print its name; with `--prompt`, also send one prompt and print the reply. A direct SDK call from a host shell |
| `alineo prompt <id> <msg>`                 | Resume an agent and send one prompt                                                                                                                          |
| `alineo spawn <parent> <spec>`             | Attach to a live sandbox and spawn a child from its own live filesystem (needs `spawnDepth` > 0 on the parent)                                               |
| `alineo steer <sandbox-id> <msg>`          | Redirect a running session; lands at its next turn boundary, not instantly (not `claude-code`)                                                               |
| `alineo stop <id>`                         | Close a sandbox by ID                                                                                                                                        |
| `alineo logs <name>`                       | Print ledger events for a session                                                                                                                            |
| `alineo post <text>`                       | Post on the run's message board (inside an alineod run only)                                                                                                 |
| `alineo board [--after <id>]`              | Read the board; also `board show <id>`, `board agents` (inside an alineod run only)                                                                          |
| `alineo volumes list\|prune`               | List agent volumes; remove those of closed agents                                                                                                            |
| `alineo add <url>`                         | Fetch and save an agent spec locally                                                                                                                         |
| `alineo list`                              | List saved agent specs                                                                                                                                       |
| `alineo remove <name>`                     | Delete a saved agent spec                                                                                                                                    |
| `alineo telemetry status\|enable\|disable` | Anonymous usage telemetry toggle                                                                                                                             |

Run `alineo --help` for the authoritative list: the help text and the dispatch table are both
generated from `packages/cli/src/commands/registry.ts`. Retired: **alineo fork**, **alineo kill**,
**alineo ps** (never real). Verbs are checked against `@alineo-labs/schema`'s `VERBS` in CI.

`alineo <command> --help` prints that command's usage and runs nothing. alineo-cli 0.8.11 and older
ignore the flag and run the command: there, `alineo init --help` is a real init that recreates the
OpenSandbox and alineod containers. Read this file instead of running it.

**Inside a sandbox that alineod made** (`ALINEOD_AGENT_URL` and `ALINEO_AGENT_TOKEN` set), `spawn`,
`agents`, `prompt`, `steer` and `stop` go through alineod and take an `agentId`, not a sandbox ID.

#### Config files

| File                                | Location                           | Purpose                                                                                                                                                                                            |
| ----------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alineo.config.json`                | Project root (found by walking up) | `serverUrl`, `useServerProxy`, `adapterPath`, `defaults.resources`. Merged lowest-first with `~/.config/alineo/config.json`, then `ALINEO_*` env vars — one source in `@alineo-labs/config-shared` |
| `~/.config/alineo/server.toml`      | Global                             | OpenSandbox server config (written by `alineo init`; sets `eip` and, for egress sidecars, `host_ip = "host.docker.internal"`)                                                                      |
| `~/.config/alineo/opensandbox-data` | Global                             | Bind-mounted snapshot-metadata db, so cached snapshots survive the container being recreated                                                                                                       |

## alineod (the swarm daemon)

`alineo init` pulls `ghcr.io/drejt/alineod:latest` and starts it as a **second**
container (`alineo-alineod`, port 4600) alongside OpenSandbox (`alineo-opensandbox`, port 8080) —
check both with `docker ps`, not just one. On Linux it uses `--network host`, with the operator API
(4600) on loopback. Where host networking does not work (Docker Desktop), it uses a bridge network and
publishes 4600 on `127.0.0.1` and 4601. Port 4601 is the agent API that sandboxes call.

**Model API key**: `init` scans the shell it's run from for any of these Pi-supported provider key
env vars (`packages/cli-shared/src/pi-model-keys.ts`, mirroring pi's own `env-api-keys.ts` — keep
in sync as pi adds providers) and forwards whichever are set into the container:

`ANTHROPIC_API_KEY` / `ANTHROPIC_OAUTH_TOKEN` / `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`,
`AZURE_OPENAI_API_KEY`, `GEMINI_API_KEY`, `NVIDIA_API_KEY`, `DEEPSEEK_API_KEY`, `MISTRAL_API_KEY`,
`GROQ_API_KEY`, `CEREBRAS_API_KEY`, `XAI_API_KEY`, `OPENROUTER_API_KEY`, `AI_GATEWAY_API_KEY`,
`CLOUDFLARE_API_KEY` (+ `CLOUDFLARE_ACCOUNT_ID`/`CLOUDFLARE_GATEWAY_ID`), `RADIUS_API_KEY`,
`OPENCODE_API_KEY`, `QWEN_TOKEN_PLAN_API_KEY`, `QWEN_TOKEN_PLAN_CN_API_KEY`, `MOONSHOT_API_KEY`,
`KIMI_API_KEY`, `ZAI_API_KEY`, `ZAI_CODING_CN_API_KEY`, `MINIMAX_API_KEY`, `MINIMAX_CN_API_KEY`,
`XIAOMI_API_KEY` (+ 3 regional token-plan variants), `ANT_LING_API_KEY`, `HF_TOKEN`,
`FIREWORKS_API_KEY`, `TOGETHER_API_KEY`, `BASETEN_API_KEY`, `COPILOT_GITHUB_TOKEN`.

Not covered (need a mounted credentials file or IAM role chain, not just an env var): Amazon
Bedrock, Google Vertex.

**No key is required to start** — alineod boots fine either way; only a run whose agent spec
references a missing key fails, at spawn time. Docker env is fixed at container creation: to
add/change a key on an already-running daemon, `docker rm -f alineo-alineod` first, then re-run
`init` (or `docker run`) with the new key exported.

**Picking a `model` value**: for Pi, `model: { provider, id }` in an agent spec (or
`setModel(provider, modelId)`) takes Pi's own provider/model IDs, not alineo's — this skill doesn't enumerate them since Pi's
catalog changes independently. Use `agent.getAvailableModels()` (see
[Agent SDK](agent-sdk.md)) to list what's actually available under whichever key you set above,
rather than guessing a model ID string.

**What alineod is, and what it isn't**: a separate HTTP+SSE swarm daemon. From a host shell,
`alineo start`/`spawn`/`prompt`/`steer` call the `Alineo` SDK **directly**, whether or not alineod
runs. No CLI command creates a run — you `curl -X POST localhost:4600/runs -d
'{"spec": ..., "prompt": ...}'`, use a script (`apps/alineod/scripts/demo-swarm.py`), or the MCP
server. Full API + quickstart: `apps/alineod/README.md` and <https://docs.alineo.tech/docs/alineod>. See
[alineod § MCP server](alineod.md#mcp-server-alineo-mcp) and [alineod](alineod.md).
