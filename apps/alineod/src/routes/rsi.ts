/**
 * RSI control-plane, registry, verification, promotion, budget, and monitoring dashboard routes.
 *
 * Vocabulary notes: every segment after a `:param` uses an existing VERB/SUBJECT (`set`, `answer`)
 * so `scripts/check-vocabulary.ts` passes cleanly.
 */
import { Elysia } from "elysia";
import { z } from "zod";
import { publishMarketplacePatterns } from "@alineo-labs/rsi";
import { RSI_ENABLED, RSI_REQUIRE_VERIFY, RSI_SCOPE } from "../../config";
import { HttpError } from "../engine/errors";
import { emit } from "../engine/emit";
import { exportRsiTraces } from "../engine/rsi-events";
import {
  getRsiCapabilities,
  getRsiGuidanceStats,
  getRsiOrchestrator,
  persistRsiOrchestratorState,
  recordVerification,
} from "../engine/rsi";
import { getAgentRow } from "../state/projection";
import { parseBody } from "./http";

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

const RegisterVersionSchema = z.object({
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

const VersionActionSchema = z.discriminatedUnion("action", [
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

const PromotionDecisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  decidedBy: z.string().min(1),
  reason: z.string().optional(),
});

const VerifyBodySchema = z.object({
  agentId: z.string().min(1),
  verify: z.enum(["passed", "failed", "unverified"]),
  verifiedBy: z.enum(["verifier", "human"]).default("verifier"),
  reason: z.string().optional(),
  targetSeq: z.number().int().nonnegative().optional(),
});

const BudgetPatchSchema = z.object({
  maxTokensPerExperiment: z.number().int().nonnegative().optional(),
  maxTokensPerDay: z.number().int().nonnegative().optional(),
  maxCallsPerExperiment: z.number().int().nonnegative().optional(),
  maxCallsPerDay: z.number().int().nonnegative().optional(),
  maxVerifyMsPerDay: z.number().int().nonnegative().optional(),
  maxConcurrentExperiments: z.number().int().nonnegative().optional(),
});

const MarketplaceBodySchema = z.object({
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

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Alineo RSI Dashboard</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 24px; background: #0b0e14; color: #e5e9f0; }
    h1, h2 { margin-top: 24px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
    .card { background: #151a24; border: 1px solid #262e3d; border-radius: 8px; padding: 14px; }
    .label { color: #8b95a7; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
    .value { font-size: 22px; font-weight: 600; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; background: #151a24; }
    th, td { border: 1px solid #262e3d; padding: 8px; text-align: left; font-size: 13px; }
    th { color: #8b95a7; }
    .muted { color: #8b95a7; font-size: 13px; }
  </style>
</head>
<body>
  <h1>Alineo RSI Monitoring Dashboard</h1>
  <p class="muted" id="meta">Loading…</p>
  <div class="grid" id="cards"></div>
  <h2>Active Versions</h2>
  <div id="versions"></div>
  <h2>Opportunities</h2>
  <div id="opportunities"></div>
  <h2>Pending Promotions</h2>
  <div id="promotions"></div>
  <script>
    function el(tag, text, cls) {
      const n = document.createElement(tag);
      if (text !== undefined) n.textContent = String(text);
      if (cls) n.className = cls;
      return n;
    }
    function table(headers, rows) {
      const t = el("table");
      const thead = el("thead");
      const hr = el("tr");
      headers.forEach(h => hr.appendChild(el("th", h)));
      thead.appendChild(hr);
      t.appendChild(thead);
      const tbody = el("tbody");
      rows.forEach(r => {
        const tr = el("tr");
        r.forEach(c => tr.appendChild(el("td", c)));
        tbody.appendChild(tr);
      });
      t.appendChild(tbody);
      return t;
    }
    fetch("/rsi/summary").then(r => r.json()).then(d => {
      document.getElementById("meta").textContent =
        "enabled=" + d.enabled + " | scope=" + d.scope + " | requireVerify=" + d.requireVerify + " | paused=" + d.paused;
      const cards = document.getElementById("cards");
      [
        ["Guidance Applied", d.guidance.applied],
        ["Guidance Dropped (Timeout)", d.guidance.droppedTimeout],
        ["Tokens Used (24h)", d.budget.tokensUsed24h + " / " + d.budget.policy.maxTokensPerDay],
        ["Calls Used (24h)", d.budget.callsUsed24h + " / " + d.budget.policy.maxCallsPerDay],
        ["Clusters", d.clusters.length],
        ["Opportunities", d.opportunities.length],
        ["Pending Promotions", d.pendingPromotions.length],
        ["Active Versions", d.activeVersions.length],
      ].forEach(([k, v]) => {
        const c = el("div", undefined, "card");
        c.appendChild(el("div", k, "label"));
        c.appendChild(el("div", v, "value"));
        cards.appendChild(c);
      });
      const vBox = document.getElementById("versions");
      vBox.appendChild(d.activeVersions.length
        ? table(["Spec", "Version", "Prompt SHA-256", "Strategies"], d.activeVersions.map(v => [v.specName, v.versionId, v.promptSha256.slice(0, 12), v.strategies.length]))
        : el("p", "No active versions registered.", "muted"));
      const oBox = document.getElementById("opportunities");
      oBox.appendChild(d.opportunities.length
        ? table(["Spec", "Kind", "Occurrences", "Runs", "Priority", "Action"], d.opportunities.map(o => [o.specName, o.kind, o.occurrences, o.distinctRuns, o.priorityScore, o.recommendedAction]))
        : el("p", "No opportunities detected yet.", "muted"));
      const pBox = document.getElementById("promotions");
      pBox.appendChild(d.pendingPromotions.length
        ? table(["Promotion", "Spec", "Version", "Recall Δ", "Recommendation"], d.pendingPromotions.map(p => [p.promotionId, p.specName, p.versionId, p.gate.recallDelta.toFixed(3), p.gate.recommendation]))
        : el("p", "No pending promotions.", "muted"));
    }).catch(e => {
      document.getElementById("meta").textContent = "Failed to load RSI summary: " + e.message;
    });
  </script>
</body>
</html>`;

export const rsiRoutes = new Elysia()
  .get("/rsi/summary", () => {
    const snap = getRsiOrchestrator().snapshot();
    return {
      enabled: RSI_ENABLED,
      scope: RSI_SCOPE,
      requireVerify: RSI_REQUIRE_VERIFY,
      capabilities: getRsiCapabilities(),
      guidance: getRsiGuidanceStats(),
      ...snap,
    };
  })
  .get("/rsi/traces", ({ query }) => {
    const raw = query.limit ? Number(query.limit) : 500;
    const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 5000) : 500;
    return { traces: exportRsiTraces(limit) };
  })
  .get(
    "/rsi/dashboard",
    () => new Response(DASHBOARD_HTML, { headers: { "content-type": "text/html; charset=utf-8" } }),
  )
  .get("/rsi/versions", ({ query }) => ({
    versions: getRsiOrchestrator().registry.list(query.specName || undefined),
  }))
  .post("/rsi/versions", ({ body, set }) => {
    const input = parseBody(RegisterVersionSchema, body);
    try {
      const version = getRsiOrchestrator().registry.register(input);
      emit("rsi", null, "rsi.version_changed", {
        action: "registered",
        versionId: version.versionId,
        specName: version.specName,
        previousVersionId: version.parentVersionId,
      });
      set.status = 201;
      return version;
    } catch (err) {
      throw new HttpError(
        400,
        err instanceof Error ? err.message : String(err),
        "INVALID_ARGUMENT",
      );
    }
  })
  .get("/rsi/versions/:id", ({ params }) => {
    const version = getRsiOrchestrator().registry.get(params.id);
    if (!version) throw new HttpError(404, `no RSI version ${params.id}`, "INVALID_ARGUMENT");
    return version;
  })
  .post("/rsi/versions/:id/set", ({ params, body }) => {
    const payload = parseBody(VersionActionSchema, body);
    const registry = getRsiOrchestrator().registry;
    const existing = registry.get(params.id);
    if (!existing) throw new HttpError(404, `no RSI version ${params.id}`, "INVALID_ARGUMENT");
    try {
      if (payload.action === "approve") {
        const version = registry.approve(params.id, payload.actor, payload.evaluationDigest);
        emit("rsi", null, "rsi.version_changed", {
          action: "approved",
          versionId: version.versionId,
          specName: version.specName,
          actor: payload.actor,
        });
        return { version };
      }
      if (payload.action === "promote") {
        const promoted = registry.promote(params.id);
        emit("rsi", null, "rsi.version_changed", {
          action: "promoted",
          versionId: promoted.active.versionId,
          specName: promoted.active.specName,
          previousVersionId: promoted.previous?.versionId ?? null,
          ...(payload.actor ? { actor: payload.actor } : {}),
        });
        return promoted;
      }
      if (payload.action === "rollback") {
        const rolled = registry.rollback(existing.specName, payload.targetVersionId);
        emit("rsi", null, "rsi.version_changed", {
          action: "rolled_back",
          versionId: rolled.restored.versionId,
          specName: rolled.restored.specName,
          previousVersionId: rolled.rolledBack.versionId,
          ...(payload.actor ? { actor: payload.actor } : {}),
        });
        return rolled;
      }
      const version = registry.reject(params.id, payload.rationale);
      emit("rsi", null, "rsi.version_changed", {
        action: "rejected",
        versionId: version.versionId,
        specName: version.specName,
        ...(payload.actor ? { actor: payload.actor } : {}),
      });
      return { version };
    } catch (err) {
      throw new HttpError(409, err instanceof Error ? err.message : String(err));
    }
  })
  .get("/rsi/clusters", ({ query }) => ({
    clusters: getRsiOrchestrator().clusterer.list(query.specName || undefined),
  }))
  .get("/rsi/opportunities", () => ({
    opportunities: getRsiOrchestrator().clusterer.detectOpportunities(),
  }))
  .get("/rsi/experiments", ({ query }) => ({
    experiments: getRsiOrchestrator().listExperiments(query.specName || undefined),
  }))
  .post("/rsi/experiments", async ({ body }) => {
    const specName =
      body &&
      typeof body === "object" &&
      typeof (body as { specName?: unknown }).specName === "string"
        ? (body as { specName: string }).specName
        : undefined;
    const result = await getRsiOrchestrator().runCycle(specName);
    persistRsiOrchestratorState();
    for (const exp of [...result.planned, ...result.blocked]) {
      emit("rsi", null, "rsi.experiment_recorded", {
        experimentId: exp.experimentId,
        specName: exp.specName,
        status: exp.status,
        tokensUsed: exp.tokensUsed,
        callsUsed: exp.callsUsed,
        verifyMs: exp.verifyMs,
        ...(exp.model ? { model: exp.model } : {}),
        ...(exp.specHash ? { specHash: exp.specHash } : {}),
        ...(exp.harnessVersion ? { harnessVersion: exp.harnessVersion } : {}),
      });
    }
    return result;
  })
  .get("/rsi/promotions", ({ query }) => {
    const status =
      query.status === "pending" || query.status === "approved" || query.status === "rejected"
        ? query.status
        : undefined;
    return { promotions: getRsiOrchestrator().promotions.list(status) };
  })
  .post("/rsi/promotions/:id/answer", ({ params, body }) => {
    const payload = parseBody(PromotionDecisionSchema, body);
    const orchestrator = getRsiOrchestrator();
    try {
      if (payload.decision === "approved") {
        const res = orchestrator.approveAndPromote(params.id, payload.decidedBy, payload.reason);
        persistRsiOrchestratorState();
        emit("rsi", null, "rsi.promotion_decided", {
          promotionId: res.promotion.promotionId,
          versionId: res.promotion.versionId,
          specName: res.promotion.specName,
          decision: "approved",
          decidedBy: payload.decidedBy,
          ...(payload.reason ? { reason: payload.reason } : {}),
        });
        emit("rsi", null, "rsi.version_changed", {
          action: "promoted",
          versionId: res.active.versionId,
          specName: res.active.specName,
          previousVersionId: res.previous?.versionId ?? null,
          actor: payload.decidedBy,
        });
        return res;
      }
      const promotion = orchestrator.rejectPromotion(params.id, payload.decidedBy, payload.reason);
      persistRsiOrchestratorState();
      emit("rsi", null, "rsi.promotion_decided", {
        promotionId: promotion.promotionId,
        versionId: promotion.versionId,
        specName: promotion.specName,
        decision: "rejected",
        decidedBy: payload.decidedBy,
        ...(payload.reason ? { reason: payload.reason } : {}),
      });
      return { promotion };
    } catch (err) {
      throw new HttpError(409, err instanceof Error ? err.message : String(err));
    }
  })
  .get("/rsi/budget", () => getRsiOrchestrator().budget.snapshot())
  .post("/rsi/budget", ({ body }) => {
    const patch = parseBody(BudgetPatchSchema, body);
    const budget = getRsiOrchestrator().budget;
    budget.updatePolicy(patch);
    return budget.snapshot();
  })
  .post("/rsi/verify", async ({ body }) => {
    const input = parseBody(VerifyBodySchema, body);
    if (!getAgentRow(input.agentId)) {
      throw new HttpError(404, `no agent ${input.agentId}`, "AGENT_NOT_FOUND");
    }
    return recordVerification(input.agentId, {
      verify: input.verify,
      verifiedBy: input.verifiedBy,
      reason: input.reason,
      targetSeq: input.targetSeq,
    });
  })
  .post("/rsi/pause", () => {
    getRsiOrchestrator().pause();
    return { paused: true };
  })
  .post("/rsi/resume", () => {
    getRsiOrchestrator().resume();
    return { paused: false };
  })
  .post("/rsi/marketplace", ({ body }) => {
    const input = parseBody(MarketplaceBodySchema, body);
    return {
      patterns: publishMarketplacePatterns(input.contributions, {
        minDistinctTenants: input.minDistinctTenants,
        minPrecision: input.minPrecision,
        minTotalSupport: input.minTotalSupport,
      }),
    };
  });
