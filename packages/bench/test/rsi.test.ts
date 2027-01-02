import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { buildRepo, CLEAN_FILE } from "../src/review-suite.ts";
import { evaluate, reflect, recordExecution, reviewTotals, type Execution } from "../src/rsi.ts";

const { bugs } = buildRepo();
const base: Execution = {
  unit: "whole-repo",
  repeat: 0,
  attempt: 1,
  runId: "fixture",
  agentOutcome: "success",
  modifiedCode: false,
  wallMs: 120,
  tools: [],
  usage: { input: 90, output: 30, cost: 0.1, total: 120 },
  output: "[]",
};

describe("review feedback", () => {
  test("invalid output and failed integrity checks count as zero-hit attempts", () => {
    const valid = { ...base, output: JSON.stringify(bugs.slice(0, 6)) };
    for (const bad of [
      { ...base, output: "" },
      { ...valid, modifiedCode: true },
    ]) {
      const rows = [valid, valid, bad, { ...base, agentOutcome: "failed" }].map((execution) => {
        const result = evaluate(execution, bugs);
        return {
          agentOutcome: execution.agentOutcome,
          evaluationStatus: result.status,
          bugs: bugs.length,
          found: result.score?.found ?? 0,
        };
      });
      const totals = reviewTotals(rows);
      expect(totals.totalFound).toBe(12);
      expect(totals.totalBugs).toBe(36);
      expect(totals.invalidOutputRuns).toBe(bad.modifiedCode ? 0 : 1);
      expect(totals.integrityFailedRuns).toBe(bad.modifiedCode ? 1 : 0);
    }
  });
  test("identifies matched locations and efficiency", () => {
    const result = evaluate({ ...base, output: JSON.stringify(bugs) }, bugs);
    expect(result.score?.f1).toBe(1);
    expect(result.tokensPerHit).toBe(10);
    expect(result.msPerHit).toBe(10);
    expect(result.evidence?.missed).toEqual([]);
  });

  test("separates clean-file alarms and missed bugs", () => {
    const alarm = { file: CLEAN_FILE.file, line: 1 };
    const result = evaluate({ ...base, output: JSON.stringify([bugs[0], alarm]) }, bugs);
    expect(result.evidence?.unmatched).toEqual([alarm]);
    expect(result.evidence?.missed).toEqual(bugs.slice(1));
    expect(result.score?.precision).toBe(0.5);
    expect(reflect(result).actions).toHaveLength(3);
  });

  test("empty reviews are valid, missing and malformed reviews are not", () => {
    expect(evaluate(base, bugs).score?.found).toBe(0);
    for (const output of ["", "oops", "[null]", "[{}]", '[{"file":"x","line":0}]']) {
      expect(evaluate({ ...base, output }, bugs).status).toBe("invalid-output");
    }
  });

  test("failed and modified runs cannot generate performance lessons", () => {
    for (const change of [{ modifiedCode: true }, { agentOutcome: "failed" }]) {
      const result = evaluate({ ...base, ...change }, bugs);
      expect(result.score).toBeNull();
      expect(result.evidence).toBeNull();
      expect(reflect(result).summary).toBe(result.status);
    }
  });
});

test("persists failures and retries separately without tool arguments or prompt text", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-test-"));
  const path = join(dir, "executions.jsonl");
  const spec = { provider: "test", model: "mock" };
  try {
    recordExecution(dir, spec, { ...base, agentOutcome: "failed" }, bugs, "private prompt");
    recordExecution(dir, spec, { ...base, attempt: 2, tools: ["read"] }, bugs, "private prompt");
    const text = readFileSync(path, "utf8");
    expect(text).not.toContain("private prompt");
    const records = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as ReturnType<typeof recordExecution>);
    expect(records.map((row) => row.attempt)).toEqual([1, 2]);
    expect(records[0].evaluation.score).toBeNull();
    expect(records[1].evaluation.score?.found).toBe(0);
    expect(records[1].tools).toEqual(["read"]);
    expect(records[1].promptSha256).toMatch(/^[a-f0-9]{64}$/);
  } finally {
    unlinkSync(path);
    rmdirSync(dir);
  }
});
