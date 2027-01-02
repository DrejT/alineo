// Reproducible A/B ablation harness for measuring the real outcome effect of RSI guidance hints
// on identical failing tasks across K repeats (recommended change #3 from the PR #543/#544 review).
import { nextHintWithMeta, reflectTurn, type TurnEvidence } from "@alineo-labs/rsi";

export interface AblationTask {
  taskId: string;
  prompt: string;
  priorFailure: TurnEvidence;
}

export interface AblationAttempt {
  taskId: string;
  repeat: number;
  arm: "control" | "guided";
  passed: boolean;
  tokens: number;
  latencyMs: number;
  lesson?: string;
}

export interface AblationSummary {
  attempts: number;
  passes: number;
  passRate: number;
  meanTokens: number;
  meanLatencyMs: number;
  passRateStdDev: number;
}

export interface AblationReport {
  repeats: number;
  tasks: number;
  control: AblationSummary;
  guided: AblationSummary;
  passRateDelta: number;
  meanTokensDelta: number;
  meanLatencyMsDelta: number;
  exceedsControlNoise: boolean;
  attempts: AblationAttempt[];
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function stdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1));
}

function summarize(attempts: AblationAttempt[], repeats: number): AblationSummary {
  const passes = attempts.filter((a) => a.passed).length;
  const perRepeat = Array.from({ length: repeats }, (_, r) => {
    const slice = attempts.filter((a) => a.repeat === r);
    return slice.length > 0 ? slice.filter((a) => a.passed).length / slice.length : 0;
  });
  return {
    attempts: attempts.length,
    passes,
    passRate: attempts.length > 0 ? passes / attempts.length : 0,
    meanTokens: mean(attempts.map((a) => a.tokens)),
    meanLatencyMs: mean(attempts.map((a) => a.latencyMs)),
    passRateStdDev: stdDev(perRepeat),
  };
}

export async function runGuidanceAblation(
  tasks: AblationTask[],
  repeats: number,
  execute: (input: {
    task: AblationTask;
    repeat: number;
    arm: "control" | "guided";
    prompt: string;
    lesson?: string;
  }) => Promise<{ passed: boolean; tokens: number; latencyMs: number }>,
): Promise<AblationReport> {
  if (repeats < 1) throw new Error("repeats must be >= 1");
  const attempts: AblationAttempt[] = [];
  for (let r = 0; r < repeats; r++) {
    // Alternate arm order on odd repeats to reduce order bias.
    const order: Array<"control" | "guided"> =
      r % 2 === 1 ? ["guided", "control"] : ["control", "guided"];
    for (const task of tasks) {
      const state = reflectTurn(undefined, task.priorFailure);
      const guidance = nextHintWithMeta(state);
      for (const arm of order) {
        const prompt =
          arm === "guided" && guidance
            ? `Execution reminder: ${guidance.hint}\n\n${task.prompt}`
            : task.prompt;
        const result = await execute({
          task,
          repeat: r,
          arm,
          prompt,
          ...(arm === "guided" && guidance ? { lesson: guidance.lesson } : {}),
        });
        attempts.push({
          taskId: task.taskId,
          repeat: r,
          arm,
          passed: result.passed,
          tokens: result.tokens,
          latencyMs: result.latencyMs,
          ...(arm === "guided" && guidance ? { lesson: guidance.lesson } : {}),
        });
      }
    }
  }
  const control = summarize(
    attempts.filter((a) => a.arm === "control"),
    repeats,
  );
  const guided = summarize(
    attempts.filter((a) => a.arm === "guided"),
    repeats,
  );
  const passRateDelta = guided.passRate - control.passRate;
  return {
    repeats,
    tasks: tasks.length,
    control,
    guided,
    passRateDelta,
    meanTokensDelta: guided.meanTokens - control.meanTokens,
    meanLatencyMsDelta: guided.meanLatencyMs - control.meanLatencyMs,
    exceedsControlNoise: passRateDelta > control.passRateStdDev,
    attempts,
  };
}
