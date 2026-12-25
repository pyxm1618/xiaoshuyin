# 独立核查与分析（#490 / 012 T1211 Mode A）

## 1. 冻结基线

| 项目 | 精确值 |
|---|---|
| 冻结规格 Head | `18fbce2a761f1f6e5c3bd3e05d9975d5a1c2ce26` |
| 冻结规格 `spec.md` 精确 Blob | `60b84fcbe265df70eb2ff8f8c3ac54bd040b91a9` |
| 对应主线基线 | `44a45259103010a5e19d0ecc555bbf61158bdda6` |

四件规划文件的实际 Git Blob、规划冻结及合并放行签署，由负责人对实际文件取 Git 值后在 PR 单独记录；本文仅登记上述已知规格 Blob，不预填其它值或审查结论。

## 2. 独立 Audit 1 结论

**决定：PASS，无规划阻断。** 前提是按计划完成真实 HTTP + 隔离 PG 用例实证；若命中实施阻断条件则转为 BLOCKED，不扩权、不扩表。

依据：

- 冻结规格的 S1–S4、C1–C3 与五组验收均可由现有两个公开操作的兼容增量覆盖；未增加专业判断、模型执行/许可、授权、用户动作或新业务节点，不覆盖现有目标、服务、干预、撤权等状态与依据，保留 `A1000` 仅 `RETURN_MAIN` 与 `A2001 → A2003`。
- 候选生产路径均属 `012` 已获 `EXACT` 路径；问题理解写者、CAS 能力、证据加载与评估、断言取代行为均可复用现有能力，不需要新迁移、表、依赖或配置。
- 写入顺序与既有 execute 结构一致：不在完整交接前 CAS，不重复调用语义或写者；失败回滚不复用 `recordBlockedHandoffCandidate`；A2003 场景节点状态与问题理解 `PRESENTED` 明确分开。
- 原选择断言可被新选择取代但旧断言仍可审计，与原综合 Evidence 不可覆盖并不冲突；资格来源改按身份、版本与内容核对，不以 9/10/11 数量推断。
- GET 二态、UUID/整型范围、大小写、非披露、禁缓存和旧版兼容均符合主线合同；POST 以新 `action` 预分流并独立严格校验外层与内层，不与旧通用 record 用 `union`/`oneOf` 并列，必填 `"v1"`、排除旧路径可选字段，失败不回退旧提交；独立新键、旧断言取代、失权、双窗口与提交边界均形成可执行约束，未发现规格层面的未解算法冲突。

## 3. 关键事实与冲突核查

