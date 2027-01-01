/**
 * `alineo init` / `init` — starts OpenSandbox + alineod locally via Docker and writes
 * `alineo.config.json`. Shared verbatim by `alineo-cli` (`packages/cli/src/commands/init.ts`,
 * which logs to stdout) and `alineo-mcp` (`packages/mcp/src/init.ts`, which collects a log array
 * instead — an MCP stdio server's stdout is the JSON-RPC channel, so tool handlers must never
 * `console.log`) via the injectable `log` callback, so the two can never drift apart the way two
 * hand-copied files did before.
 */
import { existsSync, statSync } from "fs";
import { mkdir } from "fs/promises";
import {
  checkDocker,
  getContainerState,
  containerEnvNames,
  containerImageId,
  containerEnvValues,
  imageId,
  startContainer,
  restartContainer,
  removeContainer,
  runContainer,
  setRestartPolicy,
  pullImage,
  pollHealth,
  isReachable,
  bridgeGateway,
  containerNetworking,
  ensureNetwork,
} from "./docker.js";
import {
  configPath,
  globalConfigPath,
  writeConfig,
  serverConfigDir,
  serverConfigPath,
  serverConfigContent,
  serverDataDir,
  withDockerHostIp,
  withProxyResolveExternal,
} from "./config.js";
import { FORWARDED_KEY_ENV_VARS } from "./pi-model-keys.js";
import { credentialsPath, loadCredentialsIntoEnv } from "./credentials.js";

export type Log = (message: string) => void;

export const OPENSANDBOX_CONTAINER_NAME = "alineo-opensandbox";
const OPENSANDBOX_IMAGE = "opensandbox/server:release-1.3.0";
// 127.0.0.1, not "localhost" — some hosts resolve "localhost" to ::1 first,
// and OpenSandbox only listens on IPv4.
export const SERVER_URL = "http://127.0.0.1:8080";

export const ALINEOD_CONTAINER_NAME = "alineo-alineod";
export const ALINEOD_IMAGE = "ghcr.io/drejt/alineod:latest";
export const ALINEOD_URL = "http://127.0.0.1:4600";
const isAlineodHealthy = (body: unknown): boolean => (body as { ok?: boolean } | null)?.ok === true;

/**
 * How long `init` waits for a new or running alineod to answer before it decides alineod is
 * unreachable. Longer than alineod's default lease TTL (15 s): an alineod that replaced one that
 * crashed waits for that lease before it listens. At 10 s, that wait failed the host-networking
 * probe on native Linux, so every `init` fell back to bridge networking, flipped OpenSandbox's
 * `eip`, and recreated alineod again on the next run.
 */
const ALINEOD_PROBE_MS = 30_000;

/**
 * The private Docker network OpenSandbox runs on, and alineod too when it is not on host
 * networking. Sandboxes run on Docker's default bridge, not here, so they cannot reach
 * OpenSandbox's container. Its API publishes on the host's loopback only, so they cannot reach
 * it through the bridge gateway either.
 *
 * Why it matters: a sandbox that reaches OpenSandbox can create sandboxes alineod never counts
 * (escaping budgets, permission narrowing and the ledger), and through the server proxy
 * (`/sandboxes/{id}/proxy/{port}`, open without a key) reach another sandbox's execd. An API
 * key alone would not close the proxy path.
 */
export const CONTROL_NETWORK = "alineo-control";

/** OpenSandbox as alineod sees it on {@link CONTROL_NETWORK}: by container name. */
export const CONTROL_NETWORK_SERVER_URL = `http://${OPENSANDBOX_CONTAINER_NAME}:8080`;

/**
 * Both containers come back after a reboot or a Docker daemon restart. Without this, a host
 * reboot left OpenSandbox down, so nothing worked until someone ran `init` again — and alineod's
 * crash recovery only helps if something restarts alineod. `unless-stopped` rather than
 * `always`, so a deliberate `docker stop` sticks.
 */
const RESTART_ARGS = ["--restart", "unless-stopped"];

