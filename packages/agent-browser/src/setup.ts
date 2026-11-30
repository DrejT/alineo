/** Local copy of `alineo`'s `SetupStep` shape — avoids a cross-package dependency for a
 * trivial shared interface, same call `pack-local-package.ts` already makes. */
export interface SetupStep {
  name: string;
  run: string;
  cwd?: string;
}

const CHROME_APT_PACKAGES =
  "libxcb-shm0 libx11-xcb1 libx11-6 libxcb1 libxext6 libxrandr2 libxcomposite1 libxcursor1 " +
  "libxdamage1 libxfixes3 libxi6 libgtk-3-0 libpangocairo-1.0-0 libpango-1.0-0 libatk1.0-0 " +
  "libcairo-gobject2 libcairo2 libgdk-pixbuf-2.0-0 libxrender1 libasound2 libfreetype6 " +
  "libfontconfig1 libdbus-1-3 libnss3 libnspr4 libatk-bridge2.0-0 libdrm2 libxkbcommon0 " +
  "libatspi2.0-0 libcups2 libxshmfence1 libgbm1 fonts-noto-color-emoji fonts-noto-cjk " +
  "fonts-freefont-ttf";

/**
 * The agent-browser release `browserSetupSteps()` installs by default: the last one verified
 * end to end against an OpenSandbox sandbox (`tests/integration/workflow-browser-session.test.ts`).
 * Move it only after that test passes on the new release. An unpinned install picks up whatever
 * is newest, and a new release has already changed how `install --with-deps` behaves once.
 */
export const AGENT_BROWSER_VERSION = "0.43.0";

/**
 * The Obscura release (https://github.com/h4ckf0r0day/obscura) `browserSetupSteps()` installs
 * for the default `engine: "obscura"`. Move it together with `OBSCURA_SHA256`.
 */
export const OBSCURA_VERSION = "0.2.7";

/**
 * sha256 of each Linux release archive of `OBSCURA_VERSION`, as GitHub reports it for the
 * release asset. The setup step refuses an archive that does not match. Only render-enabled
 * builds are listed: the `-no-render` builds cannot take screenshots or stream a live view.
 */
export const OBSCURA_SHA256: Record<string, string> = {
  "obscura-x86_64-linux.tar.gz": "11b53d27cd743e00e196e216920e7f3f794cf378e3f1792b8d25d3beabaf9cad",
  "obscura-x86_64-linux-stealth.tar.gz":
    "1d6514beacef9fe75671f4bf7a66d3a7bceef9bde39f8156d1ca4a701eb1e216",
  "obscura-aarch64-linux.tar.gz":
    "4ee0aeeb38fa8bb2cb004ba104abe1c79f1bdfd02f51672c694e8234a5ae0e5c",
  "obscura-aarch64-linux-stealth.tar.gz":
    "f51167d7ae98be6c6327d3e7e015e74430e190ea6846589e3c131e10641a52b7",
};

/** Which browser engine agent-browser drives. */
export type BrowserEngine = "obscura" | "chrome";

/** Options for `browserSetupSteps()`. */
export interface BrowserSetupOptions {
  /** agent-browser version to install. Default: `AGENT_BROWSER_VERSION`. */
  version?: string;
  /**
   * Browser engine. Default `"obscura"`: Obscura's Rust/V8 engine (~30 MB per browser, no
   * Chrome, no system libraries), which agent-browser launches itself with `--engine obscura`.
   * `"chrome"` installs Chrome for Testing and its system libraries, as before.
   */
  engine?: BrowserEngine;
  /**
   * Obscura's stealth build: per-session fingerprint randomization and tracker blocking.
   * Only with `engine: "obscura"`. Default `false`.
   */
  stealth?: boolean;
}

/** Where `browserSetupSteps()` puts the Obscura binaries. On `PATH` in every sandbox image. */
export const OBSCURA_INSTALL_DIR = "/usr/local/bin";

/**
 * Downloads `$1` to `$2` with Node's `fetch` (`node:22-bookworm-slim` has no `curl`), then checks
 * its sha256 against `$3`. A shell function body, so the shell quoting stays in one place.
 */
const DOWNLOAD_VERIFIED = [
  "node -e '",
  "const [url, out, want] = process.argv.slice(1);",
  "fetch(url).then(async (r) => {",
  "  if (!r.ok) throw new Error(`download ${url}: HTTP ${r.status}`);",
  "  const buf = Buffer.from(await r.arrayBuffer());",
  '  const got = require("node:crypto").createHash("sha256").update(buf).digest("hex");',
  "  if (got !== want) throw new Error(`sha256 mismatch for ${url}: got ${got}, want ${want}`);",
  '  require("node:fs").writeFileSync(out, buf);',
  "}).catch((e) => { console.error(e.message); process.exit(1); });",
  '\' "$1" "$2" "$3"',
].join("\n");

/**
 * Makes every agent-browser call in the sandbox use Obscura, whoever runs it: the agent's tools,
 * a workflow's `browser()` commands, and the host's `enableBrowserStream()`. The first command of
 * a session launches the browser, and a session started on Chrome would stay on Chrome. Merges
 * into an existing user config instead of replacing it.
 */
