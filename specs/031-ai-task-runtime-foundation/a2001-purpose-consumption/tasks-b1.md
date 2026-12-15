# PC-B1 · 待前驱与准入生效

沿 A1–A3 继承相同证据，不重做已核事实。以下只在 102、107/110 及实际迁移前驱有效、Mode B 准入与 Owner 授权后实施。先红后绿，记录实际角色、SQLSTATE、受影响行、版本及脱敏锁序。

- [ ] B1-1 [REQ:PC2,MP6] 在 tests/db/a2001-decision-binding.test.ts 验真实前驱、列约束、非部分索引、复合 FK、不可换绑与无签发权。112 安装关联。 [VERIFY: bun run db:migrate、bun run db:evidence、bunx vitest run tests/db/a2001-decision-binding.test.ts tests/db/migration-atomicity.test.ts，隔离 PG18 无可选登录冷建、真实前驱升级、故障回滚与账本重放；不为造旧行临授写权]
- [ ] B1-2 [REQ:PC3,MP7] 依赖 B1-1。112 安装后继触发及受限策略，验证 ACL、角色晚装、旧入口及 099/102 不扩权。 [VERIFY: B1-1 库套件及 tests/db/a2001-model-purpose.test.ts，逐项核策略适用身份、旧数据读写不可达、缺角色拒绝、无绑定真实后继触发执行与事务回滚]
- [ ] B1-3 [REQ:PC2,PC3,V1-C21,V1-C28] 依赖 B1-2。以 A2 同库 HTTP 跨角色验证本人拒绝、授予后替代、换题和依据过期后撤回、旧头竞争、原幂等重放、监护和补评隔离。 [VERIFY: bunx vitest run tests/integration/a2001-purpose-consumption.test.ts tests/integration/a2001-model-purpose.test.ts tests/integration/ai-task-runtime-host.test.ts，核真实单后继、审计与回执、零绑定及零队列；bun run verify-all、G1 逐项登记、精确候选独立 Audit 2 和正式 CI]

首笔正向及有绑定的触发效果保留原 PC-B/C 全部验收，须覆盖错版、换案、撤回晚于消费、先撤回、替代、重授、099 双序、审计失败整笔回滚、已撤回后不可重领与实际非空对账。不得在 B1 申报其完成。
