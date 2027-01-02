import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { buildRepo } from "./review-suite.ts";
import { recordExecution } from "./rsi.ts";

export async function review(
  repo: ReturnType<typeof buildRepo>,
  dir: string,
  unit: string,
  repeat: number,
  revision = "",
  witness: boolean | "predict" | "probes" = false,
) {
  const { files, bugs } = repo;
  const model = process.env.BENCH_AGENT_MODEL ?? "gemini-2.5-flash";
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new Error("Set GEMINI_API_KEY before starting the review");
  const runId = crypto.randomUUID();

  mkdirSync(dir, { recursive: true });
  const prompt =
    "Review these Python files for incorrect results or crashes. Return only a JSON array of real bugs with file, line (1-based), and issue. Use at most 16 findings with descriptions under 100 characters. Ignore style.\n" +
    (revision ? revision + "\n" : "") +
    Object.entries(files)
      .map(
        ([file, source]) =>
          file +
          "\n" +
          source
            .split("\n")
            .map((line, i) => i + 1 + ": " + line)
            .join("\n"),
      )
      .join("\n");
  const proof =
    witness === "probes"
      ? { probes: { type: "ARRAY", items: { type: "INTEGER" }, minItems: 4, maxItems: 4 } }
      : witness === "predict"
        ? { x: { type: "INTEGER" }, expected: { type: "INTEGER" } }
        : witness
          ? { x: { type: "INTEGER" }, actual: { type: "INTEGER" }, expected: { type: "INTEGER" } }
          : {};
  const start = performance.now();
  let output = "";
  let usage;
  let agentOutcome = "error";
  let record;
  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" +
        encodeURIComponent(model) +
        ":generateContent",
      {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        signal: AbortSignal.timeout(180000),
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0,
            responseMimeType: "application/json",
            responseSchema: {
              type: "ARRAY",
              maxItems: 16,
              items: {
                type: "OBJECT",
                properties: {
                  file: { type: "STRING" },
                  line: { type: "INTEGER" },
                  issue: { type: "STRING" },
                  ...proof,
                },
                required: ["file", "line", "issue", ...Object.keys(proof)],
              },
            },
          },
        }),
      },
    );
    if (!response.ok) throw new Error("Gemini HTTP " + response.status);
    const data = (await response.json()) as {
      candidates?: {
        content?: { parts?: { text?: string; thought?: boolean }[] };
        finishReason: string;
      }[];
      usageMetadata?: { promptTokenCount: number; totalTokenCount: number };
    };
    const candidate = data.candidates?.[0];
    output =
      candidate?.content?.parts
        ?.filter((p) => !p.thought)
        .map((p) => p.text)
        .join("") ?? "";
    if (data.usageMetadata) {
      const { promptTokenCount: input, totalTokenCount: total } = data.usageMetadata;
      usage = { input, output: total - input, total, cost: null };
    }
    agentOutcome = candidate?.finishReason === "STOP" ? "success" : "failed";
  } finally {
    record = recordExecution(
      dir,
      { provider: "google", model },
      {
        unit,
        repeat,
        attempt: 1,
        runId,
        agentOutcome,
        modifiedCode: false,
        wallMs: performance.now() - start,
        tools: [],
        output,
        usage,
      },
      bugs,
      prompt,
    );
  }
  if (!record.evaluation.score) throw new Error("Unscored review: " + record.evaluation.status);
  return record;
}

if (import.meta.main) {
  const dir = join("results", "gemini-" + crypto.randomUUID());
  const record = await review(buildRepo(), dir, "whole-repo", 0);
  console.log(dir, record.evaluation.score, record.reflection);
}
