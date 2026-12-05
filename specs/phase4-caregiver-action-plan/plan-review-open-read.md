# 原 T007：机械 CASE_OVERALL Open / Read 有限 Plan

## Summary / Scope / Spec Freeze inheritance

Phase4 执行闭环；原 feature `phase4-caregiver-action-plan`、原 T007，不另建路线图。继承 Spec `6959a42d6fd20070435ef0d7203e578b08ac288f` 与全部原 T007 验收/VERIFY。原 `spec.md/plan.md/checklist.md/tasks.md` 不改。用户已授权有限规划及准入准备，无需重复请求开始规划；没有授权本附件消费未生效 path、实现、push 或 merge。

本补充只冻结 authenticated adult caregiver 的 **OPEN、exact GET history**。Complete、CONTINUE/ADJUST_PLAN/REASSESS、真实动作 producer/fence、下一约定节点、affected downstream consumer 全部 BLOCKED，不在本准入范围。原 T007/GOAL-R 不销项，机械交付不削完整 Review 条件。POST 仅接受 OPEN；COMPLETE 在本有限 schema 为422结构拒绝（不是已接通完整合同的409假owner），未来完整合同扩展须重新冻结和授权。旧总 YAML 保持候选原样，不谎称它已被实现。

## Upstream Traceability / Technical Baseline

FR-004/005/006/007；U13/U15；V1-C02/C03/C09/C10/C20/C25/C27/C28/C30/C32/C37；V1-D29；V1-X03/X04；产品 §§2.2–2.4/2.6/2.10–2.12/27 Case H/I/J；技术 §§6.7–6.8/7.3/8.4/9/12.8/23–25/28.4/29.5–29.6，Phase4 L4779–4792。四 Authority 与原Spec/相关源码已与上一审阅基线逐blob核对不变；本次按独立审查发现纠正generic storage与caregiver命令边界，Authority不改。

planning worktree HEAD `ed63077ca7ba8853f6fdcd914ce0a81577ce45c3` / Tree `ea30bba25d8ff7c2405bc4a3067c33837baa4f12`。相对前次 Main `d7ae2d18…` 的18文件delta仅018 Gold技术机制，其生产路径不在本调用链；Spec/Authority/Registry/README/caregiver/Case/Formulation/Goal/SQL均不因该delta改变。不要求行政重做全scope规划。#345仍独立反馈候选CI/Audit2，Main无054实体；不触碰原工作树、不把#345未合并当Maindelivery。

上述为原阶段历史输入。当前实际Head `cf34a269f86dba7f5f3d600343fd1ff5909dac1c` / Tree `17e422ec8053f57c313d11f970b53c2f7ac7392d`，actual base/merge-base `322c117a69862b293957f37c063725ac66c9fc3f`（BaseTree `8fe7bb57ad4af754aa2826b6265b450328f0a2e7`）。协调人已合Main；ed630→322仅#349 Gold expiry四文件，Authority/原Spec/S15subject/Case/既有schema源码实际blob均未变，可carryforward不受影响部分。本六附件及协调人的073Registry/static/tests仍未提交，不在上述HeadTree内；不声明工作树clean。Owner确认#345已verified-ready；不因此重做其开发/审计或扩大生产scope，本Review仅消费其真正满足的相关依赖。

冻结栈 Node26.13.0/ESM/Fastify5/Zod/PG18/Drizzle+node-pg、既有RLS/pg-boss adapter。当前本机 Bun1.4.2 非项目要求1.4.4，仅用于planning parse/只读schema probes；不得据此称完整CI/runtime兼容验证。

## Design：唯一 Case command owner

选择一个受保护 **Common Core SQL aggregate primitive**，caregiver TS仅请求它；不改 `packages/domain/src/cases.ts`、不在service写Case、不建第二phase表/Scenephasewriter。该primitive是CommonCoreCaseowner的物理提交边界，不是Scene自己写第二Case真相。Case/Goal owner仍须有限只读审阅该SQL协议；path registry/static准入未有效，没有“跨owner已授权”声明。

拟单forward对象：`public.reviews`（通用三scope可表达，见下文条件存储合同）、`app.caregiver_case_review_proofs`（private xact-bound consume-once proof）；`app.read_caregiver_case_reviews(key_id,payload,mac)`、`app.commit_caregiver_case_review(key_id,payload,mac)`、私有 `app.transition_case_for_review`、Review edge guard。**私有commit/reader/proof仍只CASE_OVERALL机械OPEN/READ**；不新增其他scope writer/route、不迁移S15artifact。三个完成边拒绝裸调用但无新实现；最小Case guard保护 EXECUTION→REVIEW，只允许真实verifiedOPENproof。既有合法Wait/Pause/Safety/Closure/Maintenance按原owner，原GOALS→PLANNING soleConfirmGoal/PLANNING→EXECUTION soleActivatePlan保留。

