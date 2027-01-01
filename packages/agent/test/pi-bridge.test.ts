
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { NODE_BIN } from "./fixtures/node-bin";

/**
 * Drives the built bridge (`dist/pi-bridge.cjs`, from `src/bridge/pi-bridge.ts`)
 * against a stub `pi` process — covers the permission hold/route/resolve
 * protocol, batch-clear, and `/pending-permissions` without a sandbox.
 */

const dir = mkdtempSync(join(tmpdir(), "alineo-bridge-"));
const PORT = 3100 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;

// The bridge and the gate are built artifacts: run `bun run build` in packages/agent first.
const bridgeSrc = fileURLToPath(
  new URL("../dist/pi-bridge.cjs", import.meta.url),
);
const gatePath = fileURLToPath(
  new URL("../dist/pi-permission-gate.mjs", import.meta.url),
);

// Run a copy named `bridge.cjs`, so `node` treats it as CJS as it does in the sandbox root.
const bridgePath = join(
  mkdtempSync(join(tmpdir(), "alineo-bridge-bin-")),
  "bridge.cjs",
);
copyFileSync(bridgeSrc, bridgePath);

// Stub Pi: emits two permission dialogs for each prompt.
// It acknowledges permission responses but does not end the prompt.
const stubPi = `#!/usr/bin/env node
const rl = require("readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === "__probe__") { send({ id: "__probe__", type: "response", command: "get_state", success: true, data: { model: { id: "stub", api: "stub" } } }); return; }
  if (m.type === "prompt") {
    for (const n of [1, 2]) {
      send({ type: "extension_ui_request", id: "perm-" + n, method: "select",
        title: 'ALINEO_PERM {"tool":"bash","target":"cmd-' + n + '","title":"Run bash cmd-' + n + '"}',
        options: ["decide"] });
    }
    return;
  }
  if (m.type === "extension_ui_response") { send({ type: "__ui_ack__", id: m.id, value: m.value, cancelled: !!m.cancelled }); return; }
  if (m.id) send({ id: m.id, type: "response", success: true, data: null });
});
`;

const stubPath = join(dir, "stub-pi.js");
const configPath = join(dir, "alineo-pi.json");

let proc: ReturnType<typeof Bun.spawn>;
let bridgeStderr = "";

async function getJson<T>(url: string): Promise<T> {
  return (await (await fetch(url)).json()) as T;
}

async function waitForHealth() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      const body = (await r.json().catch(() => null)) as
        | { ok?: boolean }
        | null;

      if (r.ok && body?.ok) return;
    } catch {}

    await Bun.sleep(100);
  }

  throw new Error(
    `bridge did not become healthy\nBridge stderr:\n${bridgeStderr || "(no stderr output)"}`,
  );
}

type SseEvent = {
  type?: string;
  requestId?: string;
  decision?: { kind?: string };
};

/** Consume the permission SSE stream in the background, recording event objects. */
function openPermissionStream(sink: SseEvent[], signal: AbortSignal) {
  void (async () => {
    const res = await fetch(`${BASE}/permission-stream`, { signal });

    if (!res.body) return;

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";

        for (const line of lines) {
          if (line.startsWith("data: ") && line.slice(6).trim() !== "[DONE]") {
            try {
              sink.push(JSON.parse(line.slice(6)) as SseEvent);
            } catch {}
          }
        }
      }
    } catch {}
  })();
}

