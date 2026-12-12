---
description: "Slice 38 assigned staff scope review claim"
---

# Tasks: Slice 38 — 办理人接手范围核对

**Input** [spec.md](spec.md)、[plan.md](plan.md)、[首组](../plan.md)；唯一准入为 092，等待生效及 Owner 开发授权。使用已实际安装的合入版 089 做本组验收。

## Phase A — Failing Tests / Contract Evidence

- [ ] T3807 [REQ:U18] [REQ:V1-C21] [REQ:V1-C28] [REQ:V1-C34] 记录实际 089 的表、原列、RLS 与合同。以 `tests/integration/data-request-scope-review-claim.test.ts`、`tests/db/data-request-scope-review-claim.test.ts` 及 PR2 的 `contracts/data-request-scope-review-claim.openapi.yaml`（逐项等价于冻结 wire），建立 AS1–4、正负路径、普通默认原样与受保护提交的预期红。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/data-request-scope-review-claim.test.ts tests/db/data-request-scope-review-claim.test.ts；核对实际 pre-092 与失败原因]

## Phase B — Minimal Implementation

- [ ] T3808 [REQ:U18] [REQ:V1-C20] [REQ:V1-C21] [REQ:V1-C27] [REQ:V1-C28] [REQ:V1-C34] 实施 092 的原行增量列、列 ACL、精确 C3/当次会话及 Case scope、最小 SQL 读和一次性接手。独立复用审计和字节槽，验证无直接写或广读许可，重放匹配原授权对。 [VERIFY:bunx vitest run --allowOnly=false tests/db/data-request-scope-review-claim.test.ts tests/db/migration-atomicity.test.ts；实际 PG18 到期/撤权序列、并发及故障回滚、088 之后实际 089 所含表的可执行升级]
- [ ] T3809 [REQ:U18] [REQ:V1-C20] [REQ:V1-C21] [REQ:V1-C31] [REQ:V1-C34] 实施两项精确 Staff 请求、响应发出前复核、本人详情的按需接手时间。沿相同 Zod 生成合同并仅追加合法操作。 [VERIFY:bun run openapi:generate；bun run openapi:check；bunx vitest run --allowOnly=false tests/integration/data-request-scope-review-claim.test.ts tests/integration/staff-authority-routes.test.ts tests/integration/openapi.test.ts；查实际正常 HTTP 回执与默认契约]

## Phase C — Integration / Boundary Verification

- [ ] T3810 [REQ:U18] [REQ:V1-C21] [REQ:V1-C27] [REQ:V1-C28] [REQ:V1-C31] [REQ:V1-C33] [REQ:V1-C34] 同一隔离 PG18 + TCP 新会话从真实 089 起步完成 AS1–4。对账时核会话、同一个体的父子权限当前性，及真实接手者内部字段、原源数据、期限与拒绝结果。检查锁等待中撤权和已提交至响应间撤权，获准后撤回仍保留真实历史。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/data-request-scope-review-claim.test.ts tests/db/data-request-scope-review-claim.test.ts tests/integration/data-requests.test.ts tests/integration/staff-authority-control-plane.test.ts；测试报告及实际写入/无写入对照]

## Phase D — Slice Regression

- [ ] T3811 [REQ:U18] [REQ:V1-C27] [REQ:V1-C28] [REQ:V1-C34] Converge 全部 FR/AS，按实际增量更新迁移/definer/OpenAPI/G1 库存和单项 038 change-binding。在真实 089 与现行 Main 上提交实施候选给独立 Audit 2，记录候选 Base、Head、实测提交/Tree、run/attempt。 [VERIFY:bun run typecheck；bun run guard:static；bun run verify-all；node .specify/scripts/validate-governance.mjs；真实执行的正式 CI 与 Audit 2]

## Dependencies & Execution Order

T3807 → T3808 → T3809 → T3810 → T3811。089 是数据库与家庭权限路径的真实前驱，092 的实际合入走共享迁移窗口。原 038 任务和验收证据保持。

## Completion Contract

以实际迁移、真实授权、真实接手及当前读取作为技术完成证据。任务登记和现实发布的证据分别办理。