privateproof：physicalxact+nonce、Account/Person/sessionepoch+expiry、Case/family/oldversion/oldphase/newphase、exactPlan/version/hash、Review/version/snapshotdigest、operation=CASE_OPEN_REVIEW、request/idempotencyhash、issuedAt/expiresAt。唯一verifier可创建；Case UPDATE trigger逐项验证且consumeonce，Caseversion恰+1/status/primary/family不变；PUBLIC/app无proof读写/私有functionEXECUTE/SETROLE/disabletrigger权。不能GUC、callerJSON PASS、current_user=migrator、仅MAC/TTL替代当前权限。数据库本地源撤回使用真实源owner锁；本机械command不消费externalclinical/release/protectivePASS。

凭据复用现有057离线keyring/custody，不新增key平台/provisioner或公开签名路由。OPEN派生独立HMACdomain `xiaoshuyin.phase4.caregiver-case-review.commit.v1`，READ派生不同domain `xiaoshuyin.phase4.caregiver-case-review.read.v1`；envelope cap30秒且expiresAt≤sessionexpiry，数据库锁等待后及事务结束前再checkDBclock。Draft/T006/Checkin/READ token不能写Review。原两ID裸reader不得公开：单凭app.set_family_context或伪造AccountID不能取reviews；READ也需private service在verifiedsession/currentCASE_READ后签名exactfamily/case/plan/physicalxact/session/deadline/request identity。封闭signed reader只向该service transaction返回待审查snapshot，不能立刻向HTTP返回；同事务逐源currentdisclosure/processing通过再response，否则404且无正文。READ签名证明server入口/actor来源，不冒充per-sourcePASS；不能用reader结果自动签OPEN。签名不能跨xact/actor/operation重用，app无key读取权限；RO06包含context-only裸读取攻击。

## Actor / authorization / lock / replay

新增且仅新增 `CASE_OPEN_REVIEW` vocabulary 于已有explicitSHAREDauthz/authorize/domainidempotency；purpose保持FAMILY_MANAGEMENT，currentadultFamilymanager、真实Account↔Person、harddisable/sessionepoch/currentfamily，Planowner=actor，原Goal saver/confirmer与caller一致。CASE_READ只读不代mutation。无childtask/signature/新Consentpurpose/通知许可要求。

READ COMMITTED，一个Drizzle+pgclient transaction。currentAccount SHARE+session → currentFamily row fence → Case FORUPDATE → 本commandidempotency slot → 原exactFormulation/Goal → Plan/Review → source rows/profile/Consent链（种类/ID稳定顺序；Formulationconflictgroup全部成员）→ exactschedule/jobs → audit/receipt。沿既有Family-beforedependent/profile序列化协议，不新增第二Family或跨commandkey wait；等待后重新读取权限/链头，最终DBclock校验session/签名deadline。实际owner接口若reversewait需由对应owner有限修正，不能擅改sharedhelpers。

replay先current权限/基础snapshot源披露/处理。samekey+samecanonicalOPEN返原immutable receipt，即使Case已REVIEW；不再次phase+1；changedhash409。newkey重复OPEN：409REVIEW_ALREADY_OPEN（当前授权后），并发仅一winner/另stale。历史read不要求currentrelease/ACTIVE/currentprimary/EXECUTION；失权统一404。历史expiry/superseded不等于不能披露，保留原source状态，不替换ref/newGoal。当前Case ETag与storedreceipt.caseVersion分开：header currentCaseversion，row.caseVersion为该Open提交版本。

## Open / exact immutable snapshots

输入保持原总YAML的 `{operation:OPEN,planVersionId}`、If-Match/key；Case当前primary/OPEN/EXECUTION，exactselfperformedACTION_PLAN，已真实确认且有executionmaterializationlineage；允许ACTIVE或历史已执行PAUSED/NEEDS_REVIEWbasis复核，不把缺全PASS当不可复核。DRAFT/PENDING_CONFIRMATION或没执行lineage拒绝。SafetyHold不经此command解除；历史可合法读Safety状态数据。

