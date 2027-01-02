import { expect, test } from "vitest";
import {
  BudgetTracker,
  FailureClusterer,
  HeldOutSuiteManager,
  IsolatedTurnVerifier,
  PromotionQueue,
  RsiOrchestrator,
  StrategyExecutor,
  VersionRegistry,
  describeStrategy,
  evaluatePromotionGate,
  importMarketplacePattern,
  publishMarketplacePatterns,
  runRepoEvaluation,
  type Strategy,
} from "@alineo-labs/rsi";
import { runGuidanceAblation } from "../src/rsi-ablation.ts";

test("BudgetTracker enforces token, call, verifyMs, and concurrency limits", () => {
  const budget = new BudgetTracker({
    maxTokensPerExperiment: 1000,
    maxTokensPerDay: 1500,
    maxCallsPerExperiment: 5,
    maxCallsPerDay: 8,
    maxVerifyMsPerDay: 500,
    maxConcurrentExperiments: 1,
  });
  expect(
    budget.canSpend({ experimentId: "e1", estimatedTokens: 800, estimatedCalls: 3 }).allowed,
  ).toBe(true);
  expect(budget.canSpend({ experimentId: "e1", estimatedTokens: 1200 }).reason).toBe("token_limit");
  expect(budget.acquire("e1").allowed).toBe(true);
  expect(budget.canSpend({ experimentId: "e2", estimatedTokens: 100 }).reason).toBe(
    "concurrency_limit",
  );
  budget.release("e1");
  budget.record({ experimentId: "e1", tokens: 900, calls: 4, verifyMs: 300, ts: Date.now() });
  expect(budget.canSpend({ experimentId: "e2", estimatedTokens: 700 }).reason).toBe("token_limit");
  budget.updatePolicy({ maxTokensPerDay: 1800 });
  expect(budget.getRecords()).toHaveLength(1);
  expect(budget.canSpend({ experimentId: "e2", estimatedTokens: 700 }).allowed).toBe(true);
  expect(
    budget.canSpend({ experimentId: "e2", estimatedTokens: 100, estimatedVerifyMs: 300 }).reason,
  ).toBe("verify_time_limit");
});

test("VersionRegistry supports approval gating, promotion, diff, and rollback", () => {
  const registry = new VersionRegistry();
  const base = registry.register({ specName: "reviewer", prompt: "v1", bootstrapActive: true });
  const cand = registry.register({
    specName: "reviewer",
    prompt: "v2",
    parentVersionId: base.versionId,
  });
  expect(() => registry.promote(cand.versionId)).toThrow(/approved/);
  expect(() => registry.rollback("reviewer", cand.versionId)).toThrow(/candidate/);
  expect(registry.getActive("reviewer")?.versionId).toBe(base.versionId);
  registry.approve(cand.versionId, "human", "digest-1");
  const promoted = registry.promote(cand.versionId);
  expect(promoted.active.versionId).toBe(cand.versionId);
  expect(promoted.previous?.versionId).toBe(base.versionId);
  expect(registry.diff(base.versionId, cand.versionId).promptChanged).toBe(true);
  const rolled = registry.rollback("reviewer");
  expect(rolled.restored.versionId).toBe(base.versionId);
  expect(rolled.rolledBack.versionId).toBe(cand.versionId);
  expect(registry.getActive("reviewer")?.versionId).toBe(base.versionId);
});

test("concurrent experiments cannot reserve the same remaining daily budget", () => {
  const budget = new BudgetTracker({ maxTokensPerDay: 100, maxConcurrentExperiments: 2 });
  expect(budget.acquire("first", 100, { estimatedTokens: 60 }).allowed).toBe(true);
  expect(budget.acquire("second", 100, { estimatedTokens: 60 }).reason).toBe("token_limit");
  expect(budget.acquire("first", 100).reason).toBe("concurrency_limit");
  budget.release("first");
  expect(budget.acquire("second", 100, { estimatedTokens: 60 }).allowed).toBe(true);
});

