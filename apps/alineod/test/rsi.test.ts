import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluatePromotionGate, sha256Hex } from "@alineo-labs/rsi";
import { readResult } from "../src/engine/results";
import { appendRow, db as stateDb, readAgentEvents } from "../src/state/db";
import { loadRsiBudgetRecords, loadRsiCheckpoint, replayRows } from "../src/state/rsi-store";
import { buildMemory, installMemoryForTests, resetMemoryForTests } from "../src/engine/memory";
import {
  configureRsiSandbox,
  flushRsi,
  getRsiOrchestrator,
  getRsiVerifier,
  guidedMessage,
  recordVerification,
  resetRsiOrchestratorForTests,
  startRsi,
} from "../src/engine/rsi";
import { replayRsiFromLedger } from "../src/engine/rsi-events";
import { createAuditorEvaluator } from "../src/engine/rsi-auditor";
import { driveTurn } from "../src/engine/stream";
import { app, call, events, startRun, spec, wipeState } from "./helpers";
import { fakeSdk } from "./fakes";

const ref = { resourceId: "feedback", teamId: "blue" };
const key = "alineo.rsi.v1";
let stop: (() => void) | undefined;

beforeEach(() => {
  wipeState();
  resetRsiOrchestratorForTests();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  fakeSdk.reset();
  resetMemoryForTests();
});

const db = () => join(mkdtempSync(join(tmpdir(), "alineo-rsi-test-")), "memory.db");

test("tool failures survive memory reopen, stay scoped, emit ledger guidance, and require verify to clear", async () => {
  const dbPath = db();
  const store = buildMemory({ dbPath });
  installMemoryForTests(store);
  stop = startRsi(store, { requireVerification: true, scopeMode: "spec" });
  const a = await startRun({ spec: spec("review", ref) });
  a.root.turn = {
    events: [
      {
        type: "tool_end",
        toolName: "read",
        toolCallId: "t1",
        isError: true,
        result: "private data",
      },
    ],
  };
  await driveTurn(a.rootAgentId, "first task");
  await flushRsi();
  expect(await guidedMessage(a.rootAgentId, "second")).toContain("arguments");
  const memory = await store.working.get(ref, key);
  expect(memory).toMatchObject({
    version: 2,
    turns: 1,
    lesson: "check-tool",
    last: {
      runId: a.runId,
      toolErrors: 1,
      seq: events(a.runId).find((e) => e.event === "agent.ended")?.seq,
    },
  });
  expect(JSON.stringify(memory)).not.toContain("private data");

  stop();
  const reopened = buildMemory({ dbPath });
  installMemoryForTests(reopened);
  stop = startRsi(reopened, { requireVerification: true, scopeMode: "spec" });

  const other = await startRun({ spec: spec("review", { ...ref, teamId: "red" }) });
  expect(await guidedMessage(other.rootAgentId, "next")).toBe("next");

  const b = await startRun({ spec: spec("review", ref) });
  await driveTurn(b.rootAgentId, "second task");
  await flushRsi();
  expect(b.root.prompts[0]).toContain("arguments");
  expect(events(b.runId).find((e) => e.event === "agent.prompted")?.message).toBe("second task");

  // C4: guidance application is durably recorded in the ledger without leaking prompt text.
  const guidanceEvent = events(b.runId).find((e) => e.event === "rsi.guidance_applied");
  expect(guidanceEvent).toMatchObject({
    status: "applied",
    lesson: "check-tool",
  });
  expect(JSON.stringify(guidanceEvent)).not.toContain("second task");

  // C1: unverified turn completion must NOT clear the lesson.
  expect(await guidedMessage(b.rootAgentId, "third")).toContain("arguments");

  // Explicit verification pass clears the lesson.
  await recordVerification(b.rootAgentId, {
    verify: "passed",
    verifiedBy: "human",
    targetSeq: readAgentEvents(b.rootAgentId, "agent.ended").at(-1)!.seq,
  });
  expect(await guidedMessage(b.rootAgentId, "third")).toBe("third");
  expect(await reopened.working.get(ref, key)).toMatchObject({ lesson: "none" });
});

