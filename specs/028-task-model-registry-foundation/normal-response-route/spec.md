# Feature Specification: Slice 28 — 普通对话 Response 独立路由核对

Phase 3，原 028 增量，Specify / Clarify。仅冻结工程核对范围。基线 a0f59372ebeef2f253662607297eb49b5385cbfc。原 [Registry](../spec.md) 及 [受控首答路由](../successor-a2001-controlled-route.md) 保持原范围与版本。

## Upstream Traceability

| Authority / Blob | 本次依据 |
|---|---|
| 总产品需求 97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29 | §§21、28、31A，模型可替换，不能替代专业审批 |
| V1产品需求 139cbe39153fcc5303b46a9d0f2b77e37a547030 | V1-C20/C21/C24/C25/C27/C28/C39/C41、V1-X11/X14，权限、数据用途、审核、如实失败 |
| 总体技术架构 f2e1589e3f87d1970f5ce342887fc7d3bf95dee4 | §§8.1–8.3、9、11，版本化显式映射及任务评测 |
| V1技术设计 6e4f449bffb4aa776479b9ffbd82b9bf493113a2 | §§14A.4–5、15、18–20、32.13、40 及普通低风险回合预算表，任务、预算、输出和用途分离 |

## Scope

### In Scope

在既有 028 内核对普通低风险 DIALOGUE 的回复生成任务是否具备独立、精确、当前的路由证据。按 [#264](https://github.com/pyxm1618/xiaoshuyin/issues/264) 暂定答案，仅验证工程配对 `generate_response` 与 `consultation_normal`，不确立面向真实家庭的处理许可。可独立交付的是任务、证据与用途的一致性核对，以及缺少依据时的受保护拒绝。合成成功只在内部比较层可见。

### Out of Scope

不选择、登记或调用实际模型，不提交新的真实证据、批准、授权、凭据、预算值或模型标识。不触发外发，不处理个人数据。不做 Decision 分类、Prompt 编写、正文读取、RAG、工具、队列、回答释放、公开接口或新工作流。不变更原 028 三项 EXACT 之外的生产归属。

## Requirements

- **FR-NR-01** [UPSTREAM: V1-C24/C27 §§15、18、19] 必须显式核对受信任务的任务名、角色、任务所有者版本、Prompt 版本、策略版本、预期路由版本与该次允许用途。仅支持上述回复生成配对。仅有 DIALOGUE、通用 FAMILY_MANAGEMENT、角色、模型名或调用方自报用途均不足。非普通、未判定风险或 Decision 专用任务不能通过本核对。任务来源及低风险判定由现有上游负责，本组不得生成这些事实。
- **FR-NR-02** [UPSTREAM: V1-C21/C24/C27 V1-X11 §§14A、19–20] 继承原 ModelRoute 完整校验与规范版本重算。独立核对具体任务、任务及 Prompt 版本、策略与实际 Eval 适用范围，必须与精确路由、供应商、模型及不可变修订、地域、能力、条款、价格和使用政策一一对应。通用评测通过标志、同角色另一任务、不同版本或 A2001 证据不得代替。缺失、冲突、伪造来源、过期、撤回、任一不符均拒绝。绑定变化需重新核定相应 Eval。不得改变原路由摘要或既有受控资格范围。
- **FR-NR-03** [UPSTREAM: V1-C20/C21/C25/C39/C41 §§14A、19、32.13、40] 仅允许非个人 SYNTHETIC、无外部处理的隔离比较。约束字段、地域、能力和上下文预算不得扩大。普通回合 Decision 与 Response 合计最多两次前台调用，全链最多一次可证明安全的瞬时重试，禁止为 Response 另开额度。保留时间、费用及 Token 限额校验；实际消耗仍由执行方核算。仅 NONE，备选为空，拒绝任何隐式切换。
- **FR-NR-04** [UPSTREAM: V1-C27/C28 V1-X11/X14 §§15、18–20] 内部合成比较结果仅可为 MATCH 或原拒绝语义，不能提升为公开 ELIGIBLE。公共主路由与 fallback 对普通任务仍拒绝，不能接收调用方提供的证据快照作为资格。不得把拒绝转为运行成功、Safety 许可或可释放回答。输出不含正文、完整 Prompt、凭据和真实家庭资料。

## User Scenarios & Testing

1. **AS-NR-01** 合成来源与预算齐备，精确配对仅在隔离层 MATCH。相同请求经公共解析仍拒绝，零供应商调用。改变任务名为同角色 explain_formulation、改角色、换用途或缺失任务持有人依据均拒绝。
2. **AS-NR-02** 单独改变 Prompt、策略、任务版本、路由摘要、模型修订、能力、Eval 任务归属、时效或证据来源，分别拒绝。交叉使用首答许可、普通回复许可、相同版本标签不同任务的证据均拒绝，原受控首答正反例保持。
3. **AS-NR-03** 真实家庭、未成年人、未知来源、外发、超字段、超地域、超预算、默认回退、显式备选均拒绝。核对原 API 不能仅凭角色、旧映射或直接 fallback 绕开保护。

## Key Entities

原任务绑定、精确 ModelRoute、用途约束、任务及版本专属评测依据、受控比较结果。无新数据库对象、真实供应商记录或家庭资料。

## Success Criteria

SC1 仅精确合成任务通过内部核对。SC2 所有冲突及越界样本均拒绝。SC3 普通公共资格、外发次数及原首答许可扩张均为零。

## Acceptance Evidence

以隔离、明确标识的合成夹具和原 028 真实校验器验证 AS-NR-01–03；记录可重算绑定、正反结果、零实际调用和旧路由差量。不得把本组验证当作 Xiaoshuyin 实际 Eval、模型准入、运行许可或用户回答验收。

## Clarifications and Planning Handoff

§20 的 normal_consultation 为评测分组，使用 §19 原角色名。基线 028 路由请求只含 taskRole、expectedRouteVersion、intendedUse。TASK_EVAL 仅校验 evalVersion、evaluation、passed，不能单独证明具体任务。032 合成样本为 explain_formulation，不能作为回复生成证明。029–032 的现有权限与输出门禁保持。

本次按原 028 已准入路径进行有限规划，不扩公共解析入口。若需新生产路径或真实资格，须回到对应准入。实际路由另需真实不可变版本、对应任务评测、数据与条款审核、价格及运行许可。此稿仅供准确 Blob 的 Spec Freeze 与规划二席交接，不签发 Audit 1、Planning Freeze 或生产批准。
