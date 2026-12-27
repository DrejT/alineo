import { expect, test } from "vitest";
import { freshSuite } from "../src/rsi-fresh.ts";
import { reproduce, revise, verify } from "../src/rsi-generation2.ts";
const suite = freshSuite();
const proof = { file: "polarity.py", line: 3, x: 0, actual: -1, expected: 0, issue: "zero sign" };
test("checks the entire finite domain and has clean controls", () => {
  expect(suite.repo.bugs).toHaveLength(12);
  expect([...suite.oracle.values()].filter((m) => m.size === 0)).toHaveLength(4);
  expect(suite.oracle.get("polarity.py")?.size).toBe(1);
  expect(suite.oracle.get("period.py")?.size).toBe(201);
});
test("wrong diagnosis, out of domain, duplicates and clean reports cost precision", () => {
  const result = verify(
    [proof, proof, { ...proof, x: -1 }, { ...proof, x: 101 }, { ...proof, file: "bits.py" }],
    suite,
    123,
  );
  expect(result.sample).toEqual({ found: 1, findings: 5, alarms: 1, tokens: 123, bugs: 12 });
});
test("line matches alone do not earn credit", () => {
  for (const change of [{ actual: 0 }, { expected: 1 }, { line: 2 }, { file: "unknown.py" }]) {
    expect(verify([{ ...proof, ...change }], suite, 10).sample.found).toBe(0);
  }
});
test("feedback activates only relevant rules", () => {
  const text = revise({ generation: 1, incorrectBoundaryClaims: 2, tokenGrowth: 0, missed: 0 });
  expect(text).toContain("zero");
  expect(text).not.toContain("eight");
});

test("execution filter never reads reference answers", () => {
  const observed = new Map([["polarity.py", Array<number>(201).fill(-1)]]);
  expect(reproduce([proof], observed)).toEqual([proof]);
  expect(
    reproduce(
      [
        { ...proof, expected: -1 },
        { ...proof, x: 101 },
        { ...proof, file: "unknown.py" },
      ],
      observed,
    ),
  ).toEqual([]);
  // An incorrect prediction that differs from Python still needs independent grading.
  expect(reproduce([{ ...proof, expected: 123 }], observed)).toHaveLength(1);
});
test("three suites are disjoint with validated buggy and clean functions", () => {
  const files = new Set<string>();
  for (const mode of [false, true, "runtime"] as const) {
    const s = freshSuite(mode);
    expect(s.repo.bugs).toHaveLength(12);
    for (const [file, row] of s.observations) {
      expect(row).toHaveLength(201);
      files.add(file);
    }
  }
  expect(files.size).toBe(48);
});
