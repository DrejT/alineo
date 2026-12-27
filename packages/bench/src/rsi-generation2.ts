import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { freshSuite } from "./rsi-fresh.ts";
import { review } from "./rsi-gemini.ts";
import { compare } from "./rsi-experiment.ts";

export const runtimePrompt =
  "Python 3, integer x in [-100,100]. For each file try to falsify the implementation. Give one revealing input x and the EXPECTED integer per docstring. Python runs it locally. Focus on negative values, zero and exact thresholds. Issue in four words.";
const feedback = { generation: 1, incorrectBoundaryClaims: 2, tokenGrowth: 0.125, missed: 2 };
export function revise(previous: typeof feedback) {
  return [
    previous.missed ? "Audit every function, including the last." : "",
    previous.incorrectBoundaryClaims
      ? "Trace Python 3 exactly. Try zero, both signs, endpoints, equality and adjacent values. Recompute both numbers independently; discard guesses and duplicates."
      : "",
    previous.tokenGrowth > 0.1 ? "Keep issues under eight words." : "",
  ]
    .filter(Boolean)
    .join(" ");
}
const common =
  "Python 3. Each x is an integer from -100 through 100 inclusive. For each issue give a failing x, actual integer returned and expected integer per docstring.";
type Proof = {
  file: string;
  line: number;
  x: number;
  actual: number;
  expected: number;
  issue: string;
};
export function verify(findings: Proof[], suite: ReturnType<typeof freshSuite>, tokens: number) {
  const credited = new Set<string>();
  let alarms = 0;
  const checks = findings.map((f) => {
    const errors = suite.oracle.get(f.file);
    if (errors?.size === 0) alarms++;
    const pair = errors?.get(f.x);
    const valid =
      !!pair &&
      f.line === 3 &&
      pair[0] === f.actual &&
      pair[1] === f.expected &&
      !credited.has(f.file);
    if (valid) credited.add(f.file);
    return { ...f, valid };
  });
  return {
    checks,
    sample: {
      found: credited.size,
      bugs: suite.repo.bugs.length,
      findings: findings.length,
      alarms,
      tokens,
    },
  };
}
export function reproduce(proposals: Omit<Proof, "actual">[], observations: Map<string, number[]>) {
  return proposals.flatMap((f) => {
    if (!Number.isInteger(f.x) || Math.abs(f.x) > 100 || !Number.isInteger(f.expected)) return [];
    const actual = observations.get(f.file)?.[f.x + 100];
    return actual === undefined || actual === f.expected ? [] : [{ ...f, actual }];
  });
}
if (import.meta.main) {
  const runtime = process.argv.includes("--runtime");
  const traced = process.argv.includes("--trace");
  const suite = freshSuite(runtime ? "runtime" : traced);
  const revision = runtime
    ? runtimePrompt
    : traced
      ? "Python outputs at x=-1,0,1,2,10 respectively, one row per file in order: " +
        suite.trace +
        ". Check all files. Use observed actuals. Only report actual != expected. Issue: 3 words."
      : revise(feedback);
  const resume = process.argv.find((arg) => arg.startsWith("--resume="))?.slice(9);
  if (resume && !/^generation2-[0-9a-f-]{36}$/.test(resume)) throw Error("Invalid experiment name");
  const dir = join("results", resume ?? "generation2-" + crypto.randomUUID());
  mkdirSync(dir, { recursive: true });
  console.log(dir);
  const save = (name: string, data: unknown) =>
    writeFileSync(join(dir, name + ".json"), JSON.stringify(data, null, 2));
  if (
    resume &&
    (JSON.parse(readFileSync(join(dir, "candidate.json"), "utf8")) as { revision: string })
      .revision !== revision
  )
    throw Error("Revision changed");
  save("candidate", { feedback, common, revision });
  const history: Awaited<ReturnType<typeof review>>[] = resume
    ? readFileSync(join(dir, "executions.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Awaited<ReturnType<typeof review>>)
    : [];

  const base: ReturnType<typeof verify>["sample"][] = [],
    candidate: ReturnType<typeof verify>["sample"][] = [];
  let calls = history.length;
  for (let i = 0; i < 3; i++) {
    for (const variant of i === 1 ? ["candidate", "baseline"] : ["baseline", "candidate"]) {
      const original = variant === "baseline";
      const prompt = original ? common : runtime ? revision : common + " " + revision;
      for (;;) {
        const existing = history.find(
          (r) => r.unit === variant && r.repeat === i && r.evaluation.score,
        );
        if (!existing && ++calls > 12) throw Error("Request budget reached");
        try {
          const run =
            existing ??
            (await review(
              suite.repo,
              dir,
              variant,
              i,
              prompt,
              runtime && !original ? "predict" : true,
            ));
          if (!run.usage?.total) throw Error("Missing usage");
          const proposals = JSON.parse(run.output) as Proof[];
          const findings =
            runtime && !original ? reproduce(proposals, suite.observations) : proposals;
          const result = verify(findings, suite, run.usage.total);
          save(variant + "-" + i, result);
          (original ? base : candidate).push(result.sample);
          console.log(variant, i, result.sample);
          break;
        } catch (error) {
          if (
            !(error instanceof Error) ||
            !/Gemini HTTP (429|503)/.test(error.message) ||
            calls >= 12
          )
            throw error;
          await Bun.sleep(15000);
        }
      }
    }
  }
  const result = compare(base, candidate);
  const decision = result.passed && calls === 6 ? "human-review" : "retain-baseline";
  save("decision", { ...result, calls, decision });
  console.log(decision);
}
