# Tasks: FE-002 upstream integration readiness

**Input**: `spec.md`, `plan.md`, four unchanged Authority Docs.  
**Execution environment**: planning/review/PR metadata can use GitHub-only; implementation and verification require local Node 26.13.0, Bun 1.4.4 and PostgreSQL 18. Real platform verification additionally requires the existing mini-program and securely supplied live configuration.

## Phase A — Planning and ownership

- [x] T001 [REQ:U01,U02,U03,Technical §9] Independently review spec/plan/checklist; register only the plan's exact production paths in a separate ownership prerequisite. [VERIFY:node .specify/scripts/validate-governance.mjs; node .specify/scripts/validate-change-governance.mjs --base origin/main --head HEAD; independent exact-head planning audit and prerequisite required CI; tests/evidence/fe002-verification.md]

## Phase B — Implementation

- [x] T002 [REQ:U01,V1-X02,V1-C44] Implement/test real WeChat adapter and production composition without altering existing identity semantics. [VERIFY:bunx vitest run tests/domain/wechat-provider.test.ts tests/integration/runtime-env.test.ts tests/integration/auth.test.ts; red-green and regression evidence in evidence.md]
- [x] T003 [REQ:U01,U02,V1-C38,V1-C39] Deliver versioned unavailable service-entry facts and existing exact guardian notice/statement text. [VERIFY:bunx vitest run tests/domain/notices.test.ts tests/integration/fe002-entry-and-recovery.test.ts; immutable notice/hash and public-route tests]
- [x] T004 [REQ:U02,U03,V1-C29,V1-C39] Derive current-guardian-only consent-administration recovery in the existing consent read transaction. [VERIFY:bunx vitest run tests/integration/fe002-entry-and-recovery.test.ts tests/integration/consent-read.test.ts tests/integration/current-family-determinism.test.ts; no-write/currentness/isolation evidence]

## Phase C — Convergence

- [x] T005 [REQ:Technical §28.1/§28.11,V1-X02] Converge frozen YAML, Zod, generator and generated artifacts; run required regression and independent exact-head implementation review. [VERIFY:bunx vitest run tests/integration/openapi.test.ts; bun run openapi:check; bun run typecheck; bun run guard:static; required six GitHub CI checks; independent exact-head audit; tests/evidence/fe002-verification.md]
- [x] T006 [REQ:U01,U02,U03,V1-X02,Technical §40] Produce evidence and frontend handoff distinguishing implementation, external authority and real-platform readiness. [VERIFY:Review evidence.md against actual command outputs, PR heads and unresolved dependency list; no unsupported completion claim; tests/evidence/fe002-verification.md]

## External / blocked acceptance

- [ ] T007 [REQ:V1-X02,Technical §40] Verify fresh wx.login/code2session with the existing mini-program on approved environment/device. [VERIFY:Real-platform evidence binding environment, backend commit and observed result; no secret output; NOT VERIFIED until executed]
- [ ] T008 [REQ:U02,U03,V1-C39/V1-C41,Technical §9] Obtain approved opening/entry authorization scope and the explicit child-profile visibility/processing-scope decisions before implementing full G02/G04. [VERIFY:Reviewed authoritative decision/artifact with exact scope/version; current state BLOCKED]

## Completion Contract

Unchecked tasks are not claimed complete. Task checkboxes may only close with the repository's merged-PR/exact-head evidence contract; an implementation report alone does not establish that provenance. G01–G04 full product readiness remains blocked while T007/T008 lack evidence. No fake completion, implicit permissions or external approval.

## Merged implementation evidence

T001–T006 are closed by `.specify/task-evidence/fe002-upstream-integration-readiness.json`, referencing merged implementation [PR #180](https://github.com/pyxm1618/xiaoshuyin/pull/180), final reviewed Head `438d2ac02770a4858d852aac7f1225f865a06f28`, actual merge `3609b66d1c91e9ad677d098c43f6d14fe715191a`, and successful exact-head PR workflows CI `46228269700` / Spec Governance `46228269624`. This is a post-merge record, not a self-referential implementation claim. See `tests/evidence/fe002-verification.md` for the observed results and unchanged external boundaries.
