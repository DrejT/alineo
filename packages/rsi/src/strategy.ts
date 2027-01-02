// Generic hypothesis space for pure single-integer-argument Python contracts.
// Constants come from public contracts, never from model output.
// Applicability is intentionally bounded to `domain: "int[-100,100]"`.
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

export type Hypothesis = {
  input: keyof typeof transforms;
  op: keyof typeof ops;
};

export type Strategy = {
  pattern: string;
  hypotheses: Hypothesis[];
  origin: string;
  /** Bounded applicability metadata (added to make narrow scope explicit). */
  domain?: "int[-100,100]";
  argCount?: number;
  safeMode?: "advisory" | "replace";
};

export interface StrategyMetadata {
  pattern: string;
  origin: string;
  domain: "int[-100,100]";
  argCount: number;
  safeMode: "advisory" | "replace";
  hypothesisCount: number;
}

/**
 * Derive explicit applicability metadata for a Strategy without altering the
 * serialized shape produced by `fit()` (preserving frozen Gen 4 snapshot equality).
 */
export function describeStrategy(strategy: Strategy): StrategyMetadata {
  const placeholderCount = (strategy.pattern.match(/#/g) ?? []).length;
  return {
    pattern: strategy.pattern,
    origin: strategy.origin,
    domain: strategy.domain ?? "int[-100,100]",
    argCount: strategy.argCount ?? placeholderCount,
    safeMode: strategy.safeMode ?? "advisory",
    hypothesisCount: strategy.hypotheses.length,
  };
}

export interface Finding {
  file: string;
  line: number;
  issue: string;
  x: number;
  actual: number;
  expected: number;
}

export interface ApplyStrategiesOptions {
  /**
   * `"advisory"` (default): never deletes existing findings on a covered file; only adds a
   * strategy discrepancy when no finding for that file exists yet. This prevents silently
   * hiding non-arithmetic bugs or bugs outside [-100, 100].
   *
   * `"replace"`: legacy single-bug synthetic benchmark mode that clears a covered file's
   * prior findings before re-adding any discrepancy in [-100, 100].
   */
  mode?: "advisory" | "replace";
}

export function parseDocstringPattern(source: string): {
  pattern: string | undefined;
  params: number[];
} {
  const params: number[] = [];
  const pattern = source.split('"""')[1]?.replace(/-?\d+/g, (n) => {
    if (Math.abs(Number(n)) < 2) return n;
    params.push(Number(n));
    return "#";
  });
  return { pattern, params };
}

function predict(h: Hypothesis, x: number, p: number[]): number {
  return ops[h.op](transforms[h.input](x), p[0], p[1]);
}

/**
 * Fit exact arithmetic hypotheses over 201 integer samples [-100..100] keyed by the
 * docstring template (with numeric constants >= 2 replaced by `#`).
 */
export function fit(source: string, expected: number[], origin: string): Strategy | undefined {
  const { pattern, params } = parseDocstringPattern(source);
  if (!pattern || !params.length || params.length > 2 || expected.length !== 201) return;
  const hypotheses: Hypothesis[] = [];
  for (const input of Object.keys(transforms) as Hypothesis["input"][]) {
    for (const op of Object.keys(ops) as Hypothesis["op"][]) {
      if (ops[op].length !== params.length + 1) continue;
      if (expected.every((y, i) => predict({ input, op }, i - 100, params) === y)) {
        hypotheses.push({ input, op });
      }
    }
  }
  if (hypotheses.length) return { pattern, hypotheses, origin };
  return undefined;
}

export function applyStrategies(
  strategies: Strategy[],
  files: Record<string, string>,
  observations: Map<string, number[]>,
  base: Finding[],
  options: ApplyStrategiesOptions = {},
): { findings: Finding[]; covered: string[]; preserved: string[]; mode: "advisory" | "replace" } {
  const mode = options.mode ?? "advisory";
  const output = new Map<string, Finding[]>();
  for (const finding of base) {
    const group = output.get(finding.file);
    if (group) group.push(finding);
    else output.set(finding.file, [finding]);
  }
  const extra: Finding[] = [];
  const covered: string[] = [];
  const preserved: string[] = [];

  for (const [file, source] of Object.entries(files)) {
    const { pattern, params } = parseDocstringPattern(source);
    if (!pattern) continue;
    const models = strategies.filter((r) => r.pattern === pattern).flatMap((r) => r.hypotheses);
    const row = observations.get(file);
    if (!models.length || row?.length !== 201) continue;
    const primary = models[0];
    const expected = row.map((_, i) => predict(primary, i - 100, params));
    if (
      !expected.every(
        (y, i) => Number.isSafeInteger(y) && models.every((m) => predict(m, i - 100, params) === y),
      )
    ) {
      continue;
    }
    const returnLine = source.split("\n").findIndex((l) => l.trimStart().startsWith("return "));
    const line = returnLine >= 0 ? returnLine + 1 : 0;
    if (!line) continue;
    covered.push(file);
    const mismatchIndex = row.findIndex((v, j) => v !== expected[j]);
    const mismatch: Finding | undefined =
      mismatchIndex >= 0
        ? {
            file,
            line,
            x: mismatchIndex - 100,
            actual: row[mismatchIndex],
            expected: expected[mismatchIndex],
            issue: "Disagrees with learned " + primary.op + " rule",
          }
        : undefined;

    if (mode === "replace") {
      output.delete(file);
      if (mismatch) output.set(file, [mismatch]);
    } else {
      // Advisory mode: preserve any prior finding on the file so non-arithmetic
      // or out-of-domain defects are never silently erased.
      const prior = output.get(file);
      if (prior) {
        preserved.push(file);
        if (mismatch && !prior.some((f) => f.x === mismatch.x && f.actual === mismatch.actual)) {
          extra.push(mismatch);
        }
      } else if (mismatch) {
        output.set(file, [mismatch]);
      }
    }
  }

  return { findings: [...output.values()].flat().concat(extra), covered, preserved, mode };
}
