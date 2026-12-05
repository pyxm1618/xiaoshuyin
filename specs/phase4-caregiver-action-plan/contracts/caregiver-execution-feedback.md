# T007 有界合同：本人反馈、精确回读与既有 Safety Hold 消费

**用途：**现有 Phase 4 / T007 的实施冻结合同，供 GOAL-R 消费本轮真实结果；不是新的 Spec、路线图、完整 T007 验收或生产批准。追溯 FR-004–FR-006、U13/U15、V1-C02/C03/C09/C10/C20/C25/C28/C32、Case H/I/J；技术 §§7.3、8.5–8.6、9、23–25、27.3、27A、28.4。沿用 `spec.md` blob `6959a42d6fd20070435ef0d7203e578b08ac288f` 与 [t007-intake.md](../t007-intake.md)。

## 1. Analyze：准入结论与禁止范围

### 1.1 054 可以追加，但不是旧 checksum 的升级方案

审查输入：开工 Main `25d7c753933861bf37f06c15ace2fea7d3a43aee`；治理刷新 Main `9aa91fc00c3949d6874cdcbf607221c78363b4bc`；当前 intake Head `f4cb1a7b3ea3532efb25c941a1a95a49a24ac981`。后两次变化分别只有 AGENTS 专业素材规则、intake；四 Authority、既有 Phase 4 规划与生产/迁移/Registry blobs 未变。

| 实际依据 | 对本轮的约束 |
|---|---|
| Main `.specify/implementation-ownership.json`，rule `phase4-caregiver-checkin-migration-054` | EXACT `db/migrations/054_phase4_caregiver_checkin.sql` 属于本 feature；不授予其他文件。 |
| #256 合并 `3b88317542e1a18b7d894f01b459785bc41a36a9`；实际差异为 Registry、静态守卫及其回归 | 准入 054 的唯一 `CREATE TABLE checkins` 声明；未发布/应用 054 SQL，也未把其完整文件绑定为不可扩展制品。 |
| `scripts/guard-static.mjs:390–406`；`tests/architecture/phase4-migration-scope.test.ts:94–110` | 在该精确路径允许 `checkins`；`reviews`、异 schema、复制路径仍拒绝。静态放行不代替本合同的实质审核。 |
| #239 OPEN/Draft，Head `fb3f7d650723f66974b7c37cbd25ab1055d16ef0`；实际 66 行及 Owner 讨论 | 原存储明示等待 later Common Core command。保留旧分支/Head/证据的评论，不等于冻结新候选整文件的字节；本次是明确的 T007 范围接续，不沿用旧存储审计为运行时 PASS。 |
| `scripts/db-migrate.mjs:523–551`；原 `plan.md` B1 第 72 行；技术 §5 数据访问/migration history 约束 | 已应用同名文件受整文件 SHA-256 约束，追加也会改变 checksum。不得改记录、删除历史、换名重跑或改已 Main 迁移。 |

原 054 必须作为新文件的**前 3212 bytes**逐字节保留，包括最后换行：Git blob `3ea4bbec1db53c54631c85ca6b832e949fb1e9be`，SHA-256 `6668c9ca9ab5dcc9f81f7047406b43759ed1d7d8b984c316b1529cacf71f82ba`，66 行。不复制 #239 的旧 runtime 或已被 Main 吸收的两个硬编码测试修订。原 Checkin 测试保留准确存储断言，接续共享 inventory helper。

**合法支持的安装目标：**空库按文件名顺序安装；已完整应用当前 Main、但没有任何 054 历史记录的隔离库/经批准目标补入 054。runner 对缺失的未应用文件可补执行，不能把“054 < 070”本身当成必须 forward 的理由。

**停止条件：**目标已有旧 054 的应用记录/需保留的 checksum，或出现绑定该整文件不可扩展的真实冻结记录。此时停止追加消费，原 bytes 不变；另需单独审核、CI 与 Owner 合入的 EXACT forward 准入。本合同不处理旧 checksum 升级，也不重新基线化它。旧 #239 报告的隔离库应用不是不存在 checksum 的证明；保留其证据，不能用该库验证追加升级成功。当前已知本轮隔离库是 Main 67 migrations、无 054；此环境信息来自 intake，须 Development 在实际运行前复查。

071 已由 `origin/spec/031-ai-task-runtime-foundation` 预留 `db/migrations/071_ai_task_runtime_lifecycle.sql`；072 在 417 refs / 77 Registry blobs 的 intake 盘点中未见占用，**不是准入，也不在此预留**。没有上述停止条件时，本轮无需新 forward 路径。

### 1.2 本轮交付与开放余项

- 本轮：054 原存储 + 窄 signed `RecordExecution`；GET tasks 的真实 Task 与原始 Checkin collection；GET followups 的真实 SCHEDULED/CANCELLED 历史；消费已经成立的 Case SAFETY_HOLD，持久化抑制该 caregiver 执行集合。
- 不新增表，不改已 Main migration，不拓宽 Checkin author FK，不新增普通 Task 写入，不重新计算 Plan hash，不改 T006 DTO/confirmation receipt，不写普通 `cases.status/phase/version`。
- 不新增 GET checkins、Review 路由占位成功、Safety 风险判定/阈值/解除入口、专业结论、Outcome 分类、通知渠道、worker、队列管理器或新 Consent purpose。
- **完整 T007 仍 OPEN：**CASE_OVERALL Review open/read/complete、CONTINUE/ADJUST_PLAN/REASSESS 与其它既有 next-action owner 的接续仍按原 Spec、T007 checkbox 和原 VERIFY 验收。A5001/A5002 不合并、不代做。存储、入队、取消 job 或本轮三条 API 均不能替代这些条件。

