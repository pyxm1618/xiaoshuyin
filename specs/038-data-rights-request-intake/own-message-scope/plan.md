# Implementation Plan: Slice 38 — 单条首答核实及停用

## Upstream Traceability

[规格](spec.md) Blob 70683f20960cfc60eff79cb0ec11521344e2643f。U18，V1-C20/C21/C27/C28/C31/C33/C34/C35，V1-X13，技术设计 §§28.9–28.11、34.2–35。Mode B。原规格提交 b7f1ab64251258a6583a13213550a0adac7e92b7，独立规划二席按上述固定 Blob 收敛。

## Summary

只允许原有效办理人核实一件已接手申请。核定、停止使用、传播待办、审计与回执同事务。核定前仍可正常依法读取。核定后不可恢复正常用途。本组不执行清除或恢复。

## Technical Baseline

a0f59372ebeef2f253662607297eb49b5385cbfc，Phase 5。沿 PostgreSQL 18、Fastify、Zod、现有身份/C3/RLS 和命令幂等。089 只有 PENDING 且 message_id 无外键。092 限定一次认领更新，锁定身份和任命。新增迁移须兼容两套原触发器、RLS、审计、唯一索引和不可变回执，不能只放宽状态枚举。

## Constitution Check

不修改 Authority、已交付迁移、原冻结任务、现有任命或专业规则。隔离合成验证与真实开放分开。停用不是删除证明，业务库传播清单不能替代独立加密账本。

## Design

### Existing Contracts Reused

1. 沿 092 实际会话、身份、C3 父子分派和锁序。仅原认领 account/person、assignment、parentGrant 与当下同家庭同 Case 生效链全部匹配。核定及重放均复核，撤权、到期、替换任命不继承。认领后列表已移除该件，原认领回执 requestId 和原 Case 路径供明确操作，不开放范围搜索。
2. 以 089 行确定申请人账户/本人、家庭、Case、message。按 089 核当前成人、成员、创建人和来源权属。004_evidence_core 的 dialogue_messages 按 055 的 initial_statement_source 与 initial_statement_case_version 均为空确认非首陈述，080 同 node/历史 visit/caregiver、Case 与家庭，节点 A2001、场景包 v1、问句版本沿 038 来源选择。不得把历史 visit 强制等同当前访次。070/071 运行按消息三元组及 actor、case_version 匹配。消息回执按 actor + CASE_MESSAGE_CREATE + message_id/run_id，受理按申请人及 id，认领按办理人及 requestId。检查实际命令、状态、审计与绑定。独立键重复受理的 200 与原 201 分开，缺失矛盾拒绝，禁止读正文核验。
3. 锁定并复查同一申请和来源，沿原命令锁序，无序相交采用 NOWAIT 冲突整笔重试。核定事实唯一，版本 1，数据库时钟记录 verifiedAt 与其后 168 小时截止。保留原已核范围唯一性，不能因退出 PENDING 对同一来源重新受理。原提交、认领历史回执不变，旧键仍先执行各自当前权限检查。

4. 089 的 pending 部分唯一索引不足以保证核定后不再受理。保留原 ON CONFLICT 适配并给同主体同源永久唯一守卫。089 的正常 POST 不因停用而读取原消息；已核定的同源新键按原来源不可用语义拒绝。原提交键只在本人当前权利授权、原键与请求摘要、原申请及原回执完全匹配时回原 PENDING 快照。092 现行 claim 只定位 PENDING，须给已核定行增加严格的原办理人、原授权链、原认领键及摘要匹配的历史回执分支，绝不重新认领。本人索引仍仅返回四字段，不得用当前状态覆写旧提交回执。
5. 新核定沿 DATA_RIGHTS 的原 Case 分派和 DATA_RIGHTS_STAFF_REVIEW，单独登记核定动作、命令与审计词表，不用 claim 命令代替。沿 092 先锁身份、父授权、子分派。再锁申请、身份和来源时与现有 Family → Case、消息幂等顺序对照，遇逆序用 NOWAIT 退避。与普通使用共享同一来源行锁和可见版本，核定须原子改变受锁版本，旧快照遇到变更必须失败。读者若只在早期读 RLS、核定只插入独立表，不能证明最终互斥。提交前重验有效期，提交结果不明时用原键恢复，重放不延长截止时间。

