# Implementation Plan: Slice 38 — 办理人接手删除申请的范围核对

**Feature** [冻结规格](spec.md) · Phase 5 · Mode B 增量准入 · 2026-12-12

## Upstream Traceability

Spec Blob `aa4860c46f51c5114649b0fe31f68fee156877ad`。Main `b15be4a5355b96bd7a6cdaafca91193ec51b2d20` 的四份 Authority 与 Spec 一致。落实 U18、V1-C20/C21/C27/C28/C31/C33/C34/C35，以及产品 §§17–18、22–23、技术 §§8.5、9、28.9–28.11、34.2–35 的已获准个案接手。原 [038 规划](../plan.md) Blob `c394f954fbdd1ee3f05269534e7886814c8fe098` 继续控制首组。V1-X13 的核定、清除和恢复由各自后续正式工作交付。

## Summary

现行 C3 给本案分派，原 `/staff/me` 提供办理人自己的合法 Case。092 从已保存的 PENDING 申请中投影最小待接手项，保护一次精确接手。本人按需读取历史发生时间，范围状态继续 PENDING。

## Technical Baseline

沿 Node / TypeScript、Fastify、Zod、原认证与统一 `authorize()`、Bun、PostgreSQL 18、RLS、迁移 runner、OpenAPI 和 Vitest。真实来源串接在隔离 PG18 与实际 HTTP 完成。服务装配和生产配置沿原基础设施。

## Constitution Check

- [x] 已冻结语义和 C3 授权目录不变。一次接手保留独立事实，范围核验仍待后续。
- [x] 应用权限、DB 行/列权限、并发、撤权和时间均有正负对照。
- [x] 四项验收有可执行计划。089 正式运行基础与 092 准入分别验证。

## Design

### Existing Contracts Reused

- `029` 和现行 C3 路由真实 Grant/Revoke，`GET /api/v1/staff/me` 返回 ACTIVE 分派的 `capability/scope/familyId/caseId/id/parentGrantId`。只用获准运营来源交来的 Case，工作人员的第一步只从自己的响应选择。授权控制权不授案内读取。任何未分派申请仍按本人受理。
- 021 的 Staff/Account 序列化规则和 029 的父授予关系是共同底座。079 提供可参考的隔离读与释放方式。Safety、Referral、Professional 与 Household 目的、事实和 API 归原 owner。
- `#432` 初版 `5c3adb83743e0a3acbab41268ecedf8efe9e4a16` 的 089 SQL/合同只用于核对落点。开发和升级验收前读取实际合入的 089 表/策略、显式列和契约 Blob。只有原家长真实 POST 写成的 PENDING 行可以接手。

### Data and Migration Impact

- `db/migrations/092_data_rights_scope_review_claim.sql` 在 `public.data_requests` 增加一组全空或全有的接手列。存服务端 `scope_review_claimed_at`、办理人 Account/Person、原 CASE assignment 与 GLOBAL 父授予。旧行保持空，实际接手只允许同一 PENDING 行的空→实值一次。保护原列不变和历史接手不可改写。新增索引用于 Family/Case 未接手状态的时间分页。
- 089 的表级 SELECT 在加列后会自动涵盖工作人员内部列。092 撤销该表级 SELECT，明确重授 089 实际读写涉及的原列和本人可见时间列；业务查询、INSERT RETURNING 和 typed 投影按明列。运行角色无工作人员身份/授予列读取，也无直接 UPDATE、DELETE 或 TRUNCATE。保留真实的 089 家长读、写、去重、审计和回执。检查既有表策略 ENABLE/FORCE RLS，无新表或 R6 扩展。
- 只公开有限的 Staff scope 检查、待接手读取和受保护接手命令。用最小的既有迁移 owner 定义者边界、固定搜索路径、全限定对象名、撤 PUBLIC 执行权。对迁移 owner 的新 RLS 分支仅服务 092 的当前作用域和精确行，不为 App 增加任何通用表读写策略；私有核验/结算函数不授 App 调用。Staff 只取四个公开列，应用 service 也不得直接持有原消息、申请人、监护或其它案内读取。
- 延用业务审计与幂等账本。仅扩充自己的 `DATA_REQUEST_SCOPE_REVIEW_CLAIMED` 事件和 `DATA_REQUEST_SCOPE_REVIEW_CLAIM` 字节键命令限制，保留 `DATA_REQUEST_SUBMITTED` 事件原行为。单次审计按 request ID 唯一，真实 Family、办理人、时间和资源 ID 对应持久接手行。普通 Family/Staff 自读均不会读取内部审计或裸业务槽。立即和最终结算约束检验同一请求、授权身份、审计、时间及回执完全一致。失败整个事务回滚。

