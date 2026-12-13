# Implementation Plan: Slice 38 — 本人重登选取原案 A2001 首答

**Feature** [冻结规格](spec.md) · Phase 5 · Mode A · 2026-12-12

## Upstream Traceability

Spec Blob `bcbb6af8e40c2cae13167df1cef42d77708e115f`，Main `91202bc0bd8fff45e9068d6598c7df53d3f4254b`。按产品 §§17–18、23、U18、V1-C03/C20/C21/C27/C28/C29/C31 和技术 §§8.5、9–10、27、28.1/28.9/28.11、34.2 实施已经授权的本人来源选择。四份 Authority 与 Spec 的 Git Blob 一致。首组回执、092 办理人及实际删除分别沿原计划。

## Summary

新会话中，成年人主动指定仍有权读取的原 Case，通过现有 `/me` 选择器获取本人确实保存的 A2001 首答。辨认依据为确定类型和真实时间。同秒歧义组不给选择标识。用户明确选取后仍调用原 089 路径，并在提交时重新授权。

## Technical Baseline

沿现有 Fastify、Zod、TypeScript、Bun 与 PostgreSQL 18。使用普通非 owner、NOBYPASSRLS 运行角色、现有 `authorize()`、080 RLS、089 会话/资格/Case 判定、同源 OpenAPI 和 Vitest。无需新迁移、权限、服务依赖与部署改动。

## Constitution Check

- [x] 数据权利入口只投影现行 U18 原始资料选择。A/010xx、原资料与业务流程保持。
- [x] 实施前明确当次本人、同案访问、双层授权、同秒歧义和错误。每条验收有可执行路径。

## Design

### Existing Contracts Reused

- #399 的 080 migration Blob `3fda7c234f75691bd5a67e3c910f810dd201661d`。用真实 `a2001_first_answer_links`、同 Case/Family 的原 `dialogue_messages` 和同节点的历史类型佐证。实际 `201 persisted:true` 证明来源，运行结果允许 FAILED。
- #432 正式 089 migration Blob `92e71a96e50472ae8aebce1432788b3a4c1a2d29`，合同 Blob `41ecd6f02058e90fb8f71fb0ca066c0ea6c0e477`。复用同一个已验证会话与绑定、成人 Profile、当前 Family/Case 判定和普通身份读取。沿原接件接口提交一个 `OWN_DIALOGUE_MESSAGE`，保留原回执、同范围去重和当前授权。

### Data and Migration Impact

- 038 领域查询仅使用同一已授权事务和普通角色。沿 080 的 `FAMILY_MANAGEMENT` RLS，对 link、message、node 限定同一 Family/Case 和对应主键。link 的 caregiver、message 的原 actor Account 和 source Person 必须精确匹配当前本人。用实际 080 的已关联 visit、节点 `A2001` 与当版固定问题事实确认来源类型。不消费当前 visit、Case 版本、是否主案或模型状态来重建历史。
- 先过滤到当前本人有可核对链接的范围，再按原 `recorded_at` 的 UTC 秒聚组。每组的完整行数在应用游标和 50 组上限前求得。仅类型、时间及来源均获证实且该显示秒唯一的组可以释放 ID。可证同类型且同秒的多份记录压成一个不可辨组，整个组不返回 ID、额外时间精度或计数。可证归本人但类型或时间无有效证据，用最小不可用标记。若能确认时间秒却不能排除同类型，该秒也不释放任何 ID。未能证明属于本人的行不进入聚合、状态、游标或计数。
- 使用真实、有限且能表达为标准 UTC 的记录时间。无法证实时不合成时间和来源。游标为最后已返回组的 UTC 秒，仅定位同案排序，校验严格 ISO 秒精度后使用严格小于。每一页重新校验权限及完整分组。业务查询不读取正文、派生数据或运行内容。

### Authorization / Safety / Compliance Impact

- `withSession` 验当前签名 Bearer、账号状态/epoch、锁定 Account/Person 与绑定，跨等待及返回前重核会话期限。仅在指定选择器和参数有效时，通过 `authorize()` 的专用 `DATA_REQUEST_SELECT_OWN_A2001_SOURCE` / `DATA_RIGHTS_SELF_SOURCE_CHOICE` 判定当次有效、合法来源的 ADULT。此为应用 purpose，独立于既有 Consent vocabulary。沿 001 在 SELF_IDENTITY 上下文取相同身份字段，只有新分支全获准时才随结果发出。
- 与 089 实际 POST 共用前段当前 Case 的授权顺序。稳定 Family/Membership/本人 Profile 后重读实际当前 Family、`CASE_READ` 和精确 Case RLS。沿 089 的 Case NOWAIT 和有限重试处理一致性冲突。来源 SELECT 只在该事务固定的 `FAMILY_MANAGEMENT` 数据库上下文执行。独立应用 purpose 既不借给普通身份读取，也不跳过原 RLS。
- 只凭历史可读 Case 能查合法历史来源。Case/本人资格真正失去时中性失败，已过访次/非主案和运行失败不能充当拒绝或许可。089 POST 在用户选择后，重新从当前 Session、Case、Account/Person 和消息证明建立资格。

### API / Contract Impact

只扩展 `getMe` 的可选分支。沿 Bearer。权利选择分支所有响应含 `Cache-Control: private, no-store`。成功响应对象与嵌套对象均关闭附加字段。

