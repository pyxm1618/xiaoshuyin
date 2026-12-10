# Slice 34 — Group A 合并后 Policy 当前性 P2 有限 Plan

状态：有限规划候选；继承冻结 [Spec](../spec.md)、[Plan](../plan.md)、[Checklist](../checklist.md)、[Tasks](../tasks.md)，不修改其内容。本附录只处置 [合并后新增 P2](https://github.com/pyxm1618/xiaoshuyin/pull/387#discussion_r4866569612)。依据 [原 Audit 2 FINAL PASS](https://github.com/pyxm1618/xiaoshuyin/pull/387#issuecomment-7571789334)、[Main 工程后验收 PASS / WINDOW RELEASED](https://github.com/pyxm1618/xiaoshuyin/pull/387#issuecomment-7573130185)、[单项静态裁决](https://github.com/pyxm1618/xiaoshuyin/pull/387#issuecomment-7573199492)、[有限规划草案](https://github.com/pyxm1618/xiaoshuyin/pull/387#issuecomment-7573298726) 与 [082 工程协调 PASS](https://github.com/pyxm1618/xiaoshuyin/pull/387#issuecomment-7573362089)。产品经理已批准本项有限规划，尚无 Owner 开发授权。

## 1. 合同、范围与继承

V1 Phase 5，V1-C20/C21/C22/C23/C28/C32、V1-X07，V1 技术设计 §§9/14/14A。冻结 FR-004/006/007、AS-02/03/04/05/11 的直接时效子集、SC-001/003、T3402/T3403/T3408 及原 Plan L89–105 release-clock 合同继续有效。Group A T3401–T3410 的已合入工程与不受影响的原独审、测试和 Main 后验收继承 PASS。新发现静态成立，独立运行时尚 NOT VERIFIED；完整 Group A 技术销项 HOLD。Group B/C、真实家庭处理及生产批准仍 BLOCKED。不新增业务需求、用途、披露范围、生产入口或专业判断。

核验基线 Main 0be87f1657f0217625018344f52f1eb0e6589dc4，Tree 978f322abf68d4ec6091f8a0c756973acf4b56c8；Migration 078 Blob 35495fe0cf5250f7fcc2b19596e28c4c2a707ae7。原 Spec f76029a8bf4d807a0cbb8bffa59aa6e47239399d、Plan 5590994ef8ce6c7a93ebb22c3932879168eda1b8、Checklist cf546435392dd0d0d16b7a6867818e033831990f、Tasks 899e3ea361d3ad2cc396c747bc31df4b96a908be 均继续冻结。

## 2. 最小工程修正

唯一获预留的生产实现路径：`db/migrations/082_family_memory_reader_policy_currentness.sql`。仅修正既有 app.read_latest_derived_memory、app.lock_derived_memory、app.read_derived_memory_links 三个 SQL reader 对当前 Policy 有效性的独立保护；按冻结合同在读取和适用的锁后最终释放边界使用真实数据库当前时点，严格拒绝失效或无法确认的授权。截止等值不得当作有效。不能用服务层复核、早先的授权结果或测试注入时钟代替 SQL 边界的当前性保证。保留现有 010 owner 判定、原错误/拒绝及合法空结果合同；拒绝不能伪装成合法空结果。正常有权读取仍有可观察正例。

保留原函数签名/返回结构、owner、SECURITY DEFINER、search_path、EXECUTE/REVOKE、两表 FORCE RLS、无 app 直接表权限、作用域/identity/source/provenance、现行锁顺序和事务边界。现有 admission/purge、服务层和 owner 判据保持；不改变 schema/API/Policy/Consent、业务数据或其他责任线。不引入新函数入口、额外生产路径、数据库角色、绕过或真实数据授权。若必须超出唯一生产路径，停止受影响实施并返回原审批，不自行扩大。

## 3. 迁移兼容及共享写序

只新增 082 forward-only migration；078 和所有历史 migration 的 bytes/checksum/ledger 不变。使用现行 canonical runner 原子执行并验证 fresh、包含 078 的 upgrade、重复执行 0 new、既有数据/定义/授权保全及失败时无部分迁移/ledger 登记。遵守 runner 的事务控制约束。不得回退或重写已生效历史迁移。验收采用届时实际已合迁移清单，不把编号当作必须连续或实施合并顺序，不为 082 改动其他预约。

按协调裁决，Registry 仅允许 id `family-memory-reader-policy-currentness-migration-082`，EXACT，path 如上，FEATURE，仅 `034-family-memory-foundation`。078 已合入；079 属 035，080 属 012，081 预约给 #397。当前 #396 独占窗口、#397 下一顺序不变。PR-1 的基线为本次实际 Main；若 #397 在最终窗口前已合，保留其已生效 081 及全部先合规则/顺序，从届时最新合格 Main 只追加自己的 082（实际 N→N+1），不能将 #397 的规则纳入本 PR 净差异。不得强推、覆盖先合规则、擅改号或提前占窗口。

后续 PR-2 由原 034 单写者按实际合格 Main 实施，仅按实际必要调整现有 DB/cutoff/architecture/相关迁移测试和证据。共享 migration-atomicity/repro/RLS、guard/static、migration setup 等必须先核实必要性及单写协调，不预先扩大写集。只有真实新增/变更测试身份或源摘要才用现行官方 G1 updater 保全其他条目。新 schemaVersion 2 FEATURE_IMPLEMENTATION change-binding 绑定 034 的实际唯一生产路径，保留原 change-binding 和 tests/evidence/family-memory-a.json；本次新增证据单独登记，不修改冻结任务完成标记或用旧证据冒充新验收。

## 4. 有限验收矩阵

| ID | 原合同 | 验收（PR-2，未运行） |
| --- | --- | --- |
| P2-V01 | FR-004/006/007；AS-02/04/05/11；SC-001/003 | 三个实际 SQL reader 分别验证合法当前 Policy 下的有数据正例、合法空结果及授权失效时的 fail-closed；保留现有拒绝语义，不返回受保护内容或元数据。 |
| P2-V02 | FR-006/007；AS-03/04/05；T3403/T3408 | 隔离真库观察 Policy 当前性随真实数据库时间变化的边界结果，包含跨时效边界的事务及适用的锁后最终性验证；记录可观察时点、事务/连接与结果，真实截止判据含等值，不用伪造时钟、服务层结果或单纯源码匹配替代。仅合成非个人数据；先记录实际基线表现，未证实不得伪造 RED。 |
| P2-V03 | FR-004/007；AS-02/11；SC-001/003 | 保全原角色、函数签名/owner/ACL/search_path/作用域、FORCE RLS 和无直接表权；合法读取、拒绝、已有 admission/purge 及服务层适用回归。只复验受影响范围，原已通过证据有限继承。 |
| P2-V04 | FR-006/007；T3405/T3410 的适用迁移与验证约束 | 真库 fresh + upgrade + replay + 原 ledger/checksum/data/权限/函数目录核对；迁移失败原子性和 canonical runner；实际已合并的前置迁移兼容性。 |
| P2-V05 | FR-004/006/007/013；SC-003 | 单项实际证据、真实 exact-head CI/Governance/双 G1/Canonical，独立有限 Audit 2，Owner 合并及 Main 后验收；本项 P2 不提前销项，技术交付、task provenance、生产批准分别记录。 |

环境：独立 disposable PostgreSQL 18 与仓库支持的 pgvector/工具链，实际 xiaoshuyin_app、migrator 及原 A-TECH-v1 test-only Policy/真实 owner 合成来源。零真实家庭数据、零生产数据库连接、零外部业务模型；禁止假造授权和成功。既有 cutoff 专项针对 purge，其成果继承但不等于 reader 验收。实际运行证据由获准 PR-2 隔离环境提供。命令及任务见 [Tasks](tasks.md)。

## 5. Mode B / Analyze 边界

PR-1 净差量严格为本目录 plan.md、checklist.md、tasks.md 及 .specify/implementation-ownership.json 的一条 EXACT 规则。不含 082 SQL、测试、G1、change-binding、Authority 或原冻结四件改动。有限 Analyze 仅对照原合同、草案、082 正式归属及实际候选；无新 Specify/Clarify。Audit 1 与 Planning Freeze 由计划 AI 2 对实际 Blob/Head 登记，不替代正式候选 CI 或独立治理核验。只有 PR-1 正式 CI、独立有限治理核验、协调窗口、Owner 合并、实际 Main 后验收及 082 EXACT 生效回读均满足，且 Owner 另行明确开发授权，才交唯一 PR-2。运行时 NOT VERIFIED，禁止据规划或旧 CI 关闭本 P2、开放 B/C 或生产处理。
