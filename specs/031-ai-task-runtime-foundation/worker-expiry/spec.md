# 031 T3110 — autonomous settlement of expired task runs

## Scope and clarification

Inherit the 031 Spec FR-005/006/009/010, AS-07 and approved stack. V1-C27/C28, §15.1–2, §18.1–3 and §37.2 of V1 technical design require bounded truthful recovery. #337, #450 and #453 show three distinct facts: the controlled single-run experiment can expire by an explicit call, real execution can re-enter, and neither guarantees a call after a worker dies. Only the third gap is admitted here. Owner directs delivery of automatic Worker recovery without production model activation.

## Requirements

- FR-1. On startup and at a bounded recurring interval a dedicated internal worker must settle due 071 runs even if no user, GET, queue redelivery, session or source body is available. A run past deadline becomes FAILED/TIMEOUT. An expired RESERVED claim before deadline becomes INTERRUPTED/ABANDONED with UNKNOWN outcome, never retried. Preserve original identity, accounting and observed send evidence per 074.
- FR-2. Use PostgreSQL time after locking, bounded batches, deterministic ordering, independent concurrent workers and skip locked work. Live claims, expired unreserved claims still before deadline, 070 ingress failures and terminal rows must not change. Manual restart is safe. Surface errors and support bounded stop without overlapping local passes.
- FR-3. Expose only aggregate settlement counts to a dedicated minimal service role. No generic table access, arbitrary target identity, invented user context, body access, payload export, new runtime, provider call, business output or public API. No automatic production start. Never edit old migrations.

## Acceptance

AS-1 Actual PG18 ordinary dedicated worker login without caregiver context. Stall a worker after reservation and close it. A separate started recovery worker settles before deadline without GET and a second pass is inert. Deadline wins when both conditions hold. Prove unchanged message/run identity, attempts, budget, and send evidence.
AS-2 Independently lock rows, exercise concurrent passes, running/expired/released claims, terminal, legacy and failed transactions. Verify no duplicate completion, rollback safety, catch-up on subsequent ticks, shutdown, and denied app or unrelated role. Use the actual upgrade through 096 and 097.
AS-3 Do not expose a public 202, task permit issuance, ordinary response, real model traffic or new queue operation. These remain independent owner contracts, not completion criteria for this recovery subset.