test("approval does not replace a baseline that changed after evaluation", () => {
  const o = new RsiOrchestrator();
  const base = o.registry.register({ specName: "stale", prompt: "old", bootstrapActive: true });
  const candidate = o.registry.register({
    specName: "stale",
    prompt: "candidate",
    parentVersionId: base.versionId,
  });
  const other = o.registry.register({
    specName: "stale",
    prompt: "other",
    parentVersionId: base.versionId,
  });
  const sample = { bugs: 2, found: 1, findings: 1, alarms: 0, tokens: 100 };
  const request = o.promotions.submit({
    experimentId: "stale",
    versionId: candidate.versionId,
    parentVersionId: base.versionId,
    specName: "stale",
    rollbackReady: true,
    gate: evaluatePromotionGate([sample], [{ ...sample, found: 2, findings: 2 }], { minPairs: 1 }),
  });
  o.registry.approve(other.versionId, "operator");
  o.registry.promote(other.versionId);
  expect(() => o.approveAndPromote(request.promotionId, "operator")).toThrow(
    /baseline is no longer active/,
  );
  expect(o.registry.getActive("stale")?.versionId).toBe(other.versionId);
  expect(o.promotions.get(request.promotionId)?.status).toBe("pending");
});

test("FailureClusterer ranks opportunities from structured failures without raw text", () => {
  const clusterer = new FailureClusterer();
  clusterer.observe({
    specName: "reviewer",
    evidence: { runId: "r1", agentId: "a1", seq: 1, outcome: "failed", toolErrors: 1 },
  });
  clusterer.observe({
    specName: "reviewer",
    evidence: { runId: "r2", agentId: "a2", seq: 2, outcome: "failed", toolErrors: 1 },
  });
  clusterer.observe({
    specName: "reviewer",
    evidence: {
      runId: "r1",
      agentId: "a1",
      seq: 3,
      outcome: "success",
      toolErrors: 0,
      verify: "failed",
      verifiedBy: "verifier",
    },
  });
  clusterer.observe({
    specName: "reviewer",
    evidence: {
      runId: "r2",
      agentId: "a2",
      seq: 4,
      outcome: "success",
      toolErrors: 0,
      verify: "failed",
      verifiedBy: "verifier",
    },
  });
  const opps = clusterer.detectOpportunities();
  expect(opps).toHaveLength(2);
  expect(opps[0]?.kind).toBe("verify-failed");
  expect(opps[0]?.recommendedAction).toBe("strategy-check");
});

test("StrategyExecutor requires sandbox by default and runs advisory checks safely", async () => {
  const strategy: Strategy = {
    pattern: "Add # to x.",
    hypotheses: [{ input: "identity", op: "add" }],
    origin: "seed.py",
  };
  const files = { "a.py": 'def f(x):\n    """Add 2 to x."""\n    return x + 1\n' };
  const unsandboxed = new StrategyExecutor();
  const denied = await unsandboxed.execute([strategy], files, []);
  expect(denied.sandboxed).toBe(false);
  expect(denied.error).toContain("sandbox required");

  const sandboxed = new StrategyExecutor({
    observe: async () => new Map([["a.py", Array.from({ length: 201 }, (_, i) => i - 100 + 1)]]),
  });
  const ok = await sandboxed.execute([strategy], files, [
    { file: "a.py", line: 3, x: 0, actual: 1, expected: 2, issue: "prior" },
  ]);
  expect(ok.sandboxed).toBe(true);
  expect(ok.mode).toBe("advisory");
  expect(ok.preserved).toContain("a.py");
  expect(ok.findings.some((f) => f.issue === "prior")).toBe(true);
});

test("RsiOrchestrator runs end-to-end budget-gated cycle with human approval and rollback", async () => {
  const orchestrator = new RsiOrchestrator({
    evaluator: async () => ({
      gate: evaluatePromotionGate(
        Array.from({ length: 3 }, () => ({
          bugs: 10,
          found: 5,
          findings: 5,
          alarms: 0,
          tokens: 100,
        })),
        Array.from({ length: 3 }, () => ({
          bugs: 10,
          found: 8,
          findings: 8,
          alarms: 0,
          tokens: 100,
        })),
      ),
      tokensUsed: 300,
      callsUsed: 6,
      verifyMs: 25,
    }),
  });
  const base = orchestrator.registry.register({
    specName: "coder",
    prompt: "Base prompt",
    bootstrapActive: true,
  });
  orchestrator.observeTurn("coder", {
    runId: "r1",
    agentId: "a1",
    seq: 1,
    outcome: "failed",
    toolErrors: 1,
  });
  orchestrator.observeTurn("coder", {
    runId: "r2",
    agentId: "a2",
    seq: 2,
    outcome: "failed",
    toolErrors: 1,
  });

  orchestrator.pause();
  expect(orchestrator.isPaused()).toBe(true);
  expect((await orchestrator.runCycle("coder")).planned).toHaveLength(0);
  expect(orchestrator.snapshot().budget.tokensUsed24h).toBe(0);
  orchestrator.resume();
  const cycle = await orchestrator.runCycle("coder");
  expect(cycle.planned).toHaveLength(1);
  expect(orchestrator.getExperiment(cycle.planned[0]!.experimentId)).toEqual(cycle.planned[0]);
  expect(cycle.promotions).toHaveLength(1);
  expect(orchestrator.registry.getActive("coder")?.versionId).toBe(base.versionId);

  const promoted = orchestrator.approveAndPromote(
    cycle.promotions[0]!.promotionId,
    "operator",
    "looks good",
  );
  expect(orchestrator.registry.getActive("coder")?.versionId).toBe(promoted.active.versionId);
  expect(orchestrator.budget.snapshot().tokensUsed24h).toBe(300);

  const rolled = orchestrator.registry.rollback("coder");
  expect(rolled.restored.versionId).toBe(base.versionId);
});

