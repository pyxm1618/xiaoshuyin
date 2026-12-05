# T007 Complete｜决策、依赖传播及 076 准入合同

基线 Main 9789add5c79d125eae40097b73be996d3c62effa。继承 #345/#351/#358。依据《总产品需求》Blob 97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29 中的持续复盘与候选经规则校验及有权用户确认要求、V1-C24/C37、V1 技术 §6.7–6.8、§7.3。本文件具体化计划中两个原 HOLD 项，适用于同一 Complete 交付。

## 1. Complete 决策

Phase 4 caregiver command 在现有 Case RC/同 PoolClient 上运行 Domain Policy 与保护校验。专业责任在版本化规则和 Intervention 批准，普通复盘由适用 Policy、实际可用证据及有权用户真实确认完成。AI 可以生成带来源的结果、解释与动作候选，有无 AI 候选均不改变授权和规则。系统可验证一个符合规则的用户选择，不自动替用户选择。无需新增逐次咨询师签批或新专业审批系统。

**输入。** 服务器从可信数据读入已认证当前 actor/account/session/FAMILY/CASE、If-Match 对应 CASE 版本、确切 OPEN Review、当前 Plan id/version/hash、其锁定的 Goal/Formulation、Intervention Definition 版本与 Scene Package、适用 Policy 和审核发布引用。证据逐项绑定类型、稳定 ID/实际版本、用途和可披露主体，区分原有 baseline/本人 Checkin、其他有授权事实、主观陈述和冲突/未知。当前提交表达本人确认的动作、理由、实际来源，CONTINUE 还表达已确认时点及 IANA 时区。服务验证提交者是该动作有权且看过准确版本的用户。不得从请求接纳适用 Policy、批准版本、可信 outcome、affected targets、proof 或系统状态。

**内部输出。** 只有系统验证请求的动作符合 §6.7–6.8 对应前置且真实确认有效时，才能形成允许该动作的决定。将准确 Policy/Scene/criteria release、证据集合、结果及 outcome_candidate、动作、actor、OPEN/Case/Plan/Goal/Formulation 版本、必要作用域与期限绑定到私有物理事务证明。域结果包括允许本动作、证据不足/冲突、规则不可用、动作不允许、撤回/过期、Safety 阻断。未知/矛盾保留其语义，未知结果本身不等于拒绝，只有动作前置缺证明时拒绝。规则代码只执行已有已审核规则，criteria 自由文本的存在不构成可以自动执行的判据。安全工作流保留原入口。无真实适用版本或无授权处理时 fail closed。HTTP 使用 companion transport 既有错误族，受限制对象避免透漏。

**证明与结算。** 用现有 Authorization/Consent/Compliance 与按用途的 evidence/场景 Owner 查询，复用 #320 实际交付的现行发布与资格锁、期限及撤回语义。只使用本案实际适用的授权和保护，不要求复盘一般动作持有新的真人资格。所需保护和来源可见性锁后重读，期限到关键观察写入及事务结算按已交付的保护合同验证。未实际获得发布或必要处理权限时，可以冻结工程拒绝行为和测试合同；真实正例保留到实际批准及经许可证据具备。验收必须证明 AI 候选单独提交、借用其他 purpose/对象的授权、未被审核的自由文本和 stale 回执均无法完成。

## 2. REASSESS 复用链和精确事务边界

| 实际入口 | 已有能力与本线用法 |
| --- | --- |
| 033、035、039、040 的现行传播体系 | 033 建立 Formulation 事实变化向 Goal/Phone Contract 消费及 review_state 保护。035 加入条件匹配和冻结的 A200401 嵌套证据。039 将保护换为私有物理事务标记并保留对象明细审计。040 是现行入口，改正 Consent UUID/版本匹配，支持合法依赖类型，并维护现行应用角色限制。现有入口按 dependency ref 处理，返回 Goal/Contract 数量，没有 REVIEW 决定或 Formulation 复合身份入口。 |
| Formulation 008 / Common Core | 既有 application propagation 通过准确 evidence/consent ref 标记 Formulation。现有 reassessFromFormulation 自有事务和 PROBLEM_FORMULATION phase guard，不能从 REVIEW 冒充该命令或嵌套打开事务。复用本域的有效依据语义与准确 Formulation 锁。对本命令确认实质变化的当前 (family,case,id,version) 标记 NEEDS_REVIEW，保留内容、确认及生命周期。此后仍走现有 Assessment、Present/Confirm Formulation，验收到 Case 进入 GOALS。026 要求同 Case 唯一 ACTIVE Goal，049 要求 CONFIRMED Goal 保持 ACTIVE，现有 Goal Save 拒绝已有 CONFIRMED 的 Case。标记 NEEDS_REVIEW 保留原 Goal 的生命周期；新建或替换 Goal 属后续既有 Goal 权威的另一个动作，不纳入这次 Complete。 |
| Goal 026 / 039–040 | 验证 ACTIVE/CURRENT Goal 的 (family,case,formulation id,formulation version) 复合引用。当前同 Case 唯一 ACTIVE Goal。命中原 Plan 的准确 ACTIVE/CURRENT Goal 并核对确实绑定被变更 Formulation，另 Case、同案历史和版本不符时不写。使用现有 review_state 写入保护及 GOAL_REVIEW_STATE_CHANGED 审计。只匹配提交时仍适用的准确行，保留历史 Goal 注文、结果与版本。 |
| Phase 4 045/053/054/062/073 | 从命中的 Goal/Formulation 用实际复合 FK 找当前可执行 Plan 版本及确实依赖它的 Intervention、Task、Schedule 和 Job。计划、干预及任务的可复用状态置 NEEDS_REVIEW，未完成任务按现有停止语义抑制，已完成任务状态与所有反馈历史保留；当前可用日程/可取消 job 只按精确 ID/revision 停止。沿用 054 的物理身份、顺序和停止语义，参数来自受保护的准确链。054 的 Safety 入口仍只接受真实 SAFETY_HOLD。 |
| Digital Use 独立 Scene / Phone Contract | 现行 040 仅在确有同类型、同身份/版本的受影响依赖时匹配 CURRENT 的 DRAFT/PENDING_CONFIRMATION/ACTIVE Contract。若源只是作为 Review evidence 被阅读，或对象只共享 Case/Scene，本命令不发失效信号。适用的 A200401 只有准确受影响 evidence 匹配才命中。独立 A5001/A5002 历史及 append-only Scene Artifact 保留，由现有 Scene 入口消费确有的依赖影响。当前核查未见 Phone Contract 到 Plan/Formulation 的直接复合 FK。 |