/**
 * `--network host` (which makes alineod see `127.0.0.1` exactly as the host does, matching
 * OpenSandbox's configured `eip` — see `ensureAlineod`'s doc comment) only works out of the box
 * on native Linux Docker. Docker Desktop for Windows/Mac ships it behind an opt-in "Enable host
 * networking" setting nothing here can safely toggle (no stable, documented way to flip it and
 * restart Docker Desktop from a CLI); without it, `--network host` containers report "running"
 * but publish no ports the host can reach at all (see the `isReachable` probe below, which is
 * exactly what catches this class of failure). Keying off `process.platform` instead of probing
 * Docker's own networking capabilities is a heuristic, not a guarantee (e.g. Docker Desktop for
 * Linux may behave like Windows/Mac here too) — but it matches how the overwhelming majority of
 * each platform's users actually run Docker. `ensureAlineod` backs this guess with a live
 * reachability probe and falls back to bridge networking on the spot if it's wrong, so a bad
 * guess self-heals instead of leaving alineod permanently unreachable.
 */
export const usesHostNetworking = process.platform !== "win32" && process.platform !== "darwin";

export interface InitResult {
  serverUrl: string;
  alineodUrl: string;
}

export async function runInit(log: Log): Promise<InitResult> {
  const saved = await loadCredentialsIntoEnv();
  if (saved.length > 0) log(`Using saved key(s) from ${credentialsPath()}: ${saved.join(", ")}`);

  log("Checking Docker...");
  await checkDocker();

  const eipChanged = await ensureServerConfig();
  const proxyChanged = await ensureServerProxyExternal();
  const openSandboxConfigChanged = eipChanged || proxyChanged;
  const hostIpAdded = await ensureServerHostIp();
  await ensureServerDataDir();

  await ensureNetwork(CONTROL_NETWORK);
  let state = await getContainerState(OPENSANDBOX_CONTAINER_NAME);
  let openSandboxRecreated = false;

  if (state !== "missing" && !(await openSandboxIsolated())) {
    // Created by an older `init`: on the default bridge, beside the sandboxes, with its API
    // published on every interface. Neither can change in place. The snapshot db lives in the
    // bind-mounted data dir, so recreating loses nothing.
    log("Moving OpenSandbox off the sandbox network — recreating the container...");
    await removeContainer(OPENSANDBOX_CONTAINER_NAME);
    state = "missing";
    openSandboxRecreated = true;
  }

  if (hostIpAdded && state !== "missing") {
    // `host_ip` is only useful with the `--add-host` the container is created with, and a
    // restart cannot add that. The snapshot db lives in the bind-mounted data dir, so
    // recreating loses nothing.
    log("OpenSandbox config gained host_ip — recreating the container to match...");
    await removeContainer(OPENSANDBOX_CONTAINER_NAME);
    state = "missing";
  }

  if (state === "running") {
    if (openSandboxConfigChanged) {
      log("OpenSandbox networking config changed — restarting to apply it...");
      await restartContainer(OPENSANDBOX_CONTAINER_NAME);
      log("Waiting for OpenSandbox to be ready...");
      await pollHealth(`${SERVER_URL}/health`);
    } else {
      log(`OpenSandbox already running at ${SERVER_URL}`);
    }
  } else if (state === "stopped") {
    log("Restarting OpenSandbox container...");
    await startContainer(OPENSANDBOX_CONTAINER_NAME);
    log("Waiting for OpenSandbox to be ready...");
    await pollHealth(`${SERVER_URL}/health`);
  } else {
    // `docker run` reuses an image already on disk, however old. A stale `latest` once
    // mismatched the pinned egress image, so pull it here.
    log(`Pulling ${OPENSANDBOX_IMAGE}...`);
    await pullImage(OPENSANDBOX_IMAGE);

    log("Starting OpenSandbox in Docker...");

    await runContainer(
      [
        "-d",
        "--name",
        OPENSANDBOX_CONTAINER_NAME,
        ...RESTART_ARGS,
        "--network",
        CONTROL_NETWORK,
        // Loopback only: a port published on every interface is reachable from every sandbox
        // at the bridge gateway. Host clients use 127.0.0.1:8080 (SERVER_URL).
        "-p",
        "127.0.0.1:8080:8080",
        // Resolves `[docker].host_ip` (see DOCKER_HOST_IP) on native Linux Docker, where the
        // name does not exist by default. Docker Desktop resolves it already.
        "--add-host",
        "host.docker.internal:host-gateway",
        "-v",
        "/var/run/docker.sock:/var/run/docker.sock",
        "-v",
        `${serverConfigPath()}:/etc/opensandbox/config.toml:ro`,
        // Persists OpenSandbox's own snapshot-metadata db (see serverDataDir()'s doc
        // comment) across the container being recreated, not just stopped/started.
        "-v",
        `${serverDataDir()}:/data`,
        "-e",
        "SANDBOX_CONFIG_PATH=/etc/opensandbox/config.toml",
        "-e",
        "OPENSANDBOX_INSECURE_SERVER=YES",
        OPENSANDBOX_IMAGE,
      ],
      "OpenSandbox container",
    );
    log("Waiting for OpenSandbox to be ready...");
    await pollHealth(`${SERVER_URL}/health`);
  }

  await ensureAlineod(log, openSandboxConfigChanged || openSandboxRecreated);
  // New containers get this from RESTART_ARGS; this covers ones created by an older `init`.
  await setRestartPolicy(OPENSANDBOX_CONTAINER_NAME, "unless-stopped");
  await setRestartPolicy(ALINEOD_CONTAINER_NAME, "unless-stopped");
  await ensureProjectConfig(log);
  log(`OpenSandbox running at ${SERVER_URL}, alineod running at ${ALINEOD_URL} — ready.`);

  return { serverUrl: SERVER_URL, alineodUrl: ALINEOD_URL };
}

