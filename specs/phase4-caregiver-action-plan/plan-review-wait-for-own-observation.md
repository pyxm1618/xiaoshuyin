# 家长补交本人观察并恢复本次复盘｜Plan

[冻结规格](spec-review-wait-for-own-observation.md)。原 Phase 4 家长行动计划 T007 CASE_OVERALL，Mode B。技术 Authority §§6.6–6.8、7.3、9、23–25、27.3、28.4。

## 原 reviews 入口的有限增量

`GET /api/v1/cases/{id}/reviews?view=WAIT_FOR_OWN_OBSERVATION` 只接收该视图参数。已获准 Case 缺可披露目标或历史时返回 `{view,state:"UNAVAILABLE"}`。可披露时返回 `{view,state:"AVAILABLE",review_scope:"CASE_OVERALL",target,history}`。响应带同次持锁 Case `ETag` 与 `Cache-Control: no-store`。`target` 是 `null` 或下列与当次记录一致的动作引用。目标表达可核对的对象与本人下一意图，提交时重验实际写资格。

| POST `operation` | 原 `mutateCaregiverPlanReview` 的严格入参 | 当次目标和 200 回执 |
| --- | --- | --- |
| `WAIT` | `{operation,planVersionId,review:{id,version:1},taskId,checkinId,reason}` | 目标给准确 Plan/Review 及可辨的本人 Task 选项，每项给 `taskId`、`observationMethod` 和本次可核对的 `checkinId`。回执给 `operation,caseId,caseVersion,waitId,planVersionId,review,taskId,checkinId,reason,observationMethod,nextAction,expectedInformation,reentryCondition,actorPersonId,recordedAt`。 |
| `REPORT_WAIT_OBSERVATION` | `{operation,waitId,answer}` | 目标和回执从 WAIT 定位同版原观察。回执给 `operation,caseId,caseVersion,waitId,reportId,actorPersonId,recordedAt,result`。 |
| `RESUME_AFTER_INFORMATION` | `{operation,waitId,reportId}` | 目标使用本次可披露报告的准确 ID。回执给 `operation,caseId,caseVersion,waitId,reportId,planVersionId,review,actorPersonId,recordedAt`，原复盘标识仍是 v1。 |

三种操作用原 `If-Match` 和 `Idempotency-Key`。`reason` 与本人 `statement` 使用非空文本和现有 003 的 8,000 字符上限。`answer` 为严格 `{state:"OBSERVED_CHANGE",statement}`，或 `{state:"NO_CHANGE" | "UNKNOWN" | "NOT_OBSERVED",statement?}`，只有 `OBSERVED_CHANGE` 要求正文。`result` 保留所报选项。有正文时，从已获准的实际 Assertion 行读 `statement` 及 `sourceRef:{type:"ASSERTION",id}`。真实时间由 PostgreSQL 记录。WAIT 保存 `nextAction:"WAIT"`、`expectedInformation:"CAREGIVER_OBSERVATION_REPORT"`、`reentryCondition:"CAREGIVER_REPORT_AND_CONFIRM_RESUME"` 及原观察方式。`history` 按已结算 WAIT 次序返回 `{wait,report,resume}`。`report` 用 `NOT_REPORTED`、可披露的 `REPORTED`（含回执）或 `UNAVAILABLE` 表达当次读取。`resume` 为可披露的恢复回执或 null。基础来源失权的条目留在披露范围外。历史查看和同键重放按当次披露权限读原已结算事实。原 OPEN、三动作 COMPLETE、PAUSE/RESUME_PLAN、默认及 FULL_HISTORY 分支分别按其已冻结合同核验。Case 无权、会话失效、校验与并发、真实故障沿既有错误。

## 精确权源与一次结算