const ENGINE_CONFIG = [
  "node -e '",
  'const fs = require("node:fs"), path = require("node:path"), os = require("node:os");',
  'const file = path.join(os.homedir(), ".agent-browser", "config.json");',
  "fs.mkdirSync(path.dirname(file), { recursive: true });",
  "let cfg = {};",
  'try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}',
  'cfg.engine = "obscura";',
  'fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\\n");',
  "'",
].join("\n");

function obscuraStep(version: string, stealth: boolean): SetupStep {
  const suffix = stealth ? "-stealth" : "";
  const sums = (arch: string) => {
    const name = `obscura-${arch}-linux${suffix}.tar.gz`;
    const sum = OBSCURA_SHA256[name];
    if (!sum) throw new Error(`browserSetupSteps: no pinned sha256 for ${name}`);
    return { name, sum };
  };
  const x64 = sums("x86_64");
  const arm = sums("aarch64");
  const base = `https://github.com/h4ckf0r0day/obscura/releases/download/v${OBSCURA_VERSION}`;
  return {
    name: `Install agent-browser@${version} and Obscura ${OBSCURA_VERSION}${stealth ? " (stealth)" : ""} in parallel`,
    run:
      `set -u\n` +
      `npm install -g agent-browser@${version} &\n` +
      `npm_pid=$!\n` +
      `download_verified() {\n${DOWNLOAD_VERIFIED}\n}\n` +
      `case "$(uname -m)" in\n` +
      `  x86_64|amd64) archive=${x64.name}; sum=${x64.sum} ;;\n` +
      `  aarch64|arm64) archive=${arm.name}; sum=${arm.sum} ;;\n` +
      `  *) echo "Obscura has no Linux build for $(uname -m)" >&2; exit 1 ;;\n` +
      `esac\n` +
      `obscura_status=0\n` +
      `{ download_verified "${base}/$archive" /tmp/obscura.tar.gz "$sum" && ` +
      `tar -xzf /tmp/obscura.tar.gz -C ${OBSCURA_INSTALL_DIR} obscura obscura-worker && ` +
      `rm -f /tmp/obscura.tar.gz && obscura --version; } || obscura_status=$?\n` +
      `wait "$npm_pid"; npm_status=$?\n` +
      `if [ "$obscura_status" -ne 0 ] || [ "$npm_status" -ne 0 ]; then\n` +
      `  echo "Obscura install exited $obscura_status, npm install exited $npm_status" >&2\n` +
      `  exit 1\n` +
      `fi\n` +
      ENGINE_CONFIG,
  };
}

/**
 * Setup steps that make agent-browser usable inside a alineo sandbox. Any spec whose agent will
 * use the `browser_*` tools (see `pi-extension/agent-browser.ts`), or any workflow that drives
 * the browser, runs these first — e.g. `setup: [...otherSteps, ...browserSetupSteps()]`.
 *
 * Default (`engine: "obscura"`): one step that installs agent-browser and the Obscura binaries
 * in parallel, verifies the Obscura archive's sha256, then sets `"engine": "obscura"` in
 * `~/.agent-browser/config.json`. No Chrome and no system libraries: Obscura is a single static
 * binary that needs glibc 2.35+ (`node:22` and `node:22-bookworm-slim` both qualify).
 *
 * `engine: "chrome"`: Chrome's system dependencies and agent-browser in parallel, then the
 * Chrome download. `agent-browser install` must not run in parallel with `apt-get`, and must not
 * get `--with-deps`. Current agent-browser runs `apt-get` itself for `--with-deps`, as root with
 * no `sudo`. Next to our own `apt-get`, the two fight for the dpkg lock and one fails with
 * `Could not get lock /var/lib/dpkg/lock-frontend` (seen live, 2026-11-23).
 */
export function browserSetupSteps(opts: BrowserSetupOptions = {}): SetupStep[] {
  const version = opts.version ?? AGENT_BROWSER_VERSION;
  if (!/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version)) {
    throw new Error(`browserSetupSteps: invalid agent-browser version ${JSON.stringify(version)}`);
  }
  // A string, not BrowserEngine: a JavaScript caller can pass anything.
  const engine: string = opts.engine ?? "obscura";
  if (engine === "obscura") return [obscuraStep(version, opts.stealth === true)];
  if (engine !== "chrome") {
    throw new Error(`browserSetupSteps: unknown engine ${JSON.stringify(engine)}`);
  }
  if (opts.stealth) throw new Error('browserSetupSteps: stealth needs engine: "obscura"');
  return [
    {
      name: `Install Chrome's system dependencies and agent-browser@${version} in parallel, then download Chrome`,
      run:
        `(apt-get update && apt-get install -y ${CHROME_APT_PACKAGES}) &\n` +
        `apt_pid=$!\n` +
        `npm install -g agent-browser@${version} &\n` +
        `npm_pid=$!\n` +
        `wait "$apt_pid"; apt_status=$?\n` +
        `wait "$npm_pid"; npm_status=$?\n` +
        `if [ "$apt_status" -ne 0 ] || [ "$npm_status" -ne 0 ]; then\n` +
        `  echo "apt-get exited $apt_status, npm install exited $npm_status" >&2\n` +
        `  exit 1\n` +
        `fi\n` +
        `agent-browser install`,
    },
  ];
}
