# Slice 24 — Tasks

Frozen Spec d8d582e45442078778c30da0282a821dac87e300; exact Plan/Checklist in same planning commit. All tasks unchecked. No development before T2401 PASS. Path aliases index.ts, projection.ts, repository.ts, admission.ts refer ONLY to apps/server/api/src/ai/dense-retrieval/. Contract/DB tests = tests/ai/dense-retrieval-contract.test.ts and tests/db/dense-retrieval.integration.test.ts. All paths limited to Plan §6; any new need STOP. Each implementation task starts with relevant RED evidence before behavior edits, then GREEN; no changes to Frozen Spec or existing governance. Dependencies sequential unless explicitly independent; no separate parallel implementation.

- [ ] T2401 [REQ:V1-X14; FR-001, FR-015, FR-017, FR-018] Developer Gate and Remote Truth (read-only) [VERIFY:C13,C14,C15; AS-13,AS-14]
  - Plan: §8 rows C13, C14, C15; Checklist same IDs.
  - Prerequisites: None; formal planning and ownership admission required.
  - Allowed paths: None.
  - Required verification/evidence: C13/C14/C15 evidence per Plan §§1, 6, 7: latest exact main CI/governance; spec/plan/checklist/tasks blobs and Audit 1 admission; registry and consuming binding eligibility; exact actual ordered migration inventory, admitted slot, clean/upgrade compatibility and parallel work. Confirm 016/017 current authoritative implementation and audit provenance, 017 published version and exact approval proof lineage with its owner, 019 reproducibility, 020 audited merge and 023 exact independent Audit 2 + merge/post-merge compatible port. Where full-current scratch databases require vector, verify separate CI-only prerequisite and actual clone/role evidence per §7.
  - Completion/STOP: All predicates proven before any edit. Missing evidence, unresolved migration or ownership conflict, or contract drift STOP. No provider key needed.

- [ ] T2402 [REQ:V1-C28,V1-X01; FR-002, FR-003, FR-004, FR-005, FR-013, FR-015, FR-018] Projection identity, schema and forward migration [VERIFY:C01,C02,C03,C10; AS-01,AS-02,AS-03,AS-10]
  - Plan: §8 rows C01, C02, C03, C10; Checklist same IDs.
  - Prerequisites: T2401.
  - Allowed paths: projection.ts, repository.ts, packages/domain/src/dense-retrieval-schema.ts, db/schema/index.ts, admitted db/migrations/042_knowledge_embeddings.sql, contract/DB tests and the eleven exact §6 existing test paths for additive inventory only. `tests/setup/migrations.ts` is allowed solely for the §6 additive RLS inventory adjustment caused by 042. `tests/professional-knowledge-foundation-db.integration.test.ts` is allowed solely for the §6 legacy assertion. Sole consuming change-binding manifest per Plan §6.
  - Required verification/evidence: Prepare consuming FEATURE_IMPLEMENTATION binding after T2401 PASS, exact authorized production paths before editing them, synchronize against actual diff. RED identity/hash/dimension/FK/unique/RLS and clean/upgrade inventory first. Implement deterministic source-bound chunk and one table, role grants/FORCE RLS, GREEN actual PG18. Run `bunx vitest run` with the contract/DB tests, all eleven exact §6 inventory paths and the named 017 legacy file. Prove the reconciled full-current migration list, counts, schema/RLS inventory and actual replay from the proper historical fixtures. Record the absence of `public.knowledge_embeddings` before 042 and the actual catalog and canonical migration provenance afterward per §6. Full-chain fixtures apply the complete current set; milestone counts, checksums, whitelist and all other existing assertions remain intact.
  - Shared RLS inventory evidence: Apply Plan §§6–7 through the preserved shared function and all three existing calls. Preserve the 113-policy base and all 043/050 ledger, named-policy and attribute assertions. Only actual ledger entry `042_knowledge_embeddings.sql` permits the independently expected two-policy delta; prove both exact named policies absent before and present with the reviewed table/command/role/permissive attributes after actual application, including clean/upgrade/replay. No catalog-derived expectation, universal 117 constant, caller bypass or unrelated setup edit.
  - Completion/STOP: One table, no second authority; historical SQL unchanged; exact path admission, migration conflicts and clean/upgrade order resolved, otherwise STOP.

