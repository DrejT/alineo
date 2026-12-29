---
"alineo-cli": minor
---

`alineo init` now sets up a first agent when it runs in a terminal. It asks which harness (Pi, Claude Code or Codex) and which model provider to use, asks for the key when it is not in the environment, and saves the key to `~/.config/alineo/credentials` with mode 0600. Then it writes the agent spec to `agents/` and offers to send a first prompt. Flags (`--harness`, `--provider`, `--model`, `--name`) answer the questions without a terminal, and `--no-agent` skips the setup. Every command reads the saved keys, and `init` now also forwards `CLAUDE_CODE_OAUTH_TOKEN` and `CODEX_API_KEY` to alineod.
