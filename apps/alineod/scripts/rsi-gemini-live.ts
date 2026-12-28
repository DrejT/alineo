/** Isolated host turns and a synthetic Gemini experiment triggered by ledger evidence. */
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
});
const { startDaemon } = await import("../src/daemon");
const { evaluatePromotionGate } = await import("@alineo-labs/rsi");
let evaluated = 0;
const daemon = await startDaemon({
  hostname: "127.0.0.1",
  port: 0,
  agentPort: 0,
  async rsiEvaluator(_experiment, parent, candidate) {
    const started = performance.now();
    async function sample(prompt: string, value: number) {
      const response = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        {
          method: "POST",
          redirect: "error",
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": process.env.GEMINI_API_KEY!,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt + "\nReturn only the integer " + value + "." }] }],
          }),
          signal: AbortSignal.timeout(20_000),
        },
      );
      if (!response.ok) throw Error(`Gemini HTTP ${response.status}`);
      const result = (await response.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
        usageMetadata?: { totalTokenCount: number };
      };
      const found = Number(
        result.candidates?.[0]?.content?.parts
          ?.map((part) => part.text)
          .join("")
          .trim() === String(value),
      );
      return {
        bugs: 1,
        found,
        findings: 1,
        alarms: 0,
        tokens: result.usageMetadata?.totalTokenCount ?? 0,
      };
    }
    const baseline = [],
      improved = [];
    for (const value of [7, 11, 19]) {
      baseline.push(await sample(parent.prompt, value));
      improved.push(await sample(candidate.prompt, value));
    }
    evaluated++;
    return {
      gate: evaluatePromotionGate(baseline, improved),
      callsUsed: 6,
      tokensUsed: [...baseline, ...improved].reduce((sum, row) => sum + row.tokens, 0),
      verifyMs: Math.round(performance.now() - started),
    };
  },
});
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
  await request("/rsi/versions", {
    specName: "rsi-live",
    prompt: "Follow the task precisely.",
    strategies: [],
    bootstrapActive: true,
  });
  const first = await turn(false);
  assert.equal(first.result.outcome, "failed");
  assert.equal(first.value.lesson, "recover");
  await turn(false);
  for (let attempt = 0; !evaluated && attempt < 45; attempt++) await Bun.sleep(500);
  assert.equal(evaluated, 1, "experiment must finish before the periodic fallback");
  const { experiments } = await request<{ experiments: { status: string; callsUsed: number }[] }>(
    "/rsi/experiments?specName=rsi-live",
  );
  assert.deepEqual(
    experiments.map((exp) => [exp.status, exp.callsUsed]),
    [["completed", 6]],
  );
  const second = await turn(true);
  assert.equal(second.result.outcome, "success");
  assert.match(second.result.result ?? "", /execution reminder/i);
  assert.equal(second.value.turns, 3);
  assert.equal(second.value.failures, 2);
  assert.equal(second.value.lesson, "recover");
  await request(`/rsi/verify`, {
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
