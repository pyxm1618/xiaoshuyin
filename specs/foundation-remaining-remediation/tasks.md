# Tasks: Foundation Remaining Remediation

**Status**: **IMPLEMENTATION MERGED / INDEPENDENT AUDIT COMPLETE / TASK TRUTH RECONCILED**  
**Evidence**: `.specify/task-evidence/foundation-remaining-remediation.json`

- [x] T001 Converge guardian Consent current-head revoke and chain concurrency. [REQ:V1-C39,V1-X06] [VERIFY:real PostgreSQL stale/supersede/race/rollback tests Verification files: tests/integration/consent-revoke.test.ts]
- [x] T002 Make Consent grant/revoke audit atomic with authoritative mutation. [REQ:V1-C39,V1-X06] [VERIFY:integration audit + rollback tests Verification files: tests/integration/consent-grant.test.ts tests/integration/consent-revoke.test.ts]
- [x] T003 Reuse the race-safe Account owner for concurrent first login. [REQ:V1-C44,V1-X06] [VERIFY:concurrent HTTP integration test Verification files: tests/integration/auth.test.ts]
- [x] T004 Fail closed on missing/conflicting Integrated Triage priority truth. [REQ:V1-D02,V1-X05] [VERIFY:routing truth-table tests Verification files: tests/scenes/digital-use/integrated-triage.test.ts tests/scenes/digital-use/routing.test.ts]
- [x] T005 Converge NOT_APPLICABLE unknown-like semantics across Evidence projections. [REQ:V1-X05,V1-X09] [VERIFY:Evidence/Problem Formulation/routing tests Verification files: tests/domain/digital-use-assessment-evidence-semantics.test.ts tests/domain/digital-use-problem-formulation-handoff.test.ts tests/scenes/digital-use/routing.test.ts]
- [x] T006 Converge WAITING ordinary-progression authority in Common Core consumers. [REQ:V1-X09] [VERIFY:Common Core DB guard + Problem Formulation domain regression Verification files: tests/db/safety-guard.test.ts tests/domain/problem-formulations-state.test.ts]
- [x] T007 Verify Evidence invalidation/review lifecycle re-reads authoritative current Evidence. [REQ:V1-X05,V1-X06] [VERIFY:PostgreSQL review-state integration counterfactual Verification files: tests/integration/problem-formulation-review-state-authority.test.ts]
- [x] T008 Bind governance directly to the four authoritative Docs without runtime Markdown parsing. [REQ:V1-X09] [VERIFY:governance drift self-test Verification files: .specify/scripts/tests/run-governance-tests.mjs]
- [x] T009 Complete reproducibility and evidence-based HTTP hardening assessment. [REQ:V1-X09] [VERIFY:exact PR CI and dependency/config evidence Verification files: .github/workflows/ci.yml tests/integration/http-security-boundary.test.ts]
- [x] T010 Run final exact-head gates and prepare the independent-audit PR report. [REQ:V1-X06,V1-X09] [VERIFY:CI + Spec Governance exact final head Verification files: .github/workflows/ci.yml .specify/scripts/tests/run-governance-tests.mjs]
