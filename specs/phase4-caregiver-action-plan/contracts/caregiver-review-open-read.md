# CASE_OVERALL机械Open/Read：冻结有限合同

FR-004/005/006；U13/U15；V1-C03/C09/C10/C20/C25/C27/C28/C32；技术§§6.7/7.3/9/25/28.4。只新增附件，不改原总MD/YAML/Spec/Plan/Checklist/Tasks。机器合同：`caregiver-review-open-read.openapi.yaml`，两操作且仅OPENinput；不是完整Review合同。细节/SQL/准入/锁序以 `../plan-review-open-read.md` 同tuple为准。

## Generic storage修正与命令边界（FR-007；技术§7.3/§8.4）

原附件把public.reviews表级scope缩为CASE_OVERALL，是独立审查确认的真实下游规划冲突；本次纠正，不修改Authority。表级controlledenum必须支持 `FAMILY_ALLIANCE_TARGET_LIST / PHONE_USE_CONTRACT / CASE_OVERALL`，generic plan_version_id按7.3可null。caregiver/selfowner/version1/NOT_ASSESSED/nullnextaction/basis与要求exactGoal/Formulation/Plan的snapshot列只在本机械CASE_OVERALL命令/typedpayload支路生效，不施于其他genericrow；本公共API/私有OPEN/READ/proof仍只CASE_OVERALL，不新增S15writer/route或迁移，不授Complete/worker。

scope-specific真实subject与数据库约束冻结在Plan的“纠正generic storage”段：A5001是existingS15 selfAssessmentArtifactId/revision+targetSelectionNodeRevision+selectionRevision+sorted `{targetId,targetCode,targetRevision}` 集；A5002是existingS15 Contract UUID/version/draft_revision，保已有terms/template/lineage snapshot；CASE_OVERALL为Case+nullableexactPlan。不得造targetListUUID/用Plan替代Contract/建立万能polymorphicworkflow。review logicalid/version与subjectrevision分开，unique含family/case/scope/完整subjectfingerprint/reviewid/version；同logicalReview的scope/subjectimmutable。唯一未决CaseReviewpartialindex只CASE_OVERALL/completed_atnull，不能挡A5001/A5002。FK保真实source identity/scope，INSERT锁后验证revision并存snapshot，不对mutablelive revision建FK毁历史；sourceowner表不改。

common nullable next_action/outcome_candidate/可选completion事实能表达合法其他scope历史，不把generic所有row限制NOT_ASSESSED/empty分类/null。真实专业内容/ownerrelease仍独立门禁，不因generic可表达自动专业批准。公共ReviewOpenView继续固定CASE_OVERALL/version1/NOT_ASSESSED/nullnext/basis；其reader只能返合法本机械payload，不从三scope库存漏出其他subject。其他scope与伪造nested scope在本接口/SQL verifier拒绝；bareappDML三scope均拒绝。

准入候选绑定更新（2026-12-05）：当前为 `db/migrations/073_phase4_caregiver_case_review.sql` / rule `phase4-caregiver-case-review-migration-073`。独立audit发现旧072与#350冲突；Owner选择Review改073、#350保留072。仅metadata/path绑定更新，不改下述SQL/API/专业边界/验收；不是预约/消费/开发/merge授权。协调人2026-12-05T00:48:16Z的425refs/79RegistryBlobs扫描未发现073实体/登记，本角色未重跑。Complete/worker仍BLOCKED；旧072验证为历史，当前073有限重审与tuple见Audit。

## A1 exact Formulation 缺口关闭方式

旧ReviewView与actualPlanprojection只有Goal.formulation版本ref，没有正文，不能声称原合同已覆盖。新required `formulationSnapshot` 用既有 `packages/contracts/src/schemas.ts` 的 `ProblemFormulation` **全部21字段**及原nestedPrimaryProblem/KeyFactor/UnknownItem/ConflictItem/EvidenceRef/DependencyRef/UserResponse/TextCondition。YAML自包含复制其语义到3.1，nullable用anyOf/null，不引用3.0nullable默认为3.1合法。CASE_OVERALL源refs可CHECKIN，但FormulationEvidenceRef仍仅原三type；不能扩其定义。ConflictItem无group时至少两个distinctrefs的superRefine不能只靠genericJSON校验，未来直接复用原Zod与existingownerresolution，再加DTOsource权限。YAML保留anyOf条件与uniqueItems，UUID大小写重复还要原refKey验证。

