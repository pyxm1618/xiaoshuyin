# Slice 012 · D42 专业资产版本选择实施计划

## Upstream Traceability

V1 Phase 2，续接 [012 T1221](../tasks.md#phone-use-contract-release-follow-up) 与 [冻结规格](spec.md) 的 D42-VS-01～04。A4002 对应 V1-D16、D36、D38、D42，A4011 对应 V1-D25、D39、D42，两者沿用 V1-X01 与《V1 技术设计》§§12.6、40。[011 Scene 与节点](../../011-digital-use-node-manifest-routing-foundation/spec.md) · [012 发布门禁](../spec.md#phone-use-contract-release-follow-up) · [D6-04](../../phase5-d6-real-external-authority-content/spec.md)

## Constitution Check

沿用 TypeScript、Fastify、Zod 和 PostgreSQL RLS。生产差量限定为 `apps/server/api/src/services/digital-use-phone-contract.ts`，Main 的 EXACT `digital-use-phone-contract-service` 已授予 012。复用现有 `buildApp` 到路由的服务端来源注入及 Scene `v1` 的静态内容。验证写入现有 `tests/integration/digital-use-runtime-hardening.test.ts`，实施时按实际差量绑定 012 生产路径并刷新受影响的现有 G1 清单。产品模板、节点、数据库与公开 HTTP 合同沿用原实现。[归属](../../../.specify/implementation-ownership.json)

## Design

1. 两条读取先走现有 `readProfessionalAssetGate`。从已核的 Digital Use Scene 绑定和当前模板语境构造查询范围。示范使用产品模板 `phone-use-contract-v1`，FAQ 使用本案当次通过执行资格检查的 ACTIVE 约定的 `source_template_version`。查询范围含资产种类、Scene 包版本、兼容模板版本。沿用 `PhoneUseStaticProfessionalContentAuthority` 作为服务端注入点，补充当前引用选择和按完整引用读取资产的能力。调用边界校验返回的选择基数与字段，只有该范围内确切指定的一条当前引用才可使用。各版本均从所注入来源按确切引用读取。历史 v1 转录只在它的完整引用被明确选定并通过当前发布查验时可用。选择缺失、歧义、来源未配或读取失败时返回现有内容过期错误。
2. 校验命中的资产唯一，并逐项核对资产、Scene、模板兼容、内容版本、来源 blob 和内容哈希。先按现有响应形状构造本请求拥有的不可变负载，避免来源对象后续变化。示范校验四项并计算 `hashPayload(examples)`，FAQ 保留题目身份并计算 `hashPayload({ topics, sourceText })`。哈希覆盖响应实际发出的专业字段，含其全部文字与顺序。沿现有 `resolveCurrentPublication` 核查相同资产、Scene、独立内容版本、source blob 和哈希的精确发布证明。保留证明的 APPROVED/PUBLISHED/CURRENT、资格范围、审查及发布顺序和时间要求。引用、负载与批准任一错配均为 `409 PHONE_USE_CONTRACT_CONTENT_STALE`，另一个资产自行判定，先前有效版本不自动接替。
3. 首次解析在最终发布事务外完成。第二次读在原 Family → Case 锁内先复核授权、普通推进、问题梳理、Safety、Compliance、Scene 和节点。FAQ 继续检查依赖、孩子参与及与首读相同的 ACTIVE 约定 ID / 来源模板。然后沿用现有审查者上下文和 Staff assignment 锁。锁内重新查该范围的当前引用，要求仍为逐项相同的唯一引用；复读该精确负载、核哈希并复验同一发布证明，比较首读与复验的完整证明。每轮涉及来源的组合解析复用现有一秒上限及取消信号，锁内的选择、取件和证明共同受该上限约束。超时由现有 RLS 事务回滚，迟到结果丢弃。最终再用数据库时间核对 Staff、发布及资格的有效期。原 Case、节点或约定门禁仍先返回相应错误。事务成功后才用已校验负载与引用生成 200。`meta` 含资产的 `contentVersion`、`sourceBlob`、原语义的 `approved`，FAQ 的 `contract` 取最终校验的同一生效约定。请求失效后，独立重读取全新的当前状态。
4. 当前生产服务未接入这两个资产的实际来源。保持原模板可用和未配置来源时专业读取关闭。机制验证只注入隔离 PostgreSQL / HTTP 测试专用的中性合成字节和证明。[原稿定位与精确 v1 绑定](../../phase5-d6-real-external-authority-content/contracts/dependency-handoff-20261204.md#原稿与-d42-精确发布对象) · [#350 准备候选](../../phase5-d6-real-external-authority-content/contracts/phone-contract-publication-candidate.json) 仍为 `PREPARED_NOT_REGISTERED`，其中两项 FAQ 答案暂缓。真实接线由原工作线取得每种资产的当前精确引用与字节、Scene / 模板适用、独立资格、批准、实际发布及撤回证据。[#354](https://github.com/pyxm1618/xiaoshuyin/pull/354#issuecomment-7430802995) 所交 017 内部守卫覆盖精确内部发布与 Staff，应用前仍需同一 Knowledge version/revision/evidence 对应关系及 D6 独立来源的撤回保证。本轮沿用 012 释放门禁，范围止于版本选择机制。

## Verification Plan

| 冻结验收 | 需要观察的结果 |
| --- | --- |
| 1 · D42-VS-01、02、04 | 隔离 PostgreSQL 普通 app 角色和已认证合成家庭会话走原场景。A4002 经过 A4001，FAQ 经双方确认的 ACTIVE 约定。用两条 HTTP 实际读取核对不同版本/来源、响应负载重算哈希、四项示范和 FAQ 题目身份，另用中性 v1 资产验明确选定时可读。原模板及约定仍用 v1，读前后业务状态一致。 |
| 2 · D42-VS-01、02、04 | 两种资产逐项失败并保留旧版诱饵与另一资产成功的对照。真实 HTTP 核未配置服务的两个 409 及原门禁允许的模板 200。 |
| 3 · D42-VS-03、04 | 在确定的两次读间改变引用基数、版本、负载、证明、有效期限或 Staff，检查释放前拒绝与超时后独立恢复，同时核对现有 Case/Safety/Compliance、节点、FAQ 依赖/孩子参与及 ACTIVE 约定中途切换的原拒绝。 |
| 收敛 | 精确 RED/GREEN、合同检查、类型/静态与治理，复核实际变更路径、候选证据和正式 CI，再由独立 Audit 2 核验。 |
