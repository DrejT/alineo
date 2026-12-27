// P0: Production integration boundary for learned verification strategies.
// Learned checks execute agent-written code only inside an injected sandbox,
// never directly inside the daemon process.
import {
  applyStrategies,
  type ApplyStrategiesOptions,
  type Finding,
  type Strategy,
} from "./strategy";

export interface SandboxObservationRequest {
  files: Record<string, string>;
  timeoutMs: number;
  maxMemoryMb?: number;
}

export interface VerificationSandbox {
  /** Execute target code in an isolated sandbox and return observed outputs per file. */
  observe(req: SandboxObservationRequest): Promise<Map<string, number[]>>;
}

export interface StrategyExecutionOptions extends ApplyStrategiesOptions {
  timeoutMs?: number;
  maxMemoryMb?: number;
  /** Default true: refuse to run without a sandbox unless explicitly marked trusted fixture. */
  requireSandbox?: boolean;
}

export interface StrategyExecutionResult {
  findings: Finding[];
  covered: string[];
  preserved: string[];
  skipped: string[];
  mode: "advisory" | "replace";
  verifyMs: number;
  sandboxed: boolean;
  error?: string;
}

export class StrategyExecutor {
  constructor(private readonly sandbox?: VerificationSandbox) {}

  async execute(
    strategies: Strategy[],
    files: Record<string, string>,
    baseFindings: Finding[],
    options: StrategyExecutionOptions = {},
  ): Promise<StrategyExecutionResult> {
    const mode = options.mode ?? "advisory";
    const requireSandbox = options.requireSandbox ?? true;
    const timeoutMs = options.timeoutMs ?? 5_000;
    const start = performance.now();

    if (strategies.length === 0 || Object.keys(files).length === 0) {
      return {
        findings: [...baseFindings],
        covered: [],
        preserved: [],
        skipped: Object.keys(files),
        mode,
        verifyMs: Math.round(performance.now() - start),
        sandboxed: Boolean(this.sandbox),
      };
    }

    if (!this.sandbox) {
      if (requireSandbox) {
        return {
          findings: [...baseFindings],
          covered: [],
          preserved: [],
          skipped: Object.keys(files),
          mode,
          verifyMs: Math.round(performance.now() - start),
          sandboxed: false,
          error: "verification sandbox required but not configured",
        };
      }
      return {
        findings: [...baseFindings],
        covered: [],
        preserved: [],
        skipped: Object.keys(files),
        mode,
        verifyMs: Math.round(performance.now() - start),
        sandboxed: false,
      };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const observations = await Promise.race([
        this.sandbox.observe({ files, timeoutMs, maxMemoryMb: options.maxMemoryMb }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`verification timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
      const applied = applyStrategies(strategies, files, observations, baseFindings, { mode });
      const coveredSet = new Set(applied.covered);
      return {
        findings: applied.findings,
        covered: applied.covered,
        preserved: applied.preserved,
        skipped: Object.keys(files).filter((f) => !coveredSet.has(f)),
        mode: applied.mode,
        verifyMs: Math.round(performance.now() - start),
        sandboxed: true,
      };
    } catch (err) {
      return {
        findings: [...baseFindings],
        covered: [],
        preserved: [],
        skipped: Object.keys(files),
        mode,
        verifyMs: Math.round(performance.now() - start),
        sandboxed: true,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
