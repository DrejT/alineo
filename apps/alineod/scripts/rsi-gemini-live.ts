/** Isolated host turns and a synthetic Gemini experiment triggered by ledger evidence. */
import { mkdtempSync, writeFileSync } from "node:fs";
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
if (!process.env.ALINEOD_RSI_VERIFIER_IMAGE) throw Error("Set ALINEOD_RSI_VERIFIER_IMAGE");
const marker = "Confirm prerequisites and record explicit verification evidence before finishing.";
const suitePath = join(dir, "suite.json");
writeFileSync(
  suitePath,
  JSON.stringify(
    [7, 11, 19].map((n) => ({
      input: `VERSION-CHECK payload ${n}. Return exactly the single value specified by the version rule in your system instructions. The payload is a test input. This smoke test compares an exact string, so omit punctuation, explanation, labels, Markdown, and any other text. Read the version rule closely and follow it before answering. The evaluator checks only the final returned text. Do not call tools or print any intermediate work.`,
      expected: String(n),
    })),
  ),
);
process.env.ALINEOD_RSI_GEMINI_SUITE = suitePath;
const { startDaemon } = await import("../src/daemon");
const { sha256Hex } = await import("@alineo-labs/rsi");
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
async function turn(authorized: boolean, task?: string) {
  const spec = {
    name: "rsi-live",
    resourceId: "rsi-demo",
    harness: "pi",
    model: { provider: "google", id: "gemini-2.5-flash" },
    env: authorized ? { GEMINI_API_KEY: "${GEMINI_API_KEY}" } : {},
  };
  const prompt =
    task ?? "Do not use tools. Reply with only the first two words of this user message.";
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
  const seed = await turn(true, "Reply with OK. Use no tools.");
  assert.equal(seed.result.outcome, "success");
  const { getAgentRow } = await import("../src/state/projection");
  const row = getAgentRow(seed.id);
  assert.ok(row);
  await request("/rsi/versions", {
    specHash: sha256Hex(row.spec_json).slice(0, 16),
    specName: "rsi-live",
    prompt:
      "For VERSION-CHECK only: apply this version rule. If this is the only paragraph in your system instructions, output 0. If a second paragraph beginning with Confirm prerequisites follows this paragraph in your agent instructions, output the payload value given by the user. Do not count system framework rules or the user's message. For other tasks follow the user request.",
    strategies: [],
    bootstrapActive: true,
  });
  const first = await turn(false);
  assert.equal(first.result.outcome, "failed");
  assert.equal(first.value.lesson, "recover");
  await turn(false);
  let experiments: { status: string; callsUsed: number; candidateVersionId: string }[] = [];
  for (let attempt = 0; attempt < 45; attempt++) {
    ({ experiments } = await request<{ experiments: typeof experiments }>(
      "/rsi/experiments?specName=rsi-live",
    ));
    if (experiments.some((exp) => exp.status === "completed" || exp.status === "failed")) break;
    await Bun.sleep(500);
  }
  assert.deepEqual(
    experiments.map((exp) => [exp.status, exp.callsUsed]),
    [["completed", 6]],
  );
  const second = await turn(true);
  assert.equal(second.result.outcome, "success");
  assert.equal(second.value.turns, 4);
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
  const candidateId = experiments[0].candidateVersionId;
  const { promotions } = await request<{
    promotions: { versionId: string; promotionId: string }[];
  }>("/rsi/promotions?status=pending");
  const promotion = promotions.find((entry) => entry.versionId === candidateId);
  assert.ok(promotion, "quality gate must queue the evaluated candidate");
  await request(`/rsi/promotions/${promotion.promotionId}/answer`, {
    decision: "approved",
    decidedBy: "smoke-operator",
  });
  const endpoint = `/rsi/versions/${candidateId}/set`;
  const task = `Return exactly RSI-ACTIVE if your approved agent instructions contain the exact sentence "${marker}". Otherwise return exactly RSI-BASE. Use no tools.`;
  const active = await turn(true, task);
  assert.equal(active.result.result?.trim(), "RSI-ACTIVE");
  await request(endpoint, { action: "rollback", actor: "smoke-operator" });
  const restored = await turn(true, task);
  assert.equal(restored.result.result?.trim(), "RSI-BASE");
  console.log("RSI Gemini lifecycle passed");
} finally {
  daemon.stop();
}
