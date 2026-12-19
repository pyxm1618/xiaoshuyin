# 实施计划：一般建议返回后明确继续当前问题（#490 / 012 T1211 Mode A）

## 1. Upstream Traceability

范围：`012` 既有任务 `T1211` 的未交付增量；保留 `A1000` 仅 `RETURN_MAIN`，仅允许同一原照护者本人在返回主页面后，经当前授权重验并再次明确选择 `CONTINUE_DIGITAL_USE`，沿 `A2001 → A2003` 进入问题理解。

| 规格条款 / 验收 | 上位依据 | 设计落点 |
|---|---|---|
| S1、验收 1/2 | U04–U06、V1 Phase 2、T1211、FR-007、V1-D02、V1 产品需求第 958–999、1070 行 | 原 `A2001 → A1000 → RETURN_MAIN` 路径不改；返回主页后主案仍为 `ASSESSMENT`、无活动节点；正文可用与暂不可用两态均不写为已阅读 |
| S2、验收 1/2/3 | FR-007、V1-C21、V1 技术设计 §12.3 第 1957 行、§28.3 | 仅显式 `GET ?view=A2001_AFTER_ADVICE` 提供最小只读状态；`POST` 严格新动作分支表达本次新选择；无权不泄密，旧普通请求和旧回执不作资格 |
| S3、验收 2/3 | U05、V1-D02、V1-D43、V1-C21、V1-C25 | 读写共用只读资格核验：当前授权/合规/安全、原案本人、主案状态与阶段、目标与包、唯一完成链、来源身份与当前综合 Evidence 同时成立，不可核即关闭 |
| S4、验收 1/2/5 | U05、V1-D43、V1-C25、V1 技术设计 §12.3、§28.3 | 复用 `008` 唯一问题理解写者；保留原综合证据、首答、授权、回执与路线；无模型、无新授权、无任务/提醒、无新个案、不改变 `visit` |
| C1、验收 4 | V1-C27、V1-C28 | 精确绑定案版与两个节点修订；新动作摘要覆盖完整外层请求与意图；双窗口按既有锁序串行，至多一次生效 |
| C2、验收 4 | V1-D43、V1-C28、V1-C21 | 提交前失败整体回滚；结果未知按权威读取及同键重放核准；重放先核现时授权，失权不返回旧信息 |
| C3、验收 1/2/3/5 | FR-007、V1-C21、V1-C25、`012` 既有规格与任务 | 缺省 `GET /scene`、`A4011`、普通提交、历史、恢复、撤回与首次答题兼容，历史不得标为已继续；正常继续无模型路径；旧 `A2001` 普通重提仍失败 |
| 验收 1 正例一 | S1、S2、S4 | 正文可用且未存首答：重登、核准、明选继续，无首答挑战、模型、任务、提醒或新个案 |
| 验收 2 正例二 | S1、S2、S3 | 正文暂不可用且首答已存、回执 `201 FAILED`：不显示已阅读，旧回执不作资格，条件满足时可继续，无权不泄密 |
| 验收 3 反例 | S2、S3、C3 | 重登、浏览、旧请求、缓存、旧回执、普通重提、换人/换账号、仅状态或仅阶段、不可核历史、目标/证据/授权/安全/合规变化、缺失冲突、阶段前进均不推进 |
| 验收 4 故障与并发 | C1、C2 | 确定失败回滚、结果未知重放、异请求复用键拒绝、双窗口至多一份生效、新键旧版重读、失权不透旧信息 |
| 验收 5 兼容与追溯 | S4、C3 | 历史、恢复、撤回、普通提交与理解纠正流程保持；原判断与证据未改；原选择、首答、授权、路线、回执、版本与本次选择可追溯 |

## 2. Constitution Check

### 2.1 不变量