无feedback仍OPEN：executionState=UNKNOWN，nextAction/completionBasis均null，assessmentStatus=NOT_ASSESSED，所有专业benefit/adverse/protective分类refs为空；空数组不代表无不良。已记录不良/拒答/未知/冲突原文必须在executionSnapshot/Formulation/sourceIndex保存。不推Outcome、执行结果改善、任务完成。非空feedback summary仅取最新同作者report executionState（submittedAt/id稳定排序），保留全部链，不能从Taskstate猜报告。

服务器锁原SCHEDULEDreviewnode；dueAt≤DBclock→DUE，其他主动HTTP→MANUAL；缺schedule但有真实executedlineage仍manualOpen且source uncertainty记实际缺失，不宣称schedule验收满足。不创建timer/worker、不伪造用户周期。**本机械命令**创建ReviewUUIDv7、version=1、scopeCASE_OVERALL；未决CaseReview唯一性只约束CASE_OVERALL，不阻塞A5001/A5002。机械snapshot一经OPEN全部immutable，该writer不更新/delete/complete、不写completion正值；这些不是generic所有row的version1/null/NOT_ASSESSED约束。未来本命令Complete/版本策略必须独立冻结。

精确原Formulation：复用 `getProblemFormulationByVersion(client,caseId,version)` 后核对id/family/case/version等于Plan→Goal绑定；`contentOf/toProblemFormulationDto` 与既有 `ProblemFormulation` schema，不能currentreader代替。逐源检查顶层/nestedkeyFactors/unknown/conflicts/dependencyEvidence和完整conflictgroup成员；复用existingEvidenceowner `listFormulationAccessibleEvidenceRefs/resolveConflictGroup` 与Consentchainreader，不能只查RLS或同Family。private helper `accessibleFormulationSources` 不为导出改其service；在已准入caregiverseam做有限组合并等价回归。历史不调用要求current/usable的 `isUsableProblemFormulationExecutionBasis`。

GET exactPlan仅本机械CASE_OVERALLpayload的Openrows，按openedAt/id/version排序；items=[]只代表没有Review不自动建UNKNOWN。Formulation任何必需source/private处理无法合法证明→整Review404（freeText可间接泄露）；expiry仅历史带原值。所有sourceIndex provenance原值/null明确含义见contract，不创造“确认/安全”的值。此合同不承载未来Complete，不假装basis-onlyredaction已交付；本reader返回的机械payloadbasis永null，不约束generic所有CASE_OVERALLrow。

## schedule / SQL / migration impact

Open同事务锁该exactPlan SCHEDULEDrows及exactsingletonkey/payload/revision jobs，仅取消未完普通job/schedule；保留otherPlan/Case/revision/完成历史，DBcancelledAt；不改Taskstate、Plan/Interventionlifecycle/validity、confirmation/hash，REVIEWphasefence使普通执行不继续。保留054enqueue要求EXECUTION，新ordinaryenqueue拒绝。取消activejob不是外部请求停止，本批无dispatch/worker/触达。

**纠正generic storage（原规划限制错误，不改Authority）**：技术§7.3 L922–946/§8.4 L1286–1296与原FR-007要求 `public.reviews.review_scope` 表级controlled enum仅且全部支持 `FAMILY_ALLIANCE_TARGET_LIST / PHONE_USE_CONTRACT / CASE_OVERALL`。S15的scene_artifacts是其独立交付，不是genericreviews的scopeowner，不能据它已存在把generic表缩成单scope；023也未提供genericReview。表级common字段按技术7.3表达case/family、nullable `plan_version_id`、baseline/checkin/protective/benefit/adverse refs、nullable outcome_candidate、uncertainty、nullable受控九值next_action、真实reviewer_source、历史时间；不得全表要求caregiver/selfperformed/version1/NOT_ASSESSED/nullnext/basis。

generic identity采用UUIDv7物理row id、Review逻辑id与positive Review version；每一逻辑Review固定同family/case/scope/真实subject identity。唯一键 `(family_id,case_id,review_scope,subject_identity,review_id,version)`，并校验同review_id的subject/scope不可变及version重复拒绝；不是UNIQUE(case_id)或UNIQUE(case_id,plan_version_id)。`subject_identity` 是下列**三个有限现有subject绑定**的canonical fingerprint，含scope和所有exact id/revision/version，按既有targetIdentity排序；数据库从typed绑定字段计算/核对，不能caller自填任意hash绕过。Review自身version与subject的target/Contract/Plan version不是同一字段；不同subject修订/Review修订都能保留，A5001/A5002同Case互不覆盖。唯一未决CaseReview用partialunique仅 `WHERE review_scope='CASE_OVERALL' AND completed_at IS NULL`；completed_at仅事实时间非专业成功推断，不能把两个stream的合法未决/完成记录卡在此索引。

