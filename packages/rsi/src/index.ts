export {
  applyStrategies,
  describeStrategy,
  fit,
  parseDocstringPattern,
  type ApplyStrategiesOptions,
  type Finding,
  type Hypothesis,
  type Strategy,
  type StrategyMetadata,
} from "./strategy";

export {
  formatRsiScope,
  nextHint,
  nextHintWithMeta,
  reflectTurn,
  type GuidanceResult,
  type Lesson,
  type LessonCounts,
  type Progress,
  type ProgressV1,
  type RsiScopeInput,
  type RsiScopeMode,
  type TurnEvidence,
  type TurnHistoryEntry,
  type VerifyOutcome,
} from "./feedback";

export {
  BudgetTracker,
  DEFAULT_BUDGET_POLICY,
  type BudgetCheckRequest,
  type BudgetCheckResult,
  type BudgetLimitReason,
  type BudgetPolicy,
  type BudgetSnapshot,
  type BudgetSpendRecord,
} from "./budget";

export {
  InMemoryVersionStore,
  VersionRegistry,
  sha256Hex,
  type AgentVersion,
  type RegisterVersionInput,
  type VersionDiff,
  type VersionStatus,
  type VersionStore,
} from "./registry";

export {
  DEFAULT_OPPORTUNITY_POLICY,
  FailureClusterer,
  type ClusterObservation,
  type FailureCluster,
  type FailureKind,
  type Opportunity,
  type OpportunityPolicy,
} from "./clustering";

export {
  StrategyExecutor,
  type SandboxObservationRequest,
  type StrategyExecutionOptions,
  type StrategyExecutionResult,
  type VerificationSandbox,
} from "./strategies-sandbox";

export {
  evaluatePromotionGate,
  PromotionQueue,
  summarizeSamples,
  type EvalSample,
  type EvalSummary,
  type NoiseGateOptions,
  type NoiseGateResult,
  type PromotionRequest,
  type PromotionStatus,
} from "./promotion";

export {
  checkTemplateOverlap,
  runRepoEvaluation,
  type CaseRunResult,
  type RepoEvalCase,
  type RepoEvalConfig,
  type RepoEvalReport,
  type TemplateOverlapReport,
} from "./repo-eval";

export {
  planExperiment,
  StructuredChecklistProposer,
  type CandidateProposal,
  type ExperimentRecord,
  type ProposalInput,
  type Proposer,
} from "./experiment";

export {
  RsiOrchestrator,
  type EvaluationOutcome,
  type ExperimentEvaluator,
  type OrchestratorOptions,
  type OrchestratorSnapshot,
} from "./orchestrator";

export {
  DEFAULT_MARKETPLACE_POLICY,
  importMarketplacePattern,
  publishMarketplacePatterns,
  type MarketplacePattern,
  type MarketplacePolicy,
  type TenantStrategyContribution,
} from "./marketplace";

export {
  IsolatedTurnVerifier,
  type VerificationTarget,
  type VerificationVerdict,
} from "./verifier";

export { HeldOutSuiteManager, type ManagedSuite, type SuiteSplit } from "./rotation";