## 2. 冻结 HTTP 与读写语义

精确三操作见 [caregiver-execution-feedback.openapi.yaml](caregiver-execution-feedback.openapi.yaml)。它细化总 candidate YAML 中尚未实现的三个 operation；不改变旧 catalog/draft/plan-history YAML、T006 GET Plan、feasibility/confirm 或 immutable receipt 的结构。代码侧唯一 schema 源仍是 `packages/contracts/src/caregiver-action-plan-schemas.ts`，由同一 Zod 驱动路由及生成合同。

| 方法 / 路径 / operationId | 冻结行为 |
|---|---|
| POST `/api/v1/cases/:id/checkins` / `recordCaregiverPlanCheckin` | 七个必填字段及原可选 `taskId`；201 原六字段 receipt；Case ETag 与 no-store。 |
| GET `/api/v1/cases/:id/tasks?planVersionId=…` / `listCaregiverPlanTasks` | exact collection `{planVersionId, items, checkins}`；Task 是已 materialize 的真实行，不用 Plan JSON 伪造 Task ID。 |
| GET `/api/v1/cases/:id/followups?planVersionId=…` / `listCaregiverPlanFollowups` | `{planVersionId, items}`；此 endpoint 的独立 Followup view 增加 `status`、nullable `cancelledAt`，不扩展 T006 内嵌 followup schema。 |

### 2.1 请求、作者与不确定性

必填恰为 `clientSubmissionId, planVersionId, executionState, barriers, observedChanges, newConcerns, sourceRefs`；可选 `taskId` 缺省写 NULL，显式 null 非法。所有对象 strict。UUID 按既有 Zod UUID 规则校验，比较/业务 hash 使用小写；sourceRefs 经 UUID 规范化后的 `(type,id)` 唯一。数组顺序及文本原值保留，不 trim、重排或改写存储内容；文本项至少一个非空白字符，空数组允许。复用当前 body-size 与 header 规则，不额外创造专业必答题、评分或阈值。

`executionState` 仅 UNKNOWN/IN_PROGRESS/PARTIAL/COMPLETED/NOT_EXECUTED。执行程度、障碍、变化、新担忧四类字段都是**实际已认证 caregiver 的报告**，不是其他成员的直接 Statement、孩子确认、Consent、专业 Fact 或改善结论。作者从当前 Account↔Person/session 得出；请求不能提供作者/Family/风险/批准/专业结论字段。允许 UNKNOWN + 全空数组 + 空 sourceRefs 的本人报告。没有 Checkin 返回 `checkins: []`，其执行/效果语义为 UNKNOWN；不能改成未执行、失败、无担忧、有效或 LOST_CONTACT。已报告 UNKNOWN 与没有报告由行的存在区分。

Checkin 不修改 Task.state。Task.state 返回真实存储状态；Checkin.executionState 另行展示用户报告，不能以某个 Task 的 COMPLETED 宣布整个 Plan 或 Outcome 完成。负面、冲突、不愿回答及保护条件恶化的原始报告/合法来源保持原样；不新增 DECLINED execution enum、不把既有来源的 DECLINED/CONFLICT 转成成功。无 sourceRefs 不妨碍本人报告成立，但不能证明独立或专业结论。

### 2.2 外部来源逐项校验

sourceRefs 仅 ASSERTION/OBSERVATION/DIALOGUE_MESSAGE/CHECKIN。每项必须由真实 owner 行验证存在、精确 Family/Case、当前披露/purpose/处理权限、实际 source identity：

- DIALOGUE_MESSAGE 必须属于当前 Account 与 Person；可忠实保留其描述孩子的文本，不抽取成孩子本人陈述。
- ASSERTION/OBSERVATION 复用 Evidence 的 `listFormulationAccessibleEvidenceRefs`、精确行读取及 caregiver source/subject 边界。SELF_STATEMENT 仍 source=subject=actor；GUARDIAN_OBSERVATION/真实 GUARDIAN_RELAY 需要现行 guardian 关系、适用 CASE processing/Consent/visibility；其他成员的私有输入与伪造 SELF_STATEMENT 拒绝。不能只调用较弱的 row-existence helper 或把 RLS 当授权。
- CHECKIN 只能引用已存在、同 author、同 PlanVersion/Case/Family 的历史报告；不得自引、前向引用、跨版本借用或伪造来源。其可披露来源链也逐项校验，异常环/缺失拒绝；无需向通用 EvidenceRef union 添加 CHECKIN。
- 来源的 UNKNOWN/DECLINED/CONFLICT、时间、确认、supersession/expiry 含义由 Evidence owner 保持。合法可披露的旧 ref 可以作为历史上下文，不被升级成 current fact；已失效的 material execution dependency 仍使 ordinary write 失败。引用不产生孩子 consent、task acceptance 或新的 professional authority。

保存精确 ref，不复制外部正文、不篡改 source kind、不悄悄丢弃未授权 ref。缺一项当前披露权即拒绝该请求；历史 collection/replay 同样不能绕过。GET tasks 若某个将返回的 Checkin 或其来源不可披露，拒绝该 exact collection，不过滤成“没有反馈”。

### 2.3 ordinary write 与 history read 是不同 gate

