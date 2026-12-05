# Implementation Plan — Slice 17 Current-Main Reconciliation and Final Closure

## Additive Phase 5 protected-use admission plan

Implement PKU-01–04 only after the independent 072 ownership admission, exact-artifact Planning Freeze and Owner development authorization. The [bounded technical plan](../phase5-d6-real-external-authority-content/contracts/internal-publication-use-plan.md) §3 defines the new RC-only SHARE NOWAIT / AUTH_ACCOUNT try-lock entry, fixed narrow SQL/RLS policy composition, same-Tx callback and local mutation verification. It does not change the existing RR/no-mutation-lock consumption plan below. No new tables, approval ledger, qualification registry, platform or family UPDATE grants are permitted. 017 is the sole writer for the database/repository/helper group; D6 composition and the original 016/#320 consumer handoff remain separate, sequential groups.

## Upstream Traceability

This plan implements only the current formalized `017-professional-knowledge-foundation` contract. Upstream anchors are `V1-D27`, `V1-D28`, `V1-D29`, `V1-C34`, `A5001`, `A5002`, and the Professional Content gate for `01000`. Historical provenance remains the Frozen Spec at commit `9763bfd796aca9dbac20a94137dc330ef2b15971` and Planning Freeze `62020e02c908b870ff4aa445d068d6b09c19405a`.

## Summary

The implementation is already substantially present. Phase 3 Entry does not redesign it. It reconciles PR #58 with current Phase 2 main, re-verifies every historical finding against the composed code/database/test authority, closes only current Slice 17 merge blockers, and stops for an independent final audit.

Current targeted closure work is limited to:

1. current-main reconciliation without deleting either Phase 2 or Slice 17 authority;
2. DB-level closure of direct consumable INSERT bypass;
3. current `specs/017-*` formalization and change-governance binding;
4. exact-head and current-main composition verification.

## Constitution Check

- Single owner: no duplicate Staff, Approval, Scene package, idempotency, audit, Consent, Compliance, Safety, or Case owner is introduced.
- Fail closed: unknown, stale, invalid, unavailable, expired, revoked, mismatched, or unbound authority does not become approval/publication.
- Historical migrations: no used migration is renamed or rewritten; new DB hardening is forward-only.
- Runtime least privilege: FORCE RLS/grants remain authoritative; Family roles cannot administer professional assets.
- Phase boundary: no RAG, retrieval, Context Builder, AI runtime, model call, or Production Enablement work is permitted.
- Merge boundary: this plan does not authorize merging PR #58.

## Current-Main Reconciliation Contract

The latest Phase 2 main must be an ancestor of the exact PR head before final verification. Shared files must preserve both Phase 2 Goal authority and Slice 17 Professional Knowledge authority. Migration tests must reflect the composed migration set rather than choosing stale branch counts.

The two `026_*.sql` migrations are evaluated under the actual runner contract: complete filename identity + lexical ordering + checksum, not numeric-prefix aesthetics.

## Blocker Remediation

### Direct INSERT lifecycle bypass

A forward-only DB migration enforces that the runtime application role can INSERT only a pristine Candidate. Existing 025/026 identities remain untouched. Adversarial DB tests exercise the real application role under Professional Knowledge admin context.

### Spec / governance ownership

The current spec, plan, tasks, checklist and exactly one change-binding manifest must describe the actual reconciled implementation. Repository implementation ownership remains a separate governance authority and must not be self-authorized in the same product PR.

## Post-#194 trusted professional submission

Phase 3, V1-D27–D29 and T1703/T1705/T1706. The existing Professional
Qualification and Approval Provider checks run under the current version lock
and shared idempotency command. The service signs the exact validated command
after those checks. PostgreSQL verifies it inside the same transaction and
invokes the existing private review or publication primitive. The old
entry points lose runtime execution. Migration 051 adds a private key ring
and PostgreSQL pgcrypto; the protected key is deployment configuration.

## Verification Plan

Final verification must cover:

- lint and typecheck;
- unit/integration/contract/full repository tests;
- Professional Knowledge lifecycle/release/approval/reliability/consumption suites;
- adversarial direct-insert DB tests;
- RLS and grant tests;
- concurrency and idempotency tests;
- clean DB migration;
- historical upgrade DB migration;
- migration replay/checksum behavior;
- Spec Governance;
- exact PR head;
- latest main + exact PR head composition;
- Phase 2 regression check;
- final Head Drift read-back.

Any current-main regression, new CRITICAL/HIGH finding, governance ownership failure, CI failure, or head drift keeps the Slice at NOT READY.

## Post-#194 audit integrity

