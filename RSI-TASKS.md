# Alineo RSI — Tasks & Review Resolution Tracker

> **Created:** 2026-12-27  
> **Branch:** `rsi-execution`  
> **Sources:** Status report remaining roadmap (§4) + Claude PR review of PR #543 and PR #544 against `f1633528`.

---

## Answers to Review Questions (for Karan)

1. **Does `resourceRefOf` include a tenant? (C3)**  
   **No.** `packages/schema/src/resource-ref.ts` only returns `{ resourceId, teamId? }` where `resourceId = spec.resourceId ?? spec.name`. Without a tenant prefix/field, two tenants sharing the same `spec.name` (or `resourceId`) and `teamId` share the same `alineo.rsi.v1` record. **Fix:** RSI scoping now includes `run.tenant_id` (when present) and supports configurable `ALINEOD_RSI_SCOPE=spec|agent|run`.
2. **Which signal should clear a lesson: turn completion, a verifier result, or a human?**  
   **Verifier result or human approval — never bare turn completion.** `TurnEvidence.verify` (`"passed" | "failed" | "unverified"`) is now separate from `outcome`. A turn ending `outcome: "success"` with `verify: "unverified"` does **not** clear an active lesson.
3. **Is the rule library meant to be product code or an experiment?**  
   The parameterized arithmetic rule table remains explicitly bounded as an experimental `Strategy` domain (`domain: "int[-100,100]"`) executed through a sandbox boundary interface (`VerificationSandbox`) in non-destructive `"advisory"` mode by default. Arbitrary production code never runs untrusted strategy code in the daemon host.
4. **How does this loop connect to kettl?**  
   RSI ledger events and experiment records now carry optional `model`, `specHash`, and `harnessVersion` metadata fields so traces, verification outcomes, and rewards can feed future model training pipelines without schema breaks.

---

## Part 1: Remaining Roadmap Implementation (§4)

### P0 — Foundation & Safety Gates

- [x] **Token budgets & resource management** _(moved from P1 → P0 per review)_
  - `packages/rsi/src/budget.ts`: hard pre-flight gate for tokens/run, tokens/day, calls/experiment, calls/day, verify wall-clock time, and concurrency.
  - Persistent SQLite budget ledger (`rsi_budget_ledger`) in `apps/alineod`.
- [x] **Agent version registry & rollback**
  - `packages/rsi/src/registry.ts`: immutable version records, parent lineage, pure-TS SHA-256 (`sha256Hex`), strategies, status lifecycle (`candidate | approved | active | rolled_back | rejected`), diff, and verified rollback.
  - Persistent SQLite table (`rsi_versions`) in `apps/alineod`.
- [x] **Production integration of learned verification strategies (sandboxed)**
  - `packages/rsi/src/strategies-sandbox.ts`: `VerificationSandbox` boundary interface, `StrategyExecutor` with timing (`verifyMs`), timeout, and non-destructive `"advisory"` default mode.
- [x] **Failure clustering & opportunity detection**
  - `packages/rsi/src/clustering.ts`: deterministic clustering over structured failure evidence (no raw untrusted text or secrets), ranked opportunity detection.
  - Persistent SQLite table (`rsi_clusters`) in `apps/alineod`.
- [x] **Event-driven RSI orchestration engine**
  - `packages/rsi/src/orchestrator.ts`: connects turn/verification events → clustering → opportunity detection → budget gate → experiment generation → evaluation → promotion gate (human approval) → version registry (with rollback).
  - Pause/resume, bounded concurrency, and dashboard telemetry snapshot.

### P1 — Experimentation, Promotion & Evaluation

- [x] **Autonomous experiment generation**
  - `packages/rsi/src/experiment.ts`: budget-gated, bounded proposal generator using structured cluster signals and a pluggable `Proposer` interface. Records frozen snapshots and model/specHash/harnessVersion metadata.
- [x] **Controlled promotion & approval**
  - `packages/rsi/src/promotion.ts`: human approval queue (`pending | approved | rejected`), noise-aware baseline comparison (variance/sigma margin), regression set check (no collateral damage), and rollback readiness check.
  - Persistent SQLite table (`rsi_promotions`) in `apps/alineod`.