test("replayRsiFromLedger rebuilds turn/tool-error state from durable ledger (C6)", async () => {
  const store = buildMemory({ dbPath: db() });
  installMemoryForTests(store);
  const a = await startRun({ spec: spec("replay-spec", ref) });
  a.root.turn = {
    events: [
      { type: "tool_end", toolName: "bash", toolCallId: "t1", isError: true, result: "boom" },
    ],
  };
  await driveTurn(a.rootAgentId, "fail once");
  const seen: Array<{ toolErrors: number; outcome: string }> = [];
  const count = replayRsiFromLedger((ev) => seen.push(ev), new Map());
  expect(count).toBeGreaterThanOrEqual(1);
  expect(seen.some((e) => e.toolErrors === 1)).toBe(true);
});

test("agent scope mode isolates siblings sharing a spec (C3)", async () => {
  const store = buildMemory({ dbPath: db() });
  installMemoryForTests(store);
  stop = startRsi(store, { scopeMode: "agent", requireVerification: true });
  const a = await startRun({ spec: spec("sibling", ref) });
  const b = await startRun({ spec: spec("sibling", ref) });
  a.root.turn = {
    events: [
      { type: "tool_end", toolName: "read", toolCallId: "t1", isError: true, result: "err" },
    ],
  };
  await driveTurn(a.rootAgentId, "task a");
  await flushRsi();
  expect(await guidedMessage(a.rootAgentId, "next")).toContain("arguments");
  expect(await guidedMessage(b.rootAgentId, "next")).toBe("next");
});

test("no instructions are added when memory or the observer is disabled", async () => {
  const agent = await startRun();
  stop = startRsi(undefined);
  await driveTurn(agent.rootAgentId, "unchanged");
  expect(agent.root.prompts).toEqual(["unchanged"]);
});

test("storage errors do not interrupt execution", async () => {
  const store = buildMemory({ dbPath: db() });
  store.working.get = () => Promise.reject(Error("unavailable"));
  stop = startRsi(store);
  const agent = await startRun();
  await driveTurn(agent.rootAgentId, "still works");
  expect(agent.root.prompts).toEqual(["still works"]);
  expect(
    events(agent.runId).some((e) => e.event === "agent.ended" && e.outcome === "success"),
  ).toBe(true);
});

