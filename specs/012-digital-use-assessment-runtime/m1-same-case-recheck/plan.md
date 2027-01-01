# M1-1.3 Plan — 012 评估后同案重新核对、前后端接缝
Planning Freeze / Audit 1 候选，未授权实施。本 Plan 与 [008 中央组 C01](../../008-problem-formulation-core/m1-same-case-recheck/plan.md) 同一 Mode A 后端 PR、两个既有 owner、分组推进。四 Spec Blob 与准确基线以该 Plan 为准。

## Upstream Traceability
U06、V1-C02/C03/C04/C22/C32；原 canonical 01002/01003 与 A2003–A2010；技术 §6.7/12.3B.6；产品 §2.4/2.5、L5321–5328。M1-DU-01–05，M1-R01–07。U07 与 A3000/A4001、既有 ConfirmGoal 是端到端验收门，非本组重写目标资格。1.4 正式目标语义差额独立，不得扩词表。

## Constitution Check
只用以下现有 production paths（注册均明确授权 012）：
- apps/server/api/src/routes/digital-use-assessment.ts（digital-use-assessment-route）
- apps/server/api/src/services/digital-use-assessment.ts（digital-use-assessment-service）
- apps/server/api/src/services/digital-use-node-response.ts（已有节点响应归属）
- apps/server/api/src/services/digital-use-problem-formulation.ts（digital-use-formulation-handoff-service）
- apps/server/api/src/services/digital-use-case-lifecycle.ts（digital-use-case-lifecycle-authority，仅必要错误映射）
- packages/contracts/src/digital-use-assessment-schemas.ts（digital-use-assessment-contract）
- apps/server/api/src/openapi-spec.ts、packages/generated/openapi.json、packages/generated/openapi.d.ts（三者共享既有授权）。
008 内部命令由原归属写，不新增公共 review/reassess/phase；Contracts index 已 export* 无需改动。不改 Docs、注册、迁移、业务类型枚举、法律/专业发布或已批准规则。测试及其合法 change-binding、inventory 的变更仅随实际新增相关路径。新增非已列路径、迁移或产品 Authority 才停止并有限准入，不预先造新登记 PR。

## Dependency and Implementation Plan
C01 可先在现有 integration 使用中央受保护事务/定向真实 PG 测试；plan 当时比较两树，012 route/service/schema/lifecycle 文件也相同，可先设计未依赖新答题行为的严格 decoder、受保护失败映射与原接口兼容性测试，不把 #526 当正式合同。**D01 实际场景更正接线**须等待 #526 实际合入及其 tree/依赖核对：node-response、digital-use-problem-formulation、OpenAPI composition 与旧基线不同。接线需读 #526 实际新来源/恢复实现，不能 cherry-pick 未合 PR 全部差量或覆盖其它线。D02 正式生成契约与 FE sync 必须在该接线完成的受保护后端已合入版本之后由 FE 独立治理；私有联调非正式合同。同期可继续原已准入 M1 入口等独立事项。

