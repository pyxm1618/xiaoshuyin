# Slice 36 · 本人主动结案历史核对分析

基线为受保护 Main `0936da22c0b6a08b42bef76d7ac9b20ae168c1b3`，Tree `305c3b97c7f44f28e47721dff15148d95cd61145`。 [Spec Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/428#issuecomment-7639033436) 的规格 Blob `b4063701a56b73bad7bda4f60050f3ffcc745108` 和四份 Authority Blob 一致地沿用。 [Plan](plan-withdrawal-history.md) · [Checklist](checklist-withdrawal-history.md) · [Tasks](tasks-withdrawal-history.md) · [单操作合同](contracts/withdrawal-history-api.openapi.yaml)

## 归属与授权面

- 002 给 `xiaoshuyin_app` Case events 的 SELECT 和 Family RLS。083 的 event guard 对照私有 Closure 的 event ID、Case/Family、Account、事务、版本/原因和发生时间，禁止另造同源事件。086 保留事实格式和已写历史。现行 085 从旧闭案创建关联新案，旧结案状态和版本受守卫约束。 [002](../../db/migrations/002_case_core.sql) · [083](../../db/migrations/083_case_caregiver_closure.sql) · [085](../../db/migrations/085_case_recurrence.sql) · [086](../../db/migrations/086_case_caregiver_closure_session_expiry.sql)
- 先前评论的 Mode A 判断只核到了数据库读权和 036 已有 HTTP 归属。静态守卫 R4 将应用层的家庭表查询放在 `packages/` 数据访问边界。现有领域事件 reader 固定服务评估、节点或 Memory 来源，`packages/domain/src/cases.ts` 的具体归属是 002。用 Mode B PR 1 补唯一一条 036 EXACT `packages/domain/src/caregiver-withdrawal-history.ts`，保留冻结用户语义和旧归属。原 036 route、service、schema 与三条已共享的 OpenAPI 路径逐一匹配。PR 2 用现有精确领域模块的相对 ESM 导入先例，避免扩展公共导出。 [R4](../../scripts/guard-static.mjs#L112) · [Main 归属](https://github.com/pyxm1618/xiaoshuyin/blob/0936da22c0b6a08b42bef76d7ac9b20ae168c1b3/.specify/implementation-ownership.json) · [领域导入实例](../../apps/server/api/src/services/intervention-definitions.ts#L15)
- 当前读授权已在 `withAuthorizedCaseRead` 锁住 Account、Person、Family、Membership 和 Case。036/037 写路径先取合规资料锁再取 Case 锁，新读路径的资料锁采用同一整笔重入可识别的 NOWAIT。用 #415 已有数据库生效时钟、Compliance 来源谓词和 #416 释放末端检查，覆盖真实合规失效和序列化边界。以原 Account 及当前有效的一对一 Account/Person 联合确认本人，现有身份绑定协议只允许未绑定 Person 首次绑定。 [Case 读边界](../../apps/server/api/src/auth/case-read-release.ts) · [#415](https://github.com/pyxm1618/xiaoshuyin/pull/415) · [#416](https://github.com/pyxm1618/xiaoshuyin/pull/416)

## 跨工件与验证对账

| 冻结要求和验收 | 规划落点 | 实施任务与取证终点 |
| --- | --- | --- |
| FR-WH-01 · AS-WH-01/02 | 锁内 Account/Person、Case/Family、可核实成人资料、本人事件、释放。 | TWH01–03，当前新会话读回，其他身份、现有读权但非本人、过期及撤权先后均有明确判据。 |
| FR-WH-02 · AS-WH-01/02/03 | 原事件原因和时间、唯一匹配、002 的原 Case 当前关闭版与 085 旧案保留。 | TWH01–04，原关案回执、历史 083/086 数据、更新晚于事件及独立 UNKNOWN 对照，异常不降成正常空缺。 |
| FR-WH-03 · AS-WH-01/02/03 | 独立 strict GET，Bearer，最小响应、缓存、遮蔽、真实失败，原 GET/POST 延续。 | TWH01–06，实际 TCP、同案和异案快照、合同与生成件、正式候选回归及独立实施审计。 |

三条冻结要求和三组验收均已逐项交叉核对。表内实测继续按待实施登记。

## 并行合流

| 候选 | 已核共享边界 | 合流条件 |
| --- | --- | --- |
| [#425](https://github.com/pyxm1618/xiaoshuyin/pull/425) `0aad95735ed2fe17adf5e492bd6da5dedd6da46b` | 生产差量在 Phase 4 的任务/回访读，overlap 为 OpenAPI 装配、两份生成件、契约检查和 G1 清单。未改 036、事件守卫或 Case 默认三项读取。 | PR 1 规划文件和独属准入可各自处理。PR 2 窗口按实际基线从合流源码重生 OpenAPI，复验 #425 按需操作及原默认操作，G1 按真实测试文件刷新。 |
| [#426](https://github.com/pyxm1618/xiaoshuyin/pull/426) `8f8189e5127a19da0a048606d593e3c1d636ba4f` | 准入候选共享归属表。038/034 现有九条新增归属或精确共享扩展不覆盖 036 reader。038 后续实施涉及 OpenAPI 与 G1；034/012 后续实施涉及 G1。089/090 不被本段读取依赖。 | 同窗口按实际 Main 保留表中双方精确规则。038 的附加投影和 034 专门 A1001 来源各自验证。036 无迁移序号。 |

下一次实质合流时核查共享文件与本段路径的实际差量。合入前仍需准确候选 CI 与 Audit 2。正式环境和家庭用户验收另行记录。
