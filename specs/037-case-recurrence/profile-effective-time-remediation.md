# Slice 37 · 用数据库时钟判定家长结案与复发的成人资料是否生效

**实施范围** #415 已实现共用授权时钟修正。037 交付授权适配与真实业务回归，010 交付合规资料投影，036 核对原结案门禁。实施起点为 Main `0feb3d9c`，最终候选同步到含 #414 与 #416 的实际 Main `c0fbcd822a740cdd55e3f17531be8b3d8588f6f8`。独立 Audit 2 和最终正式 CI 仍待验收。 [Owner 开发授权](https://github.com/pyxm1618/xiaoshuyin/pull/415#issuecomment-7606248951) · [036 owner 核对](https://github.com/pyxm1618/xiaoshuyin/pull/415#issuecomment-7606365413)

## 限定规格

经当前授权的成人家长，用正常入口完成当前主案结案，并可从其真实历史开启新一轮。其成人资料已按 PostgreSQL 生效时，应用服务器时钟略落后也可正常办理。资料尚未生效时，沿原有无权响应和零业务写入的规则处理。角色、资料来源资格、家庭及 Case 范围、RLS、身份和会话、版本、Safety、历史及幂等继续遵循现行合同。

继承 [036 冻结 Spec](../036-caregiver-case-closure/spec.md) `d582edee71a300d8d8146103613c3da108631c05` 的 FR-001/004–006、AS-01/04/05、T3604，以及 [037 冻结 Spec](spec.md) `bd893d61b64bb0fd866c9dab5a3029862da6de82` 的 FR-001–005、AS-01/03/04、T3704/06。V1 产品 §§2.13–2.14、23–24，U16/U20、V1-C13/C14/C20/C21/C27/C28 与 V1 技术 §§6.4/6.6、7.1、9/9.1、28.3/28.11 决定行为。总需求和总体架构沿四份 Authority 的基线快照，原冻结工件继续适用。

## 事实和正式对照