1. 每个操作走 `withCaregiverExecutionScope` 的本人有效成年管理身份、`FAMILY_MANAGEMENT`、Case 及会话锁。新写分派分别复用共享 `authorize()` 的三个精确 Case 动作 `CASE_WAIT_FOR_INFORMATION`、`CASE_REPORT_WAIT_OBSERVATION`、`CASE_RESUME_AFTER_INFORMATION`。当前目标只从本人确切 Case/Plan/Review 推导。用原签名 Review reader 和 `authorizeStoredReview` 核快照及其现行 Goal、本人 Checkin、适用 Consent 和来源。保有历史披露与现行操作资格分别校验。
2. WAIT 要本人当前 OPEN/REVIEW 主案、未结算且有真实快照的同一 CASE_OVERALL v1、实际确认的 `ACTIVE/CURRENT` Plan。选中 Task、其 `observationMethod` 和 PARTIAL/COMPLETED 本人精确 Checkin 都须来自该版开启快照，并与实际原行及当前来源披露一致。只有用户提交具体原因和这项选择时，记 WAIT 并令 Case 进入 WAITING/REVIEW。Task、原复盘快照、老日程与已取消 job 保留，旧普通推进继续由现有状态门禁停止。
3. REPORT 只接受本 Case 目前那次 WAIT 尚无补报的本人提交。沿同一 Scope 重读实际 WAIT、该版 Review、Plan、Task、原因与观察项、当前来源及适用 Consent。正文用 `recordStatement` 在同一 app-role 事务写入真实 `SELF_STATEMENT`，主体和来源均为本人。保存本次用户选项及 Evidence 引用，SQL 核实际同案同人新行和内容摘要。仅状态答复只落本人原选择。Case 保持 WAITING/REVIEW，版本更新到此次答复。对同一实际 WAIT 最多一条成功报告。恢复前无报告与已明确 UNKNOWN 或未观察有各自的事实。
4. RESUME 先于转换锁住并核对本人当前主案、时间有效的权源、真实 WAIT 及其可披露报告、准确 Case 版本和未结算 Review。同案 `risk_events` 中后续 Hold 或 Resolve 证明 Safety 已取得处置权，旧普通 WAIT 仅供获准回看。本次恢复在原事务形成受保护的暂定 OPEN/REVIEW，再以实际事务内 Case 版本复用 `withProtectedUse`、`resolveCurrentPlanBasis` 和既有有效期/依赖检查。现行普通 eligibility 对 WAITING 本来会 BLOCK，故此处只在实际暂定边已核实后调用，在任何成功回执前核定当前 Scene/Package、Goal/Formulation、有效 Plan、本人、来源/Consent、Compliance、Safety 与适用保护。专业依据或保护不成立、陈旧、未知、迟到一律整笔回滚。提交须存在受保护的最终确认及审计、幂等记录，事务内没有通知发送或任务入队；已取消日程和工作继续是历史。同一个 CASE_OVERALL v1 恢复后可用真实新陈述来源走原 COMPLETE，仍按既有结算门禁。

## 私有证明、路径与升级

复用 `app.caregiver_case_review_proofs` 与原根密钥，新增三个严格限域的操作子类型及本轮 audit、idempotency 枚举。将 WAIT、补报和恢复保存为该 v1 的可追溯事实；`waitId`、`reportId` 由服务端生成且与持久凭据绑定，同一 WAIT 的补报及恢复各自唯一。已结算的既有 v1/v2 行由原 readers 使用。新增 CASE_READ 只读投影遵循 088 的 app-role、Case/Family/Person、有效成年与锁边界，返回给服务的历史仍经原 Review/来源披露后才输出。

写入凭据签名绑定物理事务、操作、主体、Case 版本、Plan ID/version/hash、原 OPEN 摘要、实际 Task／Checkin、WAIT／报告引用、规范请求、幂等 hash 与期限。对较大快照沿 076 的私有输入摘要模式。数据库以精确范围的受控函数再次验证。状态触发器只为本 Phase 的 OPEN↔WAITING 消费同一事务的证明，报告版本由本操作自身的窄结算核对。Safety 与关闭沿原拥有者。用 deferred settlement 核对最终案版本、实际结算数据、正文来源（若存在）、命令 proof、一次审计和原幂等回执。恢复必须附新 Case 版本重新校验后签发的最终证明。写零行、期限逾时、来源读错、晚保护失败或审计/回执失败整体回滚。提交不确定沿原回执重查。按账户、Family/Case、幂等、密钥、准确 Review/Plan/Task 再到必要来源/Consent/保护权源的已验证顺序取锁。数据库公开能力仅限具名读与结算函数。

- **Phase 4 EXACT** 原路由、服务、`packages/domain/src/caregiver-action-plan.ts`、`packages/contracts/src/caregiver-action-plan-schemas.ts`。正文复用 003 已导出的 `recordStatement`，现有来源读可消费本人 ASSERTION。
- **现有 SHARED** `apps/server/api/src/authz.ts`、`packages/authorization/src/authorize.ts`、`packages/domain/src/idempotency.ts` 的有限枚举和成人管理权，及 `apps/server/api/src/openapi-spec.ts`、两份生成件。正式 OpenAPI 对账保留既有分支的逐项比较。
- **本项唯一新生产路径** `db/migrations/093_phase4_caregiver_review_wait.sql`。正式 runner 以保留真实历史的当前实际前驱升级，含 091 和在其之前实际发布的共享迁移。只在本准入生效后开独立 WAIT 实施 PR。真实生产资格仍需原专业发布及保护 Owner 的可用组合，合成夹具用于隔离机制验收。

[Checklist](checklist-review-wait-for-own-observation.md) · [Tasks](tasks-review-wait-for-own-observation.md) · [Analyze](analysis-review-wait-for-own-observation.md)
