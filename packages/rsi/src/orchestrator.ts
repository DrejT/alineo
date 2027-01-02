// P0: Event-driven RSI orchestration engine.
// Connects failure observation -> clustering -> opportunity detection -> budget gate ->
// experiment planning -> evaluation -> human-approval promotion queue -> version registry.
import { BudgetTracker, type BudgetSnapshot } from "./budget";
import {
  FailureClusterer,
  type FailureCluster,
  type Opportunity,
  type OpportunityPolicy,
} from "./clustering";
import {
  planExperiment,
  StructuredChecklistProposer,
  type ExperimentRecord,
  type Proposer,
} from "./experiment";
import type { TurnEvidence } from "./feedback";
import { PromotionQueue, type NoiseGateResult, type PromotionRequest } from "./promotion";
import { VersionRegistry, type AgentVersion } from "./registry";

export interface EvaluationOutcome {
  gate: NoiseGateResult;
  tokensUsed: number;
  callsUsed: number;
  verifyMs: number;
  evaluationDigest?: string;
  report?: unknown;
}

export type ExperimentEvaluator = (
  experiment: ExperimentRecord,
  parent: AgentVersion,
  candidate: AgentVersion,
  budget?: {
    tokens: number;
    calls: number;
    verifyMs: number;
    charge: (
      tokens: number,
      calls: number,
      verifyMs?: number,
    ) => (actualTokens: number, actualVerifyMs: number) => void;
  },
) => Promise<EvaluationOutcome>;

export interface OrchestratorOptions {
  registry?: VersionRegistry;
  clusterer?: FailureClusterer;
  budget?: BudgetTracker;
  promotions?: PromotionQueue;
  proposer?: Proposer;
  evaluator?: ExperimentEvaluator;
  opportunityPolicy?: Partial<OpportunityPolicy>;
  initialExperiments?: ExperimentRecord[];
  paused?: boolean;
}

export interface OrchestratorSnapshot {
  paused: boolean;
  budget: BudgetSnapshot;
  clusters: FailureCluster[];
  opportunities: Opportunity[];
  experiments: ExperimentRecord[];
  pendingPromotions: PromotionRequest[];
  activeVersions: AgentVersion[];
}

export class RsiOrchestrator {
  readonly registry: VersionRegistry;
  readonly clusterer: FailureClusterer;
  readonly budget: BudgetTracker;
  readonly promotions: PromotionQueue;
  private readonly proposer: Proposer;
  private readonly evaluator?: ExperimentEvaluator;
  private readonly opportunityPolicy?: Partial<OpportunityPolicy>;
  private readonly experiments = new Map<string, ExperimentRecord>();
  private paused: boolean;