- 在正常建家庭路径，数据库为 `ADULT / SELF_STATEMENT` 资料保存 `effective_at`。`authz.ts::readFacts` 对 `CASE_CLOSE` 和 `CASE_CREATE_RECURRENCE` 用 Node `new Date()` 与之比较，产生早于幂等预留的 `404 CASE_NOT_FOUND`。在同一数据库和认证会话下仅改变应用测试时钟，晚于资料生效的调用分别是关闭 `200`、复发 `201`。原用例 Mac 1/14，同库 Linux 14/14。该证据定位了故障及触发条件。 [开发员实测与来源](https://github.com/pyxm1618/xiaoshuyin/pull/411#issuecomment-7590567432)
- 正式对照为 Main `5eb7c00e` 的 CI 与 Spec Governance，两者已通过。`af01e1d9` 只合入 #412 的 086 路径准入和附录，该缺陷所在路径保持同一版本。下面的用例单独控制应用时钟偏差。 [Main CI](https://github.com/pyxm1618/xiaoshuyin/actions/runs/48573551842) · [Main Spec Governance](https://github.com/pyxm1618/xiaoshuyin/actions/runs/48573551849)

## 已实施的授权行为

1. 010 在 `packages/compliance/src/repository.ts` 新增 `getComplianceProfileForCaseAuthorization`，使用调用方现有 `pg.PoolClient` 事务及 RLS 上下文，按已经校验的 `personId` 单语句、参数化读取同一行 `age_band`、`minor_mode`、`verified_source` 与 `effective_at <= clock_timestamp()` 的布尔结果。数据库直接比较保持原时间精度。输入只有当前事务和主体，返回内部读取事实，缺行沿原拒绝，读取故障原样传播。既有 `getComplianceProfile`、Gate、Update 和 feature-policy facts 继续遵循各自原合同。
2. 037 在 `apps/server/api/src/authz.ts::readFacts` 仅让 `CASE_CLOSE` 和 `CASE_CREATE_RECURRENCE` 消费该事实。通过 `@xiaoshuyin/compliance` 的现有 `repository.js` 导出调用，沿用同一事务、每次原授权调用和 `authorize()`。两条命令各自沿现行成人、`minor_mode`、来源和家庭管理谓词，037 保留 `hasKnownAgeAuthority`。合法生效要求同一行的布尔为 true。其他动作继续调用既有资料投影并按原谓词判定。
3. 原流程中的授权调用时点、锁及 SQL 受保护检查继续各自重验。083、085 已在运行时使用 PostgreSQL 时钟判定同一资料边界，保留原迁移、私有写入口、角色、RLS、授权和披露映射。#412 的 086 会话到期分类属独立工作。此次为零迁移修正。

## 路径和合流

| 生产路径 | 本 PR 实施绑定 | Main 现有登记 |
| --- | --- | --- |
| `packages/compliance/src/repository.ts` | `010-compliance-feature-policy-foundation` | `compliance-package`，PREFIX SHARED 已含 010 |
| `apps/server/api/src/authz.ts` | `037-case-recurrence` | `authz-adapter`，EXACT SHARED 已含 036 和 037 |

实施共用一份 `FEATURE_IMPLEMENTATION` change binding，两个 `featureBindings` 各精确列一个已获准文件。基于 `af01e1d9` 的隔离路径标记验证通过。把资料路径单绑定 037，或在两组中重复申报该路径，治理分别按权限或重复路径拒绝。R4 隔离探针证实同一个表读取表达式在 apps 被拦，在 packages 通过静态守卫。沿此分工使用现行登记和 R4，业务结果按下列回归验收。 [原独立 A1 记录](https://github.com/pyxm1618/xiaoshuyin/pull/415#issuecomment-7590938772)
- 定向新增用例收在现有 `tests/integration/case-recurrence.test.ts`，复用正常入口和真库夹具。用既有 inventory updater 收敛 037 改动的测试文件。与实际 Main 合流后，G1 清单共 524 个文件、5814 条测试记录，保持 #414 的评估对象验证与 #416 的 086 和会话到期验证。

## 正常业务回归

| 场景 | 可判定结果 |
| --- | --- |
| R37-01 · 真实正常家庭链路 | 使用同一实际 PG18、非 owner runtime、真实 TCP 和正常认证、建家庭、建案入口。正例保留正常入口写出的 `ADULT / SELF_STATEMENT` 资料。数据库确认已生效，测试进程的 `Date` 固定在该 `effective_at` 之前，账号会话和写入期限仍有效。独立取证关闭 `200` 和真实已结案来源的复发 `201`，组合用例走 036 → 037 → 现有详情 → 新案 `CASE_SCOPED` 首述 → 自身输入的首次评估。旧案 Closure/Outcome 与历史保持同一记录，新案和关联只写一次。同键重放仍由原路径授权并返回同一回执。 |
| R37-02 · 未生效资料 | 仅在隔离夹具把该成人的 `effective_at` 明确置于数据库当前时间之后，测试进程时钟可领先该值。两个操作各自具备其他业务前置，并以实际 PostgreSQL 读取确认资料在请求时仍未生效。两条公开入口均沿同一 `404 CASE_NOT_FOUND` 遮蔽，无业务写入或成功回执。同时核对拒绝发生在授权前置，使用旧案及关联、审计、收据的精确行差异证明零持久化。 |
| R37-03 · 原业务与归属 | 验证原 036/037 测试和 Case 授权对照，保留真实成人条件、036/037 各自来源谓词、跨家庭/无权/未认证映射、写入与重放。核对 diff 的生产范围为上述两个文件，复验其他 `readFacts` 动作与原合规 getters、OpenAPI 和 083/085。 |

应用时钟偏差只作用在测试进程的 Node `Date`。真实 PostgreSQL 时钟、传输、数据库授权和定时器照常。最初用原逻辑分别观测到结案与复发返回 404，后者使用已通过真实 036 入口创建的 Closure。候选在数据库已生效、Node 时钟落后时分别得到 200 和 201。反向偏差仍各自返回 404，未进入幂等预留或受保护 SQL 调用，数据库状态等值。

## 验证与验收

- 实施基线的真实 TCP/PG 和 Case 授权测试为 68/68，含 036 的原 14 项与 037 的 18 项。类型检查、R4、OpenAPI 和 change governance 通过。#370 的三个原授权完成路径均通过真实 TCP 验证。
- 与 #416 的合成代码树完成 Linux/PG 交集 16/16，包含两条应用时钟校验、原 037 链路、086 对会话及签名期限的区分与 #414 的四条正常家长路径。086 本身按既定顺序应用。实际 Main 同步后的代码和 G1 清单与该预演树一致。
- [ ] T3704/T3706 补充验证 [REQ:U16/U20 V1-C13/C14/C20/C21/C27/C28 036-FR-001/004/005 037-FR-001–005 R37-01–03] 独立 Audit 1 和 Owner 开发授权后，先在指定基线分别记录两条命令的 RED，再按双 owner 分工实施一处数据投影和一处共享适配器修正。复核正反测试的实际运行和持久化差异，交原 036 owner 核对，后续由独立 Audit 2 审精确候选。 [VERIFY:`bunx vitest run --allowOnly=false tests/integration/case-recurrence.test.ts tests/integration/case-caregiver-closure.test.ts tests/domain/case-authorization.test.ts`，`bun run guard:static`，`bun run openapi:check`，候选正式 CI/Spec Governance，核对测试清单及目标基线差异]

同一 Mode A PR 记录 A1、Owner 授权、实现和本地验证。上面的任务继续等待最终 GitHub CI、Spec Governance 和独立 Audit 2。
