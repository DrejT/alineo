import { expect, test } from "vitest";
import { compare, compareWithNoise, propose } from "../src/rsi-experiment.ts";
import { heldOut } from "../src/rsi-holdout.ts";
import { buildRepo } from "../src/review-suite.ts";

test("revisions follow missed operations and exclude raw source", () => {
  const revision = propose(["return secret.split(' ')"], 1);
  expect(revision).toContain("whitespace");
  expect(revision).not.toContain("secret");
  expect(revision).not.toContain("percentage");
  expect(revision).toContain("speculative");
});
test("fresh source contains no markers or fixes", () => {
  const old = Object.values(buildRepo().files);
  for (const source of Object.values(heldOut().files)) {
    expect(old).not.toContain(source);
    expect(source).not.toContain("# BUG");
  }
});
test("promotion requires improvement with stable quality, cost and complete pairs", () => {
  const sample = { bugs: 8, found: 4, findings: 4, alarms: 0, tokens: 100 };
  const baseline = Array<typeof sample>(3).fill(sample);
  const better = { ...sample, found: 5, findings: 5 };
  const check = (change: Partial<typeof sample>) =>
    compare(baseline, Array<typeof sample>(3).fill({ ...better, ...change })).passed;
  expect(check({})).toBe(true);
  expect(check({ findings: 6 })).toBe(false);
  expect(check({ tokens: 111 })).toBe(false);
  expect(check({ alarms: 1 })).toBe(false);
  expect(check(sample)).toBe(false);
  expect(() => compare(baseline, [])).toThrow();
});

test("noise-aware gate separates retries from quality and checks noise/regressions (B6, B7)", () => {
  const noisyBase = [
    { bugs: 10, found: 5, findings: 5, alarms: 0, tokens: 100 },
    { bugs: 10, found: 8, findings: 8, alarms: 0, tokens: 100 },
    { bugs: 10, found: 5, findings: 5, alarms: 0, tokens: 100 },
  ];
  const smallGain = [
    { bugs: 10, found: 6, findings: 6, alarms: 0, tokens: 100 },
    { bugs: 10, found: 8, findings: 8, alarms: 0, tokens: 100 },
    { bugs: 10, found: 6, findings: 6, alarms: 0, tokens: 100 },
  ];
  const noisy = compareWithNoise(noisyBase, smallGain, { noiseSigmaMultiplier: 1 });
  expect(noisy.exceedsNoise).toBe(false);
  expect(noisy.qualityPassed).toBe(false);

  const stableBase = Array<(typeof noisyBase)[number]>(3).fill({
    bugs: 10,
    found: 5,
    findings: 5,
    alarms: 0,
    tokens: 100,
  });
  const clearGain = Array<(typeof noisyBase)[number]>(3).fill({
    bugs: 10,
    found: 8,
    findings: 8,
    alarms: 0,
    tokens: 100,
  });
  // Transient retries (attempts=14 > maxAttempts=12) must not flip qualityPassed!
  const withRetries = compareWithNoise(stableBase, clearGain, {
    attempts: 14,
    maxAttempts: 12,
  });
  expect(withRetries.qualityPassed).toBe(true);
  expect(withRetries.attemptLimitOk).toBe(false);
  expect(withRetries.recommendation).toBe("human-review");

  const regressed = compareWithNoise(stableBase, clearGain, {
    regressedCaseIds: ["case-1"],
  });
  expect(regressed.regressionFree).toBe(false);
  expect(regressed.qualityPassed).toBe(false);
  expect(regressed.recommendation).toBe("retain-baseline");
});