For V1-D27–D29 and T1705–T1706, add a forward-only runtime INSERT policy on
`business_audit_events`. Professional Knowledge resource and event identifiers
must agree, and all such runtime writes must use global scope and the verified
actor. Existing permissive policies continue to define eligible ordinary
events and the denial receipt. Migration 043 continues to reserve formal
success events for the existing function owners. Verify policy composition,
legitimate family and Professional Knowledge writes, denial receipts, and the
migration ledger on fresh, upgrade and replay paths.

## Bounded consumption authority for Slice 24 T2403

Phase 3, V1-C34, V1技术设计 §9 and §36, 总体技术架构 §11,
Slice 17 T1703/T1704/T1706 and Slice 24 Plan §§2–3. The existing
consumer's injected Approval resolver cannot verify the current Reviewer in
a family transaction: migration 026 requires ADMIN and delegates to the
ADMIN-only migration 025 target helper. Keep both ADMIN paths intact.
This admission covers the upstream read seam only.

### Contract and implementation

- In `apps/server/api/src/services/professional-knowledge-consumption.ts`,
  expose a server-only in-transaction consumer authority resolver. Reuse the
  existing family gate order (verified account/person, Family Manager, exact
  Case, target membership, Compliance/Consent, Safety) before checking any
  version. Preserve the public consumption contract and unavailable production
  defaults. Slice 24 will use the gated resolver with its own transaction at
  each admission or release boundary. Existing shared service ownership applies.
- Use `apps/server/api/src/services/professional-knowledge.ts` to share
  Provider-result processing and the canonical semantic hash and approval/
  qualification validation with the ADMIN path. Keep ADMIN Staff locking
  and trusted submission unchanged. The consumer uses a two-step interface.
  After an authorized bounded preflight identifies immutable requests, close
  the transaction and resolve or revalidate the exact proof through the
  existing Approval Provider and resolve Qualification through its existing
  Provider. Hold only attempt-local responses and exact preflight inputs.
  Reopen with the same authenticated actor and scope, repeat existing family
  gates before trusting the inputs, relist the required candidate set and
  reject drift, and rebind each response to the current version and scope in
  that transaction. Never reuse responses between admission and release.
  Scope, proof ID, version, reviewer and qualification must match. Consumed
  proof evidence is a binding witness.
- In `packages/domain/src/professional-knowledge-repository.ts`, call the
  fixed read-only SQL command with exact Case, version ID/revision, proof
  ID, semantic binding hash, and the returned proof's Reviewer and
  qualification binding. No consumer API accepts a free-standing Staff tuple.
  The reserved forward migration is
  `db/migrations/058_professional_knowledge_consumption_authority.sql`.
- Use the existing scoped SQL command pattern with a hardened search path,
  schema-qualified objects, no public execute, and explicit runtime session
  and purpose checks. The owner is the existing NOBYPASSRLS migration owner
  solely while executing the fixed SECURITY DEFINER command. SELECT-only
  FORCE RLS policies as needed apply only to that owner, the ordinary
  runtime session, the consumption purpose and the relevant row predicates.
  The application connects as the ordinary runtime role and never SET ROLE.
  The server gate binds the authenticated actor and exact scope to the
  connection; custom GUC values alone are not authentication. The direct
  SQL call independently checks identity and the relational scope below.
  No HTTP route accepts SQL arguments or Provider results from the family. The fixed database command must verify current account/person,
  manager membership and the exact open Case under the existing family
  context. A version must be currently consumable and match its recorded
  publication proof, exact Reviewer tuple, content/source/semantic hashes,
  and qualification binding before using the existing exact Staff predicate.
  Reuse that predicate via owner-controlled visibility and preserve the
  caller's Actor, Family, Case, Purpose and PostgreSQL transaction.
  Do not introduce caller-set authority markers, grant raw Reviewer reads
  to runtime, or give the read command any write or ADMIN entry point.
  The SQL result is restricted to validity and, on a valid binding only,
  the exact decision's time limit as needed for the final batch fence.
  Missing/invalid/mismatched/hidden rows have the same negative result. The server keeps dependency outage distinct
  from known invalidity and exposes the existing non-enumerating denial.
  An old evidence row without the required canonical binding fails closed.
- Use the caller's REPEATABLE READ local snapshot. Read Staff validity using
  wall-clock time after Provider calls and validate version/proof/qualification
  effective windows at the consumption decision. After all local candidate
  checks, read one database wall-clock value before each rank/dispatch/release
  decision and reject the whole attempt if any required candidate's earliest
  Staff, version, proof or qualification expiry has elapsed. Before returning
  there is no additional application await unrelated to the decision. The
  same-snapshot read phase never awaits network I/O. Do not take Staff
  mutation locks or global locks. After asynchronous retrieval stages, repeat
  preflight, fresh Provider calls and final transaction for release. A commit
  after the local snapshot is observed by the next snapshot. External
  authority is observed only at its Provider validation boundaries. There is
  no cross-system atomicity.