- **单一写入责任**：问题理解只由既有 `executeProblemFormulationHandoffPath` 调用的 `presentDigitalUseProblemFormulationInTransaction` 写入；不新增第二个问题理解写者，不在完整交接前先做节点 CAS，不重复写语义或事件。
- **原判断与历史不可覆盖**：本次明确选择只追加新选择断言；旧选择可经事件与 `supersedesId` 追溯，原综合 Evidence 及分流结论不改写；只调用同一评估器在内存中重验仍为原 `A2001` 结论，不生成或落盘新判断。不增加专业判断、模型执行、授权用途或用户动作。
- **禁止副作用**：不重发首答挑战、不新建个案、不要求重输首答、不揭示旧文字或一般建议正文、不要求真实专业正文；不新增、消费或继承模型许可，不新增模型调用、授权、任务或提醒；不覆盖现有目标、服务、干预、撤权等状态或依据。
- **只做公开操作兼容增量**：`A1000` 仍只有 `RETURN_MAIN`；不新增节点、不增加 `A1000 → A2003`、不放开任意已完成节点；普通已完成 `A2001` 的普通响应仍沿原失败合同。`080` 的真实 `SKIPPED`/`BLOCKED` 重入换 `visit` 规则不变，本路径不伪造失效或换 `visit`。
- **零结构扩张**：不新增数据库迁移、表、列、依赖或配置。若实施证明必须扩大，立即列为阻断并停止，不暗增归属或配置。

### 2.2 012 已授权 EXACT 与实际差额

以下候选生产路径已由 `012` 的 `EXACT` 授权；只登记以下最小差额：

| 路径 | 计划差额 |
|---|---|
| `packages/contracts/src/digital-use-assessment-schemas.ts` | 新增显式视图的严格可用/不可用响应 Schema；新动作以新 `action` 预分流并独立严格校验外层与内层（必填 `"v1"`、排除旧路径可选字段），不与旧通用 `response` record 用 `union`/`oneOf` 并列；不改缺省 Scene、普通响应或 `A4011` Schema |
| `apps/server/api/src/routes/digital-use-assessment.ts` | 识别大小写精确的 `view=A2001_AFTER_ADVICE`，仅该视图附禁缓存并承载最小体；`A2001` 路由按新 `action` 预分流，命中仅走独立严格新分支、失败不回退旧提交并拒绝其它节点；缺省 GET 与旧响应路径不变 |
| `apps/server/api/src/services/digital-use-assessment.ts` | 新增读写共用、无写入的精确资格与来源核验；分离授权、原主体、主案、目标、包、时效、安全、完成链、来源与当前 Evidence |
| `apps/server/api/src/services/digital-use-node-response.ts` | 约 465 起读取前提与约 710 起交接前提窄适配；在 1278–1304 预判和 638–797 execute 既有结构中接入新动作同一幂等事务、扩展摘要、锁后核验、单次语义调用、唯一 `008` 交接、成功后重核及单次 CAS/材料化/事件审计；新分支失败回滚且不调用 `recordBlockedHandoffCandidate` |
| `apps/server/api/src/services/digital-use-node-semantics.ts` | 窄适配已核准新动作调用原 `handleA2001` 选择语义，仅给 `choice: CONTINUE_DIGITAL_USE`；沿用 `recordAssessmentStatement` 的唯一同类断言追加与多条拒绝语义，保留旧断言 |
| `apps/server/api/src/openapi-spec.ts` | 在既有两个公开操作上声明严格增量及反例契约，不覆写 `012` 根合同、旧分支或 `A4011` |
| `packages/generated/openapi.json`、`packages/generated/openapi.d.ts` | 仅经 `bun run openapi:generate` 同步再生 |

只读复用、不修改：`packages/domain/src/scene-runtime-repository.ts` 的节点读取、事件/断言校验及 399 起 `casRecompleteSceneNodeState`（已有对 `COMPLETED` 按原修订更新且不换 `visit` 的路径）；`apps/server/api/src/services/digital-use-triage-evidence.ts` 的 `loadIntegratedTriageEvidence`；`@xiaoshuyin/scenes/digital-use` 的 `evaluateIntegratedTriage`；`008` 的 `presentDigitalUseProblemFormulationInTransaction`。校验与测试随候选同步：`scripts/openapi-check.mjs`（保留 `A4011` 旧比较并新增独立严格正反例）、`tests/integration/digital-use-canonical-no-model.test.ts`、`tests/integration/openapi-cases.test.ts`、`scripts/g1-case-inventory.json`。

## 3. Design

### 3.1 GET 只读视图

仅在显式查询 `view=A2001_AFTER_ADVICE`（区分大小写、字面精确）时启用；其它值（含错误大小写）按原参数校验合同拒绝，不回退到缺省 Scene。无 `view` 时请求逻辑、响应结构与字段完全沿用旧版。

有权访问该案且无系统错误时，返回 `200` 及二选一严格对象；无权（未登录、跨家庭等）先沿原 `401`/`404` 合同处理，不泄露存在性或细节。真实查询/系统故障沿原错误合同返回，不伪装成 `UNAVAILABLE`。下表只定义形状与约束，不是可执行默认值或真实记录。

