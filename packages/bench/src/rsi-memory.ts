import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { freshSuite } from "./rsi-fresh.ts";
import { reproduce } from "./rsi-generation2.ts";

export type Counts = { passedInput: number; wrongExpectation: number; cleanAlarm: number };
export type Memory = Record<string, Counts>;
type Proposal = Parameters<typeof reproduce>[0][number] & { probes?: number[] };

export function learn(path: string, source: string, counts: Counts) {
  if (!/^[a-z0-9-]+$/.test(source)) throw Error("Bad source");
  const memory: Memory = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Memory) : {};
  if (Object.hasOwn(memory, source)) return memory;
  memory[source] = counts;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + "." + crypto.randomUUID();
  writeFileSync(tmp, JSON.stringify(memory, null, 2));
  renameSync(tmp, path);
  return memory;
}

export function instructions(memory: Memory) {
  const entries = Object.values(memory);
  const active = (key: keyof Counts) => entries.some((row) => row[key] > 0);
  return [
    "Python 3, integer x in [-100,100]. Audit each file. Issue in four words.",
    active("passedInput")
      ? "Give two distinct tests as probes=[x1,expected1,x2,expected2]. Try the exact boundary and a different sign or magnitude where the formulas diverge."
      : "Supply probes=[x1,expected1,x2,expected2].",
    active("wrongExpectation")
      ? "Compute each expected value from the docstring alone before tracing the code."
      : "",
    active("cleanAlarm")
      ? "Check Python modulo and floor rules; exclude correct implementations."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function screen(rows: Proposal[], observations: Map<string, number[]>, multi: boolean) {
  const findings: ReturnType<typeof reproduce> = [];
  const rejected: Counts = { passedInput: 0, wrongExpectation: 0, cleanAlarm: 0 };
  const seen = new Set<string>();
  for (const row of rows) {
    const p = multi ? row.probes : [row.x, row.expected];
    if (!Array.isArray(p) || p.length !== (multi ? 4 : 2) || !p.every(Number.isSafeInteger))
      throw Error("Invalid evidence");
    if (seen.has(row.file)) continue;
    for (let i = 0; i < p.length; i += 2) {
      const x = p[i],
        expected = p[i + 1];
      if (!observations.has(row.file) || Math.abs(x) > 100) continue;
      const [hit] = reproduce(
        [{ file: row.file, line: row.line, issue: row.issue, x, expected }],
        observations,
      );
      if (hit) {
        findings.push(hit);
        seen.add(row.file);
        break;
      }
      rejected.passedInput++;
    }
  }
  return { findings, rejected };
}

function seedMemory(path: string, source: string) {
  const suite = freshSuite("runtime");
  const counts: Counts = { passedInput: 0, wrongExpectation: 0, cleanAlarm: 0 };
  const runs = readFileSync(join("results", source, "executions.jsonl"), "utf8")
    .trim()
    .split("\n");
  for (const line of runs) {
    const run = JSON.parse(line) as { output: string; unit: string; agentOutcome: string };
    if (!run.output || run.unit !== "candidate") continue;
    const { findings, rejected } = screen(
      JSON.parse(run.output) as Parameters<typeof screen>[0],
      suite.observations,
      false,
    );
    counts.passedInput += rejected.passedInput;
    for (const f of findings) {
      const faults = suite.oracle.get(f.file)!;
      if (!faults.size) counts.cleanAlarm++;
      else if (faults.get(f.x)?.[1] !== f.expected) counts.wrongExpectation++;
    }
  }
  return learn(path, source, counts);
}
if (import.meta.main)
  console.log(
    seedMemory("results/rsi-memory.json", "generation2-e1cd0b62-f8e7-4d9b-9766-1ef52706a76a"),
  );