新写及 successful replay：当前 active Account、原 session epoch/expiry、当前 Family、统一 authorize 的成年管理主体、Case OPEN/primary/EXECUTION、If-Match（新写）、唯一 active 且最新的 caregiver ACTION_PLAN、CURRENT Plan/关联 Intervention、精确已确认 Goal/Formulation、合法 parent confirmation、当前 release/package/eligibility 与 protective/source authority 均成立。可选 Task 必须是同一 exact version 的本人真实 Task，CURRENT 且非 PAUSED/CANCELLED；不允许用别人的 Task、旧版本或草稿作写入依据。Plan 原 snapshot 全部 task owner 为本人、collaborators 为空。

live proof 必须经现行 `resolveCurrentPlanBasis`、Professional `resolve/revalidate/verifyReleaseSet` 与 `CaregiverProtectiveFactsResolver` 解析，conditions 按 exact Goal/Plan/hash、position/condition、revisionRef、state、validUntil 完整绑定。缺失、重复、未知、BLOCK、过期或无法验证的 proof 不签名、不写入。stored T006 READY/家长的肯定回答/字符串保护描述不是 live proof。

**Case version 冻结：**Checkin 为 append-only feedback，不改变 Case phase/status/version；receipt/ETag 使用锁定的当前 Case version。T007 比较当前 execution basis digest 与该 exact Plan 的已确认 validation digest，同时检查当前 Case version/If-Match；不把 T006 `matchesCurrentValidation` 的“一次激活后恰好 +1”当通用长期执行 gate，也不改它或旧 receipt。digest 不含 Case 的自增 fence；实质 basis 变化、失效或 NEEDS_REVIEW 仍拒绝。本轮无实质变化的 Checkin 不使 T006 GET Plan 突然 NEEDS_REVIEW。未来 Review 造成的版本/生命周期变化另行冻结，不能由此宣布已解决。

历史读：当前 session、Case READ、same owner exact Plan、Goal/所返回 source 的**当前披露与处理授权**必须成立；不要求 Case 当前 OPEN/EXECUTION/primary 或 release/protective proof 未过期。SUPERSEDED/PAUSED/NEEDS_REVIEW、已 Hold/WAITING 的合法历史仍可读；不可披露的数据仍 404，release expiry 既不是删除历史的理由，也不是泄漏豁免。Task.reviewState 只在本轮 execution gate 可证当前时投影 CURRENT，否则 NEEDS_REVIEW；不在 GET 中改数据库。Draft 允许返回真实空集合，不 materialize execution。

Task 按 position 排序；Checkin 按 submitted_at、id 升序保留完整历史，不仅返回最后一条。Followup 按 schedule_revision、id 排序；保留 id/revision/reviewAt/trackingMode 与 SCHEDULED/CANCELLED、cancelledAt，不删旧版本、不把已取消记录隐藏成不存在。GET 不返回 queue payload/secret，不声称提醒发送或触达。

### 2.4 幂等、错误、时间与事务

- 复用现有 `lockIdempotentCommandInTransaction` / `runLockedIdempotentCommandInTransaction`，唯一命令 `CASE_RECORD_EXECUTION`；不修改该 runner。business hash 绑定 Family/Case、expectedCaseVersion、operation、规范化七字段/可选 Task，保持数组顺序；不包含临时 session/MAC/resultId。相同 key/request 在当前 write/disclosure gate 后返回原 receipt（即使重新登录）；改 payload 为 409。
- 原 `(plan_version_id, submitted_by_person_id, client_submission_id)` 唯一约束是第二道防线。**换 key 重用 clientSubmissionId 一律 409 CHECKIN_SUBMISSION_CONFLICT**，即使报告相同；不另造 receipt、不更新旧行。并发同 key 最多一次写入。
- 固定错误：401 UNAUTHENTICATED；404 CASE_NOT_FOUND（包括未授权 Plan/Task/ref，不返回失败 ref/index）或既有 CURRENT_FAMILY_NOT_FOUND；409 CURRENT_FAMILY_AMBIGUOUS、STALE_CASE_VERSION、IDEMPOTENCY_PAYLOAD_MISMATCH、CHECKIN_SUBMISSION_CONFLICT、SAFETY_HOLD_BLOCKED、CASE_NOT_CURRENT、PLAN_EXECUTION_BASIS_UNAVAILABLE、ELIGIBILITY_UNVERIFIED/ELIGIBILITY_BLOCKED；422 VALIDATION_ERROR 的既有 envelope；500 INTERNAL_ERROR。ErrorSchema 的可选 details 结构保留，本轮目标/ref denial 不填 details。已知 owner denial 与意外基础设施失败分开，不把 timeout/connection loss 伪装成 404 或成功。
- 当前全局 strictJsonCommands 未含 caregiver Checkin。新 Checkin 路由仅在本 feature-owned route 内将已知 malformed/empty JSON 与 body-size validation 失败规范为上述 422；其余错误交现有 handler，不修改未归属的全局 error handler或给所有旧路由改变错误语义。必须实际网络测试 parser-before-schema 路径，不能只测 Zod.parse。
- 签发时间来自同 client 的 DB clock，有限 TTL ≤30 秒，expiry ≤ session、key cutoff、release、每项 protective proof 的最早 deadline；null deadline 只使用现行 owner 明示的无截止值，不由 AI 假设。
- 锁序沿用 Account/session → Family/authorization → Case → shared idempotency → 精确 Plan/Task、Formulation/Goal/definition 与适用 Evidence/Consent locks；使用现行 owner 内部顺序，不反向持有 dependent lock 再等 Case。最后外部 revalidation 在等待锁后进行。
- Checkin、单条成功业务 audit、idempotency receipt 同一个 READ COMMITTED / Drizzle-owned client 提交；SQL verifier 与 service 在等待及写入/receipt 之后重新查 clock/owners，失效抛错回滚全部。任何超时、insert/audit/receipt 故障不留下成功残片；无 savepoint 恢复、第二连接或异步补写。
- 本轮不创建/取消正常随访来响应普通 Checkin，不入新 job。外部 `revalidate + TTL` 不等于与外部 revoke 原子排序；现行 release/facts owner 必须提供 write-boundary current-validity/fence 保证，没有保证时生产写保持不可用。

