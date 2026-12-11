# Implementation Plan: Slice 38 — 本人删除申请与回执找回

**Feature** [冻结规格](spec.md) · Phase 5 · Mode B PR 1 · 2026-12-12

## Upstream Traceability

规格 Blob `292a6893fe35189f49243d73aeb80cf9bc05bd76`，读取基线 `0936da22c0b6a08b42bef76d7ac9b20ae168c1b3`。四份 Authority 见规格的精确 Blob。U18、V1-C20/C21/C27/C28/C29/C31/C33/C34/C35、V1-X13，产品 §§17–18、22–23，技术 §§8.5、9–10、28.1/28.9–28.11、34.2–35 和 Phase 5。V1-X13 的清除与恢复由后续项交付。

## Summary

本人从合法同案已保存的本人原消息提交删除申请。另开会话后从本人入口浏览回执并精确重读。首组只记录真实待核范围 `PENDING`，收件、业务审计和幂等回执同一事务提交。

## Technical Baseline

沿现有 Node / TypeScript / Bun、Fastify、Zod 4.2+、pg、Drizzle、PostgreSQL 18、OpenAPI 和 Vitest。复用认证、统一 `authorize()`、RLS 上下文、迁移 runner 及普通非 owner、NOBYPASSRLS 运行角色。沿现有部署拓扑。

## Constitution Check

- [x] 首组忠实投影 U18，保存 A/010xx 原流程、V1 技术栈与范围。
- [x] 业务授权、RLS、当前身份、年龄、用途、同案来源、Consent 和 Safety 边界清楚。
- [x] 来源及当前状态可回溯。并发、未知和失败有确定结果。
- [x] AS1–5 均规定可执行验证。开发授权另记。

## Design

### Existing Contracts Reused

- 001 普通认证、Session epoch、Account↔Person 和 `GET /api/v1/me`；010 的现行有效 Profile 与 `hasKnownAgeAuthority`；002 的 `CASE_READ`；003 的 `getDialogueMessageReceipt` 在 domain 内复用，只核对精确本人消息的元数据。
- #399 已入主线 `5d1b8eb542f535e03aa8a4579d124c4503fa505b`。实际收到的 `201 persisted:true` 返回 `message_id`；同一回执的 run 可以为 `FAILED`。只存在运行失败且未提交原消息时，无可受理来源。

### Data and Migration Impact

- `089_data_rights_request_intake.sql` 单表 `public.data_requests`。服务端给出请求 UUID、`submitted_at`，保存 Account/Person、`DELETE`、`OWN_DIALOGUE_MESSAGE`、严格核对的 Family/Case/Message 引用和 `PENDING`。无正文、额外当事人、办理人、核验时间及期限。来源引用不对原消息建立会阻碍后来合法清除的外键。部分唯一索引以 Account、Person、类型和精确范围为键，只约束同范围的 PENDING。
- `ENABLE` / `FORCE RLS`，普通运行角色仅获必要 SELECT/INSERT。选择器走 `DATA_RIGHTS_SELF_READ`，本人权利读取要求当前 Account＋Person 且无 Family 上下文；`DATA_RIGHTS_SELF_SUBMIT` 的提交与内部去重还要求精确的当前 Family、Case 和来源证明。数据库独立限定这些行与来源；每条 API 同时调用 `authorize()`。本组没有 UPDATE、DELETE 或 TRUNCATE 授权。
- 沿 `business_audit_events` 及 `idempotency_keys`，089 仅追加 `DATA_REQUEST_SUBMITTED` / `DATA_REQUEST` 及 `DATA_REQUEST_CREATE_SELF` 字节键表示和结算限制。每笔新受理通过同事务的专有审计入口写入真实 Family、Account、request UUID。专有审计禁止由普通 Family 读写；本命令的幂等快照也不能经普通用途读取或覆写。对上述现有表只新增受限的本事件、本命令规则。

### Authorization / Safety / Compliance Impact

