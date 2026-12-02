---
description: "Xiaoshuyin requirement-traceable implementation tasks — Slice 28"
---

# Tasks: Slice 28 — TaskModelRegistry Foundation

**Input**: [Spec](./spec.md) blob `3ee4bf07e6039bc0cd81de1eab03204665860340`, [Plan](./plan.md), [Checklist](./checklist.md), approved Authority.  
**Gate**: formal Audit 1 and Planning Freeze, current Main, explicit Owner development authorization and separately merged exact path admission. All seven tasks unchecked; planning is not implementation evidence.

## Phase A — Admission and failing tests

- [ ] T2801 [REQ:V1-C24, V1-C27, V1-X14; V1技术设计 §19/§40; FR-001–010] Confirm actual Implement Gate and exact path admission before writing [VERIFY:tests/evidence/task-model-registry-foundation.json]
  - Precondition: Owner authorization, final planning freeze, compatible latest Main and six checks, separate merged three EXACT production-path ownership, four frozen blobs and actual PR/delta/thread/path recheck. Read only; record real result in T2807 evidence after admission. Stop on missing gate; no live model/Gold required for isolated foundation. No production approval.

- [ ] T2802 [REQ:V1-C20, V1-C21, V1-C24, V1-C25, V1-C27, V1-C28, V1-C37, V1-C39, V1-C41, V1-X01, V1-X11, V1-X14; FR-001–010; AS-01–09; SC-001–005] Write failing contract and boundary tests first [VERIFY:tests/ai/task-model-registry.test.ts tests/architecture/task-model-registry-boundary.test.ts]
  - Depends T2801. Only these two paths. V01–V04: synthetic independent expected results; all seven roles, fields/budget limits/overflow, exact digest and mutation classes, empty/missing/unknown/conflict, bad pin/task Eval/price/terms/region/required capability/purpose/data policy, stale/denied/unavailable evidence, NONE/APPROVED_MODEL_ONLY, fixture versus actual production isolation, metadata safety/immutability/no I/O/wiring. No real values, no external services. Run bunx vitest run tests/ai/task-model-registry.test.ts tests/architecture/task-model-registry-boundary.test.ts; record meaningful RED and later actual GREEN; no test weakening.

## Phase B — Minimal implementation

- [ ] T2803 [REQ:V1-C24, V1-C27, V1-C28, V1-X11; V1技术设计 §14A.4/§19/§37.1; FR-001, FR-002, FR-003, FR-006; AS-01, AS-02, AS-03, AS-06; SC-001, SC-002, SC-004] Implement metadata, budgets and version binding [VERIFY:apps/server/api/src/ai/task-model-registry/contracts.ts tests/ai/task-model-registry.test.ts]
  - Depends T2802 RED. Only contracts.ts and relevant test refinements. Plan A strict exact field/role vocabulary, safe numeric constraints, canonical tuple content binding, immutable refs, no fabricated production values or pin approval. V01 bunx vitest run tests/ai/task-model-registry.test.ts targeted contract/budget/version cases then full once complete; independent digest expected, actual RED/GREEN and outputs recorded.

- [ ] T2804 [REQ:V1-C20, V1-C21, V1-C24, V1-C25, V1-C27, V1-C37, V1-C39, V1-C41, V1-X01, V1-X11; V1技术设计 §19–20/§32.13/§40; FR-001, FR-002, FR-004, FR-005, FR-006, FR-008, FR-009; AS-01, AS-02, AS-04, AS-05, AS-06, AS-08; SC-001, SC-002, SC-004, SC-005] Implement exact lookup and mechanical evidence/constraint comparison [VERIFY:apps/server/api/src/ai/task-model-registry/resolve.ts tests/ai/task-model-registry.test.ts]
  - Depends T2803 and targeted RED. Only resolve.ts and test refinements. Plan B exact active role/version and conflict/refusal; actual pin/role/Eval/capabilities/price/terms/region/purpose/field/policy and applicable RAG evidence current exact comparisons, explicit missing/denied/stale/invalid, no invented approval source. MATCH internal only. V01/V02 bunx vitest run tests/ai/task-model-registry.test.ts named tests including expiry boundaries and independent mutation; actual output. No raw input echo.

- [ ] T2805 [REQ:V1-C24, V1-C25, V1-C27, V1-C41; V1技术设计 §19–20/§37/§40; FR-005, FR-006, FR-007, FR-010; AS-07; SC-003] Implement explicit fallback mechanics [VERIFY:apps/server/api/src/ai/task-model-registry/resolve.ts tests/ai/task-model-registry.test.ts]
  - Depends T2804 and fallback RED; same resolve.ts and tests only. Plan C NONE refuses, exact declared alternate and independent same-role evidence, constraints and budget; reject self/undeclared/cross-role/invalid/stale/denied, no chaining or actual retry. V03 bunx vitest run tests/ai/task-model-registry.test.ts; assert exact alternate provenance, no gate change, actual output.

