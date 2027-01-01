# 008 中央组 C01（未实施）
- [ ] M1PF-C01-01 [REQ:U06,V1-C02,V1-C22,M1-PF-01,M1-PF-04] 先在原 integration 的真实 PG 受保护 test seam 建单一合成旧卡案与旧理解不可执行反例。 [VERIFY:problem-formulation-review-state-authority.test.ts、实际 Case/版本/Evidence/状态读回及基线 commit；旧内部保护不变，失败测试不改预期冒充绿。]
- [ ] M1PF-C01-02 [REQ:U06,V1-C04,V1-C32,M1-PF-02,M1-PF-04] 仅在 problem-formulations.ts 共享原 material-change 单写 helper；新增场景专用内部命令，候选无关 hash/预锁/slot、同事务 supplier 与旧/新资料校验。 [VERIFY:普通角色真实 PG 事务正反、原 review-state-authority、same-transaction、idempotency 回归；新后继和旧版精确、中央 phase/版本/审计、旧内部 hash 相同。]
- [ ] M1PF-C01-03 [REQ:V1-C02,V1-C03,V1-C22,V1-C32,M1-PF-03,M1-PF-04,M1-PF-05] 源权、精确版本竞争、双窗口、撤回、旧页、重试、迟到和失败回滚的真实对照。 [VERIFY:定向 Pg 并发/失败和 readback；同键单后继，同键异参零增量、失权不得返回旧内容；默认无权限/来源阻断；独立中央 C01 证据身份。]
- [ ] M1PF-C01-04 [REQ:U06,V1-C22,M1-PF-05] 守既有 008 公共读/纠正/异议/确认与中央状态，提供 012 内部接线合同。 [VERIFY:原三测试集、typecheck/guard、exact commit/tree；#526 实际合入后影响核对与 012 联合验收由 012。]

- [ ] M1PF-C01-R4 [REQ:U06,V1-C22,V1-C32,M1-PF-02,M1-PF-04] 在原 C01 内修研发期 R4 和真实 Session 结算阻断，不扩张评分/目标；有限止于可证明自动来源，手工补充差额另作可达流程核验。[VERIFY:普通角色真实 PG、当前/过期/重放、重复自动后继与手工对照、旧三组回归、guard:static 0 violations、类型/变更绑定/固定 G1 增量；实际人工待核例的不足保留。]

- [ ] M1PF-C02-01 [REQ:U06,V1-C02,V1-C04,V1-C22,M1-PF-02,M1-PF-03,M1-PF-04] 在既有 008/domain 只读来源与持锁中央写入中作可确证原人工纯追加和可继续重叠的最小真实分类/保留；复用旧 material-change、现权来源保护和R4时效；不造审批、第二写者或证据。 [VERIFY:真实同案原 corrections 生成并确认 v2、后改口、新旧真实DB/事件/版本；纯追加与重叠两正反并实际重新确认/纠正/异议/暂缓，失权或风险分别停步，重登及真实旧版本拒绝。]
