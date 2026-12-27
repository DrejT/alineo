import { compileFixtures } from "./rsi-fresh.ts";
import type { Memory, screen } from "./rsi-memory.ts";

type Findings = ReturnType<typeof screen>["findings"];
export function policy(memory: Memory) {
  const history = Object.values(memory);
  return {
    exhaust: history.filter((r) => r.passedInput > 0).length >= 2,
    checkPredictions: history.some((r) => r.wrongExpectation > 0),
  };
}

// Strict public declaration only. No execution of generated code or access to labels.
export function checkContracts(
  files: Record<string, string>,
  observed: Map<string, number[]>,
  baseline: Findings,
  rules: ReturnType<typeof policy>,
) {
  const output = new Map(baseline.map((f) => [f.file, f]));
  for (const [file, source] of Object.entries(files)) {
    const match = source.match(/"""Clamp x to \[(-?\d+), (-?\d+)\] inclusive\."""/);
    if (!match) continue;
    const lo = Number(match[1]),
      hi = Number(match[2]);
    if (lo > hi || !Number.isSafeInteger(lo) || !Number.isSafeInteger(hi)) continue;
    const predict = (x: number) => Math.max(lo, Math.min(hi, x));
    const proposal = output.get(file);
    if (proposal && rules.checkPredictions && proposal.expected !== predict(proposal.x))
      output.delete(file);
    if (!rules.exhaust) continue;
    const row = observed.get(file);
    if (!row) continue;
    const line = source.split("\n").findIndex((s) => s.trimStart().startsWith("return ")) + 1;
    if (!line) continue;
    for (let i = 0; i < row.length; i++) {
      const x = i - 100,
        actual = row[i],
        expected = predict(x);
      if (actual === expected) continue;
      output.set(file, {
        file,
        line,
        x,
        actual,
        expected,
        issue: "Output violates declared clamp",
      });
      break;
    }
  }
  return [...output.values()];
}

export function mixedSuite() {
  return compileFixtures([
    [
      "volume",
      "Clamp x to [0, 85] inclusive.",
      "min(85, x)",
      (x) => (x < 0 ? 0 : x > 85 ? 85 : x),
      true,
    ],
    [
      "packing",
      "Minimum number of boxes holding 7 items each for positive x, zero otherwise.",
      "max(0,x//7)",
      (x) => (x <= 0 ? 0 : Math.ceil(x / 7)),
      true,
    ],
    [
      "tilt",
      "Clamp x to [-40, 40] inclusive.",
      "min(40,max(-40,x))",
      (x) => (x < -40 ? -40 : x > 40 ? 40 : x),
      false,
    ],
    [
      "sundays",
      "Count Sundays among the first x days starting on a Monday. Nonpositive x gives zero.",
      "max(0,(x+1)//7)",
      (x) => (x <= 0 ? 0 : Math.floor(x / 7)),
      true,
    ],
    [
      "zoom",
      "Clamp x to [2, 18] inclusive.",
      "2 if x < 2 else (17 if x >= 18 else x)",
      (x) => (x < 2 ? 2 : x > 18 ? 18 : x),
      true,
    ],
    [
      "bonuspoints",
      "Award five times the number of complete groups of 3 positive units; nonpositive earns zero.",
      "max(0,5*x//3)",
      (x) => (x <= 0 ? 0 : 5 * Math.floor(x / 3)),
      true,
    ],
    [
      "serial",
      "Last two decimal digits of the magnitude as an integer.",
      "abs(x)%100",
      (x) => Number(String(Math.abs(x)).slice(-2)),
      false,
    ],
    [
      "balance",
      "Clamp x to [-25, 25] inclusive.",
      "max(-25,min(25,abs(x)))",
      (x) => (x < -25 ? -25 : x > 25 ? 25 : x),
      true,
    ],
    [
      "discount",
      "Whole units remaining after subtracting 20 percent of x, rounded down.",
      "int(4*x/5)",
      (x) => Math.floor((4 * x) / 5),
      true,
    ],
    [
      "bucket",
      "Index of the ten-unit interval containing x, with interval zero covering 0 through 9.",
      "x // 10",
      (x) => Math.floor(x / 10),
      false,
    ],
    [
      "brightness",
      "Clamp x to [1, 99] inclusive.",
      "x if 0 <= x < 100 else (1 if x < 0 else 99)",
      (x) => (x < 1 ? 1 : x > 99 ? 99 : x),
      true,
    ],
    [
      "bill",
      "Flat fee 3 plus 2 for each unit above 5.",
      "3 + max(0,2*x-5)",
      (x) => 3 + (x > 5 ? 2 * (x - 5) : 0),
      true,
    ],
    [
      "speed",
      "Clamp x to [0, 60] inclusive.",
      "max(0,min(60,x))",
      (x) => (x < 0 ? 0 : x > 60 ? 60 : x),
      false,
    ],
    [
      "marker",
      "1 when magnitude has two decimal digits, 0 otherwise.",
      "int(10 <= abs(x) <= 100)",
      (x) => Number(String(Math.abs(x)).length === 2),
      true,
    ],
    [
      "bias",
      "Clamp x to [-9, 12] inclusive.",
      "12 if x > 12 else (-9 if x < -9 else min(x,11))",
      (x) => (x < -9 ? -9 : x > 12 ? 12 : x),
      true,
    ],
    [
      "ladder",
      "Steps of size at most 4 to reach the magnitude of x from zero.",
      "abs(x)//4+1",
      (x) => Math.ceil(Math.abs(x) / 4),
      true,
    ],
  ]);
}
