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
