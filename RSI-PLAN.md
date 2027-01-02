# Recursive self-improvement in Alineo

## Pilot decision

Improve the code review agent's instructions offline. Each approved instruction version becomes the parent of the next experiment. Keep the model, grader, permissions and deployment fixed. This tests cumulative learning across runs without retraining. The optimizer itself stays fixed during the pilot.

[GEPA](https://arxiv.org/abs/2507.19457) uses execution feedback to generate and test prompt revisions. Borrow that mechanism first. Defer population search until a single-parent loop demonstrates repeatable gains.

## Implementation backlog in dependency order

- [ ] P0 — Record a baseline in packages/bench/src/review.ts. Run the existing six buggy Python modules (12 bugs) and clean control three times. Pin model revision, mode, tool access, temperature and budget. Save per-run findings, prompt hash, completion status, latency and tokens. Report failed runs separately since the existing summary filters them out.
- [ ] P0 — Prepare an independent acceptance suite. Add unseen bug families and clean lookalikes, validate buggy/fixed pairs with selftest.ts, and keep acceptance cases outside the proposer workspace. Use existing fixtures for development only. Freeze scoreReview and its line tolerance. Inspect sampled matches manually because a nearby line alone cannot establish a correct diagnosis.
- [ ] P1 — Add an optional prompt override in review.ts, defaulting to REVIEW_PROMPT from review-suite.ts. Test identical behavior without an override. Store parent hash, candidate text, rationale, development case IDs and results in a versioned experiment record.
- [ ] P1 — Generate one small revision per round from sanitized development misses and false positives. Treat review content as data. Never expose secrets, answer keys or acceptance traces. Example hypothesis: tracing empty inputs before reporting findings could improve boundary-case recall. Require the same output format.
- [ ] P1 — Compare parent and candidate on identical cases with three paired repeats. Reject code modifications, excess failures and budget overruns. Stop after three rounds or two consecutive rejections. Keep the best development version and compare once against the original on fresh acceptance cases.
- [ ] P2 — Require higher pooled recall, no precision drop, no additional clean-file alarms, no failed runs and at most 10% higher mean token use on acceptance. These are proposed pilot thresholds. Report raw counts and variability. Treat ties or inconsistent gains as inconclusive and collect more cases. Rotate acceptance cases before another selection cycle.
- [ ] P2 — Produce a human-reviewed prompt diff with evidence and a rollback hash. Only an approved version starts the next cycle. Verify rollback by replaying the previous prompt. Keep production unchanged throughout the pilot.

## First milestone

A reproducible comparison report for the original prompt and one hand-written variant, plus tests showing the gate rejects a variant that reports every line, one that fails to complete and one that edits the repo. Automate proposal generation only after this works.

## Running the review pilot

Run these commands from packages/bench with Bun.

- Local smoke test — `bun src/rsi-smoke.ts` uses three fixed rules on the seven modules. It checks plumbing only.
- Direct Gemini test — set GEMINI_API_KEY in the process environment and run `bun src/rsi-gemini.ts`. This sends the numbered fixture sources and review instructions to Google. The default is gemini-2.5-flash. Override with BENCH_AGENT_MODEL. Seed labels and scoring stay local. This path does not exercise sandbox tools.
- Agent test — `bun src/review.ts --repeats 1` uses alineod and Docker. For Google, set BENCH_AGENT_PROVIDER=google and BENCH_AGENT_MODEL=gemini-2.5-flash and configure GEMINI_API_KEY inside the daemon. The client does not pass its key to the daemon.

Each run writes results/<run>/executions.jsonl. Each line describes one attempt with identity, prompt digest, raw review, tools, elapsed milliseconds, usage when available, scores, locations and suggested checks. Keep this file local because it includes development labels and untrusted output. Missing provider pricing is null for direct Gemini. The daemon's usage collector uses zero when billing data is absent.

A match means the report is within two lines of an uncredited seeded bug in the same file. Read the diagnosis before treating it as correct. Reflection uses deterministic checks and does not change instructions or publish lessons. Unscored records require investigation before comparison.

## Paired Gemini pilot — 2026-12-27

Run paired-69af7abe-1793-4356-a668-9cc40b8641c3 used Gemini 2.5 Flash at temperature zero. A deterministic rule selector converted the first development review's missed operations into general checks. The candidate was frozen before acceptance. Each model request was independent. No answer keys or repairs were sent.

The 12-call budget included two service errors. Two completed development pairs yielded 13/24 versus 18/24 matches, with precision falling from 13/13 to 18/20. The third pair was skipped to reserve calls for acceptance.

Three paired reviews of eight new buggy functions and one clean module yielded the following results. These are repeated observations of eight bugs, not 24 distinct bugs.

| Metric                      | Original | Revised |
| --------------------------- | -------: | ------: |
| Location matches by repeat  |  8, 6, 7 | 8, 8, 8 |
| Location recall             |   87.50% |    100% |
| Location precision          |   95.45% |    100% |
| Manually verified recall    |   87.50% |  91.67% |
| Manually verified precision |   95.45% |  91.67% |
| Clean module alarms         |        1 |       0 |
| Mean tokens                 |      789 |  887.67 |

Inspection of all acceptance findings rejected two candidate explanations for window.py in repeats 0 and 2. They claimed negative widths return all items. The failing input is zero, since -0 equals 0. The original's clean-file Python 2 warning was invalid under Python 3.

Retain the baseline. Verified precision fell, token use grew 12.5% against a 10% limit, and development was incomplete. Require reproducing examples in the next iteration and rotate acceptance cases. The original 58.33% was on different files and is not the acceptance comparator.

Run from packages/bench with GEMINI_API_KEY set. Use bun src/rsi-verify.ts for local fixture checks and bun src/rsi-experiment.ts for a new experiment of up to 12 external calls. Results stay in results/paired-*/. A human must verify diagnoses before any promotion.

## Generation 2 — Gemini 2.5 Flash

Run from packages/bench with Python and GEMINI_API_KEY available. The three commands below use separate synthetic suites. Each suite has 12 seeded faults and four controls, with three paired reviews. The same 12 bugs recur across repeats. These cases have now been seen and should be rotated for confirmation.

| bun src/rsi-generation2.ts option          | Verified baseline hits | Candidate hits | Precision before / after |
| ------------------------------------------ | ---------------------: | -------------: | -----------------------: |
| default, boundary checklist                |                  20/36 |          10/36 |            74.1% / 58.8% |
| --trace, five observed values per function |                  27/36 |          26/36 |            69.2% / 63.4% |
| --runtime, Python supplies actual result   |                  22/36 |          24/36 |            57.9% / 85.7% |

For each suite, the baseline includes the same integer domain and asks for concrete evidence. The stricter verifier requires a unique location on line 3 and exact failing input, actual and expected values. It checks numeric evidence, not explanation wording. Python executes only fixed local functions. The runtime candidate supplies an input and expected result. Observations remove non-failures before grading. Private TypeScript references are used only for evaluation. This changes the pipeline as well as the instructions.

Run generation2-e1cd0b62-f8e7-4d9b-9766-1ef52706a76a had 8/7/7 versus 7/7/10 hits. Mean tokens rose from 1604 to 1742. Clean alarms fell from three to one. Four transient failures required retries. Retain baseline because one pair regressed and the run was interrupted. Exploratory replay applying the Python filter to the original predictions also improved results (23/36 hits, 23/24 precision). The new prompt alone has no demonstrated precision advantage.

Use --resume=generation2-<uuid> with the original mode, model and unchanged fixtures for an interrupted experiment. The attempt limit is 12 including prior attempts. See results/<run>/decision.json and per-pair checks for verified scores. The raw execution log retains preliminary location-only metrics. No live agent defaults are changed.

## Generation 3 — runtime baseline and persistent feedback

The baseline uses Generation 2's runtime prompt. Gemini proposes an input and expected result, Python supplies the actual result, and independent references grade discrepancies. Only trusted local fixture code runs. Each test suite contains 12 bugs and four controls across 201 integer inputs per function. Three reviews repeat the same 12 bugs per suite.

From packages/bench with GEMINI_API_KEY set, run bun src/rsi-generation3.ts for the two-input experiment or bun src/rsi-generation3.ts --contracts for the contract checker. Both commands send synthetic functions to Gemini. These suites are now development material. Use unseen cases for confirmation. Run Vitest locally for offline tests.

- The two-input experiment (generation3-2fea960a-6eed-40c8-92d4-18e8afaf3175) lost recall, 19/36 to 12/36, and precision, 19/21 to 12/17. Retained baseline.
- The follow-up (generation3-96087ce3-9507-459e-8ee6-44f4855d446f) shared each Gemini response across both arms on a second fresh suite. The local policy scans declared clamp contracts when two separate runs recorded non-failing examples. It checks predictions against those contracts after incorrect expectations. These are hand-authored rules activated by stored counts. It handles only the exact clamp docstring form. Seven of sixteen functions used it, including two clean controls.
- Paired hits were 6/8/8 vs 7/8/8. Recall rose from 22/36 to 23/36 and precision from 22/25 to 23/26. Mean tokens stayed at 1,620. The additional brightness.py detection at zero returned 0 despite a minimum of 1. Both arms incorrectly flagged bucket.py in all three repeats. The gain merits human review only. No production changes.

The versioned seed stores prior aggregate rejection counts. New counts append by run ID in results/rsi-memory.json after the decision. Run snapshots freeze the memory before any grading. Keep a single writer. The local file is ignored by Git. Per-pair JSON and decision.json contain the verified metrics, while executions.jsonl contains preliminary location scores.

## Generation 4 — learning parameterized verification rules

From packages/bench, bun src/rsi-generation4.ts runs Gemini on four batches of 16 functions three times. Provide GEMINI_API_KEY via the environment. The only external inputs are synthetic review code and instructions. Pass the printed generation4-UUID as the first argument to resume a matching interrupted run. Run the Vitest suite for offline replay using reports/generation4.json.

Training starts from 37 historical files with a rejected or non-failing probe in Generations 2 and 3. The compact evidence is versioned in src/rsi-training.json. With the original local execution logs available, bun src/rsi-learn.ts regenerates it. Each training run revalidates the evidence and uses the old labeled functions to reconstruct target outputs for all 201 integers from -100 to 100. It searches a fixed library of transformations and arithmetic operations for exact agreement. This is supervised synthesis, not model retraining. Nine patterns fit. The system substitutes numeric parameters from matching public docstrings and requires all fitted hypotheses to agree on the entire new domain. It leaves the Generation 3 result unchanged for unmatched or ambiguous cases. Only trusted synthetic Python runs locally.

Run generation4-a0397bf3-b364-4726-86b9-30a7ba56f596 used Gemini 2.5 Flash. Both arms used the same 12 successful reviews and local Python observations. Grade requires an exact input, line and numeric discrepancy. It does not grade the quality of prose. Two failed attempts were retried. The measured cost was 18,991 tokens across successful calls shared by both arms.

| Metric                            | Generation 3 | Generation 4 |
| --------------------------------- | -----------: | -----------: |
| Verified detections per round     |   32, 25, 28 |   44, 41, 43 |
| Pooled recall                     |       85/144 |      128/144 |
| Pooled precision                  |        85/88 |      128/130 |
| Distinct bugs found at least once |        36/48 |        45/48 |
| Clean-file false alarms           |            2 |            2 |

The suite uses four parameter variants per family, so these are repeated observations rather than 144 independent bugs. Half the files use eight learned contract patterns with new numeric arguments. On that half detections rose from 29/72 to 72/72. On the other half both arms detected 56/72. Both remaining false positives were on level_1.py. These results support transfer within matching templates only. No claim of broad improvement on arbitrary code. In the historical run (`reports/generation4.json`), the quality criteria passed (`passed: true`) while the legacy no-retry clause (`calls === 12`) retained Generation 3 because two transient 429/503 retries produced `calls: 14`. Subsequent code separates `attemptLimitOk` from `qualityPassed`/`decision` (B6).

## Status and Review Alignment (2026-12-27)

See [RSI-TASKS.md](./RSI-TASKS.md) for the full task list and review resolution tracker.

- **PR status:** PR #544 merged into `rsi-execution` on 2026-12-27 (not `main`); PR #543 targets `main`.
- **Corrected claims:**
  - _Failure reflection & memory:_ previously stored a single last-turn flag with two fixed hints; upgraded in `packages/rsi/src/feedback.ts` to schema v2 with bounded history, recurrence counts, consecutive-failure tracking, tenant/agent/run scoping (C3), and explicit `verify` separation so bare turn completion never clears an active lesson (C1).
  - _Runtime verification:_ benchmark executes synthetic local Python on `int[-100,100]`; production integration now requires an injected `VerificationSandbox` boundary (`packages/rsi/src/strategies-sandbox.ts`) and defaults to non-destructive `"advisory"` mode (B4).
  - _Independent benchmarking & overlap:_ Gen 4 training and test suites share template families by construction (B2). `checkTemplateOverlap` explicitly measures overlap, and `reports/generation4.json` shows 29/72 → 72/72 on seen templates vs flat 56/72 on unseen templates. `train()` fits `s.oracle` ground truth on files where the model's finding was rejected (B3).
  - _Shared model output & cost:_ "0 extra tokens" holds by construction because both arms share one model output and the baseline already includes the Generation 3 checker (B5). Local verification wall-clock time (`verifyMs`) is now measured.
  - _Promotion & noise:_ `evaluatePromotionGate` (`compareWithNoise`) adds baseline variance/sigma margins, regression-set checks, and separates API retry limits from quality gates (B6, B7).
  - _Guidance observability:_ `rsi.guidance_applied` durably records applied/timed-out hints plus optional `model`, `specHash`, and `harnessVersion` metadata for replay and future kettl integration (C4).
  - _Remaining roadmap implemented:_ token/resource budget gate (P0), agent version registry & rollback (P0), sandboxed strategy executor (P0), failure clustering & opportunity detection (P0), event-driven orchestrator (P0), autonomous budget-gated experiment generation (P1), controlled human-approval promotion queue (P1), real-world repository evaluator (P1), monitoring dashboard API & HTML view at `/rsi/dashboard` (P2), and privacy-preserving tenant-isolated marketplace learning (P2). Meta-learning / self-modification of the learning algorithm itself remains intentionally deferred behind the pluggable `Proposer` interface.
