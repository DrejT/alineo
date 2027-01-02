import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { buildRepo } from "./review-suite.ts";
import { recordExecution } from "./rsi.ts";

// Deliberately shallow local reviewer. No access to labels during detection.
function scan(files: Record<string, string>) {
  return Object.entries(files).flatMap(([file, source]) =>
    source.split("\n").flatMap((line, index) => {
      const issue = line.includes("/ len(")
        ? "Check division by zero on empty input"
        : line.includes('.split(" ")')
          ? "Repeated spaces produce empty words"
          : line.includes("return self.items.pop()")
            ? "Check LIFO removal in a queue"
            : null;
      return issue ? [{ file, line: index + 1, issue }] : [];
    }),
  );
}

const { files, bugs } = buildRepo();
const runId = crypto.randomUUID();
const dir = join("results", "offline-" + runId);
mkdirSync(dir, { recursive: true });
const start = performance.now();
const output = JSON.stringify(scan(files));
const record = recordExecution(
  dir,
  { provider: "offline", model: "rule-based-smoke" },
  {
    unit: "whole-repo",
    repeat: 0,
    attempt: 1,
    runId,
    agentOutcome: "success",
    modifiedCode: false,
    wallMs: performance.now() - start,
    tools: ["scan"],
    output,
  },
  bugs,
);
console.log(dir, record.evaluation.score, record.reflection);