### Data and Migration Impact

099 仅在 097、098 真实前驱已齐且路径生效后实施。限制性 RLS、私有范围和传播记录、受控核定函数，固定搜索路径、撤销 PUBLIC、无通用 DML 或旁路授权。保留原接手事实，明确 092 接手与核定两条受限更新分支，拒绝复写、倒退、直接插入已核状态。核定事务把 data_requests 转为 IN_PROGRESS，持久化精确停止标记和传播记录，以请求、版本、载体和内部引用去重，有证据才可判无命中。审计及回执失败均回滚。

直接匹配 assertions/observations.source_message_id + family/case，禁止误停其他来源。涉及衍生副本须按真实引用追踪，禁止全文猜测。037 按 family 与 source_case_id 或 result_case_id 枚举双向及关联幂等槽，只作非目标对照；无权删除关系、对端、结案、历史回执或 096 独立回访安排。

#### 037 与非目标守恒

按 085 的 app.case_recurrence_links 关联 Family，分别以 source_case_id、result_case_id 命中目标 Case，按 result_case_id 逐条对账。以链接为分母，用 idempotency_slot_id 左连接原槽，检查原授权主体、CASE_CREATE_RECURRENCE、201、sourceCaseId、caseId 与旧 source_version。不得以缺槽、回执矛盾或不可见当作无关系。该类异常记为待核，无法证明停用覆盖时拒绝本次核定。只在限定内部事务读取必要引用，不新增直表授权。单条消息没有证明整案或两端关系属于删除范围，不更新、删除或隐藏 085 关系、原回执、对端 Case、083 结案或独立 096 文件。若实际派生物有该消息精确引用，停用命中派生物，不沿关系递归扩大范围。将来合法整案删除才按 037 独立合同处理双端 FK 及原回执，不属于本组。

### Authorization / Safety / Compliance Impact

普通读取限制在数据库生效，覆盖消息、运行及直接证据，保护 071 特权执行函数和并发新增派生引用。保留 080 占位，不隐藏占用事实导致重发挑战。当前回执经消息联查失效，来源选择不得因过滤同秒项误认剩余项。原消息幂等槽保留，旧键不得返回已停用引用或插入第二条。GET 运行及消息旧回执按原不可见语义 404；当前元数据 null；原本人申请进度仍可查。

并发读取、重放、生成、队列及释放不得仅凭早先快照。消费者在实际使用前以同一来源串行化并复核，核定先成功则零释放，使用先完成才允许随后核定，过期快照中止。不得仅靠 REPEATABLE READ 或缓存。任何已存在的消费者无法证明最终保护，禁止该范围核定成功及开放，列出未覆盖接点交原写者；不得静默跳过或扩大停用至整案。保持法定 Safety、审计和权利处理的独立目的限制。

### API / Contract Impact

新增 POST /api/v1/staff/cases/:caseId/data-requests/:requestId/verify-scope，严格空对象、原幂等键约束，200 仅 requestId、verifiedAt、onlineDueAt；401 未认证，404 不可见，409 已核异键或范围冲突，422 输入错误。相同键同载荷返回同一核定时间，不重置期限。沿本人 GET /api/v1/data-requests/:id 与 SCOPE_REVIEW_CLAIM 视图，PENDING 原样，已核状态附 verifiedAt、onlineDueAt 和未完成载体类别，隐藏人员和内部引用。沿 private,no-store。生成 OpenAPI 与类型，原 statusAtSubmission 永为 PENDING。

合同细化：沿原 8–128 字符 Idempotency-Key，verify-scope 的 200 为严格 {requestId:UUID, verifiedAt, onlineDueAt}，时刻均为数据库 UTC RFC3339 六位小数。认证 401，缺失、他案或失权 404，范围不可证、键冲突或已核异键 409，非法请求 422，未预期故障 500。默认详情保留 id/type/scopeKind/submittedAt。status=PENDING 时按旧形状；status 为 IN_PROGRESS、PARTIAL 或 FAILED 时另含 verifiedAt、onlineDueAt、pendingCategories，SCOPE_REVIEW_CLAIM 另加原 scopeReviewClaim。pendingCategories 只含下列不重复类别，按列举顺序投影，不含内部 ID 或证明。所有权利响应保持 Cache-Control: private, no-store。原 POST、 claim、本人索引、096 分支固定合同须反向投影校验。