- 事务内重检当前 Session/epoch、Account 状态、精确已绑定 Person、服务端时钟下已生效的 `ADULT` Profile、合法年龄来源及 `minor_mode=false`。沿现有 Account → Person 锁顺序；POST 依既有 Family → Membership → Profile → Case 顺序稳定事实后重验，结合相同的 NOWAIT/有限重试原则防止反向等待。在最终结算或返回前重验会话截止。读取走身份事务，按本人权限稳定身份与 Profile。
- POST 含重放都先验当前 Case 读取授权、Case RLS 及精确 Family/Case/Account/Person 的已保存消息，再访问申请或幂等槽。通过后设专用提交 purpose，089 的 RLS 继续核对同一范围。源缺失、不匹配、已失去普通 Case 访问或来源不可用都用同样的 404。原 Case 访问、Consent 与 Safety 判定保持由原 owner 管理。
- 索引与详情只授权本人已存在的申请。Safety Hold、结案、当前主案变化或后来失去普通 Case 访问，都不单独抹去仍获本人权利授权的回执。当前会话、本人绑定或成年资格失效必须阻断。服务端选择 data-rights Authorization/RLS purpose，与现有受控 Consent purpose 和 C3 Staff capability 分立。真实家庭处理和开放继续按适用审批执行。

### API / Contract Impact

共用 Bearer 认证及严格 JSON、UUID、8–128 字符幂等键。权利分支响应含错误均发 `Cache-Control: private, no-store`。下表冻结首组 wire，对象关闭附加字段，时间为 RFC3339 UTC。

| Operation | 请求和成功响应 | 错误 |
|---|---|---|
| `createDataRequest` · POST `/api/v1/data-requests` | `Idempotency-Key`，`{type:"DELETE",scope:{kind:"OWN_DIALOGUE_MESSAGE",caseId:UUID,messageId:UUID}}`。新受理 201，原键重放保留原 status；新键命中同一待核申请 200。回执均为 `{id,type,scopeKind,submittedAt,statusAtSubmission:"PENDING"}`。 | 401 会话或绑定失效；403 本人资格不足；404 `DATA_REQUEST_SCOPE_NOT_FOUND`；409 原键换合法范围或现行 Case 上下文冲突；422 格式错误；500 依赖或事务失败。 |
| `getDataRequest` · GET `/api/v1/data-requests/{id}` | 200 `{id,type,scopeKind,submittedAt,status:"PENDING"}`。只从真实持久状态投影，意外状态显式失败。 | 401、403；缺失和不可披露均用 404 `DATA_REQUEST_NOT_FOUND`；422、500。 |
| `getMe` · GET `/api/v1/me?view=DATA_REQUEST_RECEIPTS` | 原 `{account,person}` 加必有 `dataRequestReceipts`，值为 `{items:[{id,type,scopeKind,submittedAt}],nextCursor}`，`nextCursor` 为字符串或 null。按 `submittedAt DESC,id DESC` 每页 50，首次无需游标。后续可用本次下发的可选 `cursor`，只接续同一本人排序；游标按实际时间精度编码排序坐标，不按客户端传入的记录 ID 查任何其他主体。真实空态为 `items:[]` 与 `nextCursor:null`。 | 401、403、422（非法选择器、游标或按需分支的额外查询）、500。默认身份读取保持原请求和严格 MeResponse，不做权利查询。 |

索引让家长辨认并选择，排序时间相同以 UUID 将记录稳定区分。权利字段不包含 Case/Message 引用、正文、其他人或内部审计。保持 `MeResponse` 组件与默认分支，按需分支使用相同的 account/person 字段以兼容现有生成类型调用。PR2 用同源 Zod 生成 OpenAPI JSON/TypeScript；`openapi:check` 对三路的操作、认证、参数、严格请求体、状态、响应体及 headers 做精确比较。扩展 `getMe` 的机械规则只覆盖该操作，并仍比较 001 默认身份分支、组件、认证及旧 401；保留 001 历史 YAML。运行测试另核默认分支无权利查询，现有忽略的普通查询仍照常；仅保留 `view` 与 `cursor` 供此分支校验。

