# Implementation Plan: Slice 38 — 本人已确认主动回访安排的限时导出

**Feature** [冻结规格](spec.md) · Phase 5 · Mode B · 2026-12-12

## Upstream Traceability

Spec Blob `7ea7f72d4e44f549ccb256b850f14bbd68bb8080`。Main `fba8b3dd032b434427619203e5d8112b24567e7c` 的四份 Authority 与规格匹配。落实产品 §§17.1、17.3、18、19A.5、23 与 U18、V1-C20/C21/C27/C28/C31/C41、V1-X13/X15，以及技术 §§9、27B.2、28.9、34.1、40。真实开放的合规与演练仍按原条文执行。

## Summary

本人明确选择 088 中同案已确认的单条主动回访安排。原权利 POST 持久提交真实小型 JSON 附件和回执。已绑定本人可在时限内从既有权利资源路径下载。文件只含 `state`、`dueAt`、`timezone`，过期由 API 生命周期清理。

## Technical Baseline

沿现有 Fastify/TypeScript、Zod、Bun、PostgreSQL 18、普通非 owner NOBYPASSRLS 运行角色、事务、迁移 runner 与生成 OpenAPI。复用业务审计和字节幂等。单份小附件使用 PostgreSQL 私有行，不设新外部存储、运行依赖或生产环境变量。

## Constitution Check

- [x] 导出是真实、可打开的单条本人副本，保持原案、复盘及申请动作。
- [x] 原 owner 的授权、RLS、时限、审计原子性和真实失败均有实际验收路径。

## Design

### Existing Contracts Reused

- 实际 088 SQL Blob `d863b94856f3228cdad0e4cff5d6822655103451`。SQL 候选只是一部分。公开 `readCurrentConfirmedCaregiverReturn` 随后还核本人 Plan、Goal 的来源披露、签名精确 Review v2 与读回授权。由 Phase4 原 owner 在原 service 提取这条完整的同事务只读接缝。保留原 088 GET、ETag、`UNAVAILABLE`、权限、错误和普通完整回访记录查询。
- 接缝内部仅给当前事务的新权利调用方 Case 版本、`planVersionId`、`reviewId` 和三项安排字段。088 验证的单一 settled/consumed CONTINUE proof 绑定确切 schedule ID/revision，Review 的 `(review_id, version)` 具唯一约束。076 产生新 CONTINUE 时在同事务先增加 Case 版本。因此现有 Case ETag 加可见三字段可锁定原读出的选择，无需在 088 响应新增来源 ID。
- 复用 `089` 的实际普通认证、绑定、成人来源与当前 Case 认可。实际 089 migration Blob `92e71a96e50472ae8aebce1432788b3a4c1a2d29`。092 的删除范围办理与 #438 的来源选择各保留自己的语义。

### Data and Migration Impact

- 唯一新迁移 `096_data_rights_own_confirmed_return_export.sql` 创建一个专用 `public.data_request_own_return_exports`。同一行承接这次导出请求及真实临时附件，持有服务端 UUID、原 Account/Person、Family/Case、确切 Plan/Review 引用、必要的来源摘要、生成及到期时间、UTF-8 `bytea`。用闭集三字段生成，下载读取原字节。无一般导出正文、业务副本或跨案范围。原 089 DELETE 表保持独立，092 读写范围保持。
- 强制 RLS。常规 App 无新表直接 SELECT/INSERT/UPDATE/DELETE/TRUNCATE 授权。数据库入口只做精确本人定位、同案经证源的实际写/取件、已到期的有界清理。最小定义者权限、固定搜索路径、按角色撤 PUBLIC；私有辅助不可直接执行。文件写、读具备原 Account/Person、Family/Case、当前有效自身来源和行到期条件。任何 raw SQL 家庭/Staff 上下文不能批量投影内容。
- 沿既有 `idempotency_keys` 和 `business_audit_events` 只为 `DATA_REQUEST_EXPORT_CREATE_SELF` 与 `DATA_REQUEST_EXPORT_READY` / `DATA_REQUEST_EXPORT` 增闭集约束。事件和可重放回执仅含必要资源引用及领取时点信息，审计不向普通 Family/Staff 读出文件。约束结算须在同一事务有真实文件、一次收件审计和真实已结算回执。失败整笔回滚。到期清理后保留已结算的最小键记录，确保旧键遇到实际无文件时失败。
- 数据库 owner 在应用证据之外再次比对同案 088 的当前候选及精确 Plan/Review。以现有 Case 锁稳定来源及生成事务。同一主体同案同源、同三字段且仍有效的副本复用旧文件和原期限。其后只有重新明确选择、持新键并通过当次全部授权，才可能取得新的请求 ID。