可用态字段（全部必填、严格无额外字段）：

| 字段 | 形状与约束 |
|---|---|
| `status` | 字面量 `"AVAILABLE"` |
| `caseId` | UUID，等于路径案件 |
| `targetPersonId` | UUID，等于当前目标且与原绑定一致 |
| `caseVersion` | 整数 `1..PG_INTEGER_MAX`，等于当前主案版本 |
| `scenePackageVersion` | 字面量 `"v1"` |
| `a2001NodeRevision` | 整数 `0..PG_INTEGER_MAX`，等于当前 `A2001` 完成事件及投影修订（提交作 `expectedNodeRevision`） |
| `a1000NodeRevision` | 整数 `0..PG_INTEGER_MAX`，等于已返回 `A1000` 完成事件修订（提交作 `expectedAdviceRevision`） |
| `allowedChoices` | 严格单元素数组 `["CONTINUE_DIGITAL_USE"]` |

不可用态严格为 `{ "status": "UNAVAILABLE" }`，仅此一个字段。

- 键名固定为小驼峰；状态值固定大写 `AVAILABLE` / `UNAVAILABLE`；动作与选择值固定大写 `CONTINUE_AFTER_ADVICE` / `CONTINUE_DIGITAL_USE`；包版本固定小写 `"v1"`。所有字段必填，严格拒绝额外字段。
- 可用态对应 §3.3 全部条件同时成立：字段值必须来自当前主案与真实完成事件/投影，不使用默认值、占位文本或固定题版修订；`allowedChoices` 恒为唯一元素 `CONTINUE_DIGITAL_USE`。
- 同案有权但任一条件不成立、旧历史不可核或所需来源内容缺失/冲突时，只返回 `{"status":"UNAVAILABLE"}`；不区分失败原因，不允许附加原因、案件标识、版本、计数或提示。
- 两种状态及该视图错误响应均附 `Cache-Control: no-store`。响应绝不包含原首答或前文、首答挑战、一般建议正文、授权/同意明细、断言或事件标识、幂等键、旧回执或旧响应、拒绝原因。
- 严格纯读：只做读取和内存核验/评估，不写节点、版本、断言、事件、授权、幂等记录或已阅读标记。成功继续后阶段已前进，该视图必须返回 `UNAVAILABLE`，不得作为成功回执或缓存复用。
- 旧版兼容：旧端不发送该参数时仍解码原 Scene，零附加字段；显式视图使用独立最小体，不改缺省 Scene，也不进入旧端普通响应严格解码路径。

### 3.2 POST 明确新选择

沿用 `POST /api/v1/cases/{id}/scene/nodes/A2001/responses` 与原幂等键协议，但每次新选择必须使用本次独立的新键；仅同一次结果未知重试复用该键，不得复用 `A1000` 返回或 `A2001` 原选择旧键。

现有 `CompleteDigitalUseNodeRequest` 的严格外层把 `expectedScenePackageVersion` 设为可选，另有 `expectedSelectionRevision`、`expectedTargetRevision`、`expectedIntakePublicationRef` 可选字段，且 `response: z.record(z.string(), z.unknown())` 会接收任意内层对象。因此不得把新分支与旧通用 record 通过 `union`/`oneOf` 并列，否则旧分支可能吞掉或双命中。实现须先按内层新 `action` 预分流：一旦命中 `CONTINUE_AFTER_ADVICE`，只由独立严格的新分支校验外层和内层；任何失败均不落回旧提交。

新动作外层严格要求：`targetPersonId`（UUID）、`expectedCaseVersion`（整数 `1..PG_INTEGER_MAX`）、`expectedNodeRevision`（整数 `0..PG_INTEGER_MAX`，精确等于 `A2001` 完成事件及投影修订）、`expectedScenePackageVersion`（**必填**且仅 `"v1"`）、`response`（仅接受下表内层对象）。不得携带 `expectedSelectionRevision`、`expectedTargetRevision`、`expectedIntakePublicationRef` 或任何额外字段；漏包版、错版本、旧路径可选字段或额外字段均拒绝。

内层 `response`（全部必填、严格无额外字段，仅定义形状）：