- [ ] T2806 [REQ:V1-C20, V1-C24, V1-C25, V1-C27, V1-C28, V1-X14; V1技术设计 §14A.4–5/§15/§19/§21–22; FR-001, FR-003, FR-004, FR-006, FR-008, FR-009, FR-010; AS-01, AS-02, AS-03, AS-06, AS-08, AS-09; SC-001, SC-002, SC-004, SC-005] Publish narrow consumer contract and prove production isolation [VERIFY:apps/server/api/src/ai/task-model-registry/index.ts tests/ai/task-model-registry.test.ts tests/architecture/task-model-registry-boundary.test.ts]
  - Depends T2803–05 and public boundary RED. Only index.ts and test refinements; no app wiring. Production empty immutable, no injected source, test flag/env or raw evidence; extra-key/cast attacks cannot yield success; internal fixture MATCH cannot become ELIGIBLE. Consumer shape, readonly, safe failure, no provider/SDK/DB/domain/fixture imports/wiring; AST plus runtime checks. V04 bunx vitest run tests/ai/task-model-registry.test.ts tests/architecture/task-model-registry-boundary.test.ts, zero skipped target cases; actual result. No real route registration even if upstream later changes.

## Phase C/D — Regression, governance and Audit 2 handoff

- [ ] T2807 [REQ:V1-C20, V1-C21, V1-C24, V1-C25, V1-C27, V1-C28, V1-C37, V1-C39, V1-C41, V1-X01, V1-X11, V1-X14; FR-001–010; AS-01–09; SC-001–005] Verify full candidate, converge and prepare independent Audit 2 [VERIFY:tests/evidence/task-model-registry-foundation.json .specify/change-bindings/028-task-model-registry-foundation.json tests/ai/task-model-registry.test.ts tests/architecture/task-model-registry-boundary.test.ts]
  - Depends T2801–06 actual execution. Only evidence JSON and exact schemaVersion 2 FEATURE_IMPLEMENTATION manifest for three admitted production paths; prepare manifest after T2801 before first production delta, validate here. V01–V06 commands as Plan: bun run typecheck; bun run guard:static; both new suites; existing embedding/reranker/dense contract and architecture tests; node .specify/scripts/validate-governance.mjs; node .specify/scripts/validate-change-governance.mjs --base <actual-main> --head HEAD; exact final six hosted CI and canonical verify-all execution evidence. Record actual commands, exit/output, source candidate commit, test blobs, base, PR/run IDs, no raw payload/secrets. Evidence committed after source; rerun final candidate targets/CI and externally bind final head (no self-reference). Re-read Authority and frozen artifacts, exact diff/ownership/threads, converge all FR/AS/SC. Production V07 BLOCKED/NOT VERIFIED separately. Independent Audit 2 on exact candidate by new AI; Owner alone merges. After merge use current governed task evidence/provenance with actual merged implementation PR/head, changed artifact paths and VERIFY binding, separate admission where required. No generic green or planning evidence, all tasks remain unchecked until lawful closeout.

## Coverage / execution order

| Requirement | Tasks | Verification | Scenarios / criteria |
|---|---|---|---|
| FR-001 | T2802/03/04/06/07 | V01/04/06 | AS-01, AS-02; SC-001, SC-002 |
| FR-002 | T2802/03/04/07 | V01/02/06 | AS-01, AS-02; SC-001, SC-002 |
| FR-003 | T2802/03/06/07 | V01/04/06 | AS-03; SC-001, SC-004 |
| FR-004 | T2802/04/06/07 | V02/04/06; V07 future | AS-04, AS-08; SC-002, SC-005 |
| FR-005 | T2802/04/05/07 | V02/03/06; V07 future | AS-05, AS-07; SC-002, SC-003 |
| FR-006 | T2802/03/04/05/06/07 | V01/02/03/04/06 | AS-01, AS-06; SC-002, SC-004 |
| FR-007 | T2802/05/07 | V03/06; V07 future | AS-07; SC-003 |
| FR-008 | T2802/04/06/07 | V02/04/06 | AS-02, AS-04, AS-06, AS-09; SC-002, SC-004, SC-005 |
| FR-009 | T2802/04/06/07 | V02/04/06; V07 future | AS-08; SC-002, SC-005 |
| FR-010 | T2802/05/06/07 | V03/04/05/06 | AS-03, AS-05, AS-07, AS-09; SC-004, SC-005 |

Single dependency group T2801 → T2802 → T2803 → T2804 → T2805 → T2806 → T2807. Manifest prepared before first production delta after admission. No parallel competing writes; exact paths in Plan; no unauthorized path or expansion.

## Completion Contract
Real RED/GREEN, expected/actual, exact candidate provenance, real tests/governance/CI, no test weakening, independent Audit 2 and separate Owner merge, then controlled task evidence. Unexecuted/blocked stays unverified. All tasks intentionally unchecked.