/**
 * Why the existing alineod container no longer matches this `init`, or `null` when it does.
 *
 * `init` creates the container once and reuses it after that. Without this check a user keeps the
 * alineod image and the model keys the container was created with, whichever CLI they upgrade to:
 * `ghcr.io/drejt/alineod:latest` is pulled only for a new container, and `-e` keys are fixed at
 * `docker run`. A failed pull (offline) skips the image check and is not an error.
 */
async function alineodOutOfDate(log: Log): Promise<string | null> {
  const reasons: string[] = [];
  const pulled = await pullImage(ALINEOD_IMAGE).then(
    () => true,
    (err: unknown) => {
      log(`Could not check for a newer alineod image: ${err instanceof Error ? err.message : err}`);
      return false;
    },
  );
  const [current, latest] = await Promise.all([
    containerImageId(ALINEOD_CONTAINER_NAME),
    imageId(ALINEOD_IMAGE),
  ]);
  if (pulled && current !== null && latest !== null && current !== latest) {
    reasons.push(`a newer ${ALINEOD_IMAGE} is available`);
  }
  const envNames = (await containerEnvNames(ALINEOD_CONTAINER_NAME)) ?? [];
  const missing = FORWARDED_KEY_ENV_VARS.filter((n) => process.env[n] && !envNames.includes(n));
  if (missing.length > 0) reasons.push(`it does not have ${missing.join(", ")}`);
  if (reasons.length === 0) return null;
  // Recreating removes the container first. With no pull and no local image there is nothing to
  // create the new one from, so keep the one that works.
  if (latest === null) {
    log(
      `alineod is out of date (${reasons.join(", and ")}), but ${ALINEOD_IMAGE} could not be ` +
        "pulled and is not on this machine, so init leaves alineod as it is.",
    );
    return null;
  }
  return reasons.join(", and ");
}

/**
 * The number of open runs on the local alineod, or `null` when it cannot be read (an old alineod,
 * an auth token, a timeout). `null` counts as "runs may be open".
 */
