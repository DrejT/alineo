import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { REVIEW_PROMPT, parseFindings, scoreReview, type SeededBug } from "./review-suite.ts";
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
  usage?: Usage;
  output: string;
}

export function recordExecution(
  dir: string,
  spec: { provider: string; model: string },
  execution: Execution,
  bugs: SeededBug[],
) {
  const record = {
    schemaVersion: 1,
    completedAt: new Date().toISOString(),
    task: "code-review",
    promptSha256: createHash("sha256").update(REVIEW_PROMPT).digest("hex"),
    ...spec,
    ...execution,
    evaluation: evaluate(execution, bugs),
  };
  appendFileSync(join(dir, "executions.jsonl"), JSON.stringify(record) + "\n");
  return record;
}

export function evaluate(execution: Execution, bugs: SeededBug[]) {
  const { output, modifiedCode, agentOutcome, usage, wallMs } = execution;
  const findings = parseFindings(output);
  let valid = false;
  try {
    const parsed: unknown = JSON.parse(output);
    valid = Array.isArray(parsed) && parsed.length === findings.length &&
      parsed.every(item => typeof item?.line === "number" && Number.isInteger(item.line) &&
        item.line > 0 && typeof item.file === "string" && item.file.trim().length > 0);
  } catch {
    // Missing or corrupt output is distinct from a successful empty review.
  }
  const status = agentOutcome !== "success" ? "execution-failed"
    : modifiedCode !== false ? "integrity-failed"
    : !valid ? "invalid-output" : "scored";
  const score = status === "scored" ? scoreReview(findings, bugs) : null;
  return {
    status, score,
    tokensPerHit: score?.found && usage?.total ? usage.total / score.found : null,
    msPerHit: score?.found ? wallMs / score.found : null,
  };
}