## 3. 054 追加 SQL 的有限对象与安装顺序

前 66 行及其约束/trigger/ACL 原样保留。下面对象在其后明确添加；不替换旧 guard、没有其他 table/column/schema/role/key ring：

| 对象 | 冻结职责与 ACL |
|---|---|
| `app.commit_caregiver_checkin(text,text,bytea)` | 新有限 SECURITY DEFINER verifier，仅 CASE_RECORD_EXECUTION；返回写入 id/submitted_at；仅 app EXECUTE，PUBLIC 撤销。签名完整且 SQL 本地 gate 成立后 INSERT checkins 与 CASE 类型 audit `CAREGIVER_CHECKIN_RECORDED`。 |
| `app.read_caregiver_execution(uuid,uuid)` | Case ID + exact PlanVersion ID 的 PL/pgSQL exact reader，返回真实 Task/Checkin JSON；仅 app EXECUTE，PUBLIC 撤销。校验 session_user=app、active Account↔Person、purpose、当前 Family membership/管理主体及 Plan same owner；不以当前 lifecycle/release 丢弃历史。service 在披露前仍逐项执行 §2.2–2.3 的当前授权。 |
| `app.read_caregiver_followups(uuid,uuid)` | 相同 exact perimeter，只读真实 schedule 历史；不调用/扩展 062 的内嵌 followup reader；仅 app EXECUTE。 |
| `app.suppress_caregiver_execution_for_safety(uuid,uuid)` | 私有 helper，只接受 exact Case/Family 且当前确为 SAFETY_HOLD；只由 migration backfill/trigger owner 调用，PUBLIC/app EXECUTE 均撤销。只产生 §4 所列 affected-set 抑制。 |
| `app.consume_caregiver_safety_hold()` + `cases_caregiver_safety_consumer` | AFTER UPDATE OF status 的 row trigger，仅真实进入 SAFETY_HOLD 时调用 helper；不更新 Case、不决定 high risk。SECURITY DEFINER，私有且不能充当普通调用入口。 |
| `app.guard_caregiver_followup_safety()` + `caregiver_followup_safety_insert` | 在既有 pgboss.job parent 建 BEFORE INSERT row trigger（验证 PG18 已有 dedicated partition clone）：对已解析的 exact schedule，在 Case Hold、schedule CANCELLED 或 basis NEEDS_REVIEW 后拒绝该 revision 重入队；不扩大 app 权限，不建立 worker。 |
| 既有有限 vocabulary CHECK | 读取实际 `pg_get_expr`，保留全部现有 predicate，仅 OR 增加 `CASE_RECORD_EXECUTION`、`CAREGIVER_CHECKIN_RECORDED`；resource_type 复用 CASE。不覆盖以后/已安装 059/062 的词汇。 |

Security definer 归 migrator，固定 `search_path=pg_catalog,pg_temp`，全限定 relation；应用仍 non-owner/NOBYPASSRLS。checkins/tasks/schedules 不新增 app 直接 SELECT/DML/TRUNCATE/TRIGGER；private functions 无可执行别名/overload；app 无 key table、migrator membership/SET ROLE 或 signing oracle。reader grant 不是 write permission，服务的 authorize 与数据库精确 reader perimeter 同时保留。

**协议：**`xiaoshuyin.phase4.caregiver-checkin.commit.v1`。服务复用 057 key custody，`HMAC-SHA256(rootKey, protocol + ':signing-key')` 派生 T007 key；MAC 为 `HMAC(derivedKey, protocol + ':' + keyId + ':' + payload)`。057 draft 与 062 T006 verifier/协议不改、不可相互接受；不输出 secret/MAC/payload。

payload 是 canonical JSON strict envelope：protocol、operation、transactionId、accountId、personId、sessionEpoch、sessionExpiresAt、familyId、caseId、purpose、expectedCaseVersion、planVersionId、planVersion、planContentHash、requestCanonical、requestHash、idempotencyKeyHash、issuedAt、expiresAt、releaseExpiresAt、protectiveExpiresAt、basis、sourceAuthority、intent。basis 绑定 exact Goal/Formulation/selection/definition hash/package、validationId/digest、当前 release-set 与每项 protective revision/window；sourceAuthority 覆盖完整 sourceRefs 及当前披露决定；intent 绑定 server resultId/submittedAt 与报告 body。所有必需字段、类型、有限 operation、内外重叠字段、request hash/原 body equality 均检查；NULL/未知/多余字段 fail closed。SQL 限制 payload ≤1MiB，检查 MAC 全字节、key row cutoff、session_user、当前 xact ID、app context、active Account/session epoch、verified adult manager、锁定 Case/version/phase/primary、exact current Plan/hash/确认与 validation digest、Goal/Formulation/package/definition、可选 Task 及最终 clock。sourceAuthority/release JSON 只有来自这个私有签名工作流才是 provenance，不是客户端 allowed=true。

嵌套字段同样冻结，不留一个自由 JSON approval 插槽：