### Authorization / Safety / Compliance Impact

- 专用应用用途 `DATA_RIGHTS_SELF_EXPORT` 和本人创建/下载动作经统一 `authorize()`。签名 Bearer、当前 Account status/epoch、同一 Person 与已生效、合法来源的成年 Profile 均为必要条件。读取沿 088 的原 `FAMILY_MANAGEMENT` 事务权限，不扩其它 Phase4 权限。原 owner 对 Case 及资料披露的判断完整复用。
- 新提交仅接受当前 Case 版本与实际可见三字段准确相等。在确认与新建文件之间稳定原来源，真实变化时重新读取确认。重放先核现行权限，再核原键、原来源及现存文件，沿已结算 ID/原期限。
- 下载先在本人身份上下文按请求 ID 找到最小 Case 定位。没有匹配或过期时中性失败。随后在原 088 读回事务内再次核请求行、原 Account/Person、精确 Case、同一 Plan/Review 与仍获准的同三字段，并在出件前重核会话与实际 DB 到期时间。非本次来源的材料、失权或过期均不给附件。
- 附件严格限人确认的非生成三字段。其余 AI/正文均不进入存储、审计或下载，维持 §27B.2 标识规则。正式 TTL 依技术 §34.1 在开放前按适用目的、法规和供应商条款确定。实施隔离验收使用显式注入且仅测试的短时限，普通调用不能设置时限。部署启用前须有原开放与合规验收。

### API / Contract Impact

沿现有 Bearer、原 8–128 字符 `Idempotency-Key`，权利响应维持 `Cache-Control: private, no-store`。新对象为严格 Zod，时间为 UTC RFC3339，保留 088 微秒精度。

| Operation | 精确增量 |
|---|---|
| 原 `createDataRequest` · POST `/api/v1/data-requests` | 新分支 `{type:"EXPORT", scope:{kind:"OWN_CONFIRMED_RETURN", caseId:UUID, expectedCaseVersion, confirmedReturn:{state,dueAt,timezone}}}`。版本来自现行 `"case-vN"` ETag，整数 1–2147483647。state 仅 `SCHEDULED/CANCELLED`。新文件已提交时 201，同键合格重放保留原 status，当前同源副本复用 200。回执严格 `{id,type:"EXPORT",scopeKind:"OWN_CONFIRMED_RETURN",status:"READY",expiresAt}`。 |
| `downloadDataRequest` · GET `/api/v1/data-requests/{id}/download` | 200 为先前已提交的 UTF-8 JSON 附件字节。媒体类型 `application/json`，`Content-Disposition: attachment; filename="confirmed-return.json"`，文件内容严格仅 `{state,dueAt,timezone}`。401 无有效会话或绑定，403 不具本人资格，404 `DATA_REQUEST_NOT_FOUND` 合并未知、他人、失权和到期，422 非法 ID，500 未预期失败。 |
| 创建错误和兼容 | 沿原 401/403/404/409/422/500。已获同案访问但选择过时用 `DATA_REQUEST_CASE_CONTEXT_CONFLICT`，提示重新读取确认。沿同键变更冲突语义。仅新增分支在缺少实际获准时限装配时返回 503 `DEPENDENCY_UNAVAILABLE`。原 089 DELETE、详情、回执索引以及 092/#438 的各自增量保持。 |