export async function openRunCount(url = ALINEOD_URL): Promise<number | null> {
  try {
    const res = await fetch(`${url}/runs?state=open&limit=500`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { runs?: unknown };
    return Array.isArray(body.runs) ? body.runs.length : null;
  } catch {
    return null;
  }
}

/**
 * Whether to recreate a running alineod that is out of date. Recreating stops the daemon, which
 * interrupts any turn in flight, so `init` does it only when no run is open.
 */
export function alineodUpdate(
  reason: string,
  openRuns: number | null,
): { action: "recreate" | "keep"; message: string } {
  if (openRuns === 0) {
    return {
      action: "recreate",
      message: `Recreating alineod: ${reason}. Its ledger stays in the alineod-data volume.`,
    };
  }
  const runs =
    openRuns === null
      ? "may have open runs"
      : `has ${openRuns} open run${openRuns === 1 ? "" : "s"}`;
  return {
    action: "keep",
    message:
      `alineod is out of date (${reason}), but it ${runs}, so init leaves it running. ` +
      "Close those runs and run init again to update it.",
  };
}

/**
 * alineod needs to reach OpenSandbox at the same address OpenSandbox's own configured `eip`
 * uses — that's what it hands back in every sandbox proxy URL (`{eip}/sandboxes/{id}/proxy/{port}`,
 * see `apps/alineod/README.md`'s "Networking caveat"), and alineod follows those literally.
 *
 * - **Linux**: `--network host` puts alineod's `127.0.0.1` in the same namespace as the host's,
 *   matching `eip` (`SERVER_URL`, `ensureServerConfig` below) exactly — same as a bare `bun run
 *   start` would see. No extra port publishing needed; alineod's own port is already the host's.
 * - **Windows/Mac (Docker Desktop)**: `--network host` doesn't publish container ports to the
 *   host at all without a setting this can't safely flip (see `usesHostNetworking`'s doc
 *   comment) — every ALINEOD_URL health check would time out, exactly what motivated this split.
 *   Instead alineod runs on {@link CONTROL_NETWORK} with OpenSandbox, publishes
 *   `127.0.0.1:4600` (so the host can reach *it*) and `4601` (the agent API sandboxes call), and
 *   reaches OpenSandbox by container name ({@link CONTROL_NETWORK_SERVER_URL}).
 *   `ensureServerConfig` sets OpenSandbox's `eip` to the same address so alineod can follow the
 *   proxy URLs it hands back. Trade-off: a host-based client talking to *this same* OpenSandbox
 *   directly (not through alineod) cannot follow those proxy URLs, because the host does not
 *   resolve the container name — use `uvx opensandbox-server` instead for that case (see the
 *   root CLAUDE.md's "Local OpenSandbox setup").
 */
async function ensureAlineod(log: Log, openSandboxConfigChanged: boolean): Promise<void> {
  const state = await getContainerState(ALINEOD_CONTAINER_NAME);
  // Keys the current container has. If init recreates it, the new one keeps them even when this
  // shell does not set them, as with a key exported only for an earlier init.
  const keptKeys =
    state === "missing"
      ? {}
      : await containerEnvValues(ALINEOD_CONTAINER_NAME, FORWARDED_KEY_ENV_VARS);

  if (state !== "missing" && openSandboxConfigChanged) {
    log("OpenSandbox networking config changed — recreating alineod to match...");
    await removeContainer(ALINEOD_CONTAINER_NAME);
  } else if (state === "running") {
    if (await isReachable(`${ALINEOD_URL}/health`, isAlineodHealthy, ALINEOD_PROBE_MS)) {
      const reason = await alineodOutOfDate(log);
      if (reason === null) {
        log(`alineod already running at ${ALINEOD_URL}`);
        return;
      }
      const decision = alineodUpdate(reason, await openRunCount());
      log(decision.message);
      if (decision.action === "keep") return;
      await removeContainer(ALINEOD_CONTAINER_NAME);
    } else {
      // Docker reports "running", but nothing answers — most often the exact Windows/Mac
      // `--network host` failure mode this split exists to avoid on a fresh init, or a container
      // left over from before this fix. Recreating (not just restarting) is what actually changes
      // its network mode — `docker restart` reapplies the same args the container already has.
      log("alineod is running but not reachable — recreating it...");
      await removeContainer(ALINEOD_CONTAINER_NAME);
    }
  } else if (state === "stopped") {
    const reason = await alineodOutOfDate(log);
    if (reason !== null) {
      // Nothing runs in a stopped alineod, and its ledger is in the alineod-data volume, so a new
      // container picks up where this one stopped, the same as a restart would.
      log(`Recreating the stopped alineod: ${reason}.`);
      await removeContainer(ALINEOD_CONTAINER_NAME);
    }
  }
  if ((await getContainerState(ALINEOD_CONTAINER_NAME)) === "stopped") {
    log("Restarting alineod container...");
    await startContainer(ALINEOD_CONTAINER_NAME);
    log("Waiting for alineod to be ready...");
    await pollHealth(`${ALINEOD_URL}/health`, 60_000, isAlineodHealthy);
    return;
  }

  log(`Pulling ${ALINEOD_IMAGE}...`);
  await pullImage(ALINEOD_IMAGE).catch(async (err: unknown) => {
    // Offline: a local copy is enough to start alineod, for example after init removed an old
    // container to add a key. Only a machine that never pulled the image has to fail here.
    if ((await imageId(ALINEOD_IMAGE)) === null) throw err;
    log(`Could not pull ${ALINEOD_IMAGE}, so init starts alineod from the local copy.`);
  });

  // Model-agnostic: forward whatever Pi-supported provider key(s) are already in the
  // operator's shell. An AgentSpec's env map (e.g. `{ NVIDIA_API_KEY: "${NVIDIA_API_KEY}" }`)
  // is resolved from process.env inside whichever process calls Alineo.start()/.spawn() —
  // for a swarm run through alineod, that's this container — so any provider works as long
  // as Pi supports it, not just NVIDIA's free tier.
  const keyValue = (name: string): string | undefined => process.env[name] || keptKeys[name];
  const foundModelKeys = FORWARDED_KEY_ENV_VARS.filter((name) => keyValue(name));
  const modelKeyArgs = foundModelKeys.flatMap((name) => ["-e", `${name}=${keyValue(name)}`]);
  if (foundModelKeys.length > 0) {
    log(`Forwarding model key(s): ${foundModelKeys.join(", ")}`);
  } else {
    log(
      "No known model API key found in the environment — alineod will start, but agent " +
        "specs referencing a provider key will fail until one is set (see any of the env " +
        "vars in pi-model-keys.ts).",
    );
  }

  log("Starting alineod in Docker...");
  await startAlineodContainer(usesHostNetworking, modelKeyArgs);
  log("Waiting for alineod to be ready...");

  if (
    usesHostNetworking &&
    !(await isReachable(`${ALINEOD_URL}/health`, isAlineodHealthy, ALINEOD_PROBE_MS))
  ) {
    // The platform guess (see `usesHostNetworking`'s doc comment) turned out wrong for this
    // Docker install (e.g. Docker Desktop for Linux) — fall back to bridge networking instead of
    // leaving alineod permanently unreachable until someone notices and recreates it by hand.
    log(
      "alineod isn't reachable over host networking on this Docker install — falling back to " +
        "bridge networking on the alineo-control network...",
    );
    await removeContainer(ALINEOD_CONTAINER_NAME);
    if (await ensureServerEip(CONTROL_NETWORK_SERVER_URL)) {
      log("OpenSandbox eip changed to match — restarting to apply it...");
      await restartContainer(OPENSANDBOX_CONTAINER_NAME);
      await pollHealth(`${SERVER_URL}/health`);
    }
    await startAlineodContainer(false, modelKeyArgs);
  }

  await pollHealth(`${ALINEOD_URL}/health`, 60_000, isAlineodHealthy);
}

/** Whether OpenSandbox's container is off the sandbox network, with its API on loopback only. */
async function openSandboxIsolated(): Promise<boolean> {
  const net = await containerNetworking(OPENSANDBOX_CONTAINER_NAME);
  if (!net) return true; // missing: it is created isolated
  const hostIps = net.portHostIps["8080/tcp"] ?? [];
  return (
    net.networks.length === 1 &&
    net.networks[0] === CONTROL_NETWORK &&
    hostIps.length > 0 &&
    hostIps.every((ip) => ip === "127.0.0.1")
  );
}

function errnoCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null || !("code" in err)) return undefined;
  const code = err.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Bind-mount flags for the host's global config file when it exists as a regular file (or a
 * symlink to one), so `alineo init` passes the optional `alineod` section into the container.
 */
