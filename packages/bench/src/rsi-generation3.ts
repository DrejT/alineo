import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mixedSuite, checkContracts, policy } from "./rsi-contracts.ts";
import { independent } from "./rsi-independent.ts";
import { runtimePrompt, verify } from "./rsi-generation2.ts";
import { learn, instructions, screen, type Counts } from "./rsi-memory.ts";
import seed from "./rsi-memory-seed.json";
import { compare } from "./rsi-experiment.ts";
import { review } from "./rsi-gemini.ts";

const path = "results/rsi-memory.json";
const contracts = process.argv.includes("--contracts");
const memory = Object.entries(seed).reduce(
  (_, [source, counts]) => learn(path, source, counts),
  {},
);
const rules = policy(memory);
const revision = instructions(memory);
const id = "generation3-" + crypto.randomUUID();
const dir = join("results", id);
mkdirSync(dir, { recursive: true });
console.log(dir);
const save = (name: string, value: unknown) =>
  writeFileSync(join(dir, name + ".json"), JSON.stringify(value, null, 2));
save("frozen", { memory, revision, runtimePrompt, contracts, rules });
const suite = contracts ? mixedSuite() : independent();
const rejected: Counts = { passedInput: 0, wrongExpectation: 0, cleanAlarm: 0 };
type Sample = ReturnType<typeof verify>["sample"];
const base: Sample[] = [],
  candidate: Sample[] = [];
let calls = 0;
for (let i = 0; i < 3; i++) {
  for (const multi of contracts ? [false] : i === 1 ? [true, false] : [false, true]) {
    const unit = multi ? "candidate" : "baseline";
    for (;;) {
      if (++calls > 12) throw Error("Request budget exhausted");
      try {
        const run = await review(
          suite.repo,
          dir,
          unit,
          i,
          multi ? revision : runtimePrompt,
          multi ? "probes" : "predict",
        );
        if (!run.usage?.total) throw Error("Missing usage");
        const screened = screen(
          JSON.parse(run.output) as Parameters<typeof screen>[0],
          suite.observations,
          multi,
        );
        const result = verify(screened.findings, suite, run.usage.total);
        if (contracts) {
          const filtered = checkContracts(
            suite.repo.files,
            suite.observations,
            screened.findings,
            rules,
          );
          const upgraded = verify(filtered, suite, run.usage.total);
          save("candidate-" + i, upgraded);
          candidate.push(upgraded.sample);
          console.log("candidate", i, upgraded.sample);
          rejected.passedInput += screened.rejected.passedInput;
          for (const check of upgraded.checks)
            if (!check.valid) {
              if (suite.oracle.get(check.file)?.size === 0) rejected.cleanAlarm++;
              else rejected.wrongExpectation++;
            }
        }
        if (multi) {
          rejected.passedInput += screened.rejected.passedInput;
          for (const check of result.checks) {
            if (!check.valid) {
              if (suite.oracle.get(check.file)?.size === 0) rejected.cleanAlarm++;
              else rejected.wrongExpectation++;
            }
          }
        }
        save(unit + "-" + i, result);
        (multi ? candidate : base).push(result.sample);
        console.log(unit, i, result.sample);
        break;
      } catch (e) {
        if (!(e instanceof Error) || !/Gemini HTTP (429|503)/.test(e.message) || calls >= 12)
          throw e;
        await Bun.sleep(15000);
      }
    }
  }
}
const result = compare(base, candidate);
const decision =
  result.passed && calls === (contracts ? 3 : 6) ? "human-review" : "retain-baseline";
save("decision", { ...result, decision, calls, rejected });
learn(path, id, rejected);
console.log(decision);
