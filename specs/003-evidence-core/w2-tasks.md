# Slice 003 W2 首份陈述验收

- [ ] T-W2-01 [REQ:FR-W2-01;FR-W2-02;FR-W2-03;U05] 真实 PostgreSQL 验证建案凭据、明确提交、来源及版本绑定、幂等竞争、权限和迁移兼容。[VERIFY:`bunx vitest run tests/db/initial-problem-statement.test.ts`]
- [ ] T-W2-02 [REQ:FR-W2-04;FR-W2-03;U05] 验证只读回执、丢失响应、未知、越权及版本失效，并验证 Zod 与正式生成合同兼容。[VERIFY:`bunx vitest run tests/db/initial-problem-statement.test.ts tests/integration/openapi-evidence.test.ts`] [VERIFY:`bun run openapi:check`]

## 合并后验收证据

| 任务 | 结果 | 实施 PR 中相应验证路径 |
| --- | --- | --- |
| T-W2-01 | 通过。真实 PostgreSQL 核验服务端 W1 创建凭据、本人/转述、事务去重、权限和版本核验。迁移 055 保留历史行，新增字段为空，重放保持零新迁移及数据、约束和对象一致。 | `tests/db/initial-problem-statement.test.ts` · `tests/db/evidence-schema.test.ts` · `tests/db/migration-case-primary-switch-upgrade.test.ts` |
| T-W2-02 | 通过。原键只读恢复、未知、损坏回执、会话轮换、越权、版本失效和生成合同等价性已核验。 | `tests/db/initial-problem-statement.test.ts` · `tests/integration/openapi-evidence.test.ts` |

- [实施 PR #246](https://github.com/pyxm1618/xiaoshuyin/pull/246) 实际合并来源 Head 为 `7643d8015745de7eed3081dced4ec45b577067a6`，合并提交为 `48202601d16aed4b56f968e4427d3b967fed1722`，两者 Git 树都为 `f250d11c9229cf11e337b67a619c0d06a0b3fb55`。 [实施差异](https://github.com/pyxm1618/xiaoshuyin/pull/246/files)
- 原独立 Audit 1 在已生效的 #243 归属基线签发 W2 开发准入。独立 Audit 2 通过，并绑定实际合并来源 Head。隔离 PostgreSQL 18.6 的实际来源 Head 验证应用 47 个迁移，通过 W2、Evidence schema 及历史升级/重放 21 项。原 RED 为 4 项，独立审计发现的会话轮换竞态另有 1 项 RED，修复后旧会话 401 且零写。合并来源六项检查均成功。 [来源 CI](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46368038612) · [来源 Spec Governance](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46368038506) · [合并 Main CI](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46377753549) · [合并 Main Spec Governance](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46377753544)
- 合并操作 `createCaseMessage` 与 `getInitialProblemStatementReceipt`。OpenAPI JSON blob `aa0ace337f09691c3c1a473b283497011f420de7`，SHA-256 `7cf17c14eff69a33d8006c7ca6315c8b1803e1c1f21ce2d450d5f42f9c54c9ee`。TypeScript blob `a9a6dce1747f53260fecd9039c030b332b151bcc`，SHA-256 `3f13e7271648b790f6f658f2dc6176b837686eeac149c3b86d64e1ebef393f05`。 [OpenAPI JSON](https://github.com/pyxm1618/xiaoshuyin/blob/48202601d16aed4b56f968e4427d3b967fed1722/packages/generated/openapi.json) · [生成 TypeScript](https://github.com/pyxm1618/xiaoshuyin/blob/48202601d16aed4b56f968e4427d3b967fed1722/packages/generated/openapi.d.ts)
- 当前机器校验以 Slice 的 `tasks.md` 为清单。W2 两项位于已批准专项附录，证据直接绑定其 REQ/VERIFY 及合并实现来源。Canonical `tasks.md` 保留历史 blob `469722dbb8d43f9502de50301bd4691e8de58411`。