实施按本表补单项合同附录并生成 JSON/TypeScript。机械校验 096 的完整 POST 并集和新下载操作，再对旧 POST 仅作已准许成员的反向投影比较，保护 089 现行 DELETE 请求、回执、错误和鉴权。保留 088 及其它已发布 operation 的 wire。

### AI / RAG / Eval Impact

只复制实际核准字段。无需 AI、RAG、外部传输或新增评测。

### Async / Notification / Side-Effect Impact

清理是该私有附件行的本地过期维护。复用当前 API 启停与连接池，只设一个有界定期清扫。启动时先尝试一次，随后每轮最多 100 行，按 `expires_at,id` 及 DB 时钟限定已到期行，用 `SKIP LOCKED` 兼容多实例。失败记录可核对的计数或经允许的错误码并定期重试。停服先停计时并收束在途清理，再关闭现有连接池。取件到期拒绝独立于清扫执行；恢复后旧到期行不释放，清扫依当前时钟再次收敛。此处不占用 pg-boss 业务动作，也不改原业务行或 DELETE 请求。

## Project Structure

| 范围 | 路径 |
|---|---|
| 唯一新准入 | `db/migrations/096_data_rights_own_confirmed_return_export.sql`，EXACT 归 `038-data-rights-request-intake`。 |
| 原 Phase4 owner | `apps/server/api/src/services/caregiver-action-plan.ts` 仍独占 Phase4。原开发席提取已有同事务读取，实施 change-binding 对该文件继续以 `phase4-caregiver-action-plan` 登记。保留 #425/#436 的实际写入入口与准入。 |
| 复用 038 现有归属 | `apps/server/api/src/services/data-requests.ts`、`apps/server/api/src/routes/data-requests.ts`、`apps/server/api/src/app.ts`、`packages/domain/src/data-requests.ts`、`packages/domain/src/data-request-schema.ts`、`db/schema/index.ts`、`packages/domain/src/idempotency.ts`、`packages/authorization/src/authorize.ts`、`packages/contracts/src/data-request-schemas.ts`、`apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts`。 |

#438、#440 与 096 的实际共享文件差异需要在合流时重验两组合同、真正应用前驱和真实生成件，归属沿现有登记。

## Verification Plan

| 验收 | 路径 |
|---|---|
| AS1–2 | 复用 `tests/integration/phase4-caregiver-current-confirmed-return.test.ts` 正常 TCP 复盘路径生成真实 CONTINUE。用实际 088 ETag/三字段申请，真实 HTTP 取文件并核字节和 PG18 行。测新会话、微秒、他人/他案、资格和实际失权，以及有相同显示值新安排而旧 ETag 失效。 |
| AS3–4 | 隔离真实 PG18 用普通运行角色及第二连接核同键/同源并发、回执结算故障回滚、到期前后和旧键行为。验证清理前已拒绝、正常 API 定时或启停后实际清除、失败重试和多实例有界，未到期文件和原数据保持。 |
| 回归 | 实际 Main 的 089/092/#438 与 088 合同、迁移前驱、RLS/定义者库存、fresh/升级/重跑、G1、同源生成和全量正式 CI。 |

## Rollback / Recovery

部署 096 后更新 API。回退新入口不改原资料；过期副本仍按原绝对到期时点阻断，并由含 096 受限清理的部署环境负责清除，实际切换与恢复时的验证另列。审批前不按隔离 TTL 真实开放。

## Complexity Exceptions

无。Mode B 准入不得混入产品代码。待 Owner 合入准入并明确开发授权后，由原功能席交接源读取和 038 实施。真实上线的 TTL、适用隐私评估、部署和演练按原 Authority 另经验收。
