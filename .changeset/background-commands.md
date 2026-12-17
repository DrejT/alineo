---
"@alineo-labs/provider": minor
"@alineo-labs/opensandbox": minor
"@alineo-labs/core": minor
"@alineo-labs/sandbox": minor
---

`sb.startCommand()` starts a command that does not depend on your process, and returns its id. Any process that reconnects to the sandbox can follow it with `commandStatus()` and `commandOutput()`, or end it with `stopCommand()`. `ExecChannel` has three new methods for this, which a custom provider must implement. `ExecClient.getCommandStatus()` now returns what OpenSandbox really sends (`running`, `exitCode`, `error`), and `undefined` for an unknown command.
