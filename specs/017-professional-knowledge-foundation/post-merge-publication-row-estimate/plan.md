# Slice 17 专业发布查询估行数修正规划

## 原合同与证据

家长提交整体复盘时，后端会在同一事务中重查所用的专业发布和审核者当前授权。Phase 3 的 017 查询由 Phase 4 复盘复用。本次继承冻结的 [017 Spec](../spec.md)、[Plan](../plan.md)、[Checklist](../checklist.md)、[Tasks](../tasks.md) 中的 PKU-01–04 / T1707–T1709，以及 #350 的 [G1 Planning Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/350#issuecomment-7417773418) 和 #354 的 [G1 技术独审](https://github.com/pyxm1618/xiaoshuyin/pull/354#issuecomment-7430802995)。这次是已交付 G1 的有限前向修正。

《总产品需求》§8 和 V1 核心目标要求复盘能推进家庭后续方案，《总体技术架构》§2 约束业务事实与专业资产的边界。直接依据为《V1产品需求》V1-C10/C11/C27/C34/C35/C37、V1-D42、V1-X01/X03，以及《V1技术设计》§§7.0/7.3/13.1/28.4/28.10/32.9A 和 Phase 3/4。复盘判据、发布/资格来源、适用授权及运行期限均沿用原合同。

#370 的隔离 same-witness A/B/A 在 1→1000→1 时，nested validator cost 约为 6,796→1,129,083→6,796，约 5.9→445.8→4.7 ms，只有中间执行触发 JIT。原隔离 14 项的 ROWS 1 子集全过，仍保留原独审 FAIL 和所有十四项的待复验状态。独审确认此有限机制，并指出预热连接、时效与结算边界尚需验证。 [解阻请求](https://github.com/pyxm1618/xiaoshuyin/pull/370#issuecomment-7537963318) · [实测记录](https://github.com/pyxm1618/xiaoshuyin/pull/370#issuecomment-7491210883) · [独审有限结算](https://github.com/pyxm1618/xiaoshuyin/pull/370#issuecomment-7493180927)

