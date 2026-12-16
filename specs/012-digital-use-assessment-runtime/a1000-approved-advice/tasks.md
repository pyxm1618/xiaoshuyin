# T1211 A1000 增量任务

按顺序实施。Owner 开发授权前不执行。

- [ ] T1211-A1 在 tests/integration/digital-use-canonical-no-model.test.ts 沿现有 listener、隔离 PG 和合成家庭走 T1210 → A2001 明选 → A1000。复用 017 的候选、审核与 releaseKnowledgeVersion，独立合成 Reviewer、资格、批准、策略和 Scene 注册表。禁止直接种 PUBLISHED 或替换消费函数。 [REQ:FR-007,A1000,V1-D43] [VERIFY:RED 记录现版 GET 缺正文，核实真实发布行和审批证据，未配置服务仍不可用]
- [ ] T1211-A2 按计划 1–4 接入原 GET 并核验同案重登。 [REQ:A1000,V1-D43,V1-X01] [VERIFY:普通 app HTTP 200 对齐全文字节、摘要、来源、版本及规格 3 全字段，读前后家庭事实和版本不变，两态 RETURN_MAIN → MAIN]
- [ ] T1211-A3 覆盖策略缺失、零或多指定、错包及 Scene、错版、错来源、负载篡改、适用性未知或排除、旧版有效不接替。用屏障在查验中换版、撤回批准、资格或 Staff、到期、超时后重读。 [REQ:A1000,V1-X01] [VERIFY:逐项断言原缺项及空字段，无旧正文，锁释放，独立重试恢复。跨家庭、目标变化、不可达、撤权、Safety、Compliance 和数据库故障分别沿原拒绝或错误，无权初读零来源调用]
- [ ] T1211-A4 按实际路径绑定 012、更新受影响 G1，核原三类意图、原合同及 017 回归。 [REQ:FR-007,A2001,A1000,V1-D43] [VERIFY:bunx vitest run --allowOnly=false tests/integration/digital-use-canonical-no-model.test.ts tests/professional-knowledge-consumption.integration.test.ts tests/professional-publication-use-guard.integration.test.ts，核实际运行无跳过，bun run openapi:check、typecheck、guard:static、verify-all，精确候选正式六项和独立 Audit 2]
