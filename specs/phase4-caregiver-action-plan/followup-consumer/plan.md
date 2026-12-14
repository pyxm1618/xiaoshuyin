# Phase 4 T007 · Follow-up consumer and dispatch settlement

## Upstream Traceability

Mode B, Phase 4. Frozen [Spec](spec.md) at `1a24c9b8298b09bd7e941577ef1c8a669e1e2a41`, Blob `01f06516b0127765b32ba086b8663b0c3e70c197`. FR-1–4 and AS-1–2 inherit U13/U15, V1-C09/C20/C25/C28, V1-X11 and V1 Technical §§25,26.1–2. Preserve the approved 052 producer and 081 business cancellation. The original controlled probe is feasibility evidence for test cases only.

## Summary and Technical Baseline

Use the existing PostgreSQL 18 and pg-boss version pinned by 052. Intake and settlement stay within the dedicated queue and authority of the exact business schedule revision. Record stable intent and attempt identity and an internal disposition independent of business schedule status. This increment offers no live provider or fallback transport.

## Constitution Check

- Require stored Case, Plan, caregiver and schedule provenance. Queue data remains an exact pointer and never confers authority.
- Keep app and migrator behavior, FORCE RLS where present and 081 cancellation. Introduce no second scheduler, user context or general worker grant.
- Distinguish unavailable, revoked, refused and outside authority from actual confirmed provider outcomes, read and feedback.
- Do not infer consent, timezone, quiet hours, frequency or channel capability. Keep real data and a real sender outside this admission.

## Design

### Queue and private authority

Migration 100 verifies the existing exact 052 partition, payload and singleton format. Add private intent and attempt storage in a dedicated schema. The intent key is the exact schedule ID and revision, bound to the observed queue job, recipient and purpose. Attempt identity is stable across re-entry and concurrent execution. Record only references and factual status/times. Keep ordinary roles outside the private schema. A dedicated non-superuser, non-owner, non-BYPASSRLS login with no memberships may invoke the fixed private commands, including no generic queue DML or sender invocation. ACL provisioning is separately authorized and does not require CREATEROLE for the migrator.

SQL privileges and any RLS policy additions apply only within the admitted definer under the verified worker `session_user`, on the fixed 052 queue and its exact authorized schedule relations. Worker SQL commands select only fields needed to match identity, expiry, eligibility and disposition. They cannot accept an arbitrary worker-supplied actor, schedule, recipient or policy assertion. Public API and app roles receive no grant. Where a current authoritative gate cannot be held through the same transaction without broader privilege, block dispatch. A matching job cannot authorize a broad read of any joined table. Audit role/public ACL and actual FORCE RLS behavior; do not add an app bypass or general migrator policy.

Use 052's pinned pg-boss claim and settlement semantics. Readiness uses PostgreSQL time, exact queue state and start time; claim one item with a bounded lock, then commit the claim and exact intent/attempt binding in the same short transaction. When direct pg-boss access would require broader SQL privileges, expose only the fixed claim/settle operations through the database commands, preserving and testing the pinned schema and retry-count fence. Do not give the worker a generic pg-boss query connection. No periodic producer, fabricated due time or changes to the 052 payload. Verify no other queue is touched.

### Lock order, current permission and settlement

Never hold the initial queue claim lock while acquiring a Case lock. In the subsequent transaction take owner locks in the original Family/Case → Plan and authority → Schedule → exact job order, then lock the private intent and attempt. Respect the owner lock order for underlying party, Consent, Safety and feedback facts. Read actual database time after potentially blocking locks. Recheck exact job ID, singleton and two-field payload, revision, due instant and active attempt/retry fence. A cancellation that won before this gate never enters a send boundary. A retry, expired claim or lease may not re-enter an attempt whose external exposure is uncertain.

The final gate evaluates current recipient and account authority, Consent and purpose, eligible Case and Plan, relevant feedback and Safety, channel capability, timezone, quiet hours, frequency, and unresolved attempt state. Treat absent or unprotected source as unavailable. Only an existing authoritative reschedule operation may defer. Do not rewrite an otherwise valid business schedule as a delivery failure. An authorized 081 switch still cancels the business schedule and exact job per its original transaction. Keep the resulting terminal state when the worker later observes it.

For a durable refusal, record the reason and settle the exact active job with a guarded terminal queue disposition and no send. Treat an unexpected changed count as a transaction failure. Where 081 has already cancelled the job, reconcile the private attempt against that record and perform no second queue transition. The controlled positive uses only an isolated committed test receipt, which can prove one local observation. No live dispatch command is exposed. The future sender boundary requires a durable `DISPATCHING` attempt before possible exposure and fresh authoritative checks at the actual external call. A committed `DISPATCHING` attempt stranded after possible exposure converges to `OUTCOME_UNKNOWN` when its own bounded fence expires, with no retry on ambiguity. Verify the existing exact failure/claim fence and preserve prior provider evidence if any. Queue settlement does not imply delivery or receipt by the user.

## Project Structure

Request the following two new EXACT paths for `phase4-caregiver-action-plan`.

- `db/migrations/100_caregiver_followup_dispatch.sql`
- `apps/server/api/src/worker/caregiver-followup.ts`

Implementation may add focused isolation tests, actual migration/privilege verification, G1 inventory and the feature binding. Preserve 052/081, existing producer, public APIs, package and deployments. Obtain the real admitted predecessor through 099 before applying 100 to a formal candidate. No placeholder migrations. Startup is explicit and internal. Stop the worker and revoke its entry privilege to disable future processing while retaining actual history.

## Verification Plan

Use [tasks](tasks.md) with isolated PG18 and separate database sessions. Retain the original probe evidence. Compare actual dedicated worker results against its five scenarios, with real HTTP activation and switch and no outbound endpoint. Require exact-candidate Audit 2 and formal CI, separate from planning approval and any future channel authorization.
