import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { buildRepo } from "./review-suite.ts";
import { recordExecution } from "./rsi.ts";

const { files, bugs } = buildRepo();
const model = process.env.BENCH_AGENT_MODEL ?? "gemini-2.5-flash";
const key = process.env.GEMINI_API_KEY?.trim();
if (!key) throw new Error("Set GEMINI_API_KEY before starting the review");
const runId = crypto.randomUUID();
const dir = join("results", "gemini-" + runId);
mkdirSync(dir, { recursive: true });
const prompt =
  "Review these Python files for incorrect results or crashes. Return only a JSON array of real bugs with file, line (1-based), and issue. Use at most 16 findings with descriptions under 100 characters. Ignore style.\n" +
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
const start = performance.now();
let output = "";
let usage;
let agentOutcome = "error";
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
              },
              required: ["file", "line", "issue"],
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
  const record = recordExecution(
    dir,
    { provider: "google", model },
    {
      unit: "whole-repo",
      repeat: 0,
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
  console.log(dir, record.evaluation.score, record.reflection);
  if (!record.evaluation.score) process.exitCode = 1;
}
