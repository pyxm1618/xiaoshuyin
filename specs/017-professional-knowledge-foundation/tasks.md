# Tasks — Slice 17 Current-Main Reconciliation and Final Closure

## Phase 5 D6 dependency — internal publication use (not implemented)

These additive tasks implement PKU-01–04 and V1-C34/C35/C37/D42/X01. They do not mark any historical task complete and do not authorize #320 writes. Detailed verification contracts and ordering are IPU-T01–T09 in the [bounded plan](../phase5-d6-real-external-authority-content/contracts/internal-publication-use-plan.md).

- [ ] T1707 Freeze the additive exact spec/plan/checklist/tasks and Mode B admission; Owner merges exact 072→017 registration before implementation and then explicitly authorizes mechanism development. [REQ:PKU-01,PKU-02,PKU-03,PKU-04,V1-D42] [VERIFY:ARTIFACT exact planning blobs and independent Audit 1/Planning Freeze; REGISTRY merged 072 longest-match owner; Owner authorization and post-merge CI]
- [ ] T1708 Establish RED and implement the RC-only fixed SQL use guard/repository/helper, narrow FORCE RLS lock visibility and restrictive no-write policies; reject RR, stale/ambiguous bindings and all NOWAIT/try-lock failures. [REQ:PKU-01,PKU-02,PKU-03,V1-C34,V1-C35] [VERIFY:TEST tests/professional-publication-use-guard.integration.test.ts ordinary app authenticated positive/negative and RED/GREEN; catalog ACL/RLS/no-family-UPDATE evidence; unchanged RR consumers]
- [ ] T1709 Prove exact mutation, cross actor/reviewer, time, crash/rollback and non-portable-result boundaries, then hand off the verified upstream guard to D6/016 without changing their branches. [REQ:PKU-02,PKU-04,V1-X01] [VERIFY:TEST tests/professional-publication-use-guard.integration.test.ts barrier-controlled dual-order and three-party races with pg_blocking_pids; zero partial writes/audits; separate real-source status; exact-head Audit 2/CI and original-writer handoff]

## Execution Rules

These are current closure/audit tasks, not a redesign backlog. No task authorizes RAG, later Slice work, Production Enablement, or merge.

## Frozen Spec Authority Map

| Task | Authority |
|---|---|
| T1701 | Current-main reconciliation / historical Frozen Spec provenance |
| T1702 | Professional Knowledge lifecycle and DB authority |
| T1703 | Reviewer / approval / release authority |
| T1704 | Family consumption / RLS / grants |
| T1705 | Reliability / idempotency / concurrency / audit |
| T1706 | Migration / Spec Governance / exact-head composition |

## Acceptance Evidence Contract

Every task is verified only by concrete repository tests, migration evidence, governance checks, or GitHub exact-head workflow evidence. Narrative completion alone is insufficient.

## T1701 — Current-Main Reconciliation

**Frozen Spec Authority:** Historical Slice 17 Frozen Spec + current Phase 2 main.

**Acceptance / Evidence Ownership:** Git merge-base/ahead-behind truth; exact PR delta; shared-vocabulary and migration-upgrade tests.

### Verification

Verify latest main is an ancestor of the exact PR head, behind=0, shared files retain Phase 2 and Slice 17 authority, and no unrelated domain is modified.

## T1702 — Lifecycle and Direct INSERT Authority

**Frozen Spec Authority:** lifecycle/publication separation; candidate-first fail-closed semantics.

**Acceptance / Evidence Ownership:** `db/migrations/027_professional_knowledge_insert_lifecycle_guard.sql`, `tests/professional-knowledge-audit2-remediation.integration.test.ts`, lifecycle/release DB tests.

### Verification

Direct runtime INSERT cannot create PUBLISHED/CURRENT/VALID, cannot preload Candidate as CURRENT/VALID, cannot start at non-initial revision, and the normal Candidate path remains usable.

### Post-#194 trusted commit verification

T1703, T1705 and T1706 (V1-D27–D29) verify the runtime ACL, missing and
invalid trusted submission, exact command binding, key provisioning and
rotation, normal review/release/consumption, transactional idempotency,
concurrency, and fresh/upgrade/replay on PostgreSQL 18. Include qualification and
approval expiry between validation and issuance and between issuance and the
physical write. Confirm failed writes roll back and release records only the
existing deduplicated business denial receipt.

## T1703 — Reviewer / Approval / Release Authority

**Frozen Spec Authority:** exact external approval + Staff Authority + qualification separation.

**Acceptance / Evidence Ownership:** `tests/professional-knowledge-phase2-authority.test.ts`, `tests/professional-knowledge-audit2-remediation.integration.test.ts`, release/reliability suites.

### Verification

Re-prove exact semantic approval binding, fail-closed time/qualification validation, reviewer Staff revoke/disable/expiry serialization, Scene exact binding, and distinct INVALID/UNAVAILABLE outcomes.

## T1704 — Family Consumption / RLS / Grants

