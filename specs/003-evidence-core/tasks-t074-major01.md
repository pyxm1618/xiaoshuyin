# 003 — 001/T074 MAJOR-01 有限执行任务

这是原 PR #347 / Phase 1 / 001/T074 的有限 003 子任务；不是新 Slice 或对历史完成证据的改写。003 `tasks.md` 的 T001–T078 及原 001/T074 保持冻结，本文件所有任务保持未勾选，task provenance registration 单独 NOT REGISTERED。

执行合同：`contracts/t074-conflict-serialization.md`。Spec Freeze 继承该合同列出的既有 Authority / 001 / 003 Blobs；独立补充 Audit 1 与 Planning Freeze、Owner 条件授权生效前不得修改生产代码。

## Task / Path / Evidence 绑定

| 任务 | Owner / 路径 | 直接验收 / 实物 |
| --- | --- | --- |
| T079 | 003；`tests/integration/consent-revoke-serialization.test.ts` | M01-A1–A5 的合法 RED，当前 Head / 实际 Blob / PG cycle 与结果，不计 setup 失败 |
| T080 | 003；仅 `packages/domain/src/evidence.ts::assignConflictGroup` | Family-before-UPDATE / 传播、锁内原 auth + refs、原 group 语义；实际 change-binding 精确追加现有 003 Owner |
| T081 | 003；同定向测试及 `tests/evidence/t074-consent-serialization/` | M01-A1–A5 GREEN、原 13 期待不变、当前 group / 回滚 / 隔离 / 拒绝顺序，类型及静态检查 |
| T082 | 原交付 PR #347 的阶段记录 | 新候选 Head / Base / merge base / tested parents + Tree、六项 CI / canonical artifact、原 Audit 2 定向关闭结论；Owner 决定合并 |

## Dependency-ordered Tasks

- [ ] T079 [REQ:FR-006;FR-010;FR-011;FR-017;V1-C22;V1-C28;001:FR-021] 在现有 T074 测试中追加 M01-A1–A5，只通过现有 API / 已批准内部 writer 建立成人来源及 Consent 版本依赖，不改原 13 期待；先取得合法 RED。 [VERIFY:冻结 Node/Bun + 隔离 PG 上的定向命令、Head/实际测试 Blob、真实 app-role wait/结果；M01-A1/A2 有真实缺陷而非 setup 错误；原始日志及规范化归档的 SHA-256]
- [ ] T080 [REQ:FR-006;FR-010;FR-011;FR-017;V1-C21;V1-C22;V1-C28;001:FR-021] Audit 1 PASS 后先安装已冻结 003 manifest entry，再仅修 assignConflictGroup 的 Family-first / 锁内 auth + refs；保留无锁拒绝优先级、条件 UPDATE 与原传播，实际三条生产路径绑定随实现同提交。 [VERIFY:精确生产 diff 仅 evidence.ts 新增有限补充；Owner/Planning Freeze 记录、现行 Ownership 匹配、无 Authority/registry/migration/其他 writer 变化；类型检查通过]
- [ ] T081 [REQ:FR-006;FR-010;FR-011;FR-017;V1-C22;V1-C28] 执行 M01-A1–A5 GREEN、直接受影响的原 T074 与 assignConflictGroup 拒绝 / 不可迁移回归，收敛测试和实现对合同的对应关系，不复验无关功能。 [VERIFY:真实 PG 输出、零 cycle/40P01/500、来源/group/lifecycle/review 精确断言、失败全事务回滚/同 refs 幂等/隔离/拒绝先于 fence、诊断清理；原 13 预期未改；类型/静态 gate]
- [ ] T082 [REQ:V1-C22;V1-C28;AGENTS:§3;specify:delivery-workflow] 正常推送原 PR347，新 Head 的六项 required CI / canonical 和实际 checkout 实物核验，再交原 Audit2 仅复核 MAJOR-01 delta，关闭后核验最终合并门禁；Owner 决定，开发 AI 不 merge。 [VERIFY:六项实际 SUCCESS、artifact/JSON/日志/Blobs、Head/Base/merge-base/tested parents/Tree、原独立定向 Audit2 PASS/发现0与review threads；未合入前不勾选任务，技术交付/注册/生产批准分别登记]
