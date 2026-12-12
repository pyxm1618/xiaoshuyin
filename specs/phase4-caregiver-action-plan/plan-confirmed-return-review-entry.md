# Phase 4 家长重登找回方案、进入复盘｜Plan

[当前方案规格](spec-initial-active-plan-return.md) · [已约回访复盘规格](spec-confirmed-return-review-entry.md)。原 Phase 4 家长行动计划、T007 CASE_OVERALL，Mode A。

## 从原 Case 找回本人已激活方案

1. 原 `listCaregiverPlanTasks` 增加严格 `?view=CURRENT_CAREGIVER_PLAN`。在现有 `CASE_READ` 与 `FAMILY_MANAGEMENT` 内核对已生效的成年资料、Case 和唯一 `ACTIVE/CURRENT` Action Plan，Case 须为本人当前 `OPEN/EXECUTION` 主案。使用 045 的本人 `SELECT` 与 RLS、062 的唯一 ACTIVE 约束，以 Case、Family、owner 精确查 ID，再走 `readExactCaregiverDraft` 和 054 的精确任务读取。以 `getCaseForUpdate` 保护案版本，利用 054 对选中 Plan 和干预的共享锁，返回投影前确认该版本仍是目标，并用 `readPlanValidation` 核同版、同内容与本人确认记录。
2. 复用 `listCaregiverPlanTasks` 的范围校验、Goal 与反馈来源逐条披露、当前受保护读和可披露的历史降级。需要原有保护回退时，在新事务重做当前性、授权与来源检查，最终体和 `ETag` 只用同一次成功读取的事实。只有本版事实参与投影。基于本次所读同版返回 `{view,state:'AVAILABLE',planVersionId,items,checkins}`，保留任务实际 `state` 与 `reviewState`。受保护读取不可用时，原逻辑只允许在披露权限内读同版并标明 `NEEDS_REVIEW`。合法空列表仍给已核实的 Plan ID。对于已授权 Case 的确定无目标或披露拒绝只给 `{view,state:'UNAVAILABLE'}`。401／404、真实故障和已有锁冲突沿当前接口语义。
3. 本视图的 `AVAILABLE` 表示有授权可读取该方案及任务。用 `planVersionId` 再查已有 `/api/v1/plans/{id}`，该读有独立授权。本人提交反馈沿原 `POST /api/v1/cases/{id}/checkins`，使用该版 ID、同版 Task（如有）、本次 `ETag` 的 `If-Match` 和该次操作的 `Idempotency-Key`，由原命令重验。遇到冲突后重读，由本人决定。GET 响应设置 `Cache-Control: no-store`。

## 从本人已约回访进入复盘

1. 原 `listCaregiverPlanFollowups` 接受第三种严格查询 `?view=CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY`。按冻结字面量区分新视图和 `CURRENT_CONFIRMED_RETURN`，精确 Plan 历史按 `planVersionId` 查询。统一回本次持锁 Case `ETag` 与 `Cache-Control: no-store`，以严格响应结构核验目标是否存在。
2. 复用 `readCaregiverSession`、`withCaregiverExecutionScope(..., 'CASE_READ')` 与 088 `readCaregiverCurrentConfirmedReturn`。Case 在同一事务持锁。088 从所有来源选当前安排，对同案本人最新曾生效的 Plan、`ACTIVE/CURRENT`、最新 `SCHEDULED`、真实时区及已结算 CONTINUE proof 实际核对。新视图只消费 `SCHEDULED` 候选，保留 088 的六位小数与 IANA 时区。沿 #418 同版 Goal 和 CASE_OVERALL v2 的基础来源披露，获取准确 `planVersionId`、时间和时区。
3. 只在新视图复用 `CASE_OPEN_REVIEW` 对同一已授权 Case 的 `FAMILY_MANAGEMENT` 判定。复用 OPEN 的签名只读 `readPendingCaregiverCaseReview` 确认该 Case 无未结算 CASE_OVERALL，其中任何快照均为内部数据。已获准查看此 Case 时，无事实、仅有取消事实、已有复盘、已知开启资格不足或基础来源明确失权，返回严格 `UNAVAILABLE`。会话异常、Case 范围不足、并发锁冲突、真正故障沿各自的 401／404／409／500。GET 只投影事实与同次 Case 版本。
4. 家长明确请求后把该次 `planVersionId` 与 Case `ETag` 交给原 `POST /api/v1/cases/{id}/reviews` 的 `OPEN`，一次意图绑定一个 `Idempotency-Key`。POST 重新验证，数据库依实际 Schedule 时间判断 `DUE` 或 `MANUAL`。出现 409 时重读。若他处已经开启，保有精确 Plan ID 时直接读 `FULL_HISTORY`。同案仍处于本人有权读取的 REVIEW、手头只有 Case ID 时，先从已获准的 `VOLUNTARY_PAUSE` 目标取得确切 Plan／Review 标识，再读 `FULL_HISTORY`。沿原披露或空态处理。

## 现行路径与验证入口

| 路径 | 用途与归属 |
| --- | --- |
| `apps/server/api/src/routes/caregiver-action-plan.ts` · `apps/server/api/src/services/caregiver-action-plan.ts` · `packages/contracts/src/caregiver-action-plan-schemas.ts` | 已归属 Phase 4 的查询识别、同事务投影与严格响应。 |
| `packages/domain/src/caregiver-action-plan.ts` | Phase 4 已有精确归属，用于原案唯一活动 Plan 的只读定位。 |
| `apps/server/api/src/openapi-spec.ts` · `packages/generated/openapi.d.ts` · `packages/generated/openapi.json` | Phase 4 已获共享归属。沿两个已有 operationId 扩充各自精确分支及生成合同。 |
| `scripts/openapi-check.mjs` 与 Phase 4 TCP 测试、必要的 TEST_ONLY 夹具、`scripts/g1-case-inventory.json` | 两条 GET 各自对照冻结请求、响应、头及错误，核对 G1 实际测试身份。 |

数据沿现有 045、054、062、073、076、087、088 的读写边界。实施按实际生产文件填写本 PR 的 change binding。共享 OpenAPI 在合并窗口按正式 Main 重生成及复验。 [需求 Checklist](checklist-confirmed-return-review-entry.md) · [实施 Tasks](tasks-confirmed-return-review-entry.md) · [交叉 Analyze](analysis-confirmed-return-review-entry.md)
