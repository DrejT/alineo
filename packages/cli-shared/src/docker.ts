export type ContainerState = "running" | "stopped" | "missing";

async function spawn(cmd: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  let proc;
  try {
    proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  } catch {
    throw new Error(`'${cmd[0]}' not found — is Docker installed?`);
  }
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { ok: exitCode === 0, stdout, stderr };
}

export async function checkDocker(): Promise<void> {
  const { ok, stderr } = await spawn(["docker", "info"]);
  if (!ok) {
    if (
      stderr.includes("Cannot connect") ||
      stderr.includes("daemon") ||
      stderr.includes("socket")
    ) {
      throw new Error("Docker daemon is not running. Start Docker and try again.");
    }
    throw new Error("Docker is not available. Install Docker and try again.");
  }
}

export async function getContainerState(name: string): Promise<ContainerState> {
  const { ok, stdout } = await spawn(["docker", "inspect", name, "--format", "{{.State.Status}}"]);
  if (!ok) return "missing";
  const status = stdout.trim();
  return status === "running" ? "running" : "stopped";
}

/**
 * The names of a container's environment variables, never their values. `null` when the
 * container does not exist.
 */
export async function containerEnvNames(name: string): Promise<string[] | null> {
  const { ok, stdout } = await spawn([
    "docker",
    "inspect",
    name,
    "--format",
    "{{range .Config.Env}}{{println .}}{{end}}",
  ]);
  if (!ok) return null;
  return stdout
    .split("\n")
    .map((line) => line.split("=", 1)[0] ?? "")
    .filter((n) => n !== "");
}

/** The image ID (`sha256:…`) a container was created from. `null` when it does not exist. */
export async function containerImageId(name: string): Promise<string | null> {
  const { ok, stdout } = await spawn(["docker", "inspect", name, "--format", "{{.Image}}"]);
  return ok && stdout.trim() !== "" ? stdout.trim() : null;
}

/** The ID (`sha256:…`) of a local image by name. `null` when it is not pulled. */
export async function imageId(image: string): Promise<string | null> {
  const { ok, stdout } = await spawn(["docker", "image", "inspect", image, "--format", "{{.Id}}"]);
  return ok && stdout.trim() !== "" ? stdout.trim() : null;
}

/**
 * The values of the named environment variables of a container, for the ones it has. These can be
 * secrets (model keys): pass them on, never log them. Empty when the container does not exist.
 */
export async function containerEnvValues(
  name: string,
  names: readonly string[],
): Promise<Record<string, string>> {
  const { ok, stdout } = await spawn([
    "docker",
    "inspect",
    name,
    "--format",
    "{{range .Config.Env}}{{println .}}{{end}}",
  ]);
  const values: Record<string, string> = {};
  if (!ok) return values;
  for (const line of stdout.split("\n")) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq);
    if (names.includes(key)) values[key] = line.slice(eq + 1);
  }
  return values;
}

export async function startContainer(name: string): Promise<void> {
  const { ok, stderr } = await spawn(["docker", "start", name]);
  if (!ok) throw new Error(`Failed to start container '${name}': ${stderr.trim()}`);
}

export async function restartContainer(name: string): Promise<void> {
  const { ok, stderr } = await spawn(["docker", "restart", name]);
  if (!ok) throw new Error(`Failed to restart container '${name}': ${stderr.trim()}`);
}

/** Removes a container regardless of running/stopped state — used to recreate one whose
 * config (network mode, env) needs to change, since `docker run` args can't be applied in place.
 *
 * Stops it with SIGTERM first. `docker rm -f` alone sends SIGKILL, and a killed alineod cannot
 * release its ledger lease: the replacement then waits up to `ALINEOD_LEASE_TTL_MS` (15 s) before
 * it listens, which is longer than `init`'s reachability probe used to wait. A failed stop (the
 * container is already stopped, or missing) is not an error: the `rm` below decides. */
export async function removeContainer(name: string): Promise<void> {
  await spawn(["docker", "stop", "-t", "20", name]);
  const { ok, stderr } = await spawn(["docker", "rm", "-f", name]);
  if (!ok) throw new Error(`Failed to remove container '${name}': ${stderr.trim()}`);
}

/**
 * Set a container's restart policy in place (`docker update`, no recreate). Used so containers
 * created before `init` started passing `--restart` still come back after a reboot.
 */
export async function setRestartPolicy(
  name: string,
  policy: "unless-stopped" | "no",
): Promise<void> {
  const { ok, stderr } = await spawn(["docker", "update", "--restart", policy, name]);
  if (!ok) throw new Error(`Failed to set restart policy on '${name}': ${stderr.trim()}`);
}