**Frozen Spec Authority:** family consumption is downstream and purpose-bound; never Professional asset administration.

**Acceptance / Evidence Ownership:** `tests/professional-knowledge-consumption.integration.test.ts`, `tests/professional-knowledge-foundation-db.integration.test.ts`, `tests/db/rls.test.ts`.

### Verification

Only PUBLISHED/CURRENT/VALID assets can enter family consumption; wrong family/case/purpose remains non-enumerating; FORCE RLS and least-privilege grants remain intact.

## T1705 — Reliability / Idempotency / Concurrency / Audit

**Frozen Spec Authority:** exact replay, stale-writer rejection, atomicity, durable bounded audit.

**Acceptance / Evidence Ownership:** reliability, mutation, audit-readback, dependency-propagation, and audit2 remediation suites.

### Verification

Same-key replay is stable, mismatched replay conflicts, concurrent authority/lifecycle mutation cannot last-write-win, success and denial audit semantics remain bounded and deterministic.

## T1706 — Migration / Governance / Final Composition

**Frozen Spec Authority:** forward-only migrations, current repository governance, independent final audit boundary.

**Acceptance / Evidence Ownership:** `tests/db/migration-repro.test.ts`, upgrade suites, Spec Governance, GitHub exact-head CI, final remote read-back.

### Verification

Prove complete-filename migration identity/order/checksum, clean + upgrade equivalence, exactly one current change-binding, registered implementation ownership, exact-head CI PASS, current-main composition PASS, no Phase 2 regression, and Head Drift NO.

### Post-#194 audit integrity verification

T1705 and T1706 require the runtime restrictive audit policy to preserve the
family write path and the existing Professional Knowledge ordinary-event and
denial-receipt contracts. Verify using the Slice 17 bounded remediation,
release, and evidence audit integration suites, public RLS inventory, and
migration fresh, upgrade and replay checks.

### T1703 / T1704 / T1706 bounded consumer authority verification

[REQ:V1-C34] [VERIFY:TEST tests/professional-knowledge-consumption.integration.test.ts]

- RED/GREEN on isolated PostgreSQL 18 as ordinary runtime. Use the original
  family context throughout. Publish a synthetic control via the existing
  trusted path and verify exact current approval, Staff and qualification in
  one REPEATABLE READ snapshot. Reject wrong Case/Manager/target/purpose,
  version/revision, proof/semantic binding and each mismatched Reviewer
  identifier, and verify no arbitrary Staff listing or write/ADMIN capability.
- Interleave committed revoke and account disable with a paused attempt.
  A fresh transaction must reject both. Cover invalid and expired assignments
  and approval, qualification, and version expiry while an owner call waits.
  Cover response-to-snapshot drift and the whole-cohort expiry fence.
  Verify Approval/Qualification INVALID vs transport UNAVAILABLE. Assert
  unchanged session identity and no reuse of a previous authority result.
- Verify A / D1, admin review/publication, audit isolation, identity binding,
  self-review, consumption windows, exact replay and idempotency with the
  existing targeted suites. Verify fresh/upgrade/replay and checksum ledger,
  changed policy inventory and DB evidence, canonical verification,
  typecheck/static guards, exact-head CI, current-main composition CI and
  Spec Governance. Record the independent exact-head audit and stable links.
  No T2403 or release claim until the upstream change lands and post-merge
  verification passes.

### B-02 candidate decision regression

[REQ:V1-C34,V1-C37; V1 Technical Design §§13.4,32.6] [VERIFY:TEST tests/professional-knowledge-consumption.integration.test.ts]

Extend the bounded consumer evidence with mixed Approval and Qualification
INVALID, an authorized empty set, and failure when another candidate's
authority is unavailable or its exact publication proof or cohort changes.
Verify that an earlier proof-backed exclusion bounds the whole decision
while the callback still returns only admitted versions. Retain the
existing ordinary-role, snapshot, release-time and ADMIN controls.

### T1703 / T1704 / T1706 bounded authority decision evidence

[REQ:V1-C34,V1-D27,V1-D28,V1-D29] [VERIFY:TEST tests/professional-knowledge-consumption.integration.test.ts]

On isolated PostgreSQL 18, use only the admitted ADMIN release context and
synthetic published evidence. Verify exact two-account/assignment binding,
both expiry orders and null semantics, elapsed and revoked authority,
disabled account, mismatched publication proof, failure without ADMIN, and
dependency failure. Check transaction identity and RLS/ACL preservation.
Verify fresh, upgrade, replay, DB evidence and exact-head CI. Record separate
independent audit evidence and the post-merge tree before downstream use.

For B-02, combine explicit Qualification INVALID with exact and mismatched
published proof and with committed Reviewer revocation during provider I/O.
Require candidate-level exclusion only for the exact current proof,
whole-attempt denial for changed/missing bindings, and no raw Staff/evidence
visibility in the ordinary consumption context. Regress the original 058
contract for resolved qualifications.
