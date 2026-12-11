# Slice 36 · 结案会话到期的 HTTP 结果

## 限定规格

沿用 [Spec](spec.md) FR-001、FR-004、FR-005 与 AS-04、AS-05，[Plan](plan.md) 的 HTTP 和受保护事务，以及 [T3604](tasks.md)。家长已经过当前身份和作用域核验，若结案授权边界检查到会话已到期，仍返回冻结合同的 `401 UNAUTHENTICATED`，且本次结案没有提交。会话仍有效但已验签的写入凭证或签名密钥接受时限独立到期，沿用原来的 `5xx` 和全部回滚。原有结构、身份、授权、Safety、作用域、版本和事务一致性检查仍适用。

核对基线为 Main `67432e5b2159ac8423eee8a40d511fba062449bd`，迁移 083 Blob `d69a7e8bcac606dea1815acbaa0c22cb17fe201e`。#411 的 [真库 TCP 记录](https://github.com/pyxm1618/xiaoshuyin/blob/01d02fcb1615ce54c44eab93940926304f2545bf/tests/evidence/case-recurrence.json#L47-L55) 显示，2026-12-10 13:27:25.000 UTC，等待 Family 锁后的 036 会话到期用例返回 500，数据库报 `CASE_CLOSURE_ENVELOPE_EXPIRED`。后续复跑通过，原始失败仍成立。服务把签名凭证截止限制在会话截止以内，数据库验证时先查会话，随后在 Family/会员/成人资料核验之后用另一次时钟单查凭证，时钟跨过共同截止时落入内部错误。现有服务已把 `C3601` 映射为 401。

## 实施方案

唯一新增生产路径为 `db/migrations/086_case_caregiver_closure_session_expiry.sql`，归属 `036-caregiver-case-closure`。以同签名 `CREATE OR REPLACE FUNCTION` 修订 083 的四个现有函数。每个下列检查点在原核验位置新取一次 PostgreSQL `clock_timestamp()`，以同一个值先比较会话截止，再比较该处的可信写入截止。两个截止相等时均使用原闭区间逻辑，到达会话截止即 `C3601`。各检查点独立取时，继续覆盖其间发生的等待。

| 083 边界 | 实施要求 |
|---|---|
| `app.verify_caregiver_closure_envelope`，原 L315–329 | 保留最初的密钥可用性、验签、声明及账号/epoch 检查，也保留原账号会话早期检查。Family/会员/Profile 核验成功后，用该处同一时间先比 `sessionExpiresAt`，再比 `least(expiresAt, key accept_until)`。前者报 `C3601`，会话有效且后者到期仍报 `42501 CASE_CLOSURE_ENVELOPE_EXPIRED`。 |
| `app.commit_caregiver_case_closure`，原 L385–390 | 在原 Case/slot 条件及 Review 查询之后、事实写入之前，同一时间按顺序比较两项。保留独立可信写入到期的 `42501 CASE_CLOSURE_TRUSTED_WRITE_EXPIRED`、原来获取 Case 后的会话核验与 replay 路径。 |
| `app.guard_caregiver_closure_case_edge`，原 L107–117 | 先证实 `OPEN` primary 的合法关闭形状及精确 Case/Family、两版版本、前 Phase、当前物理事务的私有事实。只有精确匹配才会进入期限分类。会话到期报 `C3601`，会话有效但可信时间已到仍走该守卫原 `42501`。不存在匹配事实或形状不符时仍是原拒绝。读取仅限原匹配的两个期限。 |
| `app.assert_caregiver_closure_settled`，原 L223–228 | 完整 Case、Closure、事件、审计、回执和应停止随访的提交一致性先核验。最终同一时间先比会话，再比可信写入截止，分别保留 `C3601` 与 `42501 CASE_CLOSURE_TRUSTED_WRITE_EXPIRED`。 |

保持 083 原件及已上线迁移账本、现有签名协议、函数属性/owner/ACL、触发器、锁顺序、RLS、表和投影。每道时间检查在已有授权阶段发生，且依据当时的 PostgreSQL 时间。继续使用现有 TS/HTTP 映射、回执的 post-COMMIT 披露限制及精确幂等。085 所拥有的三个私有 Closure 事实字段消费口和迁移编号保持原约定。当前窗口内按协调顺序联验 085，086 的规划、路径准入与基于 083 的定向验证可独立推进。

## 最小验收与交接

- 会话到期组。在真实 TCP HTTP、PostgreSQL 18 及非 owner runtime 下，用真实 Family 锁复跑原回归，证明正向准入后的会话截止与共同凭证截止命中 `401 UNAUTHENTICATED`。用真实锁或已有隔离测试屏障覆盖更晚的写前和提交检查到期，并核对数据库错误类别。若 `COMMIT` 已成功后会话才到期，沿用当前不释放回执或 ETag 的边界，提交过的历史保持真实。
- 内部期限到期组。沿用已有 Review 和业务审计锁的两个实测对照。释放屏障前用 PostgreSQL 时间确认家庭会话仍有效且可信 deadline 已到，响应仍为脱敏 500。另验有效凭证可正常关闭。同一获准账号更新会话或恢复有效的受信凭证后，原键应只允许一次有效提交。合法重放仍读原回执。
- 两组在提交前失败都须有精确 Case/版本/primary、Closure、Case 事件、业务审计、成功回执、普通 schedule/job 的数据库前后对照，证明无部分持久化。检查已关闭历史及无关 Case 不受影响。原 083 的实测临界失败保留为红证据。候选须另有稳定的数据库函数定义或可控执行证据，能验证四处期限判定只用各自一次的当前时钟，并保留结构/权限优先顺序，避免只凭间歇性用例复跑通过。

- [ ] T3604 修复证据 [REQ:U16 V1-C18/C20/C21 FR-001/004/005 AS-04/05 SC-002] 在授予开发权限后，先记录旧 083 及候选 086 的针对性对照，再通过唯一新增迁移修复。保留原先的真实事务回滚、提交确认丢失和授权回放检查。允许复用已有 036 DB、TCP HTTP 与 architecture 测试文件，以及必要的 G1 清单和实际 change-binding。 [VERIFY:`bunx vitest run --allowOnly=false tests/integration/case-caregiver-closure.test.ts tests/db/case-caregiver-closure.test.ts tests/architecture/case-caregiver-closure-boundary.test.ts tests/db/migration-atomicity.test.ts`；按现有 runner 在空库和含 083 历史的已填充库升级，重跑 `0 new`；比对函数属性/ACL、083 ledger 和 OpenAPI；合并候选含 085 时联跑 `tests/{db,integration}/case-recurrence.test.ts`；通过候选正式 CI 和独立 Audit 2]

本次规划候选只提交本附录和一个 EXACT 所有权条目。用原规划与本修复附录做 Audit 1 和精确冻结。路径准入在 Main 生效并收到正式开发授权后，由原 036 开发员实施。回报修复验收、独审和后续合并证据。