### Authorization / Safety / Compliance Impact

- 现行认证验证 Bearer 签名及 Session，绑定 Account/Person。服务器只从实际 C3 自投影解析唯一匹配的当前 CASE assignment 和父 `GLOBAL DATA_RIGHTS`，再把真实 Staff scope 事实送入统一 `authorize()` 的专用动作与 purpose `DATA_RIGHTS_STAFF_REVIEW`。Family 源自授权行，服务端不接受客户端 Family、Staff 身份或 assignment 作为授权。新作用域无 Household Family 上下文，不承接其它授权分支。
- 数据库重复校验真实 Account status/epoch、Person 绑定、Case/Family 和父子授权的身份、能力、有效时间。复用事务锁 `AUTH_ACCOUNT` → 当前账号/Person（NOWAIT 避免反向等待）→ 父授予/assignment 的 `AUTH_ROW` → 同案请求。授予/撤回用 021/029 相同键。重试须在新事务重新校验；查询、锁等待后、最终结算均使用实际数据库时钟重新核对父子窗与会话期限。阻塞、冲突和未知依赖失败的响应与已授权空列表不同。
- 在响应释放前按相同原 scope 和会话做一次当前权威复检。若接手在合法窗口已提交，随后撤权先于释放检查，阻断响应而保留已合法发生的接手。若失效先于结算，零业务写入。已更换的父授予或分派不能获取旧回执。请求人继续依 089 本人授权读取合法历史。
- 无新增 Consent vocabulary。只处理已正当收件、当前依法获准处理该案的最少元数据，真实用途开放与发布按适用审批；不读取原始消息或使用第三方信息，Case 当前主线、结案及 Safety 状态不提供任何处理许可；Case、Safety、资料业务可用性和删除状态没有写入。

### API / Contract Impact

所有权利响应使用 Bearer 与 `Cache-Control: private, no-store`。严格输入及响应对象关闭附加字段；UUID、RFC3339 UTC 保持数据库时间精度。

| Operation | 请求与成功体 | 错误 |
|---|---|---|
| `listStaffCaseDataRequests` · GET `/api/v1/staff/cases/{caseId}/data-requests` | 可选 opaque `cursor`，初页只需从 `/staff/me` 获得的 Case。200 `{items:[{requestId,type:"DELETE",scopeKind:"OWN_DIALOGUE_MESSAGE",submittedAt}],nextCursor}`，每页 50，按 `submittedAt DESC,id DESC`。只读本案尚未接手且 PENDING 的请求，真实空态为 `items:[]` 和 null。游标只提供排序坐标且每次重新检查同案权限。 | 401 无效会话/绑定；404 `DATA_RIGHTS_CASE_UNAVAILABLE`（未知或权限不足）；422 格式；503 `DEPENDENCY_UNAVAILABLE`（暂无法稳定授权）；500 `INTERNAL_ERROR`。 |
| `claimStaffDataRequestScopeReview` · POST `/api/v1/staff/cases/{caseId}/data-requests/{requestId}/claim` | 首组同规格的 8–128 字符 `Idempotency-Key`，严格空 JSON 对象 `{}` 表示本人明确动作。成功 200 `{requestId,claimedAt}`。同一原合法身份及键重放为同一份回执。 | 401、404 `DATA_RIGHTS_CASE_UNAVAILABLE`（Case/请求越界或无原重放资格）；409 `IDEMPOTENCY_PAYLOAD_MISMATCH` 或 `DATA_REQUEST_CLAIM_CONFLICT`（重复/竞争失败，无他人信息）；422、503、500。 |
| 原 `getDataRequest` · GET `/api/v1/data-requests/{id}?view=SCOPE_REVIEW_CLAIM` | 原五字段加保留的 `scopeReviewClaim`。值为 `null` 或严格 `{claimedAt}`，原 `status:"PENDING"` 依实体真实返回。默认详情严格原 `DataRequestDetails`，普通请求、提交回执、本人索引保持原样。 | 原 401/403/404/422/500 的语义；校验保留的选择器。 |