| 字段 | 形状与约束 |
|---|---|
| `action` | 字面量 `"CONTINUE_AFTER_ADVICE"` |
| `choice` | 字面量 `"CONTINUE_DIGITAL_USE"` |
| `expectedAdviceRevision` | 整数 `0..PG_INTEGER_MAX`，精确等于已返回 `A1000` 完成事件修订 |

仅 `A2001` 接受该分支；未知 `action`/`choice`、缺字段、额外字段及向 `A1000` 或任何其它节点投递均不推进，未知意图不得被旧通用 `record` 接收成有效请求。旧普通 `A2001` 请求（仅 `choice: CONTINUE_DIGITAL_USE`）对已完成 `A2001` 仍返回 `409 SCENE_NODE_UNREACHABLE`，案版与理解不变；旧流程、`A4011` 严格比较与普通哈希均保留。成功仍返回原 Scene 信封，业务效果由 §3.4 在同一幂等事务完成。

错误沿用原合同区分：无权沿 `401`/`404`/原失权处理且不泄露；非法输入或错节点按原校验/拒绝合同且不写；有权调用者的版本冲突与真实系统失败如实返回，不伪成功；资格不成立或不可核不推进、不细分内部原因。提交前失败均整体回滚。

### 3.3 读写共用的精确资格与来源核验

`services/digital-use-assessment.ts` 提供无写入的共用判定，`GET` 与写入锁后复验使用同一规则；任一项不成立或不可核即失败关闭：

1. **现时授权与原案本人**：`authorizeSceneRead`、`assertBoundAssessmentCompliance`、`requireFamilyAction` 全部通过；当前授权/同意有效且无撤回，安全保护和合规无阻断。当前操作者账号、人员、家庭均已认证并与原记录及当前案件绑定一致，须为原照护者本人，不接受同家庭换人、换账号或仅角色相符。
2. **主案、阶段与目标**：原 Case 仍是该家庭当前主案，状态 `OPEN`、阶段 `ASSESSMENT`；目标绑定、场景包 `v1` 与原记录一致；返回后无活动节点、无其他活动工作或后续推进；`A2001`、`A1000` 当前投影均为 `COMPLETED` 且修订与各自完成事件一致；写入时还须与请求中的 `expectedNodeRevision`、`expectedAdviceRevision` 精确一致。
3. **原完成链与路线**：按事件身份核验，规则不依赖计数、时间顺序或“最后一条”：`A2001` 唯一完成事件匹配当前 `nodeRevision`、包、原操作主体及 `USER_WANTS_GENERAL_ADVICE → A1000`、无终点，输出指向原 `GENERAL_ADVICE` 明选断言；`A1000` 唯一完成事件匹配当前修订、包、原操作主体及 `RETURN_MAIN → terminal MAIN`，输入精确等于 `dedup(A2001.inputStatementIds ∪ A2001.outputStatementIds)`，输出为空。来源缺失、多义、冲突、主体/版本不符或仅节点状态符合均关闭。
4. **原选择、首答与当前依据可追溯**：沿原授权及既有事件/断言读取，取得原明选、原首述引用与原路由；`listSceneNodeStates`、`getSceneNodeState`、`listCurrentDigitalUseTargetStatements`、`validateSceneRefs` 等只读结果与当前主案/目标一致。写入前原 `GENERAL_ADVICE` 明选须为唯一可解析的当前同类选择，多条即由 `recordAssessmentStatement` 拒绝并在读端关闭。`recordAssessmentStatement` 现有行为是：当前同类断言唯一时追加新断言并以 `supersedesId` 指向旧断言，多条时拒绝；因此新选择可取代旧选择，旧断言仍可审计，不覆盖原综合 Evidence。追溯须能从原事件输出和断言链解析旧选择，不得把“当前最新选择”误当原来源；新写入后也不得重复要求当前选择仍为 `GENERAL_ADVICE`。
5. **当前综合 Evidence 与来源内容**：调用 `loadIntegratedTriageEvidence` 加载当前来源，调用 `@xiaoshuyin/scenes/digital-use` 的同一 `evaluateIntegratedTriage` 重算，结论须仍为 `A2001`。按断言/来源的身份、版本与内容核对当前有效依据仍对应原 `A2001` 证据输入及当前目标题位，不比较 9/10/11 一类数量；原 9/10/11 仅是样例观测。所需来源记录缺失、损坏、冲突、被新增/替换/撤回或按原授权无法解析时判定不可核并关闭；数据库或基础设施异常沿原系统错误合同返回，不伪装为资格不可用。旧回执（含 `201 FAILED`）不作资格；一般建议正文暂不可用不影响资格，也不得标为已阅读。
6. **无新增动作**：核验不产生模型调用、专业判断、授权、任务、提醒或写操作；`GET` 即使内部只读评估也不写任何持久状态。

