# Slice 12 回到同一个案后确认原首述 | 实施规划候选

目标是复用原回访动作与首次评估命令，在同一授权事务内消费家长这次对唯一原 W2 的确认。按已有 Phase 2 TypeScript/Fastify、Zod/OpenAPI 和 PostgreSQL RLS 落地。行为范围见[同目录 Spec](spec.md)。两次按需读取与确认字段已由后端总负责人和前端负责人回签。001、002、012 按下列责任落地，独立规划审核核对具体披露和当前资格。

## 1. 接口提案

| 入口 | 合同 |
| --- | --- |
| 默认 `GET /api/v1/cases/{id}/return-summary` | 原七字段、原默认 `actions: {state:'UNKNOWN'}`。仅显式 `include=ASSESSMENT_START_CONFIRMATION` 启用本功能。没有 `include` 的 `targetPersonId`、新模式重复参数和无效 UUID 沿现有 422 `VALIDATION_ERROR`。 |
| GET 显式请求、未选目标 | 同一 GET 只带 `include=ASSESSMENT_START_CONFIRMATION`，`actions` 仍为原 `UNKNOWN`，额外返回 `assessmentTargetChoices`。分支为 `{state:'AVAILABLE',items:[{targetPersonId:UUID,displayName:string}],hasUnidentifiedChoices:boolean}`（非空 items），`{state:'IDENTIFICATION_REQUIRED'}`（无可辨项且存在当次获准披露其存在的合格项需辨认），或 `{state:'UNAVAILABLE'}`。后两者无 items。`hasUnidentifiedChoices` 只反映获准披露其存在的合格不可辨项。 |
| GET 显式请求、已选目标 | 在同一 GET 增加 `targetPersonId=<UUID>`，使用下两行动作分支；选择投影字段省略。 |
| GET 有已核实动作 | 复用 `CaseReturnActionsSummary` 的 `{state:'VERIFIED',items:[{actionCode:'CASE_START_ASSESSMENT',decision:'ALLOWED',target:{operationId:'startDigitalUseAssessment',parameters:{id:A},expectedCaseVersion:v}}]}`。仅对本次 opt-in 的明确目标给结果。沿用原七字段及动作/目标 schema。该位家长可显示明确确认，POST 仍独立判断。 |
| GET 无可披露动作 | `actions: {state:'UNKNOWN'}`。当前能读取 Case 但确认不适用、来源或门禁未能获得正向结论时，无可执行目标、来源 ID/正文/版本或私密原因。现有认证、Case/RLS、no-store 和真实基础设施错误沿原合同。 |
| `POST /api/v1/cases/{id}/assessments` | 沿用 `Idempotency-Key`。新增第三个严格 body 变体 `{mode:'CONFIRMED_PRIOR_INITIAL_PROBLEM_STATEMENT',targetPersonId,expectedCaseVersion}`，选择该分支表示本次明确确认。原两个变体逐字段维持。成功仍为 200 + 原 `DigitalUseSceneResponse`，主节点 A1001，使用现有不透明 `inputRefs`，沿用 #308 溯源。 |
| POST 失败与重读 | 既有 401/404 处理无有效身份或当前案授权。版本漂移、非主案、已启动分别沿原 `409 STALE_CASE_VERSION`、`CASE_NOT_PRIMARY`、`CASE_PHASE_CONFLICT` 及原命令校验优先级。来源无效或该用法不成立用 `422 TRACEABLE_PROBLEM_STATEMENT_REQUIRED`。目标失效、错范围或仍不可辨沿 `403 TARGET_SCOPE_INVALID`。格式错误沿现有 422，经 Safety、Consent 或 Compliance 阻断用原状态，基础设施失败沿原错误处理。409 状态冲突或 422 来源失败后重读回访/Scene，仍适用时由家长重新确认。已启动使用当前 Scene；网络重试先用原 key 与原请求。 |

