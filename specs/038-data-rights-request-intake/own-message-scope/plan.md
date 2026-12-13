# Implementation Plan: Slice 38 — 单条首答核实及停用

## Upstream Traceability

[规格](spec.md) Blob 70683f20960cfc60eff79cb0ec11521344e2643f。U18，V1-C20/C21/C27/C28/C31/C33/C34/C35，V1-X13，技术设计 §§28.9–28.11、34.2–35。规划二席候审输入，Mode B；原 PR 记录 Spec Freeze 后才可正式采纳。

## Summary

只允许原有效办理人核实一件已接手申请。核定、停止使用、传播待办、审计与回执同事务。核定前仍可正常依法读取。核定后不可恢复正常用途。本组不执行清除或恢复。

## Technical Baseline

a0f59372ebeef2f253662607297eb49b5385cbfc，Phase 5。沿 PostgreSQL 18、Fastify、Zod、现有身份/C3/RLS 和命令幂等。089 只有 PENDING 且 message_id 无外键。092 限定一次认领更新，锁定身份和任命。新增迁移须兼容两套原触发器、RLS、审计、唯一索引和不可变回执，不能只放宽状态枚举。

## Constitution Check

不修改 Authority、已交付迁移、原冻结任务、现有任命或专业规则。隔离合成验证与真实开放分开。停用不是删除证明，业务库传播清单不能替代独立加密账本。

## Design

### Existing Contracts Reused

1. 沿 092 实际会话、身份、C3 父子分派和锁序。仅原认领 account/person、assignment、parentGrant 与当下同家庭同 Case 生效链全部匹配。核定及重放均复核，撤权、到期、替换任命不继承。认领后列表已移除该件，原认领回执 requestId 和原 Case 路径供明确操作，不开放范围搜索。
2. 以 089 行确定申请人账户/本人、家庭、Case、message。按 089 核当前成人、成员、创建人和来源权属。004 必须非首陈述，080 同 node/历史 visit/caregiver、Case 与家庭，节点 A2001、场景包 v1、问句版本沿 038 来源选择。不得把历史 visit 强制等同当前访次。070/071 运行按消息三元组及 actor、case_version 匹配。消息回执按 actor + CASE_MESSAGE_CREATE + message_id/run_id，受理按申请人及 id，认领按办理人及 requestId。检查实际命令、状态、审计与绑定。独立键重复受理的 200 与原 201 分开，缺失矛盾拒绝，禁止读正文核验。
3. 锁定并复查同一申请和来源，沿原命令锁序，无序相交采用 NOWAIT 冲突整笔重试。核定事实唯一，版本 1，数据库时钟记录 verifiedAt 与其后 168 小时截止。保留原已核范围唯一性，不能因退出 PENDING 对同一来源重新受理。原提交、认领历史回执不变，旧键仍先执行各自当前权限检查。

### Data and Migration Impact

099 仅在 097、098 真实前驱已齐且路径生效后实施。限制性 RLS、私有范围和传播记录、受控核定函数，固定搜索路径、撤销 PUBLIC、无通用 DML 或旁路授权。保留原接手事实，明确 092 接手与核定两条受限更新分支，拒绝复写、倒退、直接插入已核状态。核定事务把 data_requests 转为 IN_PROGRESS，持久化精确停止标记和传播记录，以请求、版本、载体和内部引用去重，有证据才可判无命中。审计及回执失败均回滚。

直接匹配 assertions/observations.source_message_id + family/case，禁止误停其他来源。涉及衍生副本须按真实引用追踪，禁止全文猜测。037 按 family 与 source_case_id 或 result_case_id 枚举双向及关联幂等槽，只作非目标对照；无权删除关系、对端、结案、历史回执或 096 独立回访安排。

### Authorization / Safety / Compliance Impact

普通读取限制在数据库生效，覆盖消息、运行及直接证据，保护 071 特权执行函数和并发新增派生引用。保留 080 占位，不隐藏占用事实导致重发挑战。当前回执经消息联查失效，来源选择不得因过滤同秒项误认剩余项。原消息幂等槽保留，旧键不得返回已停用引用或插入第二条。GET 运行及消息旧回执按原不可见语义 404；当前元数据 null；原本人申请进度仍可查。

