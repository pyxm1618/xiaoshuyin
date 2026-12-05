# D6 T002 · Safety 规则与业务输入交接

适用 V1-C25、D6-01、D6-02。D6 接受真实专业规则及其有效性来源后，现有系统入口才能判定是否进入 Safety Hold。这里记录评估这项交付所需的事实与现有责任边界。当前仓库中的默认规则提供方返回不可用。

## 接续核对结论（2026-12-05）

按 #341 直接检查两份咨询师 Word 原稿及当前 V1 Authority：原稿的严重情绪选项及 01002F→01005、01003F→01006 是可复用的确定性**分流**；手机信息安全建议是已有专业内容。它们都没有定义普通已保存文字在什么证据/确认条件下应输出 `HOLD_REQUIRED`，不能将分流自动升级为高风险判定。《V1技术设计》§27.1 明确这一高风险 Rule Asset 尚需专业 Authority，不能从“严重”标签或设备建议反推阈值。

唯一需补的必要专业判断是：**普通已保存用户陈述中，哪些明确证据条件足以要求 Safety Hold，以及未命中或必要信息为 Unknown/Declined/Conflict 时该规则如何返回。** 只要求这条真实服务当前需要的规则及其适用版本，不请求完整新风险目录、新量表或诊断标准。若 Owner 持有已批准规则，直接定位其版本/出处即可，不重复专业审查。

原稿位置：`沉迷手机_需求文档.docx` 的 Word 段落 123、311、323、1413；`手机使用合约模版.docx` 的 Word 段落 531–533。现行 Authority 为 V1-C25 / 技术 §18.2、§27.1–27.3。未自行定义任何 high-risk 规则；B03 生产接线仍不得使用合成规则。

## 谁提供什么

| 责任 | 需要的交付 | 如何用它验证当前合同 |
| --- | --- | --- |
| 负责该资产的专业治理与发布方 | 经批准的确定性 Safety Policy 和 Rule Asset、当前有效的准确版本和可核验审批及发布出处。指明适用场景、人群、证据条件和专业规则的解释范围。 | 将实际资产逐一对应到 `policyRef`、`policyVersion`、`ruleRef`、`ruleVersion`。发布方应指出当前版本、撤销和替代版本的权威查询来源，以便工程方复核。 |
| 业务证据来源负责人，与适用的 Consent / Compliance 责任方 | 对规则真正引用的每一类输入，指出其正常产生操作、持久化记录、Case/Family 归属、用途权限、来源与确认状态。需要产生结构化候选时，注明获准的候选来源。 | 用实际可达的记录验证该来源能合法提供规则需要的数据。对缺失、未知、拒绝、冲突或权限不足的情形，按已批准规则处理；缺乏依据时不得报告低风险或放行。 |
| Safety 工程负责人 | 将获批资产与其业务证据读取接入现有 `SafetyProductionAuthorityProvider`。普通输入在持久化后由内部调用者发起评估。 | `SafetyProductionService.enter` 的输入合同限于 actor、caseId 和 operationKey。评估方获得当前 Case 快照与受信规则身份；输出含依据引用和确定性结果。进入 HOLD 时，已有状态转换会检查 Case revision，记录不含原文的证据引用、规则版本与审计。 |

## 已有入口的界限

- V1 技术 §18.2 要求新消息先保存，再做确定性 Safety 检查。当前 Slice 3 FR-019 与 CHK099 规定原始消息保存事务的副作用范围。保留该消息的成功回执；一个消息写入动作本身不能自动产生 Assertion，或把 Case 改为 HOLD。后续业务流程只能按实际批准规则及用途取得 Evidence。
- 参与者私密文字回复依照 Slice 4 FR-028 / FR-036 单独保存。作为参与者、家长或家庭经理并不授予把这条私密文本转入 Safety 证据的用途。Digital Use 的 01002F 和 01003F 也有各自已冻结的优先分流。分流标签不能单独替代专业 Safety decision。
- V1 技术 §27.1–§27.3 规定安全输入的决策链。AI 在允许的范围内可以提交候选。只有系统消费获批确定性 decision 后，才能执行 EnterSafetyHold。解除走独立的 ResolveRisk 命令、有效 Case assignment、SAFETY_RESOLVE capability 与所需审查证据。
- Slice 9 §23 已将正常业务输入调用者排在真实规则到位之后；D6 T002 要求缺失时保持 UNAVAILABLE。现阶段无法据此选定临床阈值、风险分类、输入组合或新的用户写接口。

## 在正常业务路径取证

从获准的普通输入及真实来源开始，验证该 Case 的提交回执与来源，然后验证现有生产 Safety 服务如何消费证据。真实获批规则的正例必须命中预期 Case 版本并产生可追溯 Risk Event；相同操作重放应返回原结果。验证合法 NO_HOLD、无权/跨 Family 输入、缺失/过期/撤销资产、评估时规则变化和 Case revision 变化，检查失败时没有新 HOLD、误放行或敏感原文进入审计。现有 `tests/integration/safety-production-entry.test.ts` 能用受控输入验证服务与 PostgreSQL，真实普通来源与已发布规则的链路仍须另行验证。

依据：[V1 产品 §20 / V1-C25](../../../Docs/V1产品需求.md)、[V1 技术 §18.2 / §27](../../../Docs/V1技术设计.md)、[Slice 3 原始消息](../../003-evidence-core/spec.md)、[CHK099 副作用边界](../../003-evidence-core/checklists/requirements-quality.md)、[Slice 4 参与者私密回复](../../004-case-participant-core/spec.md)、[Slice 9 §23](../../009-safety-hold-control-foundation/spec.md)、[Slice 12 Integrated Triage](../../012-digital-use-assessment-runtime/spec.md)、[D6 T002](../tasks.md)、[生产适配器](../../../apps/server/api/src/app.ts)、[确定性评估合同](../../../packages/domain/src/safety/precheck.ts)。
