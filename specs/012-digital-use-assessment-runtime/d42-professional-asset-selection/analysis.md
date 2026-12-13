# Slice 012 · D42 版本选择 Analyze

复核基线为 Main / merge-base `48b397c614f0a3373fdb5f3a95c50e5f11393844`，首轮规格 Head `819899f0c0b06b11a182e5031bb40fa3c5bca81b`，Spec Blob `2929b952078577e1cf57a5cb9d1c440cbcf8e792`。[原 Spec Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/437#issuecomment-7641133378)

复读四份 Authority 的相关条款并核对 Main Blob。总产品 §24/25/31A `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29`，总体技术 §6/19A.2/19A.4 `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4`，V1 产品 A4001–A4012、D16/25/36/38/39/42、X01 `139cbe39153fcc5303b46a9d0f2b77e37a547030`，V1 技术 §12.6/40 `6e4f449bffb4aa776479b9ffbd82b9bf493113a2`。

| 范围 | 核对结果和落点 |
| --- | --- |
| D42-VS-01 · 验收 1、2 | 现有服务将示范版本固定为 `phone-use-contract-v1`，FAQ 从 ACTIVE 约定取模板版。模板版在计划中仅约束兼容范围。两种资产各自要求显式唯一引用，明确指派的 v1 正例与旧版不接替的反例均已落实到 T1221-V1/V2。 |
| D42-VS-02 · 验收 1、2 | 原 v1 转录 Git Blob `97a8db200013746faff64230ab7cbf5f15b41615` 与 Main 的内容模块 `deaee824c40e44e7ec7ecdedd2377e59fd446737` 可追溯。沿用精确证明端口与 `hashPayload`。T1221-V2 比对引用、证明和实际响应的负载哈希。两类资产独立失败。 |
| D42-VS-03 · 验收 3 | 当前发布复验先经 Family/Case 及原权限，再核同一 ACTIVE 合约、依赖和参与、Staff 与数据库时间。T1221-V3 保留此序并复核所选引用、负载与证明，覆盖超时、撤销、漂移和独立重试。 |
| D42-VS-04 · 验收 1、2、3 | 请求、DTO、状态码与模板合同已经足够。两个 GET 的元数据可表达独立版本。T1221-V1/V2/V3/V4 覆盖同案 ACTIVE 约定、原流程、原拒绝、零读取业务写和公开合同。 |
| Mode A | Main 的 EXACT `digital-use-phone-contract-service` 归属 012，可只在该文件补读取。路由与 app 注入已存在，Scene 现有内容可复用。生产路径按已有归属。 |
| 生产发布证据 | #350 离线准备能复核来源、候选哈希及保留的 4 示例和 15 题身份，两项 FAQ 答案暂缓。#354 已合入，范围是 017 内部精确发布和 Staff 的同事务保护。D6/T1221 仍须真实当前选择、精确字节、适用性、独立资格及批准来源、实际发布和撤回证据。 |

[当前读取和最终门禁](https://github.com/pyxm1618/xiaoshuyin/blob/48b397c614f0a3373fdb5f3a95c50e5f11393844/apps/server/api/src/services/digital-use-phone-contract.ts#L1095-L1221) · [公开 DTO](https://github.com/pyxm1618/xiaoshuyin/blob/48b397c614f0a3373fdb5f3a95c50e5f11393844/packages/contracts/src/digital-use-phone-use-contract-schemas.ts#L81-L93) · [#350](https://github.com/pyxm1618/xiaoshuyin/pull/350) · [#354](https://github.com/pyxm1618/xiaoshuyin/pull/354#issuecomment-7430802995)

四项要求、三项验收的规划覆盖全部核定，遗漏及待澄清均为零。四项实施任务均待开发授权与后续验证。真实专业发布和完整 FAQ 验收继续待原工作线证据。
