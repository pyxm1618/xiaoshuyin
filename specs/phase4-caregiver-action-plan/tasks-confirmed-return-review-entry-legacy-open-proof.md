# 已约回访的复盘入口核对旧未结算记录｜Tasks

在 091 准入生效并获 Owner 开发授权后续原 #425。

- [ ] **T007/RE4 读到真实预留** [REQ:U15,V1-C10,V1-C11,V1-C20,V1-C28,补件验收1–2] 保留已经复现的 RO14 RED。用真实 CONTINUE 后的合法库存按原红测复演，用正式 runner 升级并用 app role 走 TCP。 [VERIFY:原 `tests/integration/phase4-caregiver-relogin.test.ts` 红测转绿。实际旧 NULL 快照和已开快照均给最小 UNAVAILABLE，无预留可得原目标。覆盖其他 Case、A5001/A5002、已结算、失权、过时、无值和真实失败；比较 GET 前后业务行与回执。原 POST 在相同历史和不同 Case 版本下保留原 409 判定，旧时间视图和历史继续原合同。]
- [ ] **T007/RE5 迁移与独立复审** [REQ:V1-C20,V1-C28,V1T-§§7.0,9,28.4,补件验收3] 核 091 正式全新安装、含合法旧行的已应用前驱升级、同库 NOOP。 [VERIFY:`bun run db:migrate` 的真实输出及 PostgreSQL 对账。核前驱 checksum、合法旧行逐值、073/076 函数定义、表 ACL/RLS、091 owner/EXECUTE 和真实角色读取，缺签名/错误事务或目标不能读取。重跑原 RO14、原 #425 TCP/PG 和精确合同回归，确认六冻结 Blob，对准确 #425 修补候选取正式 CI 与独立补审。]
