# 家长重登后找回当前方案、任务和本人反馈

**阶段** Specify / Clarify / Spec Freeze，Mode A。
**归属** 原 Phase 4 家长行动计划 T006／T007，同 PR 的独立增量。
**对账基线** `0936da22c0b6a08b42bef76d7ac9b20ae168c1b3`。

## 家庭路径

家长在原主案确认第一版本人执行方案。Case 进入 OPEN／EXECUTION，方案为 ACTIVE／CURRENT。此时尚未开复盘，也没有暂停、恢复或 CONTINUE 的记录。家长重登，从原 Case 打开当前任务和本人已提交的反馈，并可继续查看这个精确版本的方案。新会话仅需 Case ID。
[总产品需求 §§8.1、8.7](../../Docs/总产品需求.md#81-每一个问题都应该有自己的跟踪周期) · [总体技术架构 §§3.3、13](../../Docs/总体技术架构.md#33-case-是长期问题对象不是一次聊天) · [V1 产品需求 §§2.7–2.10、23–24](../../Docs/V1产品需求.md#28-task-与-execution) · [V1 技术设计 §§6.7、9、28.4、38](../../Docs/V1技术设计.md#284-plan--execution--review)

当前公开 Case 详情、默认同案回访摘要不供准确 Plan 版本。#418 的视图只承接已结算的 CONTINUE，#420 的暂停视图在没有已开启复盘和暂停历史时也不返回本版方案标识。已发布的 Plan、tasks 和常规 Review 读法均需要已知 Plan 版本。现行 Plan 读权限可以在该案中读到本人版本，数据库保证每案至多一个 ACTIVE 版本。原任务读取已经能读取并按真实来源权限投影该准确版本的任务与反馈。
[Case 投影](../../packages/contracts/src/schemas.ts#L1054-L1064) · [088 来源限定](../../db/migrations/088_phase4_caregiver_current_confirmed_return.sql#L34-L71) · [暂停视图](../../apps/server/api/src/services/caregiver-action-plan.ts#L2426-L2465) · [Plan 与 tasks 入口](../../apps/server/api/src/routes/caregiver-action-plan.ts#L167-L202) · [Review 入口](../../apps/server/api/src/routes/caregiver-action-plan.ts#L246-L258) · [045 本人 Plan RLS](../../db/migrations/045_phase4_caregiver_action_plan.sql#L199-L219) · [062 ACTIVE 唯一性](../../db/migrations/062_phase4_caregiver_plan_feasibility.sql#L68-L69)

## 冻结要求

1. **从 Case 找回同一准确版本。** 使用现有 `GET /api/v1/cases/{id}/tasks` 的明确选择 `?view=CURRENT_CAREGIVER_PLAN`，查询只接受这一项。当前本人方案和该版集合可披露时，200 严格返回 `{view, state: "AVAILABLE", planVersionId, items, checkins}`。`items`、`checkins` 逐项沿原 tasks 投影。同次 `ETag` 为 Case 版本，保留 `Cache-Control: no-store`。只在已获准且确认同一当前方案时，即使投影真实为空，也返回准确 `planVersionId`。空数组表达该集合的实际读取结果，不能替代来源或授权判断。没有可披露的当前方案时，200 仅返回 `{view, state: "UNAVAILABLE"}`。原 `?planVersionId=` 请求与严格响应保持既有合同。
   **追溯** U09/U10/U13、V1-C06/C07/C08/C09、V1 技术 §§7.3、28.4。

2. **按当前合法方案和原读授权投影。** 从有效会话和已核实成年家长本人管理范围进入，使用原 `CASE_READ`、`FAMILY_MANAGEMENT`、现行 Family/Case RLS 和既有锁边界。同一事务内核对 Case 为当前主案且处于 OPEN／EXECUTION，找出该案同 Family、本人拥有并实际确认的唯一 ACTIVE／CURRENT ACTION_PLAN，复用现行 exact Plan 读取和确认来源。无需以 Review、随访、旧回执、旧客户端缓存或第一条任务推定 Plan 版本。沿用同一 Plan 版本的原 tasks 读法，核对本人任务与反馈、Goal 基线及反馈引用的现行来源披露和适用 Consent。真实状态和原同版 `NEEDS_REVIEW` 投影仍受本来的保护检查控制。`AVAILABLE` 只表示当前同版身份和集合可披露。已标 `NEEDS_REVIEW` 的条目只供核对原事实，写资格由原命令独立判定。Plan 被替换、暂停或不再可证为当前时，旧版或另一版记录不能补齐本版。Case 越权、会话失效和真实基础设施故障沿原错误边界。
   **追溯** U09/U10/U13、V1-C01/C07/C20/C21/C25/C28/C32、V1 技术 §§6.7、9、27.3。
   [精确 Plan 读](../../packages/domain/src/caregiver-action-plan.ts#L231-L255) · [054 精确任务和反馈读取](../../db/migrations/054_phase4_caregiver_checkin.sql#L91-L147) · [原任务、来源与保护投影](../../apps/server/api/src/services/caregiver-action-plan.ts#L1636-L1677)

3. **继续已有读写。** 家长可以用该 `planVersionId` 经原 `GET /api/v1/plans/{id}` 按当前权限查看准确版本。本人明确提交反馈时，仍用原 `POST /api/v1/cases/{id}/checkins`、该 Plan 版本、当次 Case 的 `If-Match` 和 `Idempotency-Key`。所选 Task 仍须属于该版。原命令独立重验当前权源、版本及保护门禁。冲突后重读并由本人决定。新的 GET 只读取实际记录，各对象状态由原命令负责。
   **追溯** U09/U13、V1-C09/C20/C28、V1 技术 §§23、28.4。
   [原 Plan 读](../../apps/server/api/src/services/caregiver-action-plan.ts#L289-L341) · [原反馈守门与读写合同](contracts/caregiver-execution-feedback.md#23-ordinary-write-与-history-read-是不同-gate)

## 验收

1. 使用隔离 PostgreSQL 的正式 app role 和真实 TCP HTTP，从原业务入口提案、确认可执行并激活本人第一版方案。此时没有 OPEN、暂停、恢复或 CONTINUE 的记录。注销后同一人新登录，新读只带原 Case ID。对照数据库和原确认结果核对准确 Plan ID、Case ETag 及真实 Task。用新读给的 ID 实际调用原 Plan GET 和原精确 tasks GET，核对同案同版与任务投影。覆盖尚未反馈的真实空数组和本人已有同版实际反馈的恢复。原激活事务会物化任务，使用响应契约验证有合法 Plan 身份时可表达空任务集合，业务正例仍核对真实物化任务。
   [075 激活结算](../../db/migrations/075_phase4_caregiver_protected_write_locks.sql#L670-L695)
2. 用主案切走、复盘开启后暂停、替换方案、Safety 或关案的真实路径，核对当前视图不给出先前方案的目标或正文。另验证同案他人、跨家庭、失效会话、来源或 Consent 撤回及真实读故障。对现行保护条件不足而仍可读同版的情况，核对既有 `NEEDS_REVIEW` 保留，旧版记录不混入。比较读前读后的 Case、Plan、Task、Checkin、Schedule、pg-boss job、审计和回执，验证零业务写入。
3. 生成并检查 OpenAPI，验证两种 query 严格互斥，原精确 tasks 读法、Plan GET 和写反馈保持原合同。使用同版 ID 与 ETag 走原获准反馈路径，验证 Case 版本变化仍由原门禁拒绝陈旧提交。

## 交接到 Plan

已授权的 Plan 读取和已发布的 exact Task/Checkin reader 足以承接。沿原 Phase 4 路由、服务、领域读取、Zod 合同及共享 OpenAPI 源和生成件以 Mode A 继续。本增量与同 PR 的 [已约回访开启复盘](spec-confirmed-return-review-entry.md) 并行规划，执行入口与复盘入口各按自己的当前权源验收。以现有 SQL、权限和生命周期完成规划。若查明必须改动迁移或尚未归属的生产路径，独立准入本增量，原复盘范围继续交付。