具体subject绑定（不新建polymorphic workflow/临床模型/第三subject服务）：

- **FAMILY_ALLIANCE_TARGET_LIST**：复用S15 `A5001SubjectSnapshot`（service L83–105/168–225，plan §§A5001 Subject Design）：family/case/scenePackageVersion、selfAssessmentArtifactId(UUID)/selfAssessmentRevision、targetSelectionNodeRevision、coherent selectionRevision，以及sorted selectedTargets `{targetId(UUID),targetCode,targetRevision}`。采用明确nullable scalar列存anchor/revisions与一个有固定shape的selected_targets JSON数组；该scope必须非空且ID/code唯一、各target原selection_revision一致，revision沿existingPGpositiveinteger，不臆造“targetListVersionId”。anchor复用scene_artifacts既有(id,case,family) FK并核对FAMILY_ALLIANCE_SELF_ASSESSMENT；target成员使用016已有id/case/family/target_code绑定，INSERT constraint trigger按S15实际A3000→A3002→target_code锁序核对exactrevision/selection/Case/package。scope不要求Plan，plan_version_id可null；不强迫是caregiver或ACTION_PLAN。
- **PHONE_USE_CONTRACT**：复用S15 `A5002SubjectSnapshot`（service L133–154/232–249，plan §§A5002 Subject Design）：contractId(UUID)、contractVersion、contractRevision=draft_revision、family/case/scenePackageVersion；明确nullable contract列，该scope三项必填。复用017已有Contract(id,case,family) FK，INSERT trigger锁exactrow核对version/revision；status/template/terms fingerprint/dependency/supersedes/lineage保存已有owner snapshot，不能限制generic所有历史row必须ACTIVE。当前S15提交只ACTIVE是其writer限制，不变成通用历史存储限制。plan_version_id可null；不以PlanID充Contract subject。
- **CASE_OVERALL**：绑定Case identity及可选exactPlan版本；generic `plan_version_id`允许null（技术7.3），有Plan时使用056已有(id,case,family)scopekey，核对其version/hash，不靠nullableFK漏过crossCase。本caregiver机械OPEN额外要求exactPlan/owner/原Goal/Formulation/执行lineage，原Plan/Goal/Formulation复合FK与fullsnapshot只在 `case_overall_open_snapshot IS NOT NULL` 的typed命令payload支路生效；其判别必须CASE_OVERALL。没有本payload的合法genericCASE_OVERALL能表达无Plan状态，但本reader/writer不接受/返回它。

以上source rows的revision可能在各owner内更新，**不能对live revision建FK而使历史失效**：FK保真实row identity/scope，INSERT时锁后验证exactrevision并永久存subjectsnapshot/fingerprint；以后读历史不把旧revision替换为current、不依当前revision重写历史。选中target集字段只作S15已有source identity投影，不装新问卷/评分。无新增关联表/别的writer，不改S15迁移或sourceowner表。

所有scope共享FORCERLS/ENABLERLS、runtime非Owner/NOBYPASSRLS、无app directSELECT/DML；非CASE_OVERALL请求/SQLverifier/READ/proof必须拒绝（包括scope在nestedmetadata中伪造）。generic representability positives仅隔离migration/fixtureowner构造真实已有subject行，证明FK/scope/identity/history不互相覆盖，不是production genericwriter或专业release授权。机械payload支路强制selfactor/version1/NOT_ASSESSED/nullnext/basis、Casephase+1/原hash/rollback；其他scope row不得被套进该payload。源fences、rawapp/role/session/proof/expiry仍实际PGtest。

全部旧026/033/040/049/052/053/054/056/057/059/062bytes保持；无054Main必须先真实正式交付#345054再forward；不能forward复制checkins/删ledger补checksum。原#239旧054checksumtarget若无真实bridge明确UNSUPPORTED/BLOCKED，不能宣称可升级所有历史环境。新forward clean/actualMain+正式054/NOOP与FORCERLS多Familycatalog必验；#345自身checksum/CI/Audit2不由本附件替代。

## Finite Ownership / static delta candidate (not a grant)

**当前拟申请唯一exactpath** `db/migrations/073_phase4_caregiver_case_review.sql`：rule候选id `phase4-caregiver-case-review-migration-073`，EXACT / FEATURE / features `["phase4-caregiver-action-plan"]`。Owner已明确选择Review改073，#350保留072；这是准入候选更新，不是预约/消费/开发授权。071MainRegistry已EXACT归031。formalOwner仍须完成Caseowner单primitive与有限准入协调；若再变名/号回到受影响Audit1，不擅用别号。path内仅本Open/Read对象，不因为同fileowned开放Complete。

