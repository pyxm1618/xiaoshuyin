# 039 重登和历史读增量规划

Planning AI 2 · Phase 5 / 002 FR-1、FR-4、AS-1，承接 Phase 4 T007。绑定 relogin-history-spec.md 73021d90c7eb3292d10bba7691c843c6019e8f19。沿用原计划的技术栈、事务、回滚、验收与 verification-delta，仅补下列读路径。

## 设计与交叉分析

RH-1 在请求边界区分省略与非法值。只有显式 FULL_HISTORY 可省略。CASE_READ 内先核 OPEN 主案和 MAINTENANCE，再用 readActiveCaregiverPlanId 精确填入签名参数。原 signedReviewRows 只取一次。投影前按案、当前案版本、本人、计划、CASE_OVERALL、MAINTENANCE 唯一匹配 v2 和同 id v1。无匹配、重复、错版均拒绝。明示 ID 不套这个主案筛选。两种方式沿用原序、会话复验与案 ETag。有效时客户端携计划 ID 另读 MAINTENANCE，重新校验权限和案版本，切案或版本变化停止。

RH-2 保留原始存储类型，严格四字段联合分支仅用于 FULL_HISTORY.items。每条先走原身份、Safety、同意、案和来源授权，逐件比对完整引用、来源现值和时间。沿用 101 允许的空时间界限，禁止缺字段、异常区间、未来生效或将无截止当到期。以 101 结算证明曾有效，按数据库时钟判定至少一项非空截止已到（含相等）。继续核完全部来源和同 id v1，混合失败仍拒绝。仅自然到期时从原 v2 取 id、version、completedAt 加 state=COMPLETED_BASIS_EXPIRED。不得捕获拒绝降级，禁止写回、当前读取或重放消费标识。

## 需求检查表

- [x] RH-AS1 覆盖无缓存、无预约、精确旧计划和两读间状态变化。
- [x] RH-AS2 区分历版授权与当前资格，覆盖混合失效和长期时钟。
- [x] 仅调整既有路由、服务、合同、OpenAPI 及生成件。回滚同步撤回读增量和生成件，保留原历史。无新迁移、专业结论或生产开放。

## 任务及验收顺序

- [ ] T-RH1 [REQ:RH-1 RH-2 RH-AS1 RH-AS2 V1-X07] 在隔离 PG18 用真实 HTTP 进入 039，先证原候选省略失败及过期整组失败。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/case-maintenance-entry.test.ts，记录业务断言及基线，环境失败不计]
- [ ] T-RH2 [REQ:RH-1 RH-AS1 V1-C03 V1-C09] 实现上述查询和原始定位。 [VERIFY:重跑 T-RH1，清缓存重登两入口等价、精确五项及 ETag，覆盖默认及维持缺 ID、错误 ID、旧计划、异人、非主案、错阶段、错版、缺失或歧义、切案与撤权]
- [ ] T-RH3 [REQ:RH-2 RH-AS2 V1-C13 V1-C28 V1-X07] 实现披露分支及独立合同期望。 [VERIFY:重跑 T-RH1，两入口在到期前、相等、之后及两年五年重新授权，断言同 id v1、四键精确值和原序，当前与重放拒绝，叠加撤权、来源改变、缺 v1、异常时间均拒绝]
- [ ] T-RH4 [REQ:RH-1 RH-2 V1-X07 技术§29.4] 同步生成件、等价脚本和实际测试库存。 [VERIFY:bun run openapi:generate；bun run openapi:check；bunx vitest run --allowOnly=false tests/integration/case-maintenance-entry.test.ts tests/integration/phase4-caregiver-review-complete.test.ts tests/integration/phase4-caregiver-review-complete-openapi.test.ts；逐项比对参数组合、严格响应与运行时，保留原 039 全部门禁]
