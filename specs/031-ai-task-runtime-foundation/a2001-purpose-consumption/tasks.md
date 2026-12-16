# 031 · 有界任务与待复审差额

仅 A 冻结验证设计。执行须 Owner 授权。先红后绿，保留脱敏版本、迁移账本、角色、事务顺序、SQLSTATE、行数和实际用例数。

- [ ] PC-A1 [REQ:PC1,PC2,PC3,FR-1,FR-2] 对照原线签收范围，核 097–102 真实 PG18 冷建、101 升级、故障回滚、重放、ACL/RLS、分区及原 HTTP，复用 MP-T1–5。 [VERIFY: bun run db:migrate、bun run db:evidence、bunx vitest run tests/integration/ai-task-runtime-host.test.ts tests/integration/dialogue-run-ingress.test.ts，逐项核实已有记录及缺口]
- [ ] PC-A2 [REQ:PC1,PC2,PC3,MP6,MP7] A1 后同库以真实合成主体经受限 HTTP 走未选、拒绝、授予期间、过期、换题撤回、替代和合法重授。逐状态核普通应用、执行及对账登录不能签发或直写绑定，Consent 不具发队权。原合法提交和重放仅原 201 FAILED，独立观察零绑定、零指针、零派生及外发。 [VERIFY: bunx vitest run tests/integration/a2001-purpose-consumption.test.ts，双连接双序、旧决定不可用、无绑定仍能撤回、其他人案用途不变，缺执行登录单列待验]
- [ ] PC-A3 [REQ:PC3,MP7,V1-C28] A2 后用真实决定核 040 同 UUID 数字版、大小写、异版、缺版、字符串版、异案、其他用途，分别核匹配器与实际作用域，零依赖不冒充传播成功。 [VERIFY: 同 A2 实库套件、独立观察 Goal 及合约差分、bun run typecheck、bun run verify-all、准确候选独立 Audit 2 和 CI]

## 未冻结，先核真实接口再分派

- [ ] PC-B [REQ:PC1,PC2,PC3,MP6,MP7] A 后核受保护事务暂存、写入顺序、唯一关联、后继阻断及 040 同事务权限。 [VERIFY: PG18 换连接、换键或输入、换原版、提前检查、跨到期、泄漏暂存、越权调用均拒绝，真实传播失败整笔回滚]
- [ ] PC-C [REQ:PC2,PC3,PC4,FR-2] B 和适用门禁齐备后按 spec 第 2 组验唯一组合。 [VERIFY: PG18 同异键竞争、错源、发送拒绝、提交两侧断连，观察一组或零组。撤回与 099 双序，非终态取消，097 无 GET，102 非空再零]
- [ ] PC-D [REQ:PC3,PC4,FR-3] C 和 SR 实际阶段齐备后逐边界验 spec 第 3 组。 [VERIFY: 双进程唯一 CLAIM、重启重投、每阶段两种锁序及跨期、权限依据访次路由变化、迟返和释放后重读，核合法同代次正例及失效后零后用]