test("RSI routes expose dashboard, version registry, rollback, budget, and verification", async () => {
  const summary = await call("GET", "/rsi/summary");
  expect(summary.status).toBe(200);
  expect(summary.body).toHaveProperty("budget");
  expect(summary.body).toHaveProperty("activeVersions");

  const dashRes = await app.handle(new Request("http://alineod.test/rsi/dashboard"));
  expect(dashRes.status).toBe(200);
  expect(await dashRes.text()).toContain("Alineo RSI Monitoring Dashboard");

  const v1 = await call("POST", "/rsi/versions", {
    specName: "api-reviewer",
    prompt: "v1 prompt",
    bootstrapActive: true,
  });
  expect(v1.status).toBe(201);

  const v2 = await call("POST", "/rsi/versions", {
    specName: "api-reviewer",
    prompt: "v2 prompt",
    parentVersionId: v1.body.versionId,
  });
  expect(v2.status).toBe(201);
  const bypass = await call("POST", `/rsi/versions/${v1.body.versionId}/set`, {
    action: "rollback",
    targetVersionId: v2.body.versionId,
  });
  expect(bypass.status).toBe(409);
  expect(getRsiOrchestrator().registry.getActive("api-reviewer")?.versionId).toBe(
    v1.body.versionId,
  );

  const approve = await call("POST", `/rsi/versions/${v2.body.versionId}/set`, {
    action: "approve",
    actor: "reviewer",
  });
  expect(approve.status).toBe(200);

  const promote = await call("POST", `/rsi/versions/${v2.body.versionId}/set`, {
    action: "promote",
  });
  expect(promote.status).toBe(200);
  expect(promote.body.active.versionId).toBe(v2.body.versionId);

  const rollback = await call("POST", `/rsi/versions/${v2.body.versionId}/set`, {
    action: "rollback",
  });
  expect(rollback.status).toBe(200);
  expect(rollback.body.restored.versionId).toBe(v1.body.versionId);

  const budget = await call("POST", "/rsi/budget", { maxTokensPerDay: 10000 });
  expect(budget.status).toBe(200);
  expect(budget.body.policy.maxTokensPerDay).toBe(10000);

  // Version registry audit events are emitted durably on the ledger under scope "rsi".
  const versionEvents = events("rsi").filter((e) => e.event === "rsi.version_changed");
  expect(versionEvents.map((e) => e.action)).toEqual([
    "registered",
    "registered",
    "approved",
    "promoted",
    "rolled_back",
  ]);

  // Verify endpoint + sanitized kettl trace export.
  const store = buildMemory({ dbPath: db() });
  installMemoryForTests(store);
  stop = startRsi(store, { requireVerification: true, scopeMode: "spec", replay: true });
  const run = await startRun({ spec: spec("trace-spec", ref) });
  await driveTurn(run.rootAgentId, "secret prompt content");
  const verdict = {
    agentId: run.rootAgentId,
    verify: "passed",
    verifiedBy: "human",
    targetSeq: readAgentEvents(run.rootAgentId, "agent.ended").at(-1)!.seq,
  };
  expect(
    (await call("POST", "/rsi/verify", { ...verdict, targetSeq: verdict.targetSeq + 1 })).status,
  ).toBe(409);
  expect((await call("POST", "/rsi/verify", { ...verdict, verifiedBy: "verifier" })).status).toBe(
    400,
  );
  const verifyRes = await call("POST", "/rsi/verify", verdict);
  expect(verifyRes.status).toBe(200);
  expect((await call("POST", "/rsi/verify", verdict)).status).toBe(409);
  const traces = await call("GET", "/rsi/traces?limit=50");
  expect(traces.status).toBe(200);
  expect(traces.body.traces.some((t: { event: string }) => t.event === "rsi.turn_verified")).toBe(
    true,
  );
  expect(JSON.stringify(traces.body)).not.toContain("secret prompt content");
  expect(summary.body.capabilities).toMatchObject({ hasEvaluator: false, hasSandbox: false });
});

test("the configured verifier cannot turn unchecked output into a passing verdict", async () => {
  expect(getRsiVerifier()).toBeUndefined();
  configureRsiSandbox({ observe: async () => new Map([["a.py", [1]]]) });
  const verifier = getRsiVerifier();
  const target = { agentId: "a", runId: "r", files: { "a.py": "print(1)" } };
  expect((await verifier?.verify(target))?.verify).toBe("unverified");
  expect((await verifier?.verify({ ...target, expected: new Map([["a.py", [1]]]) }))?.verify).toBe(
    "passed",
  );
  configureRsiSandbox(undefined);
});

test("a failed activation preserves the current version and the pending promotion", async () => {
  const o = getRsiOrchestrator();
  const base = o.registry.register({ specName: "atomic", prompt: "old", bootstrapActive: true });
  const next = o.registry.register({
    specName: "atomic",
    prompt: "new",
    parentVersionId: base.versionId,
  });
  const sample = { bugs: 2, found: 1, findings: 1, alarms: 0, tokens: 100 };
  const request = o.promotions.submit({
    experimentId: "atomic",
    versionId: next.versionId,
    parentVersionId: base.versionId,
    specName: "atomic",
    rollbackReady: true,
    gate: evaluatePromotionGate([sample], [{ ...sample, found: 2, findings: 2 }], { minPairs: 1 }),
  });
  o.registry.approve(next.versionId, "reviewer");
  const path = `/rsi/promotions/${request.promotionId}/answer`;
  const answer = { decision: "approved", decidedBy: "operator" };
  stateDb.run(`CREATE TEMP TRIGGER fail_activation BEFORE UPDATE ON rsi_versions
    WHEN NEW.status = 'active' BEGIN SELECT RAISE(ABORT, 'write failure'); END`);
  try {
    expect((await call("POST", path, answer)).status).toBe(409);
    expect(o.registry.getActive("atomic")?.versionId).toBe(base.versionId);
    expect(o.promotions.get(request.promotionId)?.status).toBe("pending");
  } finally {
    stateDb.run("DROP TRIGGER fail_activation");
  }
  expect((await call("POST", path, answer)).status).toBe(200);
  expect(o.registry.getActive("atomic")?.versionId).toBe(next.versionId);
  expect(o.promotions.get(request.promotionId)?.status).toBe("approved");
});

