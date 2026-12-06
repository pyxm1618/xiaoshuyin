# T007 / OR1–OR4 开发记录（未交付）

## 授权与冻结继承

Phase 4，Mode B PR2，继承已合并 #351 的有限 Planning Freeze / Audit 1 和 Owner 本轮开发授权。消费 #345 已正式合并的执行反馈；不接管 #320，不改 #354、Authority Docs、原冻结附件、Ownership Registry 或历史迁移。

- Main / PR1 合并：`2c0265b36798fd2c99fe606d7fed71f5c078188f`。
- #345 合并：`3367fe9cf457240c1b953737effa3c1417856c73`。
- 开工 Main 六项 CI：CI `47494048014`、Spec Governance `47494047977`，同 Main Head、attempt 1、全部 SUCCESS。
- Spec `6959a42d6fd20070435ef0d7203e578b08ac288f`；Plan `0d24c3474dd45ee0192f76a5ca0460e65c43281d`；Checklist `30c97ef11db43415159dd65e265f730effa62d32`；Tasks `334458b3551cf605fcff8a2c2c537c060e37d818`。
- Open/Read MD `7d72ab592b2a5470461d32eac7b8268276d82ed6`；YAML `90965b075ff335b69393646bb8abb2be6b228199`。

## 实现范围与追溯

FR-004/005/006/007；U13/U15；V1-C03/C09/C20/C25/C27/C28/C30/C32；V1-D29；技术 §§6.7/7.3/8.4/9/25。

- OR2：唯一 forward 073，三 scope 通用存储、typed subject / immutable history、CASE_OVERALL 私有签名 reader / commit / physical-xact proof、唯一受保护 Case phase 边、exact schedule/job 抑制。
- OR3：仅 CASE_OPEN_REVIEW 新 action；strict OPEN 与 exact GET；原 Formulation/Goal/Plan/执行来源快照；权限先于 receipt 重放；无专业分类与 Complete。
- 真实源资料的原始作者与 CASE processing gate 分别核验；没有把反馈专属监护来源规则扩成 Formulation 披露规则。
- Append-only Dialogue / Scene Artifact 不使用需要 UPDATE policy 的 FOR SHARE；Artifact composite FK 取得真实 identity KEY SHARE，源可变行/profile/Case 仍经既有 owner 锁与复核。
- 独立限定 OpenAPI 3.1 比对保留所有 bounds、枚举、null、nested conflict 条件；只列明 Audit 1 已记录的确切 UUID/UTC pattern 差异。既有通用 normalizer 不放宽。

## 当前真实验证（不是 OR 全覆盖）

隔离 Node 26.13.0 / Bun 1.4.4 / PostgreSQL 18.7；HTTP 使用 Fastify listen + fetch TCP。测试权限/专业材料仅 isolated fixture，不作正式临床或生产批准。

- 开发前原 T007/T006/反馈/queue：7 suites、196 tests PASS。
- 新真实 PG/HTTP RED：缺表/函数/路由；RO01 经普通 HTTP Goal→Plan activation 后因缺 Review route 实际 404。
- 开发探针：20 tests PASS，覆盖 RO01、部分 RO03/04/05/06/08/10，包括真实并发与五个提交点注入全回滚。
- 通用存储探针：真实 S15 anchor/selected target + Contract identities，同 Case 三 scope / nullable Plan / Review v2 / 原记录不变 PASS；仍需补齐 RO13/14 全部负例与修订历史。
- strict OpenAPI generation/equivalence PASS；完整 typecheck PASS；static guard PASS；比对器约束负测 14 tests PASS。
- Main+正式054→073 的实际 migrator 升级和 NOOP 已运行；最终候选仍须 fresh matching migration / clean install / checksum matrix / 完整回归。

## 仍未满足的交付门禁

