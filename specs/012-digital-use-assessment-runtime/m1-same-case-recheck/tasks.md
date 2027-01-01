# 012 任务 D01 / D02（未实施）
- [ ] M1DU-D01-01 [REQ:U06,V1-C02,V1-C22,01003,M1-DU-01,M1-R01,M1-R02,M1-R03,M1-R04] 继承已复现准确基线失败，补齐真实四案且不得拼接后续目标成功；上游未合仅做独立严校验测试设计。 [VERIFY:实际 #526 合入树/既有复现与定向 red；真实隔离 PG 的同案 A2010 阻断状态、所有独立家庭 id 证据。]
- [ ] M1DU-D01-02 [REQ:U06,V1-C04,V1-C22,01003,M1-DU-03,M1-DU-05,M1-R05,M1-R07] route/service/schema 增精确 opt-in GET 与 01003 受权 POST 意图；兼容旧请求，不写 GET、不再答题。 [VERIFY:真实 API 路由/shape、old/no-view/after-advice、默认拒绝与旧会话用例；新 GET 零业务写，旧 HTTP 遮蔽，现权复核及旧页返回。]
- [ ] M1DU-D01-03 [REQ:U06,V1-C02,V1-C04,V1-C32,01002,01003,M1-DU-02,M1-DU-04,M1-R05,M1-R06] 仅在 #526 真合入后以 C01 内部接点连入当前 012 确定性 candidate 与原分流，核所有合法依赖/当前源；正常后继才允许原明确确认与继续。 [VERIFY:真实普通角色 PG、四组同案新旧版本、正常分歧/严重/双F/无题/拒答、合法终止回原案；旧业务节点序及旧总结/Goal 失效，不错把 A2010 当确认。]
- [ ] M1DU-D01-04 [REQ:U06,V1-C22,V1-C32,M1-DU-05,M1-R07] 真实并发/幂等/失权/冷重登/旧页/迟到，按原合同映射已知业务拒绝。 [VERIFY:两个窗口与撤回顺序、同键单后继/异参不推进、真实 PG rollback、现权重读；并检查 seed/openapi 旧客户端接口兼容。]
- [ ] M1DU-D01-05 [REQ:V1-C22,V1-C32,M1-DU-03,M1-DU-04] 收敛真实 OpenAPI 生成/适用 inventory 与 scope 证据，提交精确合并候选，不重复 CI。 [VERIFY:openapi:generate/openapi:check、typecheck、guard:static、定向回归、Spec/Change/G1/适用正式 CI、新独立 Audit2 和 Owner 决定。]
- [ ] M1DU-D02-01 [REQ:U06,U07,V1-C04,V1-C22,M1-DU-03,M1-DU-04,M1-R01,M1-R02,M1-R03,M1-R04,M1-R05,M1-R06,M1-R07] FE 另仓先正式同步真实合入生成合同，再沿现有 FE003/004/005/006 验收实际组件；本仓不改 FE。 [VERIFY:真实前端组件→候选 API→隔离 PG，冷开与退出重登回同案同版本，A2010 与同版目标明确确认到 PLANNING；合法退出或拒绝不能强推；保留实际请求、读库和 UI 证据。]