const heldOut = [
  { id: "retry", diff: "+ const retries = -1;", expected: ["retry-count"] },
  { id: "label", diff: "+ const label = '';", expected: ["empty-label"] },
  { id: "clean", diff: "+ const retries = 3;", expected: [] },
];

test("scores held-out diffs, approves the candidate, and restores the baseline prompt on rollback", async () => {
  const specName = "pr-security-auditor";
  const evaluator = createAuditorEvaluator({
    specName,
    heldOut,
    developmentIds: ["training"],
    complete: async ({ prompt, diff, maxTokens, signal }) => {
      expect(maxTokens).toBe(1000);
      expect(signal.aborted).toBe(false);
      const candidate = prompt.includes("Confirm prerequisites");
      const finding = diff.includes("-1")
        ? "retry-count"
        : diff.includes("''")
          ? "empty-label"
          : null;
      return {
        tokens: 20,
        output: candidate ? JSON.stringify(finding ? [finding] : []) : "invalid json",
      };
    },
  });
  const store = buildMemory({ dbPath: db() });
  installMemoryForTests(store);
  stop = startRsi(store, { evaluator });
  const o = getRsiOrchestrator();
  const baseline = o.registry.register({
    specName,
    prompt: "Review the diff.",
    bootstrapActive: true,
  });
  for (const seq of [1, 2]) {
    o.observeTurn(specName, {
      agentId: `a${seq}`,
      runId: `r${seq}`,
      seq,
      outcome: "failed",
      toolErrors: 0,
    });
  }
  const cycle = await call("POST", "/rsi/experiments", { specName });
  expect(cycle.status).toBe(200);
  const report = cycle.body.planned[0].evaluationReport;
  expect(report.rows).toHaveLength(3);
  expect(
    report.rows.map((row: { before: { valid: boolean; bugs: number } }) => [
      row.before.valid,
      row.before.bugs,
    ]),
  ).toEqual([
    [false, 1],
    [false, 1],
    [false, 0],
  ]);
  expect(report.gate).toMatchObject({
    before: { recall: 0, alarms: 0 },
    after: { recall: 1, alarms: 0 },
    recommendation: "human-review",
  });
  expect(loadRsiBudgetRecords().reduce((sum, record) => sum + record.calls, 0)).toBe(6);
  expect(o.budget.snapshot()).toMatchObject({ tokensUsed24h: 120, callsUsed24h: 6 });
  const freshPrompt = async () => {
    const run = await startRun({
      spec: spec(specName),
      prompt: "Review this PR.",
      useActiveRsiPrompt: true,
    });
    for (let i = 0; i < 100 && run.root.prompts.length === 0; i++) await Bun.sleep(10);
    return run.root.prompts[0];
  };
  expect(await freshPrompt()).toBe("Review the diff.\n\nReview this PR.");
  const request = cycle.body.promotions[0];
  expect(
    (
      await call("POST", `/rsi/promotions/${request.promotionId}/answer`, {
        decision: "approved",
        decidedBy: "test-operator",
      })
    ).status,
  ).toBe(200);
  expect(await freshPrompt()).toContain("Confirm prerequisites");
  expect(
    (
      await call("POST", `/rsi/versions/${request.versionId}/set`, {
        action: "rollback",
        targetVersionId: baseline.versionId,
      })
    ).status,
  ).toBe(200);
  expect(await freshPrompt()).toBe("Review the diff.\n\nReview this PR.");
});

test("rejects overlapping evaluation fixtures before any completion", () => {
  expect(() =>
    createAuditorEvaluator({
      specName: "auditor",
      heldOut,
      developmentIds: ["clean"],
      complete: async () => {
        throw new Error("unexpected completion");
      },
    }),
  ).toThrow(/development fixture/);
});

