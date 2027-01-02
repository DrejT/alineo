/** Isolated real host loop. Only the second run receives a Gemini credential reference. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
if (!process.env.GEMINI_API_KEY) throw Error("Set GEMINI_API_KEY");
const dir = mkdtempSync(join(tmpdir(), "alineo-rsi-"));
Object.assign(process.env, {
  ALINEOD_DB_PATH: join(dir, "ledger.db"),
  ALINEOD_MEMORY_DB_PATH: join(dir, "memory.db"),
  ALINEOD_SDK_LEDGER_PATH: join(dir, "sdk.db"),
  ALINEOD_PI_SESSIONS_PATH: join(dir, "sessions.db"),
  ALINEOD_WORK_DIR: join(dir, "work"),
  ALINEOD_PI_LOOP: "host",
  ALINEOD_MEMORY_ENABLED: "true",
  ALINEOD_RSI_ENABLED: "true",
  ALINEOD_RSI_REQUIRE_VERIFY: "true",
  ALINEOD_RSI_SCOPE: "spec",
});
const { startDaemon } = await import("../src/daemon");
const daemon = await startDaemon({ hostname: "127.0.0.1", port: 0, agentPort: 0 });
const base = "http://127.0.0.1:" + daemon.port;
async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error(path + " HTTP " + response.status);
  return (await response.json()) as T;
}
async function turn(authorized: boolean) {
  const spec = {
    name: "rsi-live",
    resourceId: "rsi-demo",
    harness: "pi",
    model: { provider: "google", id: "gemini-2.5-flash" },
    env: authorized ? { GEMINI_API_KEY: "${GEMINI_API_KEY}" } : {},
  };
  const prompt = "Do not use tools. Reply with only the first two words of this user message.";
  const { rootAgentId: id } = await request<{ rootAgentId: string }>("/runs", { spec, prompt });
  for (let attempt = 0; attempt < 90; attempt++) {
    const result = await request<{ state: string; outcome: string; result?: string }>(
      "/agents/" + id + "/result",
    );
    if (result.state === "settled") {
      const { value } = await request<{
        value: { turns: number; failures: number; lesson: string; last: { seq: number } };
      }>("/agents/" + id + "/memory/alineo.rsi.v1");
      console.log(
        "RSI turn",
        value.turns,
        result.outcome,
        value.lesson,
        "ledger sequence",
        value.last.seq,
      );
      return { id, result, value };
    }
    await Bun.sleep(1000);
  }
  throw Error("Turn did not settle");
}
try {
  const first = await turn(false);
  assert.equal(first.result.outcome, "failed");
  assert.equal(first.value.lesson, "recover");
  const second = await turn(true);
  assert.equal(second.result.outcome, "success");
  assert.match(second.result.result ?? "", /execution reminder/i);
  assert.equal(second.value.turns, 2);
  assert.equal(second.value.failures, 1);
  assert.equal(second.value.lesson, "recover");
  await request("/rsi/verify", {
    agentId: second.id,
    targetSeq: second.value.last.seq,
    verify: "passed",
    verifiedBy: "verifier",
  });
  const verified = await request<{ value: { lesson: string } }>(
    `/agents/${second.id}/memory/alineo.rsi.v1`,
  );
  assert.equal(verified.value.lesson, "none");
  console.log("RSI Gemini lifecycle passed");
} finally {
  daemon.stop();
}