| 边界 | 精确合同 |
|---|---|
| 选择请求 | `GET /api/v1/me?view=DATA_REQUEST_A2001_SOURCE_CHOICES&caseId=<UUID>`。必有本案 UUID。唯一可选参数 `cursor` 是此前返回的严格 UTC 秒，首次只传 Case。非法选择器、格式、重复或多余字段走 422。 |
| 200 | 保留 `account` 和 `person`，新增必有 `dataRequestSourceChoices:{items,hasUnavailableSource,nextCursor}`。50 组上限，真实秒降序，`nextCursor` 为 UTC 秒字符串或 null。每组为 `{state:"SELECTABLE",kind:"A2001_FIRST_ANSWER",recordedAt,messageId}` 或 `{state:"UNIDENTIFIABLE",kind:"A2001_FIRST_ANSWER",recordedAt}`。后一形状不含任何来源 ID。两处时间均为真实 RFC3339 UTC `YYYY-MM-DDTHH:mm:ssZ`。对确证归本人但时点或类型不足的来源仅给布尔 `hasUnavailableSource`。 |
| 空态与失败 | 已授权 `items:[]`、`hasUnavailableSource:false`、`nextCursor:null` 为真实无可核历史或到达合法分页末尾。已出现不可辨组或真实不可用标记与空态分开。401 会话/绑定，403 当前成年人资格不足，404 `DATA_REQUEST_SCOPE_NOT_FOUND`（案缺失/不可读，相同形状），409 沿 089 `CURRENT_FAMILY_AMBIGUOUS` / `DATA_REQUEST_CASE_CONTEXT_CONFLICT`，422 `VALIDATION_ERROR`，500 非预期错误。 |
| 已发布分支 | 默认 `MeResponse` 和 `view=DATA_REQUEST_RECEIPTS` 仍走原 wire 与查询，旧可选游标契约不变。新选择器外不会查候选。原 `POST /api/v1/data-requests`、`getDataRequest` 与默认错误结构仍按 089。 |

实施阶段将本表转换成同源 Zod 和精确 OpenAPI 附录。OpenAPI 的 caseId 参数对整个操作可选，选择器分支的 Zod 严格要求它。两个已发布分支维持原查询语义。全量 `GET /me` 比较只接受明确新增的 view、caseId、响应分支及 404/409。先机械比对新完整形状，再用有限投影校验冻结 001 及 089 原分支。其余操作和组件仍走原比较。新增测试覆盖同方法/状态的分支匹配及默认、本人回执的权限和响应字段。

### AI / RAG / Eval Impact

只用真实持久来源及类型。无模型、Provider、检索或评测变更。选择既不触发运行也不重开评估。

### Async / Notification / Side-Effect Impact

只读选择。家长明确操作后才可由原 089 POST 产生一次 PENDING 受理及原审计。选择过程不写资料、Scene、Case、Review、AI、日志业务事实、受理或队列。

## Project Structure

Mode A 使用 Main 已生效的 9 条 038 EXACT 路径：

- 查询与事务 `packages/domain/src/data-requests.ts`、`packages/domain/src/index.ts`、`apps/server/api/src/services/data-requests.ts`、`packages/authorization/src/authorize.ts`。
- 入口与合同 `apps/server/api/src/routes/me.ts`（001/038）、`packages/contracts/src/data-request-schemas.ts`、`apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts`。
- 验证沿 `scripts/openapi-check.mjs`、038 验收测试与原 G1 库存。#431/092 共享 service、domain、Zod、授权和 OpenAPI 及两个生成件。其 092 迁移、Staff 路由和本人精确详情分别由 #431 责任线持有。本项入口只改 `routes/me.ts`。独立候选各自开发，合流时按确切变化顺序生成并重验两组合同。

## Verification Plan

| 验收 | 执行与观察 |
|---|---|
| AS1 | 沿 `tests/integration/data-requests.test.ts` 的真实 #399 HTTP 路径，保留 Case、丢弃原消息和键并注销重登。以新来源选择引用对照实际 PG18 的同案本人保存事实。明确选择后 POST 一次，查 PENDING 与审计行。 |
| AS2–3 | 真实普通角色及 HTTP，验证 50 组分界由完整分组截断，跨页同秒仍不可选，候选含混合可辨/不可辨、无合法日时、他人/他案/Account 或 Person 错配、成人资格、失效会话与用途。至少两条走 #399 合法存写并经 01003 重新进入，隔离库只控制已存行的具体时间做同秒对照。用真实表和正常角色补齐 50 组截断 fixture。核默认与回执不触达候选查询。 |
| AS4 | 正常来源访次已过的合法历史 Case，首次成功选择。随后实际使 Case 访问失效，原 POST 拒绝。选择读前后对账 Case、消息、Scene/Review、运行、审计、申请、幂等和队列等业务行。 |

实施验收用隔离 PG18、真实 TCP、普通运行角色和 `bun run guard:static`、`bun run openapi:check`、`bun run typecheck`、`bun run verify-all`，加精确正式 CI、G1 和新 AI 独立 Audit 2。

## Rollback / Recovery

仅应用与生成合同的可选分支。回退恢复既有两个读取分支，保留原申请及全部持久事实。

## Complexity Exceptions

无。原 #438 完成冻结后等 Owner 开发授权，再在该 Mode A PR 实施。没有迁移占用。
