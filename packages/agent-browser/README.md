# @alineo-labs/agent-browser

Browser automation capability for `alineo` Pi sessions — a Pi extension wrapping the
[`agent-browser`](https://github.com/vercel-labs/agent-browser) CLI (accessibility-tree
snapshots with stable element refs, annotated screenshots — not coordinate-based targeting)
as five typed tool calls: `browser_open`, `browser_snapshot`, `browser_click`,
`browser_fill`, `browser_screenshot`.

The browser engine is [Obscura](https://github.com/h4ckf0r0day/obscura): a headless browser
written in Rust on V8 that speaks the Chrome DevTools Protocol, so agent-browser drives it with
`--engine obscura` exactly as it drives Chrome. A sandbox gets one ~80 MB binary instead of
Chrome and 30-odd system libraries, and a browser takes ~30 MB instead of 200+.
`browserSetupSteps({ engine: "chrome" })` brings back Chrome.

```bash
bun add @alineo-labs/agent-browser
```

It has three parts:

- **A Pi extension** that gives an agent five browser tools (below).
- **Command builders** for a deterministic workflow that drives the browser with no LLM
  (`browser()`, `saveSession()`, `loadSession()`).
- **Host-side helpers**: `browserSetupSteps()` to install agent-browser and Obscura, and
  `enableBrowserStream()` for a live view.

## Deterministic workflows

`browser()` builds `agent-browser` commands for `@alineo-labs/workflow`'s `sb.exec()`. Every
command passes `--json`, and every argument is shell-quoted. Nothing in the package names a
site: URLs, selectors and the order of steps belong to the caller.

```ts
import { workflow } from "@alineo-labs/workflow";
import { browser, browserOk, browserSetupSteps, saveSession } from "@alineo-labs/agent-browser";

const b = browser();
const { vars } = await workflow(client)
  .sandbox({ image: "node:22-bookworm-slim", resources: { cpu: "2", memory: "2Gi" } }, (sb) => {
    for (const step of browserSetupSteps()) sb.exec(step.run);
    sb.exec(b.open("https://app.example.com/login"));
    sb.exec(b.fill("#username", "me@example.com"));
    sb.exec(b.fill("#password", "APP_PASSWORD")); // placeholder; see sb.setCredential
    sb.exec(b.click("#submit"));
    sb.exec(b.waitForUrl("**/dashboard", { timeoutMs: 15_000 }), {
      as: "login",
      parse: "json",
      strict: false,
    });
    saveSession(sb, "session"); // vars.session: the cookies and storage, as bytes
    sb.exec(b.download("#report", "/tmp/report.xlsx"));
    sb.readFileBytes("/tmp/report.xlsx", "report");
  })
  .result();

browserOk(vars.login); // true when the wait succeeded
```

A later run calls `b.session.load(sb, bytes)` before it opens the site, and skips the login
when a wait on a signed-in page succeeds. (`saveSession`/`loadSession` still work, and are
deprecated in favour of `b.session.save`/`b.session.load`.)

## Pinned environment

`browserEnv()` gives every run the same browser: a fixed user agent, a 1440×900 viewport,
`UTC`, a 30 s action timeout, `--pin-tab`, instant input, and the common analytics and ad hosts
blocked. Override any field. Run `b.setup()` once before the first real page.

There is no `locale`: it is Chrome's `--lang` launch flag, and Obscura refuses custom browser
arguments (`browser({ engine: "obscura", locale })` throws). Obscura's `navigator.language` is
already `en-US`. On Chrome, pass `locale` yourself.

```ts
const b = browser(browserEnv({ timezone: "Asia/Kolkata" }));
for (const c of b.setup()) sb.exec(c);
```

Google's own domains are not blocked by default: that would also block reCAPTCHA.

## Inspect a page without reading its data

`b.inspect()` returns the page's structure as JSON: links, buttons, inputs with their labels,
dialogs, iframes and counts. **Masking is on by default**: a label passes only when every word
in it is in the vocabulary (`DEFAULT_WORDS`, extend with `{ words }`), digits become `#`, ids
and UUIDs become `<id>`, input values, `data-*` and URL query strings are dropped, and table and
grid contents are not read (row counts only).

```ts
sb.exec(b.inspect({ words: ["dropship"] }), { as: "page", parse: "json", strict: false });
const page = parseInspect(vars.page);
```

`{ mask: false }` returns labels, values and full URLs as the page has them. Use it on a public
page or your own app only. Passwords are never returned either way. `inspectOnFailure(sb, b)`
queues a masked inspect after a failed `strict: false` step.

## Call a site's API with the browser's session

Use the browser to log in, then call the site's own API directly. Fewer steps, and no UI to
break. `b.session.dump(path)` writes the session to a file **inside the sandbox**, and
`b.session.request` reads it, so the cookies never leave the sandbox and no browser has to be
running for the call. With stored bytes, `sb.writeFileBytes(path, bytes)` replaces the dump.

```ts
sb.exec(b.session.dump("/tmp/s.json"));
b.session.request(
  sb,
  {
    method: "POST",
    url: "https://app.example.com/api/places",
    session: "/tmp/s.json",
    json: {},
    out: "/tmp/places.json",
  },
  { as: "places" },
);
b.session.request(
  sb,
  {
    method: "POST",
    url: "https://app.example.com/api/report/download",
    session: "/tmp/s.json",
    query: { from: "2026-10-01", to: "2026-10-31" },
    json: { ids: ref("/tmp/places.json", "data[].id") }, // read inside the sandbox
    out: "/tmp/report.xlsx",
    expect: { contentType: /spreadsheetml/, magic: "PK" },
    deleteSession: true,
  },
  { as: "download", strict: false },
);
```

- The request config travels in an env var, not in the command text the ledger records.
- `code: "auth_expired"` means a 401/403, an HTML page where `expect.contentType` wanted
  something else, or a redirect to another site: log in again.
- `ref(file, path)` reads a value from an earlier response inside the sandbox. `pick` returns
  values to the host instead.
- `fromStorage(origin, key)` reads a value from the session's saved localStorage, for example
  an account id the app keeps there after login.
- `url` may contain `{name}` placeholders, filled (URL-encoded) from `params`. `params`,
  `headers`, `query`, `json` and `form` values may all be `ref(...)` or `fromStorage(...)`, so
  ids the sandbox discovers never pass through the host.
- `ref(file, path, { join: "," })` turns an array into one string. Paths take an index too:
  `content.0.id`.
- A ref or placeholder with no value fails with `code: "missing_value"`, before anything is sent.

```ts
b.session.request(sb, {
  method: "POST",
  url: "https://app.example.com/api/users/{userId}/places",
  params: { userId: fromStorage("https://app.example.com", "userId") },
  json: {},
  out: "/tmp/places.json",
});
b.session.request(sb, {
  method: "POST",
  url: "https://app.example.com/api/report/download",
  headers: { "x-place-id": ref("/tmp/places.json", "content.0.id") },
  form: { placeIds: ref("/tmp/places.json", "content[].id", { join: "," }) },
  out: "/tmp/report.xlsx",
  expect: { magic: "PK" },
});
```

### Find the endpoints once

Record a HAR after login (`--content none`: no response bodies), use the UI once, then
summarize it inside the sandbox. The summary has methods, paths, query names, body keys and
auth-like header names, and no values unless `{ mask: false }`. Delete the HAR after: request
bodies in it can hold real values.

```ts
sb.exec(b.har.start());
/* ...UI steps... */
sb.exec(b.har.stop("/tmp/x.har"));
sb.exec(b.har.summary("/tmp/x.har", { firstParty: ["example.com"] }), { as: "api", parse: "json" });
sb.deleteFile("/tmp/x.har");
```

**Session bytes are a credential.** A cookie for a signed-in account can skip the password and
any one-time code. Encrypt them before you store them. `saveSession` deletes the file from the
sandbox after it reads it.

**`browserSetupSteps()` pins agent-browser** to `AGENT_BROWSER_VERSION` and Obscura to
`OBSCURA_VERSION`, the last releases this package was verified against. Pass
`browserSetupSteps({ version })` to try another agent-browser. The Obscura archive is checked
against `OBSCURA_SHA256` before it is unpacked; moving `OBSCURA_VERSION` means moving the sums
with it. `browserSetupSteps({ stealth: true })` installs Obscura's stealth build (fingerprint
randomization, tracker blocking).