技术交付 **NOT VERIFIED**。OR1–OR4 不销项，T007 不勾选。RO02/03/04/06/07/08/09/13/14 的完整边界与 race / expiry / source withdrawal / history / clean upgrade 矩阵仍需收敛；完整 verify-all、PR2 exact-head 六项 CI、全新独立 Audit 2 及 Owner merge/post-merge 尚未完成。

09 / GOAL-R：Complete、CONTINUE、ADJUST_PLAN、REASSESS、next-node / affected consumer 仍 BLOCKED，未在本 PR 实施；无提醒 worker、外部通知或专业判断 producer。

TASK PROVENANCE REGISTRATION：NOT REGISTERED；PROFESSIONAL / LEGAL / PRODUCTION APPROVAL：未声明，本技术实现不代替这些门禁。PR 保持 Draft，不请求合并。

## 接管候选验证记录

接管基线为 PR Head `4805dda94318e5ba966fb901a95e89091311abf2`。原工作树有四份未提交测试改动，快进后完整继承。最终以精确候选、正式 CI 制品和独立 Audit 2 为交付依据。

- 失败来源为 [正式 CI 47503091430](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47503091430)。全量制品有 20 项失败、12 个文件。旧清单缺 073 的 7 个 SECURITY DEFINER 签名、2 张强制 RLS 表及对应策略、1 个事件及 1 个命令、2 个 API 操作及 10 个公开 Schema。历史数据库负测仍要求 073 应用之前无 Review 表和私有 proof，ACL 逐对象核验。
- RO13 在真实双选目标上复现旧 073 接受不完整集合。修复后，按锁定的当前选择核对完整集合和 revision，拒绝遗漏、重复和错误 revision。只修改现行 073，未修改历史迁移和冻结附件。
- PostgreSQL 18.7 上验证 clean install、包含正式 054 的 pre-073 实际迁移、整份历史 ledger 原样保留及 NOOP。隔离数据库实际应用 #239 的旧 054 后，正式 runner 以 `MIGRATION_CHECKSUM_MISMATCH 054_phase4_caregiver_checkin.sql` 拒绝，ledger 字节一致，Review 表未出现。此旧 checksum 仍没有升级桥。
- 新增真实 TCP 验收包含已到期 / 缺日程、NEEDS_REVIEW、未确认草稿、完成或错配 job 保留、同键并发原 receipt、来源有效期及 DECLINED 原值、通用 Case Review 隔离、会话在 Case 锁等待期间过期、真实 Safety Hold 已生效时拒绝，以及包括 pg-boss job 在内的提交点回滚。

原业务 09 / GOAL-R、专业、法务和生产批准维持前文记录。此记录不替代逐项验收、正式六检查、全新独立 Audit 2 或 Owner 的合并决定。

## 独立 Audit 2 首轮整改

独立审计在候选 `12081ba0681501c0494445a71394b3058d752eee` 发现四项阻塞。该候选六项正式 CI 成功，审计发现仍阻止交付。

1. WAITING/CLOSED 使未列于冻结 409 Schema 的错误码进入严格序列化。Open 现在把除 Safety Hold 外的非 OPEN 状态映射为 CASE_NOT_CURRENT。
2. 合法 Checkin 历史可超过内部签名包上限。Open 的签名只携带 PostgreSQL 正规化完整依据的摘要，073 在同一事务独立重建、核对摘要并存原始全量快照。真实 TCP 回归覆盖超过 1 MiB 的合法历史及原样重放。
3. 073 只守住了 EXECUTION→REVIEW 的一条边。现已拒绝直接 INSERT REVIEW 与从其他前置 phase 跳入 REVIEW，同时保留原 EXECUTION proof 和既有同 phase 操作。
4. Formulation 以显式引用对标记冲突时也需要解析其当前组成员。服务和 073 均核对完整成员。回归覆盖 Evidence owner 加入的第三成员和开立后增加成员时的整条历史拒绝。

整改候选需要同轮完整正式检查和独立复核。冻结合同、历史迁移和 Main 合并授权不变。