test("PromotionQueue blocks approval without rollback readiness", () => {
  const q = new PromotionQueue();
  const req = q.submit({
    experimentId: "e1",
    versionId: "v2",
    parentVersionId: "v1",
    specName: "s",
    rollbackReady: false,
    gate: evaluatePromotionGate(
      Array.from({ length: 3 }, () => ({ bugs: 5, found: 2, findings: 2, alarms: 0, tokens: 50 })),
      Array.from({ length: 3 }, () => ({ bugs: 5, found: 4, findings: 4, alarms: 0, tokens: 50 })),
    ),
  });
  expect(() => q.decide(req.promotionId, "approved", "admin")).toThrow(/rollback/);
});

test("a failed promotion stays pending and can be retried after direct approval", () => {
  const o = new RsiOrchestrator();
  const version = o.registry.register({ specName: "retry", prompt: "review" });
  const sample = { bugs: 2, found: 1, findings: 1, alarms: 0, tokens: 100 };
  const request = o.promotions.submit({
    experimentId: "e1",
    versionId: version.versionId,
    parentVersionId: null,
    specName: "retry",
    rollbackReady: true,
    gate: evaluatePromotionGate([sample], [{ ...sample, found: 2, findings: 2 }], { minPairs: 1 }),
  });
  const promote = o.registry.promote.bind(o.registry);
  o.registry.promote = () => {
    throw new Error("storage failure");
  };
  expect(() => o.approveAndPromote(request.promotionId, "operator")).toThrow("storage failure");
  expect(o.promotions.get(request.promotionId)?.status).toBe("pending");
  expect(o.registry.get(version.versionId)?.status).toBe("approved");
  o.registry.promote = promote;
  expect(o.approveAndPromote(request.promotionId, "operator").active.versionId).toBe(
    version.versionId,
  );
  expect(() => o.approveAndPromote(request.promotionId, "operator")).toThrow(/already decided/);
  expect(() => o.rejectPromotion(request.promotionId, "operator")).toThrow(/already decided/);
  expect(o.registry.getActive("retry")?.versionId).toBe(version.versionId);
});

test("runRepoEvaluation tracks regression cases and alternating arm order", async () => {
  const report = await runRepoEvaluation(
    [
      { caseId: "reg-1", repoId: "repo", split: "regression", regression: true },
      { caseId: "acc-1", repoId: "repo", split: "acceptance" },
    ],
    async (arm, c) => ({
      caseId: c.caseId,
      passed: arm === "baseline" ? c.caseId === "reg-1" : c.caseId === "acc-1",
      falseAlarm: false,
      tokens: 100,
      verifyMs: 5,
    }),
    { repeats: 3 },
  );
  expect(report.regressedCaseIds).toEqual(["reg-1"]);
  expect(report.gate.recommendation).toBe("retain-baseline");
  expect(report.totalVerifyMs).toBe(60);
});

test("marketplace publishing enforces opt-in, k-anonymity, and strips tenant IDs", () => {
  const strategy: Strategy = {
    pattern: "Check contact user@example.com with # items.",
    hypotheses: [{ input: "identity", op: "add" }],
    origin: "private/secret.py",
  };
  const patterns = publishMarketplacePatterns([
    { tenantId: "t1", optedIn: true, strategy, precisionEstimate: 0.95, supportCount: 3 },
    { tenantId: "t2", optedIn: true, strategy, precisionEstimate: 0.96, supportCount: 3 },
    { tenantId: "t3", optedIn: false, strategy, precisionEstimate: 1, supportCount: 10 },
  ]);
  expect(patterns).toHaveLength(0);

  const shared = publishMarketplacePatterns([
    { tenantId: "t1", optedIn: true, strategy, precisionEstimate: 0.95, supportCount: 2 },
    { tenantId: "t2", optedIn: true, strategy, precisionEstimate: 0.96, supportCount: 2 },
    { tenantId: "t3", optedIn: true, strategy, precisionEstimate: 0.94, supportCount: 2 },
  ]);
  expect(shared).toHaveLength(1);
  expect(shared[0]?.distinctTenants).toBe(3);
  expect(shared[0]?.pattern).not.toContain("user@example.com");
  expect(JSON.stringify(shared[0])).not.toContain("t1");
  expect(JSON.stringify(shared[0])).not.toContain("private/secret.py");
  const imported = importMarketplacePattern(shared[0]!);
  expect(imported.safeMode).toBe("advisory");
});