`actions` 原有 `VERIFIED / UNKNOWN`、`ALLOWED / BLOCKED / UNKNOWN`、`target.parameters` 与可选 `expectedCaseVersion` 取值来自 002 的严格合同。选项数据由显式请求单独披露，每个动作只绑定家长已选择的一个目标。 [回访 Schema](https://github.com/pyxm1618/xiaoshuyin/blob/f2e7a02137fd683cdef8357abff0ee7b236d8f50/packages/contracts/src/schemas.ts#L969-L1039) · [原评估 POST](https://github.com/pyxm1618/xiaoshuyin/blob/f2e7a02137fd683cdef8357abff0ee7b236d8f50/apps/server/api/src/routes/digital-use-assessment.ts#L112-L154)

## 2. 目标来源、时点与事务

**现有实际来源。** 002 Case 容器没有评估对象字段。003 W2 的 Person 是原提交者。007 切换不设对象，008 首次启动事务中的 012 写入才在 `digital_use_assessment_context` 固定目标。`/me` 是已登录操作者，`GET /families/current` 只给家庭摘要与人数，001 `POST .../members` 的本次 201 才给建档对象的 `personId`，PATCH 要求已知 ID。未起评时也没有 Scene 目标。现有 API 可使用已知对象的 ID，换会话后尚缺独立的选择读。`case_participants` 的已知参与关系各有用途和权限，不能代表首次评估对象。 [002 Case 列](https://github.com/pyxm1618/xiaoshuyin/blob/f2e7a02137fd683cdef8357abff0ee7b236d8f50/db/migrations/002_case_core.sql#L48-L59) · [001 家庭与成员入口](../../001-family-identity-core/contracts/identity-family-api.openapi.yaml) · [012 目标绑定](https://github.com/pyxm1618/xiaoshuyin/blob/f2e7a02137fd683cdef8357abff0ee7b236d8f50/apps/server/api/src/services/digital-use-assessment.ts#L920-L938)

1. **同一来源判定。** 在已有 Family/Case 持锁上下文读 `getAssessmentInitialStatement`，依赖 055 的一案一原 W2 约束，核对 actor Account/Person、Family/Case、陈述标记和可用性。按当前用途授权复核源，并沿已有 `resolveEvidenceRefs` 解析唯一 `DIALOGUE_MESSAGE`。使用 A 的 `CASE_PRIMARY_REVOKED`、`CASE_PRIMARY_ASSIGNED`；以严格正整数 `metadata.version` 证明原 W2 版本 < 切走版本 < 切回版本 ≤ 当前版本。A 最近一对有效切换的 `newPrimaryCaseId` 与 `previousPrimaryCaseId` 必须为同一非 A 的 B。以 A 的真实事件、A1001 和目标上下文核对从未启动。HTTP 输入、版本差、时间和 W1 创建回执都不充当切回证据。缺失可用证据走来源拒绝；投影不一致或 SQL 故障按真实错误处理。该查询只查 A 的作用域和必要事件字段。
2. **回访与选择。** 在 002 `withAuthorizedCaseRead` 出参边界内，先用同一 actor、锁内 A 和 `CASE_START_ASSESSMENT` 核验范围、W2 和适用的共同门禁。未选目标时，001 按当前 Family membership 和用途授权提供最小 Person/当前 `DISPLAY_NAME`，限于该 A 的评估候选读取。012 对每项重核 Family、非本人及现行 Safety、Consent、Compliance，按实际 owner 的最小可披露谓词保留可选项。只给有现行且可辨称呼的选项。同一人的同值记录可按原来源规则辨认，异值冲突、无现行名称和无法区分的同名对象按真实辨认状态处理。既有合法资料补全只在能定位正确 Person 时使用。

   已选目标时复用同一候选谓词，确认所选对象仍为当前可辨、可披露且具资格的选项，然后组合到原 `actions`。GET 与 POST 消费同一 owner 的判断，复用实际原锁次序，将只读核验和目标 INSERT 分开。可撤回依据沿 002 的释放约束。无来源证据或当前门禁拒绝时无可执行目标。选项限两个字段，身份资料、生日、合规/监护元数据、来源历史及首述信息均无披露。现有 no-store、401/404 和基础设施错误继续生效，GET 的业务写入为零。
3. **首次确认。** 012 保留公开入口和 RLS 上下文，传明确来源模式给 008 的 `startAssessmentInTransaction`。008 保留授权、`CASE_START_ASSESSMENT` 槽、Family→Case→适用依据锁、版本/phase 守卫和业务 SAVEPOINT。新分支在持锁后重新核实当前 Family/Case 动作权限、原 W2/切回谓词及适用门禁，按同一目标谓词重验该家长选定的当前可辨、可披露且具资格的同 Family 非本人目标。普通 Safety 先行阻断与原 Case 守卫仍生效。新模式只使用被复核的原 W2，缺源则沿原 422。通过后同一事务绑定目标、推进 `INTAKE→ASSESSMENT`、写原启动事件/审计、初始化 A1001、完成原幂等回执。008 的 phase/版本 CAS 权威保持单一，012 共用原 A1001 初始化。
4. **持久化及重试。** 现有 `CASE_ASSESSMENT_STARTED` 业务审计追加限本模式的结构化用途信息。可追溯字段为明确模式、`sourceMessageId`、`sourceCaseVersion`、`confirmedCaseVersion`、`confirmedByPersonId` 和目标。Family、Case、Account 和提交后的版本用原审计字段。原 Case 领域事件沿用三键 metadata，原 W2 行和原回执写集为零。审计、Scene 初始化和幂等成功随同一事务提交或回滚。
5. **幂等边界。** 新分支使用原 actor/命令/键和 canonical payload，模式、Family、Case、目标、期望版本进入摘要。原 Legacy/W3 摘要逐字节兼容。精确重放先核当前身份、案权限及既有来源披露边界，再回原已保存结果，任何版本差在重放中都不能再次启动。不可继续披露来源时用现有拒绝，原成功回执仍保存。新键重试受当前版本/phase 守卫；同键换模式、目标或版本触发原 mismatch。业务 4xx 延用 SAVEPOINT 和原幂等错误收据合同。原资格已失效后重读并重新确认才用新 key。

[003 首述源](../../003-evidence-core/spec.md#w2-首份问题陈述与恢复) · [007 切换事件](https://github.com/pyxm1618/xiaoshuyin/blob/f2e7a02137fd683cdef8357abff0ee7b236d8f50/packages/domain/src/cases.ts#L458-L511) · [008 启动事务](https://github.com/pyxm1618/xiaoshuyin/blob/f2e7a02137fd683cdef8357abff0ee7b236d8f50/apps/server/api/src/services/problem-formulations.ts#L844-L1055)

## 3. 落地范围与归属

采用既有 012 附录与 Mode A。当前 Main 所需生产路径均已被 001、002 或 012 精确授权。001 负责当前家庭范围和合法称呼的窄投影，002 负责 opt-in 与释放合同，012 负责该 A 的资格组合和选定目标在 008 原事务内重验。原 003 来源、007 写入、008 通用启动和 #399 首答后续由原责任方核对边界。共享路径和生成件由唯一指定写者在最终窗口从真实 Main 叠加最小差量。数据库计划为复用 055 W2、既有 Case/Scene/审计和幂等持久化，迁移编号需求为 0。若独立审核证明需要增补生产归属，再按实证范围走 Mode B 准入。

| 已登记生产路径 | 计划触点及归属 |
| --- | --- |
| `packages/domain/src/repository.ts` | 001。为该调用方提供最小、当下合法的家庭成员和可辨称呼读取，在原 RLS 与用途边界内工作。 |
| `apps/server/api/src/routes/cases.ts`、`packages/contracts/src/schemas.ts` | 002。回访 opt-in、选择投影及原动作。默认严格响应同原合同。 |
| `apps/server/api/src/routes/digital-use-assessment.ts`、`apps/server/api/src/services/digital-use-assessment.ts`、`packages/contracts/src/digital-use-assessment-schemas.ts` | 012。新 body、动作判定、同一启动入口和 Canonical 契约。 |
| `apps/server/api/src/services/problem-formulations.ts`、`packages/domain/src/scene-runtime-repository.ts`、`packages/domain/src/index.ts` | 012 已登记（首项有 008 共享权）。最小 owner 组合、同一来源判定和既有导出。 |
| `apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts` | 002/012 已登记共享。按最终回签更新两个既有 operation，生成件从准确代码生成一次，变更绑定逐路径只归一个 owner。 |

实施 PR 同步 002/012 原契约的实际受影响部分及精准合并绑定；具体清单见[任务](tasks.md)。规划候选沿已回签 API 提交。由独立规划员做实际 Analyze/Audit 1 与 Planning Freeze。产品实施由 012 固定开发者在 Owner 授权后接续同一 Draft。
