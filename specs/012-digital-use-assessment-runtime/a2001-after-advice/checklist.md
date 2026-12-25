# 验收与工程检查清单（#490 / 012 T1211 Mode A）

本清单与冻结规格及实施计划对应；下列均未勾选，表示尚待实施与实证，不表示已通过。

## 一、边界与结构

- [ ] **B-01 [T1211 / V1-D02] 路径与零扩张**：改动只在 `012` 已获 `EXACT` 的候选生产路径、生成产物及配套检查/测试内，登记实际差额；不新增迁移、表、列、依赖或配置；只读复用的仓库、证据加载器、评估器与 `008` 写者不被修改。
- [ ] **B-02 [V1-D43 / V1-C25] 单一写入与无新增动作**：不存在第二个问题理解写者；不增加专业判断、模型执行、授权用途、任务、提醒、新个案或 `A1000 → A2003`；不重发首答挑战、不重输首答、不揭示旧文字、不要求真实专业正文，不新增、消费或继承模型许可；`visit` 不因本路径改变。
- [ ] **B-03 [S4 / C3] 既有路径保留**：缺省 `GET /scene`、`A4011`、普通响应哈希、历史读取、恢复评估、撤回、首次答题、撤回后重开及 080 `visit` 规则不改，既有历史不得标为已继续；普通已完成 `A2001` 重提仍为 `409 SCENE_NODE_UNREACHABLE`。

## 二、公开操作契约

- [ ] **G-01 [S2 / V1-C21] GET 可用态精确体**：仅字面精确且大小写匹配的 `view=A2001_AFTER_ADVICE` 启用；有权且全部条件成立返回严格可用对象：`status:"AVAILABLE"`，`caseId` 与 `targetPersonId` 为 UUID，`caseVersion` 为 `1..PG_INTEGER_MAX` 整数，`scenePackageVersion:"v1"`，`a2001NodeRevision` 与 `a1000NodeRevision` 为 `0..PG_INTEGER_MAX` 整数且分别精确等于真实 `A2001`/`A1000` 完成事件及投影修订，`allowedChoices:["CONTINUE_DIGITAL_USE"]`；字段必填、严格无额外字段，不得把 `caseVersion` 设为 0、把占位文本或固定题版修订当作真实值；分别对应 POST 的 `expectedCaseVersion`、`expectedNodeRevision`、`expectedAdviceRevision`。
- [ ] **G-02 [S2 / V1-C21] GET 不可用态与不披露**：同案有权但任一资格不成立或不可核仅返回 `{"status":"UNAVAILABLE"}`，无任何原因、标识、版本或计数；无权先沿原 `401`/`404`，不泄露原案、他人信息或拒绝细节；真实系统故障不伪装为 `UNAVAILABLE`。
- [ ] **G-03 [S2 / C3] GET 纯读、缓存与旧版**：显式视图只读（不写节点、版本、断言、事件、授权、幂等或阅读标记），响应附 `Cache-Control: no-store`；绝不返回原首答/前文、建议正文、首答挑战、授权明细、断言/事件标识、旧键、旧回执或拒绝细节；未知或错误大小写 `view` 严格拒绝；缺省旧 GET 零附加字段且旧端严格解码不变；成功后该视图为 `UNAVAILABLE`。
- [ ] **G-04 [S2 / S4 / C3] POST 新动作预分流与严格内外层**：沿用原幂等键协议，但每次新选择使用本次独立的新键，仅同一次结果未知重试复用该键，不得复用 `A1000` 返回或 `A2001` 原选择旧键。按内层新 `action` 预分流，命中 `CONTINUE_AFTER_ADVICE` 只走独立严格的新分支，不得与旧 `response: z.record(z.string(), z.unknown())` 用 `union`/`oneOf` 并列，失败绝不落回旧提交。外层仅 `targetPersonId`（UUID）、`expectedCaseVersion`（`1..PG_INTEGER_MAX`）、`expectedNodeRevision`（`0..PG_INTEGER_MAX`，精确等于 `A2001` 完成事件及投影修订）、必填 `expectedScenePackageVersion:"v1"`、`response`；拒绝缺包版、错版本、`expectedSelectionRevision`/`expectedTargetRevision`/`expectedIntakePublicationRef` 及任何额外字段。内层 `response` 仅严格 `{action:"CONTINUE_AFTER_ADVICE", choice:"CONTINUE_DIGITAL_USE", expectedAdviceRevision}`，`expectedAdviceRevision` 为 `0..PG_INTEGER_MAX` 且精确等于 `A1000` 完成事件修订；拒绝缺字段、额外字段、错误大小写、未知意图及向其它节点（含 `A1000`）投递。仅在 `A2001` 接受，成功仍返回原 Scene；无权不泄密，非法、版本冲突与系统失败沿原合同区分，旧流程、`A4011` 严格比较和普通哈希不变。
- [ ] **G-05 [S3 / V1-D02] GET 与写入共用核验**：读端与锁后写端使用同一无写入判定；资格不成立、旧历史不可核或来源冲突时读端仅 `UNAVAILABLE`、写端不推进。

