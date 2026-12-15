# RD-01–04 · tasks

## 016

- [ ] T1615 在 T1710 提供受信创建操作后接通新建与后继，保持普通创建和重放，逐项核对定义与来源，回归终态及家庭禁用。 [REQ:RD-01,RD-02,RD-04,V1-C37] [VERIFY:TEST tests/integration/reviewed-definition-creation.test.ts PG18 实际服务、跨人读取、伪造与回填拒绝、后继及原 016 回归，按 reviewed-definition-acceptance.md A/C/D]

## 017

- [ ] T1710 先立红例及 108 受信创建和发布约束，再联合 T1615 接入精确评审、授权保护、默认复读和原子发布。 [REQ:RD-01,RD-02,RD-03,RD-04,V1-C34,V1-C35,V1-C37,V1-X01] [VERIFY:TEST tests/professional-knowledge-reviewed-definition.integration.test.ts PG18 双迁移、双连接竞争、隔离观察、失败回滚、重放、原 017 回归及 016 reviewed-definition-acceptance.md A–D]
