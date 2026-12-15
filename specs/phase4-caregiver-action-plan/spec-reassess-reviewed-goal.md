# T007 增量规格 · 准确目标已待复核时完成获准的重新评估

Mode B 第一阶段，Planning AI 1。基线 `3ae6eecf3d0ff5bcdfaed483ae61a4920ecffa93`。本文件冻结需求与验收范围，交由 Planning AI 2 规划。冻结标识以本文件的 Git Blob 为准。未作独审、开发授权或发布验收。

## 来源和边界

- [总产品需求](../../Docs/总产品需求.md#L1859) 与 [总体技术架构](../../Docs/总体技术架构.md#L201) 分离生命周期和依据有效性。[V1 产品需求](../../Docs/V1产品需求.md#L425) §2.12、V1-C11 要求复盘有据分流，待复核对象不得继续支持执行。[V1 技术设计](../../Docs/V1技术设计.md#L594) §§6.7–6.8 规定主要问题理解出现实质变化时由 REVIEW 回到 ASSESSMENT。
- 继承 [原 T007 规格](spec-review-complete.md) Blob `42b3244db31c7f79e96fca2204b9cf6cce48da2d` 的 TC-R05、TC-AS04 及其余约束。仅补充 [原工程合同](contracts/caregiver-review-complete-engineering.md) 要求准确 ACTIVE/CURRENT Goal 的一个例外。原 [规划](plan-review-complete.md)、[任务](tasks-review-complete.md) 和 [审计](planning-audit1-review-complete.md) 对普通路径、原子性及后继验收保持适用。原审计不覆盖本增量。

## 有限退回与重新冻结

首版 Blob `2ecf5a647e120ae4f8372cb6911eca723c2746be` 在规划复核时退回。首版 RG02 把复现场景中的 A3000 更正、题项和发生时间加作准入条件。[040 的传播与审计](../../db/migrations/040_consent_dependency_canonical_matching.sql#L127) 记录命中的依赖及目标状态变化，无法凭此认定原始写入入口、继任陈述或唯一原因。TC-R05 与 V1 技术设计 §§6.7–6.8 要求有依据的专业判定和准确下游处置，均未要求从失效起因认定重新评估资格。

[076 提交核验](../../db/migrations/076_phase4_caregiver_review_complete.sql#L911) 已单独锁定本人准确目标，核对签名绑定的当前有效性、待变更集合和来源，并对 CONTINUE 另行要求 CURRENT。此次重开 Specify / Clarify 仅纠正 REASSESS 将目标身份与再次变更混用的问题。A3000 保留为业务回归样本。失效原因、入口、时点及能否还原因果链均不单独授予或否决 REASSESS，仍按当前实际权限和业务前置逐项判断。

## 已观察的差异

基线归档、独立 PostgreSQL 18、应用角色与本机 TCP HTTP。家长完成 A2010，提交 A3000，将返回的本人 ASSERTION 作为目标的准确 EVIDENCE 依赖，保留原消息作为基线。确认目标、激活本人 ACTION_PLAN 并 OPEN 同案 CASE_OVERALL 后，对照两组独立合成家庭。每组均使用本案原复盘和当次 Case 版本提交 COMPLETE。

| 合成条件 | 历史读取 | 提交前 | REASSESS 结果 |
| --- | --- | --- | --- |
| 保留原自评 | 200 | REVIEW v8，目标、问题理解、方案均 CURRENT | 200，进入 ASSESSMENT |
| 原成人经 A3000 响应接口重填，答案由 YES 改为 NO | 200 | REVIEW v8，目标 NEEDS_REVIEW，问题理解、方案仍 CURRENT | 409 REVIEW_EVIDENCE_UNVERIFIED，留在 REVIEW |

两组均断言 200，一通过一失败。数据库记录 `REVIEW_REASSESSMENT_TARGET_UNAVAILABLE`。[A3000 本人更正](../../apps/server/api/src/services/family-alliance-semantics.ts#L147) 经 [证据替代传播](../../packages/domain/src/evidence.ts#L719) 先标记目标。[076 待写集合](../../db/migrations/076_phase4_caregiver_review_complete.sql#L303) 仅纳入 CURRENT 目标，[提交检查](../../db/migrations/076_phase4_caregiver_review_complete.sql#L948) 又要求集合含 GOAL。

[原测试夹具](../../tests/support/caregiver-review-complete-fixture.ts#L94) 用 TEST_ONLY_T007_REVIEW_RULE v1 为请求提供合成 MATERIAL_FORMULATION_CHANGE 判定。此对照只证明技术路径可达。没有真实家庭、正式专业判定、微信联验或发布证据。另测撤回目标依赖的同意后历史和提交均为 404，保持拒绝。仅调用内部传播函数得到的 409 不能独立证明成人路径。

## 澄清与冻结要求

**RG01 何时允许。** 原有本人授权、同意、可披露来源、安全、专业发布与适用性、有效规则判定、Case 及未结算 Review 版本等所有前置均满足。仅当原规则已有证据支持主要问题理解实质变化并准许 REASSESS，才可使用下列例外。重填或目标待复核本身都不能产生专业结论。沿用原 HTTP 请求、响应、错误和幂等合同。

**RG02 核实同一目标，区分身份与待写集合。** 在原受保护事务中锁定并复核同一家庭、同一 Case 的本人 Plan、已开 Review、准确的最新已确认 Formulation 及唯一 ACTIVE、CONFIRMED、本人保存并确认的 Goal。按原复合引用、版本和存储身份核实，重核当前有效性、专业判定绑定、来源及准确待写集合。Formulation 和 Plan 仍须按原规则命中待变更集合。目标为 CURRENT 时必须命中准确 GOAL 并按原逻辑变更。目标已为 NEEDS_REVIEW 时必须核实同一行，但待写集合不得再含该目标。缺行、错版、身份不符、状态不明、集合不符或其他原有前置不满足时拒绝。

**RG03 只写实际变化。** 已为 NEEDS_REVIEW 的目标只用于确认关联身份和已发生的失效，不作为有效执行依据。提交时仍核对准确目标，即使待变更集合中没有 GOAL。保留原目标整行、时间戳和既有审计，禁止再次写入、补发目标变更审计、虚报目标效果或恢复 CURRENT。按原依赖关系完整标记仍需变更的问题理解、方案、干预及任务，处理确实关联的日程、队列与其他原定消费者。保留独立场景、无关对象及历史。真实效果、完成记录、审计和回执同事务提交，Case 只推进一次至 ASSESSMENT。任何应写项缺失或核验失败均整体回滚。此前已提交的失效事实保持不变。

**RG04 后续。** 旧方案不得继续执行。本人仍经原 Assessment、呈现和确认问题理解进入 GOALS。沿用既有已确认目标的保存限制，不承诺替换目标。CONTINUE、ADJUST_PLAN、WAIT、PAUSE、MAINTENANCE 和其他入口均不获得本例外。不改变历史迁移、公开协议或读权限。

## 增量验收

1. **RG-AS01** 用真实 PostgreSQL 应用角色和 TCP HTTP 重跑两组。通过 A3000 的实际输出取得引用，禁止直接写状态代替正例。重填后先核对可读历史、准确依赖和原失效审计，再要求两组均 200。普通组仍实际标记目标一次，更正组逐字段核对目标未写、原审计数量与内容未变、效果无重复。核对 RG03 全部实际效果、原 OPEN 历史、旧方案停用及 RG04 后继。
2. **RG-AS02** 覆盖撤权、错人、错案、错版本、来源不可披露、非本人目标、缺失目标、CURRENT 目标漏写、待复核目标重复列入、问题理解或方案缺项、安全阻断、缺少专业判定及其他动作。保留原错误优先级与不可披露边界，拒绝时无新增业务效果。另验证无关更正不会误标或自动触发重新评估。对照非 A3000 的准确待复核目标，在全部原前置满足时按 RG02 同等处理，标清构造状态与正常 HTTP 可达证据的区别。
3. **RG-AS03** 验证更正、失权与完成竞争时按真实先后重核，同键重放不重复提交，异载荷沿原冲突处理。遗漏任何必须写入的消费者、审计或回执均不得部分成功。核对同案无关对象、另案、历史版本及独立复盘未变。

无未决产品语义。后续规划须核实锁定身份、当前权限和实际写入在并发变化下保持一致。新增迁移的准确路径及准入由负责人协调，不占用 101–104。Mode B 首个 PR 完成规划、有限准入及独立 Audit 1，正式合并并取得开发授权后方可在第二个 PR 实现。
