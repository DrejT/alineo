// P1: Real-world repository evaluation harness and template-overlap checker (B2).
// Works with arbitrary repository tasks rather than synthetic 201-integer functions.
import {
  evaluatePromotionGate,
  type EvalSample,
  type NoiseGateOptions,
  type NoiseGateResult,
} from "./promotion";
import { parseDocstringPattern } from "./strategy";

export interface RepoEvalCase {
  caseId: string;
  repoId: string;
  /** Whether this case belongs to the regression suite (must never regress). */
  regression?: boolean;
  /** Held-out suite label to enforce separation from proposer/training material. */
  split: "development" | "acceptance" | "regression";
  /** Optional normalized template key for leakage checks. */
  templateKey?: string;
}

export interface CaseRunResult {
  caseId: string;
  passed: boolean;
  falseAlarm: boolean;
  tokens: number;
  verifyMs: number;
  error?: string;
}

export interface RepoEvalConfig {
  repeats?: number;
  noise?: NoiseGateOptions;
}

export interface RepoEvalReport {
  evalId: string;
  baselineRuns: EvalSample[];
  candidateRuns: EvalSample[];
  gate: NoiseGateResult;
  failedCaseIds: string[];
  regressedCaseIds: string[];
  totalVerifyMs: number;
  totalTokens: number;
  errors: number;
}

export interface TemplateOverlapReport {
  totalTest: number;
  overlapping: string[];
  disjoint: string[];
  overlapRatio: number;
}

/**
 * Quantify docstring/template overlap between training patterns and test files (B2)
 * so evaluations always separate seen-template transfer from unseen generalization.
 */
export function checkTemplateOverlap(
  trainingPatterns: readonly string[],
  testFiles: Record<string, string>,
): TemplateOverlapReport {
  const trainSet = new Set(trainingPatterns);
  const overlapping: string[] = [];
  const disjoint: string[] = [];
  for (const [file, source] of Object.entries(testFiles)) {
    const { pattern } = parseDocstringPattern(source);
    if (pattern && trainSet.has(pattern)) overlapping.push(file);
    else disjoint.push(file);
  }
  const totalTest = overlapping.length + disjoint.length;
  return {
    totalTest,
    overlapping,
    disjoint,
    overlapRatio: totalTest > 0 ? overlapping.length / totalTest : 0,
  };
}

function toEvalSample(results: CaseRunResult[]): EvalSample {
  const bugs = results.length;
  const found = results.filter((r) => r.passed).length;
  const alarms = results.filter((r) => r.falseAlarm).length;
  const findings = found + alarms;
  const tokens = results.reduce((s, r) => s + r.tokens, 0);
  const verifyMs = results.reduce((s, r) => s + r.verifyMs, 0);
  return { found, bugs, findings, alarms, tokens, verifyMs };
}

export async function runRepoEvaluation(
  cases: RepoEvalCase[],
  executeCase: (
    arm: "baseline" | "candidate",
    testCase: RepoEvalCase,
    repeat: number,
  ) => Promise<CaseRunResult>,
  config: RepoEvalConfig = {},
): Promise<RepoEvalReport> {
  const repeats = config.repeats ?? 3;
  const evalId = `eval_${Date.now()}`;
  const baselineRuns: EvalSample[] = [];
  const candidateRuns: EvalSample[] = [];
  const regressionFailures = new Set<string>();
  const failedCases = new Set<string>();
  let totalVerifyMs = 0;
  let totalTokens = 0;
  let errors = 0;

  for (let r = 0; r < repeats; r++) {
    const baseResults: CaseRunResult[] = [];
    const candResults: CaseRunResult[] = [];
    // Alternate arm order on odd repeats to reduce order/cache bias.
    const order: Array<"baseline" | "candidate"> =
      r % 2 === 1 ? ["candidate", "baseline"] : ["baseline", "candidate"];
    for (const arm of order) {
      for (const testCase of cases) {
        const res = await executeCase(arm, testCase, r);
        totalVerifyMs += res.verifyMs;
        totalTokens += res.tokens;
        if (res.error) errors++;
        if (arm === "baseline") baseResults.push(res);
        else {
          candResults.push(res);
          if (!res.passed) failedCases.add(testCase.caseId);
        }
      }
    }
    const baseById = new Map(baseResults.map((c) => [c.caseId, c]));
    for (const cand of candResults) {
      const base = baseById.get(cand.caseId);
      const testCase = cases.find((c) => c.caseId === cand.caseId);
      if (testCase?.regression && base?.passed && !cand.passed) {
        regressionFailures.add(cand.caseId);
      }
    }
    baselineRuns.push(toEvalSample(baseResults));
    candidateRuns.push(toEvalSample(candResults));
  }

  const regressedCaseIds = [...regressionFailures];
  const gate = evaluatePromotionGate(baselineRuns, candidateRuns, {
    minPairs: repeats,
    ...config.noise,
    regressedCaseIds,
  });

  return {
    evalId,
    baselineRuns,
    candidateRuns,
    gate,
    failedCaseIds: [...failedCases],
    regressedCaseIds,
    totalVerifyMs,
    totalTokens,
    errors,
  };
}
