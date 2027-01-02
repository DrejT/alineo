// P0: Token budgets and resource management.
// Hard pre-flight gate enforced before launching autonomous experiments or verification runs.

export type BudgetLimitReason =
  | "token_limit"
  | "call_limit"
  | "time_limit"
  | "concurrency_limit"
  | "verify_time_limit";

export interface BudgetPolicy {
  /** Max tokens allowed across a single experiment run (0 = unlimited). */
  maxTokensPerExperiment: number;
  /** Max tokens allowed in the rolling 24h window (0 = unlimited). */
  maxTokensPerDay: number;
  /** Max model calls allowed per experiment (0 = unlimited). */
  maxCallsPerExperiment: number;
  /** Max model calls allowed per rolling 24h window (0 = unlimited). */
  maxCallsPerDay: number;
  /** Max local verification wall-clock milliseconds per day (0 = unlimited). */
  maxVerifyMsPerDay: number;
  /** Max concurrent experiments running at once (0 = unlimited). */
  maxConcurrentExperiments: number;
}

export interface BudgetCheckRequest {
  experimentId: string;
  estimatedTokens?: number;
  estimatedCalls?: number;
  estimatedVerifyMs?: number;
  now?: number;
}

export interface BudgetCheckResult {
  allowed: boolean;
  reason?: BudgetLimitReason;
  detail?: string;
}

export interface BudgetSpendRecord {
  experimentId: string;
  tokens: number;
  calls: number;
  verifyMs: number;
  ts: number;
}

export interface BudgetSnapshot {
  policy: BudgetPolicy;
  tokensUsed24h: number;
  callsUsed24h: number;
  verifyMsUsed24h: number;
  activeExperiments: number;
  windowStartMs: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_BUDGET_POLICY: BudgetPolicy = {
  maxTokensPerExperiment: 50_000,
  maxTokensPerDay: 250_000,
  maxCallsPerExperiment: 20,
  maxCallsPerDay: 100,
  maxVerifyMsPerDay: 10 * 60 * 1000,
  maxConcurrentExperiments: 2,
};

export class BudgetTracker {
  private readonly records: BudgetSpendRecord[] = [];
  private readonly active = new Map<string, BudgetCheckRequest>();
  private policy: BudgetPolicy;

  constructor(
    policy: Partial<BudgetPolicy> = {},
    initialRecords: BudgetSpendRecord[] = [],
    private readonly persistence?: {
      record: (entry: BudgetSpendRecord) => void;
      updatePolicy: (patch: Partial<BudgetPolicy>) => void;
    },
  ) {
    this.policy = { ...DEFAULT_BUDGET_POLICY, ...policy };
    this.records.push(...initialRecords);
  }

  updatePolicy(patch: Partial<BudgetPolicy>): void {
    this.persistence?.updatePolicy(patch);
    this.policy = { ...this.policy, ...patch };
  }

  private prune(now: number): BudgetSpendRecord[] {
    const cutoff = now - DAY_MS;
    return this.records.filter((r) => r.ts >= cutoff);
  }

