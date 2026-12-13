---
description: "Slice 38 own prior A2001 source choice"
---

# Tasks: Slice 38 — 本人重登选取原案 A2001 首答

**Input** [spec.md](spec.md)、[plan.md](plan.md)、[Analyze](analysis.md)。Mode A，Audit 1 与 Planning Freeze 后等 Owner 开发授权。编号接首组 T3801–06 和 092 的 T3807–11。

## Phase A — Failing Tests / Contract Evidence

- [ ] T3812 [REQ:U18] [REQ:V1-C20] [REQ:V1-C21] [REQ:V1-C27] [REQ:V1-C31] 沿 `tests/integration/data-requests.test.ts` 的 #399 真实 HTTP fixture 增验新会话、同秒分页、权利分支和零副作用。在本目录 `contracts/self-a2001-source-choice-api.openapi.yaml` 按 Plan 投影精确新合同。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/data-requests.test.ts tests/architecture/data-requests-boundary.test.ts，观察新路径预期红]

## Phase B — Minimal Implementation

- [ ] T3813 [REQ:U18] [REQ:V1-C03] [REQ:V1-C20] [REQ:V1-C21] [REQ:V1-C27] [REQ:V1-C31] 在现有 038 service/domain 和统一 authorize 内实现专用读资格、原 Case 守卫、080 真实历史及最小 UTC 秒聚组。在 `routes/me.ts` 只接新增分支，保留旧两路和原 089 申请。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/data-requests.test.ts tests/db/data-requests.test.ts tests/architecture/data-requests-boundary.test.ts，AS1–4 按实际 TCP/PG18 核对]
- [ ] T3814 [REQ:U18] [REQ:V1-C21] [REQ:V1-C29] [REQ:V1-C31] 生成 Zod 同源的两份 OpenAPI 产物。完善精确 getMe 新旧合同比较和 G1 实际用例库存，与 092 的详情、Staff 及共享生成件保持边界。 [VERIFY:bun run openapi:generate + bun run openapi:check + bunx vitest run --allowOnly=false tests/integration/openapi.test.ts tests/integration/data-requests.test.ts，确证旧两分支及新严格 DTO]

## Phase C — Integration / Boundary Verification

- [ ] T3815 [REQ:U18] [REQ:V1-C03] [REQ:V1-C21] [REQ:V1-C27] [REQ:V1-C28] [REQ:V1-C31] 收集 AS1–4 的真实前后对账，确保只凭原案完成明确选择、发生失权后不能新申、历史链接不依赖当前访次、全组消歧且读取无写入。核对候选 change-binding 和现行路径，记录实际运行阶段。 [VERIFY:bun run typecheck + bun run guard:static + bun run verify-all + node .specify/scripts/validate-governance.mjs + exact CI and G1，按 Head/Base/实际测试提交与 Tree 交新独立 Audit 2]

## Dependencies & Execution Order

T3812 → T3813 → T3814 → T3815。实际 080/089 已在 Main。与 092 共享写入合流时，保留各自可用的准入和验证证据。

## Completion Contract

以真实 080 来源、正常角色、跨会话、当前权利、原 POST 和 DB 对账验证技术交付。任务登记与正式开放沿原流程。
