# Slice 36 · 本人主动结案历史核对计划

**V1 Phase 5** · [冻结规格](spec-withdrawal-history.md) · [单操作合同](contracts/withdrawal-history-api.openapi.yaml)

## Upstream Traceability

承接原 036 FR-006／AS-06。U16、U20、V1-C03/C11/C13/C14/C18/C20/C21/C23/C27、V1-X04。V1 产品 §§2.12–2.14、17、23–24、26，V1 技术 §§6.3–6.4、7.1、9–11、23、27A、28.3、28.11 及 Phase 5。四份 Authority 使用冻结规格中的精确 Blob。

## Summary

成人家长重新登录后，可凭当前会话与原案 ID 核对自己当时的主动退出。读取使用原 036 路由、既有受保护 Case 读取和一个领域投影。Mode B PR 1 只登记一个领域读取文件的精确归属。该准入通过受保护 Main 验证且取得 Owner 开发授权后，在 PR 2 开发。

## Technical Baseline

使用仓库既有 Node.js 26／TypeScript／Fastify 5、Zod 4 和 PostgreSQL 18。沿用 Bun 工具链、当前 runtime role、002 的权限与按 Family 的 RLS、083/086 的持久事件，使用现有 Vitest、隔离真库与 TCP HTTP 夹具。运行依赖、SQL 迁移、数据库 ACL、发布配置增量均为零。

## Constitution Check

- [x] 使用现有 V1 Closure 语义，无评估、Scene、Outcome、转介或动作词表的改变。
- [x] 授权、身份与来源为确定性事实，使用现行 Case/Family 用途及 RLS。
- [x] 复发、未知、拒绝与真实失败均保留原语义，验收不依赖旧键或客户端新输入。
- [x] 每组验收都有独立可复演的真实证据，开发与发布仍受原流程门禁。

## Design

### 同事务授权与释放

1. 复用 `app.authenticate` 和 `withAuthorizedCaseRead`，通过新 Bearer 验证签名、Account 状态/epoch 和精确 Account/Person 绑定。沿用 `Account → Person → Family → Membership → Case NOWAIT`，在锁内重核唯一当前 Family、合法 `FAMILY_MANAGEMENT` 和 `CASE_READ` 管理资格。Case ID 由服务校验 UUID，统一从锁定 Case 取实际 ID、Family 和版本。
2. 仅在同案为 `CLOSED/CLOSED` 且 `is_primary=false` 时读取本人资料及事件。在 callback 使用领域读取器按已锁 Person ID 对其唯一合规资料取 `FOR SHARE NOWAIT`，复用 `getComplianceProfileForCaseAuthorization` 读取已锁行并用数据库当前时钟判断 `effective_at`。要求 `ADULT`、非 minor，且 `hasKnownAgeAuthority` 核实来源。资料锁位于 Case 之后，不等待任何逆序资料锁。让共享读边界在 `55P03` 时重开整笔授权事务、最多两次尝试。耗尽时如实失败。验证资料变更、原关案和复发等锁顺序。
3. 在同一非 owner 的 `xiaoshuyin_app` 事务内只读本人事实。候选筛选见下。对 Body 严格校验，回调完成后由共享读取在锁后采样数据库释放时点；读到空结果时也经过该截止检查。复用提交后的会话截止检查。HTTP `onSend` 再核对该次成功体的已验证 session deadline，覆盖序列化及响应钩子等待。

### 来源与拒绝

- 083 守卫与 086 的持久结算将 protected `CASE_CLOSED` 事件绑定至同一提交的 Closure、Case、Family、版本、Account 和时间。沿 001 的唯一 Account 约束与 006 的正式绑定流程，从锁内当前绑定 Account 对照事件 `actor_account_id`。既有绑定流程只允许未绑定 Person 首次绑定，请求中的身份和 Family 字段没有资格含义。
- 领域包按已授权 Family、Case、Account、`CASE_CLOSED`、当前关闭版本与精确 `USER_WITHDREW` 事件元数据检索，最多取两条有效候选。零条是 404。两条是完整性错误。使用现有 RLS，不访问 private Closure、命令槽或 audit 数据。只将事件原 `occurred_at` 按与 083 回执同一 UTC 毫秒格式投影。词义、版本或来源不符都无法命中。事件缺失、复发新案、等待、暂停、失联等不从状态推断退出，也不从 `updated_at` 推断时间。无法解析的匹配事实进入脱敏完整性失败。
- `401 UNAUTHENTICATED` 用于无效认证（包含过期、登出或禁用）。无当前 Family、Family 不能唯一解析、已知成员失权、无 Case 访问、无合格成人资料，以及上述不存在或无匹配来源的情形收敛成相同 `404 CASE_NOT_FOUND`。仅在本端点映射既有明确授权拒绝，包括在 Family 看见后、设上下文前发生的明确 `FAMILY_MEMBERSHIP_REQUIRED`。查询失败、意外权限错误及完整性错误走脱敏 `500 INTERNAL_ERROR`。