### AI / RAG / Eval Impact

只读 #399 已持久化的来源元数据。实施不增加模型、检索、AI provider 或评测路径。

### Async / Notification / Side-Effect Impact

当前资格及来源通过后，用 `caseIdempotencyKeyBytes`、`acquireIdempotencySlot`、`completeIdempotency` 与 canonical hash 处理键。重放还要核对真实本人受理行。新键的同范围并发使用唯一索引收敛，落败者重读已存在的 PENDING 行且没有第二次收件审计；原键改变合法范围返回冲突。提交边界保证只永久留下成套的申请、收件审计和已结算回执，失败后可合法重试。当前状态只由详情读取。全程没有 Case 或消息修改、队列、通知或清除。

## Project Structure

| Mode B 生产路径 | 精确准入 |
|---|---|
| 038 独占 | `db/migrations/089_data_rights_request_intake.sql`、`packages/domain/src/data-request-schema.ts`、`packages/domain/src/data-requests.ts`、`packages/contracts/src/data-request-schemas.ts`、`apps/server/api/src/routes/data-requests.ts`、`apps/server/api/src/services/data-requests.ts`。 |
| 与既有 owner 共享 | `apps/server/api/src/routes/me.ts` 首次登记 001、038 共同拥有。现有规则在 `apps/server/api/src/app.ts`、`apps/server/api/src/plugins/error-handler.ts`、`apps/server/api/src/openapi-spec.ts`、`packages/authorization/src/authorize.ts`、`packages/domain/src/index.ts`、`packages/domain/src/idempotency.ts`、`db/schema/index.ts`、`packages/generated/openapi.json` 与 `packages/generated/openapi.d.ts` 仅追加 038。 |
| 守卫与验证 | R6 保留 `data_requests` 禁表项。PR2 的 `scripts/guard-static.mjs` 只允许 089 的显式 `CREATE TABLE public.data_requests (` 与独占 schema 同名的 `pgTable`；db/schema 只重导出。例外锚定完整表名，不修改旧禁表匹配。扫描 db/packages/apps 时阻断同表的错路径 typed/SQL 声明；现有其它表、其它形态和目录禁则继续生效。沿 R4/035 规则约束业务 SQL 归 domain owner。只在 PR2 落守卫及回归。 |

## Verification Plan

| 验收 | 验证路径 |
|---|---|
| AS1–2、SC1–2 | 隔离 PG18 + Fastify 实际 TCP 和普通 DB 角色，执行 A2001 真实写入、POST、正常重登、按需发现两份实存回执并精确重读。验本人真实空集合、稳定分页、默认 MeResponse 及无权利查询。 |
| AS3–5 | 应用与 RLS 分别验证。普通角色兼测缺过滤条件仍按绑定及用途正确隔离。覆盖无效/过期会话、Profile、同家不同人、不同 Case、Safety Hold、结案、Case 权限撤销、最小审计、并发及注入结算失败。在只读/提交前分别改变当前 Case 读取权限，保留原申请人绑定与已存记录，验证普通 Case GET 和提交/重放同样失权，权利详情仍可读。用实际 request/audit/receipt 行与源消息、关联业务行对账。 |
| SC3 | 隔离 PG18 空库、已有状态 088→089、runner 重跑 0 new 及故障回滚。静态守卫与共享合同回归，运行 `bun run typecheck`、`bun run guard:static`、`bun run openapi:generate`、`bun run openapi:check`、`bun run verify-all`，记录精确候选的正式 CI/G1。 |

## Rollback / Recovery

增量迁移先经 runner 单事务完成再发布路由。API 版本回退保留已经提交的申请、收件审计及回执，沿现有备份规则保留真实权利记录。实际删除及独立 Ledger/恢复重放归后续工作。

## Complexity Exceptions

无。原 #426 正式验证、Owner 合并及 Main 生效和开发授权后再进入 PR2。089 及共享路径按原合并窗口和依赖序列协调。
