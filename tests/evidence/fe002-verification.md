# FE002 bounded implementation verification

Date: 2026-11-29. This file records observed execution, not a production approval.

## T001 — prerequisite and planning review

Repository: `pyxm1618/xiaoshuyin`. Original main: `2c07764a30e0ed428ee8fd3d8c88a1c825c95cd9`.

- Planning/ownership [PR #176](https://github.com/pyxm1618/xiaoshuyin/pull/176) reviewed head: `c34a88b252d8153fa97d0c282fbc1f984bfc1790`.
- Independent Plan/Audit1 verdict: **READY FOR IMPLEMENTATION within the explicitly bounded partial scope**, no blocking findings. The reviewer independently confirmed full tree `aa6d07dd2960d8e20882bfbdf54e0e487fa42910`, the four Authority documents' relevant constraints and all eleven exact implementation ownership paths.
- Its one implementation note was to intercept network in both production-composition tests and use the real invitation regression filenames. Both are reflected in this implementation.
- All six required checks passed on that head: [CI](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46226106662), [Spec Governance](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46226106621).
- Normal protected merge: `ecb1069a5b73dbaebed29bfe4e4512a40ddab2bf`. No bypass or human-approval substitute. Implementation begins from this separately merged prerequisite.

## Actual local execution environment

Node.js 26.13.0, Bun 1.4.4, existing frozen lockfile. PostgreSQL 18.6 and pgvector 0.8.7 binaries extracted from the repository's pinned image `pgvector/pgvector:0.8.7-pg18-trixie@sha256:5895949dfcdf308eb0cd31c950c93c14895c77f33fbedfecf1fa511ab1d4bcd2`, with image index, manifest and layer checksums verified. This is **local extracted-binary execution**, not Docker or GitHub CI. Some compatible host Debian 13 libraries are used. All 43 migrations applied; application and migrator roles have NOSUPERUSER/NOBYPASSRLS and the application has no public-schema CREATE privilege. No production credentials or live WeChat request are used.

The local tests below ran on the implementation working tree before its commit. The original precommit record did not predeclare final exact-head PR checks or independent review. Their subsequently observed results and actual merge are recorded separately in the post-merge section below.

## T002 — WeChat adapter / composition

Observed test-first failures: old production factory did not construct a real provider; incomplete adapter failed bounded/error cases; old production runtime assertions expected the unavailable stub. Tests then passed after the scoped implementation and deterministic fetch interception.

Command:

```sh
bunx vitest run tests/domain/wechat-provider.test.ts tests/integration/runtime-env.test.ts tests/integration/production-readiness-e-startup.test.ts tests/integration/auth.test.ts tests/integration/identity-binding-bootstrap-route.test.ts tests/integration/identity-binding-error-envelope.test.ts
```

Observed: **6 files / 90 tests passed**, exit 0. The adapter contributes 61 cases. Evidence covers fixed endpoint/query, validated success, code rejection, unknown/nonzero errors, redirects, malformed/oversized/invalid UTF-8 bodies, end-to-end deadlines including stalled bodies/cancellation, no retry, production real composition, no identity/session writes on failure, generic HTTP/log output and unchanged ordinary/invited identity boundaries.

## T003 / T004 — entry, notices and bounded recovery

Observed RED: notice extension had 2 expected failures; anonymous entry/notices returned 401; recovery lacked its required scope wrapper and database fault injection returned a false 200. Existing notice text/body hash was pinned before implementation.

Command:

```sh
bunx vitest run tests/domain/notices.test.ts tests/integration/fe002-entry-and-recovery.test.ts tests/integration/consent-read.test.ts tests/integration/current-family-determinism.test.ts tests/integration/consent-validity.test.ts
```

Observed GREEN: **5 files / 41 tests passed**, exit 0. The new integration file contributes 16 cases. They cover anonymous exact GETs, protected history/command methods, unchanged liveness, no-family and explicitly incomplete empty results, fresh-session identity reuse, current grant/revocation, superseded pointer/version mismatch, former/current guardian, cross-family isolation, malformed evidence/notice/policy and wrong-subject revocation, no child values, repeated-read zero business writes and redacted infrastructure 500. Existing current-family tests preserve ambiguous-family 409 behavior.

During fixture construction, four attempted historical updates were rejected by existing `CONSENT_RECORD_IMMUTABLE` / `CONSENT_BINDING_IS_IMMUTABLE` protections. Fixtures were corrected to append explicit legacy/fault rows; no database constraint, trigger or production logic was weakened. The final 41-test run is the passing result.

Preserved v1 hashes:

| Text | SHA-256 |
|---|---|
| Notice body | `2f8bf14402d5a32ba9e399477567fe763a859a64af416fa68c7784485e2246bf` |
| Acceptance statement | `86a9679a0d9f135ddf3d2485fab6906c0f7d5450d177d324d216024bc1cc3bdb` |
| Revocation statement | `a90cc7d28c17c55b8c1b82bd82c53477e7109f312f05b9416db503d642feffe4` |

## T005 — contracts and convergence

- `bun run openapi:generate`: exit 0; 55 paths; generated JSON/TypeScript produced normally.
- `bun run openapi:check`: **PASS**, semantic equivalence with frozen contracts.
- `bun run typecheck`: **PASS** for root and all workspaces.
- `bun run guard:static`: **PASS**, zero violations.
- `bunx vitest run tests/domain tests/scenes/digital-use`: **100 files / 1015 tests passed**, exit 0.
- `git diff --check`: exit 0.
- At original precommit recording time, final implementation-head governance, full required GitHub CI and independent Audit2 were pending. Their subsequently observed results below belong to the exact remote Head, not this precommit local execution.

### CI-discovered contract inventory correction

Initial implementation head `2ab8555413146b4cc3989bd37ae0fc30fde1e81b` received independent code Audit2 PASS with 131 fresh regression tests, but [its CI run](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46227443628) correctly blocked merge. The canonical full suite reported **411 files passed / 1 failed / 3 skipped; 3510 tests passed / 3 failed / 18 skipped**. All three actual failures were `tests/integration/openapi.test.ts`: its finite schema, operation and endpoint inventories had not yet included the two new frozen response models and one new GET. The frozen/generated semantic checker itself passed. No production failure was inferred away, and the failed run is not a completion result.

The same three failures were reproduced locally before correction (`bunx vitest run tests/integration/openapi.test.ts`: 3 failed / 4 passed). The correction adds only `ConsentAdministrationRecovery`, `ServiceEntryResponse` and `GET /api/v1/service-entry` / its exact path to the respective existing inventories; strict equality and unplanned-endpoint rejection remain unchanged. Local rerun: **1 file / 7 tests passed**, exit 0. Production code, generated artifacts, Authority and governance checkers are unchanged by this correction. Plan/T005 now explicitly require the inventory integration test. The amended remote Head must obtain a bounded independent recheck and fresh required CI before merge.

## T006 — handoff and external boundaries

The complete contract handoff is `specs/fe002-upstream-integration-readiness/evidence.md`. It distinguishes G01 server implementation from live verification, G02 unavailable facts from opening/entry authorization, G03 exact historical delivery from new legal content, and G04 consent administration from a complete child roster/profile read. No frontend repository files or Authority documents were changed.

T007 remains **NOT VERIFIED**: fresh wx.login/code2session with existing mini-program and device.

T008 remains **BLOCKED**: actual approved opening/entry-authorization scope and current under-14/non-guardian profile visibility decisions. Empty or unavailable results must never be treated as permission or as evidence that no child exists.

## Post-merge T001–T006 completion evidence

Recorded after the actual implementation merge on 2026-11-29. The earlier local runs and initial failed CI remain historical evidence; they are not substituted for this final exact-head verification.

| Provenance | Observed value |
|---|---|
| Implementation PR | [#180](https://github.com/pyxm1618/xiaoshuyin/pull/180), merged |
| Final implementation Head | `438d2ac02770a4858d852aac7f1225f865a06f28` |
| Final implementation tree | `bbee3359263d00b2156b1d0b6804c90c5dcc5ea7` |
| Implementation merge | `3609b66d1c91e9ad677d098c43f6d14fe715191a` |
| GitHub merged_at | `2026-11-29T05:27:44Z` (13:27:44 Asia/Shanghai) |
| Implementation delta | 27 files, including 11 exact registered production paths; no Authority changes |
| CI workflow | [46228269700](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46228269700), `pull_request`, exact final Head, completed / success |
| Spec Governance workflow | [46228269624](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46228269624), `pull_request`, exact final Head, completed / success |

Required checks **Contract, Static Checks, DB Migration, Unit Tests, Integration Tests, Spec Governance** all succeeded on the same final Head. [Integration job 141238261763](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46228269700/job/141238261763) recorded:

```text
[G1 全量测试套件] Test Files  412 passed | 3 skipped (415)
[G1 全量测试套件] Tests       3513 passed | 18 skipped (3531)
[G1 全量测试套件] 结果: PASS
[G1b Slice 17 Semantic Evidence Gate] 结果: PASS
[G2 静态守卫] 结果: PASS
[G3 typecheck（base 工程）] 结果: PASS
[G4 typecheck（api 工程）] 结果: PASS
[G5 OpenAPI 生成] 结果: PASS
[G6 OpenAPI 漂移检查] 结果: PASS
[G7 DB 结构证据] 结果: PASS
[G8 FR/SC 覆盖审计] 结果: PASS
[G9 Slice 19 pgvector targeted tests] 结果: PASS
[G10 static guard self-test] 结果: PASS
[G11 real pgvector readiness probe] 结果: PASS
Full regression command: PASS
verify-all: PASS
```

The 18 skipped tests retain their existing environment/opt-in conditions; this record does not claim that skipped tests or live provider/device checks executed. The required DB Migration job separately passed its disposable-database gates. Existing unrelated externally blocked acceptance is not promoted to completion by this run.

Independent verification:

- Plan/Audit1 reviewed planning Head `c34a88b252d8153fa97d0c282fbc1f984bfc1790`: PASS for the bounded scope, before implementation. Archive: `specs/fe002-upstream-integration-readiness/audit1.md`.
- Initial full Audit2 reviewed implementation Head `2ab8555413146b4cc3989bd37ae0fc30fde1e81b`: PASS, no code blockers, with **11 files / 131 independently rerun tests** and type/static/governance/frozen-generated checks. Its then-pending CI subsequently found the finite-inventory omission described above. Archive: `specs/fe002-upstream-integration-readiness/audit2.md`.
- Final bounded Audit2 recheck independently confirmed Head `438d2ac02770a4858d852aac7f1225f865a06f28`, parent and tree, reviewed all four correction files, proved production/frozen/generated/Authority/governance bytes unchanged, and reran **1 file / 7 tests**, exact-diff governance and diff checks: PASS, no code blockers. Archive: `specs/fe002-upstream-integration-readiness/audit2-final-recheck.md`.
- The final recheck's remaining condition was successful required CI on that same Head. Both successful PR workflows above fulfilled it before the normal protected merge. No code changed after the final recheck.

The schemaVersion 3 `FEATURE_IMPLEMENTATION` manifest `.specify/task-evidence/fe002-upstream-integration-readiness.json` binds T001–T006 to this real merged PR, exact Head and merge, its actual changed artifacts, concrete verification paths and the current REQ/VERIFY contracts. It references the successful implementation PR workflows, not a push workflow or a future closeout result. T007/T008 remain unchecked; real WeChat acceptance, full G02/G04, frontend implementation, deployment and whole-product readiness are not claimed.
