# Implementation Plan — Slice 36 家长主动退出与个案历史

**Feature** [冻结 Spec](spec.md) · **V1 Phase** 5 · **Mode B PR 1** [#401](https://github.com/pyxm1618/xiaoshuyin/pull/401)
**Spec Freeze** `d582edee71a300d8d8146103613c3da108631c05` · 原 Head `e15a19bff49927c6e10a5d78b13b9c3017008dce` · 规划核对 Main `a8eabca1ea45d141017f154db4825cc30e6a3a96`。正式阶段记录见原 PR。

## Upstream Traceability

U16、V1-C01/C03/C06/C11/C13/C18/C20/C21/C23/C24/C25/C26/C28、V1-X04/X08。产品 §§2.12–2.14、17、23–24、26 决定退出、结果和历史语义。技术 §§5、6.3–6.8、7.3、7.8、9–11、23–26、27、28.3、28.11、29–30、34、38 决定命令及运行边界。总产品需求 §§7–8、26 和总体架构 §§3.3、5、12–15 约束长期历史及独立结果。沿用 P2-AUTH-004 和 002/007/009、Phase 4、FE-003 下游合同。

## Summary

家长通过一个认证命令明确退出当前主案。同一事务重验权限和版本，留下明确决定与独立 Outcome，关闭 Case 并释放 primary，承接 081 的普通随访取消，再提交事件、审计和幂等回执。有权家长沿现有读路径回看同一 Case。首组只消费已有、有效、同案的正式结果。当前基线没有获准的正向 Outcome 读源，可实施经核实无依据时的 UNKNOWN 路径。

## Technical Baseline

- Node 26.13.0、Bun 1.4.4、TypeScript、Fastify、Zod、OpenAPI；PostgreSQL 18、现有 RLS、迁移账本、pg-boss 与现有事务签名材料。
- Vitest、真实 TCP HTTP 和隔离 PostgreSQL。`xiaoshuyin_app` 执行业务，migrator 只做迁移，管理员连接只设置核对/故障夹具和采证。使用既有 CI/G1 和合成家长、Case、计划。发布和微信环境另取实际证据。

## Constitution Check

- [x] 退出限定冻结的 `USER_WITHDREW`。现有 Action/A 节点、状态语义、Safety、数据权利及 V1 范围继续适用。
- [x] 事实来自服务端现行确定性规则。共用授权、会话、RLS、Case 乐观版本、幂等、执行和读契约。
- [x] 退出、独立 Outcome、已有历史、失败和 UNKNOWN 均能追溯。验收和真实外部前置见 [Tasks](tasks.md)。

## Design

### HTTP 和当前授权

- 新增既有技术设计中预留的 `POST /api/v1/cases/:id/close`，`operationId=closeCase`。`app.authenticate` 先于解析。严格请求仅 `{ "reason": "USER_WITHDREW" }`，必填 `If-Match: "case-vN"` 和 `Idempotency-Key`（复用 8–128 字符及 Case 精确字节表示）。由现有 `parseIfMatchCaseVersion` 解析 PostgreSQL 正整型范围，并以 `assertCaseVersionIncrementable` 保证一次版本推进。拒绝额外字段、其他理由和非法版本。Case ID 保持 002 的格式掩蔽。
- 新命令 `CASE_CLOSE` 复用 `requireFamilyAction` 和 `FAMILY_MANAGEMENT`，只认真实 Account/Person、当前 Family 及其获准的成人管理主体、完全相符的 Case 资源。沿用现有已核实成人 Compliance Profile、Family creator + membership 谓词。邀请、普通成员、监护或 Staff capability 单独成立均不授予权限。适用的隐私与 Safety 规则继续生效。用户停止服务由本人对该 Case 的管理授权裁定，通知同意只约束后续通知。
- `200` 严格最小回执 `{ caseId, status: "CLOSED", phase: "CLOSED", caseVersion, closureReason: "USER_WITHDREW", closedAt }`，ETag 为实际版本，`Cache-Control: no-store`。原主体、Outcome、私密依据和审计详情留在受保护事实。无效认证 `401`。同授权域外、不可见、无权及不合法 Case ID 统一 `404 CASE_NOT_FOUND`。既有 `422 VALIDATION_ERROR` 用于请求格式。已授权目标上的版本、当前状态、Safety、异参同键使用既有 `409` 错误。基础设施异常保持 `5xx`。定义唯一新增 OpenAPI 合同及生成差量，沿用现有 002/007/FE-003 冻结合同。

### 单一受保护事务

1. 在 `withIdentityTransaction` 的 `SELF_IDENTITY` 下复用 token 签名和 epoch 核对、`Account FOR SHARE`、Person 绑定锁。解析当前 Family 并设置 transaction-local `FAMILY_MANAGEMENT`，确认上下文后做早期授权。以 `CASE_CLOSE`、真实 account 和精确键取得 007 `acquireIdempotencySlot`。请求摘要绑定 Family、Case、期望版本及明确理由。同键异参或存储异常经当前授权和 Case 遮蔽检查后形成响应。
2. 与 002/007/Phase 4 共用 Family fence，再锁 membership、成人资料和 exact Case，按 `Account → Person → 036 slot → Family → Membership/Profile → Case → Schedule → Job` 保持顺序。共用 Case FK 竞争边界时，采用 `getCaseForUpdate` 的 `NOWAIT` 路径及 FE-003 已验证的整笔重试方式，避免持 Family 等待反向 Case 锁。每次重试从头授权，限于明确未提交的锁冲突。锁后重验 Account 状态、epoch、token `exp`、Person 绑定、Family/会员/管理权及保护事实。只执行 `OPEN` 当前 primary 的一致快照，按实际版本核对。Safety 持锁先成立就拒绝。
3. 唯一写入口 `app.commit_caregiver_case_closure` 沿用主线 057/073 的事务签名契约、协议域隔离和受保护密钥设施。绑定原始 server 认证、物理事务、操作、目标 Family/Case、actor、session epoch/截止、期望版本、请求 hash 和精确键摘要。同一事务核查实际 Case、RLS 及当前授权。复用现有根材料的轮换边界，验证材料不可用时失败。私有函数固定 search path，执行授权最小化；密钥锁冲突整笔失败或重试。083 保留既有词表与键表示约束，仅为 `CASE_CLOSE` 追加字节键及其完整结算规则。由 SQL 写关闭事实、更新 Case、触发 081、写结案事件 `CASE_CLOSED` 和最小审计。再用现有 idempotency store 填入匹配的成功回执，然后提交。按 076 拟用的验证范式，提交约束核对 Case 变更、精确事实/事件/审计/回执匹配及无应取消的普通工作存留，并最后重验业务截止。该范式无 076 部署依赖。
4. 既有 Case runtime role 持有 status、phase 及版本的历史列权限。083 同时保护 `INSERT CLOSED`、普通状态进入任一 CLOSED 字段、已结案的重新开放/转相/再任 primary、伪造 `CASE_CLOSED` 事件/审计和结案回执。保护条件绑定私有结案事实、原事务、会话截止和唯一 Case 更新。回执绑定原主体、目标、版本及请求摘要，使用受保护的精确读验证。直接更新、可设置上下文、其他 owner 的可信写入均无法替代入口。既有 Safety 和非结案迁移保持合法边界。已有历史行留存，旧案保持已有来源，旧 SQL 保持原样。
5. 同键合法重放读回原结果，经锁内当前授权后核对持久 Closure/Case 及回执一致，再在释放前执行会话截止检查，遵循 `withAuthorizedCaseRead` 的授权释放原则。首写只在确认 COMMIT 后释放。COMMIT 明确失败时整个事务可重试。COMMIT 回执丢失按真实错误处理，由同键重新授权后查证是否已提交，从历史读取原结果或执行一次。

### 持久化和 Outcome 证据

- 083 中一个受保护的追加型 `app.case_caregiver_closures`，每 Case 一条，与 Case/Family composite key 绑定。保存 `expected_case_version`、关闭后版本、`closure_reason`、独立 `outcome`、结构化退出决定依据、可核对的结果依据引用、请求主体与来源、`closed_at`、`previous_phase`。退出决定是经服务端验证的明确请求和实际主体/请求摘要，和 Closure 同事务。当前理由固定，结果枚举遵从 §6.3。RLS 强制、最小 owner 访问，runtime 无原表写入或不限范围的读取。结果与原 Case 状态字段分别记录。
- 已核对 Main 迁移、运行写/读路径和在途 076。073 `reviews.outcome_candidate`、#370 完成后保存的同名值与审阅资料均为候选。基线没有经批准且可执行的独立 Outcome owner、终局结果写入口或当前性读取合同。T3601 在实际开发和候选基线重查这一结论。已证实该精确案无获准结果、且实际查证正常时，保存 `UNKNOWN` 和无充分依据的内部 provenance。普通 Review 候选存在不改变此结论。
- 若检查发现现有正当 Outcome，按其原 owner 读取，只消费同 Family/Case、获准用途、精确 ID/版本、已发布且当前有效、未撤回或被替换的原值与最小引用。在相同事务、正确 owner 锁或其等价可证的当前性边界内确认。旧 owner 数据原样保留。已存在但受限、陈旧或查证失败时如实区分，拒绝以假 UNKNOWN 提交。真实正向源未接通前，AS-02 的正向分支为 `NOT VERIFIED`。发现真实源后先绑定并验证，再允许受该源影响的输入执行。

### 随访和历史

- #400 候选的运行接缝为 `cases_primary_switch_followups`。同一 Family scope 下旧 `is_primary=true`、非 `CLOSED`，新 `is_primary=false`。083 的单次 Case 更新触发这一已登记 Phase 4 owner 事务。它锁本案的 `SCHEDULED / REVIEW / USER_INITIATED_RETURN` schedule，再按稳定顺序锁同 `scheduleId` + `scheduleRevision` 精确绑定的 `caregiver-followup` pg-boss `created/retry/active` job。复用该触发器。最终一致性组须在 081 有效基线验证，尤其两种锁顺序、回滚、其他 Case 和历史/Safety 控制组。083 安装前检查实际 081 路径有效。#393 的事实供未来外部衔接结案。
- `active → cancelled` 证明队列状态。Main 的 `db/caregiver-followup-queue.ts` 是 producer，当前未定位会实际发出此普通随访的 consumer/provider 调用。若部署有 consumer，在最后一次实际 provider 请求前，通过其 owner 的 Dispatch Gate 用同 Case/计划/schedule revision/授权/Safety 进行当前性复核，并取证结案后没有新请求。先收到的外部尝试保留真实状态，未知保留未知。取证包括已经认领且等候、结案前已取得发送边界、授权在 Case 之外失效。现阶段该段 `NOT VERIFIED`。
- 使用已有 `listCases`、`getCase`、`getCaseReturnSummary`。列表及详情按当前权限显示原 Case 的两个 CLOSED 字段，原七字段 DTO 完整保留。回访沿 FE-003 已批准披露，闭案不会带来执行资格。用换新合法会话再次读，查无读侧写入、信息越权或旧普通任务恢复。既有更正、保留与删除由原策略处理。

## Project Structure

| 准入 | 精确路径和职责 |
|---|---|
| 036 新 EXACT | `db/migrations/083_case_caregiver_closure.sql`（事实、原子转换、保护及词表增量）、`apps/server/api/src/services/case-closure.ts`（事务与受信入口）、`apps/server/api/src/routes/case-closure.ts`（唯一 HTTP 命令）、`packages/contracts/src/case-closure-schemas.ts`（独立 DTO，供 route 与 OpenAPI 引用）。 |
| 共享 EXACT 追加 036 | `apps/server/api/src/app.ts`（注册一次）、`apps/server/api/src/authz.ts`（`CASE_CLOSE` 的真实成人 Profile 输入）、`packages/authorization/src/authorize.ts`（同一授权入口的命令和成人谓词）、`packages/domain/src/idempotency.ts`（登记 `CASE_CLOSE`）、`apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts`（冻结 wire 合同与现有生成流程）。 |
| 既有验证路径 | `specs/036-caregiver-case-closure/contracts/case-closure-api.openapi.yaml`、`scripts/openapi-check.mjs`（追加冻结合同）、`tests/db/case-caregiver-closure.test.ts`、`tests/integration/case-caregiver-closure.test.ts`、`tests/architecture/case-caregiver-closure-boundary.test.ts`、`tests/evidence/case-caregiver-closure.json`、必需的 G1 新增场景及实际实施唯一 change-binding。 |

083 在核对的 Main 所有权和 #370/393/399/400 开放 PR 实际变更中未占用，#398 只登记 082。四条新规则及七条共享增量限定上表。`cases.ts`、读 DTO、081、Safety、Review、现有队列文件及迁移 runner 保留原所有权。#399/#393/#370 与共享组合、授权、幂等和生成文件有精确重叠，由协调窗口保留各线实际差量、从最终合格基线重新生成。新文件、隔离测试与定向核查在现有门禁生效且收到开发授权后即可推进。交接时核对最新 Main、所有权和 #400 精确依赖差量。

## Verification Plan

| 冻结验收 | 定向证据与状态 |
|---|---|
| FR-001/004、AS-04 | `bunx vitest run --allowOnly=false tests/integration/case-caregiver-closure.test.ts`。真实 HTTP + runtime role，核对成人管理、跨家/读权/孩子/Staff、失效账号及双连接撤权/到期，关闭与 Safety 的两种顺序。 |
| FR-002、AS-02 | `bunx vitest run --allowOnly=false tests/db/case-caregiver-closure.test.ts`。无充分依据、存在候选、非消费来源三类有据 UNKNOWN，访问/读取/有效性错误明确阻断。已有合法结果必须保存，真实 owner 正例按上节条件验证。 |
| FR-003/005、AS-01/03/05 | 上述 db/integration 加实际 081 的 `tests/{db,integration}/case-primary-switch-followup-cancellation.test.ts`、Phase 4 Review/Safety 回归。用同案/跨案和历史对照、两连接可观察阻塞顺序、真实故障及合成队列数据。确认 COMMIT 失败和 ACK 丢失分别处理。实际普通通知末端另取证。 |
| FR-006、AS-06、SC-001/002 | `bunx vitest run --allowOnly=false tests/integration/case-caregiver-closure.test.ts tests/integration/case-return-read.test.ts tests/db/case-return-read.test.ts`，再验 002 Case 读取 DTO 与生成契约无差量。 |
| 全部 | `bunx vitest run --allowOnly=false tests/architecture/case-caregiver-closure-boundary.test.ts`、`bun run typecheck`、`bun run guard:static`、`bun run openapi:generate`、`bun run openapi:check`、`bun run verify-all` 和正式 CI。迁移 runner 测试空库、已填充升级、重复 0 new 与故障原子性。旧测试中人工构造的 CLOSED 行使用隔离库 fixture 权限，保持原负例预期和生产保护。 |

## Rollback / Recovery

失败事务整体回滚。必要时关停写入口再向前修复，历史结案、撤回后的授权及正当队列取消继续生效。081/083 按已有迁移账本受控并入。旧数据和应用版本并存，升级保留已有历史而不推导旧案结果。对断联按现有幂等边界核实并恢复。

## Complexity Exceptions

无。正式规划、有效准入、业务与发布各有实际证据。依次记录 Audit 1/Planning Freeze、PR 1 正式检查与独立有限核验、Owner 合并、实际 Main 上有效准入、另行开发授权，以及 PR 2 的独立 Audit 2。
