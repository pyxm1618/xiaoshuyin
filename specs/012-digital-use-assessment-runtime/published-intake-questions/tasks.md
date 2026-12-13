# 01002／01003 验证任务

- [ ] **PIQ-1 候选登记及真实批准** [REQ:FR-0102-001,FR-0102-004] [VERIFY:dual-exact-publication-proof] D6／017 为两个节点分别回传实际候选内容和来源身份、Scene 与用途范围、操作入口、审核人资格与 Staff、实际批准及发布记录，验证错配、未发布、退役和有效期。合成发布可验证机制，不能结真实发布。
- [ ] **PIQ-2 授权题面读取** [REQ:FR-0102-001,FR-0102-004] [VERIFY:pg18-http-exact-question-read] 在同案真实 HTTP 验证原题及 A–F、选择数量、精确发布身份；拒绝错 scope、不适用、过期、未发布、撤下、不可达或他案，证明 01000 独立。
- [ ] **PIQ-3 答题、撤回与恢复** [REQ:FR-0102-002,FR-0102-003] [VERIFY:pg18-http-versioned-triage-recovery] 验证原答题与共享 schema，普通及 F 分流、双 F、合法恢复、现版冲突、换版、失权、未知、幂等历史重放与失败无写入。并发分别先完成合法使用和先撤回，核实锁及 Evidence／回执边界。覆盖 01003 原子 handoff，保留历史 Evidence。
- [ ] **PIQ-4 正式合同和验收归档** [REQ:FR-0102-001,FR-0102-002,FR-0102-003,FR-0102-004] [VERIFY:openapi-independent-audit-and-ci] 生成合同、候选归属、库存、独立 Audit 2、正式 CI 和真实发布报告。主线验收后给前端准确合同、题面身份与实际自动化证据。