test("an over-budget completion stops the experiment and keeps its dispatch charged", async () => {
  const specName = "metered-auditor";
  let calls = 0;
  const evaluator = createAuditorEvaluator({
    specName,
    heldOut,
    developmentIds: [],
    complete: async ({ maxTokens }) => {
      calls++;
      return { output: "[]", tokens: maxTokens + 1 };
    },
  });
  stop = startRsi(buildMemory({ dbPath: db() }), { evaluator });
  const o = getRsiOrchestrator();
  o.registry.register({ specName, prompt: "Review the diff.", bootstrapActive: true });
  for (const seq of [1, 2]) {
    o.observeTurn(specName, {
      agentId: "a",
      runId: `r${seq}`,
      seq,
      outcome: "failed",
      toolErrors: 0,
    });
  }
  const cycle = await call("POST", "/rsi/experiments", { specName });
  expect(cycle.body.planned[0]).toMatchObject({
    status: "failed",
    error: "Completion exceeded its token envelope",
  });
  expect(cycle.body.promotions).toEqual([]);
  expect(calls).toBe(1);
  expect(o.budget.snapshot()).toMatchObject({
    tokensUsed24h: 1000,
    callsUsed24h: 1,
    activeExperiments: 0,
  });
});

test("the evaluator signals cancellation at the reserved deadline", async () => {
  let signal: AbortSignal | undefined;
  const o = getRsiOrchestrator();
  const version = o.registry.register({ specName: "timeout", prompt: "review" });
  const evaluator = createAuditorEvaluator({
    specName: "timeout",
    heldOut,
    developmentIds: [],
    complete: (request) => {
      signal = request.signal;
      return new Promise(() => {});
    },
  });
  const { planExperiment } = await import("@alineo-labs/rsi");
  for (const seq of [1, 2]) {
    o.observeTurn("timeout", {
      agentId: "a",
      runId: `r${seq}`,
      seq,
      outcome: "failed",
      toolErrors: 0,
    });
  }
  const opportunity = o.clusterer.detectOpportunities()[0]!;
  const { experiment } = planExperiment(opportunity, version, o.budget);
  await expect(
    evaluator(experiment!, version, version, {
      tokens: 6000,
      calls: 6,
      verifyMs: 20,
      charge: () => () => {},
    }),
  ).rejects.toThrow(/deadline exceeded/);
  expect(signal?.aborted).toBe(true);
});

test("internal verifier records only a verdict for the matching result artifact", async () => {
  const run = await startRun();
  await driveTurn(run.rootAgentId, "Review the diff.");
  const targetSeq = readAgentEvents(run.rootAgentId, "agent.ended").at(-1)!.seq;
  const artifact = readResult(run.rootAgentId);
  expect(artifact).toBeTruthy();
  const input = { verify: "passed", verifiedBy: "verifier", targetSeq } as const;
  await expect(
    recordVerification(run.rootAgentId, { ...input, artifactDigest: sha256Hex("other report") }),
  ).rejects.toThrow(/artifact does not match/);
  const artifactDigest = sha256Hex(artifact!);
  await recordVerification(run.rootAgentId, { ...input, artifactDigest });
  expect(events(run.runId).at(-1)).toMatchObject({
    event: "rsi.turn_verified",
    targetSeq,
    artifactDigest,
  });
});

test("startRsi with replay=true restores unresolved state from durable ledger (C6)", async () => {
  const store = buildMemory({ dbPath: db() });
  installMemoryForTests(store);
  const a = await startRun({ spec: spec("boot-replay", ref) });
  a.root.turn = {
    events: [
      { type: "tool_end", toolName: "bash", toolCallId: "t1", isError: true, result: "boom" },
    ],
  };
  await driveTurn(a.rootAgentId, "before restart");
  stop = startRsi(store, { replay: true, requireVerification: true, scopeMode: "spec" });
  await flushRsi();
  expect(await guidedMessage(a.rootAgentId, "after restart")).toContain("arguments");
});

