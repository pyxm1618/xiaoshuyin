# Phase 4 家长重登查看下一次回访｜Plan

[冻结 Spec](spec-current-confirmed-return.md)。归属原 Phase 4 随访读。追溯 U15、U17 边界、V1-C15/C16/C20/C21/C25/C28 与 V1 技术 §§6.7–6.8、9–11、24–25、28.4。

## 入口与合同

复用 `listCaregiverPlanFollowups`。已知 Plan ID 的历史请求继续使用 `GET /api/v1/cases/{id}/followups?planVersionId={uuid}`。重登后从同案读取 `GET /api/v1/cases/{id}/followups?view=CURRENT_CONFIRMED_RETURN`，查询只接受这两种互斥形状，重复值、混用或未知字段沿 422。现有路由、operationId、当前 Case ETag、`Cache-Control: no-store` 及历史 DTO 继续适用。OpenAPI 记录两个互斥查询参数的语义，运行时严格校验各分支。

| 200 状态 | 按需响应的确切字段 |
| --- | --- |
| `SCHEDULED` | `{view:"CURRENT_CONFIRMED_RETURN",state:"SCHEDULED",dueAt,timezone,trackingMode:"USER_INITIATED_RETURN"}` |
| `CANCELLED` | 同样的字段，`state:"CANCELLED"` 表示确有已取消日程。 |
| `UNAVAILABLE` | `{view:"CURRENT_CONFIRMED_RETURN",state:"UNAVAILABLE"}` |

`dueAt` 由 PostgreSQL 将持久 `due_at` 格式化为带六位小数和 `Z` 的 UTC 瞬时，`timezone` 为该行已保存的有效 IANA 名称。页面可按此时区显示原约定。响应只给时间、时区与状态，当前 Case ETag 使用本次锁内的 Case version。Review 原回执的版本、原 Plan `reviewAt` 和时间经过本身都不决定当前状态。

## 一个只读投影

- 服务 `readCurrentConfirmedCaregiverReturn` 复用 `readCaregiverSession` 和 `withCaregiverExecutionScope(...,'CASE_READ')`，在同一 app-role 事务确保当前会话、Family/Case、账号与 Person 绑定、管理角色及 Case 锁。领域包装 `readCaregiverCurrentConfirmedReturn(tx,caseId)` 调单个新 reader `app.read_caregiver_current_confirmed_return(uuid)`。SQL 采用现有 `xiaoshuyin_migrator` 定义者、锁定 search_path、FORCE RLS 及 076 的成年本人范围，独立核对 exact Family/Case/Person，年龄来源、非 minor、资料当前已生效。跟随 076 的单一 DIGITAL_USE／FAMILY_ALLIANCE 本人自执行来源。
- 先在本 Case/Family 按 version 选最新曾生效的 Plan，排序集合为 ACTIVE、PAUSED、SUPERSEDED。DRAFT 和 PENDING_CONFIRMATION 尚未产生替代。选定后核对当前本人、版本和原确认，可输出的 Plan 状态为 ACTIVE 或 PAUSED。SUPERSEDED 或竞争事实不回退到旧方案。再看该 Plan 所有来源中 revision 最新的一条 Schedule。初次激活、后续恢复或其它新来源可以取代旧约定，但不会被本视图标为 CONTINUE。已取代及候选冲突走 UNAVAILABLE；例如最新行已取消而仍存在不同的旧 SCHEDULED 行时，不能选择任一为当前项。
- 选中的日程用 exact Case/Family/owner/Plan/Review 复合引用和 076 已结算 CONTINUE proof 核验。要求 `CAREGIVER_REVIEW_CONTINUED`、`REVIEW`、`USER_INITIATED_RETURN`、本人 CASE_OVERALL v2 已完成，原 v1 已结算，Plan ID/version/hash/确认与实际行一致。用真实 proof 的 schedule ID/revision、原结算状态及申请人与计划身份确认此次来源。旧写凭证的有效期只约束当时结算。只有 primary `OPEN/EXECUTION`、精确 Plan `ACTIVE/CURRENT` 及真实 `SCHEDULED` 才显示安排。真实 `CANCELLED` 且有取消时间的最新行可在获准时显示取消，包括切走或结案。经过约定时点仍看实际状态。
- SQL 至多返回一项含内部关联的候选，已获准范围无事实时返回 UNAVAILABLE，SQL 观察到身份/案范围不成立时沿 404。服务复用 `readExactCaregiverDraft`、`requireFeedbackGoalDisclosure`，按候选的 Plan 与 Review ID 通过 `signedReviewRows` 读取原 v2，再经 `authorizeStoredReview` 复核适用 Consent／Evidence 与基础来源。沿完整 Review 的既有基础披露条件。独立可受限的完成理由不参与本时间投影。仅在已通过 Case 授权的候选来源确知不得披露或缺失时，返回无日期的 UNAVAILABLE。已失权 Case、无效会话、锁冲突及读故障维持原 404／401／409／500 语义。预览从已持久化事实投影，无普通写入和发送动作。

## 路径

使用 Phase 4 现有 EXACT 的 `apps/server/api/src/routes/caregiver-action-plan.ts`、`apps/server/api/src/services/caregiver-action-plan.ts`、`packages/domain/src/caregiver-action-plan.ts`、`packages/contracts/src/caregiver-action-plan-schemas.ts`。共享 OpenAPI builder 与两份生成物只添该 GET 的有限查询/响应分支。用 `scripts/openapi-check.mjs` 对原冻结 YAML 做此操作的精确增量比较，保持其它操作、历史 schema 及拒绝形状的断言。

唯一申请的新生产路径为 `db/migrations/088_phase4_caregiver_current_confirmed_return.sql`，EXACT 归 `phase4-caregiver-action-plan`。只定义具名 SELECT 投影与该函数的执行授权，现有日程、Review、Proof 的表级权限不扩。#413 的恢复及暂停资格继续使用自己的视图。 [Analyze](analysis-current-confirmed-return.md) · [Checklist](checklist-current-confirmed-return.md) · [Tasks](tasks-current-confirmed-return.md)
