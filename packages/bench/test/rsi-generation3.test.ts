import { mkdtempSync, unlinkSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { independent } from "../src/rsi-independent.ts";
import { freshSuite } from "../src/rsi-fresh.ts";
import { instructions, learn, screen } from "../src/rsi-memory.ts";
import { verify } from "../src/rsi-generation2.ts";

const suite = independent();
const row = { file: "locker.py", line: 3, issue: "upper endpoint", x: 10, expected: 1 };
test("fresh suite has 12 faults, 4 clean controls and no prior files", () => {
  expect(suite.repo.bugs).toHaveLength(12);
  expect(suite.oracle.size).toBe(16);
  for (const mode of [true, false, "runtime"] as const) {
    const old = freshSuite(mode);
    for (const name of suite.oracle.keys()) expect(old.oracle.has(name)).toBe(false);
  }
});
test("second input rescues a passing first input", () => {
  expect(screen([row], suite.observations, false).findings).toHaveLength(0);
  const result = screen([{ ...row, probes: [10, 1, 30, 1] }], suite.observations, true);
  expect(result.rejected.passedInput).toBe(1);
  expect(verify(result.findings, suite, 1).sample.found).toBe(1);
});
test("first discrepancy wins even if incorrect, no oracle selection", () => {
  const result = screen([{ ...row, probes: [10, 0, 30, 1] }], suite.observations, true);
  expect(result.findings[0].x).toBe(10);
  expect(verify(result.findings, suite, 1).sample.found).toBe(0);
  expect(() => screen([{ ...row, probes: [1] }], suite.observations, true)).toThrow();
});
test("learning survives reload, deduplicates runs and excludes source text", () => {
  const dir = mkdtempSync(join(tmpdir(), "gen3-"));
  const path = join(dir, "memory.json");
  try {
    const first = learn(path, "one", { wrongExpectation: 1, cleanAlarm: 0, passedInput: 0 });
    const duplicate = learn(path, "one", { wrongExpectation: 0, cleanAlarm: 1, passedInput: 1 });
    expect(duplicate).toEqual(first);
    const updated = learn(path, "two", { wrongExpectation: 0, cleanAlarm: 1, passedInput: 1 });
    expect(Object.keys(updated)).toEqual(["one", "two"]);
    expect(instructions(first)).not.toContain("modulo");
    expect(instructions(updated)).toContain("modulo");
    expect(instructions(updated)).toContain("docstring");
  } finally {
    unlinkSync(path);
    rmdirSync(dir);
  }
});

import { checkContracts, mixedSuite, policy } from "../src/rsi-contracts.ts";
test("repeated non-failing inputs activate local contract checks", () => {
  const counts = { passedInput: 1, wrongExpectation: 1, cleanAlarm: 0 };
  const { repo, observations } = mixedSuite();
  const first = policy({ a: counts });
  const next = policy({ a: counts, b: counts });
  expect(checkContracts(repo.files, observations, [], first)).toEqual([]);
  const hits = checkContracts(repo.files, observations, [], next);
  expect(hits.length).toBe(5);
  expect(hits.every((f) => observations.get(f.file)?.[f.x + 100] === f.actual)).toBe(true);
  const s = mixedSuite();
  expect(verify(hits, s, 1).sample.found).toBe(5);
  expect(verify(hits, s, 1).sample.alarms).toBe(0);
  for (const file of Object.keys(s.repo.files)) expect(suite.repo.files[file]).toBeUndefined();
});
test("unrecognized contracts leave existing findings untouched", () => {
  const f = { ...row, actual: 0 };
  expect(
    checkContracts(suite.repo.files, suite.observations, [f], {
      exhaust: true,
      checkPredictions: true,
    }),
  ).toEqual([f]);
});
