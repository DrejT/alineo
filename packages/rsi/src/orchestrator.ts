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
}

export type ExperimentEvaluator = (
  experiment: ExperimentRecord,
  parent: AgentVersion,
  candidate: AgentVersion,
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

      if (
        [...this.experiments.values()].some(
          (exp) =>
            exp.opportunityId === opp.opportunityId &&
            exp.parentVersionId === parent.versionId &&
            (exp.status === "running" || exp.status === "completed" || exp.status === "failed"),
        )
      )
        continue;

      const plan = planExperiment(opp, parent, this.budget, this.proposer);
      if (!plan.experiment) {
        if (plan.skippedReason) skipped.push(plan.skippedReason);
        continue;
      }

      const exp = plan.experiment;
      this.experiments.set(exp.experimentId, exp);
      if (exp.status === "blocked_budget") {
        blocked.push(structuredClone(exp));
        continue;
      }

      const acquired = this.budget.acquire(exp.experimentId);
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

        const outcome = await this.evaluator(exp, parent, candidate);
        exp.tokensUsed = outcome.tokensUsed;
        exp.callsUsed = outcome.callsUsed;
        exp.verifyMs = outcome.verifyMs;
        exp.completedAt = Date.now();
        exp.status = "completed";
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
            rollbackReady: true,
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
    const promotion = this.promotions.decide(promotionId, "approved", approvedBy, reason);
    this.registry.approve(promotion.versionId, approvedBy, promotion.digest);
    const result = this.registry.promote(promotion.versionId);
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