### HTTP 和合同

`GET /api/v1/cases/{id}/closure`，`getCaregiverCaseClosure`。Bearer 加一个路径 Case ID，合同没有 query、body、版本或命令键参数。200 为严格 `{caseId, closureReason:"USER_WITHDREW", closedAt}`，仅原退出决定和 UTC 毫秒时间，`Cache-Control: private, no-store`。没有动作、本人 ID、Outcome、来源详情、ETag 或其它业务字段。沿现有 OpenAPI 装配与生成路径更新；逐项对照原 `listCases`、`getCase`、`getCaseReturnSummary` 和 `closeCase` 的方法、参数、状态、schema 和生成类型。

### 副作用和恢复

读取只取得授权行锁。旧案复发方向沿 085，锁及读取没有业务写入、命令重放、通知、任务、调度或权限派生。异常回滚并释放锁。新操作无存储或发布状态变更，恢复使用现有应用回滚流程。

## Project Structure

| 归属 | PR 2 精确路径 |
| --- | --- |
| Mode B PR 1 新增 036 EXACT | `packages/domain/src/caregiver-withdrawal-history.ts`。按已知领域文件相对 ESM 导入惯例使用，在领域包内约束 Case 事件和本人资料读。 |
| 原 036 独占 | `apps/server/api/src/routes/case-closure.ts`，`apps/server/api/src/services/case-closure.ts`，`packages/contracts/src/case-closure-schemas.ts`。 |
| Main 已授予 036 的共享 EXACT | `apps/server/api/src/openapi-spec.ts`，`packages/generated/openapi.json`，`packages/generated/openapi.d.ts`。 |
| 验证及备案 | `scripts/openapi-check.mjs`，`scripts/g1-case-inventory.json`，实施 change-binding，`tests/db/case-caregiver-closure.test.ts`，`tests/integration/case-caregiver-closure.test.ts`，`tests/integration/openapi-cases.test.ts` 和 `tests/evidence/case-caregiver-withdrawal-history.json`。 |

组合已注册的 036 路由。复用 `case-read-release.ts`、Compliance 和 002，无需改入口注册、包导出或各自的归属。将共享合同和测试输入按协调窗口的落地版本合流。 [并行边界](analysis-withdrawal-history.md)

## Verification Plan

| 验收 | 命令与可观察证据 |
| --- | --- |
| AS-WH-01 | `bunx vitest run --allowOnly=false tests/integration/case-caregiver-closure.test.ts tests/db/case-caregiver-closure.test.ts`。真 TCP／真库／runtime role 通过旧 POST、退出、新登录、Case 列表与新 GET。将原事件、私有事实（仅测试管理员取证）、旧 POST 回执和新 GET 的时间逐值比较。使隔离夹具的 Case 更新时间晚于事实，并核对原 Closure 的独立 Outcome。 |
| AS-WH-02 | 同套件覆盖授权与来源分支以及失败。第二连接用真实锁和可观察等待核对过期、已先失权和 Profile 锁。检查未知不足、被拒绝和错误结果的精确状态与无泄露响应。隔离域读夹具覆盖不同发起者／其他原因／错误关闭版本或重复事件等现有正式写入口无法构造的资料。 |
| AS-WH-03 | 上述 TCP 加 `tests/integration/case-recurrence.test.ts`、`tests/integration/cases-read.test.ts`、`tests/integration/case-return-read.test.ts`。用 085 的已发布 HTTP 命令实建 B。截取 A/B 的实际业务行、Closure、事件、审计、命令槽及 schedule/job 前后值，加原四操作和生成合同的逐值校验。 |
| 全部 | `bun run openapi:generate`、`bun run openapi:check`、`bun run typecheck`、`bun run guard:static`、`bun run verify-all`、正式 G1／CI／Spec Governance 和独立 Audit 2。记录准确 Head、Base、merge-base、测试 checkout、Tree、run、attempt。 |

## Complexity Exceptions

无。当前交付为规划和有限路径准入候选，真库实施证据和生产批准各自待原门禁。
