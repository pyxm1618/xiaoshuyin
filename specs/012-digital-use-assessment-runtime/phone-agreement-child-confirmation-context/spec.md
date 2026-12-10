# Slice 12 手机使用约定孩子本人确认 | 规格

## 依据与适用范围

V1 Phase 2，承接已合并的 FE-012/T1225（#332）。A4010 由家长和孩子共同完成正式约定，A4012 的新版本由双方重新确认后生效。适用依据为 V1-C07、V1-D24、V1-D26、V1-D41，技术设计 §28.6、§29.3。V1-C28、C39 与 005/006 原绑定和同意规则继续界定版本、身份与授权。验收使用已绑定本人账号的合成 14–17 岁孩子。[现行产品行为](https://github.com/pyxm1618/xiaoshuyin/blob/6df6aaa0c7cf4de73a21a51e1f2fb219841d8e48/Docs/V1%E4%BA%A7%E5%93%81%E9%9C%80%E6%B1%82.md#L5406-L5425) · [版本与确认主体](https://github.com/pyxm1618/xiaoshuyin/blob/6df6aaa0c7cf4de73a21a51e1f2fb219841d8e48/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L4076-L4095) · [当前双槽读取](../spec.md#fe-012-current-phone-use-agreement-versions)

在 Main `6df6aaa0c7cf4de73a21a51e1f2fb219841d8e48`，孩子本人按已有权限能读到 `openRevision.version` 和 `openRevision.draftRevision`。它们属于约定。正式确认另外要求本案的 `Case.version`，现有两个约定读取均无此字段。`getCase`、`getCaseReturnSummary` 和 Scene/节点读取由家庭管理授权控制。本人、绑定和参与读取没有案版本。既有正向集成用例的孩子确认从家长 Scene 取得案版本，缺少孩子本人从读取到确认的合同闭环。[生成合同](https://github.com/pyxm1618/xiaoshuyin/blob/6df6aaa0c7cf4de73a21a51e1f2fb219841d8e48/packages/generated/openapi.d.ts#L3879-L3893) · [现有用例](https://github.com/pyxm1618/xiaoshuyin/blob/6df6aaa0c7cf4de73a21a51e1f2fb219841d8e48/tests/integration/digital-use-vertical-convergence.test.ts#L2531-L2550)

## 功能要求

| 要求 | 行为与可观察结果 |
| --- | --- |
| PC-01 当次版本 | 本人可在现有 `getCurrentPhoneUseContractVersions` 明确带 `include=CHILD_CONFIRMATION_CONTEXT`。只在按需请求的 200 响应增加顶层 `expectedCaseVersion: integer \| null`。数字直接取同一 Family、Case 和本次可确认 `openRevision` 的一致授权读取快照中的 `Case.version`。同一响应中的 Case ID、约定 `version` 和 `draftRevision` 共同限定这次确认。 |
| PC-02 当前可确认修订 | 只向当前孩子本人会话提供数字。沿用同案、同 Family、同本人当前 ACTIVE participation、评估目标匹配及现行 Consent/Compliance。当前 `openRevision` 为 `DRAFT` 或 `PENDING_CONFIRMATION`、`reviewState=CURRENT`、本修订尚无孩子确认，并满足现有 Case/普通 Safety、当前问题梳理、解决方案阶段和至少一项具体行动条款检查时，才提供版本。只剩生效约定、仍可读的全部待补条款、已确认、待复核或当前案阻断均返回 `null`。读取获准但非孩子确认主体也返回 `null`。沿用现有未授权、未找到和认证失败响应。 |
| PC-03 明确确认与变化 | 孩子核对本次返回的条款后，使用同一 Case、同一 `openRevision.version`，以现有 body `{expectedCaseVersion, expectedDraftRevision}` 和 `Idempotency-Key` 明确提交。既有 POST 复核版本、主体、授权、状态及激活条件。两类版本过期均重读该按需读取并由孩子重新核对确认。从重读得到替换参数时使用新键。网络结果未知时使用相同原请求和原键重试，遵循现有重放门禁。 |
| PC-04 兼容与边界 | 默认双槽读取保持原严格两键，单约定读取与现有家长签署合同各自沿用。按需响应只新增该标量且使用 `Cache-Control: private, no-store`。GET 的业务写入为零。版本投影沿用现有 012/Phone Use Contract 安全边界，家庭管理、绑定、参与、其他 Scene 及执行资格均沿原权限和状态。 |

## 验收

- 在普通合成家庭内，以家长会话创建约定、由孩子本人的单独会话读取。用例分别证实全部条款待补时获准读且按需版本为 `null`，条款补正后取得与当前案一致、与约定版本和修订清楚独立的数字。对孩子的正向签署只消费其自己的最新 HTTP 响应中的三项版本值。双方分别确认同一修订。第一方确认后仍待另一方，第二方确认后正式生效。更新约定时旧 ACTIVE 保留至双方新确认。读后无业务写入。
- 通过正常主案切换和约定修订分别制造两个版本漂移，证实既有 409、零失效确认写入、重读后的当次来源与明确再确认。参与撤回或授权失效后，原先的版本信息不产生确认资格。已有合法读权限但没有可确认修订时返回 `null`，普通读响应仍和发布合同一致。
- 核对运行时、Slice 12 OpenAPI 镜像、生成 OpenAPI JSON 和生成 TypeScript。真实微信设备与共享环境证据按原联调门禁另行记录。
