# RSI P0–P2 local test report

The daemon tests used a mocked completion adapter and a fake agent SDK. The three held-out fixtures were small PR diff strings with fixed labels. No live models, credentials, or external repositories were used.

## Held-out auditor comparison

| Measure | Baseline | Candidate |
|---|---:|---:|
| Valid reports | 0 of 3 | 3 of 3 |
| Expected findings recovered | 0 of 2 | 2 of 2 |
| False positives on the clean fixture | 0 | 0 |
| Mock completion tokens | 60 | 60 |

Invalid baseline reports contributed zero findings and remained in the denominator. The daemon stored the per-fixture results and digest. The gate recommended human review. A fresh run received the baseline prompt before approval, the candidate after approval, and the baseline again after rollback.

## Control tests

| Area | Observed result |
|---|---|
| Held-out split | A fixture ID appearing in both development and evaluation was rejected before dispatch. |
| Concurrent budgets | A second experiment could not reserve 60 tokens while another held 60 of the remaining 100. |
| Successful accounting | Six completed calls reconciled to 120 tokens in the budget ledger. |
| Failed accounting | A response exceeding its token envelope stopped the experiment after one dispatch, retained the charge, and created no promotion. |
| Time budget | The evaluator signaled cancellation at the deadline. |
| Automated verification | A mismatched artifact digest was rejected. The matching digest and completed turn sequence were recorded together. |
| Approval and rollback | Approval rejected a stale baseline. Failed activation preserved the previous active version and allowed retry. Rollback changed the prompt delivered to the next fresh run. |
| Recovery reminders | The deterministic ablation compared the same task with and without guidance over three repeats. Its simulated recovery was 0/3 versus 3/3, at +20 tokens and +2 ms per guided attempt. |

## Test totals

| Suite | Passed |
|---|---:|
| Focused daemon, access, and OpenAPI | 90 |
| Bench | 118 |
| Schema | 51 |
| MCP | 102 |
| **Total** | **361** |

These are behavior checks with synthetic outcomes. An embedding operator supplies the live completion adapter via `startDaemon({ rsiAuditor })`. That adapter owns provider-specific token enforcement and cancellation. The mock scores establish the correctness of the scoring and approval workflow.
