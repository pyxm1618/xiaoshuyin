# Tasks — Slice 37 从已结案历史发起关联新一轮

**Input** [Spec](spec.md)、[Plan](plan.md)、[Checklist](checklist.md)、[OpenAPI](contracts/case-recurrence-api.openapi.yaml)。**Gate** 按 #404 的冻结身份，在 Main 已有有效有限所有权并收到 Owner 开发授权后开唯一实施 PR。先执行 A 组。

## A — 无需 036 真实结案的首组

- [ ] T3701 [REQ:U20 V1-C01/C14/C20/C21/C28 FR-001/003/004 AS-01/02/04] 复核冻结 Blobs、真实 Main、085 的有限准入和现行 002/007/003/008/012 正常入口。先在隔离库用合成已结案 Case 作历史对照，运行 002 主案/候选、007 明示切换、003 首述和 008/012 同案评估。保存真实 HTTP 和 SQL 差异及合成来源标签。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/cases-create.test.ts tests/db/cases-primary-concurrency.test.ts tests/integration/case-primary-switch-happy.test.ts tests/db/initial-problem-statement.test.ts tests/integration/case-return-read.test.ts tests/integration/digital-use-runtime-hardening.test.ts；精确基线与来源记入 tests/evidence/case-recurrence.json]
- [ ] T3702 [REQ:U20 V1-C20/C21/C27/C28 FR-001/002/003/004 AS-01–04] 先添加合同断言和严格 DTO，验证唯一 POST、必填明确 intent/If-Match/Idempotency-Key、201 为建案时归属、401/404/409/422/5xx 及拒绝额外字段。测试沿用现有生成与比较设施，公开 DTO 定稿与授权测试可并行准备。运行时注册等正式 writer 与真实来源窄读取接好后启用。 [VERIFY:bunx vitest run --allowOnly=false tests/architecture/case-recurrence-boundary.test.ts tests/integration/openapi-cases.test.ts；冻结 YAML 与 DTO 拒绝向量，旧 operation 语义逐项保持；记录精确首次失败和最终生成回归]

## B — 受保护关联、事务和可控隔离验证

- [ ] T3703 [REQ:U20 V1-C13/C14/C21/C23/C28 FR-001/002/004 AS-01/03/04] 在 036 的实际 083 冻结写入上由原 owner 核对私有 Closure 最小字段和同物理事务读取权限。用一个 085 增加限定证明/关系写入、两端复合 FK、同案关联拒绝、FORCE RLS 与精确幂等表示。先写失败断言验证无证据、未授权、来源不一致、不可见关系和词表保全。运行角色不能将原表或关系当作无范围数据源。 [VERIFY:bunx vitest run --allowOnly=false tests/db/case-recurrence.test.ts tests/db/case-primary-switch-shared-vocabulary.test.ts tests/db/migration-atomicity.test.ts；空库和已填充升级、确切 083/085 SHA、受限 runtime、失败账本及重跑 0 new]
- [ ] T3704 [REQ:U20 V1-C01/C14/C20/C21/C25/C27/C28 FR-001/002/003/004 AS-01–04 SC-002] 按 Plan 锁序和 002/007 幂等接缝实现服务及唯一已授权 HTTP 注册。先测真实非 owner 角色的当前成人管理、错 Family/Case、权限失效、Closure 缺失/失败、同键异参和双连接先后，并逐点注入关系/事件/审计/回执故障、明确提交失败和已提交 ACK 丢失。实现后检查稳定重放、源案及结果案当前授权、既有主案 Safety/任务/随访零改动，以及合法新请求的唯一主线。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/case-recurrence.test.ts tests/integration/cases-scope.test.ts tests/integration/case-primary-switch-scope.test.ts tests/integration/case-primary-switch-idempotency.test.ts tests/integration/openapi-cases.test.ts；bun run openapi:generate；bun run openapi:check；真实 COMMIT 行差异与脱敏 TCP 响应]
- [ ] T3705 [REQ:U05/U20 V1-C01/C02/C14/C21/C25 FR-002/003/005 AS-01/02/04] 用清楚标记来源的隔离 fixture 验证候选拒绝直接首述/评估、Safety 阻断 007、获准明示切换后只在新案提交 CASE_SCOPED 首述，并拒绝旧案凭据、无新证据和陈旧版本。同一家已存首述、评估和方案按原路径及原权限读取。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/case-recurrence.test.ts tests/integration/case-return-read.test.ts tests/db/initial-problem-statement.test.ts tests/integration/digital-use-runtime-hardening.test.ts；新旧 Case SQL 差异，现行 GET 合同和 A1001 归属]

## C — 真实后端联验和候选交付

- [ ] T3706 [REQ:U05/U20 V1-C01/C13/C14/C21/C23/C25/C28 FR-001–005 AS-01–04 SC-001/002] 用真实 036 `CloseCase(USER_WITHDREW)` 写出旧案，再从实际认证 HTTP 走 037 → 现有 Case GET → 必要时 007 → 003 首述 → 008/012 评估。对比旧案 Closure/Outcome（含合法 UNKNOWN）与旧业务，证明真实主案和候选两路。取证撤权、真实结案与复发争同一 Family 锁、创建及回执失败时的真实来源和行差异。其他理由由对应关闭 owner 产生正例；未形成来源的分支保持 NOT VERIFIED。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/case-recurrence.test.ts tests/db/case-recurrence.test.ts tests/integration/case-caregiver-closure.test.ts；记录同一实际 083/085、真实会话、原命令生产事实与历史逐项等值，保存在 tests/evidence/case-recurrence.json]
- [ ] T3707 [REQ:U20 V1-C01/C14/C23/C27/C28 FR-001–005 AS-01–04 SC-001/002] 对最终合格 Main 收敛共享文件及 081–085 账本，保留旧 G1 项身份和批准的迁移/契约增量。依据实际候选完成证明，记录独立 Audit 2、Owner 决定、Main 后验证和独立的任务登记、资料权利接线及生产批准。 [VERIFY:bun run typecheck；bun run guard:static；bun run openapi:check；bun run verify-all；正式 CI 和 Spec Governance、G1、精确 Head/Base/Tree/run/attempt 及真实验收证据]

## Dependencies & Execution Order

T3701/02 在有效准入和开发授权后先行。T3703 需 036 确认 083 Closure 字段、权限和语义。T3704 为 085、授权服务和运行态注册的唯一收口，T3705 用隔离证据检验原入口，T3706 以 036 真实 writer 和 085 狭义源读取联验。编号和共享合并继续用原窗口。084 只影响编号和注册合并次序；035 与 #370 对本轮首个真实 Closure 供给无前置。T3707 使用最终合格基线。

## Completion Contract

按实际正常入口、运行角色、不同提交先后和数据库事实交付，保留失败、缺失或跳过的验证。开发及真实家庭验收以后续证据为准，遵循 [登记与发布政策](../../.specify/README.md#delivery-task-registration-and-release)。