export async function runContainer(args: string[], label = "container"): Promise<void> {
  const { ok, stderr } = await spawn(["docker", "run", ...args]);
  if (!ok) throw new Error(`Failed to start ${label}: ${stderr.trim()}`);
}

export async function pullImage(image: string): Promise<void> {
  const { ok, stderr } = await spawn(["docker", "pull", image]);
  if (!ok) throw new Error(`Failed to pull '${image}': ${stderr.trim()}`);
}

/** Default health predicate: OpenSandbox's `/health` returns `{ status: "healthy" }`. */
const isOpenSandboxHealthy = (body: unknown): boolean =>
  (body as { status?: string } | null)?.status === "healthy";

export async function pollHealth(
  url: string,
  timeoutMs = 60_000,
  isHealthy: (body: unknown) => boolean = isOpenSandboxHealthy,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok && isHealthy(await res.json())) return;
    } catch {
      /* not ready yet */
    }
    await new Promise<void>((r) => setTimeout(r, 1_000));
  }
  throw new Error(`${url} did not become healthy within ${timeoutMs / 1_000}s`);
}

/** A quick one-shot version of `pollHealth` for deciding whether an already-`running`
 * container is actually reachable, not just started — a container can report "running" to
 * Docker while its service is unreachable (wrong network mode, crashed process, stale config).
 * 10s (not 3s) so a slow-but-healthy service (host under load, cold Bun startup after reboot,
 * bridge networking still settling) doesn't get misread as unreachable and trigger a destructive
 * `docker rm -f` of an otherwise-fine container. */
export async function isReachable(
  url: string,
  isHealthy?: (body: unknown) => boolean,
  timeoutMs = 10_000,
): Promise<boolean> {
  try {
    await pollHealth(url, timeoutMs, isHealthy);
    return true;
  } catch {
    return false;
  }
}

/** Names of the Docker volumes whose name starts with `prefix`. */
export async function listVolumes(prefix: string): Promise<string[]> {
  const { ok, stdout, stderr } = await spawn([
    "docker",
    "volume",
    "ls",
    "-q",
    "--filter",
    `name=${prefix}`,
  ]);
  if (!ok) throw new Error(`docker volume ls failed: ${stderr.trim()}`);
  // The filter matches anywhere in the name, so check the prefix here.
  return stdout
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.startsWith(prefix));
}

/** Remove one Docker volume. Docker refuses while a container still uses it. */
export async function removeVolume(name: string): Promise<void> {
  const { ok, stderr } = await spawn(["docker", "volume", "rm", name]);
  if (!ok) throw new Error(stderr.trim());
}

/** Run a command in a running container and return its stdout. Throws on a non-zero exit. */
export async function execInContainer(name: string, cmd: string[]): Promise<string> {
  const { ok, stdout, stderr } = await spawn(["docker", "exec", name, ...cmd]);
  if (!ok) throw new Error(stderr.trim() || `docker exec ${name} failed`);
  return stdout;
}

/**
 * The address a container on Docker's default bridge uses to reach this host: the bridge's
 * gateway. `172.17.0.1` when Docker will not say, which is the default for that network.
 */
export async function bridgeGateway(): Promise<string> {
  const { ok, stdout } = await spawn([
    "docker",
    "network",
    "inspect",
    "bridge",
    "--format",
    "{{(index .IPAM.Config 0).Gateway}}",
  ]);
  const ip = stdout.trim();
  return ok && /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip : "172.17.0.1";
}

/** Create a user-defined bridge network unless it exists. */
export async function ensureNetwork(name: string): Promise<void> {
  if ((await spawn(["docker", "network", "inspect", name])).ok) return;
  const { ok, stderr } = await spawn(["docker", "network", "create", name]);
  if (!ok && !stderr.includes("already exists")) {
    throw new Error(`Failed to create network '${name}': ${stderr.trim()}`);
  }
}

/**
 * A container's network attachments and where each published port is bound on the host, or
 * `undefined` when the container does not exist.
 */
export async function containerNetworking(
  name: string,
): Promise<{ networks: string[]; portHostIps: Record<string, string[]> } | undefined> {
  const { ok, stdout } = await spawn([
    "docker",
    "inspect",
    name,
    "--format",
    "{{json .NetworkSettings.Networks}}|{{json .HostConfig.PortBindings}}",
  ]);
  if (!ok) return undefined;
  const [networksJson = "{}", bindingsJson = "{}"] = stdout.trim().split("|");
  const networks = Object.keys((JSON.parse(networksJson) as Record<string, unknown> | null) ?? {});
  const bindings =
    (JSON.parse(bindingsJson) as Record<string, { HostIp: string }[] | null> | null) ?? {};
  const portHostIps = Object.fromEntries(
    Object.entries(bindings).map(([port, list]) => [port, (list ?? []).map((b) => b.HostIp)]),
  );
  return { networks, portHostIps };
}
