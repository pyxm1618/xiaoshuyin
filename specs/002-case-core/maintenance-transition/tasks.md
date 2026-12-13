# Tasks — 039 EnterMaintenance

## Phase A — Failing Tests / Contract Evidence

- [ ] T0391 [REQ:FR-1 FR-4 AS-1 V1-C10] 复用原 OpenReview 夹具得到 v1，保留观察缺失负例。以独立合成受保护规则和真实记录的保护观察构造进入正例，先证业务失败。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/case-maintenance-entry.test.ts；核对原 v8、v9、v10 对照，连接故障不作红测]

## Phase B — Minimal Implementation

- [ ] T0392 [REQ:FR-1 FR-4 AS-1 V1-C03/C11/C14] 101 专属证明、历史 v2、维护记录、中央状态边、日程处置及审计回执同事务。只签发当前主线的单次授权。 [VERIFY:bunx vitest run --allowOnly=false tests/db/case-maintenance-entry.test.ts tests/db/migration-atomicity.test.ts tests/db/phase4-caregiver-review-complete.test.ts tests/db/phase4-caregiver-review-wait.test.ts；冷迁与真实 100 升级、回滚重跑、普通角色直写拒绝、原历史摘要及证明唯一]
- [ ] T0393 [REQ:FR-1 FR-4 AS-1 V1-C09/C28] 原 Phase4 写者完成受保护读写、鉴权、规则复验、五项内容读回及生成合同。 [VERIFY:bun run openapi:generate；bun run openapi:check；bunx vitest run --allowOnly=false tests/integration/case-maintenance-entry.test.ts tests/integration/phase4-caregiver-review-complete.test.ts tests/integration/phase4-caregiver-review-complete-openapi.test.ts；HTTP 重登、失效、异人异案、拒绝越权重放、未知和恶化、过期与撤权两向竞争]

## Phase C — Integration / Boundary Verification

- [ ] T0394 [REQ:FR-4 AS-1 V1-C13/C14] 对照 081、083/086，覆盖同键、异键、普通完成、等待、Safety、撤出及降主竞争。核对提交故障零残留、已提交恢复和逐条队列状态。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/case-maintenance-entry.test.ts tests/integration/case-primary-switch-followup-cancellation.test.ts tests/integration/case-caregiver-closure.test.ts tests/db/phase4-caregiver-followup-queue.test.ts；bun run typecheck；bun run verify-all；G1、正式 CI、独立 Audit 2]

## Dependencies & Execution Order

联合准入生效、Owner 开发授权及准确 100 前驱 → T0391 → T0392 → T0393 → T0394。未覆盖的消费接点先有限复审。

## Completion Contract

仅交付 039 隔离工程能力。040 等待真实 039 记录及政策分流合同，041 等待独立 Outcome、观察窗口及确认合同。均须单独规划冻结及路径准入。
