// Generic hypothesis space. Constants come from public contracts, never the model output.
const transforms = {
  identity: (x: number) => x,
  magnitude: Math.abs,
  positive: (x: number) => Math.max(0, x),
};
const ops = {
  floor: (x: number, a: number) => Math.floor(x / a),
  ceil: (x: number, a: number) => Math.ceil(x / a),
  truncate: (x: number, a: number) => Math.trunc(x / a),
  subtract: (x: number, a: number) => x - a,
  add: (x: number, a: number) => x + a,
  distance: (x: number, a: number) => Math.abs(x - a),
  product: (x: number, a: number) => x * a,
  excess: (x: number, a: number) => Math.max(0, x - a),
  above: (x: number, a: number) => Number(x > a),
  below: (x: number, a: number) => Number(x < a),
  atLeast: (x: number, a: number) => Number(x >= a),
  remainder: (x: number, a: number) => ((x % a) + a) % a,
  interval: (x: number, a: number, b: number) => Number(a <= x && x <= b),
  bound: (x: number, a: number, b: number) => Math.min(b, Math.max(a, x)),
};
type Hypothesis = { input: keyof typeof transforms; op: keyof typeof ops };
export type Strategy = { pattern: string; hypotheses: Hypothesis[]; origin: string };
function parse(source: string) {
  const params: number[] = [];
  const pattern = source.split('"""')[1]?.replace(/-?\d+/g, (n) => {
    if (Math.abs(Number(n)) < 2) return n;
    params.push(Number(n));
    return "#";
  });
  return { pattern, params };
}
function predict(h: Hypothesis, x: number, p: number[]) {
  return ops[h.op](transforms[h.input](x), p[0], p[1]);
}
export function fit(source: string, expected: number[], origin: string): Strategy | undefined {
  const { pattern, params } = parse(source);
  if (!pattern || !params.length || params.length > 2 || expected.length !== 201) return;
  const hypotheses: Hypothesis[] = [];
  for (const input of Object.keys(transforms) as Hypothesis["input"][]) {
    for (const op of Object.keys(ops) as Hypothesis["op"][]) {
      if (ops[op].length !== params.length + 1) continue;
      if (expected.every((y, i) => predict({ input, op }, i - 100, params) === y))
        hypotheses.push({ input, op });
    }
  }
  if (hypotheses.length) return { pattern, hypotheses, origin };
}
export function applyStrategies(
  strategies: Strategy[],
  files: Record<string, string>,
  observations: Map<string, number[]>,
  base: Array<{
    file: string;
    line: number;
    issue: string;
    x: number;
    actual: number;
    expected: number;
  }>,
) {
  const output = new Map(base.map((f) => [f.file, f]));
  const covered: string[] = [];
  for (const [file, source] of Object.entries(files)) {
    const { pattern, params } = parse(source);
    const models = strategies.filter((r) => r.pattern === pattern).flatMap((r) => r.hypotheses);
    const row = observations.get(file);
    if (!models.length || !row || row.length !== 201) continue;
    const expected = row.map((_, i) => predict(models[0], i - 100, params));
    if (
      !expected.every(
        (y, i) => Number.isSafeInteger(y) && models.every((m) => predict(m, i - 100, params) === y),
      )
    )
      continue;
    const line = source.split("\n").findIndex((l) => l.trimStart().startsWith("return ")) + 1;
    if (!line) continue;
    covered.push(file);
    output.delete(file);
    const i = row.findIndex((v, j) => v !== expected[j]);
    if (i >= 0)
      output.set(file, {
        file,
        line,
        x: i - 100,
        actual: row[i],
        expected: expected[i],
        issue: "Disagrees with learned " + models[0].op + " rule",
      });
  }
  return { findings: [...output.values()], covered };
}

// Runtime feedback deliberately accepts only structured signals. Model and tool text
// must never become instructions for another execution.
export interface TurnEvidence {
  runId: string;
  agentId: string;
  seq: number;
  outcome: "success" | "failed";
  toolErrors: number;
}

type Lesson = "check-tool" | "recover" | "none";
interface Progress {
  version: 1;
  turns: number;
  failures: number;
  lesson: Lesson;
  last: TurnEvidence;
  cursors: Array<{ runId: string; seq: number }>;
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function valid(value: unknown): value is Progress {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<Progress>;
  return (
    v.version === 1 &&
    count(v.turns) &&
    count(v.failures) &&
    v.failures <= v.turns &&
    (v.lesson === "check-tool" || v.lesson === "recover" || v.lesson === "none") &&
    Array.isArray(v.cursors) &&
    v.cursors.length <= 32 &&
    v.cursors.every((c) => typeof c?.runId === "string" && count(c.seq))
  );
}

/** Undefined means a duplicate or older event in the bounded replay window. */
export function reflectTurn(previous: unknown, event: TurnEvidence): Progress | undefined {
  const state = valid(previous) ? previous : undefined;
  if (state?.cursors.some((c) => c.runId === event.runId && c.seq >= event.seq)) return;
  const cursors = (state?.cursors ?? []).filter((c) => c.runId !== event.runId).slice(-31);
  cursors.push({ runId: event.runId, seq: event.seq });
  return {
    version: 1,
    turns: (state?.turns ?? 0) + 1,
    failures: (state?.failures ?? 0) + Number(event.outcome === "failed"),
    lesson: event.toolErrors > 0 ? "check-tool" : event.outcome === "failed" ? "recover" : "none",
    last: event,
    cursors,
  };
}

export function nextHint(previous: unknown): string | undefined {
  if (!valid(previous)) return;
  if (previous.lesson === "check-tool")
    return "Before using a tool, verify required arguments and check its result before relying on it.";
  if (previous.lesson === "recover")
    return "Check prerequisites and verify the outcome before reporting completion.";
  return;
}
