// Rotating held-out suite manager.
// Enforces proposer isolation (proposers can never read acceptance suites) and automatically
// demotes acceptance suites to development material once they have been used maxUses times.

export type SuiteSplit = "development" | "acceptance" | "regression";

export interface ManagedSuite {
  suiteId: string;
  split: SuiteSplit;
  caseIds: string[];
  uses: number;
  maxAcceptanceUses: number;
  createdAt: number;
  retiredAt?: number;
}

export class HeldOutSuiteManager {
  private readonly suites = new Map<string, ManagedSuite>();

  constructor(initial: ManagedSuite[] = []) {
    for (const s of initial) this.suites.set(s.suiteId, structuredClone(s));
  }

  register(input: {
    suiteId: string;
    split: SuiteSplit;
    caseIds: string[];
    maxAcceptanceUses?: number;
    createdAt?: number;
  }): ManagedSuite {
    if (this.suites.has(input.suiteId)) {
      throw new Error(`Suite already registered: ${input.suiteId}`);
    }
    const suite: ManagedSuite = {
      suiteId: input.suiteId,
      split: input.split,
      caseIds: [...new Set(input.caseIds)],
      uses: 0,
      maxAcceptanceUses: input.maxAcceptanceUses ?? 1,
      createdAt: input.createdAt ?? Date.now(),
    };
    this.suites.set(suite.suiteId, suite);
    return structuredClone(suite);
  }

  list(split?: SuiteSplit): ManagedSuite[] {
    return [...this.suites.values()]
      .filter((s) => !split || s.split === split)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((s) => structuredClone(s));
  }

  /**
   * Access a suite on behalf of a specific caller role.
   * Proposers are strictly blocked from accessing `"acceptance"` suites.
   */
  acquire(suiteId: string, role: "proposer" | "evaluator"): ManagedSuite {
    const suite = this.suites.get(suiteId);
    if (!suite) throw new Error(`Unknown suite: ${suiteId}`);
    if (role === "proposer" && suite.split === "acceptance") {
      throw new Error(`Proposer is forbidden from accessing held-out acceptance suite: ${suiteId}`);
    }
    if (role === "evaluator" && suite.split === "acceptance") {
      suite.uses += 1;
      const snapshot = structuredClone(suite);
      if (suite.uses >= suite.maxAcceptanceUses) {
        suite.split = "development";
        suite.retiredAt = Date.now();
      }
      return snapshot;
    }
    return structuredClone(suite);
  }

  /** Explicitly rotate a spent suite out of acceptance and return the next active acceptance suite. */
  rotateAcceptance(nextSuiteId?: string, now = Date.now()): ManagedSuite | undefined {
    for (const suite of this.suites.values()) {
      if (suite.split === "acceptance" && suite.uses >= suite.maxAcceptanceUses) {
        suite.split = "development";
        suite.retiredAt = now;
      }
    }
    if (nextSuiteId) {
      const next = this.suites.get(nextSuiteId);
      if (!next) throw new Error(`Unknown next suite: ${nextSuiteId}`);
      if (next.uses > 0) {
        throw new Error(`Cannot promote already-used suite ${nextSuiteId} to acceptance`);
      }
      next.split = "acceptance";
      delete next.retiredAt;
      return structuredClone(next);
    }
    return this.list("acceptance")[0];
  }
}
