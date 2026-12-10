# Implementation Plan — Slice 37 从已结案历史发起关联新一轮

**冻结规格** [Spec](spec.md)，Blob `bd893d61b64bb0fd866c9dab5a3029862da6de82`。**V1 Phase** 5。**Mode B PR 1** [#404](https://github.com/pyxm1618/xiaoshuyin/pull/404)。技术核对基线 Main `f9c73d0ca3b63e39fbff758cb38b57c75ad772d5`，Tree `c615cff79605c5332aedf658f54e7eb02b8186d6`。推送前补查 Main `f2e7a02137fd683cdef8357abff0ee7b236d8f50` 的 081 差量。

## Upstream Traceability

- 《总产品需求》§§7–8、26 和《总体技术架构》Common Core、长期档案及 V1 边界约束服务持续和历史留存。
- 《V1产品需求》§§2.1、2.13–2.14、23–24 中的 U05/U20、V1-C01/C02/C13/C14/C20/C21/C23/C24/C25/C27/C28 决定关联新案、真实历史和显式主线切换。
- 《V1技术设计》§§5、6.4、6.6–6.7、7.8、8.1/8.5–8.6、9–11、23、27、28.3/28.11、29.4、34、38 决定单入口、事务、当前授权、证据及顺序。

## Summary

先完成公开命令合同和可独立跑的现有路径回归。再用 036 产生的真实 Closure 验证旧案，原子创建同家庭的新案和一条受保护关联。Family 已有未结主案时保存为候选。家长经现有 007 确认切换后才能在候选案上提交正式首述和进入评估。没有未结主案时，新案成为主案，后续操作仍分别由原入口确认。

## Technical Baseline

Node 26.13.0、Bun 1.4.4、TypeScript、Fastify、Zod、OpenAPI、PostgreSQL 18 及现有 RLS、迁移与签名设施。Vitest 用独立测试库、真实 TCP HTTP、非表 owner 的 `xiaoshuyin_app` 运行角色和合成家庭。测试管理连接只用于建夹具、设置并发屏障、注入故障和采证。

## Constitution Check

- [x] 冻结的 V1 行为、栈、Scene 和 A/010xx 路径完整。
- [x] 权限、Privacy、Consent、Compliance、Safety 和来源有效性仍由确定性业务规则核对。
- [x] 保留旧 Closure、Outcome、版本和业务历史。新案从自己的首述及当前许可开始。
- [x] 家庭并发、重放、失败、未知和资料清除均有可观察的验收路径。[Checklist](checklist.md) · [Tasks](tasks.md)

## Design

### 一个公开命令

- `POST /api/v1/cases/:id/recurrences`，`operationId=createCaseRecurrence`。`id` 是历史源案，复用 002 的 UUID 掩蔽与统一大小写。认证先于解析。严格请求只含 `{ "intent": "CREATE_RECURRENCE" }`，并要求 `If-Match: "case-vN"` 和既有 8–128 字符的 `Idempotency-Key`。可从原详情的 `version` 形成 `If-Match`。只核对旧案版本，创建从版本 1 起步。
- 首次成功与获准重放均返回 `201`。严格回执为 `{sourceCaseId, caseId, caseVersionAtCreation: 1, primaryAtCreation}`。两个 ID 是实际提交的关联，`primaryAtCreation` 记录建案时的主线归属。想确认当前主线和 Case 版本时用原 `GET /api/v1/cases/:id`。回执和错误均使用 `Cache-Control: no-store`。
- 无效认证用 `401 UNAUTHENTICATED`。不可见、无权、非法 ID 及消失的关联对象统一用 `404 CASE_NOT_FOUND`。当前 Family 缺失沿同一掩蔽响应，已获会话的现有多 Family 歧义沿 `409 CURRENT_FAMILY_AMBIGUOUS`。已授权目标的合法状态不满足用 `409 CASE_PHASE_CONFLICT`，版本不符用 `409 STALE_CASE_VERSION`，同键异参用 `409 IDEMPOTENCY_PAYLOAD_MISMATCH`。请求格式、头或字段越界用 `422 VALIDATION_ERROR`。基础设施或持久回执冲突走真实 `500`；明确的依赖不可用走现行 `503 DEPENDENCY_UNAVAILABLE`。公开错误仅放稳定代码及中性文案。沿家长 Review 路由已用的局部错误处理映射非法、空 JSON 等解析失败，保留全局错误处理。[冻结合同](contracts/case-recurrence-api.openapi.yaml)

### 当前性和主线决策

1. 在同一现有 `withIdentityTransaction` / `setFamilyContext` 事务中验 Bearer 签名、Account 状态与 epoch，对 Account 和实际绑定 Person 持共享锁，再解析当前 Family。进入现行 `FAMILY_MANAGEMENT` 后用 `requireFamilyAction` 做早期拒绝。新增精确源案动作 `CASE_CREATE_RECURRENCE`，沿用授权 owner 的成人 Family creator + 当前 membership + 同 Family/Case 资源边。成人 Profile 必须为当前有有效来源的 `ADULT`，复用 compliance 的 `hasKnownAgeAuthority`。源案读取及重放结果读取继续要求 `CASE_READ`。
2. 用已有 `caseIdempotencyKeyBytes`、`hashPayload` 与 `acquireIdempotencySlot`。作用域为真实账号、`CASE_CREATE_RECURRENCE` 与精确字节键。摘要绑定服务端确认的当前 Family、规范化源案 UUID、源案期望版本和明确 intent。保留现有槽位机制。持锁后核实权限和源案可见性，再释放异参冲突或重放。当前权限同时约束旧案和新案；槽位或响应内容从来不是业务来源。
3. 每次沿 `Account → Person → 幂等槽 → Family → membership/成人 Profile → Case → Closure/关联`。复用 `lockFamilyForPrimaryDecision` 和当前 Family 重读；用现有 `getComplianceProfileForUpdate` 锁定成人资料，再按 Case ID 顺序用 `getCaseForUpdate(NOWAIT)` 锁定源案及重放结果案。锁后重验会话期限、目标 Family、管理权、源案当前版本与 `CLOSED/CLOSED`。有反向 FK/Case 锁竞争时整笔回滚再限次重试，仅重试明确未提交的锁冲突。首次写入与回执释放前用真实数据库时钟验会话和适用事实期限；提交落地后还要在发出响应前核对到期。
4. 首次创建在取得 Family 锁后用独立语句 `existsCurrentPrimary` 读未结主案状态，复用 002 的唯一部分索引和 `insertCase`。插入为 `OPEN/INTAKE`、版本 1、`creationMode=null`。有任何未结主案即创建候选，含现任主案处于 Safety Hold 时。记录候选本身不授予执行资格；原主案的 Safety、状态、版本、任务及随访保持原值。来源数据用 `FAMILY_MANAGEMENT` 当前授权。案源或用途受现行 Consent、Compliance、Safety 限制时阻断相关使用。复发登记只用获准的最少关系字段；儿童资料、评估许可和模型上下文在各自原入口检查。
5. 重放保持原回执。验其严格 DTO、原槽身份、源案与结果案当前可披露性、真实关联及其 CASE_CREATED 初始归属。遮蔽已失权或已删除的关联。可见数据若与持久回执矛盾则失败并留证。不同的明确请求可各自建案，分别由 Family fence 判定主线。首次写或重放在确认 COMMIT 之后才可释放结果。COMMIT 明确失败时整笔回滚；提交确认丢失返回真实错误，同键重试在重验授权后查证原提交。

### 真实结案读取和最小持久化

- 当前 Main 只有 036 的设计与 083 准入。[036 #401](https://github.com/pyxm1618/xiaoshuyin/pull/401) 的正式读取边只为原关闭回执和现有 Case GET。085 在同事务提供 037 专用窄验证。用固定 search path、参数化调用、原受保护签名设施、独立的事务协议域及最少授权，把校验绑定物理事务、会话 epoch/期限、成人管理主体、Family、Case、版本及请求摘要。只消费 083 私有事实中精确 Family、Case 与关闭后版本。由 036 owner 复核实际列、权限和语义，复发只取得真实事实匹配判定。申请附加读取时限于这一确定动作、范围及这几列。原表对 runtime 继续保持私有。
- 使用一个 FORCE RLS 的 `app.case_recurrence_links`。新案唯一，旧案可合法发生多轮。到新案和旧案的两个 `(case_id,family_id)` 复合 FK 及自关联拒绝保证同 Family。关系只保存旧案/新案、Family、源版本和重放核对必要的原请求关联。精确写入口按实际闭案事实、同事务当前性、认证 actor、已获得的槽位和新案记录校验。runtime 无裸关系表访问，精确重放验证只核对当前 Family、两案、链路及原请求。合法删除任一端时清除该条关系，另一端 Case 保留。对应回执内复制的 ID 按原资料清除 owner 的实际范围登记，正常重放在关联消失后立即停止披露。
- 复用 `insertCaseEvent` 和 `insertCaseAudit` 的 `CASE_CREATED`，事件和审计只保存原有最小字段。085 仅为既有幂等词表和表示规则增加 `CASE_CREATE_RECURRENCE` 的 bytea 形式，原词表、原事件 shape 和历史键保全。Case、关系、事件、审计及实际填满的 `201` 回执在同一事务；提交前在同事务再读受锁槽位，验证填入的原请求与结果均一致。新命令不更新任何旧 Case 或其他业务表。
- 首组真实源是 036 的 `USER_WITHDREW`。资格依据当前有效 Closure；其他获准原因的证明由各实际关闭 owner 提供。缺失、受限、失效及读故障各按真实状态处理。读到 `CLOSED`、Review 候选或历史事件均不足以证明 Closure。035、#370、084 各走原工作线。正式 083 源验证和 SQL 适配随实际 036 落地，测试夹具局限于隔离验证，按实际来源记录取证。

### 首述和评估的现有入口

- 通过已有 007 `POST /api/v1/cases/:id/switch-primary` 完成独立、明确的切换。期望现任主案 ID/version 与切换理由仍由原 007 处理。Safety Hold 和陈旧视图仍适用原门禁。
- `createCaseMessage` 的 `INITIAL_PROBLEM_STATEMENT` 经 `submission.kind=CASE_SCOPED` 提交到新案，包含新案当前 `expectedCaseVersion`，取 003 回执的 `id` 作为评估请求的 `initialStatementId`，用 `mode=INITIAL_PROBLEM_STATEMENT`、同案当前 `expectedCaseVersion` 及获准的 `targetPersonId` 调用 `startDigitalUseAssessment`。由 008/012 重新检查当前主线、Safety、Consent/Compliance、Person 目标和同案证据，成功时只推进新案进入 ASSESSMENT。候选/陈旧版本和旧案首述或凭据走原拒绝路径。已核对 `packages/domain/src/cases.ts`、`routes/messages.ts`、`services/problem-formulations.ts` 和 `routes/digital-use-assessment.ts` 的正常入口。
- 原 Case 列表、详情、回访及 W1 `START_PRIMARY` 收据保持原合同。新入口不环接旧案首述、场景、孩子参与、评估结果、方案、任务、通知或模型。

## Project Structure

| 准入 | 精确范围 |
| --- | --- |
| 037 新 EXACT | `db/migrations/085_case_recurrence.sql`（受保护证明、关系与幂等增量）、`apps/server/api/src/services/case-recurrence.ts`（受限事务和接线）、`apps/server/api/src/routes/case-recurrence.ts`（唯一 HTTP 命令）、`packages/contracts/src/case-recurrence-schemas.ts`（单操作 DTO）。 |
| 给原 EXACT 加 037 共同所有权 | `apps/server/api/src/app.ts`、`apps/server/api/src/authz.ts`、`apps/server/api/src/openapi-spec.ts`、`packages/authorization/src/authorize.ts`、`packages/domain/src/idempotency.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts`。应用及 OpenAPI 分别注册一次。 |
| 验证及规划 | [合同](contracts/case-recurrence-api.openapi.yaml)、`scripts/openapi-check.mjs`、G1 用例清单、`tests/architecture/case-recurrence-boundary.test.ts`、`tests/db/case-recurrence.test.ts`、`tests/integration/case-recurrence.test.ts`、`tests/evidence/case-recurrence.json`、实施 PR 的实际 change-binding。 |

081 已由 [#400](https://github.com/pyxm1618/xiaoshuyin/pull/400) 进入 Main `f2e7a021`，触发器作用于旧任主案被降级的更新，037 的建案保持该机制。085 与在途 082（[#402](https://github.com/pyxm1618/xiaoshuyin/pull/402)）、083（036）、084（017 [#403](https://github.com/pyxm1618/xiaoshuyin/pull/403)）按原窗口顺序。#403 与本 PR 各自追加注册项，窗口内以实际 Main 同步并保留两项。085 消费 083 结案证明。已定位的共享应用、授权和生成契约由在途 036、[#393](https://github.com/pyxm1618/xiaoshuyin/pull/393) 和 [#370](https://github.com/pyxm1618/xiaoshuyin/pull/370) 各自保留差量；现行 G1 清单和共享测试一同增量比对。公开契约和隔离核验可先进行。

## Verification Plan

| 冻结验收 | 定向证据 |
| --- | --- |
| FR-001/004，AS-04 | 实际运行角色和 HTTP，成人管理人、成员/受邀孩子/单独 Staff、跨 Family、失效/撤回会话、错版本、无 Closure、源故障。锁等待期间撤权按两个提交顺序验证，源案及结果案的回执授权分开核对。 |
| FR-002/003，AS-01/02 | 隔离 fixture 先验不变历史、候选与主案、精确关系、原有 DTO 和证据同案约束。有效 083 后从真实 CloseCase 创建旧案，用真实 037、007、003、008/012 联验；用数据库记录、HTTP 和实际锁顺序证明旧案/现任主案业务不变。 |
| FR-002/004，AS-03 | 双真实连接、同/异键、Case/关系/事件/审计/回执各边失败、明确 COMMIT 失败、提交成功但 ACK 丢失，核对实际差异及同键恢复。 |
| FR-005，AS-01/02/04 | 新案用 `CASE_SCOPED`、当前 Case 版本和新凭据进入评估。案例覆盖候选直接推进、Safety 阻断、旧案凭据和无本案依据。 |
| SC-001/002，全部 | [Tasks](tasks.md) 的精确命令，空库/已填充升级与重放 0 new、Typecheck、静态守卫、冻结/运行 OpenAPI 等价、正式 CI 与独立 Audit 2。其他 Closure 真实 owner、正式环境及生产批准按实际证据记录。 |

## Rollback / Recovery

沿现有迁移账本追加。升级零历史回填，原 Case 和合法收据保持可用；085 应用失败时事务回滚。需要停用入口时保留已提交的事实并走前向修复。同键重试核验已提交结果。删除和恢复依已有数据权利 owner 与 §34；上线前将关系与相关回执中的 ID 纳入该 owner 的实际范围。

## Complexity Exceptions

无。开发遵循 Mode B 的有效准入与 Owner 授权。真实链路、资料权利接线、环境发布证据随各自条件验证。