- [x] **Real-world repository evaluation**
  - `packages/rsi/src/repo-eval.ts`: generic evaluator contract for arbitrary repositories (not limited to 201-int synthetic fixtures), supporting repeated parent noise baselines, regression sets, template-overlap checking, and `verifyMs` timing.

### P2 — Observability & Cross-Instance Learning

- [x] **RSI monitoring dashboard**
  - `apps/alineod/src/routes/rsi.ts`: JSON API endpoints (`/rsi/summary`, `/rsi/versions`, `/rsi/experiments`, `/rsi/clusters`, `/rsi/opportunities`, `/rsi/promotions`, `/rsi/budget`, `/rsi/verify`, `/rsi/marketplace`, `/rsi/pause`, `/rsi/resume`) and self-contained HTML view at `GET /rsi/dashboard`.
- [x] **Marketplace-wide learning (privacy-preserving design & module)**
  - `packages/rsi/src/marketplace.ts`: opt-in anonymized structural pattern export/import stripping tenant IDs, agent IDs, run IDs, file paths, and raw text, enforcing k-anonymity (`minDistinctTenants`).

### Research (Explicitly Deferred per Review)

- [ ] **Improvement of the learning algorithm itself**
  - _Deferred per review:_ meta-learning / self-modifying optimizers are the least reliable area. A pluggable `Proposer` interface is provided in `packages/rsi/src/experiment.ts` so future research can swap proposers safely without changing the orchestration loop.

---

## Part 2: PR #544 Review Fixes (Daemon Integration)

- [x] **C1 (High): Separate `verify` result from `outcome`**
  - Add `verify?: "passed" | "failed" | "unverified"` and `verifiedBy?: "verifier" | "human"` to `TurnEvidence`.
  - Do not clear an active lesson on bare `agent.ended` `outcome: "success"` — require explicit `verify: "passed"`.
  - Emit `rsi.turn_verified` event and expose `POST /rsi/verify` and `recordVerification()`.
- [x] **C2: Upgrade memory beyond last-turn flag**
  - Schema v2 `Progress` tracks `turns`, `failures`, `toolErrorTurns`, `consecutiveFailures`, `consecutiveVerifiedSuccesses`, per-lesson counts, and a bounded structured history ring buffer (max 16 items, zero untrusted text).
  - Validates and cleanly upgrades existing v1 records.
- [x] **C3: Fix tenant & agent/run scoping**
  - Confirmed `resourceRefOf` does not include `tenantId`.
  - Include `run.tenant_id` in RSI scope key and add `ALINEOD_RSI_SCOPE=spec|agent|run`.
- [x] **C4 (High): Make injected guidance durable and observable in the ledger**
  - Define `rsi.guidance_applied` in `@alineo-labs/schema`.
  - Emit `rsi.guidance_applied` with `status: "applied" | "dropped_timeout" | "error"`, `lesson`, `scope`, `latencyMs`, and optional `model` / `specHash` / `harnessVersion`.
- [x] **C5: Warn on `ALINEOD_RSI_ENABLED=true` with `ALINEOD_MEMORY_ENABLED=false`**
  - Push explicit warning into `configWarnings` in `apps/alineod/config.ts` and log warning in `startRsi(undefined)` when enabled.
- [x] **C6 (Low): Rebuild RSI state from ledger on restart**
  - Add `replayRsiFromLedger()` called during `startRsi` to restore unresolved tool error counts and replay state from durable `tool.ended`, `agent.ended`, and `rsi.turn_verified` ledger rows.

---

## Part 3: PR #543 Review Fixes (Benchmark & Learner)

- [x] **B1: Bound strategy metadata and applicability**
  - Add optional metadata fields (`domain`, `argCount`, `safeMode`) to `Strategy` in `packages/rsi/src/strategy.ts` while keeping `fit()` output shape identical to frozen Gen 4 snapshots.
- [x] **B2: Quantify and document template overlap**
  - Add `checkTemplateOverlap` helper and test; document honestly in `RSI-PLAN.md` (seen templates 29/72 → 72/72 vs unseen templates 56/72 → 56/72).
- [x] **B3: Clarify oracle usage in training**
  - Update `packages/bench/src/rsi-learn.ts` comments and `RSI-PLAN.md` to state that `train()` fits to `s.oracle` ground truth on files where the model's finding was rejected.
