import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { freshSuite } from "./rsi-fresh.ts";
import { independent } from "./rsi-independent.ts";
import { mixedSuite } from "./rsi-contracts.ts";
import { fit, type Strategy } from "@alineo-labs/rsi";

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

/**
 * Supervised fitting step (B3): rejected model findings select WHICH historical files
 * to learn from, and `s.oracle` (synthetic suite ground truth) supplies the target
 * values across [-100..100] that `fit()` checks against its fixed hypothesis table.
 */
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
if (import.meta.main) {
  const evidence = extract();
  const rules = train(evidence);
  writeFileSync("src/rsi-training.json", JSON.stringify(evidence, null, 2) + "\n");
  console.log(
    evidence.length,
    rules.map((r) => [r.pattern, r.hypotheses.length]),
  );
}
