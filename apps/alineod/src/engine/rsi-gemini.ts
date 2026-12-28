import { containerAnswerVerifier } from "./rsi-answer-verifier";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { evaluatePromotionGate, type EvalSample, type ExperimentEvaluator } from "@alineo-labs/rsi";

const suiteSchema = z
  .array(
    z.object({
      input: z.string().min(1).max(4096),
      expected: z.string().min(1).max(512),
    }),
  )
  .min(3)
  .max(12);

/** Operator-owned exact-answer cases. Expected outputs stay in the daemon. */
export function configuredGeminiEvaluator(): ExperimentEvaluator | undefined {
  const path = process.env.ALINEOD_RSI_GEMINI_SUITE;
  if (!path) return undefined;
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw Error("ALINEOD_RSI_GEMINI_SUITE requires GEMINI_API_KEY");
  const image = process.env.ALINEOD_RSI_VERIFIER_IMAGE;
  if (!image) throw Error("ALINEOD_RSI_GEMINI_SUITE requires ALINEOD_RSI_VERIFIER_IMAGE");
  const verifyAnswer = containerAnswerVerifier(image);
  const apiKey = key;
  const cases = suiteSchema.parse(JSON.parse(readFileSync(path, "utf8")) as unknown);
  return async (_experiment, baseline, candidate) => {
    const before: EvalSample[] = [],
      after: EvalSample[] = [];
    const started = performance.now();
    async function evaluate(prompt: string, input: string, expected: string) {
      const response = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
          headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: prompt }] },
            contents: [{ parts: [{ text: input }] }],
            generationConfig: {
              temperature: 0,
              maxOutputTokens: 512,
              thinkingConfig: { thinkingBudget: 0 },
            },
          }),
        },
      );
      if (!response.ok) throw Error(`Gemini evaluation HTTP ${response.status}`);
      const data = (await response.json()) as {
        candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
        usageMetadata?: { totalTokenCount?: number };
      };
      const result = data.candidates?.[0];
      const text = result?.content?.parts
        ?.map((p) => p.text ?? "")
        .join("")
        .trim();
      const tokens = data.usageMetadata?.totalTokenCount;
      if (result?.finishReason !== "STOP" || !text || typeof tokens !== "number") {
        throw Error("Incomplete Gemini evaluation");
      }
      const found = Number(await verifyAnswer(text, expected));
      return { bugs: 1, found, findings: 1, alarms: 1 - found, tokens };
    }
    for (const [index, row] of cases.entries()) {
      if (index % 2 === 0) {
        before.push(await evaluate(baseline.prompt, row.input, row.expected));
        after.push(await evaluate(candidate.prompt, row.input, row.expected));
      } else {
        after.push(await evaluate(candidate.prompt, row.input, row.expected));
        before.push(await evaluate(baseline.prompt, row.input, row.expected));
      }
    }
    const regressedCaseIds = before.flatMap((row, i) =>
      row.found && !after[i].found ? [String(i)] : [],
    );
    return {
      gate: evaluatePromotionGate(before, after, { regressedCaseIds }),
      callsUsed: 2 * cases.length,
      tokensUsed: [...before, ...after].reduce((total, row) => total + row.tokens, 0),
      verifyMs: Math.round(performance.now() - started),
    };
  };
}