| 核查点 | 基线事实与判断 |
|---|---|
| 事务与交接顺序 | `digital-use-node-response.ts` 1278–1304 先独立预判（含 `shouldPrepareProblemFormulationHandoff`）再进入交接；638–797 execute 内部依次为写选择断言、按原清单路由、交唯一 `presentDigitalUseProblemFormulationInTransaction`，成功后重核锁与版本，再完成节点 CAS、`materializeRoutedSceneNode`、事件与审计。计划据此只调用一次原语义（仅给 `choice`），CAS 置于唯一写者成功并重核之后，禁止先 CAS 或重复写入。 |
| `COMPLETED` 前提 | 现有读取前提（约 465 起）与交接前提（约 710 起）须对新动作窄适配，不能假设校验已接受 `COMPLETED`，也不能放宽普通已完成 `A2001` 的 `409 SCENE_NODE_UNREACHABLE`。`scene-runtime-repository.ts` 399 起已具备按原修订更新 `COMPLETED` 且不换 `visit` 的 CAS 路径，不需要修改该只读依赖。 |
| 断言取代与来源 | `recordAssessmentStatement` 在当前同类断言唯一时追加新断言并以 `supersedesId` 指向旧断言，多条则拒绝。故新选择可保留旧 `GENERAL_ADVICE` 与原首答/路线的审计链，且不改写原综合 Evidence；写入后不得再执行要求当前唯一选择仍为旧选择的核验。来源须沿原授权由事件、原断言、首答引用及取代链取得，不能只看当前最新断言。 |
| Evidence 模块与数量 | `loadIntegratedTriageEvidence` 在 `apps/server/api/src/services/digital-use-triage-evidence.ts`，`evaluateIntegratedTriage` 来自 `@xiaoshuyin/scenes/digital-use`。9/10/11 仅是样例观测，不能证明来源相同；核验须比对来源身份、版本与内容，缺失/冲突/被新增替换或撤回/无法解析即关闭（基础设施故障沿原系统错误），但一般建议正文暂不可用不阻断，旧 `201 FAILED` 回执不是资格。 |
| 失败回滚与两类状态 | 新动作任何提交前失败整笔回滚；新分支不得调用 `recordBlockedHandoffCandidate` 或写 `BLOCKED`，其它路径不变。008 写者只负责问题理解及 `PRESENTED`，A2003 场景节点投影由原材料化路径另行写入，测试须分别观测。 |
| 幂等与提交边界 | 普通请求哈希与响应不变；每次新选择使用本次独立新键，仅同一结果未知重试沿该键，不得复用 `A1000` 返回或 `A2001` 原选择旧键。新分支摘要覆盖完整严格外层请求（必填 `"v1"`、不含旧路径可选字段）及实际意图。重放先核现时授权/合规，失权拒绝且不返回旧信息，合法重放不因已进入后续阶段被误拒。提交前失败与提交后响应丢失必须区分：后者是结果未知，保留已提交状态并按权重读权威状态及同键重放核准。 |
| GET 契约与旧兼容 | 显式视图以严格二态返回：可用态含 `status:"AVAILABLE"`、UUID 的 `caseId`/`targetPersonId`、`caseVersion`（整数 `1..PG_INTEGER_MAX`）、`scenePackageVersion:"v1"`、`a2001NodeRevision`/`a1000NodeRevision`（整数 `0..PG_INTEGER_MAX`，精确匹配真实完成事件及投影）、`allowedChoices:["CONTINUE_DIGITAL_USE"]`；不可用态仅 `{"status":"UNAVAILABLE"}`。字段大小写固定、严格无额外字段、带 `no-store`、不披露任何理由或旧内容，不使用 0 版本、占位文本或固定题版修订；未知/错大小写视图拒绝，缺省 GET 完全保留旧响应，成功继续后该视图为 `UNAVAILABLE`。 |
| POST 严格内外层与预分流 | 主线 `CompleteDigitalUseNodeRequest` 外层 `expectedScenePackageVersion` 可选，另有 `expectedSelectionRevision`、`expectedTargetRevision`、`expectedIntakePublicationRef` 可选字段，且 `response: z.record(z.string(), z.unknown())` 会接收任意内层对象；不能把新分支与旧通用 record 用 `union`/`oneOf` 并列，否则可能吞掉或双命中。实现须按内层新 `action` 预分流，命中后独立严格校验外层（`targetPersonId` UUID、`expectedCaseVersion` 为 `1..PG_INTEGER_MAX`、`expectedNodeRevision` 为 `0..PG_INTEGER_MAX`、必填 `"v1"`、`response`，拒绝旧路径可选及额外字段）和内层 `response`（`action:"CONTINUE_AFTER_ADVICE"`、`choice:"CONTINUE_DIGITAL_USE"`、`expectedAdviceRevision` 为 `0..PG_INTEGER_MAX`）；校验失败不落回旧提交，未知意图不推进，旧流程、`A4011` 严格比较和普通哈希保留。 |

结论：无未解规格冲突；POST 新分支与旧宽松 record 的潜在吞并/双命中冲突已通过按新 `action` 预分流与独立严格外层/内层校验避免；顺序、自冲突、计数推断和错误路径复用风险均由上述约束覆盖。

## 4. 待用例实证事项

以下均尚未实施或执行，不得视为已通过：

