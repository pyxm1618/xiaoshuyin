# Phase 4 家长重登找回方案、进入复盘｜Analyze

对账 Main `0936da22c0b6a08b42bef76d7ac9b20ae168c1b3`。[当前方案规格](spec-initial-active-plan-return.md) · [已约复盘规格](spec-confirmed-return-review-entry.md) · [原 OPEN/Complete #370](https://github.com/pyxm1618/xiaoshuyin/pull/370) · [已约回访 #418](https://github.com/pyxm1618/xiaoshuyin/pull/418) · [暂停与恢复 #420](https://github.com/pyxm1618/xiaoshuyin/pull/420)

| 规格落点 | 对账事实与验收 |
| --- | --- |
| 首次激活后的本人当前方案 | 确认回执有明确 Plan ID，Case、Case 回访与原 tasks 读取在新会话缺少这个定位。045 的 app-role SELECT 政策与 062 的 ACTIVE 唯一约束可在同一范围定位真实 Plan。054 对该版本读取实际任务和反馈，原服务授权每条披露，并支持明确 `NEEDS_REVIEW` 的同版降级读。AP1／AP2。 [Plan RLS](../../db/migrations/045_phase4_caregiver_action_plan.sql#L201-L220) · [唯一 ACTIVE](../../db/migrations/062_phase4_caregiver_plan_feasibility.sql#L68-L69) · [现行任务读取](../../apps/server/api/src/services/caregiver-action-plan.ts#L1636-L1678) |
| 同案重登后当前目标 | 默认 `/followups` 要 Plan ID，Case 与同案回访摘要没有此 Plan ID。088 的返回候选含准确 Plan ID，#418 公开旧视图只显时间及状态。用同一事务把额外 ID 给本次获准开启者。RE1／RE2。 [088 reader](../../db/migrations/088_phase4_caregiver_current_confirmed_return.sql) · [既有读取与开启](../../apps/server/api/src/services/caregiver-action-plan.ts#L1975-L2097) |
| 已经开启、换案和取消 | 073 以真实数据库时间计算触发来源，原子取消关联的 Schedule 与 pg-boss job。#420 的 Case ID 单独查询在获准状态下可以通过 `PAUSE_PLAN` 目标识别已开 Review，只有不可读空态时沿既有处理。088 先选跨来源最新日程，以切换、关案、Safety、OPEN 或恢复后的真实状态抑制旧目标。RE1／RE2。 [073 OPEN](../../db/migrations/073_phase4_caregiver_case_review.sql#L624-L665) · [#420 读取](../../apps/server/api/src/services/caregiver-action-plan.ts#L2426-L2467) |
| 先读后写与故障 | `withCaregiverExecutionScope` 先验会话和权限、锁家庭及 Case、核对当前成年用户，回读同一 Case 版本。POST 在 `REVIEW` 阶段先报已开启；若合法新一轮 CONTINUE 已回 `EXECUTION` 则能观察真正 `STALE_CASE_VERSION`。RE2 分别验。已知披露或开启权限拒绝可隐藏目标，真实故障继续冒泡。 |
| 合同与重复能力 | tasks 和 followups 各有独立的用户意图与授权条件。沿已有操作分别加按需查询，复用冻结 OpenAPI 的执行反馈基线和专用精确差量比较。RE3 逐项对照既有查询、响应、头和错误，并验证两个严格新分支。 [OpenAPI 对照](../../scripts/openapi-check.mjs#L268-L310) |

真实触达依规格末段的独立渠道许可和运营证据。`USER_INITIATED_RETURN`、已入队、`DUE` 均只表达各自已观察的事实。上述验证仅裁定本次 Phase 4 后端入口与真实隔离链路。
