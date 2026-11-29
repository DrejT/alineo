---
"@alineo-labs/agent-browser": minor
---

Drive the Obscura browser engine instead of Chrome. `browserSetupSteps()` now installs
agent-browser and Obscura 0.2.7 (sha256-checked, x86_64 and aarch64) and sets
`"engine": "obscura"` in `~/.agent-browser/config.json`, so the agent's tools, `browser()`
workflows and `enableBrowserStream()` all use it without a flag. No Chrome and no system
libraries are installed. `browserSetupSteps({ engine: "chrome" })` keeps the old install, and
`{ stealth: true }` picks Obscura's stealth build.

`browser()` gains `engine` and `allowPrivateNetwork` (Obscura refuses private addresses by
default). `browserEnv()` no longer sets `locale`: it is Chrome's `--lang` flag, which Obscura
refuses, and `browser({ engine: "obscura", locale })` throws. `b.setup()` now checks the
viewport with `wait --fn`, because agent-browser loses the reply to `set viewport` on Obscura.

agent-browser does not screencast Obscura, so its live-view stream sends no frames. New
`pollBrowserFrames()` / `needsFramePolling()` / `frameCommand()` send JPEG screenshots as
`frame` messages instead, and `relayBrowserStream(..., { frames: { sandbox } })` does it
automatically.
