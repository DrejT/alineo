---
"@alineo-labs/provider": minor
"@alineo-labs/opensandbox": minor
"@alineo-labs/core": patch
---

Aborting an `exec()` now stops the command in the sandbox. Before, the interrupt request did not name a command, so OpenSandbox refused it and the command ran to its end. Only the aborted command, with the processes it started, is stopped. Others keep running. `ExecChannel.interruptCommand()` now takes the command's id, and so does `ExecClient.interruptCode()` its context's.
