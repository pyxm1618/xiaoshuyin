# Slice 12 回到同一个案后确认原首述 | 任务

规划下列任务均待实施证据。依次为 RC-T1、RC-T2、RC-T3。产品代码、测试及生成件进入同一 Mode A Draft 的后续实施阶段。

- [ ] **RC-T1 证明旧源与原子确认** [REQ:RC-01,RC-03,RC-04,U05,V1-D01,V1-C28] [VERIFY:pg18-http-return-w2-confirmation]
  在 `tests/integration/digital-use-return-initial-statement-confirmation.test.ts` 用普通 app role 的真实 PG18/TCP HTTP 固定原观察 RED。通过 START_PRIMARY、W2、实际切换得到 A v1→v3。证明旧流仍退回原拒绝，新模式持锁复核后同案 v4 A1001；逐行对照旧 W2、Case、A1001、目标、现有事件/审计及幂等收据。覆盖相同/不同键并发、两种与切走交错的顺序、授权/来源/目标与门禁失效、同键异载荷、初始化失败整体回滚和重试。逐项查证真实状态码、零越界写、原始来源保留。生产路径遵循 [Plan](plan.md#3-落地范围与归属)。
- [ ] **RC-T2 换会话恢复选择并复用回访动作** [REQ:RC-02,RC-04,V1-C21,V1-C27] [VERIFY:pg18-http-return-action-and-openapi]
  复用 RC-T1 的完整路径，家长换会话并清空本地状态后从真实 HTTP 获取目标，覆盖单一和多个可辨合格目标、无可披露目标、同名或无名的辨认状态。验证来源仅为 001 当下有权的家庭成员与称呼。现行不可辨、撤回或名单变化后失效的对象，直接指定 ID 亦不能触发新确认。对照无 opt-in 的原七字段、已选正向动作、错误目标/权限/Consent/Safety 等无动作及真实故障。锁序证明撤回或切走先发生则动作不可用，读取先完成也须在 POST 复验。验证 GET 零业务写、原 W2 回执语义和既有 no-store。追加两个 operation 的契约核验于 `tests/integration/openapi-cases.test.ts` 与 `tests/integration/openapi.test.ts`（补齐评估入口的现有 403 范围失败文档），同步 `specs/002-case-core/contracts/cases-api.openapi.yaml`、`specs/012-digital-use-assessment-runtime/contracts/digital-use-assessment-api.openapi.yaml`。运行 `bun run openapi:check`。
- [ ] **RC-T3 回归与候选证据** [REQ:RC-01,RC-02,RC-03,RC-04,RC-05,V1-C28] [VERIFY:existing-start-return-and-a2001-regressions]
  同环境靶向运行 RC-T1 新测试及 `tests/integration/case-return-read.test.ts`、`tests/integration/digital-use-runtime-hardening.test.ts`、`tests/integration/digital-use-canonical-no-model.test.ts`、`tests/integration/problem-formulations-same-transaction.test.ts` 和 `tests/integration/problem-formulations-h01-idempotency.test.ts` 中对应场景。确认正常当前 W2、已起评恢复和 legacy 无 W2 都通过，既有首述回执、切换、A2001 W 与零额外业务写均有证据。新增或改动测试以现有 G1 updater 刷新相应库存，提交实际 `.specify/change-bindings`、typecheck、OpenAPI、候选治理和正式 CI 证据供独立 Audit 2。既有任务完成标记继续按原证据引用。
