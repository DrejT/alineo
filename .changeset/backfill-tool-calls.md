---
"@alineo-labs/schema": minor
---

`tool.started` and `tool.ended` gain an optional `backfilled` flag. alineod sets it on the tool calls it records from Pi's message history after it stopped reading a quiet stream, which before went unrecorded.
