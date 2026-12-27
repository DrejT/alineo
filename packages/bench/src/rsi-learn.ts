import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { freshSuite } from "./rsi-fresh.ts";
import { independent } from "./rsi-independent.ts";
import { mixedSuite } from "./rsi-contracts.ts";
import type { screen } from "./rsi-memory.ts";

type Suite = ReturnType<typeof freshSuite>;
type Evidence = { source: string; file: string; x: number; expected: number; reported?: number };
const history: Record<string, () => Suite> = {
  "generation2-0b0e7986-37fa-4847-a74b-27eb2fa4dab6": () => freshSuite(),
  "generation2-cf2ea914-5a59-455d-986c-37181c85880c": () => freshSuite(true),
  "generation2-e1cd0b62-f8e7-4d9b-9766-1ef52706a76a": () => freshSuite("runtime"),
  "generation3-2fea960a-6eed-40c8-92d4-18e8afaf3175": independent,
  "generation3-96087ce3-9507-459e-8ee6-44f4855d446f": mixedSuite,
};
function rejected(s: Suite, e: Evidence) {
  const value = s.observations.get(e.file)?.[e.x + 100];
  return (
    value !== undefined &&
    Number.isInteger(e.x) &&
    Number.isInteger(e.expected) &&
    (value === e.expected ||
      (e.reported !== undefined && value !== e.reported) ||
      s.oracle.get(e.file)?.get(e.x)?.[1] !== e.expected)
  );
}
function extract() {
  const evidence: Evidence[] = [];
  for (const [source, build] of Object.entries(history)) {
    const s = build();
    for (const line of readFileSync(join("results", source, "executions.jsonl"), "utf8")
      .trim()
      .split("\n")) {
      const run = JSON.parse(line) as { output: string; unit: string; agentOutcome: string };
      if (!run.output || run.agentOutcome !== "success") continue;
      for (const f of JSON.parse(run.output) as Array<{
        file: string;
        x: number;
        expected: number;
        actual?: number;
        probes?: number[];
      }>) {
        const [x, expected] = f.probes ?? [f.x, f.expected];
        const e = { source, file: f.file, x, expected, reported: f.actual };
        if (rejected(s, e) && !evidence.some((r) => r.source === source && r.file === e.file))
          evidence.push(e);
      }
    }
  }
  return evidence;
}

// Generic hypothesis space. Constants come from public contracts, never the model output.
const transforms = {
  identity: (x: number) => x,
  magnitude: Math.abs,
  positive: (x: number) => Math.max(0, x),
};
const ops = {
  floor: (x: number, a: number) => Math.floor(x / a),
  ceil: (x: number, a: number) => Math.ceil(x / a),
  truncate: (x: number, a: number) => Math.trunc(x / a),
  subtract: (x: number, a: number) => x - a,
  add: (x: number, a: number) => x + a,
  distance: (x: number, a: number) => Math.abs(x - a),
  product: (x: number, a: number) => x * a,
  excess: (x: number, a: number) => Math.max(0, x - a),
  above: (x: number, a: number) => Number(x > a),
  below: (x: number, a: number) => Number(x < a),
  atLeast: (x: number, a: number) => Number(x >= a),
  remainder: (x: number, a: number) => ((x % a) + a) % a,
  interval: (x: number, a: number, b: number) => Number(a <= x && x <= b),
  bound: (x: number, a: number, b: number) => Math.min(b, Math.max(a, x)),
};
type Hypothesis = { input: keyof typeof transforms; op: keyof typeof ops };
export type Strategy = { pattern: string; hypotheses: Hypothesis[]; origin: string };
function parse(source: string) {
  const params: number[] = [];
  const pattern = source.split('"""')[1]?.replace(/-?\d+/g, (n) => {
    if (Math.abs(Number(n)) < 2) return n;
    params.push(Number(n));
    return "#";
  });
  return { pattern, params };
}
function predict(h: Hypothesis, x: number, p: number[]) {
  return ops[h.op](transforms[h.input](x), p[0], p[1]);
}
export function fit(source: string, expected: number[], origin: string): Strategy | undefined {
  const { pattern, params } = parse(source);
  if (!pattern || !params.length || params.length > 2 || expected.length !== 201) return;
  const hypotheses: Hypothesis[] = [];
  for (const input of Object.keys(transforms) as Hypothesis["input"][]) {
    for (const op of Object.keys(ops) as Hypothesis["op"][]) {
      if (ops[op].length !== params.length + 1) continue;
      if (expected.every((y, i) => predict({ input, op }, i - 100, params) === y))
        hypotheses.push({ input, op });
    }
  }
  if (hypotheses.length) return { pattern, hypotheses, origin };
}
export function train(evidence: Evidence[]) {
  const cache = new Map<string, Suite>();
  const strategies: Strategy[] = [];
  for (const e of evidence) {
    const s = cache.get(e.source) ?? history[e.source]();
    cache.set(e.source, s);
    if (!rejected(s, e)) throw Error("Unverified training record");
    const expected = s.observations
      .get(e.file)!
      .map((v, i) => s.oracle.get(e.file)!.get(i - 100)?.[1] ?? v);
    const rule = fit(s.repo.files[e.file], expected, e.file);
    if (rule) strategies.push(rule);
  }
  return strategies;
}
export function applyStrategies(
  strategies: Strategy[],
  files: Record<string, string>,
  observations: Suite["observations"],
  base: ReturnType<typeof screen>["findings"],
) {
  const output = new Map(base.map((f) => [f.file, f]));
  const covered: string[] = [];
  for (const [file, source] of Object.entries(files)) {
    const { pattern, params } = parse(source);
    const models = strategies.filter((r) => r.pattern === pattern).flatMap((r) => r.hypotheses);
    const row = observations.get(file);
    if (!models.length || !row || row.length !== 201) continue;
    const expected = row.map((_, i) => predict(models[0], i - 100, params));
    if (
      !expected.every(
        (y, i) => Number.isSafeInteger(y) && models.every((m) => predict(m, i - 100, params) === y),
      )
    )
      continue;
    const line = source.split("\n").findIndex((l) => l.trimStart().startsWith("return ")) + 1;
    if (!line) continue;
    covered.push(file);
    output.delete(file);
    const i = row.findIndex((v, j) => v !== expected[j]);
    if (i >= 0)
      output.set(file, {
        file,
        line,
        x: i - 100,
        actual: row[i],
        expected: expected[i],
        issue: "Disagrees with learned " + models[0].op + " rule",
      });
  }
  return { findings: [...output.values()], covered };
}
if (import.meta.main) {
  const evidence = extract();
  const rules = train(evidence);
  writeFileSync("src/rsi-training.json", JSON.stringify(evidence, null, 2) + "\n");
  console.log(
    evidence.length,
    rules.map((r) => [r.pattern, r.hypotheses.length]),
  );
}