`goal`原GoalView全部字段原样，加独立 `goalParentActions`保原Goal家长行动；`planSnapshot`用exactimmutableplan内容（rationale/tasks/reviewAt/四条件/原release/hash/confirmation），不夹带当前可执行PASS；`executionSnapshot`全部Task/Checkin history按#345冻结candidate shape承载，无当前Main反馈schema已实现声明。YAML不外引#345尚不在Main的附件；采用自包含snapshot定义，未来实际sameZod/生成必须比对。Formulation/Plan/Goal均是**开立时original版本snapshot**，其status/reviewState不伪装现在CURRENT；当前executioneligibility不在本response承诺内。

## strict command / response / history

POST `/api/v1/cases/{id}/reviews`，operationId `mutateCaregiverPlanReview`，requiredIf-Match/key，strict `{operation:'OPEN',planVersionId}`；200ReviewOpenView（初次与合法replay均200，不造201/另一receipt）。GET同path，operationId `listCaregiverPlanReviews`，requiredexactplanVersionId，200 `{planVersionId,items}`。requiredparameters/response classes与旧总YAML一致，不加其它endpoint。COMPLETE/未知字段/actor/PASS目标phase/status为422VALIDATION_ERROR；这是有限接口的结构拒绝，不是完整owner已部署。GETfuturecompletedrecord不能悄悄downgrade成Open；本migration不产生complete，未来Complete扩展须再冻结兼容协议。

Version1且scopeCASE_OVERALL、nextAction=null/completionBasis=null、assessmentStatus=NOT_ASSESSED、分类benefits/adverse/protective数组maxItems0。无反馈executionStateUNKNOWN，最新reportexecutionstatesummary不是Outcome；所有原始不良/barriers/newConcerns/真实拒答与Formulationunknowns/conflicts仍可读，不用空分类表示安全/无不良。uncertainty保留原unknown文本并必有非临床标记NOT_ASSESSED；openedAt/triggerDUE或MANUAL/reviewerSource真实开立Person。无completedAt/confirmationnextaction字段避免暗示本批完成。

sourceIndex是原源元数据 snapshot，不新专业判据。strict `{ref,sourcePersonId,subjectPersonId,sourceKind,occurredTimeState,occurredAt,recordedAt,validFrom,validUntil,confirmationStatus,conflictGroupId,assertionKind,observationValueState}`：

- ASSERTION/OBSERVATION从004Evidence row原值读取，timeKNOWN/UNKNOWN与occurredAt成对；assertionKind STATEMENT/FACT/HYPOTHESIS仅原Assertion，observationValueState KNOWN/UNKNOWN/NOT_COLLECTED/DECLINED/NOT_APPLICABLE仅原Observation，其余为null。confirmationStatus原UNCONFIRMED/SOURCE_CONFIRMED/DISPUTED；不能由来源身份推confirmed。
- DIALOGUE_MESSAGE原sourcePerson/recordedAt，其subject/sourceKind/time/validity/confirmation/conflict/kind/valueState没有结构事实时null；不得解析正文猜儿童Statement。CHECKIN只scope/author/submittedAt（recordedAt）和原refs；没有上述Evidence字段则null，不自动confirmed。sourceIndex无原始新private正文，原文本由authorizedFormulation/Plan/checkins承载。
- 数组唯一按type+canonicalUUID；源全集：Goalbaseline/dependencies、Formulationallnested+conflictGroup实际成员、全部Checkin DAG与其sourceRefs；snapshot保存当时值，history再逐refcurrentdisclosure/processing，不能只展示去身份摘要或隐私peer删去一半。任一基础必需源不能披露则整个目标404。最小合法投影未含其它成员新信息，不扩大sourceowner权限。

authority-firstreplay、samekey/hash、newkeyalreadyopen、clock/lock/fault、Caseversion+1、sameauthor/Family/Plan的具体交易合同见Plan。history.row.caseVersion固定Openreceiptversion，HTTP ETag当前Caseversion，不覆盖历史。此scopebasis恒null，不声称完整completionBasis-redaction已交付。没有Review的合法GET返[]，不造ReviewUNKNOWN行。

## 错误合同

401 `UNAUTHENTICATED`：无currentauth/expired/epoch/disabled；404 `CASE_NOT_FOUND`：缺scope/目标不存在/其他family或actor/private/processing缺失（对外samebody）；409 `STALE_CASE_VERSION`/`REVIEW_ALREADY_OPEN`/`REVIEW_BASIS_MISMATCH`/`CASE_NOT_CURRENT`/`SAFETY_HOLD_BLOCKED`/`IDEMPOTENCY_CONFLICT`（仅currentauthorizedscope）；422 `VALIDATION_ERROR`；500 `INTERNAL_ERROR` rollback。ErrorShape保持existing `code,message,details?`，details范围沿既有ErrorSchema，不泄露privateowner/source。feature-localparser不改unownedglobalerrorhandler。If-Match lexicalregex后再PGintegerbound，不靠regex接受overflow。

