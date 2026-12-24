import { describe, expect, test } from "bun:test";
import {
  DEFAULT_BRIDGE_GATEWAY,
  exposureRefusal,
  probeHosts,
  shouldGuardHost,
} from "../src/exposure";

function freePort(): number {
  const s = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = s.port!;
  void s.stop(true);
  return port;
}

const base = {
  hostname: "0.0.0.0",
  authenticated: false,
  insecure: false,
  inContainer: true,
  probeHosts: ["127.0.0.1"],
};

describe("alineod refuses to serve unauthenticated where others can reach it", () => {
  test("in a container, when its own port answers from where a sandbox stands", async () => {
    const reason = await exposureRefusal({ ...base, port: freePort() });
    expect(reason).toContain("a sandbox can reach port");
    expect(reason).toContain("at 127.0.0.1");
    expect(reason).toContain("ALINEOD_AUTH_TOKEN");
    expect(reason).toContain("-p 127.0.0.1:4600:4600");
  });

  test("in a container, not when the port does not answer there", async () => {
    // TEST-NET-1: routes nowhere, like a gateway the port is not published on.
    const reason = await exposureRefusal({ ...base, port: freePort(), probeHosts: ["192.0.2.1"] });
    expect(reason).toBeNull();
  });

  test("while it probes, nothing but its own one-time path answers", async () => {
    const port = freePort();
    // An unroutable host keeps the probe listener up for its whole timeout.
    const probing = exposureRefusal({ ...base, port, probeHosts: ["192.0.2.1"] });
    let health = 0;
    for (let i = 0; i < 50 && health === 0; i++) {
      health = await fetch(`http://127.0.0.1:${port}/health`).then(
        (r) => r.status,
        () => 0,
      );
    }
    expect(health).toBe(404);
    expect(await probing).toBeNull();
  });

  test("the probe listener is gone afterwards, so the real API can take the port", async () => {
    const port = freePort();
    await exposureRefusal({ ...base, port });
    const real = Bun.serve({ hostname: "0.0.0.0", port, fetch: () => new Response("api") });
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("api");
    await real.stop(true);
  });

  test("outside a container, any non-loopback bind, without probing", async () => {
    const reason = await exposureRefusal({ ...base, inContainer: false, probeHosts: [], port: 1 });
    expect(reason).toContain("refusing to serve the operator API on 0.0.0.0:1");
  });

  test("not with authentication, ALINEOD_INSECURE, or a loopback bind", async () => {
    const port = freePort();
    expect(await exposureRefusal({ ...base, port, authenticated: true })).toBeNull();
    expect(await exposureRefusal({ ...base, port, insecure: true })).toBeNull();
    expect(
      await exposureRefusal({ ...base, port, hostname: "127.0.0.1", inContainer: false }),
    ).toBeNull();
    expect(
      await exposureRefusal({ ...base, port, hostname: "localhost", inContainer: false }),
    ).toBeNull();
  });
});

describe("probeHosts", () => {
  test("ALINEOD_AGENT_URL's host first, then the default bridge gateway, once each", () => {
    expect(probeHosts("http://10.0.0.1:4601")).toEqual(["10.0.0.1", DEFAULT_BRIDGE_GATEWAY]);
    expect(probeHosts(`http://${DEFAULT_BRIDGE_GATEWAY}:4601`)).toEqual([DEFAULT_BRIDGE_GATEWAY]);
    expect(probeHosts("")).toEqual([DEFAULT_BRIDGE_GATEWAY]);
    expect(probeHosts("not a url")).toEqual([DEFAULT_BRIDGE_GATEWAY]);
  });
});

describe("shouldGuardHost", () => {
  const base = { authenticated: false, insecure: false, hostname: "0.0.0.0", inContainer: false };
  test("is on for a loopback bind and for a container, with no authentication", () => {
    expect(shouldGuardHost({ ...base, hostname: "127.0.0.1" })).toBe(true);
    expect(shouldGuardHost({ ...base, inContainer: true })).toBe(true);
  });
  test("is off with authentication, with ALINEOD_INSECURE, and for a host bind outside a container", () => {
    expect(shouldGuardHost({ ...base, inContainer: true, authenticated: true })).toBe(false);
    expect(shouldGuardHost({ ...base, inContainer: true, insecure: true })).toBe(false);
    expect(shouldGuardHost(base)).toBe(false);
  });
});
