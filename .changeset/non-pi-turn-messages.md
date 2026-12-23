---
"alineo": minor
---

`agent.getMessages()` works on the Claude Code harness. The bridge keeps the messages of its newest turn, in Pi's shape (the prompt, each assistant message with its tool calls, each tool result, and a last assistant message with `stopReason: "error"` and the `errorMessage` when the turn failed), and serves them on `GET /messages`. `getMessages()` returns that turn only, not the whole session. It still rejects with `CAPABILITY_UNSUPPORTED` on Codex.

alineod reads these when it stopped following a turn's stream. Before, the read failed without a sound for Claude Code, so a turn that ended on a model API error settled as `success` with its partial text, the turn's `agent_end` was missing from the transcript, and its tool calls were never recorded. A notification that could not be steered into a running turn (Claude Code cannot steer) now gets delivered when the turn ends. Before, it stayed pending until something else delivered it, and a run set to close when quiescent stayed open.
