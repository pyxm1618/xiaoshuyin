# Tasks — 028 normal response comparison

- [ ] T028NR1 [REQ:FR-NR-01,FR-NR-04] 在 resolve.ts 内严格核对隔离任务身份与用途。AS-NR-01 精确配对可 MATCH，同角色其他任务、错误角色、未知风险、缺少受信来源与用途均拒绝。 [VERIFY: bunx vitest run tests/ai/task-model-registry.test.ts]
- [ ] T028NR2 [REQ:FR-NR-02,FR-NR-03] 继承 T028NR1，核对规范化路由与独立评测。AS-NR-02 逐项变更任务版本、Prompt、策略、摘要、模型修订、能力、Eval 归属、时效、来源和撤回，验证跨版本与 A2001 互借均拒绝。 [VERIFY: bunx vitest run tests/ai/task-model-registry.test.ts]
- [ ] T028NR3 [REQ:FR-NR-03,FR-NR-04] 继承 T028NR2，按 AS-NR-03 覆盖个人数据、真实来源、外发、字段、地域、预算、隐式或显式回退。保留原受控首答用例。断言普通请求经公开主路由和 fallback 均拒绝，无新公开导出、无真实调用。对照 G1 库存、变更绑定和原路径归属。 [VERIFY: bunx vitest run tests/ai/task-model-registry.test.ts tests/architecture/task-model-registry-boundary.test.ts]
