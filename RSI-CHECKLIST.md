# RSI release checklist

## Done

- [x] Record durable turn and tool outcomes, replay feedback, and persist scoped recovery guidance.
- [x] Learn and evaluate verification strategies in the offline benchmark.
- [x] Track versions, approvals, promotions, rollback, budgets, and experiment audit events.
- [x] Apply an active prompt on a fresh turn when the registered spec hash matches.
- [x] Wake the experiment worker after a failure cluster is persisted. Coalesce pending wakeups, check durable clusters on boot, and keep the one-minute fallback. The worker requires an injected evaluator and uses existing thresholds and budgets.
- [x] Prevent concurrent manual and scheduled cycles and skip repeated attempts for the same opportunity and parent version after a run starts.

## Verified

- [x] Live Gemini smoke test through the Pi host loop confirmed recovery guidance and explicit verification.
- [x] Daemon regression test confirmed spec-bound activation and isolation from other specs.
- [x] Benchmark test covers repeat-cycle suppression after a completed evaluation.

- [x] Live synthetic Gemini experiment started from two ledger failures before the periodic fallback, using the evaluator injected by the smoke test.

## To do before production rollout

- [x] Standard daemon startup can load a Gemini exact-answer evaluator. Set ALINEOD_RSI_ENABLED=true, GEMINI_API_KEY, and ALINEOD_RSI_GEMINI_SUITE to an operator-owned JSON array of 3 to 12 objects with input and expected strings. The evaluator sends version prompts and case inputs to Gemini. Expected answers stay local.
- [ ] Curate independent production evaluation cases and enforce per-request budget reservations and partial-failure accounting.
- [x] Daemon startup accepts a VerificationSandbox backend through startDaemon({ rsiSandbox }).
- [x] Standard Gemini evaluation grades exact answers in a fresh Docker container. Set ALINEOD_RSI_VERIFIER_IMAGE to a locally installed digest-pinned BusyBox-compatible image with /bin/sh. Docker CLI and access to the Linux engine are required on the daemon host. The grader disables network access, uses a read-only filesystem and an unprivileged user, and applies CPU, memory, process, and time limits. Expected answers and model outputs are passed as encoded data.
- [ ] Provision a supported verifier backend for containerized deployments without Docker CLI or engine access, and connect isolated verification to general agent turn artifacts.
- [x] Live Gemini smoke test covers event-triggered evaluation and operator promotion, activation, and rollback of a separate synthetic candidate.
- [x] Live Gemini evaluations completed with the Docker grader using a digest-pinned BusyBox image. Daemon typechecking and eight targeted RSI tests passed.
- [x] Tested the exact evaluated candidate end to end. A synthetic proposer emitted a task-specific candidate, six Gemini calls were graded in isolated containers, and the unchanged gate queued its candidate ID. Operator approval activated that version. A fresh Gemini turn returned RSI-ACTIVE and rollback restored 0 on the same task. The fixture replaces the earlier prompt-wording probe. The default production proposer remains unchanged.
- [x] Run a paired Gemini benchmark using the default structured checklist proposer on four historical Alineo fixes and their matching fixed controls. The candidate detected 3/4 defects versus 1/4, with precision of 3/4 versus 1/2. False alarms were 1/4 for both arms. Mean tokens per task pair rose from 707.5 to 751.5 (+6.2%). The existing gate retained the baseline because the 0.50 recall gain equaled the 0.50 noise threshold. An earlier run was interrupted by HTTP 429.
- [x] Repeat the default proposer benchmark on five fresh public Alineo fixes and five matched fixed controls. The two rounds used 40 Gemini reviews with arm order reversed between rounds. The baseline found 4/10 defect opportunities and the candidate found 3/10, with 100% precision and no false alarms in either arm. Mean tokens per task pair rose from 874.8 to 918.8 (+5.0%). The candidate regressed on cost rounding in round two. The unchanged gate retained the baseline.
- [ ] Demonstrate a repeatable recall improvement on a broader prospective repository suite before promoting the default proposer. The five defects in the expanded benchmark were each reviewed twice. Public historical fixes may already be familiar to the model.

- [x] Investigated repeated misses involving re-entrant event delivery, closed-run cleanup, and orphan recovery. Verdicts alone cannot establish model reasoning. Tested a branch-trace checklist that asks for a concrete input or state, its observed path, and a mismatch supported by the excerpt.
- [x] Ran 32 Gemini reviews over four fresh historical defects and four paired fixed controls, twice. The branch-trace candidate found 4/8 versus 5/8 for the unmodified review prompt, with 100% precision and zero false alarms in both arms. It missed the unsupported-steering defect in the first round and used 962 versus 874 mean tokens per task pair, just over the 10% margin. The unchanged gate retained the baseline. The production proposer keeps the prior wording and the benchmark can select the branch-trace variant explicitly.
- [ ] Verify a recall improvement using richer evidence, such as runnable counterexamples or complete call-site context, on prospective repository tasks. The current experiments evaluate short historical excerpts and retain only the binary verdict.

Run the branch-trace comparison with `bun apps/alineod/scripts/rsi-repo-gemini.ts --trace-proposer`. Both arms use the same Gemini enum response schema. The run report is `packages/bench/reports/rsi-repo-gemini-trace.json`.

Run the expanded benchmark with `bun apps/alineod/scripts/rsi-repo-gemini.ts --expanded`. The full per-review report is in `packages/bench/reports/rsi-repo-gemini-expanded.json`.

Reproduce the historical benchmark from the repository root with `bun apps/alineod/scripts/rsi-repo-gemini.ts` and the configured Gemini key and pinned Docker verifier image. The script sends the selected public code excerpts and task contracts to Gemini. Git revisions, labels, arm results, and the gate decision are recorded in `packages/bench/reports/rsi-repo-gemini.json`.
- [ ] Verify scheduler behavior across restart and interrupted evaluations, including budget accounting and operator retries.
- [ ] Implement tenant-aware authorization and isolation before exposing RSI management to authenticated tenants.
- [ ] Validate on real repository tasks and define rollout and rollback criteria from those results.
- [ ] Integrate learned Marketplace strategies and optimizer research if required for the release.
