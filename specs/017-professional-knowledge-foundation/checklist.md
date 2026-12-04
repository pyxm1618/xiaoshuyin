# Slice 17 — Phase 3 Entry Closure Checklist

## Additive Phase 5 protected-use planning checklist

- [x] PKU-01–04 distinguish existing internal lifecycle/witness from independent qualification and professional approval.
- [x] New RC-only protected entry is additive; old RR/no-Staff-lock consumers and their historical acceptance are not silently rewritten.
- [x] New locks are NOWAIT/try; the plan covers existing row-mutating paths and the actor/version/reviewer cycle without expanding household writes.
- [ ] Exact changed-artifact Audit 1 / Planning Freeze and Owner development authorization.
- [ ] Separate Owner-merged 072 exact ownership, required CI and post-merge verification.
- [ ] Actual authenticated app-role SQL/RLS and mutation/expiry/crash acceptance; the isolated administrator probe is not this evidence.

Status vocabulary: PASS / OPEN / N/A.

Implementation evidence provenance:
- Implementation-level `PASS` entries below are historical implementation / DB / integration evidence bound to PR #58 exact Head `189f692f769389777b32fb024c61bb9ddede6fa8`; PR #80 does not contain or re-prove those implementation artifacts.
- PR #80 is governance-only; its scope is the candidate repository-level implementation-ownership registration plus the authoritative Slice 17 spec prerequisite. Until #80 is merged, this checklist does not claim that ownership is authoritative on `main`.
- After #80 is merged into `main`, PR #58 must itself rerun/revalidate its final exact-head CI, Spec Governance, final head-drift read-back, and merge-readiness gates.

| Gate | Status | Evidence contract |
|---|---|---|
| Current-main reconciliation | PASS | latest Phase 2 main is merge base; behind=0 |
| Historical finding ledger reconstructed | PASS | audit/remediation history + current executable evidence |
| Lifecycle/review/validity separated | PASS | domain + DB constraints/tests |
| Direct PUBLISHED/CURRENT/VALID INSERT physically blocked | PASS | migration 027 + real app-role adversarial test |
| Reviewer Staff revoke/disable/expiry race closed | PASS | Phase 2 authority integration tests |
| Exact approval semantic binding | PASS | Phase 2 authority tests |
| INVALID vs UNAVAILABLE preserved | PASS | durable denial receipt tests |
| Family consumption boundary | PASS | consumption + RLS tests |
| RLS / grants least privilege | PASS | DB/RLS tests |
| Idempotency / concurrency / audit | PASS | reliability/mutation/audit suites |
| Migration identity uses complete filename + checksum | PASS | current runner implementation |
| Duplicate 026 numeric prefix is a real identity collision | N/A | complete filenames are distinct identities |
| Current specs/017 formalization present | PASS | spec/plan/tasks/checklist |
| Exactly one change-binding manifest present | PASS | .specify/change-bindings/017-professional-knowledge-foundation.json |
| Repository implementation ownership authorizes Slice 17 | OPEN | must be landed separately by governance-only registry change |
| Exact-head CI | OPEN | rerun after final remediation |
| Spec Governance | OPEN | blocked until repository ownership prerequisite is authoritative |
| Final head drift | OPEN | final remote read-back |
| Merge | N/A | explicitly prohibited in this task |

## Bounded consumption authority admission

| Gate | Status | Evidence contract |
|---|---|---|
| Planning scope | OPEN | Independent bounded review of T1703/T1704/T1706 extension and Slice 24 Plan §§2–3 alignment |
| Path ownership | OPEN | Separate Owner merge granting only migration 058 to Slice 17 |
| Local snapshot and external time | OPEN | Current same-snapshot rebind, no Provider network wait in the rebind transaction, cohort expiry fence, fresh release and revocation cases |
| Interface and authority | OPEN | Exact proof and Reviewer linkage, ordinary runtime identity, non-enumerating denial, Provider outage, no generic Staff reads or authority writes |
| Release protection | OPEN | Existing ADMIN, A / D1 and idempotency regressions plus PG18 migration and governance evidence |

### B-02 bounded scope

- [x] T1703/T1704/T1706 and 024 C05 trace to the existing owner and require explicit Provider INVALID for candidate-level exclusion.
- [x] The plan retains fail-closed handling for unavailable authority, proof mismatch, combined database denial and full-cohort drift.
- [ ] Independent exact-head audit and Owner merge evidence.

### Bounded authority decision admission

- [ ] Exact forward path admitted by Owner before production implementation.
- [ ] Normal ADMIN context and published evidence gate, exact two Staff locks and no RLS expansion.
- [ ] Earliest expiry and clock proven with ordinary runtime in PostgreSQL 18.
- [ ] Independent exact-head and post-merge evidence for Slice 24 B-01/M-01.
- [ ] B-02 qualifies explicit Qualification INVALID as exclusion only after independent publication-proof and current Staff binding checks.