**完成命令的最小新增入口。** 在现有依赖传播实现中增加私有、同物理事务的 CASE_OVERALL 重评分支，由 076 的受保护 Complete REASSESS 消费。现行 app.propagate_downstream_dependency_review(uuid,uuid,jsonb) 的公开签名、合法事件类型、调用权限及既有成功/拒绝路径保留。内部新分支输入从已锁定的决定和准确 Formulation/Plan 引用派生。只允许经证明的可用下游对象，逐行回报真实落库的对象类型、ID、版本/修订和效果。真实源事件若同时存在，按该源既有授权和传播调用消费；不冒充更正、撤回或 Scene 信号。将目标选择、既有状态写入与审计放在原传播核心和各原域约束中复用，不引入新事件总线、第二张依赖索引或批量按 Case 失效。

**结算。** 以 Main/#320 原锁序为准，Account/session→Family→Case→绑定的 Review/Plan/Intervention/任务→Formulation/Goal→适用源、场景和资格，写前把实际需要的锁强度确定在首次读取时。按 054 的 Plan/Intervention/Task（一致且稳定的 ID/位置排序）和 Schedule/Job 的已有行序，跨域采用同一 Case 序列化，事务内对精确 Formulation/Goal/Scene 目标稳定排序。040 公开函数只用 EXISTS 校验 Case，经 FOR UPDATE 锁定实际 Goal/Contract。Consent revoke 原入口锁 Family，其他合法调用不能推定都经过 Family/Case 锁。通过实际对象稳定排序和锁后复读验证交叉写入。遇争用按当前门禁回滚重试并重新验证，禁止精确范围扩大或分事务补账。一次提交包含准确集合、REVIEW→ASSESSMENT、完成历史、效果和回执；命中必要对象却无合法承接、锁后范围变化、任一写入不符，均整体回滚。合法无 Scene 命中走成功零写入。

**必验。** 同案同源但不受影响、同案独立 Scene、另 Case、另一版本、已历史化对象、真实受影响 A200401、原准确 ACTIVE/CURRENT Goal 与同案历史、另 Case 及版本不符 Goal、保护撤回与 Complete 两种顺序、与 040 旧源事件的并发、任一对象/回执失败全部回滚、本人经普通 Assessment 和 Formulation 确认进入 GOALS，验证原 Goal 历史可读，且通过旧入口另建/替换 Goal 仍按其现有合同拒绝。采用真实 PostgreSQL 角色和真实 TCP HTTP。保持 033/035/039/040 历史升级、现有旧调用权限、精确来源审计和 Open/Read 回归。

## 3. 076 精确准入

076 有实际必要性。当前 073 在数据库拒绝三个 REVIEW 退出且锁定 OPEN 历史与 CHECK。现有服务基于全部历史的 OPEN 查重须改为实际未结算 Review，以验证 CONTINUE 后同一 Plan 第二轮合法复盘及原收据重放。053 日程只认初始 Plan review_at，062 生命周期不接纳 ACTIVE→PAUSED 或准确 PAUSED 前任。现行传播缺受保护的准确 Formulation 改变分支。TypeScript 和已有 075 不能变更这些数据库硬约束。以一个 forward migration 同时实现并检测这些边界。所需变更限定在既有 Phase 4 及数据库原 Owner 入口。无需先改 problem-formulations.ts 或 drizzle-tx.ts，已获准 caregiver/契约/共享缓存无关路径之外的生产修改若确有需要，再核对具体路径及增量 Audit 1。

Main 实体至 073。074 在 Main 已由 #359 精确准入，#356 持有其 SQL 候选。#360 只申请 075，#320 持有相关专业保护责任。截至本次相应 Main 和开放 PR 的实际路径扫描，076 无生产文件及精确归属。登记唯一候选 db/migrations/076_phase4_caregiver_review_complete.sql 给 phase4-caregiver-action-plan。登记只授予路径，Owner 合并且 Main 生效后仍需开发授权。共享生产实现等 #320 的实际保护接口交接；如 074、075 合并顺序变化，先查最高实际编号及严格升级检查，禁止越过已协调的唯一窗口。