## 三、资格、来源与追溯

- [ ] **E-01 [S1 / S3 / V1-D02 / V1-C21] 同时成立条件**：现时认证、授权/同意、安全/合规及原案照护者本人（账号、人员、家庭）一致；原案仍为当前主案、`OPEN`、`ASSESSMENT`、目标和包一致、无活动节点或其它后续推进；`A2001`/`A1000` 均 `COMPLETED`，投影修订与各自完成事件一致，写入时与请求的 `expectedNodeRevision`、`expectedAdviceRevision` 一致。任一缺失、冲突或仅状态/仅阶段相符均关闭。
- [ ] **E-02 [S3 / S4 / V1-D43] 唯一完成链与身份核验**：`A2001` 与 `A1000` 完成事件按当前修订、包、原主体、原因、下一节点/终点、输入输出去重并集及空输出核对；不靠事件数量、时间、最后一条或节点状态推断；不可核历史关闭。
- [ ] **E-03 [S3 / S4] 原选择、首答与取代链**：能从原事件输出、原明选断言、原首述引用、原路由和原授权解析来源；`recordAssessmentStatement` 保留“唯一同类追加并写 `supersedesId`、多条拒绝”行为；新选择可取代旧选择、旧断言仍可审计，原综合 Evidence 不被覆盖，新写入后不重复要求当前选择仍为 `GENERAL_ADVICE`。
- [ ] **E-04 [S3 / C3] 当前 Evidence 与来源内容**：`loadIntegratedTriageEvidence` 与 `@xiaoshuyin/scenes/digital-use` 的同一 `evaluateIntegratedTriage` 重算结论仍为 `A2001`；按身份/版本/内容核对原始及当前来源，不以 9/10/11 数量代替；所需来源内容不可用、缺失、损坏或被新增/替换/撤回即关闭（数据库或基础设施故障沿原错误合同，不伪装资格不可用）；旧回执（含 `201 FAILED`）不作资格，一般建议正文暂不可用不阻断且不标已读。
- [ ] **E-05 [S1 / S4 / 验收 5] 可追溯与零副作用**：原首答、旧授权、原路线、回执、原综合判断与证据、现有目标/服务/干预/撤权等状态与依据不被改写；新选择可追溯；后续理解确认、纠正与进入 `GOALS` 仍可用；无首答挑战、重输首答、旧文字揭示、真实专业正文要求、模型调用/许可、新授权、任务、提醒或新个案。

## 四、事务、幂等、并发与失败

