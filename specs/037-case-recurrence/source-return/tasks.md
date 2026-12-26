# 工作包（T3708–T3711；原037到T3707，无改原冻）
- [ ] T3708 独立计划 AI2：对照四权威、037旧冻、085真实所属、116受保护读型式，核同Account/Person双端current CASE_READ、返回语义及1个精确117；独立 Audit1 之后仅037私有开发。归属登记须独立先于正式产品合成，但非私有开发等待条件。
- [ ] T3709 开发：先用已有 tests/integration/case-recurrence.test.ts 的真实 loginWithLabel/createFamily、真实关闭、recur 过程复现冷重登缺来源。原字段七项/仅POST为已经检查过的静态基线，不代替实际 RED。实现117、037 service/route/strict schema；如现有有权实物可用于精确只读函数优先复用，不重造认证/审批。采用原普通PG角色和真实HTTP跑正反，保存最小不含敏感身份的证据，不得声明前端已接。
- [ ] T3710 独立审核：原真实链、同家庭主体错配、失效/删除、不再可见、过期、并发撤权、读零业务写、原创建不变。定向 tests/integration/case-recurrence.test.ts、tests/db/case-recurrence.test.ts、tests/integration/openapi-cases.test.ts、现有迁移/权限/definer精确库存，以及生成/静态契约检查；有实际错才调整受影响的精确断言。记录真实执行数量和未验（无真实家庭、无真机等）；无关迁移和冻结不改。
- [ ] T3711 长老唯一共享合成：在实时已接受integration/dot-v1合法基线合最新，保留旧业务字节和单037范围绑定；全新独立Audit2通过、源包SHA实际物化、正式PR及准确CI另行签，待单一合并窗口，不动Main与旧Draft。FE接点只读新GET，收到404不呈现前案链接；无旧A/旧键也能实际进入，是未来端到端验收而非本包宣称。