| 字段 | strict 形状与含义 |
|---|---|
| `basis` | `{goal:{id,version}, formulation:{id,version}, interventionInstanceId, definition:{id,version,contentHash}, scenePackageVersion, validationId, validationDigest, executionDigest, releaseSetBasis, protectiveProofs}`。IDs/version/hash 对齐 DB；executionDigest 为本次 `resolveCurrentPlanBasis().basis.digest`，等于已确认 validationDigest；不修改历史 validation。 |
| `basis.releaseSetBasis` | 复用现行 `verifyDraftRelease` 的 `{scope:{familyId,caseId,scenePackageVersion}, definitions:[{id,version,contentHash}], eligibilityDigest}`；definitions 恰一个选中的独立版本，digest来自完整现行owner decision。前后重校验同一实际proof identity/版本/window，不能仅回显请求。 |
| `basis.protectiveProofs` | 按 condition position 排序的 `{position,condition,state,revisionRef,validUntil}` 数组；position从0起，完整且不重复，state在可签写入时只能PASS，validUntil为合法UTC时间或owner明确null。保护条件未定/缺少任何项拒绝，不用空数组代替通过。 |
| `sourceAuthority` | 按 report.sourceRefs 原顺序一一对应的 `{ref:{type,id},sourcePersonId,subjectPersonId,disclosureDecision,processingDecision,scopeDigest}` 数组。sourcePersonId只能实际author，subjectPersonId为现行owner行的UUID或null；disclosureDecision只能ALLOW，processingDecision为ALLOW或经owner确认不适用时的NOT_APPLICABLE。scopeDigest绑定真实actor/Family/Case/source/subject及适用处理、visibility、Consent版本；不是HTTP输入或新的专业判断。 |
| `intent` | `{resultId,submittedAt,report}`；report为§2.1原七字段+可选Task的规范化UUID请求，无额外字段；submittedAt为本client DB clock签发时刻的UTC表示，写入该时刻，不接收客户端时间。 |
| `requestCanonical` | canonical JSON的 `{familyId,caseId,expectedCaseVersion,command:{action:'CASE_RECORD_EXECUTION',body:report}}`；requestHash为其UTF-8 SHA-256，idempotencyKeyHash为现行hashPayload对原逻辑key的结果。不能把signature/expiry纳入business hash。 |

envelope purpose只能FAMILY_MANAGEMENT，operation只能CASE_RECORD_EXECUTION；sessionEpoch为非负int，Case/Plan/Goal/Formulation version为1..2147483647，digest/hash为64位lowercase hex，transactionId为当前xid8字符串。签发/提交/截止时间有限且前后一致；时间字段中仅releaseExpiresAt、protectiveExpiresAt及owner proof validUntil允许明确null（现行owner的无截止值）。即使测试用正确MAC签了矛盾nested intent，SQL也必须对齐本地scope/current basis与body equality而拒绝。

**054 < 056/057/062：**所有需要后继 relation/column 的新函数均 PL/pgSQL，DECLARE/RETURNS 只用既有类型、record/jsonb/primitive，不能声明 057/062 表的 `%ROWTYPE`，不能用创建时解析后继对象的 SQL-language body、DO 查询 key/validation、或在 migration 创建时调用 verifier。保持 check_function_bodies，不关校验掩盖错误。056/057/062 不替换这些新对象；后继的动态 vocabulary OR 必须保留本轮词汇。

空库安装期间无 live API，先创建这些对象，全部 Main migrations 安装完且 key/真实 owner 配置成立后才启用命令；后继未安装/owner 缺失时不得调用未就绪命令。当前 Main 升级由 runner 最后补执行 054，062 guards 已在。migration 只在已有真实 affected rows 时 backfill 已 Hold Case；空库无此业务行，不触发后继 guard。

**FORCE RLS backfill 不能默认看见所有 Case：**现有 `cases_family_scope` 仍强制当前 Family，migrator 也 NOBYPASSRLS。先从已存在的 `plan_versions_migrator` owner policy 可读的 active Plan 枚举精确 `(case_id,family_id)`，不在这个创建时查询中 JOIN 后继056/062对象；在 reviewed migration 的每次调用前以该 FK-bound Family 参数化、transaction-local设置 `app.family_id`，锁定/复读对应Case且确为Hold才调用私有helper，结束恢复原上下文。不能使用app调用者给的Family、关闭FORCE RLS、增加全Case policy、用admin/BYPASSRLS执行backfill，或把无上下文看到0行计为成功。空库该枚举无行；真实Main升级要有两个Family的已有Hold/未Hold对照数据证明回填与隔离。用实际 clean 与 Main-upgrade catalog 比对证明两种顺序等价，不能只用手工乱序 SQL 证明。

## 4. 消费既有 SAFETY_HOLD：真实 affected set 与永久抑制

仅处理此 Case/Family 的真实已激活 caregiver ACTION_PLAN：single exact FAMILY_ALLIANCE link、self-owned/empty-collaborator snapshot；通过实际 Plan→Intervention relation 取关联实例。Scope 是本条执行线，不宣称停止所有 V1 streams。不得按 Family 全扫、不改 Goal/phone contract/A5001/A5002，也不根据 newConcerns 文本自行生成 Safety decision。

在现有 EnterSafetyHold 的同一事务，Case row 已锁定且 status 进入 Hold 后：

