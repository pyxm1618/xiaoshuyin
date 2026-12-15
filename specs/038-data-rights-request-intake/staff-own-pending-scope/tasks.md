# 038 原办理人重登任务

按顺序在 PR2 执行。测试文件沿用 tests/db 和 tests/integration 下的 data-request-scope-review-claim.test.ts。

- [ ] T3841 [REQ:U18] [REQ:V1-C21] [REQ:V1-C31] FR-01–03 按验收 1–3 先加失败用例，保存主线缺失视图的实际失败和旧列表基准。 [VERIFY:bunx vitest run tests/integration/data-request-scope-review-claim.test.ts tests/db/data-request-scope-review-claim.test.ts 核对失败位置和原因]
- [ ] T3842 [REQ:U18] [REQ:V1-C20] [REQ:V1-C28] [REQ:V1-C34] FR-02/03 实施 111 和领域读取。核对原链、同刻分页、跨案、撤销到期、换授、已核排除及零业务写。 [VERIFY:bunx vitest run tests/db/data-request-scope-review-claim.test.ts tests/db/migration-atomicity.test.ts 核对真实 PG18 升级与应用角色结果]
- [ ] T3843 [REQ:U18] [REQ:V1-C21] [REQ:V1-C27] [REQ:V1-C31] FR-01–03 接通严格参数、路由和服务，生成双件，核对错误、空页、跨视图游标、字段及缓存。 [VERIFY:bun run openapi:generate && bun run openapi:check && bunx vitest run tests/integration/openapi.test.ts tests/integration/data-request-scope-review-claim.test.ts]
- [ ] T3844 [REQ:U18] [REQ:V1-C33] [REQ:V1-C35] FR-01–03 留存同一合成申请从提交、接手、注销重登、找回、核定到本人重登的真实 HTTP 记录及读后撤权拒绝。 [VERIFY:bunx vitest run tests/integration/data-request-scope-review-claim.test.ts tests/integration/data-request-own-message-scope.test.ts 核对验收 1–3 脱敏回执、期限与数据库前后差异，跳过不计通过]
