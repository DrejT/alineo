// P1: Autonomous experiment generation (budget-gated).
// Uses a pluggable Proposer interface so future learning-algorithm research
// can swap proposers without modifying orchestration, budgets, or safety gates.
import type { BudgetCheckResult, BudgetTracker } from "./budget";
import type { Opportunity } from "./clustering";
import { sha256Hex, type AgentVersion } from "./registry";
import type { Strategy } from "./strategy";

export interface ProposalInput {
  opportunity: Opportunity;
  parent: AgentVersion;
}

export interface CandidateProposal {
  prompt: string;
  strategies: Strategy[];
  rationale: string;
  estimatedTokens: number;
  estimatedCalls: number;
  estimatedVerifyMs: number;
}

/**
 * Pluggable proposer contract.
 * Research on improving the learning algorithm itself is explicitly deferred per review;
 * implement this interface to experiment with new proposers safely.
 */
export interface Proposer {
  readonly id: string;
  propose(input: ProposalInput): CandidateProposal | undefined;
}

export interface ExperimentRecord {
  experimentId: string;
  opportunityId: string;
  specName: string;
  parentVersionId: string;
  candidateVersionId?: string;
  proposerId: string;
  status: "planned" | "running" | "blocked_budget" | "completed" | "failed";
  blockedReason?: string;
  proposalDigest: string;
  rationale: string;
  prompt: string;
  strategies: Strategy[];
  tokensUsed: number;
  callsUsed: number;
  verifyMs: number;
  createdAt: number;
  completedAt?: number;
  model?: string;
  specHash?: string;
  harnessVersion?: string;
  error?: string;
}

/**
 * Safe deterministic proposer: appends only vetted structured checklists keyed on
 * failure kind. Never injects raw model/tool output or secrets into prompts.
 */
export class StructuredChecklistProposer implements Proposer {
  readonly id: string;

  constructor(private readonly variant: "standard" | "branch-trace" = "standard") {
    this.id =
      variant === "standard" ? "structured-checklist-v1" : "structured-checklist-branch-trace";
  }

  propose({ opportunity, parent }: ProposalInput): CandidateProposal | undefined {
    const addendum =
      opportunity.kind === "tool-error"
        ? "Verify required tool arguments and inspect tool results before relying on them."
        : opportunity.kind === "verify-failed"
          ? this.variant === "branch-trace"
            ? "Trace a concrete input or state through the relevant branches. Compare the observed result with the contract. Check failure, recovery, and boundary paths as well as the normal path. Report only mismatches the shown code supports."
            : "Validate edge cases (empty, zero, negative, and boundary inputs) against the contract before reporting completion."
          : "Confirm prerequisites and record explicit verification evidence before finishing.";

    if (parent.prompt.includes(addendum)) return undefined;
    const prompt = parent.prompt ? `${parent.prompt.trim()}\n\n${addendum}` : addendum;
    return {
      prompt,
      strategies: [...parent.strategies],
      rationale: `Address recurring ${opportunity.kind} (${opportunity.occurrences}x across ${opportunity.distinctRuns} run(s)).`,
      estimatedTokens: 6_000,
      estimatedCalls: 6,
      estimatedVerifyMs: 5_000,
    };
  }
}

export function planExperiment(
  opportunity: Opportunity,
  parent: AgentVersion,
  budget: BudgetTracker,
  proposer: Proposer = new StructuredChecklistProposer(),
  now = Date.now(),
): { experiment?: ExperimentRecord; budgetCheck?: BudgetCheckResult; skippedReason?: string } {
  const proposal = proposer.propose({ opportunity, parent });
  if (!proposal) {
    return { skippedReason: "proposer produced no new candidate for this opportunity" };
  }
  const proposalDigest = sha256Hex(
    JSON.stringify({
      parent: parent.versionId,
      opp: opportunity.opportunityId,
      proposer: proposer.id,
      prompt: proposal.prompt,
      strategies: proposal.strategies.map((s) => s.pattern),
    }),
  );
  const experimentId = `exp_${proposalDigest.slice(0, 12)}_${now}`;
  const budgetCheck = budget.canSpend({
    experimentId,
    estimatedTokens: proposal.estimatedTokens,
    estimatedCalls: proposal.estimatedCalls,
    estimatedVerifyMs: proposal.estimatedVerifyMs,
    now,
  });

  const baseRecord: ExperimentRecord = {
    experimentId,
    opportunityId: opportunity.opportunityId,
    specName: opportunity.specName,
    parentVersionId: parent.versionId,
    proposerId: proposer.id,
    status: budgetCheck.allowed ? "planned" : "blocked_budget",
    ...(budgetCheck.allowed
      ? {}
      : { blockedReason: `${budgetCheck.reason}: ${budgetCheck.detail}` }),
    proposalDigest,
    rationale: proposal.rationale,
    prompt: proposal.prompt,
    strategies: proposal.strategies,
    tokensUsed: 0,
    callsUsed: 0,
    verifyMs: 0,
    createdAt: now,
    ...(parent.model ? { model: parent.model } : {}),
    ...(parent.specHash ? { specHash: parent.specHash } : {}),
    ...(parent.harnessVersion ? { harnessVersion: parent.harnessVersion } : {}),
  };
  return { experiment: baseRecord, budgetCheck };
}
