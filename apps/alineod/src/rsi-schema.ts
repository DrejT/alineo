import { z } from "zod";

const StrategySchema = z.object({
  pattern: z.string().min(1),
  hypotheses: z.array(
    z.object({
      input: z.enum(["identity", "magnitude", "positive"]),
      op: z.enum([
        "floor",
        "ceil",
        "truncate",
        "subtract",
        "add",
        "distance",
        "product",
        "excess",
        "above",
        "below",
        "atLeast",
        "remainder",
        "interval",
        "bound",
      ]),
    }),
  ),
  origin: z.string().min(1),
  domain: z.literal("int[-100,100]").optional(),
  argCount: z.number().int().positive().optional(),
  safeMode: z.enum(["advisory", "replace"]).optional(),
});

export const RegisterVersionSchema = z.object({
  specName: z.string().min(1),
  prompt: z.string().min(1),
  parentVersionId: z.string().nullable().optional(),
  strategies: z.array(StrategySchema).optional(),
  rationale: z.string().optional(),
  model: z.string().optional(),
  specHash: z.string().optional(),
  harnessVersion: z.string().optional(),
  bootstrapActive: z.boolean().optional(),
});

export const VersionActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("approve"),
    actor: z.string().min(1),
    evaluationDigest: z.string().optional(),
  }),
  z.object({ action: z.literal("promote"), actor: z.string().optional() }),
  z.object({
    action: z.literal("rollback"),
    targetVersionId: z.string().optional(),
    actor: z.string().optional(),
  }),
  z.object({
    action: z.literal("reject"),
    rationale: z.string().optional(),
    actor: z.string().optional(),
  }),
]);

export const PromotionDecisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  decidedBy: z.string().min(1),
  reason: z.string().optional(),
});

export const VerifyBodySchema = z.object({
  agentId: z.string().min(1),
  verify: z.enum(["passed", "failed", "unverified"]),
  verifiedBy: z.enum(["verifier", "human"]).default("verifier"),
  reason: z.string().optional(),
  targetSeq: z.number().int().nonnegative().optional(),
});

export const BudgetPatchSchema = z.object({
  maxTokensPerExperiment: z.number().int().nonnegative().optional(),
  maxTokensPerDay: z.number().int().nonnegative().optional(),
  maxCallsPerExperiment: z.number().int().nonnegative().optional(),
  maxCallsPerDay: z.number().int().nonnegative().optional(),
  maxVerifyMsPerDay: z.number().int().nonnegative().optional(),
  maxConcurrentExperiments: z.number().int().nonnegative().optional(),
});

export const MarketplaceBodySchema = z.object({
  contributions: z.array(
    z.object({
      tenantId: z.string().min(1),
      optedIn: z.boolean(),
      strategy: StrategySchema,
      precisionEstimate: z.number().min(0).max(1),
      supportCount: z.number().int().positive(),
    }),
  ),
  minDistinctTenants: z.number().int().positive().optional(),
  minPrecision: z.number().min(0).max(1).optional(),
  minTotalSupport: z.number().int().positive().optional(),
});

export const ExperimentBodySchema = z.object({ specName: z.string().optional() });
