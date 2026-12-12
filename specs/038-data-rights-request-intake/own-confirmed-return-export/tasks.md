---
description: "Slice 38 bounded own confirmed followup export"
---

# Tasks: Slice 38 — 本人主动回访安排导出

**Input** [规格](spec.md)、[规划](plan.md)。Mode B 准入生效并获 Owner 开发授权后执行。

## Phase A — Failing Tests / Contract Evidence

- [ ] T3816 [REQ:U18] [REQ:V1-C21] [REQ:V1-C27] [REQ:V1-C31] 用 `tests/integration/own-confirmed-return-export.test.ts` 和 `tests/db/own-confirmed-return-export.test.ts` 复用实际 088 流程，先验真附件/失权/到期需要的新行为。新增此目录 `contracts/own-confirmed-return-export.openapi.yaml`，与 Plan 的严格增量一致。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/own-confirmed-return-export.test.ts tests/db/own-confirmed-return-export.test.ts，记录预期红及真实上游]

## Phase B — Minimal Implementation

- [ ] T3817 [REQ:U18] [REQ:V1-C20] [REQ:V1-C21] [REQ:V1-C31] 由 Phase4 原席以原 owner 提取同事务已授权来源接缝，并以旧 088 全套回归证明公开字段/现有门禁原样。038 只使用真实授权结果。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/phase4-caregiver-current-confirmed-return.test.ts tests/integration/own-confirmed-return-export.test.ts，核原 Case 版本、源证明及固定三字段]
- [ ] T3818 [REQ:U18] [REQ:V1-C21] [REQ:V1-C27] [REQ:V1-C28] [REQ:V1-C31] 实施 096 单表、受限 SQL、原审计/字节键、真文件与回执的原子性，同事务校验来源与期限。生成及下载均在本域 API，接入现有生命周期的有界清理。 [VERIFY:bunx vitest run --allowOnly=false tests/db/own-confirmed-return-export.test.ts tests/db/migration-atomicity.test.ts tests/integration/own-confirmed-return-export.test.ts，真实时间、普通角色、重复、回滚、清扫与恢复后回读]
- [ ] T3819 [REQ:U18] [REQ:V1-C21] [REQ:V1-C27] [REQ:V1-C31] 实施旧 POST 的严格导出分支及准确下载附件，保留原权利与 Phase4 合同。生成并机械比对旧、新操作及权限。 [VERIFY:bun run openapi:generate + bun run openapi:check + bunx vitest run --allowOnly=false tests/integration/openapi.test.ts tests/integration/data-requests.test.ts tests/integration/own-confirmed-return-export.test.ts]

## Phase C — Integration / Boundary Verification

- [ ] T3820 [REQ:U18] [REQ:V1-C27] [REQ:V1-C28] [REQ:V1-C31] 完成 AS1–4 隔离 HTTP/PG18 与两路 owner 的收敛。按实际前驱验证 089/092/#438/088，更新真实 RLS/定义者/G1 库存，按实际路径建立两个原 owner 的净变更绑定。 [VERIFY:bun run typecheck + bun run guard:static + bun run verify-all + node .specify/scripts/validate-governance.mjs + 正式 CI/G1 和新独立 Audit 2，记录精确 Head/Base/实际 checkout、Tree、run 和 attempt]

## Dependencies & Execution Order

T3816 → T3817/T3818 → T3819 → T3820。原 owner 贯穿接缝、共享迁移按排期。真实开放依 §34.1 的正式 TTL、§19A.5 用途评估和 V1-X13/X15 演练。

## Completion Contract

以真实受理行、实际附件字节、当前权限和实际过期清除作为工程证据。合规、真实发布及任务登记以各自实况为准。
