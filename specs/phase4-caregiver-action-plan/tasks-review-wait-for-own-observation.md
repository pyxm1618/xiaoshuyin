# 家长补交本人观察并恢复本次复盘｜Tasks

093 路径准入在受保护 Main 生效并获 Owner 授权后执行。用真实 TCP 与隔离 PostgreSQL `xiaoshuyin_app`。

- [ ] **T007/W1 同一观察等待并重登** [REQ:U10,U13,U15,V1-C08,V1-C09,V1-C10,V1-C11,V1-C20,验收1] 先以原实施入口复演提案、确认、物化、真实 PARTIAL/COMPLETED 本人反馈与 OPEN，对旧 WAIT 请求取得 RED。用新读选真实 Task/Checkin 并明确 WAIT。 [VERIFY:核 OPEN→WAITING、REVIEW 和 v1 原样，确切 Plan/Task/Checkin、理由与恢复条件入库。注销重登只凭原 Case ID 核同次 ETag、原说明和未补状态。Case、Plan、Review、任务、旧 Schedule/Job、审计、回执和独立业务行读前后逐值对照。]
- [ ] **T007/W2 实际补报、同次恢复及正式完成** [REQ:U13,U15,V1-C02,V1-C03,V1-C10,V1-C11,V1-C15,V1-C20,V1-C28,验收2] 缺报告恢复拒绝。分开验正文为本人陈述、确实无变化、UNKNOWN、未观察。补报仍 WAITING，本人明确恢复成为同案 OPEN/REVIEW，继续原 v1。 [VERIFY:独立授权读回真实来源，旧 Task/Checkin、旧调度及工作保持，恢复期间零新普通工作。真实新陈述经原 `sourceRefs` 走 COMPLETE，最多一次；正常 CONTINUE 在另一次明确确认后才创建新日程。幂等重放核真实原回执。]
- [ ] **T007/W3 权源变更、竞争和晚失败** [REQ:U15,V1-C01,V1-C20,V1-C21,V1-C25,V1-C27,V1-C28,V1-C32,验收3] 用双连接验证其他主体、他案/他版、过时或失效会话、换案、撤回 Consent/来源、Package/保护失效、并发或报告后 Safety Hold→Resolve WAITING。 [VERIFY:没有现行 WAIT 凭据时无法补报/恢复。观察受控事务中真实暂定 OPEN 后的原保护检查晚失败，另一连接从未见 OPEN；完整回滚 Case、正文、proof、审计和回执。覆盖期限、部分持久化故障、同键异参和异键并发，核原安全路径以及真实读取故障的合同。]
- [ ] **T007/W4 迁移与生成合同** [REQ:U15,V1-C20,V1-C28,V1T-§§7.0,9,28.4,验收1–3] 正式迁移 runner 走全新、真实旧数据前驱升级及 NOOP，对账历史 checksum、Case/Review/证明及 ACL，故障须拒绝越权边。 [VERIFY: `tests/integration/phase4-caregiver-review-wait.test.ts`、`tests/db/phase4-caregiver-review-wait.test.ts` 真实测试和登记 G1。回归原 Review Open/Complete、#420、Safety Resolve、切主案、关闭及旧查询与写错误。`bun run db:migrate`、`bun run openapi:generate`、`bun run openapi:check`、`bun run typecheck`、`bun run guard:static`、精确 Change Governance、正式 canonical CI 与本实施 PR 的独立 Audit 2。]
