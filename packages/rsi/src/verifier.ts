// C1: Isolated second-sandbox verifier adapter.
// Produces a structured `verify` verdict separate from worker turn completion (`outcome`),
// so a worker finishing a turn cannot clear its own recovery lesson.
import type { VerifyOutcome } from "./feedback";
import type { VerificationSandbox } from "./strategies-sandbox";

export interface VerificationTarget {
  agentId: string;
  runId: string;
  files: Record<string, string>;
  /** Expected integer observations per file for contract verification (optional). */
  expected?: Map<string, number[]>;
  timeoutMs?: number;
  maxMemoryMb?: number;
}

export interface VerificationVerdict {
  verify: VerifyOutcome;
  verifiedBy: "verifier";
  reason: string;
  verifyMs: number;
  mismatches: Array<{ file: string; index: number; actual: number; expected: number }>;
}

export class IsolatedTurnVerifier {
  constructor(private readonly sandbox: VerificationSandbox) {}

  async verify(target: VerificationTarget): Promise<VerificationVerdict> {
    const start = performance.now();
    const timeoutMs = target.timeoutMs ?? 5_000;
    const files = target.files;
    if (Object.keys(files).length === 0) {
      return {
        verify: "unverified",
        verifiedBy: "verifier",
        reason: "no files provided for verification",
        verifyMs: 0,
        mismatches: [],
      };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const observations = await Promise.race([
        this.sandbox.observe({
          files,
          timeoutMs,
          ...(target.maxMemoryMb !== undefined ? { maxMemoryMb: target.maxMemoryMb } : {}),
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`isolated verification timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);

      const verifyMs = Math.max(0, Math.round(performance.now() - start));
      if (!target.expected || target.expected.size === 0) {
        return {
          verify: observations.size > 0 ? "passed" : "unverified",
          verifiedBy: "verifier",
          reason:
            observations.size > 0
              ? `sandbox executed ${observations.size} file(s) without error`
              : "sandbox returned no observations",
          verifyMs,
          mismatches: [],
        };
      }

      const mismatches: VerificationVerdict["mismatches"] = [];
      for (const [file, expRow] of target.expected.entries()) {
        const obsRow = observations.get(file);
        if (!obsRow || obsRow.length !== expRow.length) {
          mismatches.push({
            file,
            index: -1,
            actual: obsRow?.length ?? 0,
            expected: expRow.length,
          });
          continue;
        }
        for (let i = 0; i < expRow.length; i++) {
          if (obsRow[i] !== expRow[i]) {
            mismatches.push({ file, index: i, actual: obsRow[i], expected: expRow[i] });
            break;
          }
        }
      }

      if (mismatches.length > 0) {
        return {
          verify: "failed",
          verifiedBy: "verifier",
          reason: `${mismatches.length} verification mismatch(es) detected in isolated sandbox`,
          verifyMs,
          mismatches,
        };
      }
      return {
        verify: "passed",
        verifiedBy: "verifier",
        reason: `all ${target.expected.size} verified file(s) matched expected observations`,
        verifyMs,
        mismatches: [],
      };
    } catch (err) {
      return {
        verify: "unverified",
        verifiedBy: "verifier",
        reason: err instanceof Error ? err.message : String(err),
        verifyMs: Math.max(0, Math.round(performance.now() - start)),
        mismatches: [],
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
