---
description: "Slice 38 first-group data rights intake implementation tasks"
---

# Tasks: Slice 38 — 本人删除申请与回执找回

**Input** [spec.md](spec.md)、[plan.md](plan.md)。PR1 完成 Audit 1/Planning Freeze，等待 Owner 合入、Main 生效证据及书面开发授权。以下为 PR2 实施任务。

## Phase A — Failing Tests / Contract Evidence

- [ ] T3801 [REQ:U18] [REQ:V1-C21] [REQ:V1-C31] 在 `tests/integration/data-requests.test.ts`、`tests/db/data-requests.test.ts`、`tests/architecture/data-requests-boundary.test.ts` 建立 AS1–5 和表/权限边界测试，复用 `tests/integration/digital-use-canonical-no-model.test.ts` 的合法 #399 测试入口，实际请求获得 `201 persisted:true` 及来源，含运行失败仍保存的案例。按 Plan 的三项 operation 编写 `contracts/data-requests-api.openapi.yaml`，实施时纳入现有 gate。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/data-requests.test.ts tests/db/data-requests.test.ts tests/architecture/data-requests-boundary.test.ts；记录预期红]

## Phase B — Minimal Implementation

- [ ] T3802 [REQ:U18] [REQ:V1-C20] [REQ:V1-C27] [REQ:V1-C28] [REQ:V1-C33] 实施 089、typed projection、本人读写 RLS、专有审计及精确字节键、同范围唯一与原子结算。R6 只准准确表和两个声明路径；`tests/setup/migrations.ts` 和迁移自测按实际新表及专有 policy/trigger 增量补精确库存，保留未应用 089 的基线断言。 [VERIFY:bun run guard:static；bunx vitest run --allowOnly=false tests/db/data-requests.test.ts tests/db/migration-atomicity.test.ts tests/integration/guard-scope.test.ts tests/architecture/data-requests-boundary.test.ts；实际 PG18 验空库、088→089、重复 0 new、迁移回滚及库存]
- [ ] T3803 [REQ:U18] [REQ:V1-C20] [REQ:V1-C21] [REQ:V1-C27] [REQ:V1-C28] [REQ:V1-C31] [REQ:V1-C33] 实施提交与本人精确读取。先验证当前 Case 访问和本人原始来源再执行或处理重放/冲突，三项接件事实原子提交。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/data-requests.test.ts tests/db/data-requests.test.ts；AS1/3/4/5 同键异键并行、改变范围、会话与 Case 失权、故障零残留与可重试]
- [ ] T3804 [REQ:U18] [REQ:V1-C20] [REQ:V1-C21] [REQ:V1-C29] [REQ:V1-C31] 实施原 /me 的按需索引与默认身份分支，仅按当前本人读取列表。构造共享 Zod 与生成 OpenAPI，增加精确默认响应比较，并对 `tests/integration/openapi.test.ts` 的合同库存只追加实际新增项。 [VERIFY:bun run openapi:generate；bun run openapi:check；bunx vitest run --allowOnly=false tests/integration/data-requests.test.ts tests/integration/openapi.test.ts；AS2/3/5 两次会话、真实空态、两份可辨记录、分页及默认无权利查询]

## Phase C — Integration / Boundary Verification

- [ ] T3805 [REQ:U18] [REQ:V1-C20] [REQ:V1-C21] [REQ:V1-C31] [REQ:V1-C34] [REQ:V1-C35] 以隔离 PG18 正常角色、真实 TCP，验他人/Case 错配、账号禁用、旧会话、Profile 失效、Case 权限丢失与同案状态变化。核对 RLS/ACL、实际状态、行数、审计/幂等和日志/响应最小性。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/data-requests.test.ts tests/db/data-requests.test.ts tests/architecture/data-requests-boundary.test.ts tests/integration/dialogue-run-ingress.test.ts tests/integration/messages-authorization-before-replay.test.ts；检查实际执行和数据库对账]

## Phase D — Slice Regression

- [ ] T3806 [REQ:U18] [REQ:V1-C27] [REQ:V1-C28] [REQ:V1-C31] [REQ:V1-C33] Converge FR-001–006/AS1–5，登记唯一 038 change-binding 与 G1 实际新增项；记录独立 Audit 2 与精确候选正式 CI/G1 的 Head、Base、测试 commit/Tree、run/attempt。 [VERIFY:bun run typecheck；bun run verify-all；node .specify/scripts/validate-governance.mjs；node .specify/scripts/validate-change-governance.mjs --base <effective-main> --head HEAD；正式 CI 与已执行证据]

## Dependencies & Execution Order

T3801 → T3802 → T3803/T3804（共享授权和生成合同写入顺排）→ T3805 → T3806。088→089 以实施窗口确认的独占迁移为准；Audit 2 由新独立 AI 审核实施候选。

## Completion Contract

按实际交付及证据认定，不为补任务 provenance 变更冻结件。现有格式不足时登记未核销任务。完整删除和恢复、真实家庭及生产开放各保留原验收。
