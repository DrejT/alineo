/**
 * Integration test for examples/alineod-egress-hold: a credential held for api.github.com is
 * denied at the sandbox's egress sidecar, the sidecar reports it through alineod's agent API,
 * alineod records `permission.requested`, and an answer through `POST /agents/:id/permission`
 * opens the host. Runs the example itself against `apps/alineod/server.ts`, started as a
 * subprocess with a throwaway state directory.
 *
 * Needs an `alineo init` OpenSandbox with `egress.mode = "dns+nft"`, NVIDIA_API_KEY (the agent
 * runs curl through a model), and network access to api.github.com. Sandboxes must reach this
 * host at ALINEOD_TEST_GATEWAY (default 172.17.0.1, the Docker bridge gateway). Skipped without
 * NVIDIA_API_KEY.
 *
 * Run with: bun test tests/integration/alineod-egress-hold.test.ts --timeout 1200000
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const SERVER = join(ROOT, "apps/alineod/server.ts");
const EXAMPLE = join(ROOT, "examples/alineod-egress-hold/index.ts");
const PORT = 48_000 + Math.floor(Math.random() * 1_000);
const AGENT_PORT = PORT + 1_000;
const GATEWAY = process.env.ALINEOD_TEST_GATEWAY ?? "172.17.0.1";
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), "alineod-egress-hold-"));
const hasModel = Boolean(process.env.NVIDIA_API_KEY);

let server: Subprocess | undefined;

beforeAll(async () => {
  if (!hasModel) return;
  server = Bun.spawn(["bun", SERVER], {
    cwd: DATA,
    env: {
      ...process.env,
      ALINEOD_PORT: String(PORT),
      ALINEOD_HOSTNAME: "127.0.0.1",
      // The agent API: where the sandbox's sidecar sends its deny webhook.
      ALINEOD_AGENT_PORT: String(AGENT_PORT),
      ALINEOD_AGENT_HOSTNAME: "0.0.0.0",
      ALINEOD_AGENT_URL: `http://${GATEWAY}:${AGENT_PORT}`,
      ALINEOD_DB_PATH: join(DATA, "alineod.db"),
      ALINEOD_SDK_LEDGER_PATH: join(DATA, "sdk-ledger.db"),
      ALINEOD_MEMORY_DB_PATH: join(DATA, "memory.db"),
      ALINEOD_WORK_DIR: join(DATA, "work"),
      ALINEO_SERVER_URL: process.env.ALINEO_SERVER_URL ?? "http://localhost:8080",
      ALINEO_USE_SERVER_PROXY: process.env.OPEN_SANDBOX_SERVER_PROXY ?? "true",
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if ((await fetch(`${BASE}/health`).catch(() => null))?.ok) return;
    await Bun.sleep(500);
  }
  throw new Error("alineod did not listen in time");
}, 90_000);

afterAll(() => {
  server?.kill();
  rmSync(DATA, { recursive: true, force: true });
});

describe("examples/alineod-egress-hold", () => {
  test.skipIf(!hasModel)(
    "a held host is denied, asked about through alineod, and reachable once approved",
    async () => {
      const proc = Bun.spawn(["bun", EXAMPLE], {
        env: { ...process.env, ALINEOD_URL: BASE },
        stdout: "pipe",
        stderr: "inherit",
      });
      const out = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);

      const line = (prefix: string) =>
        out.split("\n").find((l) => l.startsWith(prefix)) ?? `(no "${prefix}" line)`;
      // curl's code with no connection: the sidecar denied the name lookup.
      expect(line("before approval:")).toContain("000");
      expect(line("alineod recorded:")).toBe(
        "alineod recorded: network api.github.com (requestId egress:api.github.com)",
      );
      expect(line("approved once:")).toBe("approved once: 200");
      // GitHub answered: the host is open, and the demo credential is not a real token.
      expect(line("after approval:")).toContain("401");
    },
    1_100_000,
  );
});
