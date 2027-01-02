---
"@alineo-labs/core": patch
"@alineo-labs/sandbox": patch
---

Track sandboxes created by a `Sandbox` client (excluding `connect()`), delete newly created sandboxes when startup fails after `createSandbox()`, coalesce concurrent `close()` calls and ensure `onClose` always runs even if ledger emission fails, and add `client.closeAll()` plus opt-in `closeOnSignal` for best-effort `SIGINT`/`SIGTERM` cleanup in scripts.
