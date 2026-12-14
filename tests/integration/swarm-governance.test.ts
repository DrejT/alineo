/**
 * Integration test for examples/swarm-governance: alineod clamps a spawn's budget, counts every
 * agent against its ancestor's cap, and records a child's permissions with its parent's as an
 * inherited layer, over real HTTP with real sandboxes.
 *
 * Starts `apps/alineod/server.ts` as a subprocess with a throwaway state directory. Needs an
 * OpenSandbox whose sandbox endpoints the host can reach: an `alineo init` server whose `eip` is
 * `host.docker.internal` (Docker bridge mode) hands out addresses the host cannot resolve, and
 * the lead never becomes ready. Makes no model call, so it needs no model key.
 *
 * Run with: bun test tests/integration/swarm-governance.test.ts --timeout 900000
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SERVER = join(import.meta.dir, "../../apps/alineod/server.ts");
const PORT = 48_000 + Math.floor(Math.random() * 1_000);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), "alineod-governance-"));

function agentSpec(name: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    harness: { id: "pi", version: "1.2.0" },
    model: { provider: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" },
    resources: { cpu: "500m", memory: "1Gi" },
    ...extra,
  };
}

/** The fields these tests read. Each route returns only some of them. */
interface Body {
  runId: string;
  rootAgentId: string;
  agentId: string;
  sandboxId?: string | null;
  outcome?: string | null;
  spawnBudget?: number | null;
  maxAgentsBudget?: number | null;
  permissions?: unknown;
  code?: string;
}

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(BASE + path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Body };
}

async function until(fn: () => Promise<boolean>, what: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn().catch(() => false)) return;
    await Bun.sleep(1_000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

let server: Subprocess | undefined;
let runId = "";
let leadId = "";

beforeAll(async () => {
  server = Bun.spawn(["bun", SERVER], {
    cwd: DATA,
    env: {
      ...process.env,
      ALINEOD_PORT: String(PORT),
      ALINEOD_DB_PATH: join(DATA, "alineod.db"),
      ALINEOD_SDK_LEDGER_PATH: join(DATA, "sdk-ledger.db"),
      ALINEOD_MEMORY_DB_PATH: join(DATA, "memory.db"),
      ALINEOD_WORK_DIR: join(DATA, "work"),
      // An `alineo init` OpenSandbox hands out container-internal endpoints; this test runs alineod
      // on the host, from a directory with no alineo.config.json, so say how to reach it.
      ALINEO_SERVER_URL: process.env.ALINEO_SERVER_URL ?? "http://localhost:8080",
      ALINEO_USE_SERVER_PROXY: process.env.OPEN_SANDBOX_SERVER_PROXY ?? "true",
      ALINEO_LOG_LEVEL: process.env.ALINEO_LOG_LEVEL ?? "info",
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  await until(async () => (await api("GET", "/health")).status === 200, "alineod to listen", 60_000);

  const run = await api("POST", "/runs", {
    spec: agentSpec("lead", {
      spawnDepth: 2,
      maxAgents: 2,
      permissions: { default: "ask", disabledTools: ["write"] },
    }),
  });
  expect(run.status).toBe(202);
  ({ runId, rootAgentId: leadId } = run.body);
  await until(
    async () => {
      const { body } = await api("GET", `/agents/${leadId}`);
      if (body.outcome) throw new Error(`lead ended: ${body.outcome}`);
      return Boolean(body.sandboxId);
    },
    "the lead's sandbox",
    600_000,
  );
}, 700_000);

afterAll(async () => {
  if (runId) await api("DELETE", `/runs/${runId}`).catch(() => {});
  server?.kill();
  rmSync(DATA, { recursive: true, force: true });
}, 300_000);

describe("swarm governance in alineod", () => {
  test("a child's budget is clamped and its permissions inherit the lead's", async () => {
    const res = await api("POST", `/runs/${runId}/agents`, {
      parentAgentId: leadId,
      spec: agentSpec("greedy", { permissions: { default: "allow", inherited: [] } }),
      budget: { spawnDepth: 50, maxAgents: 50 },
    });
    expect(res.status).toBe(202);
    const child = (await api("GET", `/agents/${res.body.agentId}`)).body;
    expect([child.spawnBudget, child.maxAgentsBudget]).toEqual([1, 1]);
    expect(child.permissions).toEqual({
      default: "allow",
      rules: [],
      disabledTools: [],
      restrictToTools: [],
      inherited: [{ default: "ask", rules: [], disabledTools: ["write"], restrictToTools: [] }],
    });
  });

  test("the lead's cap counts every agent below it", async () => {
    const second = await api("POST", `/runs/${runId}/agents`, {
      parentAgentId: leadId,
      spec: agentSpec("second"),
    });
    expect(second.status).toBe(202);
    const third = await api("POST", `/runs/${runId}/agents`, {
      parentAgentId: leadId,
      spec: agentSpec("third"),
    });
    expect(third.status).toBe(409);
    expect(third.body.code).toBe("LIMIT_EXCEEDED");
  });
});