export function alineodConfigMountArgs(hostPath: string = globalConfigPath()): string[] {
  try {
    return statSync(hostPath).isFile() ? ["-v", `${hostPath}:/etc/alineo/config.json:ro`] : [];
  } catch (err) {
    const code = errnoCode(err);
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw err;
  }
}

async function startAlineodContainer(
  useHostNetworking: boolean,
  modelKeyArgs: string[],
): Promise<void> {
  // The operator API (4600) listens on loopback only. A sandbox on the Docker bridge reaches the
  // host at the bridge gateway (172.17.0.1), so a port published on every interface, or alineod
  // listening on every interface under host networking, let any agent call the daemon without
  // credentials.
  //
  // The agent API (4601) is the one port sandboxes do reach, and every request on it needs the
  // run-scoped token alineod writes into each agent. `ALINEOD_AGENT_URL` is that port as a sandbox
  // sees it; with it set, `alineo spawn` inside a sandbox goes through alineod, which enforces the
  // run's budgets.
  const agentUrl = `http://${await bridgeGateway()}:4601`;
  const networkArgs = useHostNetworking
    ? ["--network", "host", "-e", "ALINEOD_HOSTNAME=127.0.0.1"]
    : ["-p", "127.0.0.1:4600:4600", "-p", "4601:4601", "--network", CONTROL_NETWORK];
  const alineodServerUrl = useHostNetworking ? SERVER_URL : CONTROL_NETWORK_SERVER_URL;

  await runContainer(
    [
      "-d",
      "--name",
      ALINEOD_CONTAINER_NAME,
      ...RESTART_ARGS,
      ...networkArgs,
      "-e",
      `ALINEO_SERVER_URL=${alineodServerUrl}`,
      "-e",
      "ALINEO_USE_SERVER_PROXY=true",
      "-e",
      `ALINEOD_AGENT_URL=${agentUrl}`,
      ...modelKeyArgs,
      "-v",
      "alineod-data:/data",
      ...alineodConfigMountArgs(),
      ALINEOD_IMAGE,
    ],
    "alineod container",
  );
}

