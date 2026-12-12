# 家长重登后从已约回访开启复盘

**阶段** Specify / Clarify / Spec Freeze，Mode A。
**归属** 原 Phase 4 家长行动计划及 T007 的 CASE_OVERALL 复盘。
**对账基线** `0936da22c0b6a08b42bef76d7ac9b20ae168c1b3`。

## 用户场景

家长在当前主案的 CASE_OVERALL 复盘中选择 CONTINUE，并确认本人下次返回的时间与时区。之后家长重新登录，从原 Case 看到仍有效的约定。本人点开复盘时，系统能把这次约定对应的准确 Plan 版本交给既有 OPEN 命令。家长只有 Case ID 也能完成这一过程。到达约定时间时，既有命令按数据库时间记录实际触发来源。
[总产品需求 §§8.1–8.2](../../Docs/总产品需求.md#81-每一个问题都应该有自己的跟踪周期) · [总体技术架构 §§12–13](../../Docs/总体技术架构.md#12-durable-service-orchestration长期服务不是一次请求) · [V1 产品需求 §§2.9、2.11 与 §24](../../Docs/V1产品需求.md#29-follow-up) · [V1 技术设计 §§6.7、9、24–25、28.4](../../Docs/V1技术设计.md#67-正常-phase-转换合同)

#418 的既有投影在数据库内已经得到准确 `planVersionId`，公开响应只给当前约定的日期、时区和状态。Case 详情、同案回访摘要不提供该 Plan 版本。读单份 Plan、读原随访历史、读常规 Review 及提交 OPEN 均需要调用方已有准确 Plan 版本。没有暂停历史且尚无开启复盘的普通 CONTINUE，`reviews?view=VOLUNTARY_PAUSE` 返回 `UNAVAILABLE`。因此新会话仅凭原案能读到时间，仍缺 OPEN 所需参数。
[#418 规格](spec-current-confirmed-return.md) · [数据库投影](../../db/migrations/088_phase4_caregiver_current_confirmed_return.sql#L56-L105) · [服务投影](../../apps/server/api/src/services/caregiver-action-plan.ts#L1975-L2005) · [公开路由](../../apps/server/api/src/routes/caregiver-action-plan.ts#L167-L217) · [Review 读取和命令](../../apps/server/api/src/routes/caregiver-action-plan.ts#L246-L274) · [暂停视图当前性](../../apps/server/api/src/services/caregiver-action-plan.ts#L2426-L2465)

## 冻结要求

1. **从该约定取得开启参数。** 沿用 `GET /api/v1/cases/{id}/followups`，新增准确查询 `?view=CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY`。路径参数 `id` 是原 Case ID，查询只接受这一项。经当前授权可取得目标时，200 严格响应为 `{view, state: "SCHEDULED", dueAt, timezone, trackingMode: "USER_INITIATED_RETURN", planVersionId}`。`view` 回显该字面量，`dueAt` 为同一持久安排的 UTC 六位小数瞬时，`timezone` 为该行的 IANA 时区，`planVersionId` 为该行绑定的 UUID。同次响应的既有 `ETag` 提供当前 Case 版本，保留 `Cache-Control: no-store`。无可披露目标时，200 的内容仅为 `{view, state: "UNAVAILABLE"}`。原历史查询和 `view=CURRENT_CONFIRMED_RETURN` 保留各自的严格请求与响应。
   **追溯** U15、U17、V1-C15/C16、V1 技术 §§24、28.4。

2. **以当前披露和当前计划为准。** 沿用 #418 的认证、`CASE_READ`、已核实成年家长本人管理、`FAMILY_MANAGEMENT`、RLS、Goal/Review 来源披露及适用 Consent。在同一事务和 Case 版本下，确认该案是本人获准的当前主案、处于 OPEN／EXECUTION，确切 Plan 仍为 ACTIVE／CURRENT，只有最新且未被取代的 SCHEDULED 日程，来源为已结算的同案、本人、同版 CASE_OVERALL v2 CONTINUE。复用现有 `CASE_OPEN_REVIEW` 授权检查决定可否提供 OPEN 的目标参数。参数只指向原命令，命令成功仍取决于提交时的全部检查。已取消、已切换、已关案、暂停、Safety 阻断、已开启复盘、有效性或来源失配时，这一读法不给目标。初次激活和 #420 恢复产生的安排沿各自已发布合同，不能回退到旧 CONTINUE。无访问范围为 404，失效会话为 401，真实读取故障沿既有错误响应。此 GET 只读，无业务副作用。
   **追溯** U15、V1-C01/C16/C18/C20/C21/C25/C28/C32、V1 技术 §§6.7、9、25、27.3。

3. **本人使用既有 OPEN。** 本人明确操作后，提交原 `POST /api/v1/cases/{id}/reviews`，正文 `{operation: "OPEN", planVersionId}`，请求的 `If-Match` 取同次读取的 `ETag`，并附该次操作的 `Idempotency-Key`。既有命令重验身份、Case 与来源，按数据库对约定时点的比较产生 `DUE` 或 `MANUAL`。在冲突后重读当前状态，由本人决定是否继续。复盘已经开启时，读取既有记录。有准确 `planVersionId` 时使用 Review FULL_HISTORY。只有 Case ID 时，当前获准的 `VOLUNTARY_PAUSE` 读法可以提供已开启复盘的准确方案和复盘标识，再沿原 Review 读取。上述既有读取的披露失败保持原处理。
   **追溯** U15、V1-C10/C11/C20/C28、V1 技术 §§6.7、23、28.4。
   [原 OPEN 入参](../../packages/contracts/src/caregiver-action-plan-schemas.ts#L294-L298) · [当前权源和并发检查](../../apps/server/api/src/services/caregiver-action-plan.ts#L2033-L2072) · [实际触发来源与结算](../../db/migrations/073_phase4_caregiver_case_review.sql#L627-L667)

## 验收

1. 用真实 TCP HTTP、隔离 PostgreSQL 的正式 app role 和原 Phase 4 合成家庭，从正常方案确认、OPEN、CONTINUE 创建带 offset、非默认 IANA 时区的约定。注销后由同一人登录，新会话的命令参数只能来自 Case ID 加本次 GET。对照持久 Schedule 和 Case 确认时点、时区、Plan ID 和 ETag 逐值相等，旧 GET 仍按原严格合同响应。比较 GET 前后的 Case、Plan、Review、Schedule、任务、pg-boss job、审计和幂等回执。
2. 让该真实约定经过数据库时钟。隔离测试可用明确标记的合成定义和缩短的时间窗口验证，不改写已生成的日程和业务状态。本人使用本次 GET 的目标和 ETag 走原 OPEN，核对同案同版新增一份 CASE_OVERALL、`trigger: "DUE"`、精确取消原安排及其工作。用确实尚未到时的独立约定确认原 `MANUAL` 语义。已开后再读取时，新的入口视图不提供开启参数，既有 Review 读取返回实际开启记录。同键重放只得到原回执。
3. 用正常命令验证读后 Case 发生变化的 409、再次读取及未写入第二份 Review。覆盖本人已开、主案切走再切回、关案、Safety 中断、来源或 Consent 失权、他人或跨家庭，以及 #420 已产生新安排时没有旧 CONTINUE 目标。单独验证真实读失败、无会话和未知或重复查询参数的原错误语义。正式生成的 OpenAPI 和严格解码验证新选择与原响应互不混淆。

## 交接到 Plan

已有准确权源在 088 的内部响应中。沿已归属的 Phase 4 路由、服务和 Zod 合同及共享 OpenAPI 源和生成件推进 Mode A。验证沿用已发布的随访 TCP／PostgreSQL 测试支架、原 Review 入口和 OpenAPI 对照检查。在原 PR 继续 Plan、Checklist、Tasks、Analyze 和独立 Audit 1。开发授权以其后记录为准。

本次验收终点是家长回来后从约定进入真实复盘。普通随访目前只持久化 `USER_INITIATED_RETURN`，渠道为空，`caregiver-followup` 已能按精确日程与修订入队。真实提醒仍需要收件人对该用途可验证的独立许可、实际渠道与模板、适用的频率和安静时段策略、受控 Worker 及部署、真实回执。人工回访另依收件人单独同意与实际运营能力。
[当前 Schedule 约束](../../db/migrations/053_phase4_caregiver_plan_execution.sql#L30-L52) · [现行 pg-boss 生产者](../../apps/server/api/src/db/caregiver-followup-queue.ts#L29-L64) · [V1 技术设计 §§25–26](../../Docs/V1技术设计.md#25-pg-boss)
