/**
 * RSI control-plane, registry, verification, promotion, budget, and monitoring dashboard routes.
 *
 * Vocabulary notes: every segment after a `:param` uses an existing VERB/SUBJECT (`set`, `answer`)
 * so `scripts/check-vocabulary.ts` passes cleanly.
 */
import { Elysia } from "elysia";
import {
  RegisterVersionSchema,
  VersionActionSchema,
  PromotionDecisionSchema,
  VerifyBodySchema,
  BudgetPatchSchema,
  MarketplaceBodySchema,
  ExperimentBodySchema,
} from "../rsi-schema";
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
  VerificationTargetError,
} from "../engine/rsi";
import { getAgentRow } from "../state/projection";
import { parseBody } from "./http";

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
    const { specName } = parseBody(ExperimentBodySchema, body ?? {});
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
    try {
      return await recordVerification(input.agentId, input);
    } catch (error) {
      if (error instanceof VerificationTargetError) throw new HttpError(409, error.message);
      throw error;
    }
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
