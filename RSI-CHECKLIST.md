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
- [ ] Establish that the default proposer improves independently curated production tasks.
- [ ] Verify scheduler behavior across restart and interrupted evaluations, including budget accounting and operator retries.
- [ ] Implement tenant-aware authorization and isolation before exposing RSI management to authenticated tenants.
- [ ] Validate on real repository tasks and define rollout and rollback criteria from those results.
- [ ] Integrate learned Marketplace strategies and optimizer research if required for the release.