1. 固定 affected Plan IDs 与 exact Case/Family；Plan.review_state → NEEDS_REVIEW，**Plan.status 不变**。062 guard 第 106–108 行明确允许 same-status invalidation，不需要修改旧迁移/解除 immutable guard。
2. 仅实际关联的 Intervention.review_state → NEEDS_REVIEW，status 与内容不变；062 第 42–47 行允许 migrator 下仅 review_state invalidation。
3. exact affected Task 全部标 NEEDS_REVIEW；PENDING/IN_PROGRESS/PARTIAL/NOT_EXECUTED → PAUSED；COMPLETED/CANCELLED/已 PAUSED 保持原 state。不改 action/owner/collaborator/dependency 或既有 Checkin。NOT_EXECUTED 是报告过未执行、不是已完成或成功。
4. affected Plan 的 SCHEDULED schedule → CANCELLED，填首次 cancelled_at；已 CANCELLED 保留原 timestamp；不改 id/revision/due_at/tracking_mode，不删历史。
5. 只取消这些真实 schedule 的 exact queue revision：name=caregiver-followup、singleton_key=`scheduleId:revision`、data 精确等于两字段 `{scheduleId,scheduleRevision}`。created/retry/active → cancelled，completed_on 记真实取消时刻；completed/cancelled/failed 保持原终态。保留 payload、key、job 行；其它 Case/Family/Plan/revision/不匹配 job 不动。

helper 与队列 insert consumer 都以 Case → Plan/关联实例/Task → schedule → job 的固定顺序锁定/复读。queue insert consumer 对能解析到业务 schedule 的 job 查 exact revision 和当前 Case/basis；拒绝 Hold/已取消/失效的重入队。既有 052 的无业务行隔离 adapter probe 不被升级成“有 Case authority”的正例；不存在的 schedule 无可执行业务效果，未来 worker 仍必须拒绝，不能据纯 probe 宣布通知合法。保持 052 grants/schema 不变。

任一抑制写失败则现有 EnterSafetyHold 的整个事务回滚；不能报告已 Hold 而任务/ordinary job 仍可继续。Case Hold 先取得锁时普通 Checkin 拒绝；Checkin 先取得锁时最多在 Hold 前合法提交一次，随后 Hold 抑制，后续普通 write/replay 均拒绝。新 054 backfill 已 Hold 行时使用同一 helper，保留 Case 与风险历史，no-op replay 不重复取消时间。

ResolveRisk 仍由其原 Authority 进入 WAITING；不恢复 Plan/Intervention CURRENT、Task、schedule 或 job。任何后续继续由未交付的复核 owner 明确重新判断。取消 active job **不等于停止已发出的外部请求**；本轮没有 worker/notification，因此只提供真实数据库抑制证据，不提供 delivery/人工回访/notification dispatch 或 worker race 安全声明。

## 5. 精确文件归属与 Development 可用范围

按当前 Main Registry longest-match 实查，以下有限生产文件已含本 feature：

| 文件 | 当前 rule / 允许责任 |
|---|---|
| `db/migrations/054_phase4_caregiver_checkin.sql` | phase4-caregiver-checkin-migration-054 / 本合同有限 SQL |
| `apps/server/api/src/services/caregiver-action-plan.ts` | phase4-caregiver-intervention-service / exact commands、source/current-proof gate、private signer/投影 |
| `apps/server/api/src/routes/caregiver-action-plan.ts` | phase4-caregiver-intervention-route / 三操作、原 verified session/headers |
| `packages/domain/src/caregiver-action-plan.ts` | phase4-caregiver-action-plan-domain / typed exact SQL seam、有限 feedback/source types、纯 gate |
| `packages/contracts/src/caregiver-action-plan-schemas.ts` | phase4-caregiver-intervention-contract / 三个独立 strict Zod DTO，不改 T006 shape |
| `packages/authorization/src/authorize.ts` | common-core-goal-authorization / SHARED；仅新增 CASE_RECORD_EXECUTION 至 finite actions/Case actions/成年管理主体 predicate |
| `apps/server/api/src/authz.ts` | authz-adapter / SHARED；仅该动作 needsAgeBand，复用真实 facts |
| `packages/domain/src/idempotency.ts` | shared-domain-idempotency-command-registry / SHARED；仅新增 CASE_RECORD_EXECUTION |
| `apps/server/api/src/openapi-spec.ts` | shared-openapi-composition / SHARED；从同一 Zod 生成这三操作 |
| `packages/generated/openapi.json`、`packages/generated/openapi.d.ts` | shared-generated-openapi-json/types / SHARED；生成而非手改 |

`apps/server/api/src/app.ts`（shared-api-composition）已准入，只在确实需要将**现有** protectiveFacts port 传给三操作时有界使用；当前生产 composition 未提供 resolver，不能注入默认 PASS。既有 `apps/server/api/src/db/caregiver-followup-queue.ts` 已准入，但本轮消费在 SQL 中完成，producer 不需要改动。优先不增加这些额外生产 diff。

`scripts/openapi-check.mjs` 是治理 validator 的固定 repository-tooling 豁免路径：仅把新三操作 YAML 加入受比较清单，不放宽 compare/忽略差异。测试/规划路径不授予生产权限。本轮主要测试：原 `tests/db/phase4-caregiver-checkin-storage.test.ts`、共享 `tests/setup/phase4-migration-inventory.ts`、新增 `tests/integration/phase4-caregiver-execution-feedback.test.ts`（真实网络 HTTP）、已有 domain/contract/architecture/authorization/原 T006 suites。无须 DB schema entry、domain root export 或新全局 config。

**不能由本 feature 修改：**`packages/domain/src/cases.ts`、`packages/domain/src/index.ts`、`db/schema/index.ts`、`apps/server/api/src/runtime-env.ts`、`apps/server/api/src/idempotency.ts`、`apps/server/api/src/plugins/error-handler.ts` 及 Safety-owned TS；它们当前不含 Phase 4 ownership。`apps/server/worker/package.json`、`apps/server/worker/src/caregiver-followup.ts` 无 Registry rule。直接 import 已有 owner seam，不改其范围。实际 diff 每个生产 path 必须再用受保护 Registry 精确验证；出现其他 path 停止并交对应 owner，不自授。

