# T074 — 合法路径实证与有限建档锁序补充

## 范围与继承

本补充仍属于 **001 / Phase 1 / T074 / FR-021 / V1-C22、V1-C28**，消费《V1技术设计》§9、§29.5–29.6；不是新 Slice、第二路线图或 Consent scope 扩展。继承 #267 的正式有限 Audit 1（[记录](https://github.com/pyxm1618/xiaoshuyin/pull/267#issuecomment-7298529005)，审计 Head `88ca1f603d874504d41bf53105315173f844b91d`）及现行 `consent-revocation-serialization.md` 的未受影响范围。

执行基线：远端 Main `7523457599cdbb32123475e9e9f4eba09b58ad95`。首次 RED 的测试源码后来登记为提交 `f3e5ecb304745e4dead743cb80c8ab0ed8790f0a`，该提交未改变生产代码。初始实测是在同一生产基线及相同测试 Blob 上执行，不伪称当时已有该测试提交。

四份 Authority、001 Spec/Plan/Checklist/Tasks 和原有限锁序合同保持现行 Blob；FR-018–020、T073/T075/T076 及法律红线仍未生效。#283 是依赖拓扑，#298 是本人明确 Goal 责任，均不授予普通私密回复共享用途。

Owner 于 2026-12-04 明确选择：**批准有限补充；先独立补充 Audit 1，通过后仅修 `apps/server/api/src/routes/members.ts` 的合法建档锁序，集中在同一交付 PR。** 不以本段替代独立审核结果。

## 已观察到的根因，不使用静态猜测替代实证

原始输出位于 `tests/evidence/t074-consent-serialization/`：

| 实测 | 结果与边界 |
| --- | --- |
| `baseline-targeted.log` | Node 26.13.0 / Bun 1.4.4 / 隔离真实 PG18，13 文件、188 测试通过；不是新增用途的发布证明。 |
| `stage1-red.log`、`stage1-postgres.log` | 8 个合法组合均观察到双向 `pg_blocking_pids`，并得到 `40P01`。原生产 Consent Blob `6e686bec170080f3f473c55b5b9d9905d71016af`；初始测试 Blob `66a6871e5248c4b012da0f203db12c8bef278e63`。 |
| `revoke-only-goal-green.log` | 仅改撤回侧的未提交原型（Consent Blob `afd8ba258bb3771a1facfab8967d868ac1c514d2`），同一 8 测试通过；不代表完整修复。 |
| `revoke-only-binding-red.log` | 扩展测试 Blob `0ac543807ae6f7dfa380e25a8e2fa00ded56ff09` 证明该原型对合法首次建档新增等待环与 `40P01`；不能交付为完成。 |

业务记录全部来自已认证 API 或既有 Common Core application service：成人自己的普通 Message → StartAssessment → Present/Confirm Formulation → SAVE Goal；v1 Consent 通过真实 request/grant 取得。Consent 只作版本依赖，**不是**儿童 CASE processing coverage。可选 UNDER_14 Person 只通过现有 consent-first 建档；不进入上述 Case 的 Evidence、Assessment target 或 Participant。组合覆盖 Goal-only / Formulation 依赖、绑定 / 未绑定、两种先后顺序。

PG 服务器日志证实等待在下游传播之前已形成：Goal 持有 Family、等待 Consent；撤回持有 Consent，其 successor INSERT 的 `families` FK `FOR KEY SHARE` 等待该 Family。不是声称已证明 caregiver 的未满14岁正向 CASE baseline/profile 死锁。

仅给撤回加 Family fence 后，首次建档仍按 Consent → membership INSERT 的 Family FK 顺序；其与撤回 Family → Consent 形成新环。建档测试中的临时 trigger **只暂停实际 INSERT 的调度**，不提供授权、不替换业务结果、不更改业务记录；释放后使用真实数据库外键与业务事务。

## 精确准入与实施设计

仓库现有 Ownership 已将 `members.ts` 分配给 `001-family-identity-core`，`consents.ts` 的有限共享 Owner 包含 001。本次只绑定这两条生产路径，不改变 Ownership/Authority/任务证据注册表。

