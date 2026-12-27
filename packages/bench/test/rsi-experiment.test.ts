import { expect, test } from "vitest";
import { compare, propose } from "../src/rsi-experiment.ts";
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
