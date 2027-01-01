# 008 中央组 C01（未实施）
- [ ] M1PF-C01-01 [REQ:U06,V1-C02,V1-C22,M1-PF-01,M1-PF-04] 先在原 integration 的真实 PG 受保护 test seam 建单一合成旧卡案与旧理解不可执行反例。 [VERIFY:problem-formulation-review-state-authority.test.ts、实际 Case/版本/Evidence/状态读回及基线 commit；旧内部保护不变，失败测试不改预期冒充绿。]
- [ ] M1PF-C01-02 [REQ:U06,V1-C04,V1-C32,M1-PF-02,M1-PF-04] 仅在 problem-formulations.ts 共享原 material-change 单写 helper；新增场景专用内部命令，候选无关 hash/预锁/slot、同事务 supplier 与旧/新资料校验。 [VERIFY:普通角色真实 PG 事务正反、原 review-state-authority、same-transaction、idempotency 回归；新后继和旧版精确、中央 phase/版本/审计、旧内部 hash 相同。]
- [ ] M1PF-C01-03 [REQ:V1-C02,V1-C03,V1-C22,V1-C32,M1-PF-03,M1-PF-04,M1-PF-05] 源权、精确版本竞争、双窗口、撤回、旧页、重试、迟到和失败回滚的真实对照。 [VERIFY:定向 Pg 并发/失败和 readback；同键单后继，同键异参零增量、失权不得返回旧内容；默认无权限/来源阻断；独立中央 C01 证据身份。]
- [ ] M1PF-C01-04 [REQ:U06,V1-C22,M1-PF-05] 守既有 008 公共读/纠正/异议/确认与中央状态，提供 012 内部接线合同。 [VERIFY:原三测试集、typecheck/guard、exact commit/tree；#526 实际合入后影响核对与 012 联合验收由 012。]

- [ ] M1PF-C01-R4 [REQ:U06,V1-C22,V1-C32,M1-PF-02,M1-PF-04] 在原 C01 内修研发期 R4 和真实 Session 结算阻断，不扩张评分/目标；有限止于可证明自动来源，手工补充差额另作可达流程核验。[VERIFY:普通角色真实 PG、当前/过期/重放、重复自动后继与手工对照、旧三组回归、guard:static 0 violations、类型/变更绑定/固定 G1 增量；实际人工待核例的不足保留。]

- [ ] M1PF-C02-01 [REQ:U06,V1-C02,V1-C04,V1-C22,M1-PF-02,M1-PF-03,M1-PF-04] 在既有 008/domain 只读来源与持锁中央写入中作可确证原人工纯追加和可继续重叠的最小真实分类/保留；复用旧 material-change、现权来源保护和R4时效；不造审批、第二写者或证据。 [VERIFY:真实同案原 corrections 生成并确认 v2、后改口、新旧真实DB/事件/版本；纯追加与重叠两正反并实际重新确认/纠正/异议/暂缓，失权或风险分别停步，重登及真实旧版本拒绝。]


- [ ] M1PF-C02-REF-01 [REQ:U06,V1-C02,V1-C04,V1-C22,V1-C32,M1-PF-02,M1-PF-03,M1-PF-04,M1-PF-05] 既有008 domain/service/route只做C02历史Ref原归属/记录与当前来源先核元数据、后精确正文，所有源/组/实际用途与真正会话权至物理结算；纯追加/真实重叠Referential presentation，不复制到新版本、证据、临床语义、审计或缓存，不改原一般权限、Phase4及旧无C02路线。 [VERIFY:真实普通PG+HTTP、原公开corrections/confirm后原v2真实创建记录与实际作者/时刻独立、v3实际 canonical DB、旧原语+新自动项、两类view/current/旧receipt、新Idempotency raw及精确业务审计、真正错误来源/时限/不可核/人不明的中性遮蔽、原标准回归。]
- [ ] M1PF-C02-REF-02 [REQ:U06,V1-C03,V1-C04,V1-C22,M1-PF-02,M1-PF-03,M1-PF-04,M1-PF-05] 原public current/corrections/dispute/confirm真实对本人C02 exact version操作，逻辑列表与基础候选分层，原样NOOP/实际新修订/真实明确删除/仅合法唯一引用经真实明确本人操作才处理，原归属、确认时刻及原待核保持，不自动默认为采用/撤回。 [VERIFY:双实际纯追加与重叠→PRESENTED_RECHECK→普通当前及真实本人确认/重登、另真实correction/dispute/暂缓、多次更正/删除不复活、同文多出处/不同真实actor错误不冒认；新旧receipt严格绑定实际版本、真实session/最终source release，普通non-C02原兼容。]
- [ ] M1PF-C02-REF-03 [REQ:U06,V1-C04,V1-C22,V1-C32,M1-PF-02,M1-PF-04,M1-PF-05] 区分真正当前必需源/整Consent用途失效和仅原旧version独有源撤回，原真实mandatory deps不减且合法当前自动理解不被附注全局封死。 [VERIFY:两独立真实合成案、撤前合法旧语/对应新旧精确refs与证据/旧receipt、撤回由原合法权威执行（非实验手改表），撤后各新旧GET/current/replay/confirm等真业务响应及DB、旧源无正文泄露/不复活、基础确实合法时仍可真实本人确认/纠正，若真实全部权限不足则整个受影响路径停止；物理等待/失权先后/期限实测，未证真实B即NOT VERIFIED不签C02。]