1. **撤回 `consents.ts`**：在既有 identity、当前 Family membership、RLS 之后，用既有非锁定、guardian-only 的 Family repository read 精确选择目标 id，验证实际 guardian；不得用 `getConsentRecordById/FOR UPDATE` 作 preflight。复用 `lockFamilyForPrimaryDecision`，只锁同一个 Family；锁内重读当前 Family、membership、目标 scope、guardian、完整 current chain；保留全部 stale、非 guardian、跨家庭、purpose、版本、audit、传播与回滚语义。复用现有 Family read 是为了保留 malformed historical evidence 的可撤回性，不添加新 repository 路径或公开信息。
2. **首次 UNDER_14 建档 `members.ts`**：保留身份、MEMBER_CREATE authorization、Family RLS、UNKNOWN / provenance / 缺 Consent 的既有拒绝优先级。在取得任何 Consent row lock 之前，复用同一 Family fence；锁内重新验证 MEMBER_CREATE 的当前 membership / manager authorization。之后完整复用既有 guardian、未绑定、当前 head、notice、request 有效性、证据 schema 和 consent-first 写入顺序。不得改变 PATCH、其他年龄分支、profile gate 或已存在 Consent 的 processing coverage。
3. 不改变 generic idempotency 的历史回执优先语义，不混淆历史 replay 与当前使用授权。新建档或新 Goal 命令失败不留下 receipt / Person / profile / partial chain；withdraw/current-use 的既有合同独立保留。
4. Goal SAVE/CONFIRM、Formulation、caregiver writer / catalog / exact-history 当前已有 Family fence；不重复编辑这些生产路径、不触碰其他 AI 分支。profile gate 的 Consent read 是非锁定读取。重新同意的 request/grant 当前在合法 REVOKED precondition 下读取 Consent 而不锁其行；仍须定向实测，不能以注释断言没有反向边。
5. 若实证发现必须修改另一路径，停在该最小安全点，另报精确 Owner/path 并重新准入；本补充不授权整库锁重构、迁移修改或未来能力。

## 验收与补充审核清单

补充 Audit 1 必须独立、只读、针对本补充的精确 Head/Blob；核对真实输出、业务可达性、现有权限与 RLS、有限 Ownership、两处锁序和以下验收。开发 AI 不自行签署该 Audit。

- 既有 8 项 RED → GREEN：两种胜者、绑定/未绑定、Goal-only / Formulation 依赖，观察真实等待，没有 retry 隐藏死锁；生产 app role，有限 statement / lock timeout。
- 建档先：合法建档 201；撤回等待 Family；建档提交后撤回重读真实 bound Person，200 v2，并原子更新该 profile；没有重复 Person 或 Consent。
- 撤回先：撤回 200；首次建档等待 Family，随后因旧 grant 已被 supersede 被既有 gate 拒绝；无 Person、membership、profile、audit、receipt 残留。
- current/stale、非 guardian、跨家庭、旧 purpose / malformed evidence、退出后私密回复重放、UNDER_14 CASE scope 拒绝不回归。真实重新同意 request/grant/revoke 定向回归。
- 仅精确依赖进入 NEEDS_REVIEW；原 lifecycle、历史内容、不同版本 / 同家庭无依赖对象 / 其他家庭保持；在传播阶段注入失败，确认 chain、profile、Formulation、Goal、audit、receipt 全部回滚，同 key 重试只提交一次。
- 精确候选的 canonical verify-all、6 项正式 CI、独立全新 Audit 2；继承不受影响的旧证据，不复做已证明的 creator/noncreator Family 探针。

技术交付、Task provenance registration、Production approval 分别记录。Tasks 保持未勾选，未合入时不注册完成。Legal/Compliance 的新回复派生用途、guardian CASE coverage、对应 Authority 收敛及真实平台审批仍单独 BLOCKED，不冒充专业素材缺口、不阻断其余已准入技术验证。