- [ ] T2403 [REQ:V1-C20,V1-C21,V1-C39,V1-C41,V1-C25,V1-C37,V1-X01; FR-003, FR-004, FR-006, FR-007, FR-008, FR-009, FR-012, FR-014] Shared existing eligibility and candidate admission [VERIFY:C02,C04,C05,C08; AS-02,AS-04,AS-05,AS-08]
  - Plan: §8 rows C02, C04, C05, C08; Checklist same IDs.
  - Prerequisites: T2402.
  - Allowed paths: admission.ts, repository.ts (Plan §3 parameterized exact Scene-bound version reference lookup only), professional-knowledge-consumption.ts (narrow owner helper extraction only), contract/DB tests.
  - Required verification/evidence: RED wrong actor/family/case/target/purpose, consent/compliance/safety/unknown, all 017 eligibility negatives and exact Scene/Intervention binding; current snapshot, full admitted relation/coverage; GREEN and existing 017 regression.
  - Completion/STOP: Existing consumption API/behavior unchanged, no duplicate rules, no fabricated production authority; unresolved owner seam STOP.

- [ ] T2404 [REQ:V1-C28,V1-C03,V1-X01,V1-C41; FR-002, FR-003, FR-004, FR-005, FR-012, FR-013, FR-014] Document generation and durable write [VERIFY:C01,C02,C03,C08,C09; AS-01,AS-02,AS-03,AS-08,AS-09]
  - Plan: §8 rows C01, C02, C03, C08, C09; Checklist same IDs.
  - Prerequisites: T2402,T2403.
  - Allowed paths: projection.ts, repository.ts, admission.ts, index.ts, contract/DB tests.
  - Required verification/evidence: RED exact approved source/rights, dense document normalized Port, float32, duplicate/concurrent/conflict, partial batch and drift while embed pending, denied dispatch; GREEN real DB replay/rollback/reconnect/restart and safe errors.
  - Completion/STOP: All vectors tied to exact immutable source/chunks and one compatible config; batch atomic, no stale write; missing real credentials does not block deterministic RED/GREEN.

- [ ] T2405 [REQ:V1-C21,V1-C03,V1-X01; FR-004, FR-005, FR-007, FR-009, FR-010, FR-012, FR-013] Actual dense retrieval [VERIFY:C03,C05,C06,C08; AS-03,AS-05,AS-06,AS-08]
  - Plan: §8 rows C03, C05, C06, C08; Checklist same IDs.
  - Prerequisites: T2402–T2404.
  - Allowed paths: repository.ts, admission.ts, index.ts, contract/DB tests.
  - Required verification/evidence: RED query role/config/hash/dim/missing coverage, pre-query gate; real PG18 admitted MATERIALIZED relation with adversarial closer denied vector, independent L2 oracle, ties, K=20 and empty; GREEN.
  - Completion/STOP: Distance solely over admitted compatible IDs; no post-filter, no global topK, no unauthorized query embed.

- [ ] T2406 [REQ:V1-C24,V1-C27,V1-C41; FR-001, FR-004, FR-006, FR-008, FR-011, FR-012, FR-013, FR-014, FR-016, FR-017] Public reranker composition and release revalidation [VERIFY:C04,C07,C08,C09,C16; AS-04,AS-07,AS-08,AS-09,AS-11,AS-12,AS-13]
  - Plan: §8 rows C04, C07, C08, C09, C16; Checklist same IDs.
  - Prerequisites: T2405.
  - Allowed paths: index.ts, admission.ts, contract/DB tests.
  - Required verification/evidence: RED exact normalized rerank input, complete identity/rank/score, missing/foreign/duplicate/invalid and no-call empty; before-dispatch and after-await drift; GREEN bounded Top 5, safe error, no partial output.
  - Completion/STOP: Use only merged 023 index public port; no adapter/route/fallback; authorization rechecked at final decision.

