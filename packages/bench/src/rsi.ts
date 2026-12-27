import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { REVIEW_PROMPT } from "./review-suite.ts";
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
) {
  const record = {
    schemaVersion: 1,
    completedAt: new Date().toISOString(),
    task: "code-review",
    promptSha256: createHash("sha256").update(REVIEW_PROMPT).digest("hex"),
    ...spec,
    ...execution,
  };
  appendFileSync(join(dir, "executions.jsonl"), JSON.stringify(record) + "\n");
  return record;
}