/** Ensures `server.toml`'s `eip` matches what this platform needs (see `ensureAlineod`'s doc
 * comment) — returns whether it changed, so callers can restart whatever already-running
 * containers depend on it. */
async function ensureServerConfig(): Promise<boolean> {
  const dir = serverConfigDir();
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
  const eip = usesHostNetworking ? SERVER_URL : CONTROL_NETWORK_SERVER_URL;
  return ensureServerEip(eip);
}

/**
 * Creates `server.toml` from the default template if it doesn't exist yet, or otherwise patches
 * only its `eip = "..."` line in place — the rest of an existing file is left untouched, since
 * its own header comments invite hand-editing it for `networkPolicy`/`credentialProxy`/egress
 * tuning, and clobbering that on every `init` would silently discard it. Returns whether the eip
 * actually changed.
 */
async function ensureServerEip(eip: string): Promise<boolean> {
  const path = serverConfigPath();
  if (!existsSync(path)) {
    await Bun.write(path, serverConfigContent(eip));
    return true;
  }

  const existing = await Bun.file(path).text();
  const eipLine = /^eip\s*=\s*"([^"]*)"/m;
  if (existing.match(eipLine)?.[1] === eip) return false;

  const updated = eipLine.test(existing)
    ? existing.replace(eipLine, `eip = "${eip}"`)
    : existing.replace(/^\[server\]/m, `[server]\neip = "${eip}"`);
  await Bun.write(path, updated);
  return true;
}

/**
 * Adds `[docker].host_ip` to a `server.toml` written before `init` set it (see `DOCKER_HOST_IP`).
 * A fresh file already has it from `serverConfigContent`. Returns whether the file changed.
 */
async function ensureServerProxyExternal(): Promise<boolean> {
  const path = serverConfigPath();
  const updated = withProxyResolveExternal(await Bun.file(path).text());
  if (updated === null) return false;
  await Bun.write(path, updated);
  return true;
}

async function ensureServerHostIp(): Promise<boolean> {
  const path = serverConfigPath();
  const updated = withDockerHostIp(await Bun.file(path).text());
  if (updated === null) return false;
  await Bun.write(path, updated);
  return true;
}

/**
 * Host-side half of the `serverDataDir()` bind mount. `docker run -v` would auto-create
 * a missing host path anyway, but doing it explicitly here matches `ensureServerConfig()`'s
 * pattern and keeps directory creation in one place rather than relying on Docker's
 * legacy-`-v`-specific behavior (unlike `--mount`, which requires the source to pre-exist).
 */
async function ensureServerDataDir(): Promise<void> {
  const dir = serverDataDir();
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
}

async function ensureProjectConfig(log: Log): Promise<void> {
  if (!existsSync(configPath())) {
    await writeConfig({
      provider: "opensandbox",
      serverUrl: SERVER_URL,
      useServerProxy: true,
      apiKey: "",
      adapterPath: "./.alineo/ledger.db",
      agentsDir: "./agents",
      defaults: {
        resources: { cpu: "1000m", memory: "1Gi" },
      },
    });
    log("Created alineo.config.json");
  }
}
