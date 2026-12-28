# RSI release checklist

## Done

- [x] Record durable turn and tool outcomes, replay feedback, and persist scoped recovery guidance.
- [x] Learn and evaluate verification strategies in the offline benchmark.
- [x] Track versions, approvals, promotions, rollback, budgets, and experiment audit events.
- [x] Apply an active prompt on a fresh turn when the registered spec hash matches.
- [x] Run a background experiment cycle every minute when RSI is enabled and the daemon receives an evaluator. The cycle uses existing failure thresholds and budget checks.
- [x] Prevent concurrent manual and scheduled cycles and skip repeated attempts for the same opportunity and parent version after a run starts.

## Verified

- [x] Live Gemini smoke test through the Pi host loop confirmed recovery guidance and explicit verification.
- [x] Daemon regression test confirmed spec-bound activation and isolation from other specs.
- [x] Benchmark test covers repeat-cycle suppression after a completed evaluation.

## To do before production rollout

- [ ] Wire a Gemini evaluator into standard daemon startup with a curated, independent evaluation dataset. Current scheduling requires the injected evaluator.
- [ ] Wire a real isolated verifier and verify its resource and network limits with deployment tests.
- [ ] Demonstrate failure, automatic evaluation, human approval, next-turn activation, and rollback in one live run.
- [ ] Verify scheduler behavior across restart and interrupted evaluations, including budget accounting and operator retries.
- [ ] Implement tenant-aware authorization and isolation before exposing RSI management to authenticated tenants.
- [ ] Validate on real repository tasks and define rollout and rollback criteria from those results.
- [ ] Integrate learned Marketplace strategies and optimizer research if required for the release.
