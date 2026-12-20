/**
 * Sandbox as a tool (examples/alineod-sandbox-as-tool): with ALINEOD_PI_LOOP=host, a Pi agent's
 * loop runs in alineod, the sandbox is made at the first tool call, and the model key stays out of
 * it.
 *
 * Starts `apps/alineod/server.ts` as a subprocess with a throwaway state directory.
 *
 * Requires OpenSandbox running (alineo init) and NVIDIA_API_KEY in the environment, which the
 * spec's `env` resolves from alineod's own environment.
 *
 * Run with: NVIDIA_API_KEY=... bun test tests/integration/alineod-sandbox-as-tool.test.ts --timeout 600000
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.NVIDIA_API_KEY) {
  throw new Error(
    "NVIDIA_API_KEY env var is required to run tests/integration/alineod-sandbox-as-tool.test.ts",
  );
}

const SERVER = join(import.meta.dir, "../../apps/alineod/server.ts");
const PORT = 48_000 + Math.floor(Math.random() * 1_000);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(join(tmpdir(), "alineod-sandbox-as-tool-"));

const spec = {
  name: "sandbox-as-tool-test",
  harness: "pi",
  model: { provider: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" },
  env: { NVIDIA_API_KEY: "${NVIDIA_API_KEY}", GREETING: "hello-from-the-spec" },
  resources: { cpu: "1000m", memory: "2Gi" },
};

interface AgentView {
  state: string;
  sandboxId: string | null;
  provider: string | null;
}

async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status >= 400) throw new Error(`${method} ${path} → ${res.status}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

async function turnEnded(agentId: string): Promise<void> {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    const agent = await api<AgentView>("GET", `/agents/${agentId}`);
    if (agent.state === "done" || agent.state === "failed") return;
    await Bun.sleep(1_000);
  }
  throw new Error(`agent ${agentId}'s turn did not end`);
}

let server: Subprocess | undefined;
let runId: string | undefined;

beforeAll(async () => {
  server = Bun.spawn(["bun", SERVER], {
    cwd: DATA,
    env: {
      ...process.env,
      ALINEOD_PI_LOOP: "host",
      ALINEOD_PORT: String(PORT),
      ALINEOD_AGENT_PORT: String(PORT + 1),
      ALINEOD_AGENT_HOSTNAME: "127.0.0.1",
      ALINEOD_DB_PATH: join(DATA, "alineod.db"),
      ALINEOD_SDK_LEDGER_PATH: join(DATA, "sdk-ledger.db"),
      ALINEOD_WORK_DIR: join(DATA, "work"),
      ALINEOD_MEMORY_DB_PATH: join(DATA, "memory.db"),
      ALINEOD_PI_SESSIONS_PATH: join(DATA, "pi-sessions.db"),
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if ((await fetch(`${BASE}/health`).catch(() => null))?.ok) return;
    await Bun.sleep(500);
  }
  throw new Error("alineod did not start listening");
}, 90_000);

afterAll(async () => {
  if (runId) await api("DELETE", `/runs/${runId}`).catch(() => {});
  server?.kill();
  rmSync(DATA, { recursive: true, force: true });
});

describe("sandbox as a tool", () => {
  test("no sandbox until the first tool call, and the model key is not in it", async () => {
    const run = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
      spec,
      prompt: "Reply with exactly the word: ready. Do not use any tool.",
    });
    runId = run.runId;
    const id = run.rootAgentId;

    await turnEnded(id);
    expect((await api<AgentView>("GET", `/agents/${id}`)).sandboxId).toBeNull();

    await api("POST", `/agents/${id}/prompt`, {
      text:
        'Use bash to run exactly: echo "GREETING=$GREETING"; echo "NVIDIA_API_KEY=${NVIDIA_API_KEY:-unset}" . ' +
        "Then reply with the two lines it printed.",
    });
    await turnEnded(id);
    const agent = await api<AgentView>("GET", `/agents/${id}`);
    expect(agent.sandboxId).toBeTruthy();
    expect(agent.provider).toBe("opensandbox");

    // What the command printed, from the transcript, not from the model's reply.
    const transcript = await api<{
      turns: Array<{ messages: Array<{ role: string; text?: string }> }>;
    }>("GET", `/agents/${id}/transcript?full=1`);
    const output = transcript.turns
      .flatMap((t) => t.messages)
      .filter((m) => m.role === "tool")
      .map((m) => m.text ?? "")
      .join("\n");
    expect(output).toContain("GREETING=hello-from-the-spec");
    expect(output).toContain("NVIDIA_API_KEY=unset");
  }, 400_000);
});