### AI / RAG / Eval Impact

不新增模型调用。登记运行、上下文、临时副本、缓存、Memory/Embedding、索引及可识别观测样本。发送、重试、迟到结果和释放受同一来源停用约束。禁止以无回执证明无复制。

### Async / Notification / Side-Effect Impact

纳入应用在线记录、Case/Plan/Task 实际引用、日程、pg-boss 载荷、导出和受控对象副本。每项记录待核、已证无命中、待处理或失败及证明引用，逐项守恒；有未判定引用风险须防止业务使用。失败保留重试和原期限，进度如实呈现 PARTIAL/FAILED，不以推送或写账代替清除。不创建第二工作流或通知。

传播类别为 SOURCE、EVIDENCE、CASE_PLAN_TASK、AI_RUN_CONTEXT_CACHE、MEMORY_EMBEDDING_INDEX、SCHEDULE_JOB、EXPORT、OBSERVABILITY、CONTROLLED_OBJECT。每类必须有行或有证明的无命中，登记时与提交前复查基数；按类别及引用去重。未核、待处理、失败均入 pendingCategories。每次处理失败保留已有停用、义务和证据。尚未执行清除保持 IN_PROGRESS；已尝试且有失败、无已证清除项为 FAILED，有已证清除项但仍有未清项为 PARTIAL。无命中不算清除成功，超时不改原截止时间。本批仅允许真实受控失败回写及可重试义务，不签发清除成功证明、不开放手工改阶段、无独立账本不得开放真实核定。

## Project Structure

下列为有限实施写集，路径相对仓库。授权以有效 Main 为准，本稿不写登记。

- 唯一拟新增 EXACT 为 `db/migrations/099_data_rights_own_message_scope.sql`，归 038，沿联合准入 own-message-scope-099，授权未在 Main 生效。
- 038 现有归属：`apps/server/api/src/routes/data-requests.ts`、`apps/server/api/src/services/data-requests.ts`、`apps/server/api/src/openapi-spec.ts`、`packages/domain/src/data-requests.ts`、`packages/domain/src/data-request-schema.ts`、`packages/domain/src/idempotency.ts`、`packages/authorization/src/authorize.ts`、`packages/contracts/src/data-request-schemas.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts`。只按差量登记。
- 003/030 原写者在既有 003/030/031 归属内仅改 `apps/server/api/src/routes/messages.ts`，仅精确重放和运行读取最终保护；012 原写者在既有 012/002 归属内仅改 `apps/server/api/src/services/digital-use-assessment.ts`，仅当前首答读取保护。沿各自原 feature change-binding，不给 038 新增共享归属。031、032 实际新消费者由原写者按届时真实候选收敛，未列路径不得先写。
- 测试 `tests/db/data-request-own-message-scope.test.ts`、`tests/integration/data-request-own-message-scope.test.ts`、`tests/integration/openapi.test.ts`、`tests/setup/migrations.ts`、`tests/db/migration-atomicity.test.ts`、`tests/db/case-primary-switch-shared-vocabulary.test.ts`、`tests/db/problem-formulations-main009-upgrade.test.ts`、`scripts/openapi-check.mjs`、`scripts/g1-case-inventory.json`、`.specify/change-bindings/038-own-message-scope.json` 仅限实际合同对照、命令词表与库存绑定增量，不改历史期待。

## Verification Plan

按 [任务](tasks.md) 先红后绿，真实角色和受控并发，单独对账原键、原消息、精确派生和无关对照。用实际 098 前驱、冷迁、故障回滚、重跑和恢复前只读拒绝证据。正式 CI、独立 Audit 2、Owner 合并与真实环境验收分开。

## Rollback / Recovery

核定前失败无残留。核定提交后回退应用须维持数据库拒绝，不得回退至可绕开停用的旧读者。禁止删除范围、重置计时或丢弃传播记录。独立加密私有持久账本仅存必要标识、版本、范围和状态；旧备份恢复必须先隔离、取最新账本、逐项重放并验证，再允许开放。账本不可得或落后时保持隔离。本组无恢复执行权；七天清除、五十天滚动保留、供应商责任分别验收。

## Complexity Exceptions

无。若新增消费者、前驱或权限改变，先收敛精确差量再复审。
