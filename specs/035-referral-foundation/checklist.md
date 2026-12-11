# Requirements Quality Checklist — Slice 35 Referral Foundation

**Feature**: `specs/035-referral-foundation/spec.md` (frozen SHA `89218b3f4fe29f83db3895e6b77133828ab20583`)
**Created**: 2026-12-09
**Status**: planning candidate review; `[x]` denotes draft content reviewed, not final Audit 1, implementation or CI success. Unchecked gates remain open. Do not change the frozen Spec.

## Traceability

- [x] CHK001 Every requirement maps to an approved upstream ID or technical-design section. Plan traceability inherits four exact Authority blobs; tasks carry upstream REQ and FR coverage rows.
- [x] CHK002 No requirement creates a second product/architecture source of truth. Existing C3/authorize/Consent/Compliance/Evidence and Case lifecycle remain authoritative.
- [x] CHK003 Every acceptance scenario names the relevant upstream requirement. All eleven AS retained in frozen Spec and mapped to executable planned evidence in tasks.

## Scope

- [x] CHK004 In Scope, Out of Scope, and Non-Goals are explicit. Independent aggregate, two minimum tables, exact commands/routes, bounded consumer only.
- [x] CHK005 No V2–V5 capability has been pulled into V1 without approval. No CRM, notification, professional platform or expanded capabilities.
- [x] CHK006 No unrelated refactor or “future-proofing” is required for acceptance. Six exact proposed new product paths, ten finite shared paths; no consumer-owner modification.

## Product Fidelity

- [x] CHK007 Canonical A/010xx semantics are preserved where applicable. No node, plan, review or Case workflow edits.
- [x] CHK008 UNKNOWN, refusal, failure, stale, and conflict states are represented truthfully. Missing source/permission/authority does not change Referral status; historic facts separate from current eligibility; any-stage refusal retained.
- [x] CHK009 User-visible success cannot be reached through a shortcut absent from approved flow. Actual attempt vs real handoff vs proven failed compliant attempt; no link/click/queue/notification success; no auto-close or recovery.

## Architecture and Boundaries

- [x] CHK010 Frozen V1 technology choices and explicit exclusions are respected. Existing Bun/Node/Fastify/Zod/Drizzle/PG18/Vitest and OpenAPI only.
- [x] CHK011 Deterministic business gates are not delegated to free-form AI. Source-driven verification, closed graph, server-side checks.
- [x] CHK012 Authorization, Consent, RLS, Safety, Compliance, privacy, and provenance impacts are explicit in candidate plan. No new business Consent purpose or Staff capability, no fake approval; staff scope only, live authorization and protected recording/release boundary.

## Verification

- [x] CHK013 Every acceptance item has a concrete proposed verification path. 13 FR / 11 AS / 5 SC coverage rows; named actual test files, commands, expected observable outcomes and separate real external evidence. Formal execution evidence not produced in planning.
- [x] CHK014 Tasks can be completed without weakening tests, fixtures, snapshots, or eval expectations. Real authenticated HTTP, non-owner FORCE RLS, existing C3 grants, isolated persisted test-only data; both positive and negative required, no weakening.
- [x] CHK015 Required real-platform / staging / migration / eval evidence is identified where unit tests are insufficient. Actual PG18 migration/role/concurrency/failure and G1; external operating evidence and consumer E2E separate; no model/Eval added.

## Review Decision

- [ ] CHK016 No unresolved `NEEDS UPSTREAM DECISION` blocker remains. No substantive Authority amendment currently identified, but exact source/permission scope, technical context/error details, candidate governance/ownership and baseline revalidation remain necessary before final audit. Missing actual external resource/personnel/event is a bounded admission dependency, not automatic product ambiguity.
- [ ] CHK017 The slice is small enough to implement and review independently. Candidate ordered mechanism groups are bounded and independent of actual operation; exact write-set/ownership, shared-path coordination and qualified Main/final CI remain unclosed formal gates.

Final decision: candidate review recorded; AUDIT 1 FINAL PASS and PLANNING FREEZE PASS NOT ISSUED. No merge, no implementation, no development authorization.

## R-01 · 有限要求质量审查

本段审查 035 R-01 补冻结 Spec `5c71804eb5472ee875e8cdb733f11ac44c6f1fb0` 及 Plan/Tasks 的追加段。下列勾选为规划可验证性审查。

- [x] R01-CHK01 四份 Authority 的 Blob 已对照原冻结并与基线 snapshot 一致。U19、V1-C21/C26/C28/C34/C35 及 §6.6、§28.10–28.11 支撑确切的同案用途、阶段与最小内部读取。
- [x] R01-CHK02 单一 GET 与现有七路分工明确。权限、记录披露、请求字段及错误均可由各自的已定合同验证。
- [x] R01-CHK03 已定位 079 的 FORCE RLS、同案 Staff SELECT、无家庭上下文及 C3 锁序。当前性、拒绝遮蔽及同事务释放都有实测验收要求。
- [x] R01-CHK04 现行 Referral 行支持四字段的严格响应。状态和系统写入时间仅辅助核对，已核实关联场景和冷启动待核对各有验收。
- [x] R01-CHK05 行版本、前态、409 后重读、证据源不可用与原写端合规验证保留可区分结果。真实资源、人员和发生证据沿用 T3518/T3519。
- [x] R01-CHK06 实际写集列出四条独占和五条共享 EXACT 路径，含两个生成件。基线 registry 支持同一 Mode A PR。
- [x] R01-CHK07 四条要求和五项增量验收均映射到可执行任务及具体验证。规划审查签发、开发授权、实际验收和合并各以 #419 对应证据成立。
