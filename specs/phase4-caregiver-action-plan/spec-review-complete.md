# Phase 4 / T007 完整复盘与后续行动补充 Spec

阶段：Planning AI 1 的有界 Specify / Clarify 候选，供 Planning AI 2 继承。实施、生产与真实业务验收状态待证。范围是已生效的家长自执行 ACTION_PLAN 的 CASE_OVERALL，包含 Review Complete、CONTINUE、ADJUST_PLAN、REASSESS 一个交付。原 Spec、原 T007 VERIFY、09／GOAL-R 全部保留。

## 来源身份

- Main / #358 merge 为 `9789add5c79d125eae40097b73be996d3c62effa`。继承已合并 #345 执行反馈、#351 有限准入、#358 Open/Read、三 scope 通用存储、真实权限与事务防线。
- V1 产品 Blob `139cbe39153fcc5303b46a9d0f2b77e37a547030` §§2.7A、2.9–2.13、18、23、27 Case E/G/H/I/J，U13/U15、V1-C03/C09/C10/C11/C20/C24/C27/C28/C32/C37、V1-D29。V1 技术 Blob `f84ed89710bf040500f520e5b6e82362c2cd5a26` §§6.7–6.8、7.3、9、12.3B.6、12.8、23–25、28.4、29.2。
- 原 Phase 4 Spec `6959a42d6fd20070435ef0d7203e578b08ac288f` FR-004–FR-007、SC-002/003；Plan `19a357a19d215f62867927196e9beb4738c1f3df`；Tasks `c87be33fe3184b43c23020f7739ec3e924b75406` T007。总合同 MD `d9a72fc373744fa39cebe34518cbe7377917faba`、YAML `bf05e22ca475575c230599e18459a41507753169`；Open/Read 有限合同 MD `7d72ab592b2a5470461d32eac7b8268276d82ed6`、YAML `90965b075ff335b69393646bb8abb2be6b228199`。
- #320 联合规划 Head `e59a867ebc57898ba388b5afe6b8eeb78d6fbaa2`，联合 Plan Blob `629e23ca37849d0b82ce8056b79f4d7711c0ec4f` §§1–5、联合 Tasks JT01/JT02。#360 Head `10c4582966d9eccbdcb54730324c717aa1551dc5` 的唯一增量为 `db/migrations/075_phase4_caregiver_protected_write_locks.sql` 的 Phase 4 精确准入申请。

## 本轮有界要求