- [ ] T2407 [REQ:V1-X14,V1-C28,V1-C21; FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011, FR-012, FR-013, FR-014, FR-015, FR-017, FR-018] Mandatory offline and real DB verification/regression [VERIFY:C01,C02,C03,C04,C05,C06,C07,C08,C09,C10,C13,C14; AS-01,AS-02,AS-03,AS-04,AS-05,AS-06,AS-07,AS-08,AS-09,AS-10,AS-13,AS-14]
  - Plan: §8 rows C01, C02, C03, C04, C05, C06, C07, C08, C09, C10, C13, C14; Checklist same IDs.
  - Prerequisites: T2402–T2406.
  - Allowed paths: new contract/DB/architecture tests, corpus fixture and the eleven exact §6 existing test paths for additive inventory only. `tests/setup/migrations.ts` is allowed solely for the §6 additive RLS inventory adjustment caused by 042. `tests/professional-knowledge-foundation-db.integration.test.ts` is allowed solely for the §6 legacy assertion. No production changes outside previous tasks.
  - Required verification/evidence: Complete scope and adversarial interleaving matrix (add targeted RED/GREEN tests only as needed, return to owning task for any actual defect). Prove actual clean/upgrade/restart role/grants/RLS/distance/cleanup, using the full current migration set for full-chain fixtures and preserving historical fixture checkpoints. Run `bunx vitest run` with the contract/DB/architecture tests, all eleven exact §6 inventory paths and the named 017 legacy file. Run bun run verify-all -- --archive, bun run guard:static, node scripts/guard-static.mjs --self-test and bun run typecheck. Inspect exact current-head `DB Migration` and `Integration Tests` output. Verify all eleven shared files and all seven 017 legacy cases ran and passed in G1, with unchanged 017 semantic evidence mappings and successful results for G1b, G7, G9 and G11. Verify the pre-042 historical absence and post-042 catalog and provenance evidence per §6. Record the actual PostgreSQL service restart separately on disposable PG18 at the exact implementation head, with canonical CI covering reconnect, rebuild and replay. Record real scratch clone inheritance and ordinary role checks per §7 with separate CI prerequisite provenance when required.
  - Shared RLS inventory evidence: Recheck Plan §§6–7 and T2402's exact helper contract in all three existing callers, with historical pre-042 absence, actual clean/upgrade presence and replay. Preserve the 113-policy base, all 043/050 assertions and every existing fixture/checksum/RLS/role-isolation/behavior assertion. Derive totals from the actual ledger and independent reviewed expectations; do not accept arbitrary policies, catalog-derived totals, a universal 117 constant or removal/bypass of the shared assertion.
  - Completion/STOP: All mandatory offline/DB mechanics PASS; preserve canonical and 017/019/020/023 existing guards, test assertions and role isolation; any failed or missing required evidence STOP.

- [ ] T2408 [REQ:V1-X11,V1-X14,V1-C27,V1-C41; FR-001, FR-010, FR-011, FR-013, FR-014, FR-016, FR-017] Controlled real provider and integrated C technical verification [VERIFY:C09,C11,C12,C16; AS-09,AS-11,AS-12,AS-13]
  - Plan: §8 rows C09, C11, C12, C16; Checklist same IDs.
  - Prerequisites: T2407; authorized nonpersonal manifest, real PG18, both permitted provider configs/credentials/rights.
  - Allowed paths: tests/ai/dense-retrieval-live.test.ts, tests/fixtures/dense-retrieval-corpus.json, sanitized tests/evidence/dense-retrieval-stage-a.json.
  - Required verification/evidence: Predeclare immutable manifest/oracle before attempt; bunx vitest run tests/ai/dense-retrieval-live.test.ts with existing port-controlled private config and explicit opt-in; actual document/query, persistence/read/L2, exact admitted rerank request/output, Top 5 and independent oracle in single lineage, separately record individual states; no real family input; inspect sanitized evidence.
  - Completion/STOP: Actual lower and full chain PASS only with real proof; missing dependency BLOCKED/NOT_VERIFIED, observed incompatibility FAIL; no fabricated data/route, no full closure.