### Admission and verification

The migration path requires a separate Owner-merged exact ownership rule
before implementation. Three existing production paths listed above already
admit Slice 17. Implementation uses its own change binding and changes no
Authority Docs, other Slice artifacts, CI, guard or historical migration.
Review the exact admission diff before Owner merge. Use the existing
T1703/T1704/T1706 evidence obligations and the additional contract below.

### B-02 candidate-level authority remediation

Phase 3, T1703/T1704/T1706 and Slice 24 FR-007/FR-009, AS-05, C05 and
T2403. In the existing batch owner, only an explicit Approval or Qualification
Provider INVALID for the exact request is a candidate-level exclusion. The
second transaction still compares the complete preflight cohort and local
eligibility, including excluded candidates. Resolved proof or qualification
mismatch, any negative result from the combined 058 verifier, and elapsed
required authority windows still reject the attempt. The 058 result does
not distinguish a stable candidate refusal from invalid scope or drift.
Provider outages, unknown facts and database failures propagate. The callback
receives only admitted versions and can receive an empty set. Its time bound
is the earliest limit across the complete required decision, including
Compliance and any exact proof and Staff binding used to establish an
exclusion. It does not expose excluded identities or reasons. The existing
single-version and ADMIN interfaces retain their contracts.

Verify with published synthetic controls and ordinary runtime on PostgreSQL
18. Exercise mixed and empty sets, mixed invalid and unavailable authority,
binding and cohort drift, and the existing gate, exact-proof and expiry
regressions. Slice 24 owns the outbound and final fresh-decision comparison.

The internal callback also receives an opaque comparison digest of the
authorized cohort, application gates, Provider decisions and per-candidate
database deadlines. Slice 24 compares it alongside its corpus and processing
permission on fresh decisions. The digest is internal and must stay out of
public responses and outbound requests.

### Forward admission for B-02 and the B-01 / M-01 Staff window

Phase 3, V1-C34, V1-D27–D29 and T1703/T1706. Slice 24 needs the earlier
expiry of the ordinary ADMIN transaction's executing Reviewer assignment
and the assignment in an exact verified published approval. The existing
025/026 ADMIN gate and target lock return validity only and cannot supply the
cross-reviewer deadline. The Staff-control projection in 029 requires a
separate authority. The 058 consumer is scoped to Family/Case/Purpose.

Reserve only `db/migrations/060_professional_knowledge_bounded_authority_decisions.sql`.
Implement separately after Owner admission. The server-only owner operation
takes the already verified published version and Approval binding in the
current ADMIN transaction. Use the same exact session actor and assignment,
published proof and bound reviewer tuple, existing Staff predicates and
Account/assignment locks for both parties. Confirm the current published
evidence through the existing ADMIN visibility before reading any target
deadline. Any owner-internal use of Staff self visibility must be scoped to
one exact assignment and restore transaction identity on all paths. Require
ordinary runtime and the existing ADMIN context, keep FORCE RLS and existing
ACLs, and grant no new table roles or access. No general Staff listing,
caller-selected runtime role, write capability or household path.

The result is RESOLVED with PostgreSQL wall-clock `checkedAt: Date` and
`validUntil: Date | null`, or distinct non-enumerating INVALID/UNAVAILABLE.
The deadline is the earliest finite deadline of both assignments, and null
only if both are unbounded. Use a final database clock sample with both
locks held and reject elapsed bounds. Existing boolean, single-version,
review and publication paths retain their contracts. Slice 24 owns the
after-COMMIT external dispatch budget, tail of projection writes and the
coordination with Intervention Definition authority.

For B-02, a resolved Approval with an explicit Qualification Provider INVALID
still carries a publication proof. Bind that proof before candidate exclusion.
The 058 verifier cannot check this case because it requires a real resolved
qualification and its current time window. Add a narrowly scoped
proof-binding decision under the same ordinary runtime, authorized
Family/Case/Purpose, REPEATABLE READ, immutable version/revision, exact
persisted proof/scope/Reviewer and current Staff predicates. This read checks
only those facts and cannot resolve Qualification or admit a version.
A false, hidden or mismatched proof or Staff binding still denies the full
attempt. Never supply fabricated Qualification data or reinterpret 058's
ambiguous false as candidate-level. Preserve the existing signature and
behavior for resolved decisions. A proof-less explicit Approval INVALID is
already bound to the exact authorized provider request and subject to the
complete local cohort recheck.