  constructor(options: OrchestratorOptions = {}) {
    this.registry = options.registry ?? new VersionRegistry();
    this.clusterer = options.clusterer ?? new FailureClusterer();
    this.budget = options.budget ?? new BudgetTracker();
    this.promotions = options.promotions ?? new PromotionQueue();
    this.proposer = options.proposer ?? new StructuredChecklistProposer();
    this.evaluator = options.evaluator;
    this.opportunityPolicy = options.opportunityPolicy;
    this.paused = options.paused ?? false;
    for (const exp of options.initialExperiments ?? []) {
      this.experiments.set(exp.experimentId, structuredClone(exp));
    }
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  isPaused(): boolean {
    return this.paused;
  }

  observeTurn(
    specName: string,
    evidence: TurnEvidence,
    ts = Date.now(),
  ): FailureCluster | undefined {
    return this.clusterer.observe({ specName, evidence, ts });
  }

  listExperiments(specName?: string): ExperimentRecord[] {
    return [...this.experiments.values()]
      .filter((e) => !specName || e.specName === specName)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((e) => structuredClone(e));
  }

  getExperiment(experimentId: string): ExperimentRecord | undefined {
    const exp = this.experiments.get(experimentId);
    return exp ? structuredClone(exp) : undefined;
  }

  async runCycle(specName?: string): Promise<{
    planned: ExperimentRecord[];
    blocked: ExperimentRecord[];
    promotions: PromotionRequest[];
    skipped: string[];
  }> {
    const planned: ExperimentRecord[] = [];
    const blocked: ExperimentRecord[] = [];
    const promotions: PromotionRequest[] = [];
    const skipped: string[] = [];

    if (this.paused) {
      skipped.push("orchestrator is paused");
      return { planned, blocked, promotions, skipped };
    }

    const opportunities = this.clusterer
      .detectOpportunities(this.opportunityPolicy)
      .filter((o) => !specName || o.specName === specName);

    for (const opp of opportunities) {
      const parent = this.registry.getActive(opp.specName);
      if (!parent) {
        skipped.push(`no active baseline version for spec "${opp.specName}"`);
        continue;
      }

      const plan = planExperiment(opp, parent, this.budget, this.proposer);
      if (!plan.experiment) {
        if (plan.skippedReason) skipped.push(plan.skippedReason);
        continue;
      }

      const exp = plan.experiment;
      if (this.experiments.get(exp.experimentId)?.status === "running") {
        skipped.push(`experiment ${exp.experimentId} is already running`);
        continue;
      }
      this.experiments.set(exp.experimentId, exp);
      if (exp.status === "blocked_budget") {
        blocked.push(structuredClone(exp));
        continue;
      }

      const acquired = this.budget.acquire(exp.experimentId, Date.now(), plan.estimate);
      if (!acquired.allowed) {
        exp.status = "blocked_budget";
        exp.blockedReason = `${acquired.reason}: ${acquired.detail}`;
        blocked.push(structuredClone(exp));
        continue;
      }

      if (!this.evaluator) {
        this.budget.release(exp.experimentId);
        planned.push(structuredClone(exp));
        continue;
      }

      exp.status = "running";
      try {
        const candidate = this.registry.register({
          parentVersionId: parent.versionId,
          specName: parent.specName,
          prompt: exp.prompt,
          strategies: exp.strategies,
          rationale: exp.rationale,
          model: parent.model,
          specHash: parent.specHash,
          harnessVersion: parent.harnessVersion,
          metadata: { experimentId: exp.experimentId, opportunityId: opp.opportunityId },
        });
        exp.candidateVersionId = candidate.versionId;

        const allowance = {
          tokens: plan.estimate?.estimatedTokens ?? 0,
          calls: plan.estimate?.estimatedCalls ?? 0,
          verifyMs: plan.estimate?.estimatedVerifyMs ?? 0,
        };
        let metered = false;
        const outcome = await this.evaluator(exp, parent, candidate, {
          ...allowance,
          charge: (tokens, calls, verifyMs = 0) => {
            const amounts = { tokens, calls, verifyMs };
            for (const key of ["tokens", "calls", "verifyMs"] as const) {
              if (
                !Number.isSafeInteger(amounts[key]) ||
                amounts[key] < 0 ||
                amounts[key] > allowance[key]
              ) {
                throw new Error(`Experiment exceeded its ${key} reservation`);
              }
            }
            const check = this.budget.canSpend({
              experimentId: exp.experimentId,
              estimatedTokens: tokens,
              estimatedCalls: calls,
              estimatedVerifyMs: verifyMs,
            });
            if (!check.allowed) throw new Error(check.detail);
            const settle = this.budget.reserveSpend({
              experimentId: exp.experimentId,
              tokens,
              calls,
              verifyMs,
              ts: Date.now(),
            });
            for (const key of ["tokens", "calls", "verifyMs"] as const)
              allowance[key] -= amounts[key];
            metered = true;
            return settle;
          },
        });
        exp.tokensUsed = outcome.tokensUsed;
        exp.callsUsed = outcome.callsUsed;
        exp.verifyMs = outcome.verifyMs;
        exp.completedAt = Date.now();
        exp.status = "completed";
        exp.evaluationDigest = outcome.evaluationDigest;
        exp.evaluationReport = outcome.report;
        if (!metered)
          this.budget.record({
            experimentId: exp.experimentId,
            tokens: outcome.tokensUsed,
            calls: outcome.callsUsed,
            verifyMs: outcome.verifyMs,
            ts: exp.completedAt,
          });

        if (outcome.gate.recommendation === "human-review") {
          const req = this.promotions.submit({
            experimentId: exp.experimentId,
            versionId: candidate.versionId,
            parentVersionId: parent.versionId,
            specName: parent.specName,
            gate: outcome.gate,
            evaluationDigest: outcome.evaluationDigest,
            rollbackReady: this.registry.getActive(parent.specName)?.versionId === parent.versionId,
          });
          promotions.push(req);
        } else {
          this.registry.reject(candidate.versionId, outcome.gate.reasons.join("; "));
        }
        planned.push(structuredClone(exp));
      } catch (err) {
        exp.status = "failed";
        exp.completedAt = Date.now();
        exp.error = err instanceof Error ? err.message : String(err);
        planned.push(structuredClone(exp));
      } finally {
        this.budget.release(exp.experimentId);
      }
    }

    return { planned, blocked, promotions, skipped };
  }

  approveAndPromote(
    promotionId: string,
    approvedBy: string,
    reason?: string,
  ): {
    promotion: PromotionRequest;
    active: AgentVersion;
    previous?: AgentVersion;
  } {
    const request = this.promotions.validateDecision(promotionId, "approved");
    if (
      request.parentVersionId !== (this.registry.getActive(request.specName)?.versionId ?? null)
    ) {
      throw new Error("The evaluated baseline is no longer active");
    }
    // A retry may already have reached approval, or the operator approved the version directly.
    if (this.registry.get(request.versionId)?.status !== "approved") {
      this.registry.approve(request.versionId, approvedBy, request.digest);
    }
    const result = this.registry.promote(request.versionId);
    const promotion = this.promotions.decide(promotionId, "approved", approvedBy, reason);
    return { promotion, ...result };
  }

  rejectPromotion(promotionId: string, decidedBy: string, reason?: string): PromotionRequest {
    const promotion = this.promotions.decide(promotionId, "rejected", decidedBy, reason);
    const version = this.registry.get(promotion.versionId);
    if (version && version.status !== "active") {
      this.registry.reject(promotion.versionId, reason);
    }
    return promotion;
  }

  snapshot(): OrchestratorSnapshot {
    const activeVersions = this.registry.list().filter((v) => v.status === "active");
    return {
      paused: this.paused,
      budget: this.budget.snapshot(),
      clusters: this.clusterer.list(),
      opportunities: this.clusterer.detectOpportunities(this.opportunityPolicy),
      experiments: this.listExperiments(),
      pendingPromotions: this.promotions.list("pending"),
      activeVersions,
    };
  }
}
