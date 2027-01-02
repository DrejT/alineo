import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { review } from "./rsi-gemini.ts";
import { screen } from "./rsi-memory.ts";
import { checkContracts } from "./rsi-contracts.ts";
import { runtimePrompt, verify } from "./rsi-generation2.ts";
import { compare } from "./rsi-experiment.ts";
import { train } from "./rsi-learn.ts";
import { applyStrategies } from "@alineo-labs/rsi";
import evidence from "./rsi-training.json";
import { batch } from "./rsi-large.ts";

const rules = train(evidence);
const suites = [0, 1, 2, 3].map(batch);
const id = process.argv[2] ?? "generation4-" + crypto.randomUUID();
if (!/^generation4-[a-f0-9-]{36}$/.test(id)) throw Error("Invalid run ID");
const dir = join("results", id);
mkdirSync(dir, { recursive: true });
console.log(dir);
const save = (name: string, data: unknown) =>
  writeFileSync(join(dir, name + ".json"), JSON.stringify(data, null, 2));
const frozen = {
  rules,
  prompt: runtimePrompt,
  model: process.env.BENCH_AGENT_MODEL ?? "gemini-2.5-flash",
  digest: createHash("sha256")
    .update(JSON.stringify(suites.map((s) => s.repo.files)))
    .digest("hex"),
};
const snapshot = join(dir, "frozen.json");
if (existsSync(snapshot) && readFileSync(snapshot, "utf8") !== JSON.stringify(frozen, null, 2))
  throw Error("Experiment changed");
save("frozen", frozen);
const log = join(dir, "executions.jsonl");
const history: Awaited<ReturnType<typeof review>>[] = existsSync(log)
  ? readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Awaited<ReturnType<typeof review>>)
  : [];
let calls = history.length;
async function run(i: number, r: number) {
  const unit = "batch-" + i;
  const prior = history.find((h) => h.unit === unit && h.repeat === r && h.evaluation.score);
  if (prior) return prior;
  for (;;) {
    if (++calls > 20) throw Error("Request cap reached");
    try {
      return await review(suites[i].repo, dir, unit, r, runtimePrompt, "predict");
    } catch (e) {
      if (!(e instanceof Error) || !/Gemini HTTP (429|503)/.test(e.message) || calls >= 20) throw e;
      await Bun.sleep(15000);
    }
  }
}
type Sample = ReturnType<typeof verify>["sample"];
function sum(samples: Sample[]) {
  return samples.reduce((a, b) => ({
    found: a.found + b.found,
    findings: a.findings + b.findings,
    bugs: a.bugs + b.bugs,
    alarms: a.alarms + b.alarms,
    tokens: a.tokens + b.tokens,
  }));
}
const before: Sample[] = [],
  after: Sample[] = [];
let totalVerifyMs = 0;
const strata: Record<string, Sample[]> = {
  matchedBefore: [],
  matchedAfter: [],
  otherBefore: [],
  otherAfter: [],
};
for (let r = 0; r < 3; r++) {
  const b: Sample[] = [],
    a: Sample[] = [];
  for (const [i, s] of suites.entries()) {
    const result = await run(i, r);
    if (!result.usage?.total) throw Error("Missing usage");
    const tokens = result.usage.total;
    const raw = screen(
      JSON.parse(result.output) as Parameters<typeof screen>[0],
      s.observations,
      false,
    );
    const verifyStarted = performance.now();
    const base = checkContracts(s.repo.files, s.observations, raw.findings, {
      exhaust: true,
      checkPredictions: true,
    });
    const next = applyStrategies(rules, s.repo.files, s.observations, base, { mode: "replace" });
    totalVerifyMs += Math.round(performance.now() - verifyStarted);
    const baseline = verify(base, s, tokens),
      candidate = verify(next.findings, s, tokens);
    b.push(baseline.sample);
    a.push(candidate.sample);
    for (const [arm, findings] of [
      ["Before", base],
      ["After", next.findings],
    ] as const) {
      for (const group of ["matched", "other"]) {
        const included = (file: string) => next.covered.includes(file) === (group === "matched");
        const sub = {
          ...s,
          repo: { ...s.repo, bugs: s.repo.bugs.filter((f) => included(f.file)) },
        };
        strata[group + arm].push(
          verify(
            findings.filter((f) => included(f.file)),
            sub,
            0,
          ).sample,
        );
      }
    }
    save("pair-" + r + "-" + i, { baseline, candidate, covered: next.covered });
    console.log(r, i, baseline.sample.found, candidate.sample.found);
  }
  before.push(sum(b));
  after.push(sum(a));
}
const result = compare(before, after);
const attemptLimitOk = calls === 12;
const retries = Math.max(0, calls - 12);
// B6: Separate API retry/attempt health from the quality gate decision.
const decision = result.passed ? "human-review" : "retain-baseline";
const groups = Object.fromEntries(Object.entries(strata).map(([key, rows]) => [key, sum(rows)]));
save("decision", {
  ...result,
  calls,
  retries,
  attemptLimitOk,
  verifyMs: totalVerifyMs,
  sharedModelOutput: true,
  decision,
  groups,
});
console.log(decision, result.before, result.after, { calls, retries, verifyMs: totalVerifyMs });
