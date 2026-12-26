/**
 * Refuse to serve the operator API without authentication where something other than this host
 * can reach it.
 *
 * The bind address alone does not say that. In a container, `0.0.0.0` is required for a published
 * port, and whether that port is open depends on `docker run -p`, which the daemon cannot see:
 * `alineo init` publishes on `127.0.0.1` and is safe, the documented `-p 4600:4600` is open to the
 * LAN and to every sandbox. So alineod asks the network instead. Before the real API listens, it
 * opens a throwaway listener on the same address and port that answers with a one-time value, and
 * fetches its own port from where a sandbox stands: the host in `ALINEOD_AGENT_URL`, and the
 * default Docker bridge gateway. If the value comes back, a sandbox can call the operator API.
 *
 * Not seen: a publish under another host port or address (`-p 8000:4600`,
 * `-p 172.18.0.1:4611:4600` for a proxy on another Docker network, which every sandbox on the bridge
 * can reach), an IPv6-only publish when this container has no IPv6, and sandboxes on another host.
 * A webhook trigger with no authentication is warned about for that reason (`triggers.ts`).
 *
 * Outside a container there may be no Docker bridge to probe from (a bare VPS), and nothing
 * between the bind and the network, so a non-loopback bind with no authentication is refused
 * outright.
 */
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";

/** Where a sandbox on the default Docker bridge reaches the host. */
export const DEFAULT_BRIDGE_GATEWAY = "172.17.0.1";
const PROBE_TIMEOUT_MS = 1_500;

/** True for an address only this host can reach. */
function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "::1" || hostname.startsWith("127.");
}

/**
 * Whether to answer only to an address or `localhost` (see `host-guard.ts`). That is the case for a
 * daemon with no authentication that only this host should reach: a loopback bind, or a container
 * (where `alineo init` binds 0.0.0.0 and publishes on 127.0.0.1). Not with `ALINEOD_INSECURE`,
 * which serves other callers who may use a domain name.
 */
export function shouldGuardHost(input: {
  authenticated: boolean;
  insecure: boolean;
  hostname: string;
  inContainer: boolean;
}): boolean {
  return (
    !input.authenticated && !input.insecure && (isLoopback(input.hostname) || input.inContainer)
  );
}

/** Docker writes `/.dockerenv`, Podman `/run/.containerenv`. */
export function inContainer(): boolean {
  return existsSync("/.dockerenv") || existsSync("/run/.containerenv");
}

/** The hosts a sandbox reaches this machine at: `ALINEOD_AGENT_URL`'s, and the bridge gateway. */
export function probeHosts(agentUrl: string): string[] {
  const hosts: string[] = [];
  try {
    if (agentUrl) hosts.push(new URL(agentUrl).hostname);
  } catch {}
  hosts.push(DEFAULT_BRIDGE_GATEWAY);
  return [...new Set(hosts)];
}

export interface ExposureInput {
  hostname: string;
  port: number;
  authenticated: boolean;
  /** `ALINEOD_INSECURE`: serve anyway. */
  insecure: boolean;
  inContainer: boolean;
  /** Hosts to fetch the port from. */
  probeHosts: readonly string[];
}

const FIXES =
  "Set ALINEOD_AUTH_TOKEN; or keep alineod loopback-only (ALINEOD_HOSTNAME=127.0.0.1, or in a " +
  "container publish the port on 127.0.0.1: -p 127.0.0.1:4600:4600, which is what `alineo init` " +
  "does); or set ALINEOD_INSECURE=true to serve it anyway.";

/**
 * Why alineod must not start, or `null` when it may. Needs `port` free: it listens there for the
 * length of the probe.
 */
export async function exposureRefusal(input: ExposureInput): Promise<string | null> {
  const { hostname, port, authenticated, insecure } = input;
  if (authenticated || insecure || isLoopback(hostname)) return null;
  if (!input.inContainer) {
    return (
      `refusing to serve the operator API on ${hostname}:${port} with no authentication: ` +
      `anything that can reach this address can start, steer and stop agents. ${FIXES}`
    );
  }
  const reachedFrom = await probeSelf(hostname, port, input.probeHosts);
  if (!reachedFrom) return null;
  return (
    `refusing to serve the operator API with no authentication: a sandbox can reach port ${port} ` +
    `at ${reachedFrom}, so it could start, steer and stop agents (the port is probably published ` +
    `on every interface, or the container uses host networking). ${FIXES}`
  );
}

/** The first host at which `port` answers with this process's one-time value, or `null`. */
async function probeSelf(
  hostname: string,
  port: number,
  hosts: readonly string[],
): Promise<string | null> {
  const nonce = randomUUID();
  // Only its own path answers: a health check that lands here meanwhile must not read as "up".
  const path = `/.alineod-exposure-probe/${nonce}`;
  const server = Bun.serve({
    hostname,
    port,
    fetch: (req) =>
      new URL(req.url).pathname === path
        ? new Response(nonce)
        : new Response(null, { status: 404 }),
  });
  try {
    const answers = await Promise.all(
      hosts.map(async (host) => {
        try {
          const res = await fetch(`http://${host}:${server.port}${path}`, {
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
          });
          return (await res.text()) === nonce ? host : null;
        } catch {
          return null;
        }
      }),
    );
    return answers.find((h) => h !== null) ?? null;
  } finally {
    await server.stop(true);
  }
}
