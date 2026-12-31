---
"alineo-cli": minor
"@alineo-labs/schema": minor
---

`alineo init` now sets up a first agent when it runs in a terminal. It asks which harness (Pi, Claude Code or Codex) and which model provider to use, asks for the key when it is not in the environment, and saves the key to `~/.config/alineo/credentials` with mode 0600 (the file never exists with wider permissions). For Pi, "Other provider" lists the providers that Pi 1.12.0 reads a key for, and the Pi agents that `init` writes pin that version. Then it adds the agent spec to the new `agents` map of `alineo.config.json` under its name, makes it the new `defaultAgent`, and offers to send a first prompt. `alineo start --prompt "..."` with no spec path starts the default agent, and `alineo prompt` finds it again. Flags (`--harness`, `--provider`, `--model`, `--name`) answer the questions without a terminal, and `--no-agent` skips the setup. Every command reads the saved keys, and `init` now also forwards `CLAUDE_CODE_OAUTH_TOKEN` and `CODEX_API_KEY` to alineod, and warns when alineod was created without the agent's key. `alineo start --prompt <msg>` no longer reads the prompt as the spec path.