/** Start a prompt without opening /permission-stream, so permission timers remain active. */
function openPromptStream(sink: SseEvent[], signal: AbortSignal) {
  void (async () => {
    const res = await fetch(`${BASE}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "expire these approvals" }),
      signal,
    });

    if (!res.body) return;

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";

        for (const line of lines) {
          if (line.startsWith("data: ") && line.slice(6).trim() !== "[DONE]") {
            try {
              sink.push(JSON.parse(line.slice(6)) as SseEvent);
            } catch {}
          }
        }
      }
    } catch {}
  })();
}

async function until<T>(fn: () => T | undefined, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;

  while (Date.now() < deadline) {
    const v = fn();
    if (v !== undefined) return v;
    await Bun.sleep(50);
  }

  throw new Error("timeout waiting for condition");
}

beforeAll(async () => {
  writeFileSync(stubPath, stubPi);
  chmodSync(stubPath, 0o755);

  writeFileSync(
    configPath,
    JSON.stringify({ permissions: { default: "ask", rules: [] } }),
  );

  proc = Bun.spawn([NODE_BIN, bridgePath], {
    env: {
      ...process.env,
      ALINEO_TEST_PERMISSION_TIMEOUT_MS: "300",
      ALINEO_BRIDGE_PORT: String(PORT),
      ALINEO_PI_BIN: stubPath,
      ALINEO_PI_CONFIG: configPath,
      ALINEO_PERMISSION_GATE_PATH: gatePath,
      ALINEO_ENV_FILE: join(dir, "nonexistent-env"),
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  void (async () => {
    const reader = (proc.stderr as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bridgeStderr += decoder.decode(value, { stream: true });
    }
  })();

  await waitForHealth();
}, 15_000);

afterAll(() => {
  try {
    proc.kill();
  } catch {}

  rmSync(dir, { recursive: true, force: true });
});

describe("pi-bridge permission protocol", () => {
  it(
    "expires unattended permissions and emits expired events on the prompt stream",
    async () => {
      const ac = new AbortController();
      const events: SseEvent[] = [];

      // Deliberately do not open /permission-stream.
      openPromptStream(events, ac.signal);

      try {
        await until(
          () =>
            events.filter(
              (e) =>
                e.type === "permission_resolved" &&
                e.decision?.kind === "expired",
            ).length === 2
              ? true
              : undefined,
          5000,
        );

        const expired = events.filter(
          (e) =>
            e.type === "permission_resolved" &&
            e.decision?.kind === "expired",
        );

        expect(expired.map((e) => e.requestId).sort()).toEqual([
          "perm-1",
          "perm-2",
        ]);

        type PendingBody = {
          data: { pending: Array<{ requestId: string }> };
        };

        const pending = (
          await getJson<PendingBody>(`${BASE}/pending-permissions`)
        ).data.pending;

        expect(pending).toHaveLength(0);
      } finally {
        // The stub intentionally leaves the prompt active. Abort it so the
        // next test can start a fresh prompt on the same bridge process.
        await fetch(`${BASE}/abort`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }).catch(() => {});

        ac.abort();
      }
    },
    10_000,
  );

  it(
    "holds gate dialogs, routes them, resolves + batch-clears, tracks pending",
    async () => {
      const ac = new AbortController();
      const events: SseEvent[] = [];

      openPermissionStream(events, ac.signal);
      await Bun.sleep(200);

      // Kick a prompt so the stub emits perm-1 / perm-2.
      const promptAc = new AbortController();

      void fetch(`${BASE}/prompt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "go" }),
        signal: promptAc.signal,
      }).catch(() => {});

      await until(() =>
        events.filter((e) => e.type === "permission_request").length === 2
          ? true
          : undefined,
      );

      // Both pending, visible via /pending-permissions.
      type PendingBody = {
        data: { pending: Array<{ requestId: string; tool: string }> };
      };

      const pending = (
        await getJson<PendingBody>(`${BASE}/pending-permissions`)
      ).data.pending;

      expect(
        pending
          .map((p) => p.requestId)
          .sort((a, b) => a.localeCompare(b)),
      ).toEqual(["perm-1", "perm-2"]);

      expect(pending[0].tool).toBe("bash");

      // Unknown id → 404.
      const bad = await fetch(`${BASE}/permission-response`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: "nope",
          decision: { kind: "once" },
        }),
      });

      expect(bad.status).toBe(404);

      // Resolve perm-1 as always → perm-2 (same tool) batch-clears.
      const ok = await fetch(`${BASE}/permission-response`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: "perm-1",
          decision: { kind: "always" },
        }),
      });

      expect(ok.status).toBe(200);

      await until(() =>
        events.filter((e) => e.type === "permission_resolved").length === 2
          ? true
          : undefined,
      );

      const resolvedIds = events
        .filter((e) => e.type === "permission_resolved")
        .map((e) => e.requestId ?? "")
        .sort((a, b) => a.localeCompare(b));

      expect(resolvedIds).toEqual(["perm-1", "perm-2"]);

      // Nothing left pending.
      const after = (
        await getJson<PendingBody>(`${BASE}/pending-permissions`)
      ).data.pending;

      expect(after).toHaveLength(0);

      promptAc.abort();
      ac.abort();
    },
    20_000,
  );
});

describe("pi-bridge steer", () => {
  it(
    "refuses a steer when no turn is running, and accepts one while a turn runs",
    async () => {
      const port = PORT + 1000;
      const base = `http://127.0.0.1:${port}`;

      const steerProc = Bun.spawn([NODE_BIN, bridgePath], {
        env: {
          ...process.env,
          ALINEO_BRIDGE_PORT: String(port),
          ALINEO_PI_BIN: stubPath,
          ALINEO_PI_CONFIG: join(dir, "no-config.json"),
          ALINEO_ENV_FILE: join(dir, "nonexistent-env"),
        },
        stdout: "pipe",
        stderr: "pipe",
      });

      try {
        for (let i = 0; i < 100; i++) {
          try {
            const r = await fetch(`${base}/health`);
            if (((await r.json()) as { ok?: boolean }).ok) break;
          } catch {}

          await Bun.sleep(100);
        }

        const post = (path: string, body: unknown, signal?: AbortSignal) =>
          fetch(`${base}${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal,
          });

        // Idle: nothing to steer.
        const idle = await post("/steer", { message: "go left" });

        expect(idle.status).toBe(409);
        expect(((await idle.json()) as { error: string }).error).toBe(
          "no turn in progress",
        );

        // A turn is running (the stub never ends it): the steer reaches Pi and is acked.
        const ac = new AbortController();

        void post("/prompt", { message: "work" }, ac.signal).catch(() => {});
        await Bun.sleep(300);

        const live = await post("/steer", { message: "go left" });

        expect(live.status).toBe(200);

        ac.abort();
      } finally {
        steerProc.kill();
      }
    },
    20_000,
  );
});
