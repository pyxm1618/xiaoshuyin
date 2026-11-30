# Slice 003 W2 首份陈述验收

- [ ] T-W2-01 [REQ:FR-W2-01;FR-W2-02;FR-W2-03;U05] 真实 PostgreSQL 验证建案凭据、明确提交、来源及版本绑定、幂等竞争、权限和迁移兼容。[VERIFY:`bunx vitest run tests/db/initial-problem-statement.test.ts`]
- [ ] T-W2-02 [REQ:FR-W2-04;FR-W2-03;U05] 验证只读回执、丢失响应、未知、越权及版本失效，并验证 Zod 与正式生成合同兼容。[VERIFY:`bunx vitest run tests/db/initial-problem-statement.test.ts tests/integration/openapi-evidence.test.ts`] [VERIFY:`bun run openapi:check`]
