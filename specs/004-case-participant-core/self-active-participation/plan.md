# Slice 004 本人活跃参与标识实施规划

恢复孩子重登后自主退出的入口。沿用 TypeScript、Fastify、Zod 和 PostgreSQL RLS。规划依据为 [冻结规格](spec.md)（blob `6c8e41f52c243ab7bd6fdfd0dbd44a506390f5c0) 与 [Owner 批准](https://github.com/pyxm1618/xiaoshuyin/issues/422)。由既有 Slice 004 交付，001 与 005/006 提供现有会话和绑定。

## 精确合同

| 项目 | 合同 |
| --- | --- |
| 读取 | `GET /api/v1/participations/self/active`，operationId `listOwnActiveParticipationIds`。使用普通 Bearer 会话。关闭隐式 HEAD。无选择器、请求体、写命令或幂等键。服务端完全不消费客户端传来的 Person、Family、Case、participation 或邀请标识。 |
| 成功 | `200` 与 `Cache-Control: private, no-store`。严格对象 `{ participationIds: UUID[] }`，唯一必填键为 `participationIds`。返回当前本人通过读取许可的全部 ACTIVE 标识。合法空态为 `[]`。结果顺序不作业务承诺。 |
| 失败 | 会话无效或服务端未解析到同一个有效绑定 Person，采用标准 `401 UNAUTHENTICATED`。当前适用授权或合规明确阻断的记录不进入结果。数据库或其他未预期失败按现有 `500 INTERNAL_ERROR` 路径处理。 |
| 退出 | 用返回的 ID 调用原 `POST /api/v1/participations/:id/withdraw`。原命令重新判定本人、状态与幂等规则。撤出后发起的读取不再返回该 ID，原持 ID 读取仍按 FR-027 展示历史状态。 |

## 运行时落点

1. 在 `apps/server/api/src/routes/participations.ts` 注册认证 GET，按已有参与入口解析 `req.actor`。使用 `withIdentityTransaction` 建立 `PARTICIPATION` 上下文，通过 `assertIdentityContextMatches` 比对事务权威的 Account、Person 与用途。仅将明确的身份不匹配判为 401。SQL 故障保留原传播。
2. 在 `packages/domain/src/participants.ts` 增加 `listOwnActiveParticipationCandidates(tx: PoolClient, personId: string)`。在 identity scope 中同时以服务端 Person、`ACTIVE` 和 RLS 限定并一次收集候选。返回授权所需的 `id`、`family_id`、`case_id`、`person_id`、`state`。复用现有 `case_participants_person_idx`、本人 RLS 及 domain barrel。家庭上下文切换之后不再查询候选集合。
3. 用候选行的精确事实复用 `authorize(PARTICIPATION_READ_SELF)` 的本人判定。将既有私有判定收窄到所需行字段，原调用方保持既有拒绝语义。核对本人仍属权威的行所在 Family，仅为合规核验设置该行的 `PARTICIPATION` family context，避免全局选择当前家庭。复用 `isParticipationProcessingAllowed` 及其对合规档案的现有锁，读取受家庭 RLS 约束的必要同意。已明确不允许或未明的数据逐条省略。保留当前用途、同意版本和撤销规则，及 D5 对欠缺正式覆盖的 fail-closed；不新增年龄规则、法律判断或目的。
4. 只将获准候选的 `id` 组入响应。查询无业务写入，无过期物化、审计、绑定、Case 数据读取或权限授予。数据库锁沿既有合规串行化边界。已完成退出后开始的新读取使用新快照。退出与旧精确 ID 端点继续按自身合同执行。
5. 在 `packages/contracts/src/schemas.ts` 定义 `OwnActiveParticipationIdsResponse`，由运行时和 `apps/server/api/src/openapi-spec.ts` 共用。004 冻结 OpenAPI YAML 同步 Bearer、严格 UUID 数组、状态码和缓存头。生成 JSON 与 TypeScript，保持已发布七个参与操作及其组件兼容。

## Authority 收敛与归属

受保护 Main 须先实际生效 [AUTH-V1T-144 拓扑候选](https://github.com/pyxm1618/xiaoshuyin/commit/d1217771821b6dab7713c4beb5530b2ed7a2b956)，并集成后核实实际 authority binding。下游使用 `AFFECTS_EXISTING_FEATURES` 正常收敛。实施提交先按批准语义建立 §28.8 合同。最终同一个受审候选包含以下变更。

- `Docs/V1技术设计.md` §28.8 增记仅供已认证本人发现 ACTIVE 标识的 GET，更新 `.specify/authority-inputs.json`，登记唯一 `.specify/authority-impacts/*.json`，标注精确旧／新 Docs blob、`AUTH-V1T-144`、`AFFECTS_EXISTING_FEATURES` 与 `CONVERGED`。
- `specs/004-case-participant-core/spec.md` 在根 `## Requirements` 收敛 FR-026 与本人发现要求，链接冻结补充规格。同步根验收操作集及任何对当前公开面作排他表述的合同。注册证据为 `packages/generated/openapi.json`、`tests/integration/openapi-participations.test.ts`、`tests/integration/participations-route-surface.test.ts`。
- `specs/phase2-authority-contract-foundation/spec.md` 在 `## Requirements` 投影本人最小读取规则。其 `tests/architecture/phase2-authority-contract-foundation.test.ts` 核对新增投影与现行 §28.8 一致，保留 D5 依赖和 D8 的生命周期。
- 生产改动限 `apps/server/api/src/routes/participations.ts`、`packages/domain/src/participants.ts`、`packages/contracts/src/schemas.ts`、`apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts`。这些路径已登记 004 单独或共享归属，拓扑生效后按 Mode A 使用一个交付 PR，用 004 根目录绑定实际实现路径。

实施授权绑定 [任务](tasks.md)、[需求质量检查](checklist.md) 与 [交叉核对](analyze.md)。按现有验证入口提交精确 Head 的真实 PostgreSQL、HTTP、合同与治理证据。独立 Audit 2 和 Owner 合并仍按现有门禁。