## Obscura

`browserSetupSteps()` installs `obscura` and `obscura-worker` into `/usr/local/bin` and sets
`"engine": "obscura"` in `~/.agent-browser/config.json`. That file is what makes every caller
use Obscura without a flag: the agent's tools, a workflow's `browser()` commands, and the
host's `enableBrowserStream()`. The first command of an agent-browser session launches its
browser, and a session launched on Chrome stays on Chrome, so a flag on some callers only would
not be enough. `browser({ engine })` still overrides it per builder.

What agent-browser refuses with Obscura: `--args` (so no `locale`), `--state` at launch,
profiles, extensions, `--proxy-bypass`, `--ca-cert` and headed mode. `state load` into a running
browser works, so `b.session.load()` does.

What differs, seen live against agent-browser 0.43.0 and Obscura 0.2.7 (2026-11-29):

- `set viewport` applies, but agent-browser loses the reply. `b.setup()` ignores that reply and
  checks the real size with `wait --fn` instead.
- Obscura blocks private and internal addresses (SSRF protection), so a page served from
  `localhost` or the sandbox's own network does not load. `browser({ allowPrivateNetwork: true })`
  sets `OBSCURA_ALLOW_PRIVATE_NETWORK=1` on its commands when that is what you want; it must be
  on the command that launches the browser.