- [ ] T2409 [REQ:V1-X14,V1-C27; FR-001, FR-013, FR-014, FR-015, FR-016, FR-017, FR-018] Exact subject closeout and Audit 2 handoff [VERIFY:C12,C13,C14,C15,C16; AS-11,AS-12,AS-13,AS-14]
  - Plan: §8 rows C12, C13, C14, C15, C16; Checklist same IDs.
  - Prerequisites: T2407; T2408 PASS or explicitly blocked/unverified/failed with evidence (not positive closeout).
  - Allowed paths: exact consuming .specify/change-bindings/024-dense-only-retrieval-foundation.json; sanitized evidence only; no registry, validators, CI, other specs.
  - Required verification/evidence: node .specify/scripts/validate-governance.mjs; node .specify/scripts/tests/run-governance-tests.mjs; node .specify/scripts/validate-change-governance.mjs --base $BASE --head HEAD; canonical verify-all, exact CI/governance; exact changed paths, frozen blobs, clean tree, evidence hashes and lineage; reconcile main, report all states per Plan §7.
  - Completion/STOP: Independent Audit 2 required later; no merge authorization by developer or implementation-only PASS; Gold/production NOT AUTHORIZED; stop if drift or missing necessary evidence.

## Closure
T2401 is a hard gate before any production/test modification. T2407 mandatory PASS; T2408 required for positive complete C technical closure. If T2408 blocked/unverified, T2409 may produce a truthful bounded implementation-only handoff, never authorize final merge, full technical closure or production. Independent Audit 2 not part of planning and not replaced by CI. Existing task evidence protocol controls marking completion; no task marked complete without required proof. All SC-001–004 mapped via C01–16.

## Owner follow-up — Candidate B interface

- [ ] T2410 [REQ:V1-C20,V1-C21,V1-C24,V1-C25,V1-C27,V1-C28,V1-C37,V1-C41,V1-X01,V1-X14; V1技术设计 §13.2/§13.4/§32.6/§32.13] Provide the owner-controlled same-round interface required by 025 T2504 [VERIFY:tests/ai/dense-retrieval-contract.test.ts tests/db/dense-retrieval.integration.test.ts]
  - Read-only gate first. Verify the exact Section 9 planning Audit 1 and admission, Owner implementation authorization, current main CI and actual merged/audited #274 baseline, unchanged authoritative contracts and applicable current 017/020/023 seams, current canonical migrations and actual production ownership and candidate binding. Reconcile active parallel changes. Scope drift or missing evidence blocks edits.
  - Implement only §9 paths with C17 RED/GREEN. In the real ordinary-runtime PostgreSQL suite establish exact same-transaction full-corpus original text, dense ranking, permitted rerank payload and final release. Require an actual current dictionary binding before 020 query permission/send and verify the same B attempt context at rank, rerank dispatch and release. Verify negative paths before both dispatches and after response, including permission, config/dictionary/cohort drift and deadlines. Run both §9 executable lanes on the same head. Inspect actual canonical execution and separate strict 022-substrate success, including the prepared active dictionary and cleanup. Preserve existing C tests and assertions. No provider authorization follows from this task.
  - Return exact head/diff and concrete verification output for independent Audit 2 and Owner review before merge. Preserve T2401–T2409 historical contract lines and evidence. Any later task closeout binds T2410 only to its own actual planning/implementation/verification provenance and applicable separately admitted post-merge policy.
