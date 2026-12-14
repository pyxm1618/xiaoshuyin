# T3110 limited recovery on worker re-entry

## Spec Freeze

Main a0f59372. Inherit FR-005/006/009/010 and AS-07, V1-C27/C28, V1 technical §§15.1–2, 18.1, 37.2. Scope is a worker returning with the same trusted Run after interruption. An unsuccessful claim must allow overdue processing to converge without GET. No permission to dispatch derives from re-entry. Existing 030 receipts and 071/074 database transitions remain authoritative. Owner requested bounded recovery on 2026-12-13.

## Plan and acceptance

Only the 031 owner edits apps/server/api/src/ai/task-runtime/execute.ts. On a null CLAIM, invoke the existing EXPIRE transition once with the identical validated scope. PostgreSQL checks time under lock. Preserve NOT_CLAIMED for the caller who acquired no execution fence. Propagate store failures. Never read source or call the model on that branch. No polling, new role, queue, protocol, schema or migration. This covers redelivery only. Discovering jobs after process death and scheduling independent cleanup remain T3110 work requiring additional ownership.

- [ ] T3110 [REQ:FR-005,FR-006,FR-009,FR-010] Verify expired reservation becomes INTERRUPTED/ABANDONED with no second attempt, overdue Run becomes FAILED/TIMEOUT, active peer remains untouched, terminal replay remains inert. [VERIFY: bunx vitest run tests/integration/ai-task-runtime-sdk.test.ts tests/integration/ai-task-runtime-lifecycle.test.ts with PG18, database clocks and fresh execution after client disconnect]

## Checklist

Check only the existing 031 path, the SDK suite, its G1 entry and the change binding. Reuse approved task runtime and budget contracts. No new domain authority, no new public processing promise. Independent Audit 1 precedes implementation. Audit 2 and CI must use the actual candidate.

## Independent Audit 1 and Planning Freeze

**PASS and FROZEN for scoped re-entry only, 2026-12-13.** Planning AI 2 reviewed the original spec, plan, tasks and checklist against Main `a0f59372ebeef2f253662607297eb49b5385cbfc`. The preceding plan text was reviewed at blob `6cb5483c12daea867f756544ef16f0e9607d2330`.

The existing execution entry owns the single CLAIM. The existing 074 transition locks the exact PROCESSING Run and reads PostgreSQL time under that lock. Reusing EXPIRE after a null claim preserves a live peer and terminal replay, ends an expired reservation before the Run deadline as INTERRUPTED/ABANDONED with UNKNOWN attempt evidence, and records FAILED/TIMEOUT after the Run deadline. Scope validation and the same-message identity remain in the existing store. This is the bounded re-entry facet of T3110.

Acceptance requires invoking the real execution entry with a fresh connection and reading the Run from a separate PostgreSQL connection. Assert the original Run and message identity, unchanged attempt count, cleared expired fence, zero new source reads or SDK requests, and storage error propagation. A live peer and a terminal replay must retain their stored state. Existing lifecycle tests supplement that entry-level evidence.

This freeze covers the existing exact 031 execution path and the directly associated verification and binding. Durable discovery, expiry when nobody re-enters, queue and worker permissions, migrations, and public admission or release remain outside this freeze. Implementation and exact-head Audit 2 and CI are pending.
