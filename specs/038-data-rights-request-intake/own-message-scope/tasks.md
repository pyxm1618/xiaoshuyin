# Tasks: Slice 38 — 本人首答范围核定与停用

## Phase A — Failing Tests / Contract Evidence

- [ ] T3821 [REQ:U18 V1-C20/C21/C31 FR-01 AS1/2] 在隔离 PG18 复用真实首答、原认领和 C3 分派夹具。先证认领仍 PENDING、元数据可用，再写核定失败测试。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/data-request-own-message-scope.test.ts；记录基线正例与缺失核定的真红，不以环境错误代替]

## Phase B — Minimal Implementation

- [ ] T3822 [REQ:U18 V1-C27/C28/C33 FR-01/02/04 AS2/4] 仅当前驱和准入生效，增量迁移及原模型表达精确核定、直接读取限制和传播清单。核对全部 092 触发器、审计、RLS、ACL、并发唯一和回滚。 [VERIFY:bunx vitest run --allowOnly=false tests/db/data-request-own-message-scope.test.ts tests/db/migration-atomicity.test.ts tests/db/data-request-scope-review-claim.test.ts；冷迁及实际 098 升级、失败回滚重跑，普通角色直接读写拒绝，核定后永不倒退]
- [ ] T3823 [REQ:U18 V1-C21/C31/C34 FR-03 AS3] 原写者接入消息重放、当前首答、运行、证据和真实消费者最终保护。保留同秒不可辨、历史占位和独立其他访次，枚举 037 两端。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/data-request-own-message-scope.test.ts tests/integration/dialogue-run-ingress.test.ts tests/integration/digital-use-canonical-no-model.test.ts tests/integration/case-recurrence.test.ts tests/db/case-recurrence.test.ts tests/integration/ai-task-runtime-a2001-seam.test.ts；037 一入两出及三槽逐件原值、旧键授权重放、错配不漏计，070/071及届时097消费者两向竞争、旧键、异案、异人、旧快照、直接与衍生引用逐项核对]
- [ ] T3824 [REQ:U18 V1-C20/C27/C33 FR-01/02/04 AS1/2/4] 仅在停用接点完备后接通核定操作和本人进度。原提交及认领回执、096 导出不变。 [VERIFY:bun run openapi:generate；bun run openapi:check；bunx vitest run --allowOnly=false tests/integration/openapi.test.ts tests/integration/data-request-own-message-scope.test.ts tests/integration/data-request-scope-review-claim.test.ts tests/integration/data-requests.test.ts tests/integration/own-confirmed-return-export.test.ts；已核行原提交与原认领键合法重放、新键拒绝、原认领链与撤权竞争、重登、倒计时不重置、分项失败和日志脱敏]

## Phase C — Integration / Boundary Verification

- [ ] T3825 [REQ:U18 V1-C33/C34/C35 FR-01–04 AS1–4] 核实际消费者、传播对账、恢复隔离条件及交付边界。记录未核销的清除与恢复专项，禁止写 COMPLETE。 [VERIFY:bun run typecheck；bun run verify-all；node .specify/scripts/validate-governance.mjs；node .specify/scripts/validate-change-governance.mjs --base <actual-base> --head HEAD；实际 G1、正式 CI、准确候选独立 Audit 2]

## Dependencies & Execution Order

T3821 → T3822 → T3823 → T3824 → T3825。099 仅在联合准入经 Owner 合入且 097 → 098 已正式交付后执行。未准入不得实施，路径变化返回有限复审。

## Completion Contract

仅接受有证据的范围核定与停用。无独立账本、清除证明或恢复重放验收不宣称删除完成，不开放真实数据。