## 6. RED / GREEN 验证矩阵

以下都是 **Development 必须新增/执行的条件，当前未执行 T007 RED/GREEN**。原 Main 121/121 和 PG18.6/pgvector0.8.7 是 intake 记录，不是新功能证据。DB test 用真实 app/migrator non-superuser/NOBYPASSRLS；admin 仅隔离 bootstrap/断言/故障注入。HTTP 必须实际 listen loopback ephemeral port + fetch/socket + bearer，不将 Fastify inject 计为网络 HTTP。

| ID / requirement | RED 建立方式与 GREEN 必须观察的结果 |
|---|---|
| EF01 / FR-006、§9 | 先固定 054 原 prefix、Main 全 inventory/checksums 与历史 hashes/receipts。clean 顺序 054→056/057/062 与实际 Main(无054)→054 均成功、完整 catalog/ACL/词汇等价；migrator无初始Family上下文的两Family Hold/非Hold回填对照，FORCE RLS始终保留；runner replay 0 新迁移；模拟旧054 checksum 必须 MISMATCH，不能升级成功。 |
| EF02 / FR-006、C20 | Main 缺表/命令是初始缺口。原存储断言继续成立；真实 app 直接 SELECT/DML/TRUNCATE、secret/inner helper、SET ROLE/别名均拒绝。有限 reader 只允许 exact owner，裸 JSON/无签名/wrong key/越权 writer 0 行。 |
| EF03 / FR-004、§27A | 请求七字段/可选Task、严格 header/query/UUID/text/refs 重复/多余字段及malformed/empty JSON/body-size拒绝；原型 raw network 预期无操作，最终明确201/200/401/404/409/422/500与ETag/no-store；不允许body指定作者/风险/Family，不改全局handler。 |
| EF04 / FR-004、U13 | 通过普通 Assessment→Formulation→Goal→T006 的真实授权 service/HTTP 得 ACTIVE Plan，再本人 checkin。精确 Plan/Task/Case/Family/source、一次 Checkin/audit/receipt；0孩子statement/consent/contract/Outcome/new-job，Task.state不随报告变。 |
| EF05 / FR-004/006、C02/C03/C20 | 本人消息/self source、合法guardian observation/relay、同版本人CHECKIN通过；私有/其他author/Case/Family/Task/Plan、自引/假source/缺处理权拒绝。UNKNOWN/DECLINED/conflict保留；withdraw/revoke后write/replay/read拒绝，无ref/index泄漏。 |
| EF06 / FR-004、C03/C09、Case H/J | UNKNOWN+空数组/空refs 与无反馈 [] 分别回读；部分/未执行/障碍/变化/负面新担忧/保护恶化文本逐值相同；不自动有效、无风险、完成、LOST_CONTACT。 |
| EF07 / FR-005/006、§7.3 | exact旧版与新版本分离；SUPERSEDED/Hold/WAITING、release/protective过期但披露仍允许时历史可读；权限丢失404，历史不替换成current Goal/Plan；取消schedule有原status/time。 |
| EF08 / FR-006、C20/C25 | 缺/UNKNOWN/BLOCK/revoked/expired release-set或protective proof拒绝，storedREADY不替代；session/logout/disable+reenable/expiry拒绝，same-person新session正常重试；来源授权失效无成功回执。 |
| EF09 / FR-004/006、C28 | successive合法Checkin不bumpCase，不变T006hash/confirmation/idempotencyreceipt；GETPlan shape和无实质变化的feasibility保持；staleIf-Match/非EXECUTION/currentPlan/Task不满足409/404且0写。 |
| EF10 / FR-006、§8.5 | 同key/request/大写UUID重试同receipt；改任一报告/refs/版本字段409；新key复用clientSubmissionId409；并发同key仅一行，两个独立submission顺序各一行。 |
| EF11 / FR-006、§9 | 按域错用057/062/Professional key或MAC、改每类字段、签名正确但本地scope/basis不一致、跨连接/xact、过期及key退休均拒绝；service合法fixture仍成功。 |
| EF12 / FR-006、C28 | 注入insert/audit/receipt失败与锁等待越过session/key/release/protective截止；新事务观察0新Checkin/成功audit/receipt，无Case/Task/Plan/旧hash残片。local revoke先/后锁顺序都真实验证；外部fence未成立不能宣布production race solved。 |
| EF13 / FR-006、C25/Case I、§27.3 | 先证明Main现有EnterSafetyHold没有本轮durable fan-out；通过原deterministic precheck/EnterSafetyHold入口（隔离approved测试asset）验证exact affectedPlan/Intervention/Task invalidation、未完暂停、schedule/job取消、内容/receipt/历史不变、其它Case/Family/revision不动。不直接UPDATE Case伪造正例。 |
| EF14 / FR-006、C25/C28 | Hold-first阻止Checkin，write-first最多先提交一次后抑制；故障注入抑制步骤使整个Hold事务回滚。已有Hold migration backfill、重复Hold/replay、真实ResolveRisk→WAITING不自动恢复；没有新Safety判定或普通Case.status写。 |
| EF15 / FR-006、§25 | 取消exact revision后raw app producer重入对应旧schedule被consumer拒绝；PG18parent/partition触发一致；取消不改变原payload/key/其它job终态。真实worker/外部active请求停止仍NOT VERIFIED，不能从queue状态推断。 |
| EF16 / FR-004–006、D29 | 同Zod→runtime/generated三操作与新YAML等价；旧T006 schemas/receipts无shape diff，GETcheckins和Review成功占位不存在；原A5001/A5002、Goal/Case与authorization回归保留。 |
| EF17 / FR-006、X03/X04 | 完整本轮命令+原T007 VERIFY相关回归、typecheck/static/contract/verify-all/governance实跑；新exact Head的六required checks、tested SHA/Tree/CI checkout/run attempt与独立Audit2证据。未实现Review按余项OPEN，不声称原T007全通过。 |