核对 Main `5d1b8eb542f535e03aa8a4579d124c4503fa505b`，原 072 Blob `e309adb5d5f82c829e261ce7cdd4b841ff53df60`。私有 SQL 函数 `app.read_exact_professional_publication_use(jsonb)` 只在精确版本的可见证据总数为 1 时返回匹配记录，实际结果为 0 或 1。源码按原 dollar-quoted body 含首尾换行重算 SHA-256 为 `24b25db305e3fd1e496a6f2e6cf42af65303a1bfbd3f06c02f8687fecb7caac2`，与引用独审一致。`ROWS` 是 PostgreSQL 给优化器的预估，省略时默认 1000 并允许通过 `ALTER FUNCTION` 调整。 [PostgreSQL 18 CREATE FUNCTION](https://www.postgresql.org/docs/18/sql-createfunction.html) · [PostgreSQL 18 ALTER FUNCTION](https://www.postgresql.org/docs/18/sql-alterfunction.html)

现行直接消费者为 072 里的 `app.lock_professional_publication_use(jsonb)` 和 `app.validate_professional_publication_use(jsonb)`。017 的 repository 和 `withInternalPublicationUse`，以及 016 的 `intervention-professional-authority.ts`，走既有锁和校验入口。待合 #370 的 076 还在 Complete SQL 中直接调用 validator。消费方参与适用验证，写入权仍由各原责任线持有。

## 唯一生产路径与变更

由 017 单一实施线在 `db/migrations/084_professional_publication_use_row_estimate.sql` 前向执行 `ALTER FUNCTION app.read_exact_professional_publication_use(jsonb) ROWS 1;`。应用前确认准确对象、SQL body 和基线 catalog 行估计；与冻结合同不符时，把差异交 017 规划复核。现有 canonical runner 同一事务完成 DDL 与 ledger 写入。历史迁移原样保全。

验收的生产净差异限于 `pg_proc.prorows` 从 1000 到 1。核对函数体、签名和返回类型、owner、ACL、security 属性、VOLATILE、NULL/异常、search_path、FORCE RLS 以及原两层锁/校验接口；原事务连接、锁序、独立 RC snapshot、各真实截止时间和最终结算语义都需保全。SELECT 的实际行数和结果由原谓词决定。解释计划证据保留现行 JIT 设置和请求/用例预算。若发现须改变上述业务或授权语义，保留实测并交对应责任方裁决。

## 定向验收与 T007 交接

| 验收 | 候选需提供的实际证据 |
| --- | --- |
| F1-V1 行估算及缓存 | 在隔离 PG18 的已迁主线与准确候选，以同一合成有效发布和普通 app role 经原 lock/validate 抓嵌套执行计划。校验真实 1 行及两种连接均实际采用估行 1，记录 cost、JIT、耗时和相同的 `valid_until`。使用 fresh 新连接及升级前已执行 lock/validate 并保留到升级后的同一连接，覆盖原 PL/pgSQL 缓存及适用的 named/generic plan；保留自然失效过程，不手动清计划作为验收前置。 |
| F1-V2 原保护合同 | 跑 017 guard 和相邻 016 既有测试，用实际授权合成源验证当前正例、近截止/已过期、锁后撤回、重复或错源证据，以及原回滚与锁/校验/结算合同。短窗或竞争仍应在现有合同下 fail closed。保留缺独立真实来源时的生产默认拒绝。 |
| F1-V3 真库迁移 | canonical runner 在空库 fresh、实际合格 Main 旧 schema 的 upgrade 和同候选 replay 上分别执行。fresh/upgrade 最终 catalog 等价，upgrade 仅新增 084，replay 0 new。核对旧 ledger/checksum 和合成行、函数/ACL/RLS，隔离验证 ledger 写入失败时回滚元数据且可重试。迁移角色与普通运行角色分开。 |
| F1-V4 017 交付 | 记录绑定到实际 Head、Base、merge-base、测试 checkout/Tree、run/attempt 的正式六项 CI、canonical 和定向制品。独立受影响范围 Audit 2、Owner 合并以及 Main 后验收完成后，把准确已合 SHA 和证据交给 #370 原 T007。 |

#370 原 T007 责任线在 017 合格 Main 后，同步其唯一 #370 并保留 076 及冻结验收。原十四项按原步骤复验，尤其 F1-09 的 suspended/ambiguous 异常成功和 F1-10 的 Selection/replay/Proposal 到期分支。执行原二十三文件、全部 T007 VERIFY、Phase 4 Complete 直接/间接 TCP、rollback/COMMIT/unknown-ack 结算与自身正式 CI 和独审。只有真实结果可以销项；若最小修正后仍出现原负例，按原请求步骤和责任域回报。真实专业发布/资格、适用 Legal/Consent/Compliance 与真实微信闭环继续按 #370 原验收裁决。

## Mode B 准入与顺序

按现行 [.specify 规则](../../../.specify/README.md#slice-delivery-workflow)，Main 仅有 017 的 072 精确归属，084 需要先落准入。清点 Main 和在途候选：076 为 [#370](https://github.com/pyxm1618/xiaoshuyin/pull/370)，077/078/080 已合，079 为 [#393](https://github.com/pyxm1618/xiaoshuyin/pull/393)，081 为 [#400](https://github.com/pyxm1618/xiaoshuyin/pull/400)，082 为 [#402](https://github.com/pyxm1618/xiaoshuyin/pull/402)，083 为 [#401](https://github.com/pyxm1618/xiaoshuyin/pull/401) 的家长退出方案。当前无已登记或在途 084 路径，后端协调责任方已确认本项 084 的唯一精确路径。

PR-1 净差异为本目录三个规划附录和一条 Ownership 规则，id `professional-publication-use-row-estimate-migration-084`，`EXACT` / `FEATURE` / `017-professional-knowledge-foundation`。独立 Planning AI 2 对原冻结和本次增量完成 Analyze / Audit 1，按准确 Head 和 Blob 登记 Planning Freeze。正式 CI、协调窗口、Owner 合并、Main 后验收和 084 最长命中均完成后，由 Owner 明确授权唯一 PR-2。准备 PR-1 与现有工作并行。若共享 Registry 已先合 083 或其他规则，按协调顺序从最新合格 Main 只追加 084，重新核对实际候选差量。当前阶段为治理候选，运行时待核验。

PR-2 用 schemaVersion 2 change-binding 指向原 017 spec 及实际唯一生产路径。新增证据单独保存；仅实际新增或改变测试身份/源码摘要时使用官方 G1 inventory updater，协调共享测试与清单的单写顺序。测试与门禁见 [Tasks](tasks.md)，原冻结任务凭实际 provenance 另行登记。