  canSpend(req: BudgetCheckRequest): BudgetCheckResult {
    const now = req.now ?? Date.now();
    const estTokens = Math.max(0, req.estimatedTokens ?? 0);
    const estCalls = Math.max(0, req.estimatedCalls ?? 0);
    const estVerifyMs = Math.max(0, req.estimatedVerifyMs ?? 0);

    if (
      this.policy.maxConcurrentExperiments > 0 &&
      !this.active.has(req.experimentId) &&
      this.active.size >= this.policy.maxConcurrentExperiments
    ) {
      return {
        allowed: false,
        reason: "concurrency_limit",
        detail: `active experiments ${this.active.size} >= max ${this.policy.maxConcurrentExperiments}`,
      };
    }

    const recent = this.prune(now);
    const expRecords = recent.filter((r) => r.experimentId === req.experimentId);
    const expTokens = expRecords.reduce((s, r) => s + r.tokens, 0);
    const expCalls = expRecords.reduce((s, r) => s + r.calls, 0);
    const reserved = [...this.active.values()].filter((r) => r.experimentId !== req.experimentId);
    const dayTokens =
      recent.reduce((s, r) => s + r.tokens, 0) +
      reserved.reduce((s, r) => s + (r.estimatedTokens ?? 0), 0);
    const dayCalls =
      recent.reduce((s, r) => s + r.calls, 0) +
      reserved.reduce((s, r) => s + (r.estimatedCalls ?? 0), 0);
    const dayVerifyMs =
      recent.reduce((s, r) => s + r.verifyMs, 0) +
      reserved.reduce((s, r) => s + (r.estimatedVerifyMs ?? 0), 0);

    if (
      this.policy.maxTokensPerExperiment > 0 &&
      expTokens + estTokens > this.policy.maxTokensPerExperiment
    ) {
      return {
        allowed: false,
        reason: "token_limit",
        detail: `experiment tokens ${expTokens + estTokens} > max ${this.policy.maxTokensPerExperiment}`,
      };
    }
    if (this.policy.maxTokensPerDay > 0 && dayTokens + estTokens > this.policy.maxTokensPerDay) {
      return {
        allowed: false,
        reason: "token_limit",
        detail: `daily tokens ${dayTokens + estTokens} > max ${this.policy.maxTokensPerDay}`,
      };
    }
    if (
      this.policy.maxCallsPerExperiment > 0 &&
      expCalls + estCalls > this.policy.maxCallsPerExperiment
    ) {
      return {
        allowed: false,
        reason: "call_limit",
        detail: `experiment calls ${expCalls + estCalls} > max ${this.policy.maxCallsPerExperiment}`,
      };
    }
    if (this.policy.maxCallsPerDay > 0 && dayCalls + estCalls > this.policy.maxCallsPerDay) {
      return {
        allowed: false,
        reason: "call_limit",
        detail: `daily calls ${dayCalls + estCalls} > max ${this.policy.maxCallsPerDay}`,
      };
    }
    if (
      this.policy.maxVerifyMsPerDay > 0 &&
      dayVerifyMs + estVerifyMs > this.policy.maxVerifyMsPerDay
    ) {
      return {
        allowed: false,
        reason: "verify_time_limit",
        detail: `daily verify ms ${dayVerifyMs + estVerifyMs} > max ${this.policy.maxVerifyMsPerDay}`,
      };
    }

    return { allowed: true };
  }

  acquire(
    experimentId: string,
    now = Date.now(),
    estimate: Omit<BudgetCheckRequest, "experimentId" | "now"> = {},
  ): BudgetCheckResult {
    if (this.active.has(experimentId)) {
      return { allowed: false, reason: "concurrency_limit", detail: "experiment already running" };
    }
    const request = { ...estimate, experimentId, now };
    const check = this.canSpend(request);
    if (!check.allowed) return check;
    this.active.set(experimentId, request);
    return { allowed: true };
  }

  release(experimentId: string): void {
    this.active.delete(experimentId);
  }

  record(entry: BudgetSpendRecord): void {
    const normalized = {
      experimentId: entry.experimentId,
      tokens: Math.max(0, Math.round(entry.tokens)),
      calls: Math.max(0, Math.round(entry.calls)),
      verifyMs: Math.max(0, Math.round(entry.verifyMs)),
      ts: entry.ts,
    };
    this.appendSpend(normalized);
  }

  /** Book a conservative charge and allow one downward adjustment at the same ledger time. */
  reserveSpend(entry: BudgetSpendRecord): (tokens: number, verifyMs: number) => void {
    this.record(entry);
    let settled = false;
    return (tokens, verifyMs) => {
      if (
        settled ||
        !Number.isSafeInteger(tokens) ||
        !Number.isSafeInteger(verifyMs) ||
        tokens < 0 ||
        tokens > entry.tokens ||
        verifyMs < 0 ||
        verifyMs > entry.verifyMs
      ) {
        throw new Error("Invalid budget settlement");
      }
      if (tokens !== entry.tokens || verifyMs !== entry.verifyMs) {
        this.appendSpend({
          ...entry,
          tokens: tokens - entry.tokens,
          calls: 0,
          verifyMs: verifyMs - entry.verifyMs,
        });
      }
      settled = true;
    };
  }

  private appendSpend(entry: BudgetSpendRecord): void {
    this.persistence?.record(entry);
    this.records.push(entry);
  }

  snapshot(now = Date.now()): BudgetSnapshot {
    const recent = this.prune(now);
    return {
      policy: { ...this.policy },
      tokensUsed24h: recent.reduce((s, r) => s + r.tokens, 0),
      callsUsed24h: recent.reduce((s, r) => s + r.calls, 0),
      verifyMsUsed24h: recent.reduce((s, r) => s + r.verifyMs, 0),
      activeExperiments: this.active.size,
      windowStartMs: now - DAY_MS,
    };
  }

  getRecords(sinceMs = 0): BudgetSpendRecord[] {
    return this.records.filter((r) => r.ts >= sinceMs).map((r) => ({ ...r }));
  }
}
