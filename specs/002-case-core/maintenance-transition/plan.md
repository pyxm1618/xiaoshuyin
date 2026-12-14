# Implementation Plan — 039 EnterMaintenance

## Upstream Traceability

Phase 5，承接 Phase 4 T007。固定 [规格](spec.md) b335ffeac7a3fc6bd9f29f41365328b8f483ce94，Blob 95dcbe492fecee15c9c48b264c6d824813ecc00e。FR-1、FR-4、AS-1。产品 §2.14、V1-C03/C09/C10/C11/C13/C14/C28，技术 §§7.3、9、25、29.4、38，595–607、643、2127、3279 行，U15/U16。沿 #264 回执 7672426468 的合成工程边界。

## Summary

从精确的当前主线复盘进入本案低频观察，交付可授权读回的维护记录。只冻结 039，FR-2/AS-2 和 FR-3/AS-3 分别留给 040、041。

## Technical Baseline

a0f59372ebeef2f253662607297eb49b5385cbfc。002 已有 MAINTENANCE phase。073 允许 next_action 词表，但 076 的 reviews_completion_payload、完成凭证、历史触发器、签名和读回只支持三种普通动作。093 的 WAIT/RESUME 只改状态。036 的 083/086 负责主动结案，T3607 尚缺真实 Outcome 正例。

## Constitution Check

Mode B。002 独占中央 Case 写入，Phase4 持有原复盘服务、历史和受保护证据读取。不得修改历史迁移、原授权归属、旧任务或新增 Outcome 写者。联合登记生效、原写者合作、准确前驱及 Owner 开发授权齐备再实施。

## Design

### Existing Contracts Reused

沿 withCaregiverExecutionScope、签名读取及原受保护事务。依次锁账户和会话、当前家庭、授权、Case、成人资料、幂等槽、Review/Plan 及依据。核对 OPEN、primary、REVIEW、If-Match、同一创建者及计划拥有者、CASE_OVERALL v1 未完成、073 已消费开立证明、原快照摘要与历史版本链。093 恢复后仅凭可证明的同条恢复链认定当前性，不把旧快照版本当成当前版本。核 plan id/version/hash、确认的 Goal、Formulation、基线、执行和结果引用、每项保护条件的实际观察、来源权限及其有效期。

同客户端内由规则责任方提供专属受保护判定，锁定批准版本、证据版本、适用主体、有效期、输入摘要及五项维护内容。进入要求明确改善趋势且保护条件有效。原 CaregiverReviewRulesResolver 的三种 support 均无此效力。禁止从客户端布尔值、文本、CONTINUE、WAIT、UNKNOWN、恶化或缺失观察推断。缺真实版本或不可保护则拒绝。隔离正例只允许测试装配，不加入生产默认值、开关或临时专业阈值。

### Data and Migration Impact

101 仅追加。沿原事务建 CASE_ENTER_MAINTENANCE 专属签名、一次性证明及延迟结算，核对协议、动作、会话、版本、事务和摘要。仅凭本证明允许原 v1 关闭内部完成标记并追加同 review_id 的 v2 MAINTENANCE，保持原快照与 076 三动作约束。同步兼容完成约束、历史守卫、受保护历史解码与读取，不放宽旧 COMPLETE。002 中央函数原子消费证明，只允许 OPEN primary REVIEW → OPEN primary MAINTENANCE，版本加一，拒绝无证明直写或插入。其余 Case 字段保持，保留 Safety、撤出和降主已有合法转换。

维护 v1 不可变，唯一绑定家庭、Case、原 Review v2、计划、目标版本、主体、依据、规则版本、前后 Case 版本及数据库时间。记录稳定条件、保持行为、低频观察节点、复发信号和重入条件。私有表、限定读写函数、固定搜索路径、撤销 PUBLIC 与应用直写。Case 事件、审计、回执及既有跟进处置缺一回滚。维护不修改 Plan 版本、历史执行或 Outcome。

### Authorization / Safety / Compliance Impact

沿成人、当前家庭、授权、同意、Safety、保护用途和来源逐件校验，提交及回放前复核资格、证据、会话和数据库时钟。竞争按来源锁串行，旧快照失败。旧键仅同主体同摘要且仍有权时回原记录；失权无披露。禁止将未核定证据、私人正文或专业凭据写进日志、消息和错误。

### API / Contract Impact

沿 POST /api/v1/cases/:id/reviews，严格 operation=ENTER_MAINTENANCE、planVersionId、review={id,version:1} 及原复盘观察结构，必需 If-Match 和 Idempotency-Key。禁止传入结论、规则授权或目标阶段。沿 GET 同路径 view=MAINTENANCE 与精确 planVersionId，限定当前合法本人。200 回读同一维护记录的 id/version、review、planVersionId、caseVersion、enteredAt 及五项维护内容，保留 ETag、no-store 和既有历史读取。401 身份、404 不可见、409 版本/判定/键冲突、422 非法输入、500 事务故障。生成合同须保持旧操作及原三动作输入不变。

### AI / RAG / Eval Impact

不调用模型，不将规则判断升级为 Outcome。测试授权源不进入生产装配。

### Async / Notification / Side-Effect Impact

维护观察节点随判定固定，沿原 USER_INITIATED_RETURN，无新推送。按 081 的准确 schedule/revision 和 pg-boss singleton 逐项锁定及核销不再合法的旧任务。需要调度的节点只用原受保护日程及同事务 pg-boss，逐项验证落账、重复、降主及撤出取消。若原消费者不能合法表达或区分维护节点，拒绝依赖该任务的进入，先交消费者原写者有限复审，不伪装普通 REVIEW，不另建调度器。

## Project Structure

- 002 唯一新增 EXACT 为 `db/migrations/101_case_maintenance_entry.sql`。以实际 100 为前驱。涉及原 Review 约束部分由 Phase4 核准，单一迁移写者。
- 原 Phase4 绑定内只改 `apps/server/api/src/routes/caregiver-action-plan.ts`、`apps/server/api/src/services/caregiver-action-plan.ts`、`apps/server/api/src/authz.ts`、`packages/authorization/src/authorize.ts`、`packages/domain/src/idempotency.ts`、`packages/domain/src/caregiver-action-plan.ts`、`packages/contracts/src/caregiver-action-plan-schemas.ts`。复用既有队列接口，不预授队列或 Worker 文件。
- 原合同写者负责 `apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts`。不改 app.ts 或生产提供方。
- 验证仅 `tests/db/case-maintenance-entry.test.ts`、`tests/integration/case-maintenance-entry.test.ts`、`tests/setup/migrations.ts`、`tests/db/migration-atomicity.test.ts`、`scripts/g1-case-inventory.json` 及 `.specify/change-bindings/case-maintenance-entry.json`。分属 002、Phase4 的实现按实际路径分别绑定，未列文件先复审。

## Verification Plan

见 [任务](tasks.md)。真实 HTTP、PG18 普通角色、实际队列和故障回滚。旧正例不能移作新能力通过证据。

## Rollback / Recovery

未提交全回滚，提交不明按原键受保护恢复。禁止回写历史或倒退已进入的 Case。异常时停止新入口并保全既有事实与取消义务。

## Complexity Exceptions

无。040 的复核、政策分流和 041 的稳定结案均无路径准入。