编号变更历史（2026-12-05）：本稿先前候选为 `072_phase4_caregiver_case_review.sql`；独立Review准入audit发现并行#350真实072冲突，机械协议无重大矛盾。Owner通过question选择Review改073、#350保留072。协调人提供freshfetch及425refs/79RegistryBlobs扫描，`2026-12-05T00:48:16Z`未发现073实体/登记；本PlanningAI2未重跑该扫描，不将输入库存当本人实测或正式reservation。当前PR#351旧Head11f2ff03的六CI通过不覆盖此编号更新后的候选，不能凭旧CI合并。新版Main322c117a待协调人给delta；本次不自行sync/push/merge。业务scope/SQL协议/API schema不变，Complete/worker仍BLOCKED。

Registry待申请delta字面候选（仅本文展示，本次不写registry）：

```json
{"id":"phase4-caregiver-case-review-migration-073","match":{"kind":"EXACT","path":"db/migrations/073_phase4_caregiver_case_review.sql"},"ownership":{"kind":"FEATURE","features":["phase4-caregiver-action-plan"]}}
```

`scripts/guard-static.mjs`有限治理delta候选：保留reviews在FORBIDDEN_TABLE_PATTERNS，仅formalexactforward的unqualified `CREATE TABLE reviews (`允许；不允许pgTable/indexschema/另名另目录/quote/schemaqualified别式绕过；proof表准确 `app.caregiver_case_review_proofs` 及private用途需要同治理审阅与exactallowlist，不能私建clinicaldecisionstore。拟负测 `tests/architecture/phase4-review-admission.test.ts`：精确允许、wrongpath/schema/name/pgTable/其它forbiddentables拒绝、四Case边proof/no-Complete scope负向。当前本PR只规划附件，**Registry/static/tests均未改**；后续有限治理delta由独立审阅/OwnerformalCImerge后生效。

静态delta具体限制：新增 exact `PHASE4_REVIEW_MIGRATION` 常量指向正式073完整filename；CREATE TABLE例外只匹配该文件中 `reviews` 和schema-qualified `app.caregiver_case_review_proofs` 两种固定声明。把 `caregiver_case_review_proofs` 加入forbidden-name集合，让其它path的privateproof声明同样failclosed；`reviews`原forbidden项保留。不给任何pgTable例外；新增对应R6两声明允许及wrongpath/quote/schema/prefix/其它forbidden声明负测（scope检查不能代替PGproof安全测试）。不放宽existingDraft/Checkin/ai_runs白名单，不创建SQL实体。Registry/static/tests的实际073delta由协调人汇合，本角色不编辑这些文件。

existingEXACT：caregiverroute/service/domain/Zod；explicitSHARED：authz/authorize/domainidempotency/openapi-spec/generatedjson/types；optionalexistingappcomposition/queueadapter仅实际必要actualdiff。无需cases.ts、schema/index、domain/index、contracts/schemas、globalidempotency、SafetyTS/worker/通知/无关目录grant。`scripts/openapi-check.mjs`未来仅加入此新附件比较入口（现有治理tool，不扩生产owner、不弱化比较）；正式registry/staticdelta与实施分离。跨owner审阅不等于runtimewrite授权。

## Verification / delivery workflow

contract RO01–RO12 + 原T007四suite；原tasks见supplementarytasks逐组[REQ]/[VERIFY]，均未实施。机械正向/拒绝/unknown/exactsnapshot/FK/RLS/currentpermission/replay/race/sourcewithdraw/faultrollback/schedulehistory/cleanupgrade/noop/真实TCP，旧Goal/T006/A5001/2回归。当前planning验证仅YAML/嵌套schema/refs/shape、Gitdelta/blob与治理输出；不执行openapi:generate覆盖generated、不称PG/HTTPGREEN。

ModeB：本六附件→独立有限audit→Owner协调exactregistry/staticdelta→PR1 formal六CI/Ownermerge→有效grant核验+Owner绑定本有限Freeze开发授权→PR2 TDDmechanicalimplementation/evidence/newAudit2→Ownermerge/postmerge。当前#345按其原gate继续，不行政重做。剩余BLOCKED：正式准入/Caseownerreview、#345真实依赖/升级matrix、全部实现验证；Completeproducer/fence/nextnode/affectedconsumer独立BLOCKED，不授开发、不削完整Review。
