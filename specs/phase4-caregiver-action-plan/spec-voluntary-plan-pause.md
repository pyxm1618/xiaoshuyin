# Phase 4 家长在复盘中暂停本人方案

**状态**：Specify / Clarify 已收口。Spec Freeze 覆盖本稿的用户语义和验收终点。

**归属**：现有 Phase 4 家长行动计划，承接原 T007 的 CASE_OVERALL 复盘。

**对账基线**：Main 67432e5b2159ac8423eee8a40d511fba062449bd。

## 需求和现有交付

| 来源 | 本次适用条款 |
| --- | --- |
| [总产品需求](../../Docs/总产品需求.md) §§8.1、8.6 | 支持约定应说明暂停条件，用户可以主动暂停当前方案。 |
| [总体技术架构](../../Docs/总体技术架构.md) Common Core、Domain Policy、Authorization 与 RLS | Case 生命周期由 Common Core 持有。方案命令沿现有授权和数据边界结算。 |
| [V1 产品需求](../../Docs/V1产品需求.md) §§2.7、2.9–2.12，U15，V1-C01/C06/C07/C10/C11/C15/C20/C21/C25/C27/C28/C37 | 当前方案和本人反馈可追溯。已有依据的 PAUSE 暂停当前 Plan，Case 保持开放。生效方案有下一随访或复盘节点。 |
| [V1 技术设计](../../Docs/V1技术设计.md) §§6.7–6.8、7.3、23–25、27.3、28.4 | PausePlan 保持 REVIEW。ResumePlan 重验当前依赖、Authorization、Consent、Safety、Compliance。沿既有复盘、方案和随访入口。 |

- [#21](https://github.com/pyxm1618/xiaoshuyin/pull/21)／[#22](https://github.com/pyxm1618/xiaoshuyin/pull/22) 已移除 Case 层暂停和恢复。旧本地 Slice 8 候选 cdc69399 是已撤回的 PauseCase／ResumeCase 规格。已核 Main 路由、方案生命周期守卫和开放 PR，未发现同范围的自愿 PausePlan 写入口或规划 PR。
- [#345](https://github.com/pyxm1618/xiaoshuyin/pull/345) 提供精确方案的任务、反馈与随访历史。[#358](https://github.com/pyxm1618/xiaoshuyin/pull/358) 提供 CASE_OVERALL 的 OPEN 和授权读取。OPEN 已取消当时该方案的准确普通随访及匹配工作。[#400](https://github.com/pyxm1618/xiaoshuyin/pull/400) 的取消由主案切换触发。[#406](https://github.com/pyxm1618/xiaoshuyin/pull/406) 的主动退出提交 USER_WITHDREW 并关案，[#404](https://github.com/pyxm1618/xiaoshuyin/pull/404) 的新一轮起于已结案历史。Safety Hold 沿原权威和优先级处理。
- [#370](https://github.com/pyxm1618/xiaoshuyin/pull/370) 的冻结交付为 CONTINUE、ADJUST_PLAN、REASSESS。候选中的 ADJUST_PLAN 暂停旧方案并转入 PLANNING。其后继方案和复盘结算的保护依原交付。前置的 [#409](https://github.com/pyxm1618/xiaoshuyin/pull/409) 已进入本稿对账的 Main。

## 冻结的家庭路径

当前主案为 OPEN／REVIEW，成年人拥有并确认了该案当前、处于 ACTIVE 的本人自执行 ACTION_PLAN。本人在对应 CASE_OVERALL 复盘中核对方案和相关记录，明确选择暂停。之后从原案回看已暂停的同一方案及获准查看的复盘、反馈和随访。本人回来后可明确发起一次恢复，服务端按当时的真实条件判定。

1. **本人决定。** 服务端绑定有效会话、当前 Family／Case 管理权、已核实成年、精确的 Case 当前版本、当前 CASE_OVERALL Review 与由本人确认的 Plan 版本。家长明确的暂停选择就是本次自愿决定的依据，应记录其主体、时间和对应复盘／方案。该决定不生成专业结论或推定孩子的意见。系统主动判定或推荐暂停由其原工作线另行处理。
2. **一次结算。** PausePlan 令同一 Plan 进入 PAUSED，停止该版本未完成的普通执行以及仍存在的未来普通随访及其准确对应工作。保留原 Case ID、OPEN／REVIEW 与主案身份，保留方案版本、确认、原复盘及反馈、已完成任务、已取消随访记录、其他方案及独立复盘的状态与历史。以同一物理事务提交实际效果、可追溯记录、审计和回执。受理前重验真实授权和适用处理依据，Safety 阻断优先。过期版本、同键异参或必要结算失败不能产生部分效果。
3. **回到原案。** 本人重登后可按当前披露权限查看原 Case、确切方案的暂停状态、该次决定及原历史。旧回执重放沿既有幂等与当下披露校验，当前状态由现有读取确认。重新进入个案、重新登录或重放命令不恢复执行或调度。
4. **可到达的恢复。** 本段选用技术 §6.8／§23 的显式 ResumePlan，交付时同一获准家长有实际可达的入口。服务端重验同案同版和现行依赖、授权、Consent、Safety、Compliance 及适用的专业发布与执行保护。条件满足时，本人可恢复同一方案的普通执行，按已有方案与随访合同产生当次有效的下一个节点。已取消的旧日程和工作保持历史，不补发。无法证明恢复条件时保留暂停与可授权回看，按现行门禁反馈确定可披露的原因。

## 验收终点

1. 使用合成家庭与正常业务入口，走完本人确认与激活、有可对应的普通随访、OPEN 复盘及明确 PausePlan。用真实 HTTP／PostgreSQL app role 和数据库差异核对同一 Plan 为 PAUSED、Case 仍 OPEN／REVIEW，目标 Plan 的普通工作为零存活。分辨 OPEN 已做的取消与本动作实际效果，已取消行的时间保持原值。
2. 本人重登后经同一 Case 回看准确方案、复盘与获准历史，期间无执行、入队或数据改写。核验无权主体、过期版本或 Safety 优先时命令不生效。同键重放至多有一次真实结算，模拟必要写入失败时业务与回执一起回滚。
3. 在该案用当前会话明确发起 ResumePlan。有当前合法依赖、保护和有效随访安排时观察同版恢复、可继续执行和一次新随访，旧队列不复活。条件不成立的独立用例保留暂停、原记录及零新工作。

## 交接到 Plan

家长从现行的 `GET /api/v1/cases/:id/return-summary` 同案回访。复盘、方案与随访分别沿 `GET／POST /api/v1/cases/:id/reviews`、`GET /api/v1/plans/:id`、`GET /api/v1/cases/:id/followups`。建议在既有复盘入口表达独立的 PausePlan／ResumePlan 意图，保持原 COMPLETE 三动作。具体请求、响应、授权动作名和写路径属于后续 Plan。

唯一尚待 #370 主线实物核定的部分，是 **同一复盘的 OPEN／结算证明、Plan 生命周期守卫及回执读回怎样承载 PausePlan，且已暂停的版本仍有可调用的 ResumePlan**。在 #370 合格 Main 上核其最终约束和最小净影响，再确定同一 Review 的记录绑定及接口分派。工作继续放在本规划 Draft，经过 Plan／Checklist／Tasks、独立 Audit 1 和按实际变更路径核准后才可开发。本稿没有预留迁移编号或登记开发授权。
