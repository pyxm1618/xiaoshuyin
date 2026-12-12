# A1001 旧派生记录清理 · T3415 实施任务

以 [冻结规格](spec.md) 与 [规划](plan.md) 为准。条目对应该验收段，原 T3415 仍沿既有完成合同验收。[034 原任务](../tasks.md)

- [ ] T3415-C01 [REQ:V1-D01,V1-C20,V1-C21,V1-C22,V1-C32] 复用隔离库、原业务命令和实际 090 作业，先在 `tests/db/family-memory-queue.test.ts` 与 `tests/integration/family-memory-queue.test.ts` 验证 B2-C01–03 的未实现缺口。用真来源与第二连接记录业务提交、失效、资格、目标、清理和回执，逐项核对候选与保留对象。[VERIFY:bunx vitest run --allowOnly=false tests/db/family-memory-queue.test.ts tests/integration/family-memory-queue.test.ts；真实 PostgreSQL 18 原始报告，红测为预期缺口]
- [ ] T3415-C02 [REQ:V1-C20,V1-C21,V1-C22,V1-C27,V1-C28,V1-C32] 034 实施 095 的精确授权、旧代清理和提交守卫，031 实施获准 `CLEANUP` 的一次性原生领取/完成。按真实提交、结算失败、权限到期、并发、受权重投与无权调用验收，保留 052/078/082/090、原回执及未选对象。[VERIFY:bunx vitest run --allowOnly=false tests/db/family-memory-queue.test.ts tests/integration/family-memory-queue.test.ts tests/integration/family-memory.test.ts tests/integration/family-memory-policy-cutoff.test.ts；第二连接回读 actual job/attempt、权限、墓碑、零链接和原业务收据]
- [ ] T3415-C03 [REQ:V1-D01,V1-C20,V1-C27,V1-C28,V1-C32] 在包含实际 090 和协调窗口全部前置迁移的真实基线上验证冷迁移、升级、重跑、迁移失败和队列/RLS 权限库存。刷新变动测试的既有 G1 库存。收口精确绑定、真库原件与正式 CI，交独立 Audit 2。[VERIFY:bun run db:migrate；bun run db:evidence；bunx vitest run --allowOnly=false tests/db/migration-atomicity.test.ts tests/db/phase4-caregiver-followup-queue.test.ts tests/integration/digital-use-vertical-convergence.test.ts；bun run verify-all；正式候选 Head/Base/Tree 六项状态及数据库原始报告]

执行顺序为 C01 → C02 → C03。启动依赖 #433/090 在实际 Main、两个 EXACT 准入生效、095 协调确认和明示开发授权。此段以验收矩阵真实通过为交付条件。
