# Slice 002 W1 普通开始验收

- [ ] T-W1-01 [REQ:FR-W1-01;FR-W1-02;FR-W1-03;U04;U05] PostgreSQL 18 核验普通开始不同池同 Family 并发、同键重试、权限制约、变更后重查、候选案兼容及零多余业务副作用。[VERIFY:`bunx vitest run tests/db/cases-primary-start.test.ts tests/db/cases-primary-concurrency.test.ts`]
- [ ] T-W1-02 [REQ:FR-W1-01;FR-W1-03;FR-W1-04;U04] 验证读合同回归、HTTP 形状和机械生成 OpenAPI/TypeScript。[VERIFY:`bun run openapi:check`] [VERIFY:`bunx vitest run tests/integration/openapi-cases.test.ts tests/integration/cases-authorization.test.ts`]

## 合并后验收证据

| 任务 | 结果 | 合并实现 PR 中的验证文件 |
| --- | --- | --- |
| T-W1-01 | 通过。独立连接池、事务及 Case/Event/Audit/Message 持久化计数已核验。 | `tests/db/cases-primary-start.test.ts` |
| T-W1-02 | 通过。请求模式、响应及旧调用方合同相容性已核验。 | `tests/domain/case-contracts.test.ts` · `tests/integration/openapi-cases.test.ts` |

- [实现 PR #240](https://github.com/pyxm1618/xiaoshuyin/pull/240)，实际合并来源 Head `13fc50a0e520eaf70f78379b166a0ad24c6723db`，合并提交 `142906ed6d5f1724b888d9f2ac974432f897b9b8`。 [合并 PR 差异](https://github.com/pyxm1618/xiaoshuyin/pull/240/files)
- 原独立 Audit 2 Head 为 `b6c15e15a4e4a76b77f16afc96da7e9fa5584e0e`。原审计员限域复核确认准确差异只有 Slice 017 的两条归属新增，W1 的实现、规格、测试及生成合同逐字节一致。合并来源和合并提交的 Git 树均为 `9ebb5a6f18d62dc8f6148b61894753eb5eca5f8f`。
- 最终原候选的隔离 PostgreSQL 18.6 验证为 82 项通过，独立 Audit 2 重跑 55 项通过。初始 RED 覆盖当时的五个 W1 场景。全套远端验证对实际合并来源及合并 Main 分别通过。 [合并来源 CI](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46351804316) · [合并来源 Spec Governance](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46351804301) · [合并 Main CI](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46353076271) · [合并 Main Spec Governance](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46353076252)
- 当前机器校验以 Slice 的 `tasks.md` 为清单。W1 两项位于已批准的补充清单，本证据直接绑定其 REQ/VERIFY 及上述来源。Canonical `tasks.md` 保持受治理保护的历史 blob `44f7d97a33a5826dc7e919817a9ab84d7f0b4391`。