办理人回读沿原键的受保护 POST 重放；待接手列表不返回已接手项。PR2 在同源 Zod/OpenAPI 增加两个操作及原详情的精确可选投影。只允许这一处的比较扩展，并继续机械核对 089 默认详情和错误、原索引、初次申请及全套 C3 合同。保持 089 冻结合同和已发布消费者的默认响应。

### AI / RAG / Eval Impact

确定性权限与持久办理事实。无模型、RAG 或新增评测路径。

### Async / Notification / Side-Effect Impact

先查授权再查精确同案请求及键，复用规范化 Case/Request hash 和现有 UTF-16LE 字节槽。同键只允许原参数和原父授予/assignment；失败重试、不同键的重复或不同 Staff 竞争只能有一次持久事件。命令从同一数据库事务提交接手行、最小审计和已结算槽；响应必须从持久快照取得。无工作人员更换、处理计时、资料核定、通知、队列或清除。

## Project Structure

| 范围 | 路径及归属 |
|---|---|
| 唯一新增生产归属 | `db/migrations/092_data_rights_scope_review_claim.sql`，新增 EXACT 归既有 `038-data-rights-request-intake`。 |
| 复用既有 038 权属 | `apps/server/api/src/routes/data-requests.ts`、`apps/server/api/src/services/data-requests.ts`、`packages/contracts/src/data-request-schemas.ts`、`packages/domain/src/data-requests.ts`、`packages/domain/src/data-request-schema.ts`。如需共享导出，沿现有 `packages/domain/src/index.ts` 和 `db/schema/index.ts`。 |
| 复用既有 038 共享权属 | `packages/authorization/src/authorize.ts`、`packages/domain/src/idempotency.ts`、`apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json` / `openapi.d.ts`、`apps/server/api/src/plugins/error-handler.ts`。复用 089 路由装配；C3、原 `/me`、Docs 与既有迁移不改。 |

## Verification Plan

| 验收 | 路径 |
|---|---|
| AS1–2 | 隔离 PG18、正常角色、实际 HTTP。原 POST 形成 PENDING，实际 C3 Grant、`/staff/me` → 只凭本次分派取同案清单 → 选择后接手。验零记录、多页边界、他案、其他能力、只有 GLOBAL、父子撤权或到期、禁用及无绑定。 |
| AS3 | 两个不同 DB 连接加真实锁、C3 revoke/到期、同/异键竞争和结算注入失败。查实际接手与审计/槽，覆盖结算前/后失权、再授同案不重放。以实际角色验行、列、ACL、直接写入和审计披露。 |
| AS4 | 用新的家长会话只经 089 索引找回，并读取同一请求 null→历史时间，Staff 失效后继续可读。默认详情、首次回执、索引、原消息及删除状态/期限对账。 |
| 完整回归 | 092 之前安装有效 089 及该合并窗口内其余实际前驱，验证 fresh、已有请求升级、0 new 重跑与回滚。调整实际 RLS/definer/OpenAPI/G1 新增库存，保留前驱断言。执行 `bun run typecheck`、`bun run guard:static`、`bun run openapi:check` 和 `bun run verify-all`，记录远端精确 CI 与独立 Audit 2。 |

## Rollback / Recovery

先增量安装 092，再发布路由与合同。退回 089 API 必须用显式原列查询在包含 092 schema 的隔离库通过；回退保留此前真实接手及审计。禁止重跑迁移时伪造已有申请或接手，实际删除与恢复 Ledger 另行验收。

## Complexity Exceptions

无。PR1 只交增量规划及单文件准入。开发须 PR1 进 Main 并经 Owner 授权；092 正式运行验收和合入依赖 #432 的 089 实施经独审、实际落 Main 与当前迁移顺序。091 及其他窗口责任沿原排期。
