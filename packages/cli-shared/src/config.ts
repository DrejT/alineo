import { join } from "path";
import { homedir } from "os";
import { existsSync } from "fs";
import { mkdir } from "fs/promises";
import {
  findProjectConfig,
  loadProjectConfig,
  PROJECT_CONFIG_FILE,
  type ProjectConfig,
} from "@alineo-labs/config-shared";

/**
 * The `alineo.config.json` shape. Defined in `@alineo-labs/config-shared` because this package,
 * `packages/agent` and alineod's Docker entrypoint all read the same file.
 */
export type AlineoConfig = ProjectConfig;

const CONFIG_DIR = ".alineo";

export function configPath(): string {
  return PROJECT_CONFIG_FILE;
}

export function globalConfigPath(): string {
  return join(serverConfigDir(), "config.json");
}

/**
 * Resolve the CLI's configuration.
 *
 * Sources are merged lowest-first — `~/.config/alineo/config.json`, then the nearest
 * `alineo.config.json` (found by walking up from the working directory), then `ALINEO_*`
 * environment variables. Two things changed when this moved onto `@alineo-labs/config-shared`:
 * a project config is now found from a subdirectory rather than only from the exact working
 * directory, and a global config no longer disappears entirely just because a project config
 * exists — the project file overrides key by key.
 *
 * When neither file exists, the global one is bootstrapped so a fresh `bunx alineo-cli` works
 * without an `init` in every directory.
 */
export async function readConfig(): Promise<AlineoConfig> {
  const hasProject = findProjectConfig() !== null;
  const globalPath = globalConfigPath();
  const globalData =
    !hasProject && existsSync(globalPath) ? asObject(await Bun.file(globalPath).json()) : null;
  const onlyTelemetry =
    globalData !== null &&
    Object.keys(globalData).length > 0 &&
    Object.keys(globalData).every((key) => key === "telemetry");

  if (!hasProject && (globalData === null || onlyTelemetry)) {
    const dir = serverConfigDir();
    if (!existsSync(dir)) await mkdir(dir, { recursive: true });
    // Paths point inside the config dir, so a CLI run from anywhere has somewhere to write.
    const bootstrapped = loadProjectConfig({
      discover: false,
      overrides: { adapterPath: join(dir, "ledger.db"), agentsDir: join(dir, "agents") },
    });
    const document = onlyTelemetry
      ? { ...bootstrapped, telemetry: globalData?.telemetry }
      : bootstrapped;
    await Bun.write(globalPath, JSON.stringify(document, null, 2) + "\n");
    return bootstrapped;
  }

  return loadProjectConfig({ globalPath });
}

export async function writeConfig(config: AlineoConfig): Promise<void> {
  if (!existsSync(CONFIG_DIR)) await mkdir(CONFIG_DIR, { recursive: true });
  await Bun.write(configPath(), JSON.stringify(config, null, 2) + "\n");
}

/**
 * Add `spec` to the `agents` map of `alineo.config.json` in the working directory under its
 * `name`, and make it the `defaultAgent`. Every other key stays as the file has it. It reads the
 * file itself, not `readConfig()`, so that values merged in from the global config or the
 * environment are not written into the project file.
 */
