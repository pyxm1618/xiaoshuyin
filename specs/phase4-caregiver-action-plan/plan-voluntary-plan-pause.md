# Phase 4 家长自愿暂停、回看与显式恢复 Plan

**状态** #413 已完成真实 Main 的接口和所有权对账。本稿、Checklist、Tasks、Analyze 和单一路径准入候选供规划冻结。

**范围** 现有 Phase 4 T007 的成人本人自执行 ACTION_PLAN。一次交付同案的暂停、回看、恢复。

**冻结输入** [Spec](spec-voluntary-plan-pause.md) blob `69c00b034f68566ab14b997f515a6bd49b57ba30`，[Spec Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/413#issuecomment-7588602436)。

**依据** V1 产品 §§2.7、2.9–2.12，U15，V1-C01/C06/C07/C10/C11/C15/C20/C21/C25/C27/C28/C37。V1 技术 §§6.7–6.8、7.3、23–25、27.3、28.4。总产品 §§8.1、8.6 及总体架构 §19A.1 约束本人自主性和 Case 单一状态 Owner。

实现基线为 #370 实际合入的 Main `0feb3d9cccf6197bcc3fa90ab3e6a4ef2db91c43`。单父 `af01e1d932ba5b3c9a8cece1f272f1bf7c21701a`，Tree `150a84e57b4364b43e49f839b40c6c6da51b8039` 与最终独审及其 CI checkout 相同。此前按 `4e5b2d5f` 收敛的 076、Phase 4 服务、路由、SQL owner 与受影响 API 合同已在实际 Main 对账。继承范围、结果与剩余门禁详见 Analyze。 [实际基线对账](analysis-voluntary-plan-pause.md) · [#370 最终独审](https://github.com/pyxm1618/xiaoshuyin/pull/370#issuecomment-7606156031)

## 1. 现有入口与本次合同

| 入口 | 实物与拟接入 |
| --- | --- |
| 家长同案返回 | `getCaseReturnSummary` 只给 Case、现有各分区和 Case version。新会话拿不到 Plan ID。现有 Plan、复盘、任务和随访读取都需要精确 Plan ID。回到原案后，按需调用下行的复盘视图。 |
| 查找目标与回看 | `GET /api/v1/cases/{id}/reviews?view=VOLUNTARY_PAUSE`。复用当前 Case 授权和 `latestCaregiverDraftVersion`，在同案、当前家庭及本人范围内找唯一准确版本，之后按既有签名读回 v1 和决定。发现只限本范围已确认且有复盘依据的 ACTIVE 或有本人暂停记录的 PAUSED。显式传 `planVersionId` 时读该案本人版本的暂停及恢复历史，支持回看已经恢复或被替换的原版本。 |
| 读原记录与当前状态 | `GET /api/v1/plans/{planVersionId}` 的 status，`GET .../reviews?planVersionId=...` 的原 OPEN 修订，以及 `GET .../tasks?planVersionId=...`、`GET .../followups?planVersionId=...` 的授权历史。暂停期间按历史分支投影；当次有效节点从 Follow-ups 或新恢复回执读取。 |
| 提交意图 | `POST /api/v1/cases/{id}/reviews` 沿 `mutateCaregiverPlanReview`，保留现有 OPEN 和三分支 COMPLETE。按 `operation` 接收下表两个严格分支。沿 `readCommand` 取得 `If-Match: "case-vN"`、`Idempotency-Key`、会话身份。 |

| 命令 | 严格请求 | 200 回执 |
| --- | --- | --- |
| PausePlan | `{operation:"PAUSE_PLAN",planVersionId,review:{id,version:1}}` | `{operation:"PAUSE_PLAN",caseId,caseVersion,plan,review:{id,version:2},review_scope:"CASE_OVERALL",actorPersonId,decidedAt,nextAction:"PAUSE",basis:"CAREGIVER_CHOICE",planStatus:"PAUSED"}` |
| ResumePlan | `{operation:"RESUME_PLAN",planVersionId,review:{id,version:2},nextReview:{dueAt,timezone}}` | `{operation:"RESUME_PLAN",caseId,caseVersion,plan,review:{id,version:2},review_scope:"CASE_OVERALL",actorPersonId,decidedAt,planStatus:"ACTIVE",nextReview:{id,revision,dueAt,timezone}}` |

`plan` 严格为 `{id,version,contentHash}`。恢复引用同一逻辑 Review 的暂停修订。服务端为两种回执记录本次结算 Case version 与数据库时钟，HTTP ETag 返回当前 Case version，含历史重放时。请求中的动作表达当事人的明确选择，服务端读取已存在的 owner、方案 hash、授权和证据。额外字段、重复 query、错误 Review revision、伪造身份、理由、证据、期望状态、授权或提醒渠道按现有校验拒绝。恢复的 `nextReview` 沿 076 的 CONTINUE 日期合同，采用带 offset 的 RFC 3339 瞬时和经核验的 IANA 时区。

旧查询始终要求 UUID `planVersionId`。只有 `view=VOLUNTARY_PAUSE` 可以省略该字段。按需视图严格返回 `{view:"VOLUNTARY_PAUSE",state:"UNAVAILABLE"}` 或 `{view:"VOLUNTARY_PAUSE",state:"AVAILABLE",review_scope:"CASE_OVERALL",plan,planStatus,target,history}`。`target` 为 null 或 `{operation,review:{id,version}}`，两种目标分别为 `PAUSE_PLAN` 的当轮未结算 OPEN v1，或 `RESUME_PLAN` 的准确未恢复本人 PAUSE v2。只有确切 Case、Review、Plan 均可披露，Case 为当前 `OPEN/REVIEW` 主案，并通过该命令真实权限和当前适用条件时，才返回对应目标。恢复目标复用无业务写入的当前执行依据预核。来源受限时沿 404，历史仍可披露而资格被阻断或未知时返回历史、`target:null`。日期由本人明确选择。提交按当前真实状态重验全部资格、版本和当次节点。

`history` 是该精确 Plan 的 `{pause,resume}` 数组，每项对应一个逻辑 Review，resume 未确认为 null，按暂停时间、Review ID 排序。恢复后同 Plan 仍可查回该轮历史。禁止用历史 PAUSE、别案、别人的 Plan、较旧版本或无来源证明的 ID 作为当前目标。失权与不可披露按既有非枚举 404。可读 Case 缺可发现目标时返回 UNAVAILABLE。响应沿当前 ETag 和 no-store。旧 GET 缺省及显式 `FULL_HISTORY` 维持原 v1/三动作 v2 投影，原 OPEN 快照还可用来打开历史。

## 2. 同一事务完成两种意图

复用 `withCaregiverExecutionScope`、075 密钥预锁、现有 Review 签名读、`authorizeStoredReview` 及 `reviewSnapshotSources`。两种动作分别使用 `CASE_PAUSE_PLAN`／`CASE_RESUME_PLAN` Authorization 和幂等命令名，按当前有效账户、Person、家庭管理权与经核实成年检查。先确认同案及披露范围，再核幂等重放。新结算重验 Case、主案、Safety 以及同一精确 Plan 和 Review。按 T007/075 的顺序锁账户、家庭/Case、幂等、密钥预锁、Review、准确 Plan/Intervention/Task/Formulation/Goal/日程及 Job，按真实依赖锁定并重读 Consent、Compliance、来源与发布。锁冲突处理沿 `STALE_CASE_VERSION`。只为目标方案取必要锁。成年资格沿现有 Compliance owner 的读取和锁。新增的 Phase 4 SQL 验证在精确本人的授权行上比较 `effective_at` 与数据库时钟，并复核来源和 minor mode。应用层的条件读取复用现行 owner，Phase 4 服务不直查合规表。

沿 073/076 的私有 proof 表与现有根密钥，给两种写分别建立签名域，绑定物理事务、主体和目的、会话 epoch/期限、Case 版本、Plan ID/version/hash、原或暂停 Review 摘要、规范请求和幂等 hash。Pause proof 标识 REVIEW→REVIEW，绑定 v1 及写后的 v2 摘要。Resume proof 标识 REVIEW→EXECUTION，绑定已结算的 PAUSE v2 摘要、当前执行保护和新节点。大体积合法依据用 076 的完整私有输入与摘要校验，保持有界凭证。新 SQL 验证器独立核对行、版本、作用域、期限及实际匹配集，限制 app role 只能通过受限读/写函数，现有 Owner、FORCE RLS、ACL 和已应用迁移保持原有约束。

### PausePlan

1. 从精确本人确认、当前 ACTIVE 的 ACTION_PLAN 和当轮未结算的 CASE_OVERALL v1 取依据。复用已存计划/确认、Review 基线和来源授权复核。本人选择允许停止，原执行资格过期或 `NEEDS_REVIEW` 本身无需由专业规则重新授予停止许可。适用的披露、处理许可和 Safety 守门仍按现行事实。
2. 在 `public.reviews` 为同一 Review 写唯一 v2 `next_action='PAUSE'`。在现有 `case_overall_completed_snapshot` 保存紧凑的 Pause 回执。用独立严格 CHECK 分支校验 PAUSE 的字段与对应行；`outcome_candidate` 留 null。v1 只由 `app.guard_review_history` 在同事务凭证下结算 `completed_at`，原 JSON、摘要、原回执及来源引用原样保留。旧 COMPLETE 查询和提交仍只接受原三动作，按准确 v1 行锁和 `completed_at` 在专业规则调用前识别已结算，复用 `REVIEW_ALREADY_COMPLETE`。
3. 把同一 Plan 的 status 从 ACTIVE 改成 PAUSED。Case 保持 OPEN/REVIEW 和主案身份，只增加一个 Case version。以 `app.caregiver_case_review_proofs` 的私有效果记录 Task ID 与暂停前状态，仅将本 Plan 的 PENDING／IN_PROGRESS／PARTIAL／NOT_EXECUTED 置 PAUSED。保留旧暂停、完成、取消及受影响有效性标记。取消确切 Plan 尚 live 的普通 schedule 与匹配 job，按 Case/Family/Plan/schedule ID/revision 及 job 名、singleton key 和精确 payload 核对。OPEN 已取消行的时间原样，若存在与这些行相配的仍 live 工作，只取消该工作。其他方案、独立复盘、反馈及外部队列范围保持既有边界。将暂停证明标为已结算并记录准确效果，写 `CAREGIVER_PLAN_PAUSED` 审计及原子回执。原路径已无 live schedule 时，空的取消集合是合法结果。

### ResumePlan

1. 用当次 `If-Match` 与当前本人权限，锁同一 Case、未被恢复的 PAUSE v2、紧邻的原 OPEN 和同版 PAUSED Plan。恢复来源须是本线已结算的准确 PAUSE proof，核对 Case/Family/Person/Plan/version/hash 与对应 Review digest。每次暂停至多有一次成功恢复，旧 Review、其他命令暂停或已有新版本均不能成为恢复依据。
2. 复用 `withProtectedUse`、`resolveCurrentPlanBasis`、`readPlanAuthorityLiveness` 及 #370 CONTINUE 的执行放行条件。重验当前 Goal/Formulation、源和 Consent、Scene/Intervention 发布及用途、Compliance、保护条件、本人确认、Task 和 Safety。沿 076 校验 Review/Execution 适用发布、已批准的复盘时间窗、真实 DB 时钟、与原确认一致的现行执行依据 digest。后者是 054/075 普通反馈已执行的门槛，旧确认回执、旧 PASS、最新来源点查均不可替代当次同事务保护。当前依据变化至原执行验证不再覆盖时，保留暂停，由原调整或重评工作线按实际允许的入口处理。原三动作的证据门槛继续适用。正例使用现行合格发布与保护的 TEST_ONLY 事务夹具。实际生产保护未组合时沿真实否定路径，当前 `app.ts` 未接入现行执行保护，后续由既有 Owner 承接。
3. `app.guard_caregiver_plan_lifecycle` 只允许本事务准确 Resume proof 的 PAUSED→ACTIVE。仅将本次 Pause 确实改动的仍为 PAUSED/CURRENT 的 Task 还原至存档的原工作状态，且没有后续无效化或替换。原已完成/已取消任务、既有其它原因暂停和反馈保持历史。所有必要 Task RLS 范围、行数、状态及依赖均需匹配，否则整体拒绝。
4. 经 `app.guard_case_review_edge` 的独立 Resume proof 分支将同 Case 从 REVIEW→EXECUTION，Case version 加一并消费本次转换证明。恢复的是仍合格的同一 Plan ID/version/hash。此路径已停止旧普通随访，因而须按当次确认时点新增唯一 `CAREGIVER_PLAN_RESUMED` 日程，引用同案同版 PAUSE v2。新日程 revision 取该 Plan 历史最大值加一，以新日程 ID 与 revision 确定 Job 身份，精确保存 UTC 时点与 IANA 时区，取 `tracking_mode='USER_INITIATED_RETURN'`。日程 insert guard 和 054/075/076 queue guard 只允许本次恢复证明对应的新节点。用现有 `enqueueCaregiverFollowup(tx, ...)` 在同一 PostgreSQL 物理事务写一个匹配 Job。旧 schedule 和 Job 保持取消事实。回到 EXECUTION 后，旧日程因 CANCELLED 继续触发队列插入守门。普通 `checkins` 及下一轮 OPEN 可沿原入口继续。
5. 业务历史保留在 Review 及现有私有 proof。以准确 Case/Plan/Review 作为 `CASE_RESUME_PLAN` 行的唯一约束，保存只读恢复回执和效果，写 `CAREGIVER_PLAN_RESUMED` 审计。两种写均加有限 deferred settlement 检查。提交前核对快照、一次 Case 版本、Plan/Task 实际行集、日程/Job（Resume 正好一对）、审计及幂等回执均在本事务具备，含实际 deadline 和当前身份。对必要更新零行、部分取消、入队空值、审计/回执失败及期限过界整体回滚。恢复不修改已确认的 Plan 内容、原确认或暂停修订。

暂停的 Plan／Task 历史可直接走已有历史投影，无需当前执行保护。恢复后 `projectCaregiverPlan` 仍需验证最新依据。`matchesCurrentValidation` 现只认可激活时的 Case version + 1。仅在 Plan 读投影中增加从精确已结算 Resume proof 取得当次 EXECUTION Case version 的分支，在原确认 digest、现行保护及期限仍匹配时显示当前可行性。旧激活确认记录和 `CaregiverPlanVersionResponse` 保持原合同。

### 回放、历史与错误

用当前会话、真实作用域和披露许可读回结果。历史投影与同键同请求回执重放只核对当前披露权限和持久事实。按需查找当前目标另做本次资格预核。和 076 一样，已结算 receipt 的 `caseVersion` 只是历史事实，Case ETag 和 GET 为此刻状态。授权通过后重放曾暂停的回执，后来自愿恢复仍然有效。相同账号/命令/键异参返回 `IDEMPOTENCY_CONFLICT`。相同 Review 使用新命令键也不能再次结算。若提交回执不确定，沿原事务结果恢复机制只读已落库回执。基础来源失去披露则 404；过期会话 401；失效 If-Match、当前 Safety、无适用资格或证实阻断沿 409 的 `STALE_CASE_VERSION`、`SAFETY_HOLD_BLOCKED`、`REVIEW_EVIDENCE_UNVERIFIED`、`REVIEW_EVIDENCE_BLOCKED`、`PLAN_NOT_CURRENT` 或原准确复盘错误。当前执行保护失效时仍按披露许可读历史。读回与重放没有新的业务写入或入队。

## 3. 最小路径与切换条件

- **Phase 4 EXACT** 只扩 `apps/server/api/src/routes/caregiver-action-plan.ts` 的命令分派及按需读，`apps/server/api/src/services/caregiver-action-plan.ts` 内的 `listCaregiverVoluntaryPause`、`pauseCaregiverPlan`、`resumeCaregiverPlan` 及事务保护，`packages/domain/src/caregiver-action-plan.ts` 的精确读写绑定，`packages/contracts/src/caregiver-action-plan-schemas.ts` 的严格 DTO。复用独占的 `apps/server/api/src/db/caregiver-followup-queue.ts` 现有 adapter。
- **现有 SHARED** `apps/server/api/src/authz.ts`、`packages/authorization/src/authorize.ts`、`packages/domain/src/idempotency.ts` 只加入两项枚举及成人管理范围。`apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json` 与 `packages/generated/openapi.d.ts` 只追加该 GET/POST 的精确 schema 分支。OpenAPI 验证从受影响的既有 `scripts/lib/review-openapi-equivalence.mjs` 严格比较入口接入，保留原分支原样比对并校验新增合同，日期 pattern 只认 Resume 的确认瞬时。入口继续用现有 app composition。
- **唯一新增生产路径** `db/migrations/087_phase4_caregiver_voluntary_plan_pause.sql`，本 Draft 申请 `phase4-caregiver-action-plan` 的单个 EXACT。实际库存为 Main 085 和 #416 持有的 086 准入与实现。现有表新增有限约束及证明分支，沿既有受保护 Owner 改函数，保持历史迁移和原守卫。#416 的 086 按其独立实现窗口处理。087 的范围与占用在窗口再次核对。
- Cases 路由及 return-summary 格式、A5001/A5002、其他 Review next actions、主动退出和复发、系统主动给专业暂停建议、通知投递和 Staff 均沿原工作线负责。此段只验证 SQL 持久节点和 exact queue，当前树未接消费者，因此本段不以已通知家长或收到消息作为结果。
- **正式迁移锚点** 以实际 Main 的 076 为准，保留其 `reviews_completion_payload` 三动作分支、现有 v1 结算、`guard_case_review_edge`、`guard_caregiver_plan_lifecycle`、准确日程/Job 与受保护回执合同。Data/ACL、具体分支和受影响证据详见 Analyze。迁移 apply 前验证预期前驱形状，形状漂移即停止，提交候选保留真实历史校验值。
- 以本 [Checklist](checklist-voluntary-plan-pause.md)、[Tasks](tasks-voluntary-plan-pause.md)、[Analyze](analysis-voluntary-plan-pause.md) 办理 Audit 1。消费 PR 等 Owner 合入本准确准入并明确授予开发。生产恢复仍依赖现行执行保护、适用专业发布及其授权的生产接线。

## 4. 可执行验收清单

全部用例待执行。以下用 `tests/integration/phase4-caregiver-voluntary-plan-pause.test.ts`、`tests/db/phase4-caregiver-voluntary-plan-pause.test.ts` 作为有限新增的测试落点。

| 验收 | 真实输入及可观察结果 |
| --- | --- |
| P1 暂停及本人决定（U15、V1-C06/C07/C10/C11/C28） | 复用 `phase4-caregiver-review-complete.test.ts` 的合成家庭、实际监听 TCP、PostgreSQL `xiaoshuyin_app`、TEST_ONLY 保护。经正常 HTTP 完成 Goal、方案、本人可行性、确认激活与随访、一次真实 check-in、OPEN，再按 ETag 暂停。正例的 Case/Goal/Plan/Review 状态全部来自正常 HTTP。记录 OPEN 前、OPEN 后和 Pause 后的差异。断言同一不可变 Plan/确认、v1 JSON/回执、独立 Review/他案等原样。验证 PAUSE v2、本人/时刻、Case OPEN/REVIEW＋一版、只停止实际未完工作、零活着的该 Plan 普通 schedule/job。用受控数据库测试中的剩余活跃和错配 Job 补证精确取消。 |
| P2 重登和权限（U15、V1-C20/C21/C25/C28） | 仅带 Case ID 与新会话，GET return-summary→按需 reviews→准确 Plan、原 Review 和授权历史。比较 GET、重复 GET、重放及重新进入前后的实际行和 job，写入差量均为零。验证别案/他人/未成年/失权、Consent/来源限制以及 Safety 后披露边界。无 scope 的 ID 不泄露。真实恢复资格被阻断或未知时，可授权回看且 `target:null`，尝试提交也不发生实际结算。检查 Pause 同键同参回执、同键异参、旧 ETag、双 submit 及与原 COMPLETE 的互斥。 |
| P3 同版恢复与下一轮（V1-C01/C07/C15/C25/C28/C37） | 获准本人以当前 Case ETag 和确切 PAUSE v2 明确确认未来节点。观察原 Plan ID/version/hash/原确认、受影响 Task 原状态、Case EXECUTION＋一版、一个新日程和同事务一个精确匹配 Job。使用微秒的 RFC 3339 offset 与真实时区核对 schedule/job 的 PG 精度。恢复后读 Plan 的当前状态与可行性，再走实际 check-in、下一轮 OPEN，验证旧取消行和回执读取。观测 pg-boss 可认领集合及陈旧排队请求，证明旧修订无活跃工作。 |
| P4 恢复失败和竞态（V1-C20/C21/C25/C27/C28/C37） | 分别覆盖撤回 Consent、Safety 抢先结算、Family/authority 或 Plan/目标/来源变更、非当前 PAUSE／其它原因 PAUSED、释放版本/保护 UNKNOWN、BLOCK、临界期限、失效会话、非法/逾时节点。覆盖 A→B 切换、撤回或关闭和 Resume 的双连接竞态。先失权或结案则恢复零写入。恢复先结算时，后续切走或结案仍须由各自 owner 取消其准确新节点。无可用证明时原暂停可授权读回，普通活跃工作为零。模拟必要写零行、恢复调度、入队、审计、回执失败或确认丢失，观察 deferred 校验与整体回滚或已结算回执重放。两个原本均获准的恢复请求并发时恰有一次业务效果，含同键重放和新键重复。 |
| P5 安装和旧合同（V1-C10/C27/C28、技术 §§7.0、9、25、28.4） | 用正式迁移器跑空库、已应用 076/084 及先到的共享迁移的升级、重复执行 NOOP。比对 schema、ACL、Owner、RLS、已有旧行和 ledger 校验值；验证 app role 无表直写、伪造或挪用旧命令 proof 的权限。实际 HTTP 拒绝新增接口的超额字段和跨命令载荷，生成合同精准匹配。回归 T006、原 T007 23 文件、原三动作、A5001/A5002、#400 与 #406 的准确取消，绑定实际 Head/Tree/角色及原始输出。 |

开发验证从 `bunx vitest run tests/db/phase4-caregiver-voluntary-plan-pause.test.ts tests/integration/phase4-caregiver-voluntary-plan-pause.test.ts` 开始，分别保存 predecessor RED 和实现候选 GREEN。现有相关基线用 `bunx vitest run tests/db/phase4-caregiver-review-complete.test.ts tests/integration/phase4-caregiver-review-complete.test.ts tests/integration/phase4-caregiver-execution-feedback.test.ts tests/integration/case-primary-switch-followup-cancellation.test.ts tests/integration/case-caregiver-closure.test.ts` 定点回归。再运行 [#370 的原冻结核验](planning-audit1-review-complete.md) 与实际 23 文件清单、`bun run typecheck`、`bun run guard:static`、`bun run openapi:generate`、`bun run openapi:check`、`node scripts/verify-all.mjs`、Spec/Change Governance 和正式 CI。确认实际输出与覆盖，再由新的独立 Audit 2 核实精确实现候选。线上放行、任务登记与合并后验证各走原门禁。

`PAUSE` 在本条路径留存的是该家长的当次决定和原记录，未来改方案或重新评估仍由既有专业规则和对应交付负责。
