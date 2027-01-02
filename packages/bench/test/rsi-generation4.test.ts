import { expect, test } from "vitest";
import { train } from "../src/rsi-learn.ts";
import { applyStrategies, fit } from "@alineo-labs/rsi";
import { batch } from "../src/rsi-large.ts";
import evidence from "../src/rsi-training.json";
import { verify } from "../src/rsi-generation2.ts";

const rules = train(evidence);
test("training is reproducible and each strategy has rejected evidence", () => {
  expect(rules.length).toBeGreaterThan(0);
  expect(train([])).toEqual([]);
  expect(train(evidence)).toEqual(rules);
  for (const rule of rules) expect(evidence.some((row) => row.file === rule.origin)).toBe(true);
});
test("learning rejects incomplete, unsupported and inconsistent labels", () => {
  const src = '"""Translate by 7."""';
  const ys = Array.from({ length: 201 }, (_, i) => i - 100 + 7);
  expect(fit(src, ys, "training")?.hypotheses).toContainEqual({ input: "identity", op: "add" });
  expect(fit(src, ys.slice(1), "training")).toBeUndefined();
  ys[100] = 1000;
  expect(fit(src, ys, "training")).toBeUndefined();
  expect(fit('"""No parameter"""', ys, "training")).toBeUndefined();
});
test("conflicting models and unfamiliar contracts preserve baseline", () => {
  const s = batch(0);
  const file = "gap_0.py";
  const prior = [{ file, x: 1, actual: 2, expected: 4, line: 3, issue: "prior" }];
  const pattern = "Distance from x to #.";
  const result = applyStrategies(
    [
      {
        origin: "prior",
        pattern,
        hypotheses: [
          { op: "add", input: "identity" },
          { op: "subtract", input: "identity" },
        ],
      },
    ],
    s.repo.files,
    s.observations,
    prior,
  );
  expect(result.covered).toEqual([]);
  expect(result.findings).toEqual(prior);
});
test("disjoint batches contain verified faults and clean controls", () => {
  const files = new Set<string>();
  for (let i = 0; i < 4; i++) {
    const s = batch(i);
    expect(s.repo.bugs).toHaveLength(12);
    expect(s.observations.size).toBe(16);
    for (const file of s.observations.keys()) {
      expect(evidence.some((e) => e.file === file)).toBe(false);
      files.add(file);
    }
    const result = applyStrategies(rules, s.repo.files, s.observations, []);
    expect(result.covered).toHaveLength(8);
    const scored = verify(result.findings, s, 1);
    expect(scored.sample.found).toBe(6);
    expect(scored.sample.alarms).toBe(0);
    expect(result.findings).toHaveLength(6);
  }
  expect(files.size).toBe(64);
});

import { createHash } from "node:crypto";
import report from "../reports/generation4.json";
import { checkContracts } from "../src/rsi-contracts.ts";
import { screen } from "../src/rsi-memory.ts";
import { compare } from "../src/rsi-experiment.ts";
import { checkTemplateOverlap } from "@alineo-labs/rsi";

test("advisory mode preserves prior findings on covered files (B4)", () => {
  const s = batch(0);
  const file = "gap_0.py";
  const prior = [
    { file, x: 99, actual: 123, expected: 456, line: 3, issue: "non-arithmetic prior" },
    { file, x: 20, actual: 10, expected: 12, line: 9, issue: "second prior" },
    { file: "other.py", line: 1, x: 1, actual: 2, expected: 3, issue: "first uncovered" },
    { file: "other.py", line: 2, x: 2, actual: 3, expected: 4, issue: "second uncovered" },
  ];
  const advisory = applyStrategies(rules, s.repo.files, s.observations, prior);
  expect(advisory.mode).toBe("advisory");
  expect(advisory.preserved).toContain(file);
  expect(advisory.findings).toEqual(expect.arrayContaining(prior));
  const replaced = applyStrategies(rules, s.repo.files, s.observations, prior, { mode: "replace" });
  expect(replaced.findings.filter((f) => f.file === "other.py")).toEqual(prior.slice(2));
  expect(advisory.findings.some((f) => f.issue === "non-arithmetic prior")).toBe(true);
});

test("template overlap checker reports seen vs unseen contracts (B2)", () => {
  const overlap = checkTemplateOverlap(
    rules.map((r) => r.pattern),
    batch(0).repo.files,
  );
  expect(overlap.totalTest).toBe(16);
  expect(overlap.overlapping).toHaveLength(8);
  expect(overlap.disjoint).toHaveLength(8);
  expect(overlap.overlapRatio).toBe(0.5);
});

test("offline replay of frozen Gemini predictions reproduces both arms", () => {
  const suites = [0, 1, 2, 3].map(batch);
  const digest = createHash("sha256")
    .update(JSON.stringify(suites.map((s) => s.repo.files)))
    .digest("hex");
  expect(digest).toBe(report.frozen.digest);
  expect(rules).toEqual(report.frozen.rules);
  const rounds = [0, 1, 2].map((repeat) => {
    const input = report.reviews.filter((row) => row.repeat === repeat);
    expect(input.map((r) => r.batch)).toEqual([0, 1, 2, 3]);
    const total = (candidate: boolean) => {
      const sum = { found: 0, findings: 0, bugs: 0, alarms: 0, tokens: 0 };
      for (const r of input) {
        const s = suites[r.batch];
        const raw = screen(
          r.proposals.map((p) => ({ ...p, issue: "" })),
          s.observations,
          false,
        );
        const baseline = checkContracts(s.repo.files, s.observations, raw.findings, {
          exhaust: true,
          checkPredictions: true,
        });
        const predictions = candidate
          ? applyStrategies(rules, s.repo.files, s.observations, baseline, { mode: "replace" })
              .findings
          : baseline;
        const sample = verify(predictions, s, r.tokens).sample;
        for (const field of Object.keys(sum) as (keyof typeof sum)[]) sum[field] += sample[field];
      }
      return sum;
    };
    return [total(false), total(true)];
  });
  const metrics = compare(
    rounds.map((r) => r[0]),
    rounds.map((r) => r[1]),
  );
  expect(report.decision).toMatchObject(metrics);
  expect(report.decision.decision).toBe(
    metrics.passed && report.requests === 12 ? "human-review" : "retain-baseline",
  );
});
