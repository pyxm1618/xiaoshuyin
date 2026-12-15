# T3414–16 · A1001 领取增量

- [ ] T3414-B3 [REQ:FR-B3-1,FR-B3-2,V1-C21,V1-C28,V1-C32] 核准实际 099 停用、090 原键、095 隔离和前驱。沿原 012 业务命令先建立首答、已知值更正、未知值更正三条受保护真作业，验证未授权、错作用域及旧代。 [VERIFY:bunx vitest run --allowOnly=false tests/db/family-memory-queue.test.ts tests/integration/family-memory-queue.test.ts；独立连接逐条核对原回执、job、key、代及链接]
- [ ] T3415-B3 [REQ:FR-B3-1,FR-B3-2,FR-B3-3,V1-C20,V1-C27,V1-C28,V1-C33] 前项完成后由 034 提供受限数据库边界、031 实施一次性领取。覆盖两种领取、隔离 CLEANUP、授权撤销双序、来源替换与停用双序、政策过期、锁竞争、旧尝试晚到、断连和强制提交拒绝。 [VERIFY:bunx vitest run --allowOnly=false tests/db/family-memory-queue.test.ts tests/integration/family-memory-queue.test.ts；独立 PG18 角色与第二连接，断言原队列和内容无增改、零模型调用和无正文披露]
- [ ] T3416-B3 [REQ:FR-B3-3,V1-C27,V1-C32,V1-X13] 仅收口本段。验证实际前驱升级、冷装、故障回滚、重跑、原三种作业和受限身份权限库存。 [VERIFY:bun run db:migrate；bun run db:evidence；bunx vitest run --allowOnly=false tests/db/migration-atomicity.test.ts；bun run verify-all；真实 G1 及正式 CI、准确候选 Audit 2 和 Main 后验收]

上述任务均待执行。完整来源及权益传播、真实提取和重建、受权提交、检索与恢复仍按原 T3414–21 保留。