test("IsolatedTurnVerifier produces separate passed/failed/unverified verdicts", async () => {
  const passVerifier = new IsolatedTurnVerifier({
    observe: async () => new Map([["a.py", [1, 2, 3]]]),
  });
  const passed = await passVerifier.verify({
    agentId: "a",
    runId: "r",
    files: { "a.py": "return x" },
    expected: new Map([["a.py", [1, 2, 3]]]),
  });
  expect(passed.verify).toBe("passed");
  expect(passed.mismatches).toEqual([]);
  for (const expected of [
    undefined,
    new Map<string, number[]>(),
    new Map<string, number[]>([["a.py", []]]),
  ]) {
    const unchecked = await passVerifier.verify({
      agentId: "a",
      runId: "r",
      files: { "a.py": "return x" },
      expected,
    });
    expect(unchecked.verify).toBe("unverified");
  }

  const failVerifier = new IsolatedTurnVerifier({
    observe: async () => new Map([["a.py", [1, 9, 3]]]),
  });
  const failed = await failVerifier.verify({
    agentId: "a",
    runId: "r",
    files: { "a.py": "return x" },
    expected: new Map([["a.py", [1, 2, 3]]]),
  });
  expect(failed.verify).toBe("failed");
  expect(failed.mismatches).toHaveLength(1);

  const errVerifier = new IsolatedTurnVerifier({
    observe: async () => {
      throw new Error("sandbox crashed");
    },
  });
  const errored = await errVerifier.verify({
    agentId: "a",
    runId: "r",
    files: { "a.py": "return x" },
  });
  expect(errored.verify).toBe("unverified");
  expect(errored.reason).toContain("sandbox crashed");
});

test("HeldOutSuiteManager blocks proposer access and rotates spent acceptance suites", () => {
  const mgr = new HeldOutSuiteManager();
  mgr.register({ suiteId: "s1", split: "acceptance", caseIds: ["c1", "c2"], maxAcceptanceUses: 1 });
  mgr.register({ suiteId: "s2", split: "development", caseIds: ["c3", "c4"] });
  expect(() => mgr.acquire("s1", "proposer")).toThrow(/forbidden/);
  const used = mgr.acquire("s1", "evaluator");
  expect(used.uses).toBe(1);
  // Demoted after maxAcceptanceUses
  expect(mgr.list("acceptance")).toHaveLength(0);
  expect(mgr.list("development").some((s) => s.suiteId === "s1")).toBe(true);
  const rotated = mgr.rotateAcceptance("s2");
  expect(rotated?.suiteId).toBe("s2");
  expect(rotated?.split).toBe("acceptance");
});

test("describeStrategy exposes bounded metadata without mutating strategy objects", () => {
  const s: Strategy = {
    pattern: "Clamp x between # and #.",
    hypotheses: [{ input: "identity", op: "bound" }],
    origin: "clamp.py",
  };
  const meta = describeStrategy(s);
  expect(meta).toMatchObject({
    domain: "int[-100,100]",
    argCount: 2,
    safeMode: "advisory",
    hypothesisCount: 1,
  });
  expect(s.domain).toBeUndefined();
});

test("runGuidanceAblation compares control vs guided arms across alternating repeats", async () => {
  const report = await runGuidanceAblation(
    [
      {
        taskId: "t1",
        prompt: "Fix tool call",
        priorFailure: { runId: "r0", agentId: "a0", seq: 1, outcome: "failed", toolErrors: 1 },
      },
    ],
    3,
    async ({ arm, prompt }) => ({
      passed: arm === "guided" && prompt.includes("Execution reminder:"),
      tokens: arm === "guided" ? 120 : 100,
      latencyMs: arm === "guided" ? 12 : 10,
    }),
  );
  expect(report.control.passRate).toBe(0);
  expect(report.guided.passRate).toBe(1);
  expect(report.passRateDelta).toBe(1);
  expect(report.meanTokensDelta).toBe(20);
  expect(report.meanLatencyMsDelta).toBe(2);
  expect(report.exceedsControlNoise).toBe(true);
});