| 编号 | 待实证内容 | 对应任务 |
|---|---|---|
| E-01 | 两类普通停点及普通已完成 `A2001` 重提 `409 SCENE_NODE_UNREACHABLE`、恢复 200 不改终点、无正文不标已读先复现 | `T1211-R1` |
| E-02 | 窄适配不改变旧路径；`recordAssessmentStatement` 取代/多条拒绝、原断言与 Evidence 不变、来源身份与内容可用性判定（含 9/10/11 非计数规则） | `T1211-R2`、`T1211-R4`、`T1211-R5`、`T1211-R9`、`T1211-R10` |
| E-03 | GET 字段类型/UUID/范围/大小写/纯读零变更/`no-store`/不披露；POST 预分流与严格外层/内层、必填 `"v1"`、漏包版/错版本/旧可选字段或额外字段/未知意图拒绝且不回退旧提交；缺省 GET、旧 `A4011` 严格比较、普通哈希、旧端严格解码与生成描述一致 | `T1211-R3`、`T1211-R7`、`T1211-R8`、`T1211-R10` |
| E-04 | 唯一事务顺序：单次语义仅给 choice、唯一写者、成功后重核、单次 A2001 CAS、A2003 两状态分开、单次事件审计、`visit` 不变 | `T1211-R6`、`T1211-R9` |
| E-05 | 提交前失败回滚且无 `BLOCKED`；本次独立新键及同一结果未知重试同键（不复用 `A1000` 返回或 `A2001` 原选择旧键）；异请求同键拒绝；失权重放拒绝；双窗口仅一份生效；新键旧版重读；有权/无权错误边界 | `T1211-R11` |
| E-06 | 全量门禁、真实 HTTP/隔离 PG 定向与全量套件、治理脚本及用例清单登记 | `T1211-R12` |

## 5. 规格覆盖核对

| 规格项 | `plan.md` | `checklist.md` | `tasks.md` |
|---|---|---|---|
| S1 | §1、§3.1、§3.3 | B、E、V-01/V-02/V-06 | R1、R9、R10 |
| S2 | §1、§3.1、§3.2、§3.4 | G、T、V-01–V-03 | R3、R4、R6–R10 |
| S3 | §1、§3.3、§3.4 | E、T、V-02/V-03 | R2、R4–R6、R9–R11 |
| S4 | §1、§2.1、§3.4 | B、E、T、V-01/V-05 | R5、R6、R9、R11 |
| C1 | §1、§3.2、§3.4 | G、T、V-04 | R3、R6、R11 |
| C2 | §1、§3.4、§5.3 | T、V-04 | R6、R11 |
| C3 | §1、§2、§3.1、§5.2 | B、G、E、V-03/V-05/V-07/V-08 | R1、R3–R5、R7–R10、R12 |
| 验收 1–5 | §1、§4 | V-01–V-05 | R1、R8–R12 |

## 6. 剩余风险与限制

- 本次仅做规划与独立核对，未执行代码或测试；所有实现细节须由真实用例确认。
- 主线 `CompleteDigitalUseNodeRequest` 的旧宽松 `response: z.record(z.string(), z.unknown())` 与可选外层字段可能吞掉或双命中新动作；须由用例证明按新 `action` 预分流、独立严格外层/内层校验、失败不回退旧提交，且旧流程、`A4011` 严格比较和普通哈希零回归。
- GET/POST 必须使用真实 UUID、`1..PG_INTEGER_MAX` 的 `caseVersion`/`expectedCaseVersion`、`0..PG_INTEGER_MAX` 的节点修订/`expectedNodeRevision`/`expectedAdviceRevision`，并与真实完成事件精确比对；测试不得用 0 案版、占位文本或固定题版修订冒充真实值。新选择必须使用本次独立新键，仅同一次结果未知重试复用，不能复用 `A1000` 返回或 `A2001` 原选择旧键。
- 约 465 起读取前提、约 710 起交接前提及 638–797 execute 的窄适配风险最高；若不能限定在新动作且保持旧路径行为，应停止并报阻断。
- 来源身份/内容匹配与故障注入若无法用现有测试能力和事务边界完成，不得新增配置或依赖，应转阻断。
- 客户端须识别成功继续后显式视图转为 `UNAVAILABLE`，不得缓存旧 `AVAILABLE` 或将其当失败；恢复应依赖按权重读权威状态与同键同主体同请求重放。
