# Phase 4 家长自愿暂停与恢复｜Analyze

本记录核定 [Spec](spec-voluntary-plan-pause.md)、[Plan](plan-voluntary-plan-pause.md)、[Checklist](checklist-voluntary-plan-pause.md)、[Tasks](tasks-voluntary-plan-pause.md) 与有限准入的交集。冻结范围仍绑定 Spec Blob `69c00b034f68566ab14b997f515a6bd49b57ba30`。

## 实际前驱与差量

#370 已受保护合入 Main `0feb3d9cccf6197bcc3fa90ab3e6a4ef2db91c43`。其单父为 `af01e1d932ba5b3c9a8cece1f272f1bf7c21701a`。独审签发 Head `9a36945f594a935f20b8a9c02631c821a1cfbd09`，实际 PR CI checkout `18017e111b1c8f37de730007bcffa2a6a3ac83c8` 的双父为上述签发 Base 与 Head。三树均为 `150a84e57b4364b43e49f839b40c6c6da51b8039`。原 23 文件 561 项及全部正式候选的结论以该独审回执为准。Main 收尾另核实际运行状态。 [#370 最终签发](https://github.com/pyxm1618/xiaoshuyin/pull/370#issuecomment-7606156031) · [Main CI](https://github.com/pyxm1618/xiaoshuyin/actions/runs/48688036841) · [Main Spec Governance](https://github.com/pyxm1618/xiaoshuyin/actions/runs/48688036823)

从原规划输入 `4e5b2d5f` 到实际 Main，逐文件核得 073/075/076、Review 路由/服务/领域/schema、保护与队列、Compliance repo、Case 返回源、OpenAPI Review comparer、T007 核心两套用例、AGENTS 与四份 Authority 共 20 个相关 Blob 一致。生成的六个受影响路径及 16 个 Review components 逐个结构相同。相关共享变化是复发的注册/授权/幂等和 OpenAPI 收录，Staff 会话与孩子签署分别走其原合约。实际 Main Registry 相对 `4e5b2d5f` 的增量为 #412 对 086 的准确准入。

| 实际边界 | Main 锚点与本包决定 | 清单 / 任务 |
| --- | --- | --- |
| 复盘结算与历史 | 076 Blob `eb1c2a983df9358483b34bbcf80cf0afa8855cc2` 的 completion CHECK、默认/显式 history、pending reader 和 `guard_review_history` 分别服务三动作 v2、原 v1 和事务内标记。新增 PAUSE v2 的单独形状及私有证明，按独立读分支披露；否则紧凑 PAUSE 数据进入旧 FULL_HISTORY 会违反原响应 schema。测旧 COMPLETE 和 Pause 的结算互斥。 [076 读与写守卫](../../db/migrations/076_phase4_caregiver_review_complete.sql) | C03/C06 · VP2 |
| Case、Plan 与调度 | 076 的 `guard_case_review_edge` 的 REVIEW 推进分支只消费原 COMPLETE 结算，生命周期只准原 ADJUST 的 ACTIVE→PAUSED，053/075/076 schedule/job 守卫只认激活及 CONTINUE。087 必须针对 PAUSE/RESUME 各有精确 proof 分支。所有定向替换以实际前驱约束为基准，保留 RLS/ACL/Owner。 | C03–C05/C07 · VP1–VP4 |
| 旧任务和日程 | 原 OPEN 已取消本 Plan 节点，且只匹配同 schedule/revision 的 pg-boss 工作。Pause 可观察到零额外取消，同时仍须暂停 Task 并结算；已交付的本线入口是普通随访 producer。恢复成功后，同版 Task 从准确 Pause 效果内恢复，新的普通节点在已有 enqueue 上结算，旧取消限制仍由状态和 schedule/revision 身份维持。 | C04/C06/C08 · VP2/VP3 |
| 可达回读 | `getCaseReturnSummary` 仅从当前授权 Case 读取，没有可用 Plan ID。现有 `latestCaregiverDraftVersion` 和 `readExactCaregiverDraft` 是确切版本来源，Review 走现有 owner 签名读，新增 opt-in 仅在本案本人范围查找。原 GET 缺 Plan ID 时沿 422。 [回访路由](../../apps/server/api/src/routes/cases.ts) · [Plan reader](../../packages/domain/src/caregiver-action-plan.ts) | C01/C02/C06 · VP2 |
| 恢复后的 GET | `matchesCurrentValidation` 现以激活版本 +1 判当前可行性，恢复会合法推进 Case version。只在 Plan read 用当次结算的 Resume 版号与原确认 digest、实时保护一起判断；原 Feasibility/Confirm 和激活判据各用其原规则。未具备当前证明时状态可回看，当前可行性和执行动作关闭。 [服务投影](../../apps/server/api/src/services/caregiver-action-plan.ts) | C02/C04 · VP3 |
| 回执与并发 | 076 把成功回执和 proof 的持久快照、Case version、当前权限绑定，HTTP 当前 ETag 表达当前 Case。新增命令分别沿原授权读回、锁和 receipt 表，同键读取、未结算竞争和已消费新键使用该事实判断。核对照护者正常路线与原 Safety/Consent 序列化。 | C05/C08 · VP2–VP4 |
| 当前执行保护 | production `registerCaregiverActionPlanRoutes` 未组合有效保护 provider，现有 Check-in 与 CONTINUE 保留 TEST_ONLY 物理事务执行守门。工程正例可以复用 `withProtectedUse` 和原合成路径。真实保护未验证时，Resume 目标为空、提交不可执行，已授权历史仍可回看。调整与重评需要自己的路径和证据。 | C01/C04/C11 · VP3 |

