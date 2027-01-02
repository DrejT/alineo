import { evaluatePromotionGate, sha256Hex, type ExperimentEvaluator } from "@alineo-labs/rsi";

export interface AuditorFixture {
  id: string;
  diff: string;
  expected: readonly string[];
}

/**
 * A single bounded completion. The adapter must enforce the total token envelope
 * and honor cancellation. Fixture contents are data; the evaluator executes no repo code.
 */
export type AuditorCompletion = (request: {
  prompt: string;
  diff: string;
  maxTokens: number;
  signal: AbortSignal;
}) => Promise<{ output: string; tokens: number }>;

function parseFindings(output: string): string[] | undefined {
  try {
    const value: unknown = JSON.parse(output);
    if (!Array.isArray(value) || !value.every((item: unknown) => typeof item === "string")) {
      return undefined;
    }
    return [...new Set<string>(value)];
  } catch {
    return undefined;
  }
}

export function createAuditorEvaluator(options: {
  specName: string;
  heldOut: readonly AuditorFixture[];
  developmentIds: readonly string[];
  complete: AuditorCompletion;
}): ExperimentEvaluator {
  const fixtures = structuredClone(options.heldOut);
  const seen = new Set(options.developmentIds);
  if (
    fixtures.length < 3 ||
    !fixtures.some((item) => !item.expected.length) ||
    !fixtures.some((item) => item.expected.length)
  ) {
    throw new Error(
      "Provide at least three held-out fixtures including clean and defective changes",
    );
  }
  for (const item of fixtures) {
    if (seen.has(item.id)) throw new Error(`Repeated or development fixture: ${item.id}`);
    seen.add(item.id);
  }
  return async (experiment, baseline, candidate, budget) => {
    if (experiment.specName !== options.specName) throw new Error("No evaluator for this spec");
    if (!budget) throw new Error("Auditor evaluation requires a budget reservation");
    const calls = fixtures.length * 2;
    const maxTokens = Math.floor(budget.tokens / calls);
    if (calls > budget.calls || maxTokens < 1 || budget.verifyMs < 1) {
      throw new Error("Budget cannot cover the held-out evaluation");
    }
    const settleTime = budget.charge(0, 0, budget.verifyMs);
    const evaluationStarted = performance.now();
    const controller = new AbortController();
    const { signal } = controller;
    let settleTimeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      settleTimeout = setTimeout(() => {
        const error = new Error("Auditor evaluation deadline exceeded");
        controller.abort(error);
        reject(error);
      }, budget.verifyMs);
    });
    try {
      const rows = [];
      const regressedCaseIds = [];
      for (const [index, fixture] of fixtures.entries()) {
        const run = async (prompt: string) => {
          signal.throwIfAborted();
          const started = performance.now();
          // Charge the envelope before dispatch. If the adapter fails or loses its
          // response, the accounting still reflects the maximum work it could do.
          const settleCall = budget.charge(maxTokens, 1);
          const result = await Promise.race([
            options.complete({ prompt, diff: fixture.diff, maxTokens, signal }),
            deadline,
          ]);
          signal.throwIfAborted();
          if (
            !Number.isSafeInteger(result.tokens) ||
            result.tokens < 0 ||
            result.tokens > maxTokens
          ) {
            throw new Error("Completion exceeded its token envelope");
          }
          settleCall(result.tokens, 0);
          const findings = parseFindings(result.output);
          const expected = new Set(fixture.expected);
          return {
            valid: findings !== undefined,
            found: findings?.filter((finding) => expected.has(finding)).length ?? 0,
            bugs: expected.size,
            findings: findings?.length ?? 0,
            alarms: expected.size === 0 ? (findings?.length ?? 0) : 0,
            tokens: result.tokens,
            verifyMs: Math.round(performance.now() - started),
            artifactDigest: sha256Hex(result.output),
          };
        };
        const first = await run(index % 2 ? candidate.prompt : baseline.prompt);
        const second = await run(index % 2 ? baseline.prompt : candidate.prompt);
        const [before, after] = index % 2 ? [second, first] : [first, second];
        if (!after.valid || after.found < before.found) regressedCaseIds.push(fixture.id);
        rows.push({ fixtureId: fixture.id, before, after });
      }
      const gate = evaluatePromotionGate(
        rows.map((row) => row.before),
        rows.map((row) => row.after),
        {
          regressedCaseIds,
        },
      );
      const report = {
        baseline: baseline.promptSha256,
        candidate: candidate.promptSha256,
        rows,
        gate,
      };
      return {
        report,
        gate,
        evaluationDigest: sha256Hex(JSON.stringify(report)),
        tokensUsed: rows.reduce((sum, row) => sum + row.before.tokens + row.after.tokens, 0),
        callsUsed: calls,
        verifyMs: rows.reduce((sum, row) => sum + row.before.verifyMs + row.after.verifyMs, 0),
      };
    } finally {
      clearTimeout(settleTimeout);
      settleTime(0, Math.min(budget.verifyMs, Math.ceil(performance.now() - evaluationStarted)));
    }
  };
}