| 编号 | 必需行为 |
| --- | --- |
| TC-R01 完成的身份与证据 | 经验证的本人、当前存在的 Family、可推进 Case、原已开立 CASE_OVERALL Review 和 exact Plan/Goal/Formulation/参与及任务责任均须可证明。用原计划的基线、问题理解、目标、计划、实际执行、观察变化及保护条件形成可追溯结论。保留执行不足、负担、协作、选用不当、原问题不完整或新问题、改善、无明显变化、恶化或证据不足等适用事实。每项可披露证据保留原来源、作者/主体、类型、时间/版本、冲突和许可状态。原 Checkin、Evidence 与 OPEN 的历史内容、receipt 和摘要不可改写。 |
| TC-R02 请求与动作权 | 沿用原总 YAML 的严格 COMPLETE 分支候选：`operation`、`planVersionId`、`review: {id, version}`、`requestedNextAction`、`rationale`、`sourceRefs`，保留 Case If-Match 与 Idempotency-Key。候选增量仅在 COMPLETE 的 CONTINUE 分支要求 `nextReview: {dueAt, timezone}`，由已认证家长在该次请求明确选择并确认实际复盘时点与时区。COMPLETE 的另两个动作拒绝该字段，现行严格 OPEN 请求形状沿用。提交表达本人意图和资料，服务端根据已适用的真实判据、Domain Policy、证据和有权用户实际确认验证动作，以单一 Common Core Case owner 执行合法动作。请求、理由、到期、已读、模型建议均不能单独创建权威结论。派生状态、动作权限及目标 phase/status 不能由客户端自报。 |
| TC-R03 CONTINUE | REVIEW→EXECUTION，保持同一原 Plan 的 ID/version/hash/原确认，核当前执行依据未变且可用、专业/适用保护事实及授权正常。校验并在同一成功事务持久化家长在本次 CONTINUE 明确确认的 `nextReview`，生成点名当前 Review、原 Plan 和合法业务时间的实际下一复盘节点。时间保存可审计的 UTC 瞬时与时区，业务时间应符合适用已获准规则。原 OPEN 已取消的 schedule/job 保持历史。需要入队时，新的精确 schedule/revision/job 由现有同库能力与本次确认产生，重复请求最多一次。缺时点、缺时区或时点无效则拒绝。原日期、默认间隔和相对当前时间的推算均无权代替此确认，也不产生外发提醒授权。达到下一节点后，能够在同一 Plan 上合法开启第二轮独立 Review，保留首轮 OPEN 和完成历史。 |
| TC-R04 ADJUST_PLAN | 支持实质调整的依据已获适用规则支持，REVIEW→PLANNING。按已要求的暂停旧执行语义保护原 Plan，旧任务、计划、确认、历史时间和退出前权限基线可追溯；停止原普通执行及其适用工作。后续由既有普通 Plan Proposal 在核对该次 ADJUST 完成回执、原 PAUSED 版本与 exact predecessor 后创建合法后继草稿，再走现有正式可行性和本人确认流程。保留原版本关联，新的执行须有新的真实确认。用户成功场景必须到达合法后继版本流程。 |
| TC-R05 REASSESS | 主要问题理解存在有依据的实质变化时才允许 REVIEW→ASSESSMENT。在当前依赖图与实际 Owner 保护下，识别并实际持久标记受影响的下游对象为 NEEDS_REVIEW，阻止已失效执行依据继续被消费，保留无关对象和所有历史。按实际关联判断 Goal、InterventionInstance、PlanVersion、Task 和适用同案对象，维持已有 Phone Contract/其他 Review 的独立身份与作者权，并由其正式 Owner 处理确实受影响的对象。后续走正常 Assessment 与 Formulation 确认进入 GOALS。原已确认 Goal 保留在历史与原生命周期。替换已确认 Goal 属现有 Goal 权威的后续动作；本次 REASSESS 到 GOALS 阶段为止。 |
| TC-R06 历史与结算 | 当前授权优先于历史和重放。成功完成产生可辨别的精确 Review 完成版本/结果和可授权的 completionBasis，原 OPEN、曾返回 receipt 以及旧 Plan 历史保持可重放。完整公开联合用现有 OPEN/GET 兼容、历史响应和最小披露；基础必需源不可披露沿用现有 404，原总合同定义完成理由独立不可披露时可置 null，具体投影须再被冻结。任一实际动作 Owner 缺失、冲突、撤回、到期或事务失败，原始记录、Plan、Case、下游、schedule、job、审计和幂等 receipt 无普通业务部分成功。已有 Safety 专属命令仍可独立抢占。 |

文义澄清：Review 结果和 Outcome/Closure 保持独立。Case H（一个指标变好但保护条件恶化）不得成为自动 IMPROVED 或无依据 CONTINUE；Case G 需能区分执行行为与负担；Case J 没反馈保持未知。A5001/A5002 的通用独立 review scope 及各自授权不因 CASE_OVERALL 改变。其余六种动作保持技术 §6.8 的原既有权威命令，保留原有提醒 worker 与外部通知职责。没有新产品规则、模型判据、分数、量表、业务周期、法务要求或专业发布流程。

## 依赖与分工

