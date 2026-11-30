# Slice 002 W1 普通开始验收

- [ ] T-W1-01 [REQ:FR-W1-01;FR-W1-02;FR-W1-03;U04;U05] PostgreSQL 18 核验普通开始不同池同 Family 并发、同键重试、权限制约、变更后重查、候选案兼容及零多余业务副作用。[VERIFY:`bunx vitest run tests/db/cases-primary-start.test.ts tests/db/cases-primary-concurrency.test.ts`]
- [ ] T-W1-02 [REQ:FR-W1-01;FR-W1-03;FR-W1-04;U04] 验证读合同回归、HTTP 形状和机械生成 OpenAPI/TypeScript。[VERIFY:`bun run openapi:check`] [VERIFY:`bunx vitest run tests/integration/openapi-cases.test.ts tests/integration/cases-authorization.test.ts`]
