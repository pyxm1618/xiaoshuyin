# Tasks: FE003 R2 窄读取 — PROPOSED

**Feature**: specs/002-case-core/spec.md
**Plan**: specs/002-case-core/plan.md
**Status**: Proposed；未执行、未Freeze、未获实施准入。

## FE003 R2 Proposed tasks（2026-12-02；全部未执行）

本节只跟踪FR-R2-01–06，不改变历史T001–T100或W1来源；不是实施授权。Owner已批准窄读取规划，Spec/传输/源合同尚未Freeze，Audit1与同级真实拓扑未由此补丁声明完成。

- [ ] T101 [REQ:FR-R2-01,FR-R2-02,U03,U04;技术§9/§28.3] 002与实际owner签回基准真实来源、viewer/Case/purpose/version和失效规则；收齐008/012/Safety/Referral披露/动作/支持源，逐项记录PASS/BLOCKED/UNKNOWN，来源缺失不造历史。根审核原FR-017窄例外、现有GET独立语义与备选入口，冻结严格DTO和失败语义，完成Checklist/Analyze/Audit1后才进实现。 [VERIFY:根审核记录绑定spec/plan/tasks及合同Blob、具名源回执；无基准明确比较不可核实，未决项0才可实施]
- [ ] T102 [REQ:FR-R2-01,FR-R2-03,FR-R2-06,V1-C21;技术§9.1] 冻结及获授权后，先在现有Case读取/授权测试建立RED，再最小实现当前管理者同案R2投影，按源权限过滤；保留默认七字段、current-family语义和统一详情404，禁止暴露私密/旧结论。 [VERIFY:真实PG的cases-read/cases-authorization/cases-scope定向RED-GREEN；同案通过，跨案/跨家庭/撤权/用途变化零泄漏，NEEDS_REVIEW及替代/撤回不报当前确定事实]
- [ ] T103 [REQ:FR-R2-02,FR-R2-03,FR-R2-06,U04,V1-C02,V1-C03] 先测无/失效/错误viewer或purpose基准、仅updatedAt/version变化和真实可披露变更，再实现经T101批准的最小只读比较；基准未知时不造无变化或已读事实，不新增访问历史。 [VERIFY:同合成Case实库断言比较未知与真实变更；读取前后Case/event/audit/基准回执记录不变；源漂移不得跨版本输出确定结论]
- [ ] T104 [REQ:FR-R2-04,FR-R2-05,FR-R2-06,U04,U19;产品§20–22] 先测真实/缺失逐动作资格与公开等待条件、HOLD/LOST/CLOSED、双合法并行路径、原因未获准披露及资源不可用，再消费原owner只读结果；不复制写gate、不生成资源或推进Referral。 [VERIFY:用具名owner的真实合同和合成PG场景核允许/不允许/未核实，缺源不返回行动目标；读取后资格改变的实际命令仍拒绝，显示/点击不产生CONTACTED/CONNECTED]
- [ ] T105 [REQ:FR-R2-01,FR-R2-06,U04;技术§28.11;FR-025] 串行生成正式合同并验证普通Case消费者兼容、R2严格响应与失败传播；以准确实现head跑规定测试和治理、交独立Audit2及Owner。前端#33另以匹配构建/部署、同合成案、批准Step4完成微信回访观察。 [VERIFY:openapi:generate/openapi:check、相关Case/合同tests、项目要求检查及准确六项CI实际输出；各项0业务写、真实PG RLS证据和独审记录，微信/发布缺失单列NOT VERIFIED，不用本规划或旧CI冒充]
