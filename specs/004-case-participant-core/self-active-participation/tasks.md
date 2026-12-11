# Slice 004 本人活跃参与标识任务

以下任务均待实施。接续 [冻结规格](spec.md) 与 [实施规划](plan.md)。在实际 Main 上核定已生效的 Authority 拓扑，并登记 Audit 1、Planning Freeze 和 Owner 开发授权后实施。

- [ ] **T100-S1 按批准范围收敛 §28.8 与两方下游** [REQ:FR-026,FR-038,FR-039,FR-040,FR-041,U11,V1-C20,V1-C21,V1-C44] [VERIFY:s004-self-active-authority-convergence]

  按 [Plan](plan.md#authority-收敛与归属) 修改 §28.8、004 根规格和冻结 YAML、Phase 2 根规格及其架构断言，刷新 Authority snapshot。唯一 impact manifest 用实际基线和候选 Docs blob，并逐项匹配注册 artifact 集合。候选最终阶段用真实变更路径及成功治理记录验收，不能提前登记完成。
- [ ] **T100-S2 固定实际读取与退出闭环** [REQ:FR-038,FR-039,FR-040,FR-041,U11,V1-C20,V1-C21,V1-C44] [VERIFY:s004-self-active-postgres-http]

  先在 `tests/integration/identity-binding-slice4-e2e.test.ts` 复用真实应用 Case C 绑定和正常授权入口，以 14–17 岁合成孩子接受、登出、同一模拟微信主体普通重登后只凭新会话发现参与来证明 RED，继而实现 GET。关键重登、读取和退出使用 loopback HTTP，微信上游沿现有模拟身份。等效验证沿 `43c7b0fa` 基线路径，实际应用角色、RLS 和业务库保持真实。核对新旧凭证、绑定主体、真实空态、严格字段和缓存头、同家庭其他人／家长或监护人／另一家庭身份、候选凭证、错用途或未明合规、本人非 ACTIVE 过滤，并在隔离测试中验证真实依赖故障返回标准 500。覆盖 Case B 及本人符合现行许可的多条参与标识。候选参与事实通过真实 PG 验证，标准业务调用用 HTTP。在同一孩子新会话使用新 GET 响应的 ID 退出，原持 ID 读取仍显示 `WITHDRAWN`、`acceptedAt` 和退出历史，确认仅一条原有退出审计及退出后 GET 省略该 ID。复用 `participations-compliance.test.ts` 补既有年龄、同意／撤回拒绝和已知 ID 退出独立性。对照新 GET 前后参与、审计、身份与幂等记录无业务写。
- [ ] **T100-S3 发布合同并核对候选** [REQ:FR-026,FR-039,FR-040,FR-041,V1-C20,V1-C21] [VERIFY:s004-self-active-contract-regression]

  在 `tests/integration/openapi-participations.test.ts` 与 `tests/integration/participations-route-surface.test.ts` 固定八个参与操作，`tests/integration/openapi.test.ts` 同步全量操作及路径清单，`tests/integration/openapi-runtime-drift.test.ts` 核对 runtime/生成状态码一致，合同测试固定 Bearer、无选择器、严格 UUID 数组、缓存头、默认错误和既有七操作。运行 `bun run openapi:generate`、`bun run openapi:check`、`bun run typecheck`、`bun run guard:static`，并核对生成件范围。用 `node scripts/update-g1-case-inventory.mjs` 刷新受影响的测试清单。
- [ ] **T100-S4 记录实际候选与交接** [REQ:FR-038,FR-039,FR-040,FR-041,V1-C27,V1-C28] [VERIFY:s004-self-active-candidate]

  在隔离 PG 用正式 Bun/Vitest 入口运行 T100-S1–S3 涉及的集成和架构用例，并回归现有 004 读取／退出、身份绑定、停用、隐私及 Case 隔离。完成仓库 Spec Governance、Integration `verify-all` 与全部必需检查。记录一致的精确 Head、Base、测试签出 Tree、运行及结果，移交此前未参与的独立 Audit 2。按既有治理登记实际合入实现及后验证。