### 3.4 写事务、单一交接与幂等

沿用现有入口预判（`digital-use-node-response.ts` 1278–1304）与 execute（638–797）结构，不先做 CAS，也不在完整交接后再补一次 CAS/语义：

1. **入口预判**：沿用现有 `shouldPrepareProblemFormulationHandoff` 预判（1278–1304），仅独立识别新动作候选，不据此授权或判定合格。原读取前提（约 465 起）与交接前提（约 710 起）只对新动作窄适配，使其能读取已完成 `A2001`/`A1000` 与原始依据；不得假设现有校验已接受 `COMPLETED`，也不得放宽普通已完成 `A2001` 请求。
2. **同一幂等事务内取锁与核验**：保持兼容原命令的 `Family → Case` 锁序，取得家庭、个案、节点及依据后执行 §3.3 全部核验。资格不成立（含写端 `UNAVAILABLE` 判定）、版本不符、不可核或真实失败时整笔回滚，不推进且不写部分状态；新分支绝不调用 `recordBlockedHandoffCandidate`、不写 `BLOCKED`，其它路径的既有行为不变。
3. **获准后单次语义**：仅对获准新动作，在交接内部调用原选择语义一次；`applySemanticForCurrentNode` / `handleA2001` 只接收 `choice: CONTINUE_DIGITAL_USE`，不接收新动作字段。新动作字段仅用于严格请求校验和幂等摘要。写入经现有 `recordAssessmentStatement` 追加带 `supersedesId` 的新断言，保留旧断言、原首答及原 Evidence。
4. **唯一问题理解写者**：由原清单路由交唯一 `presentDigitalUseProblemFormulationInTransaction` 写入问题理解及其 `PRESENTED` 状态；无第二个理解写者，也不在此处合并写 A2003 场景节点状态。
5. **交接成功后重核与单次推进**：唯一写者成功后，按既有 execute 重核锁与版本；用旧完成修订对 `A2001` 调用 `casRecompleteSceneNodeState` 仅推进一次，保持 `visit` 不变；随后由原 `materializeRoutedSceneNode` 单独落盘 A2003 场景节点进入，并仅追加一条完成事件与审计。A2003 场景节点状态与问题理解 `PRESENTED` 分开写。写入新选择后不得再次要求“当前唯一选择仍是 `GENERAL_ADVICE`”，以免自冲突。
6. **同事务结果与提交边界**：成功结果、节点/事件/审计及幂等记录沿现有幂等事务一次提交。提交前任一步失败整笔回滚，节点、修订、案版、既有完成记录、证据、授权、首答、目标/服务/干预/撤权等既有状态及依据和幂等结果均保持提交前状态。提交后的响应传输失败属于结果未知，不撤销已提交事务，详见 §5.3。
7. **摘要与重放**：普通请求继续用原哈希算法与输入，不做变更；每次新选择使用本次独立新键，仅同一结果未知请求的重试沿用该键，不得复用 `A1000` 返回或 `A2001` 原选择旧键。仅新分支以规范摘要绑定原主体/案件、完整严格外层请求（字段与必填约束见 §3.2，含必填 `"v1"`、不含旧路径可选字段）、`action`、`choice`、`expectedAdviceRevision`。命中已提交同键记录时，先复核当前认证、授权与合规，失权即拒绝且不返回旧信息；现时仍有权且主体、键、完整请求摘要一致时返回原提交结果且不再写。异请求复用同键（主体、目标、版本、修订、动作任一不符）直接拒绝、不改状态、不重释意图。不得因案件已进入 `PROBLEM_FORMULATION` 或 `A2001` 修订已变而误判合法重放失权。
8. **双窗口与旧版本**：同版本双窗口按 `Family → Case` 锁序串行，至多一笔提交成功，另一窗口不推进并按权重读最新状态；新键携带旧版本不推进并返回原版本冲突合同。固定表、默认 Scene、普通哈希、`A4011`、授权用途和模型/提醒路径均不改。

## 4. Verification

以下均为待实施后执行的验证，不代表已通过：