并发读取、重放、生成、队列及释放不得仅凭早先快照。消费者在实际使用前以同一来源串行化并复核，核定先成功则零释放，使用先完成才允许随后核定，过期快照中止。不得仅靠 REPEATABLE READ 或缓存。任何已存在的消费者无法证明最终保护，禁止该范围核定成功及开放，列出未覆盖接点交原写者；不得静默跳过或扩大停用至整案。保持法定 Safety、审计和权利处理的独立目的限制。

### API / Contract Impact

新增 POST /api/v1/staff/cases/:caseId/data-requests/:requestId/verify-scope，严格空对象、原幂等键约束，200 仅 requestId、verifiedAt、onlineDueAt；401 未认证，404 不可见，409 已核异键或范围冲突，422 输入错误。相同键同载荷返回同一核定时间，不重置期限。沿本人 GET /api/v1/data-requests/:id 与 SCOPE_REVIEW_CLAIM 视图，PENDING 原样，已核状态附 verifiedAt、onlineDueAt 和未完成载体类别，隐藏人员和内部引用。沿 private,no-store。生成 OpenAPI 与类型，原 statusAtSubmission 永为 PENDING。

### AI / RAG / Eval Impact

不新增模型调用。登记运行、上下文、临时副本、缓存、Memory/Embedding、索引及可识别观测样本。发送、重试、迟到结果和释放受同一来源停用约束。禁止以无回执证明无复制。

### Async / Notification / Side-Effect Impact

纳入应用在线记录、Case/Plan/Task 实际引用、日程、pg-boss 载荷、导出和受控对象副本。每项记录待核、已证无命中、待处理或失败及证明引用，逐项守恒；有未判定引用风险须防止业务使用。失败保留重试和原期限，进度如实呈现 PARTIAL/FAILED，不以推送或写账代替清除。不创建第二工作流或通知。

## Project Structure

下列为有限实施写集，路径相对仓库。授权以有效 Main 为准，本稿不写登记。

- 唯一拟新增 EXACT 为 `db/migrations/099_data_rights_own_message_scope.sql`，归 038，编号待统一窗口确认。
- 038 现有归属：`apps/server/api/src/routes/data-requests.ts`、`apps/server/api/src/services/data-requests.ts`、`apps/server/api/src/openapi-spec.ts`、`packages/domain/src/data-requests.ts`、`packages/domain/src/data-request-schema.ts`、`packages/domain/src/idempotency.ts`、`packages/authorization/src/authorize.ts`、`packages/contracts/src/data-request-schemas.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts`。只按差量登记。
- 003/030 原写者独占 `apps/server/api/src/routes/messages.ts`，仅精确重放和运行读取最终保护；012 原写者独占 `apps/server/api/src/services/digital-use-assessment.ts`，仅当前首答读取保护。沿各自原 feature change-binding，不给 038 新增共享归属。031、032 实际新消费者由原写者按届时真实候选收敛，未列路径不得先写。
- 测试 `tests/db/data-request-own-message-scope.test.ts`、`tests/integration/data-request-own-message-scope.test.ts`、`tests/integration/openapi.test.ts`、`tests/setup/migrations.ts`，沿实际 G1、迁移库存与绑定增量，不改历史期待。

## Verification Plan

按 [任务](tasks.md) 先红后绿，真实角色和受控并发，单独对账原键、原消息、精确派生和无关对照。用实际 098 前驱、冷迁、故障回滚、重跑和恢复前只读拒绝证据。正式 CI、独立 Audit 2、Owner 合并与真实环境验收分开。

## Rollback / Recovery

核定前失败无残留。核定提交后回退应用须维持数据库拒绝，不得回退至可绕开停用的旧读者。禁止删除范围、重置计时或丢弃传播记录。独立加密私有持久账本仅存必要标识、版本、范围和状态；旧备份恢复必须先隔离、取最新账本、逐项重放并验证，再允许开放。账本不可得或落后时保持隔离。本组无恢复执行权；七天清除、五十天滚动保留、供应商责任分别验收。

## Complexity Exceptions

无。若新增消费者、前驱或权限改变，先收敛精确差量再复审。