- agent-browser does not screencast Obscura: its live-view stream sends `status` and `url`
  messages, with `"screencasting": false`, but no `frame`. `pollBrowserFrames(sb, send)` takes a
  JPEG screenshot through the same session about once a second and sends it as a `frame`
  message; `relayBrowserStream(stream, viewer, { frames: { sandbox: sb } })` starts and stops it
  from the stream's own `status` (`needsFramePolling()`).
- Obscura's rendering and accessibility tree are its own engine's, not Chromium's: long-tail CSS,
  media and some ARIA names can differ (agent-browser calls this "accessibility, iframe, and
  screenshot fidelity gaps").

**Do not use agent-browser's `--allowed-domains` with sessions.** agent-browser rejects it
together with `--state` and `state load`. Restrict the sandbox with `networkPolicy` instead.

`tests/integration/workflow-browser-session.test.ts` and
`tests/integration/workflow-browser-determinism.test.ts` run these end to end against a local
fixture site: log in, save the session, then download a binary file from a fresh sandbox
without logging in.

---

## How it works

Two parts: `pi-extension/agent-browser.ts` is a Pi extension, not an importable library —
each tool's `execute()` runs `agent-browser <cmd> --json` via `pi.exec()`, which shells out
**locally, inside whatever sandbox this Pi session's own bridge process is already running
in** — not through `@alineo-labs/core`'s `SandboxHandle.exec()`. There is no `SandboxHandle` object to inject:
the `agent-browser` CLI's daemon, its authenticated session/profile state, and this
extension's own code all live in the same container already, the same way
`packages/cli/pi-extension/alineo.ts`'s tools shell out to `alineo` locally rather than
reaching back out to a host-side API.

`src/` is the complementary host-side library: `setup.ts`'s `browserSetupSteps()` returns
the `SetupStep[]` a spec splices into its own `setup` array to install Obscura and
`agent-browser` inside the sandbox before the extension above can use them, and
`stream.ts`'s `enableBrowserStream()`/`disableBrowserStream()` give a host-side caller (not
the agent itself) a proxied WebSocket URL to view the sandboxed browser live — going
through `@alineo-labs/core`'s `SandboxHandle.proxy()`, since that one does need a real `SandboxHandle` object.

Install both in the sandbox with `browserSetupSteps()` in a spec's `setup` steps rather than by
hand. With `engine: "chrome"` it also installs Chrome's system libraries itself, because
`agent-browser install --with-deps` runs its own `apt-get` and, next to another one, fails on
the dpkg lock (seen live against OpenSandbox).

The package ships `pi-extension/agent-browser.ts` as source. A spec's `setup` steps can
install the package and copy that file into the sandbox's Pi extensions folder, the way
`alineo.ts` is installed.

### Tools

| Tool                 | Wraps                                                   | Notes                                                                                                                     |
| -------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `browser_open`       | `agent-browser open [url]`                              | No `url` just launches the browser.                                                                                       |
| `browser_snapshot`   | `agent-browser snapshot`                                | Returns refs (`@e1`, ...) for interactive elements. Refs go stale on page change — always re-snapshot before reusing one. |
| `browser_click`      | `agent-browser click <ref>`                             | Takes a ref from the most recent snapshot.                                                                                |
| `browser_fill`       | `agent-browser fill <ref> <text>`                       | Clears and types.                                                                                                         |
| `browser_screenshot` | `agent-browser screenshot <path> [--annotate] [--full]` | Returns the PNG as image content directly in the tool result, in addition to any stdout.                                  |

---

## Known limitations (not handled)

These are deliberately unbuilt, not just deprioritized — there is no fallback behavior for
either case. A task that hits one of these fails like any other unresolvable step, rather
than degrading gracefully.

- **CAPTCHA handling.** Neither text/image CAPTCHAs nor interactive ones (drag-slider,
  click-all-matching-tiles) have any special handling.
- **Verify/first-run UX.** There is no live view of the sandboxed browser during a login or
  first run. The only visibility into what happened is post-hoc — the transcript and
  screenshots already captured in the agent's trace, read after the run completes.

---

## License

Apache 2.0