- [x] **B4: Stop silently deleting prior findings on matched files**
  - Default `applyStrategies` to `mode: "advisory"` (keeps all existing findings, adds verified discrepancies). Retain explicit `mode: "replace"` only for reproducing historical Gen 4 synthetic results.
- [x] **B5: Measure local verification time & clarify shared model output**
  - Measure and report `verifyMs` in `packages/bench/src/rsi-generation4.ts`; clarify "0 extra tokens" holds by construction because both arms share one model output and the baseline already includes Gen 3 checks.
- [x] **B6: Separate API retry/attempt limit from quality gate**
  - In `packages/bench/src/rsi-generation4.ts`, separate `attemptLimitOk` from `qualityPassed` / `decision` so transient 429/503 retries do not masquerade as quality failures.
- [x] **B7: Add noise-aware comparison and regression set support**
  - Add `compareWithNoise` to `packages/bench/src/rsi-experiment.ts` with repeated-baseline variance, sigma margin, and regression-set verification.
- [x] **B8: Honest status report & iteration cost documentation**
  - Update `RSI-PLAN.md` with accurate PR merge status (#544 merged into `rsi-execution`, #543 open), corrected status table claims, Gen 4 seen vs unseen split, and negative results from Gens 1–3.

---

## Part 4: Verification & Push

- [x] Run `packages/rsi` & `packages/bench` tests (Vitest — 14 files, 110 tests passed)
- [x] Run `packages/schema` tests (Vitest — 5 files, 51 tests passed)
- [x] Run `apps/alineod` RSI tests (Bun test — 6 tests passed)
- [x] Run `typecheck`, `oxlint`, `oxfmt` (on touched files), and `check:vocabulary`

## Part 5: Follow-Up Review Gaps Fixed (`2026-12-27`)

- [x] **C6 enabled on daemon boot:** `apps/alineod/src/daemon.ts` now starts RSI with `{ replay: true }` and is tested via `startRsi(store, { replay: true })`.
- [x] **C4 unambiguous timeout detection:** `guidedMessage()` uses a dedicated `GUIDANCE_TIMEOUT` sentinel instead of conflating missing agents with 150 ms timeouts.
- [x] **C1 isolated verifier adapter:** Added `IsolatedTurnVerifier` (`packages/rsi/src/verifier.ts`) and `configureRsiSandbox()` / `getRsiVerifier()`.
- [x] **B1 explicit strategy metadata helper:** Added `describeStrategy()` (`packages/rsi/src/strategy.ts`) without changing frozen `fit()` snapshot output.
- [x] **Rotating held-out suite manager:** Added `HeldOutSuiteManager` (`packages/rsi/src/rotation.ts`) enforcing proposer isolation and automatic demotion after `maxAcceptanceUses`.
- [x] **Durable audit events for registry/experiments/promotions:** `apps/alineod/src/routes/rsi.ts` emits `rsi.version_changed`, `rsi.experiment_recorded`, and `rsi.promotion_decided` under ledger scope `"rsi"`.
- [x] **kettl-ready sanitized trace export:** Added optional `tokenIds` on `TurnEvidence` / schema events, `exportRsiTraces()`, and `GET /rsi/traces`.
- [x] **Pluggable daemon evaluator & capabilities reporting:** Added `configureRsiEvaluator()` and `capabilities: { hasEvaluator, hasSandbox }` on `GET /rsi/summary`.
- [x] **Reproducible A/B ablation harness:** Added `runGuidanceAblation()` (`packages/bench/src/rsi-ablation.ts`) tested offline.

### Still requires external infrastructure / credentials (honest open items)

- [ ] Run live Gemini guidance ablation with `GEMINI_API_KEY` set (`runGuidanceAblation`).
- [ ] Provision a real isolated second-sandbox verifier container in production deployments and wire it via `configureRsiSandbox()`.
- [ ] Curate a rotating real-world repository evaluation dataset (outside synthetic 201-int fixtures).
- [ ] Connect an actual `kettl` model-training consumer to `GET /rsi/traces`.
- [ ] Improvement of the learning algorithm itself _(deferred per review)_.
