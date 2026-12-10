# Requirements Quality Checklist — Slice 36

核对 [冻结 Spec](spec.md)、[Plan](plan.md) 与 [Tasks](tasks.md)。勾选表示规划证据已定位，业务完成由实际实施证据判定。

## Traceability and scope

- [x] CHK001 产品规定、四份原件、D8 Closure 合同和 Phase 5 定位一致。U16、V1-C11/C13/C18 的差量有明确出处。
- [x] CHK002 冻结 Spec 的 FR-001–006、AS-01–06、SC-001/002 全部绑定任务。
- [x] CHK003 首组范围为已获准家长的 `OPEN` 当前主案及合法回看。Maintenance、复发、其他关闭理由、外部衔接继续走各自 owner。
- [x] CHK004 改动由一个 Mode B 规划 PR 和一个后续实施 PR 承接，生产准入精确到真实有差量的文件。

## Product and architecture

- [x] CHK005 真实退出决定、独立 Outcome 与两个 CLOSED 状态分别有事实来源。启用首组前重查正式 Outcome owner。
- [x] CHK006 073 和 #370 的 `outcome_candidate` 不作为真实 Outcome；存在、无充分依据、受限、陈旧和读取故障都有判别及验收。
- [x] CHK007 可见回执仅限当前授权的结案摘要。原 Case 身份、读 DTO、History、GET 零副作用及 source disclosure 合同完整。
- [x] CHK008 在共享锁内验证真实 session、成人管理权、目标、状态和版本。Safety Hold 和各种失败状态均有明确失败行为。
- [x] CHK009 083 用 exact 写入口和完成保护；普通直写、陈旧版本、未授权、重复以及必需动作或 COMMIT 失败有具体验证。
- [x] CHK010 081 候选提供精确 schedule/job 取消；最终 081 依赖、实测锁序、队列已认领状态和实际发出前核查均有证据要求。
- [x] CHK011 复用现有授权、Case、幂等、RLS、pg-boss 和签名材料；采用当前生成 OpenAPI/CI/G1，现有服务与密钥配置继续适用。

## Verification and decision

- [x] CHK012 逐项验证包含真库 runtime role、真实 HTTP、双连接和回滚；指定 G1/正式 CI 与准确候选身份。已有测试或历史夹具保存合法原断言。
- [x] CHK013 规划前置和运行前置独立列明。#370/#393 非本组实现前置，正式 081 联验、真实 Outcome 正向源和实际消费者分别跟踪。
- [x] CHK014 未发现阻断本次冻结范围的上游产品取舍。带真实 Outcome 的 Case 只在其原 owner 当前性验证成立时执行，实际触达验收待对应 owner 提供实证。
- [x] CHK015 共享账本仅为精确准入候选，原 owner 以及正式 CI、独立有限治理核验、Owner 合并和后续开发授权继续适用。

运行时证据随实施获得。Audit 1 与 Planning Freeze 在 #401 记录精确 Blob 和未完成前置。
