# Slice 012 · A4002 示范与 A4011 FAQ 的版本选择

## 依据与范围

V1 Phase 2，承接 012 T1221。A4002 提供手机约定模板和四个示范，A4011 提供生效约定的执行支持及 FAQ。V1-D16、V1-D25、V1-D36、V1-D38、V1-D39、V1-D42、V1-X01 及 V1 技术设计 §§12.6、40 界定内容与批准。《总产品需求》§§24、25、31A 和《总体技术架构》§§6、19A.2、19A.4 界定现行批准与来源。Scene 身份及节点拓扑沿用 011。生产内容仍受 D6-04 的真实批准来源及精确绑定约束。[012 现有发布门禁](../spec.md#phone-use-contract-release-follow-up) · [012 T1221](../tasks.md#phone-use-contract-release-follow-up) · [011 Scene](../../011-digital-use-node-manifest-routing-foundation/spec.md) · [D6](../../phase5-d6-real-external-authority-content/spec.md)

已核 Main `48b397c614f0a3373fdb5f3a95c50e5f11393844`。现行示范以产品模板常量取内容，FAQ 以生效约定的 `source_template_version` 取内容。两者都只能从 `phone-use-contract-v1` 取专业资产。随后 `resolveCurrentPublication` 才验证已给定的资产、Scene、内容版本、来源与哈希。普通服务没有配置该专业来源。两条已有 HTTP 读取可通过 `meta.contentVersion` 表达实际资产版本。[现有读取](https://github.com/pyxm1618/xiaoshuyin/blob/48b397c614f0a3373fdb5f3a95c50e5f11393844/apps/server/api/src/services/digital-use-phone-contract.ts#L1167-L1221) · [现行响应](https://github.com/pyxm1618/xiaoshuyin/blob/48b397c614f0a3373fdb5f3a95c50e5f11393844/packages/contracts/src/digital-use-phone-use-contract-schemas.ts#L81-L93)

## 功能要求

| 要求 | 行为与可观察结果 |
| --- | --- |
| D42-VS-01 明确选择 | 按现有节点和 Case 门禁完成首读后，由服务端按资产种类、同案 Digital Use Scene 包版本及模板兼容范围取得唯一、明确指定的当前引用。引用绑定 `EXAMPLES` 或 `FAQ`、Scene `v1`、兼容模板 `phone-use-contract-v1`、独立的 `contentVersion`、`sourceBlob` 及 `contentHash`。A4002 的模板范围来自产品模板，A4011 来自本案当次可执行的 ACTIVE 约定。客户端沿原请求，服务端不从模板号推导资产版本，也不按版本排序、取首条、扫描候选或跨种类选择。每种资产可独立选定或不可用。 |
| D42-VS-02 精确负载与证明 | 用该引用取得唯一、不可变的对应资产。资产身份、Scene、模板兼容、内容版本及来源逐项匹配。按既有 `hashPayload` 重算实际将输出的资产负载（四项示范数组，或 FAQ 的 `topics` 与 `sourceText`），必须等于引用及发布证明的哈希。权威查验沿用当前 exact publication proof、专业资格与 Staff assignment，引用及内容元数据本身均不产生批准。缺失、歧义、错配、期限失效、撤下或解析超时均沿用本资产的 `409 PHONE_USE_CONTRACT_CONTENT_STALE`，响应不含专业负载。即使存在此前获准的其他版本，也不自动回退。历史 v1 资产只有获明确指定、匹配及当前批准才可读取。 |
| D42-VS-03 最终复验 | 保留原 Family/Case 锁、Case/授权/Safety/Compliance、当前问题梳理、Scene/节点和 Staff 复核。FAQ 含原有依赖、孩子参与及同一 ACTIVE 约定 ID/来源模板复核。最终发布复验所选引用仍唯一且逐项相同，并在既有锁与有界查验内重验同一精确引用的发布证明及数据库时间。引用、证明、资格或可返回负载发生漂移时，本请求拒绝，允许独立后续请求从首读重新判断。既有 Case、节点或约定拒绝沿用原错误。最终门禁和事务成功后才返回准确版本的原 DTO。 |
| D42-VS-04 原流程与响应 | 保留 A4001 理解题、A4002 模板的 `phone-use-contract-v1`、现有条款及双方确认/更新、A4011 执行和 A4012 主流程。示范仍为四项，FAQ 保留正式题目身份及现行响应结构。成功响应的 `meta.contentVersion` 与 `sourceBlob` 表示选中资产，`approved` 保持现字段语义。FAQ 的 `contract` 仍指向本案同一生效约定。既有访问权限、HTTP 输入、状态码与字段结构保持，读取业务写入为零。 |

## 验收

1. **资产版本独立。** 在隔离 PostgreSQL 上用普通应用角色、获准的合成家庭会话与真实 HTTP 门禁走到 A4002 和 A4011。用互不相同的中性合成资产版本与精确证明，验证两个 200 的内容、版本、来源和重算哈希各自正确。由双方确认的同案生效约定仍使用 `phone-use-contract-v1`；模板读取及约定内容/状态保留，读取前后业务状态一致。
2. **指派和批准独立失败。** 两种资产均覆盖无明确引用、多个当前引用、错误种类/Scene/模板兼容、找不到版本、来源漂移、引用/证明哈希错配及实际负载变动。无当前资格/批准、未发布、失效或撤下时走相同内容失败合同。反例同时提供可加载的旧版与合成有效旧版证明，验证不会改读旧版，另一类资产仍能按自己的有效绑定读取。普通未配置服务继续拒绝专业资产并可按原门禁读取模板。
3. **最终门禁竞争。** 在首读和最终复验之间撤下引用、引入多个当前引用或改指另一有效版本，或让同一引用的证明变更/撤下、资格或 Staff assignment 失效。两个入口均不得返回负载；查验超时后独立合法请求可继续处理。保留现有 Case/Safety 授权回归，验证未获初始授权时不查专业资产，FAQ 的 ACTIVE 约定中途变化仍走原过期拒绝。后续独立请求只有通过当次全部门禁才可取得内容。

## 当前准入与发布依赖

本次 Mode A 只冻结版本选择及既有门禁复验的技术规格。Main 的 EXACT `digital-use-phone-contract-service` 与 SHARED `digital-use-scene-package` 授权 012 使用现有服务及内容文件，合成验证可沿现有 `tests/integration/digital-use-runtime-hardening.test.ts`。真实生产接线须有每种资产可核验的当前精确引用、对应字节及 Scene/模板适用证据、现行独立资格和批准来源及实际发布。#354 已合入的 017 内部使用守卫需要精确 Knowledge version/revision/evidence 映射，只保护内部发布与 Staff。实际接线及撤回保证沿 D6/017 的原门禁。[现行归属](../../../.specify/implementation-ownership.json) · [#354 内部守卫](https://github.com/pyxm1618/xiaoshuyin/pull/354)

[#350 的 v2 草稿](https://github.com/pyxm1618/xiaoshuyin/pull/350) 仍为 `PREPARED_NOT_REGISTERED`，两项 FAQ 答案仍待处理。本轮只用中性合成资产验证机制。草稿注册、专业内容处理、真实批准/来源接入、实际发布及完整 FAQ 验收沿原工作线，T1221 的真实发布状态仍待证据。