## Evidence contracts RO01–RO12（未实施）

| ID | 必需真实证据 |
|---|---|
| RO01 | 合法普通Goal→T006activationlineage→manualOPEN无feedback，UNKNOWN/NOT_ASSESSED/nullnext/basis、exactsnapshot、Case一次+1 |
| RO02 | due/manual DBclock与missing-schedule实记；PAUSED/NEEDS_REVIEW/真实adverse可复核；DRAFT/无confirmation或materialization拒绝；无Task/A5001/2completion前置 |
| RO03 | 原Goal/Formulation21字段/nestedrefs/parentactions/immutablePlan+全checkins来源，五年历史原id/hash不漂到current，KNOWN/UNKNOWN/DECLINED/conflict/负担/不良保留 |
| RO04 | sourceIndextype原值/nullable、完整CHECKINDAG/conflictgroup、crossfamily/plan/author/privatechild/processing/revoked必要源404，expiry合法历史不误拒 |
| RO05 | samekeysamehashreplay原receipt；newkeyduplicate/concurrent只有一个Review/一次Case+1、changedbodyconflict、samepersonrelogin授权新session不复活旧session |
| RO06 | 裸appSQL/CASE contextsetter/PASS/MAC/GUC/role/proof/alias/xact/expiry/directCaseReviewDML拒绝，FORCERLS/NOBYPASS/no tableSELECT，soleGoal/activation原guard保持 |
| RO07 | exactoldPlan schedule/job取消，完成/其他family/plan/revision不动；REVIEW后ordinaryenqueue拒绝；Taskstate/hash/confirmation不改；不宣称外部已停止 |
| RO08 | account/sessionexpiry/source/Consent/primary/Safetyrace两winnerorder、锁后重读、timeout不隐藏deadlock、Case/schedule/job/audit/receipt注入全rollback |
| RO09 | cleanPG18/实际Main+正式054→forward升级/noop、oldchecksum明确不支持不改ledger、catalog/ACL/FORCERLS多Family、历史hash/receipt原bytes |
| RO10 | actualFastifylisten+networkTCP/ETag/body/path/queryerrors；COMPLETE及目标phase/PASS/unknownextra422零effects；GETitems=[]不造record |
| RO11 | 原T007四suite、T006/feedback/Hold/A5001/A5002独立/GoalGOALS-only回归，fixture只mechanism非正式临床答案/productionapproval |
| RO12 | fulltypecheck/static/OpenAPI/gov/全部六checks/testedHeadTree/base/CIcheckout/runattempt、newIndependentAudit2、Ownermerge/postmerge；technical/taskprovenance/production分别 |
| RO13（新增存储表达） | 隔离fixture/migrationowner使用真实既有A5001 anchor/selectedtarget identity及A5002 Contract identity：同Case三scope rows并存，A5001/A5002无Plan可存、Reviewversion>1与合法历史专业字段可表达；不同subjectrevision/Reviewrevision不覆盖，同subject不同Review事件可保留。CASE_OVERALL无机械payload可表达nullablePlan；机械payload则requiredexactPlan。wrongscope/subject/FK/version/targetselection/跨Case/重复同Review/version键拒绝；真实PGbefore/after/history验证，不以本规划schema检查当SQL实现PASS |
| RO14（新增命令负例） | 同上合法generic库存存在时，本caregiverOPEN/READ/proof不能访问/写A5001/A5002或无机械payload的genericCASE_OVERALL；输入scope/伪造metadata/otheractor/裸SQL均拒绝，仍仅一个CASE_OVERALL未决。A5001/A5002可同时未决/完成不碰机械uniqueindex，不动S15artifact/sourceowner/Casephase；拒绝zeroeffects |

RO13/14新增的是FR007已批准通用存储边界的验证，不是其他stream运行/临床能力。其他scope真subject来自S15已存在契约，fixture仅机械表达，不作正式评测答案/生产批准；需要新增运行owner时必须另外规划准入，不能本073path顺便启用。

适用真实source/legal/Consent范围缺失即对应processing拒绝；机械OPEN不判断clinicalReviewcriteria、不要求咨询师姓名证照或自建评分阈值。Complete的真实criteria发布/producer/fence/nextnode/affectedconsumer仍原Review余项BLOCKED，不以RO01–12机械证据替代。
