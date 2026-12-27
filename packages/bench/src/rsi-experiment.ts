import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildRepo } from "./review-suite.ts";
import { review } from "./rsi-gemini.ts";
import { heldOut } from "./rsi-holdout.ts";

type Run = Awaited<ReturnType<typeof review>>;

export function propose(lines: string[], falseAlarms: number) {
  const rules = [
    [/split|\[:/, "Test repeated whitespace and output length including suffixes."],
    [/pct|round|\//, "Verify percentage units, rounding and zero divisors."],
    [/get\(|[+\-]=/, "Check state bounds after updates and missing keys."],
    [/len\(|\[|range/, "Trace zero, one and boundary sizes."],
  ] as const;
  return [
    "Check every function against its intended behavior.",
    ...rules
      .filter(([pattern]) => lines.some((line) => pattern.test(line)))
      .map(([, rule]) => rule),
    falseAlarms ? "Reject speculative findings." : "",
    "Require a concrete failing input before reporting each bug.",
  ]
    .filter(Boolean)
    .join(" ");
}

function metrics(run: Run) {
  const score = run.evaluation.score;
  if (!score || !run.usage?.total) throw new Error("Missing score or token count");
  return {
    found: score.found,
    bugs: score.bugs,
    findings: score.findings,
    alarms: score.falsePositivesOnCleanFile,
    tokens: run.usage.total,
  };
}
type Sample = ReturnType<typeof metrics>;
function summarize(rows: Sample[]) {
  const sum = (key: keyof Sample) => rows.reduce((total, row) => total + row[key], 0);
  return {
    recall: sum("found") / sum("bugs"),
    precision: sum("found") / (sum("findings") || 1),
    alarms: sum("alarms"),
    meanTokens: sum("tokens") / rows.length,
  };
}
import { evaluatePromotionGate, type NoiseGateOptions } from "@alineo-labs/rsi";

export function compare(base: Sample[], revised: Sample[]) {
  if (base.length !== 3 || revised.length !== 3) throw new Error("Three pairs required");
  const before = summarize(base),
    after = summarize(revised);
  const passed =
    after.recall > before.recall &&
    after.precision >= before.precision &&
    after.alarms <= before.alarms &&
    after.meanTokens <= before.meanTokens * 1.1 &&
    revised.every((row, i) => row.found >= base[i].found);
  return { before, after, passed, base, revised };
}

/** Noise-aware, retry-separated promotion comparison (B6, B7). */
export function compareWithNoise(
  base: Sample[],
  revised: Sample[],
  options: NoiseGateOptions = {},
) {
  return evaluatePromotionGate(base, revised, options);
}

if (import.meta.main) {
  const resume = process.argv[2];
  if (resume && !/^paired-[a-f0-9-]{36}$/.test(resume)) throw new Error("Invalid run name");
  const dir = join("results", resume ?? "paired-" + crypto.randomUUID());
  mkdirSync(dir, { recursive: true });
  console.log(dir);
  const save = (file: string, value: unknown) =>
    writeFileSync(join(dir, file + ".json"), JSON.stringify(value, null, 2));
  const dev = buildRepo();
  const history: Run[] = resume
    ? readFileSync(join(dir, "executions.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Run)
    : [];
  let calls = history.length;
  async function obtain(repo: typeof dev, unit: string, repeat: number, extra = "") {
    const existing = history.find(
      (r) => r.unit === unit && r.repeat === repeat && r.evaluation.score,
    );
    if (existing) return existing;
    for (;;) {
      if (calls >= 12) throw new Error("Call budget exhausted");
      calls++;
      try {
        return await review(repo, dir, unit, repeat, extra);
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !/Gemini HTTP (503|429)/.test(error.message) ||
          calls >= 12
        )
          throw error;
        await Bun.sleep(15000);
      }
    }
  }
  const first = await obtain(dev, "development-base", 0);
  const evidence = first.evaluation.evidence!;
  const revision = propose(
    evidence.missed.map((b) => dev.files[b.file].split("\n")[b.line - 1]),
    evidence.unmatched.length,
  );
  if (
    resume &&
    (JSON.parse(readFileSync(join(dir, "candidate.json"), "utf8")) as { revision: string })
      .revision !== revision
  )
    throw new Error("Candidate changed");
  save("candidate", { parent: first.promptSha256, revision });
  async function paired(stage: string, repo: typeof dev, initial?: Run) {
    const base: Sample[] = [],
      revised: Sample[] = [];
    for (let i = 0; i < 3; i++) {
      if (stage === "development" && i === 2 && calls > 4) break;
      for (const variant of i === 1 ? ["candidate", "base"] : ["base", "candidate"]) {
        const original = variant === "base";
        const run =
          original && i === 0 && initial
            ? initial
            : await obtain(repo, stage + "-" + variant, i, original ? "" : revision);
        (original ? base : revised).push(metrics(run));
        console.log(stage, variant, i, metrics(run));
      }
    }
    const result =
      base.length === 3
        ? compare(base, revised)
        : {
            before: summarize(base),
            after: summarize(revised),
            base,
            revised,
            passed: false,
            incomplete: true,
          };
    save(stage, result);
    return result;
  }
  const saved = join(dir, "development.json");
  const development =
    resume && existsSync(saved)
      ? (JSON.parse(readFileSync(saved, "utf8")) as Awaited<ReturnType<typeof paired>>)
      : await paired("development", dev, first);
  // Evaluate the single frozen hypothesis even if development fails, for diagnosis only.
  const acceptance = await paired("acceptance", heldOut());
  const decision =
    !history.some((r) => !r.evaluation.score) && development.passed && acceptance.passed
      ? "human-review"
      : "retain-baseline";
  save("decision", { decision, development, acceptance });
  console.log(decision);
}
