# T007 复盘保护观察实施计划

基于 [冻结规格](spec-review-protection-observation.md) d86acca776e9639ea696c23cc58f6e7af87b74cd、主线 efdc35f6。沿用其中四份 Authority 和验收，Phase 4 T007，Mode B。只交付当前本人复盘中的保护观察。003 保有 Evidence，002/039 保有转移，T007 保有入口与对应关系。

## PO1、PO3、PO4 · 原 reviews 严格联合

沿用 apps/server/api/src/routes/caregiver-action-plan.ts:241–290 两个 operationId，复用 bearer、原 Case ETag 格式、no-store 和错误合同。以下对象均严格拒绝多余字段。ID 用原 UUID，版本用原正整数，时间用原 UTC 时间格式。

- GET /api/v1/cases/{id}/reviews?view=REVIEW_PROTECTION_OBSERVATIONS 只收该参数。200 返回 {view,state:"UNAVAILABLE"} 或 {view,state:"AVAILABLE",caseId,caseVersion,planVersionId,review:{id,version:1},goal:{id,version},conditions}。响应 ETag 与持锁 Case 一致。conditions 按目标原顺序保留获准项，不重编号。每项 {conditionIndex,condition,observationMethod,definitionRef,input,choices}。conditionIndex 从零起，condition 和 observationMethod 为准许披露的原文。definitionRef 是当前服务端绑定摘要，覆盖本次家庭、案、本人、主体、方案及内容摘要、复盘、目标版本及有序原文、条件位置、采集定义标识/版本/内容及适用策略版本。仅作一致性检查。
- input 为 {valueType,unit?,valueStates,occurredTimeStates}，逐项来自实际定义，沿 003 ObservationValue、EvidenceTimeState。仅支持可无损表达、主体唯一且用户能从已授权条件辨明观察对象的定义。需额外提示、字段或不可表达的约束则不开放该项。不靠序号推导题意。choices 每条 {sourceRef:{type:"OBSERVATION",id},occurredTimeState,occurredAt,recordedAt,value}，仅 KNOWN，实际发生时间未知时 occurredAt 为 null。不得补时间或泄露原消息、主体档案、内部授权依据。按记录时间和 ID 稳定排序，不默认选择。除引用外可见内容仍相同而无法辨别的整组不列为可选。无可选记录仍可返回空数组。无可披露定义或当前目标不唯一时只返回 UNAVAILABLE。
- POST /api/v1/cases/{id}/reviews 使用原 If-Match 和 Idempotency-Key。请求 {operation:"RECORD_REVIEW_PROTECTION_OBSERVATION",planVersionId,review:{id,version:1},goal:{id,version},conditionIndex,definitionRef,occurredTimeState,occurredAt,value}。KNOWN 时间须给真实时刻，UNKNOWN 只给 null。value 完整复用 packages/domain/src/evidence.ts:189–196 严格分支及校验，数值单位按定义。定义允许的非 KNOWN 状态如实保存，不能进入候选。200 回执 {operation,caseId,caseVersion,planVersionId,review,goal,conditionIndex,definitionRef,sourceRef,recordedAt} 和同次 ETag。只追加，不改 Case 版本、阶段、Review、目标、既有证据或通知。多条观察可共享同一 Case 版本，客户端重新 GET 取实际集合，禁止把 ETag 当集合缓存凭证。

## PO2、PO3 · 当前性和事务

