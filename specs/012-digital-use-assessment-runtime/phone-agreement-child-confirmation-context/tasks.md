# Slice 12 手机使用约定孩子本人确认 | 任务

任务均为待实施。依次固定运行时闭环，生成并核对合同，然后提交确切候选证据。

- [ ] **T1225-C1 固定当前本人签署闭环** [REQ:PC-01,PC-02,PC-03,V1-C07,V1-C28,V1-C39,V1-D24,V1-D41,A4010,A4012] [VERIFY:pg-http-child-phone-agreement-current-confirmation]
  复用 `tests/integration/digital-use-vertical-convergence.test.ts` 的全待补条款和孩子本人确认，以及 `tests/integration/digital-use-runtime-hardening.test.ts` 的 A4012 双槽场景。先固定 RED。用真实 PostgreSQL 上的普通 app HTTP 请求和两个合成会话，在首次确认和新修订中仅从孩子按需响应取数字并提交。覆盖全待补、首签/已签、双签生效、仅剩 ACTIVE、旧 ACTIVE 与新修订并列、待复核、Safety Hold、正常切换造成案版本漂移、正常修订造成草案漂移、参与撤回或授权失效、管理方按需、读取零业务写。覆盖孩子先签后按需返回 `null`，原请求在原门禁通过时仍可依同键合法重放。测试可对照管理方 Case 版本断言数值正确，孩子签署的请求载荷只取本人读取。按 [Plan](plan.md) 在已有路由与服务补投影。
- [ ] **T1225-C2 冻结公开合同及兼容** [REQ:PC-01,PC-02,PC-04,V1-C27,V1-D26] [VERIFY:phone-agreement-openapi-child-context-and-default]
  在 `tests/integration/openapi.test.ts` 与现有 `tests/integration/openapi-runtime-drift.test.ts` 约束该 GET 的可选枚举、严格两键默认及按需字段类型，核原单读与 POST 的公开字段和既有错误。用运行时 HTTP 核按需缓存头、空值和数字。同步 Slice 12 镜像合同、`bun run openapi:generate` 生成 JSON 与 TypeScript，`bun run openapi:check` 后核 diff。
- [ ] **T1225-C3 提交候选验证证据** [REQ:PC-01,PC-02,PC-03,PC-04,V1-C27,V1-C28] [VERIFY:phone-agreement-verification-candidate]
  按已有 `bunx vitest run --allowOnly=false` 精确运行受影响的集成用例与合同文件，运行 `bun run typecheck`、`bun run openapi:check` 及仓库治理验证。改动测试时按既有 `node scripts/update-g1-case-inventory.mjs` 刷新受影响清单。记录当前候选实际 Head、变更路径、测试摘要与 CI 验证供独立 Audit 2。Draft 规划、技术验证和真实联调各按实际证据标记。
