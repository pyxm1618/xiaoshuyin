# T007 完整复盘与后续行动｜有限实施 Plan

**规划状态** 供独立 Audit 1 核验。本计划与补充 Spec、Checklist、Tasks 共同收敛同一项业务交付。原 T007、09 和 GOAL-R 的验收条件照常适用。

## 1. 合成基线与业务范围

- Main 为 #358 合并提交 `9789add5c79d125eae40097b73be996d3c62effa`。继承已合并的 #345 / 054、#351 的有限规划、#358 / 073，及已有 T006 激活、062 事务约束、052 队列和 059 本人承诺 owner。原 OPEN 历史与已运行合同按原样继承。
- 任务映射为 Phase 4 T007，FR-004–007 / SC-002–003 / U13 / U15 / V1-C03/C09–C11/C20/C27/C28/C32/C37、V1-D29。原第 09 项需要实际家长明确确认、任务/随访、本人执行反馈及 Safety 中断。GOAL-R 需要准确 Plan 生效后查看原版本、复盘原 Goal 并确认真正可执行的下一步。 [原台账](https://github.com/pyxm1618/xiaoshuyin/issues/264) · [09 与 GOAL-R 开放回执](https://github.com/pyxm1618/xiaoshuyin/issues/264#issuecomment-7418004929)
- 保留原产品 §§2.9–2.13、23、Case E/G/H/I/J 和技术 §§6.7–6.8、7.3、9、12.8、24–25、28.4、29.2。使用同一业务命令交付 Complete 和三动作。候选 Mode B 仅因新增迁移必须先具备受保护 Main 的精确归属才分规划准入和实现。没有单独发布“仅 Complete 存一行”的技术切片。

## 2. COMPLETE 与历史合同

沿总业务合同 `CompleteReviewRequest` 在现有 `POST /api/v1/cases/{id}/reviews` 上加入严格判别分支，保留 OPEN 的既有行为、响应字段与严格校验。精确变更以补充 transport 合同为准。COMPLETE 使用 `operation`、`planVersionId`、`review:{id,version}`、`requestedNextAction`、`rationale`、`sourceRefs`、If-Match、Idempotency-Key。CONTINUE 还需要照护者明确提交真实下一节点的 `nextReview:{dueAt,timezone}`。ADJUST_PLAN 与 REASSESS 拒绝该字段。请求表达真实意图和来源，既有 Common Core 只执行 Owner 已证明支持且当前允许的动作。无依据、Owner 不可用、部分处理授权、会话/Case/Plan/Review 过期、相冲突的下一步使用既有 401/404/409/422 错误族。精确 409 code 和完整 response union 见补充 transport 合同，使用机器生成与实际 HTTP 严格比较。不存在第二个 Goal 写入入口。

- 按 Case、Family、Plan 原 id/version/hash、真实逻辑 Review ID 和开放版本绑定。完成形成同逻辑 Review 的单个后继版本，持久化已披露/许可使用的结果、理由和 exact refs，同时将 OPEN 修订在服务器内部标记结算。OPEN 快照、其 id/version/JSON/digest、原 receipt 及已记录的审计均保持原样。完成后允许在同一继续 Plan 上开启下一轮独立 Review。现有 service 的 history.items.length 门禁必须改为由 Case REVIEW phase 与数据库唯一未结算身份判断。OPEN 同键重放只核对收据指向的原快照和当前权限。新 OPEN 校验本轮精确证据和权限，避免把曾结算的历史或仅旧历史失去披露权当作当前已有 OPEN。GET 保留旧严格投影作为缺省，显式 `view=FULL_HISTORY` 后按确切版本展示同一逻辑 Review 的 OPEN 和完成历史。已获准同键重放返回相应原提交回执，重放前复核当前披露许可，当前 Case ETag 与历史版本分别表达。
- 技术候选复用 `reviews` 的现有逻辑 id/version 及唯一未完成约束。新增有据版本投影，保留原 OPEN 投影。现行 073 的机械分支要求 `completed_at IS NULL` 且不准 UPDATE，Forward 迁移同步修订 `reviews_mechanical_payload` CHECK 与 `reviews_history_immutable` 触发器。CHECK 明确区分 v1 OPEN 的合法时间状态与完成行所需字段。触发器只为已经写入准确完成修订、持有同事务 completion proof 的唯一命令允许原开放行 null→完成时间，且强制核验 v1 与 v2 的精确关联。普通 UPDATE、DELETE、第二次完成、其他字段变化及其他 scope 仍拒绝。先写完成修订，再以同证据关闭开放标记并执行动作，回滚时三者均撤销。约束必须证明人员、Family、Case、Plan、Review 版本、时间一致。禁止删除或放宽原 pending 唯一性避免并发双开。
- 原总合同允许完成理由独立失去披露权时，将整个 `completionBasis` 投影为 null；如果基础证据或其他保留字段本身会泄露受限事实，则 404。可读的历史仅受适用身份、来源和当前披露许可。当前专业执行资格失效不自动吞掉合法历史；也不能靠旧 receipt 重新开展执行。完成结果、公开理由中可披露字段和专业私有决策 proof 分开持久化。按技术 §7.3，完成修订保存由核验依据支持的 `outcome_candidate`，沿用现有受控值 `IMPROVED / NO_CHANGE / WORSENED / UNKNOWN`。未知与无变化保持区别，Review 写入不签发独立 Outcome。不得把缺字段、OPEN 的 NOT_ASSESSED 或无反馈写成临床改善。
- Phase 4 Complete 命令是本工程决策协调入口。在同事务按现有 Domain Policy、批准的 Intervention Review Criteria、真实有授权证据和已验证的用户确认，只允许已验证的请求动作。AI 候选可提供证据整理与建议，系统验证决定业务可执行性。普通复盘无逐次真人签批。无适用判据、发布或处理权时按受影响动作关闭。详见补充工程合同的精确输入、输出和期限/撤回约束。

## 3. 一次完成及三个实际去向

| 动作 | 原子结果与业务验收 | Main 真实缺口 |
| --- | --- | --- |
| CONTINUE | 在当前授权、仍 ACTIVE/CURRENT、原确认、选中干预/Goal/Formulation、Task 与保护条件均适用下，返回 EXECUTION，只保留同 Plan id/version/hash。必须取得用户实际同意并由现有业务 owner 可验证的下一节点，持久绑定本次 Review/原 Plan，按适用合同一次写新 schedule revision 与 singleton job。保留原已取消节点和 job，保留原任务与证实的执行历史。 | 053 现有 schedule insert guard 强制 due_at 等于初始 Plan review_at，062 只写激活 revision 1。原 COMPLETE 候选缺确认字段。V1 产品 §2.9、§2.12 与技术 §6.7、§24–25 允许本人在完成时明确确认真实时间与时区。由现有 Phase 4 命令按实际授权原子消费 `nextReview`，合法 Case 先进入 EXECUTION，再完成受保护 schedule revision 和现有 enqueue，任一步失败均回滚。该分支不从原 reviewAt、日历默认或 free-text 推算；保持原激活谓词，不增加任务或通知权限。 |
| ADJUST_PLAN | 有证据的实质调整走 REVIEW→PLANNING。准确原 Plan 停止普通使用并进入 PAUSED，旧任务和适用日程/job 按现有状态语义停止。原定义/计划/目标、执行行为和本人确认不改写。授权家长经既有 Proposal 使用此准确前任生成 DRAFT，经过自己的可行性答案与正式确认才能激活；旧 Plan 仅随这条 exact 继任成功进入 SUPERSEDED，方案失败不会恢复旧执行。 | 062 无受保护 ACTIVE→PAUSED，激活只查 previous ACTIVE；普通照护者 Proposal 在 057 写入非空的 `intervention_instance_id`，满足现有 `legacy_projection`，保留服务对 scalar 为 NULL 的通用计划的拒绝和精确前任校验。沿用现有 Proposal，在 062 以持久化 ADJUST 回执核对 PAUSED 前任的合法后继并在受保护事务锁定两者。新草稿由显式请求产生，Complete 无计划内容，不能在动作内自动创建已调整草稿。 |
| REASSESS | 主要问题理解出现有据实质变化，REVIEW→ASSESSMENT。准确 Formulation 与有效下游按复合引用和真实受影响源关系承接 NEEDS_REVIEW，已失效执行链停止。保持原版本内容，经现有 Assessment、Formulation 确认进入 GOALS。原已确认 Goal 标记 NEEDS_REVIEW，继续保留生命周期；本次动作不承诺同 Case 新建/替换已确认 Goal。 | 033/035/039/040 只承接现有精确依赖事件。沿其核心、保护及审计增加受保护的准确 Formulation 输入，复用现有 Phase 4 执行链抑制和 Scene 证据关联。不调用 054 SAFETY_HOLD 专属入口。实际输入、写入与回执及事务边界见补充工程合同。 |

## 4. 单一事务、专业 Owner 与准入

复用 Order 以真实 owner 核定的现有入口为准。沿 073 / 054 / #320 核定的 Account/session、Family、Case、幂等与 Plan/Review/Goal/Formulation、来源/Consent/Compliance/资格锁序，锁后重读源及版本，解决实际下游集合再写入。精确 Review 完成、Case phase+version、Plan/Task/受影响对象、schedule/job、audit/receipt 在同一 RC / 同一 PoolClient。新增 Phase 4 的授权动作与幂等命令候选 `CASE_COMPLETE_REVIEW`。签名域区别 OPEN、Completion 和既有 054/057/062，内部证明单次绑定操作、动作、身份、环境、原版本和全量依据的 digest；Case 依实际状态和证明消费，不信调用方的 phase/status、PASS、GUC 或 current_user。队列继续由现有 Drizzle pg-boss 事务 adapter 承担。关键看得见的写入、撤回和 deadline 采用原 Owner 确定的最后授权动作时点及事务结算边界。未知提交结果通过授权重试查准确回执。Safety 优先使用自身 authority。

- #320 (`e59a867ebc57898ba388b5afe6b8eeb78d6fbaa2` 的最新联合 Plan/Tasks) 负责 Catalog、Selection/Proposal、Feasibility/Activation、当前重放／投影／反馈的真实专业保护。与本线共享 `apps/server/api/src/services/caregiver-action-plan.ts`、`apps/server/api/src/routes/caregiver-action-plan.ts`、反馈回归及准确 Case/Plan/Task/Schedule／现有密钥行。#320 使用 075 预锁及定点期限这一能力；#320 保护既有写方。本线由新 Complete 命令验证业务动作及下一节点。继承 #354 / 072 内部 publication/Staff；016／D6 和独立资格、批准与来源 Owner 需交付真实的当前作用域、撤回及支持锁到结算的 protected use 协议。本线再按实际已合入版本确认调用接口和握手，禁止用测试夹具、点查证明或借入外层事务伪造 exact release 消费。共享生产范围由 #320 先完成并交接单一 writer，再进入 Complete 的可合并生产实现。独立业务规划、验收设计和路径核对可同步推进。
- [#360](https://github.com/pyxm1618/xiaoshuyin/pull/360) 只申请 `075_phase4_caregiver_protected_write_locks.sql` 的 exact registry。Main 与开放 PR 路径盘点可见 073 实体、目前已合并的 #359 准入保留 074、075 属 #360 候选。考虑单一新增候选 `db/migrations/076_phase4_caregiver_review_complete.sql`，路径/序号须由协调者在提交时更新库存并通过 Mode B 的 Main 精确准入后方可使用。当前 Main 无该路径的授权，候选名称不构成预约。历史 073/075 的归属和历史文件保持原样。复用既有 Review、私有 proof、任务、日程和 queue 表。私有 proof 的 operation/phase/review_version 约束显式区分旧 OPEN 与新 COMPLETE，仅在 COMPLETE 分支要求完成依据和动作效果身份。保留原 ACL、RLS、OPEN 不变式及单次消费。若实际证明该表示不足，先回到受影响的 Audit 1 和精确对象准入。本候选不预建保护表或通用工作流。
- 当前 registry 允许 Phase 4 的 caregiver service、route、contract schema/domain、随访 adapter，以及已共享的 AUTH、幂等、OpenAPI 组合和正式生成件。计划通过这些已准入本地入口和既有 owner 端口组合。 `packages/domain/src/problem-formulations.ts` 归 008/地基补救，`apps/server/api/src/db/drizzle-tx.ts` 归 009/010/012，不能将它们列为本线可写。若真实 consumer/transaction root 需要这些生产改动，先由现有 owner 提供接口或按实质依赖准入，保留原单一业务目标。无需改动主干四份 Authority、原冻结附件、已应用迁移。
- Owner 在完成有限规划复核、精确 path 生效且真实依赖可判读后明确授权。随后在一个消费 PR 做成 Complete 与三动作的实际业务测试及 Audit 2，合并后独立核验。真实专业/法务/生产批准及平台可用性以实际 records 作为放行门禁。

### 受保护接口与交付边界

| 能力 | 消费边界与真实前置 |
| --- | --- |
| Complete 动作依据 | 由 Phase 4 service 按原业务规则协调。CASE_OVERALL 的准确输入来自数据库和已确认请求，决定绑定现行 Policy/Definition/Scene release、精确 refs、授权主体和版本。规则、实际发布或必需证据不可用则拒绝。普通复盘沿用真实有权用户确认。 |
| CONTINUE 当前执行保护 | 在完成动作仍需要现实执行权时消费 #320 提供的 016/G1 exact published use 和现有独立证明。在本人明确确认下一节点以后，仅允许现有 Follow-up 作用域消费该节点。新时点符合业务规则，Case 真实转 EXECUTION 后，同事务写唯一新节点并 enqueue。 |
| ADJUST 正常调整 | Complete 只把获准的原执行停止并绑定前任；实际后继 Proposal、可行性、激活和现行 Intervention 资格走 #320 与 T006 同一保护，后继激活前无旧普通执行。STALE 计划和一个已经暂停的历史计划不会成为第二条任意创建后继的入口。 |
| REASSESS 精确下游消费 | 按补充工程合同中的现有复合引用及真实受影响源计算必要集合，以 076 的私有分支调用原域写入及审计，返回逐项真实效果。Phase 4 协调原责任方。同案 Phone Contract 仅在准确引用且受影响时写入。缺必须消费者或写入不完全则原子回滚。 |

## 5. 状态与交付证据

本次交付规划、影响范围复审与 076 唯一路径精确准入候选。工程合同及拒绝行为可独立收敛，后续共享保护实现须以 #320 实际合并版为准，Owner 批准仍独立。真实适用专业判据/批准版本、实际处理权、下一节点的用户入口与业务平台验收留待核实。09 与 GOAL-R 继续 OPEN，按原条件销项。worker 与外部通知沿各自责任边界。