1. GET 走 CASE_READ。POST 新增 CASE_RECORD_REVIEW_PROTECTION_OBSERVATION，按 authorize.ts:639–640 及 authz.ts:100–108 原成人复盘分支限定 CASE / FAMILY_MANAGEMENT。两端沿 withCaregiverExecutionScope 的同物理事务，依次锁账户会话、当前家庭、统一授权、Case、本人有效成人资料。执行 Safety 与 ordinary progression。只允许 OPEN、primary、REVIEW。先验身份，写入再锁原幂等槽，键域沿 actor、purpose、commandType、key，摘要覆盖 familyId、caseId、expectedCaseVersion、action 及严格规范化全体 body。异载 409 IDEMPOTENCY_CONFLICT。同载也走当前校验，不直接发旧正文。
2. 服务端从 Case 定位唯一本人未完成的 CASE_OVERALL，复用 073 签名 pending/历史验证及 093 同条已结算恢复链，排除等待、暂停、已完成和旧轮次。按既有签名密钥、Review/Plan 写强度锁、当前 Goal/Formulation 和执行依据次序核实开立证明、本人、ACTIVE/CURRENT、版本和内容摘要、当前确认目标、原有序条件及依赖。原 Case 版本变化仅承认已有合法恢复链，写及重放须匹配当前 If-Match，变更后重新 GET。按既有来源锁序处理引用，同类多行按稳定 ID 锁，包括冲突组、相关人员资料、同意链及绑定，最后进入原受保护专业使用区间。先锁全部可变依据，再重读，禁止反向补锁。
3. 不改 003 内部 CASE_READ。逐人查当前家庭成员和可信现存 guardian，来源必须为当前本人且与主体不同。复用 packages/domain/src/caregiver-action-plan.ts:287–319、435–454、555–595 的 CASE、监护、现行处理和披露门，另查本次采集、读取或复盘用途对应授权与范围、同意链当前版本及有效证据。年龄或管理身份不能授予处理权。无适用许可不提供对应能力。保护定义由现有受保护规则责任方按精确业务依据读取，在原 reviewRules 可选装配上增量提供，绑定 Policy key/version、定义版本和摘要、授予用途、证据、有效区间及适用主体。与原 REVIEW 发布、标准和使用凭证同事务保护到结算。不存在生产默认值、临时许可或自定期限。
4. 依据可信定义产生 observationCode、确认状态、真实时间语义和有效区间，服务端固定 GUARDIAN_OBSERVATION 与双方身份。调用 003 recordObservation。106 新建不可变绑定，以真实 observation ID 唯一外键关联同事务新行，保存上述完整定位元组和定义依据、Case 写时版本及请求摘要，按本人同案同复盘索引。复用原签名协议的身份、事务、请求、操作和时效校验，独立用途，禁止复用旧签名。限定搜索路径，RLS、撤销公共及应用直接表权限，只给必要精确函数执行权。核对实际证据行与签名内容，禁止绑定历史行。延迟核验单一绑定、原审计事件及幂等回执同事务齐备。按 093 方式仅追加所需命令和审计词表，遇前驱漂移停止。审计不存明文观察。结算前再核生命周期、会话、授权、证据和受保护依据时效，失败整体回滚。重放须能从当前获准绑定和原行重建相同回执，失权不返回，提交响应中断按原恢复协议查询，不能重写。

## PO4、PO5 · 回读和转移

仅查同一目标元组的本人绑定记录。逐行重核来源、主体、定义、披露、冲突组、争议、替换及数据库实际时间有效性。用户选择仍通过原 ENTER_MAINTENANCE.sourceRefs，不增第四种 COMPLETE。对全部所选引用从可信存储分辨来源，不能把不可见绑定当作旧无绑定。存在本入口保护引用时，按绑定位置组成每项恰好一个且互异的映射。拒绝额外同项、跨轮次、换定义、漏项及用其他来源补齐。非保护用途原合法附加证据沿旧门。全无本入口绑定时沿原 039，不能追认为本入口。

传实际映射和当前版本依据给受保护判定，逐项严格等于 protectionEvidence 及有序 protectiveConditionObservations，保留原改善、时效、来源和所有转移检查。服务端和 106 对 101 结算的附加核验均须按实际所选集合与绑定比对，不能依请求顺序。只增加拒绝约束，不另写 Case 或改历史迁移。原 039 及历史披露遇本入口引用亦重验双方与相应用途，已完成后的合法历史按原合同判断，不要求仍在 OPEN REVIEW。重验失败不返回旧敏感内容。

401 会话，404 CASE_NOT_FOUND 隐藏越权和不可披露对象，422 VALIDATION_ERROR 拒绝格式，409 沿用 STALE_CASE_VERSION、CASE_NOT_CURRENT、SAFETY_HOLD_BLOCKED、REVIEW_BASIS_MISMATCH、REVIEW_EVIDENCE_UNVERIFIED/BLOCKED 等现有分支。读取缺业务目标用 UNAVAILABLE，真实故障按 500，不降格为空集合。

## 有限路径

已有 T007 准入仅用 packages/authorization/src/authorize.ts、apps/server/api/src/authz.ts、packages/domain/src/idempotency.ts、packages/domain/src/caregiver-action-plan.ts、packages/contracts/src/caregiver-action-plan-schemas.ts、apps/server/api/src/{routes,services}/caregiver-action-plan.ts、apps/server/api/src/openapi-spec.ts、packages/generated/openapi.{json,d.ts}。不新增 app 默认装配。既有服务超过三千行，仅保留原事务协调及调用点。新增 EXACT 两处，apps/server/api/src/services/review-protection-observation.ts 独立承担定义、绑定和投影核对，db/migrations/106_phase4_review_protection_observation.sql 承担持久绑定及结算约束。不得修改 003、002 既有写者、历史迁移或占用 102–105。变更准入须回到 Mode B。
