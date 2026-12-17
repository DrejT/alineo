---
"@alineo-labs/opensandbox": patch
"@alineo-labs/vault": patch
"alineo": patch
---

Requests to a server inside a sandbox no longer follow redirects. An agent could replace that server and redirect `readFile()`, or any other call, to an address only the host can reach, or to another sandbox. Such a call now fails. Session and command ids from the sandbox are also escaped before they are used in a URL.