### 窄合同（冻结的生产方案，不另增 URL）
- `GET /api/v1/cases/:id/scene?view=PROBLEM_FORMULATION_RECHECK`，复用原 getDigitalUseScene；新严格 Query 仅确切 view，不复用 after-advice variant，不接受未知 key 或重复 view。响应 union 增一严格判别体，只有明确 opt-in 返回此体，原无 view 与原 after-advice 逐字节结构/流程保持。Cache-Control private, no-store。读现有授权 family、subject、主案及同案被影响的真实旧理解元数据，按既有遮蔽/当下用途；匹配旧 CONFIRMED/NEEDS_REVIEW，真实 01003 material correction 后场景仍合法且有完整可供核对的当前来源时，返回 `status:AVAILABLE, caseId, caseVersion, targetPersonId, scenePackageVersion:"v1", nodeRevision, formulationId, formulationVersion, allowedActions:["RECHECK_PROBLEM_FORMULATION"]`（UUID、原整数界、严格 field set）。AVAILABLE 仅表示此刻可发起，不是许可复核成功。其余合法可读但不可用返回 strict `status:UNAVAILABLE`，不披露案外或旧正文。unauthenticated / non-disclosable 使用原错误/遮蔽约定，不以有无 view 泄漏其它案。GET 及冷启动不写任何业务状态、不自动重核。
- SDK/前端先重读原案、合法场景节点/已有 formulation/current views。只从现有授权信息解释已知变化与未变/未知/冲突、原/新依据以及能做的评估/补充/异议/暂缓。若有权可见实际新旧答案才能作明确对照；资料类型不表示已看正文。重核读视图不得含完整旧材料或授权推导。仅新 view 表达可主动发起；没有该 view 不妨碍旧路径正常消费。
- `POST /api/v1/cases/:id/scene/nodes/01003/responses` 保持 operationId completeDigitalUseSceneNode、200 原 DigitalUseSceneResponse 响应；严格新意图 body：`targetPersonId, expectedCaseVersion, expectedNodeRevision, expectedScenePackageVersion:"v1", response:{ action:"RECHECK_PROBLEM_FORMULATION", expectedFormulationId, expectedFormulationVersion }`。全部按现有标准 UUID/整数界，ID/版仅为所见对象，不作授权或事实。该新变体独立于旧普通答题、after-advice；不允许混入选项/答案、来源 ids、reviewDecision、successor、Case phase、额外字段、旧 selection/target/publication refs。只支持 01003，其他 node 的新 action 按原错误合同拒绝；错误数据不得落回普通处理路径。既有普通 body 保持兼容，不要求现存请求改形；OpenAPI/运行时严格校验在入口真实解析并优先区分新 action，旧 schema 不扩张为通用裁决。此 POST 是**用户独立明确重核意图**，不是再次答题，不能新增答 01003 记录/改题修订或更改未改回答。不要求原 01003 仍 active，但不能以已完成状态绕过旧普通答题门。
### 接线与真实后果
- `getDigitalUseScene` 路由先对新 view 严格分派，服务经原 read gate、原 Core 元数据及真实 current Evidence 构造合法投影；任何不可访问的事实不出响应。读用与 mutation 对应的 eligibility，不放在一般 GET 内写。
- `completeDigitalUseNodeResponse` 对新意图在旧普通变更业务事务前窄分派给 008 内部 recheck 命令，不能在普通节点已经取得 Family/Case 锁后新开 Core 连接；不进行原答题完成 CAS。原 012 定向 supplier 在 008 同事务锁中使用 `buildDigitalUseProblemFormulationCandidate` 及 `readDigitalUseProblemFormulationSources`，真实 loadIntegratedTriageEvidence/evaluateIntegratedTriage 判断是否仍为合法普通继续；核已实质影响的 01003 lineage、当前包/目标/题 source 版本/原发布条件及原独立参与/安全/合规门。严重 01005/01006、双F、无独立正向证据冲突、缺失/拒答仍走现有判定，不把不良分流绕到正常重核；没有权威依据不出 material successor。旧第一次 PRESENT 的 producer proof 不能借成复核证明；按实际来源另记 provenance。原 #526 对真正更正的 Evidence 与恢复状态先持久化成功，此后新重核另一个明确操作（现势读→主动重核）；断线在二者之间可重进原案、不需要再答。所有新依赖/当前版本核验均由 008 原单写者守护到结算。
- 新重核及合法同键重放响应沿原 scene envelope 的受现权回读，不返回缓存旧正文；同键不新增写入与第二次复核，不复用原答题键。异参同键、错案错版、后来改口、撤权风险失效等依原错误合同和权限关闭。旧 A2010 页面如果还试总结，已知不具备现行理解应得到原 409 PROBLEM_FORMULATION_REQUIRED 或原更具体的合法 4xx，并可重读本案；目前 lifecycleError 只给 code 若映射产生 500，仅修相应类型映射，不更改正常/拒绝条件或泛 catch。实测数据库故障仍是真实服务器错误。
- 真实新理解必须 PRESENTED 后由家长现权明确确认；已完成的既有 A2003–A2007 事实/意愿不批量重写、复位或删除；旧 completion/summary 若引用旧而失效，依现有真实节点/依赖/路由重新满足 canonical prerequisites，不能让旧总结冒充现行。原 A3000/A4001 各自入口独立，只有同版合格 Goal 经 ConfirmGoal 到 PLANNING。不将重核写进其他场景/阶段限制。

## Verification Plan
- 使用合成家庭与隔离 PostgreSQL 普通角色、项目锁定工具/已准入身份及正式素材模拟发布条件，另有默认拒绝对照；每个案真实业务请求、版本/id 与 DB 只读核对。在 #526 准确 d83a6dce/tree bce0d755 的独立基线复现：直接 B 到 A2010 为 200，其余 A→B / A→未知→B / A→拒答→B 都为 500，旧理解 NEEDS_REVIEW，目标保存不可用。这证明服务器断点但未验证 FE 同案至目标/重登，不能视作新成果。
- 先以 `tests/integration/digital-use-canonical-no-model.test.ts`、`digital-use-vertical-convergence.test.ts` 等既有 fixture/真路由为可继承底座，新增有限 M1 真实同案用例。测试先行：精确历史卡案 restore/新重核 4 组对照、旧页面拒绝、GET 无业务写、非 01003/错 shape、真风险/权限/源不足、未改证据、幂等和并发/失权、只剩资料类型、不同合法退出，再核新旧现势版本。用 `bunx vitest run --allowOnly=false <实际新增测试和受影响原文件>`、`bun run typecheck`、`bun run guard:static`、生成并核 `bun run openapi:generate` / `bun run openapi:check`、OpenAPI/运行时/旧 decoder 兼容。正式适用所需检查（含对应 G1），不能用本地治理代替 CI。
- FE 消费等待真 BE 合入，正式独立同步生成合同。用实际小程序业务组件，真实同案 (四组各独立合成家庭) 经过真实请求与 PG 核新版本明确确认、后续 A2003–A2007/A2010 和同版合法 Goal SAVE/ConfirmGoal/PLANNING，退出再登回同案。旧页/过期响应/不够 authority 正确停步。不得以 UI mock、成功案例拼接或手改 DB 状态代替全链。单独留合法退出/转向路径、历史目标兼容和两条并行入口。任何尚无条件按阻断记。最终合并窗口由 Owner、准确版本交新独立 Audit2，合后树验证；M1 统一交独立产品复审，未经通过及明确同意不进入 M2。