## 最小准入与交接

- Main 迁移已实际至 `085_case_recurrence.sql`。#412 已将 `086_case_caregiver_closure_session_expiry.sql` 分配给 036，#416 的实际 diff 已含该文件。检查当时所有四条开放 PR #413–#416、Main 注册表和活跃 036/037 规划树，只发现 086 在途；087 在当前 Main、开放候选及相关计划均无占用。拟定 `db/migrations/087_phase4_caregiver_voluntary_plan_pause.sql` 的单个 EXACT。 [#412](https://github.com/pyxm1618/xiaoshuyin/pull/412) · [#416](https://github.com/pyxm1618/xiaoshuyin/pull/416)
- 在 Main 逐项核对 Plan 列出的四条 Phase 4 EXACT 与六条 SHARED 路径，均授权 `phase4-caregiver-action-plan`。旧队列 producer 直接复用。R4 禁止从应用层直接查 `person_compliance_profiles`，保留已准入 Compliance repo 的锁定读。新的精确 Phase 4 SQL 在真正认证的事务里核验成年来源、minor mode 和数据库生效时间。因而没有申请合规、Case 或 016 的生产路径。
- 087 只在未来实施 PR 添加，收紧或扩展现有对象的相应分支，便于保持 076 原账本。权限边界来自 Main 生效的写入所有权，须在实施与合并窗口重新对照 086 的实际顺序及合成前驱。086 的实际文件、验证和交付继续由 036 负责。#413 先完成审核及准确准入。
- 规划门禁账本合计 11 项。C01–C08 的规划证据齐备。C09–C11 等待相应真实条件，其中 C09 还须确认 #370 Main 收尾、规划签发与准入，C10 需开发授权及 P1–P5 实测，C11 由既有生产和平台责任线核验。已拒绝或迁离的项为零，未逐项收录的项为零。对 C09 的收尾回执和规划签发逐条绑定 Head/Tree 后再更新可执行状态。

本轮变更仅规划文件和一条待准入权属候选。现行评估、关案、复发、Staff 与通知按各自的 Owner 和证据入口交接。