- [ ] **T-01 [S4 / C2] 实际事务顺序**：入口预判仅识别候选、不授权；兼容锁序下取家庭、个案、节点与依据并核定资格；仅获准新动作在交接内部以仅含 `choice` 的参数调用原选择语义一次；唯一 `presentDigitalUseProblemFormulationInTransaction` 写问题理解 `PRESENTED`；成功后重核锁/版本，按旧完成修订用 `casRecompleteSceneNodeState` 单次推进 `A2001`，原 `materializeRoutedSceneNode` 单独写 A2003 场景节点状态，单次事件与审计；不得先 CAS 后完整交接、重复语义、重复 CAS 或把 A2003 两状态混为一次写入。
- [ ] **T-02 [S2 / S3] 窄适配而非放宽旧校验**：不假设原校验接受 `COMPLETED`；约 465 起读取前提与约 710 起交接前提只对新动作窄适配，使已完成 `A2001`/`A1000` 与依据可读；旧普通已完成请求、其它路径和错误行为不变。
- [ ] **T-03 [C2 / C1] 提交前失败回滚**：资格不成立、版本冲突、系统失败等任一提交前失败整笔回滚，节点、修订、案版、完成记录、证据、授权、首答、幂等记录不变；新分支不写 `BLOCKED` 且不调用 `recordBlockedHandoffCandidate`；其它路径的既有调用不变。
- [ ] **T-04 [C1 / C2] 摘要、重放与异请求**：普通请求哈希不变；新摘要绑定原主体/案件、完整严格外层字段（必填 `"v1"`、排除旧路径可选字段）、动作、选择与 `expectedAdviceRevision`；每次新选择用本次独立新键，仅同一结果未知重试沿该键，不复用 `A1000` 返回或 `A2001` 原选择旧键；同键同主体同请求至多生效一次；异请求复用同键拒绝且不改状态、不重释意图；重放先核现时授权/合规，失权拒绝且不返回旧信息，合法重放不因已进 `PROBLEM_FORMULATION` 或修订已变被误拒。
- [ ] **T-05 [C1 / C2] 双窗口、旧版与结果未知**：同版本双窗口按 `Family → Case` 串行，仅一笔成功，另一窗口不推进并重读；新键旧版不推进并如实报冲突；有权者得到真实错误、无权者不得获知原案/他人/细节；提交后响应丢失属结果未知，不猜测、不换键重复推进，按权重读权威状态并以同键同主体同请求重放核准。
- [ ] **T-06 [C2 / S4] 提交与 post-commit 边界**：业务写入、CAS、事件/审计及幂等成功结果在同一幂等事务提交，不把提交后传输失败当回滚，也不把提交前失败当已生效；成功后的显式 GET 视图为 `UNAVAILABLE`。

## 五、验收组与门禁

- [ ] **V-01 [验收 1 / S1,S2,S4] 正例一**：正文可用且未存首答，重登后经原主案重看、核准并明选继续，通过 `A2001 → A2003` 保留原首述；无首答挑战、模型、任务、提醒、新个案或 `A1000 → A2003`。
- [ ] **V-02 [验收 2 / S1,S2,S3] 正例二**：正文暂不可用仍只 `A1000 RETURN_MAIN`；首答已存且回执 `201 FAILED` 不显示已阅读、旧回执不作资格；符合条件时可核准继续；无权者不获知原案、他人或拒绝细节。
- [ ] **V-03 [验收 3 / S2,S3,C3] 反例全集**：重登、浏览、旧请求、缓存、旧回执、普通已完成重提、换照护者/账号、仅状态或仅阶段、历史不可证明、目标变化、撤权、安全或合规失效、缺失冲突、阶段前进均不推进且原状态不变；新动作漏包版、错误版本、带 `expectedSelectionRevision`/`expectedTargetRevision`/`expectedIntakePublicationRef` 或不相干外层字段、内层额外字段/错误范围、未知 `action`/`choice` 均拒绝、不回退旧提交且不推进；首次答题不回归。
- [ ] **V-04 [验收 4 / C1,C2] 故障与并发**：确定失败整体回滚；结果未知按权威读取并同键核准；异请求同键拒绝；双窗口仅一份生效；新键旧版重读；授权变化不透旧信息。
- [ ] **V-05 [验收 5 / S4,C3] 兼容与追溯**：既有历史、恢复、撤回和普通提交保持，原综合判断与证据及现有目标/服务/干预/撤权状态与依据未改；旧首答、旧授权、路线、回执、版本与本次选择可追溯，理解纠正与确认流程照旧。
- [ ] **V-06 [前置门禁] 基线停点**：先复现两类普通停点及普通重提 `409 SCENE_NODE_UNREACHABLE`、恢复 `200` 不改终点、无正文不标已读，再运行新增功能验收。
- [ ] **V-07 [真实 HTTP/PG 与契约]**：定向 `digital-use-canonical-no-model.test.ts`、`openapi-cases.test.ts`、`openapi:generate`、`openapi:check` 覆盖上述正反例、新动作严格外层/内层与预分流、独立新键及同键重试、故障并发、旧端严格解码及生成同步；证据来自真实隔离 PG 与回环 HTTP。
- [ ] **V-08 [仓库门禁]**：按序执行 `bun run openapi:generate`、`bun run openapi:check`、`bun run guard:static`、`bun run typecheck`、`bunx vitest run --allowOnly=false`、`node .specify/scripts/validate-governance.mjs`、`node .specify/scripts/validate-change-governance.mjs`、`bun run verify-all`，并核对 `scripts/g1-case-inventory.json`。
