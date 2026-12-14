/**
 * What a sandbox can reach on an `alineo init` setup (swarm governance F0.1/F0.2).
 *
 * A sandbox must not reach OpenSandbox: one that can creates sandboxes alineod never counts, and
 * through the server proxy reaches other sandboxes' execd. It must not reach alineod's operator
 * API either. It must reach alineod's agent API, which answers only with a run-scoped token.
 *
 * Probes from a throwaway container on Docker's default bridge: the network OpenSandbox puts
 * sandboxes on (`[docker] network_mode = "bridge"`). That is the network-level question, without
 * needing a sandbox the host can exec into. Skips when `alineo init` has not run.
 *
 * Run with: bun test tests/integration/sandbox-isolation.test.ts
 */
import { describe, expect, test } from "bun:test";

const OPENSANDBOX = "alineo-opensandbox";
const ALINEOD = "alineo-alineod";
const PROBE_IMAGE = process.env.PROBE_IMAGE ?? "busybox:1.37";

function docker(args: string[]): { ok: boolean; out: string } {
  const p = Bun.spawnSync(["docker", ...args], { stdout: "pipe", stderr: "pipe" });
  return { ok: p.exitCode === 0, out: (p.stdout.toString() + p.stderr.toString()).trim() };
}

const initialised = docker(["inspect", OPENSANDBOX]).ok && docker(["inspect", ALINEOD]).ok;

/** Every address OpenSandbox's container has, on every network it is on. */
function openSandboxIps(): string[] {
  const { out } = docker([
    "inspect",
    OPENSANDBOX,
    "--format",
    "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}",
  ]);
  return out.split(/\s+/).filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip));
}

function bridgeGateway(): string {
  const { out } = docker([
    "network",
    "inspect",
    "bridge",
    "--format",
    "{{(index .IPAM.Config 0).Gateway}}",
  ]);
  return /^\d+\.\d+\.\d+\.\d+$/.test(out) ? out : "172.17.0.1";
}

/**
 * `wget` each URL from a container on the default bridge. "refused" (nothing listening there),
 * "unreachable" (timed out or no route), or the HTTP status line the server answered with.
 */
function probe(urls: string[]): Record<string, string> {
  const script = urls
    .map((u) => `printf '%s\\t' ${u}; wget -q -T 3 -O /dev/null ${u} 2>&1 | head -1; echo`)
    .join("; ");
  const { out } = docker(["run", "--rm", "--network", "bridge", PROBE_IMAGE, "sh", "-c", script]);
  const result: Record<string, string> = {};
  for (const line of out.split("\n")) {
    const [url, ...rest] = line.split("\t");
    if (!url?.startsWith("http")) continue;
    const msg = rest.join("\t").trim();
    result[url] = msg === "" ? "200" : /refused/i.test(msg) ? "refused" : /timed out|No route|unreachable/i.test(msg) ? "unreachable" : msg;
  }
  return result;
}

describe.skipIf(!initialised)("what a sandbox can reach", () => {
  const gw = bridgeGateway();
  const ips = openSandboxIps();
  const urls = {
    gatewayOpenSandbox: `http://${gw}:8080/health`,
    operatorApi: `http://${gw}:4600/health`,
    agentApi: `http://${gw}:4601/health`,
    ...Object.fromEntries(ips.map((ip) => [`openSandbox@${ip}`, `http://${ip}:8080/health`])),
  };
  const seen = probe(Object.values(urls));

  test("not OpenSandbox through the host's published port", () => {
    expect(seen[urls.gatewayOpenSandbox]).toBe("refused");
  });

  test("not OpenSandbox's own container, on any of its networks", () => {
    expect(ips.length).toBeGreaterThan(0);
    for (const ip of ips) expect(seen[`http://${ip}:8080/health`]).toBe("unreachable");
  });

  test("not alineod's operator API", () => {
    expect(seen[urls.operatorApi]).toBe("refused");
  });

  test("alineod's agent API, which refuses a request with no token", () => {
    expect(seen[urls.agentApi]).toMatch(/401/);
  });
});