主命令（Development 在隔离数据库准备完成后执行并保留完整实际输出）：

```sh
bun run db:migrate
bunx vitest run tests/db/phase4-caregiver-checkin-storage.test.ts tests/integration/phase4-caregiver-execution-feedback.test.ts tests/domain/phase4-caregiver-action-plan.test.ts tests/integration/phase4-caregiver-command-authorization.test.ts
bunx vitest run tests/db/phase4-caregiver-plan-execution.test.ts tests/db/phase4-caregiver-followup-queue.test.ts tests/integration/digital-use-canonical-no-model.test.ts tests/integration/digital-use-review-runtime-authority-reconciled.test.ts tests/integration/phase4-caregiver-trusted-commit.test.ts
bunx vitest run tests/architecture/phase4-migration-scope.test.ts tests/domain/caregiver-draft-command-contracts.test.ts
bun run typecheck
bun run guard:static
bun run openapi:generate
bun run openapi:check
node scripts/verify-all.mjs
node .specify/scripts/validate-governance.mjs
node .specify/scripts/tests/run-governance-tests.mjs
```

完整 CI 的 Static Checks、Unit Tests、DB Migration、Contract、Integration Tests、Spec Governance 均要检查实际结果。既有 REVIEW suite 通过只证明其原 scope，不证明新增 CASE_OVERALL Review；本轮网络测试新增 suite 不能作为修改原 T007 VERIFY 的理由。

## 7. 真正开放依赖、批准与停止交付策略

| 余项 / owner | 缺什么、影响什么；不允许的替代 |
|---|---|
| 完整 CASE_OVERALL Review / Phase4+Common Core、Authorization | `reviews` 表、exact version/revision/source/history schema、受保护 OpenReview/CompleteReview 与CASE_OPEN_REVIEW/CASE_COMPLETE_REVIEW授权、可信completionBasis/next-action evidence。现有纯 `decideCaregiverReviewCompletion(ownerEvidence)` 不是持久化或专业判断来源；CASE_READ不是写权限。 |
| Review迁移/phase gates / Phase4规划、repository治理、Case/Goal owner | 新exact forward path尚未准入，R6仍拒绝CREATE reviews；062没有ACTIVE→PAUSED/Review闭环，026的PLANNING guard仍仅正式ConfirmGoal。需要重新盘点编号、独立有限规划/准入审核、六CI与Owner合入后再消费；不得占071、以未授权072或054新表绕过，也不得改旧migration/Case-owned TS自授权。 |
| Review下游执行与证据决策 / 真实domain/professional/source owners | CONTINUE/ADJUST_PLAN/REASSESS及必要WAIT/PAUSE等的受保护过渡、版本/停止/重入与currentproof规则仍需exact实现冻结与证据。不得把负面或空ref默认解释成PASS，不列未要求的问卷分支为素材缺口。 |
| 生产release/package/current-validity / Professional与Scene工作线 | 当前production inclusion为空，Professional provider不可用；需要复用覆盖实际definition ID/version/hash/scope的现行release、publication、有效期与revocation/write-boundary记录和接口。属于发布/接入证据，不是质疑Owner原稿专业性，更不追问咨询师姓名证照。 |
| protective事实 / Goal及其实际事实owner、API composition | `CaregiverProtectiveFactsResolver`的真实条件revision/window/fence；当前Goal只有描述、app未注入。影响ordinarywrite/CURRENT投影，历史披露不依赖release有效。隔离fixture只证明机制。 |
| CASE处理与披露 / Legal、Compliance、Consent/Evidence | 只在实际访问相应subject时复用涵盖用途的现行legal/notice/consent记录；当前under14 v1不覆盖CASE，所依赖请求必须拒绝。是法务/授权scope缺口，不是专业素材缺口；不因此阻塞self-only合法机制。 |
| Safety新增风险判断/解除与支持内容 / 原Safety、专业发布/运营工作线 | 本轮只消费已成立Hold，现行production Safety provider默认不可用；未提供新规则/发布/解除proof时不能声称新输入已经完成Safety检测或真实支持交付。不是向本轮要求发明风险阈值或新增审核平台。 |
| worker/通知 / Phase4 async与部署、Safety/Notification owners | worker package/entry/role/startup具体生产路径未准入且无consumer实现；还缺前执行Case/schedule/version/Consent/Safety gate、受控重试、停机与真实channel证据。取消job不替代worker/dispatch/real-platform proof。 |

旧 planning O1“14–17自确认producer不存在”不能照搬：当前Main已有059与`services/goal-responsibility.ts`的受保护自确认/retraction producer及SOURCE_CONFIRMED存储。本轮不宣称其完整生产/任务权限已验证，也不修改它；窄caregiver无child task/collaborator，不以旧O1阻塞本scope。

若真正需要额外forward/owner变更：最小fallback仅为054原bytes、原存储测试与shared Checkin inventory接续；可以保留本合同/RED，但无SQL reader/writer时不宣称真实API接通。仅暂停依赖该准入的部分，不改Registry或已应用历史来“完成”。本轮Owner用户消息授权已准入的Development；merge、生产key provisioning/发布、原T007完成provenance分别未授权/未登记。Planning AI2的本轮Audit1不是最终独立Audit2。