1. #320 联合线交付现有 Catalog、Selection/Proposal、Feasibility/Activation、当前 Replay/Projection/Feedback 的同 `PoolClient`、RC 拥有者保护。075 特定于 054/057/062 写方、key pin、时间、现有队列使用及 receipt 边界；已合 #354/072 解决内部 publication/Staff 部分，独立资格、批准与适用状态仍需要各真实 owner。#320 尚不提供 Complete 专业决定、CONTINUE 下一节点或 REASSESS 消费者。两线已知重合为 `apps/server/api/src/services/caregiver-action-plan.ts`、`apps/server/api/src/routes/caregiver-action-plan.ts`、反馈联验与 073/075 访问同一 Case/Plan/证据链。继承 #320 实际可用的同 client、exact proof/期限/撤回契约后再开依赖该能力的生产路径。Complete 规划可先完成；合并继承 #320 后由唯一 writer 有界核对对同一根与语义的影响。075 及其独立准入保持 #360 的责任。
2. 业务依据沿用《总产品需求》、V1-C24/C37、原 Domain Policy 与已审核 Intervention Review Criteria。由 Phase 4 command 校验规则、证据、权限和真实有权用户确认，AI 候选没有写权限。普通复盘无逐次真人签批要求。判据不适用或缺实际批准时相关动作不可用。专业输入与拒绝行为、审核版本和撤回边界详见补充工程合同。
3. CONTINUE 复用原 COMPLETE 请求入口，由同一次已认证操作提供 `nextReview` 的具体时点和时区，按 V1 产品 §§2.9、2.12 及 V1 技术 §§6.7、24–25 的同库 Schedule 合同记录实际确认链。单独的既有 UI、API 或预约 Owner 不构成前置条件；实际已获准的专业判断、Plan 保护事实与当前处理授权继续适用。旧生效时的一次 `reviewAt` 仍属原计划历史。
4. ADJUST_PLAN 的实际缺口在 062 的生命周期守卫和激活：当前没有 ACTIVE→PAUSED 的合法动作分支，后继激活只承接 prior ACTIVE 的替换。普通家长计划经 057 写入非空标量 `intervention_instance_id`，满足 `latestCaregiverDraftVersion` 的 `legacy_projection` 判定。沿用普通 Proposal，保留 `caregiver-action-plan.ts:592` 对无标量投影的拒绝及 :593 的精确 predecessor 校验；仅在核验同次 ADJUST 完成回执、实际 PAUSED 原计划及准确后继关联后，承接受保护的新确认与激活。
5. Phase 4 协调现有 Common Core 与 Scene 责任方，从准确的已变更 Formulation 事实和合法源依赖计算受影响关系，沿 033→035→039→040 的现行传播体系增加最小受保护分支。复用各域身份、写入约束和审计。同案独立对象和历史不批量失效。确切关系、锁序、消费入口、同事务回执与 076 范围详见补充工程合同。
6. 后端候选验收、真实专业/法务门禁、实际平台证据和 09/GOAL-R 销项分别记录。仅机械或合成通过不足以证明本轮用户闭环可投入实际运行。

## 补充验收场景

- TC-AS01 合法家长通过真实 HTTP 和 app-role PostgreSQL 从正式激活、已开 Review 到真实证据输出与经支持的成功动作。核对三条动作的完整状态、exact ID/version/hash 和中途授权放弃；Case H、G、J 与独立 Safety 抢占分别有明确观察，未知或缺依据不能冒充改善或选择下一动作。
- TC-AS02 CONTINUE 正例保留同 Plan，证明实际约定节点在同一次成功操作后读得到，随访适用时仅一条新 revision/对应 job，旧日程与 receipt 原样。缺少明确时点或时区、时间无效、绑定其他 Plan，以及在 OPEN 或其他完成动作附带 `nextReview` 的请求各失败。
- TC-AS03 ADJUST_PLAN 正例真实停止旧执行、保持回读原记录，走到合法关联的新草稿、新本人可行性回答与新确认。旧确认或旧 Task/日程不得启动后继；不改现有 Goal 入口。
- TC-AS04 REASSESS 正例生成受证据支持的重新评估，并对实际关联 downstream 标记 NEEDS_REVIEW；放置同 Case 无关对象及另 Case 负例，核对未改动。完成新 Assessment 至 Formulation 的前置才允许正常进入后续 GOALS。
- TC-AS05 已获得历史权限的同人重登/重放保持原值。Case/version/Review/Plan/主体/来源隔离，请求伪造、撤回先后、到期、并发、异键重复、旧 073 无 Completion 写路径，及 Case/Review/Plan/队列/审计/receipt 各故障点下合并状态均精确核对。历史可读与当前继续执行审核各自独立。
- TC-AS06 继承 T007 原四套 VERIFY、#345/#358 冻结保护和独立 A5001/A5002、Goal、受保护 #320 实际相关调用的回归。生产放行证据需真实专业发布/使用资格、适用法务数据权和平台验收；隔离 fixture 只形成技术正向。09/GOAL-R 原条款来自既有项目台账与原始验收条件，只有实际用户可激活、看原版历史、完成证据复盘并确认支持的下一步，才可对应提请销项。