export async function saveProjectAgent(
  name: string,
  spec: Record<string, unknown>,
): Promise<string> {
  const path = configPath();
  const base = asObject(existsSync(path) ? await Bun.file(path).json() : {});
  const agents = { ...asObject(base.agents), [name]: spec };
  await Bun.write(path, JSON.stringify({ ...base, agents, defaultAgent: name }, null, 2) + "\n");
  return path;
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function serverConfigDir(): string {
  return join(homedir(), ".config", "alineo");
}

export function serverConfigPath(): string {
  return join(serverConfigDir(), "server.toml");
}

/**
 * Host directory bind-mounted into the OpenSandbox container at `/data` (see `init.ts`),
 * backing the `[store].path` set below. OpenSandbox itself persists
 * snapshot metadata durably (a SQLite db, meant to survive the server process restarting —
 * see opensandbox-group/OpenSandbox's `PersistedSnapshotService`), but that guarantee is
 * only as good as where the db file actually lives: without this mount, it sits in the
 * `alineo-opensandbox` container's own writable layer, so restart is fine but any time the
 * container itself is recreated (host reboot with no restart policy, `docker system prune`,
 * a stray `docker rm`) silently loses every cached snapshot record — every `Alineo.start()`
 * snapshot fast path pays a full cold rebuild next time, indistinguishable from a genuinely
 * changed spec (see issue #20). Bind-mounting this directory makes that data outlive the
 * container's own lifecycle, matching OpenSandbox's own intent.
 */
export function serverDataDir(): string {
  return join(serverConfigDir(), "opensandbox-data");
}

/**
 * The execd image the generated server config pins.
 *
 * `release-1.1.1`, not `v1.0.22`. Two reasons, both measured:
 *
 * - **Newlines.** `v1.0.22` emits one stdout event per line with the newline stripped, so
 *   `ExecResult.stdout` of `echo one; echo two` was `"onetwo"`. From `release-1.1.1` the event
 *   text keeps its newline (`"one\n"`), which is what `ExecHandle` assumes when it joins events.
 *   `tests/contract` fails three exec cases on `v1.0.22` and passes all twenty on `release-1.1.1`.
 * - **Post-completion delay.** `/command` holds the stream open for 1.00 s after
 *   `execution_complete` on `v1.0.22` and 0.20 s from 1.1.1 (opensandbox-group/OpenSandbox#1277).
 *
 * History: v1.0.19 predates cached bwrap-archive support, so every sandbox logged "bwrap archive
 * not cached for linux/amd64 -- isolation will be unavailable" and isolation sessions (and
 * anything that depends on them, e.g. pause()/resume()) hung instead of failing cleanly.
 *
 * `release-1.3.0` (2026-12-06): `tests/contract` passes all twenty-three. One change needed a
 * client fix: a timeout now reports `ename: "CommandTimeout"` and the traceback line
 * `command timed out after 2s: signal: killed`, not a bare `signal: killed` (OpenSandbox
 * 3d437588f). `ExecHandle` reads both forms. The server and egress images use the same tag.
 *
 * Tags are `v1.0.x` up to v1.0.22 and `release-1.x.y` from 1.1.1. Re-run `tests/contract`
 * against a server on the new tag before changing this.
 */
const EXECD_IMAGE = "opensandbox/execd:release-1.3.0";

/**
 * Where the OpenSandbox server, running in its own container, reaches the ports it publishes on
 * the host (`[docker].host_ip`). Without it the server falls back to `127.0.0.1` — its own
 * loopback — so the readiness probe for an egress sidecar gets "connection refused" from a
 * sidecar that is healthy, and every sandbox with a `networkPolicy` fails to start
 * ("Egress sidecar did not become ready within 30s"). `init` adds
 * `--add-host host.docker.internal:host-gateway` to the container so the name resolves on native
 * Linux Docker as well as Docker Desktop.
 */
export const DOCKER_HOST_IP = "host.docker.internal";

/**
 * Adds `host_ip` to an existing `server.toml` that has none, leaving everything else (including
 * hand edits) alone. Returns `null` when nothing needs to change: a `host_ip` is already set, or
 * there is no `[docker]` table to put it in.
 */
export function withDockerHostIp(toml: string): string | null {
  if (/^host_ip\s*=/m.test(toml)) return null;
  if (!/^\[docker\]/m.test(toml)) return null;
  return toml.replace(
    /^\[docker\][^\n]*\n/m,
    (header) => `${header}host_ip = "${DOCKER_HOST_IP}"\n`,
  );
}

/**
 * Makes OpenSandbox's server proxy reach a sandbox at `[docker].host_ip` and the sandbox's
 * published port, instead of the sandbox's container IP (`[proxy].resolve_internal = false`).
 * OpenSandbox runs on a private network (`alineo-control`, see `CONTROL_NETWORK`), away from the
 * default bridge the sandboxes are on, so it cannot reach their container IPs: every proxied
 * request timed out with a 502. Returns `null` when the setting is already there.
 */
export function withProxyResolveExternal(toml: string): string | null {
  if (/^resolve_internal\s*=/m.test(toml)) return null;
  if (/^\[proxy\]/m.test(toml)) {
    return toml.replace(/^\[proxy\][^\n]*\n/m, (header) => `${header}resolve_internal = false\n`);
  }
  const base = toml.endsWith("\n") ? toml : `${toml}\n`;
  return `${base}\n[proxy]\nresolve_internal = false\n`;
}

/**
 * `egress.image`/`egress.mode` are configured unconditionally, not opt-in. Per OpenSandbox's
 * own control flow, a configured `egress.image` is inert for any sandbox created without a
 * `networkPolicy` — no sidecar is attached, no behavior changes for anyone not touching
 * `SandboxOptions.networkPolicy`/`credentialProxy`. Without this block, a fresh `alineo init`
 * server rejects any `networkPolicy`/`credentialProxy` request outright with
 * "egress.image must be configured" — this is what closes that gap (see issue #203,
 * plans/credential-injection.md Phase 4). `dns+nft` (rather than `dns`) is required for
 * `credentialProxy`'s Credential Vault to activate at all.
 */
export function serverConfigContent(eip: string): string {
  return `[server]
host = "0.0.0.0"
port = 8080
eip = "${eip}"

[runtime]
type = "docker"
execd_image = "${EXECD_IMAGE}"

[docker]
network_mode = "bridge"
host_ip = "${DOCKER_HOST_IP}"

[store]
type = "sqlite"
path = "/data/opensandbox.db"

[egress]
image = "opensandbox/egress:release-1.3.0"
mode = "dns+nft"

[proxy]
resolve_internal = false
`;
}
