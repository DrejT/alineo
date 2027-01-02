import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { REVIEW_PROMPT, parseFindings, analyzeReview, type SeededBug } from "./review-suite.ts";
import { withToolHint } from "./alineod.ts";
import type { Usage } from "./trace.ts";

export interface Execution {
  unit: string;
  repeat: number;
  attempt: number;
  runId: string | null;
  agentOutcome: string | null;
  modifiedCode: boolean | null;
  wallMs: number;
  tools: string[];
  usage?: Omit<Usage, "cost"> & { cost: number | null };
  output: string;
}

export function recordExecution(
  dir: string,
  spec: { provider: string; model: string },
  execution: Execution,
  bugs: SeededBug[],
  prompt = withToolHint(REVIEW_PROMPT),
) {
  const evaluation = evaluate(execution, bugs);
  const record = {
    schemaVersion: 1,
    completedAt: new Date().toISOString(),
    task: "code-review",
    promptSha256:
      spec.provider === "offline" ? null : createHash("sha256").update(prompt).digest("hex"),
    ...spec,
    ...execution,
    evaluation,
    reflection: reflect(evaluation),
  };
  appendFileSync(join(dir, "executions.jsonl"), JSON.stringify(record) + "\n");
  return record;
}

// Invalid evidence cannot earn hits, but a completed attempt still faced every seeded bug.
export function reviewTotals<
  T extends { agentOutcome: string | null; evaluationStatus?: string; bugs: number; found: number },
>(rows: T[]) {
  const scored = rows.filter((row) => row.agentOutcome === "success");
  return {
    scored,
    totalBugs: scored.reduce((sum, row) => sum + row.bugs, 0),
    totalFound: scored.reduce((sum, row) => sum + row.found, 0),
    invalidOutputRuns: scored.filter((row) => row.evaluationStatus === "invalid-output").length,
    integrityFailedRuns: scored.filter((row) => row.evaluationStatus === "integrity-failed").length,
  };
}

export function evaluate(execution: Execution, bugs: SeededBug[]) {
  const { output, modifiedCode, agentOutcome, usage, wallMs } = execution;
  const findings = parseFindings(output);
  let valid = false;
  try {
    const parsed: unknown = JSON.parse(output);
    valid =
      Array.isArray(parsed) &&
      parsed.length === findings.length &&
      parsed.every(
        (item: unknown) =>
          item !== null &&
          typeof item === "object" &&
          "line" in item &&
          "file" in item &&
          typeof item.line === "number" &&
          Number.isInteger(item.line) &&
          item.line > 0 &&
          typeof item.file === "string" &&
          item.file.trim().length > 0,
      );
  } catch {
    // Missing or corrupt output is distinct from a successful empty review.
  }
  const status =
    agentOutcome !== "success"
      ? "execution-failed"
      : modifiedCode !== false
        ? "integrity-failed"
        : !valid
          ? "invalid-output"
          : "scored";
  const analysis = status === "scored" ? analyzeReview(findings, bugs) : null;
  const score = analysis?.score ?? null;
  return {
    status,
    score,
    evidence: analysis
      ? { missed: analysis.missed, detected: analysis.detected, unmatched: analysis.unmatched }
      : null,
    tokensPerHit: score?.found && usage?.total ? usage.total / score.found : null,
    msPerHit: score?.found ? wallMs / score.found : null,
  };
}

// Only report observed discrepancies. A location match cannot establish intent or root cause.
export function reflect({ status, score, evidence }: ReturnType<typeof evaluate>) {
  if (!score || !evidence) {
    const action =
      status === "invalid-output"
        ? "Validate review.json against the required array format."
        : status === "integrity-failed"
          ? "Check sandbox access and restore the original files before scoring."
          : "Check daemon connectivity and agent logs before retrying.";
    return { summary: status, actions: [action] };
  }
  const actions: string[] = [];
  if (evidence.missed.length)
    actions.push("Trace inputs through the missed locations and reproduce each failure.");
  if (evidence.unmatched.length)
    actions.push("Deduplicate findings and require a failing example for unmatched reports.");
  if (score.falsePositivesOnCleanFile)
    actions.push("Recheck clean control findings against expected behavior.");
  if (!actions.length)
    actions.push("Verify the result on unseen fixtures before reusing this strategy.");
  return {
    summary: `${score.found}/${score.bugs} matched, ${evidence.missed.length} missed, ${evidence.unmatched.length} unmatched findings`,
    actions,
  };
}