test("a real experiment cycle persists spend and policy overrides across restarts", async () => {
  stop = startRsi(buildMemory({ dbPath: db() }), {
    evaluator: async () => ({
      gate: evaluatePromotionGate([], []),
      tokensUsed: 240000,
      callsUsed: 6,
      verifyMs: 123,
    }),
  });
  const o = getRsiOrchestrator();
  o.registry.register({ specName: "metered", prompt: "initial", bootstrapActive: true });
  for (const seq of [1, 2]) {
    o.observeTurn("metered", {
      runId: "run",
      agentId: "agent",
      seq,
      outcome: "failed",
      toolErrors: 1,
    });
  }
  await call("POST", "/rsi/budget", { maxTokensPerDay: 250000, maxCallsPerDay: 21 });
  await call("POST", "/rsi/budget", { maxVerifyMsPerDay: 9000 });
  const cycle = await call("POST", "/rsi/experiments", { specName: "metered" });
  expect(cycle.body.planned[0].status).toBe("completed");
  stop();
  stop = undefined;
  for (let i = 0; i < 2; i++) {
    resetRsiOrchestratorForTests();
    const budget = getRsiOrchestrator().budget;
    expect(budget.snapshot()).toMatchObject({
      tokensUsed24h: 240000,
      callsUsed24h: 6,
      verifyMsUsed24h: 123,
      policy: { maxTokensPerDay: 250000, maxCallsPerDay: 21, maxVerifyMsPerDay: 9000 },
    });
    expect(budget.canSpend({ experimentId: "new", estimatedTokens: 10001 }).reason).toBe(
      "token_limit",
    );
    expect(loadRsiBudgetRecords()).toHaveLength(1);
  }
});

test("boot replay counts one failure once and keeps the verified lesson across 40 runs", async () => {
  const dbPath = db();
  const runs = [];
  for (let i = 0; i < 40; i++) {
    const run = await startRun({ spec: spec("many", ref) });
    runs.push(run);
    appendRow(run.runId, run.rootAgentId, "agent.ended", {
      outcome: i === 0 ? "failed" : "success",
    });
  }
  const last = runs[39]!;
  const verdict = appendRow(last.runId, last.rootAgentId, "rsi.turn_verified", {
    verify: "passed",
    verifiedBy: "human",
  });
  for (let i = 0; i < 3; i++) {
    resetRsiOrchestratorForTests();
    const store = buildMemory({ dbPath });
    stop = startRsi(store, { replay: true, scopeMode: "spec" });
    await flushRsi();
    expect(await store.working.get(ref, key)).toMatchObject({
      turns: 41,
      failures: 1,
      lesson: "none",
      last: { seq: verdict.seq },
    });
    expect(
      getRsiOrchestrator()
        .clusterer.list("many")
        .map((c) => c.count),
    ).toEqual([1]);
    expect(getRsiOrchestrator().clusterer.detectOpportunities()).toHaveLength(0);
    const saved = loadRsiCheckpoint("spec");
    expect(saved.seq).toBe(verdict.seq);
    expect([...replayRows(saved.seq)]).toEqual([]);
    stop();
    stop = undefined;
  }
});

test("a checkpoint preserves unfinished tool errors and replays only the next settlement", async () => {
  const store = buildMemory({ dbPath: db() });
  const a = await startRun({ spec: spec("pending", ref) });
  const b = await startRun({ spec: spec("pending", ref) });
  appendRow(a.runId, a.rootAgentId, "tool.ended", { isError: true });
  const fail = appendRow(b.runId, b.rootAgentId, "agent.ended", { outcome: "failed" });
  stop = startRsi(store, { replay: true, scopeMode: "spec" });
  await flushRsi();
  expect(getRsiOrchestrator().clusterer.list("pending")[0]?.lastSeenAt).toBe(fail.ts);
  stop();
  resetRsiOrchestratorForTests();
  appendRow(a.runId, a.rootAgentId, "agent.ended", { outcome: "success" });
  stop = startRsi(store, { replay: true, scopeMode: "spec" });
  await flushRsi();
  expect(await store.working.get(ref, key)).toMatchObject({
    turns: 2,
    lesson: "check-tool",
    last: { toolErrors: 1 },
  });
});