1. **基线停点先复现**：目标集成测试先复现正文可用且未存首答、正文暂不可用且首答已存 `201 FAILED` 两类普通停点，断言 `RETURN_MAIN` 后 `ASSESSMENT`、无活动节点、恢复 `200` 不改终点、普通重提已完成 `A2001` 返 `409 SCENE_NODE_UNREACHABLE` 且无理解、无正文不标已阅读。
2. **只读/契约与旧端兼容**：`tests/integration/openapi-cases.test.ts`、`scripts/openapi-check.mjs` 与生成检查验证缺省 Scene 零新增字段、显式视图精确字段/类型范围/大小写/`no-store`/不披露、`UNAVAILABLE` 仅单字段、未知或错误大小写视图拒绝、新动作预分流与独立严格外层/内层、漏包版/错版本/旧路径可选字段或不相干外层字段/内层额外字段/未知意图拒绝且不回退旧提交、旧 `A4011` 严格比较与普通哈希保持且旧端严格解码不变。
3. **真实 HTTP + 隔离 PG 行为**：`tests/integration/digital-use-canonical-no-model.test.ts` 覆盖两种正例与无正文、资格同时成立、来源身份与内容可用性、纯读零持久变更、原断言取代与追溯、原证据不改、单次语义/唯一写者/单次 CAS 与事件、A2003 两个状态分开、`visit` 不变、原目标/服务/干预/撤权状态不变、零模型/授权/任务/提醒/新个案与不要求真实专业正文、全量反例、权限不泄密、旧历史/恢复/撤回/首次答题与普通提交兼容、提交前回滚无 `BLOCKED`、本次独立新键及同一结果未知重试同键重放（不复用 `A1000` 返回或 `A2001` 原选择旧键）、失权重放、异请求同键、双窗口竞争与新键旧版。
4. **仓库门禁**：按序运行 `bun run openapi:generate`、`bun run openapi:check`、`bun run guard:static`、`bun run typecheck`、`bunx vitest run --allowOnly=false`、`node .specify/scripts/validate-governance.mjs`、`node .specify/scripts/validate-change-governance.mjs`、`bun run verify-all`，并复核 `scripts/g1-case-inventory.json`。真实 HTTP/PG 定向用例须实际运行，不以静态描述替代。

## 5. 退出、阻断与恢复

### 5.1 实施阻断条件

出现下列任一情况立即停止改动并登记阻断，不扩表、不扩权、不暗加配置：

- 需要新数据库迁移、新表/列、新依赖或新配置（含为测试注入故障而新增的配置）；
- 需要修改 `012` 未获 `EXACT` 的生产路径，或必须改动本计划列为只读复用的仓库/证据/`008` 写者；
- 约 465 起读取前提或约 710 起交接前提无法仅对新动作窄适配，或会改变普通已完成 `A2001`、默认 GET、`A4011`、普通哈希等旧路径；
- 无法在不修改 `visit`、不伪造 `SKIPPED`/`BLOCKED` 的前提下用 `casRecompleteSceneNodeState` 对 `COMPLETED` 的单次推进；
- 无法在不调用 `recordBlockedHandoffCandidate`、不写 `BLOCKED` 的情况下让新动作失败整笔回滚；
- 证据来源身份/内容无法按原授权核验，且无法在不改变上位要求或原综合判断的前提下解决。

### 5.2 变更回滚

本增量无结构迁移。回滚只还原候选代码、生成产物及对应检查/测试即可。因原完成事件、综合证据、首答、授权和回执未被覆盖，且合法新案的问题理解始终由既有 `008` 写者落盘，已继续案件回滚后仍可按既有读取、纠正、确认和进入 `GOALS` 流程处理。

### 5.3 运行期失败与结果未知

- **提交前确定失败**：事务回滚，节点、修订、案版、完成记录、证据、授权、首答、既有目标/服务/干预/撤权状态及依据和幂等结果均不变；新分支不产生 `BLOCKED`。
- **提交后响应丢失或断线**：服务端可能已提交，客户端不得猜测失败或换新键重复提交；先按权重读权威状态，再以同键、同主体、同完整请求重放核准原结果。权威状态可显示已继续；显式 `GET ?view=A2001_AFTER_ADVICE` 此时应为 `UNAVAILABLE`，不能当作失败或成功回执。
- **重放时授权已变**：先执行现时授权/合规核验，拒绝且不返回旧响应或旧信息；合法未失权重放不得因阶段或修订已变被误拒。
