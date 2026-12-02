# Tasks: Case 核心地基（`cases` / `case_events` / 单一主要 Case）

**Feature**: `specs/002-case-core/spec.md`
**Plan / 契约基线**: `plan.md`、`research.md`、`data-model.md`、`contracts/**`、`quickstart.md`、`checklists/requirements-quality.md`
**Branch**: `feat/002-case-core`
**Tasks 生成时 Head（historical）**: `1fc82c97e687bb73cb3048bb92240805f34880da`
**Post-Slice1 reconciliation Base Head**: `9ac76f7e8e1640d5e5a448faa062296bd65443f9`
**Audit I remediation Base Head**: `f9a454b207e038622bb61b9da4cb0bbf7a1385a5`
**Latest main at reconciliation**: `ee9d07e059566884e0329fb0eb4a4ab9dbf8ea83`
**旧 merge base**: `ed0d5fbee8c6764be704da8d80fb27ad2172222b`
**Ahead / Behind（`origin/main...HEAD`）**: 39 / 4（remediation base `f9a454b`）
**Docs baseline**: `Docs/V1产品需求.md` v3.3、`Docs/V1技术设计.md` v3.8
**阶段**: Audit I remediation（2026-11-07）。只修 Audit I 确认的 **3 HIGH + 1 MEDIUM + 1 LOW**；不改产品语义、不改业务代码、不 merge main、不进入 Implement。

> **两种语境，不得混用（重要）**
> - **Current = Post-Slice1 Reconciliation Execution（T088–T100，全部 `[ ]`）**：唯一有效的当前执行状态；必须在新 Head 上重新执行并保留真实输出。
> - **Historical = T001–T087（`[x]` 旧基线记录）**：**NOT VALID AS CURRENT FINAL EXECUTION STATUS**；旧 390 tests / 旧 CI / 旧 Converge 仅作历史证据。
> - **阶段顺序**：Specify → Clarify → Plan → Checklist → Tasks → 审计一 → Implement → 独立 Converge（审计二）。本回合只做 Audit I remediation，完成即停止，交新的 Audit I re-audit。
> - **本轮结束状态**：`SLICE 2 DEPENDENCY RECONCILIATION HIGH-04 REMEDIATION COMPLETE — READY FOR FINAL AUDIT I RE-AUDIT`（见文末）。
> - **Current execution 结束状态**：`IMPLEMENT COMPLETE — READY FOR INDEPENDENT CONVERGE`（由 T100 输出）。

> **任务格式**：`- [ ] T### [P] [REQ:<上游 ID / 章节>] <动作、文件/目录、前置依赖、完成条件> [VERIFY:<真实命令或证据>]`
> 历史任务可能保留 `[x]`，但仅表示旧基线记录，不是当前状态。
> `[P]` 仅表示：在所列前置全部完成后，与同批次其它 `[P]` 任务无文件冲突、无未完成依赖，可并行执行。
> 每个任务必须同时具备 `[REQ:...]` 与 `[VERIFY:...]`；缺少任一项即无效。

---

## 0A. Post-Slice1 Dependency Gate（2026-11-07，强制顺序）

> 本轮是 **Plan / Contract reconciliation**，不改业务代码、不执行 merge。下列 8 项是下一阶段开发 AI 的前置门禁：

| # | Gate | 当前状态 |
|---|---|---|
| 1 | Slice 1 Final Audit II PASS | **已满足** |
| 2 | Slice 1 merged `main`（`ee9d07e`） | **已满足** |
| 3 | Slice 1 post-merge CI PASS | **已满足** |
| 4 | merge latest `main` into `feat/002-case-core` | **下一阶段执行**（普通 merge，禁止 rebase / force push） |
| 5 | resolve shared-infrastructure conflicts | **下一阶段执行** |
| 6 | preserve Slice 1 Final guarantees | **下一阶段执行** |
| 7 | adapt Slice 2 idempotency contract to `Idempotency-Key` header | **下一阶段执行** |
| 8 | full regression | **下一阶段执行** |

若 4–8 任一未完成：`BLOCKED — SLICE 1 IMPLEMENTATION DEPENDENCY`。禁止用旧基线证据宣称完成。

---

## Current Post-Slice1 Reconciliation Execution Tasks（T088–T100；全部初始 `[ ]`）

> 本节是**当前唯一有效的执行状态**。它 supersede 下方 Historical T001–T087 的 `[x]` 完成状态。
> T088–T100 全部保持 `[ ]`，直到下一阶段开发 AI 真正执行并保留真实输出。任何旧 390 tests / 旧 CI / 旧 Converge PASS 都不能替代本节任务。

- [x] T088 [REQ:plan:G2;Gate4] 在 `feat/002-case-core` 上执行**普通 merge** 最新 `origin/main`（`ee9d07e`），禁止 rebase / force push；冲突按「Slice 1 Final 优先、Slice 2 增量保留」解决；记录 merge commit SHA（依赖 §0A Gate 1–3 PASS） [VERIFY:`git fetch origin`；`git merge origin/main`；`git merge-base --is-ancestor origin/main HEAD` 退出 0；`git status --short` clean]
- [x] T089 [REQ:plan:G3/G4;Gate5] 核对 merge 后共享基础设施已按 Final 收敛：`authorize.ts` 使用 `AuthorizeFacts`、`authz.ts` 存在、`idempotency.ts` 使用 `Idempotency-Key` header、`schemas.ts` 为 `z.strictObject`、`app.ts` 使用 `runtime-env.ts`、`error-handler.ts` 保留 Final 全码、`openapi-generate.mjs` / `openapi-check.mjs` 使用 `openapi-spec.ts`（依赖 T088） [VERIFY:`rg "AuthorizeFacts|readIdempotencyKey|loadRuntimeConfig|requestLogSerializer|buildOpenApiDocument" packages/authorization/src/authorize.ts apps/server/api/src/idempotency.ts apps/server/api/src/app.ts apps/server/api/src/openapi-spec.ts`；`rg "dev-secret-key-for-testing|inline swagger|family.createdByPersonId" apps/server/api/src packages/authorization/src` 为空；`bun run typecheck` 通过]
- [x] T090 [REQ:plan:D-6;Gate6] reconcile authorization adapter：只在 `apps/server/api/src/authz.ts` 的 `FamilyActionRequest` 增加可选 `caseId`；Case route 调用 `requireFamilyAction(tx, { accountId, personId, familyId, action, purpose, resource, caseId? })`；由 `authz.ts` 内部读取 `AuthorizeFacts` 并构造 `authorize({ actor, product, family, case, resource, action, purpose, facts })`；**不得**在 route 构造 facts / authorize 输入、不得新建 `authorizeCase()`、不得绕过 `requireFamilyAction`（依赖 T089） [VERIFY:`rg "requireFamilyAction|caseId" apps/server/api/src/routes/cases.ts apps/server/api/src/authz.ts`；`rg "AuthorizeFacts|authorize\(" apps/server/api/src/routes/cases.ts` 为空；`bunx vitest run tests/domain/authorization.test.ts tests/domain/case-authorization.test.ts` 全绿]
- [x] T091 [REQ:plan:D-5.1;R1;Gate7] reconcile CASE_CREATE transport：Case route 使用 `readIdempotencyKey(req)` 读取 `Idempotency-Key` header（8–128）；`CreateCaseRequest` 为 strict 空业务对象；删除 body `idempotencyKey`；OpenAPI 同步 header parameter（依赖 T090） [VERIFY:`rg "readIdempotencyKey|Idempotency-Key" apps/server/api/src/routes/cases.ts`；`rg "idempotencyKey" apps/server/api/src/routes/cases.ts packages/contracts/src/schemas.ts` 仅为「不得包含 / 拒绝字段」或注释；`bunx vitest run tests/integration/cases-idempotency.test.ts` 全绿]
- [x] T092 [REQ:plan:D-11.1;D-11.2;Gate7] reconcile CASE_CREATE storage：`caseIdempotencyKeyBytes(logicalKey)` 使用 UTF-16LE；`reserveIdempotency` 写入 `idempotency_key = NULL`、`idempotency_key_bytes = $3`、`ON CONFLICT DO NOTHING`；`getReservedIdempotency` 先按 bytea 查 `FOR SHARE`，未命中且 key 为 text-safe 时兼容 legacy text 行（`idempotency_key = $3 AND idempotency_key_bytes IS NULL`）；`completeIdempotency` 按 bytea 回填；保留 `003` representation CHECK / bytea unique / legacy text compatibility；**不得**删除 `003`、不得把 CASE_CREATE 改回 text、不得修改 Slice 1 六命令 text path（依赖 T091） [VERIFY:`rg "idempotency_key_bytes|utf16le|ON CONFLICT DO NOTHING|legacy" packages/domain/src/cases.ts`；`rg "idempotency_key_bytes|idempotency_keys_key_representation_check|idempotency_scope_key_bytes" db/migrations/003_case_idempotency_key_bytes.sql`；`bunx vitest run tests/db/case-idempotency-representation.test.ts tests/integration/cases-idempotency-identity.test.ts` 全绿]
- [x] T093 [REQ:plan:R9;Gate5] reconcile runtime schemas：采用 Slice 1 Final `z.strictObject` 基线，六个既有命令请求体不含 `idempotencyKey`；只追加 `CreateCaseRequest`（strict、无业务字段）、`CaseResponse`、`CaseListResponse`、`CaseStatus`、`CasePhase`（依赖 T089） [VERIFY:`rg "idempotencyKey" packages/contracts/src/schemas.ts` 为空；`bunx vitest run tests/domain/case-contracts.test.ts` 全绿；`bun run typecheck` 通过]
- [x] T094 [REQ:plan:R7;Gate6] reconcile app / runtime / logging：保留 `loadRuntimeConfig` / `createWechatProvider` / `requestLogSerializer` / logger redact / `buildApp({ env, loggerStream })`；只追加 `registerCaseRoutes`；不得恢复硬编码 secret fallback 或无条件 fake provider（依赖 T089） [VERIFY:`rg "loadRuntimeConfig|requestLogSerializer|createWechatProvider|registerCaseRoutes" apps/server/api/src/app.ts`；`rg "dev-secret-key-for-testing" apps/server/api/src/app.ts` 为空；`bunx vitest run tests/integration/runtime-env.test.ts tests/integration/log-privacy.test.ts` 全绿]
- [x] T095 [REQ:plan:R8;Gate5] reconcile OpenAPI：扩展 `apps/server/api/src/openapi-spec.ts` 的 `buildOpenApiDocument()` 加入 Case operations；`openapi-generate.mjs` 调用该 builder；`openapi-check.mjs` 执行 frozen YAML ↔ runtime semantic equivalence；`package.json` 使用 `bun` 调用；不得 hand-edit generated artifact（依赖 T093） [VERIFY:`bun run openapi:generate`；`bun run openapi:check` 输出 semantic equivalence PASS；`git diff --name-only -- packages/generated/` 仅 `openapi.json` / `openapi.d.ts`；`rg "Idempotency-Key|CreateCaseRequest|createCase|listCases|getCase" apps/server/api/src/openapi-spec.ts`]
- [x] T096 [REQ:plan:Project-Structure;Gate8] reconcile test setup / guard / scripts：复用 `tests/setup/api.ts`；`guard-static.mjs` 保留 Final 全部 guard 并追加 `cases` / `case_events`；`db-evidence.mjs` / `coverage-audit.mjs` 保留 Final 断言并做 Slice 2 增量；`package.json` 脚本对齐 `bun`（依赖 T089） [VERIFY:`rg "tests/setup/api.ts" tests/integration`；`bun run guard:static` 输出 `PASS (0 violations)`；`bun run db:evidence` PASS；`bun run coverage:audit` 输出 001 + 002 覆盖]
- [x] T097 [REQ:plan:Verification-Plan;Gate8] full regression：`bun run typecheck`、`bun run guard:static`、`bunx vitest run tests/domain`、`bunx vitest run tests/db`、`bunx vitest run tests/integration`、`bunx vitest run`；要求 `0 failed` / `0 skipped`（依赖 T090–T096） [VERIFY:全部命令退出 0；输出 `0 failed` / `0 skipped`；归档真实输出]
- [x] T098 [REQ:plan:Verification-Plan;Gate8] migration / DB evidence：`bun run db:migrate` 两次（首次 APPLY、第二次全 SKIP）；`bun run db:evidence` PASS（依赖 T092） [VERIFY:两次 `db:migrate` 输出；`db:evidence` PASS；`schema_migrations` 记录一致]
- [x] T099 [REQ:plan:Verification-Plan;plan:G10;Gate8] **Final evidence + `FINAL_IMPLEMENTATION_HEAD` CI verification**：完成 OpenAPI / coverage / verify-all / governance 验证后，在所有 reconciliation 业务实现、migration、tests、generated artifacts 已 commit 并 push 到 `origin/feat/002-case-core` 的前提下，记录 **`FINAL_IMPLEMENTATION_HEAD`**，并为该 SHA 验证 `.github/workflows/ci.yml` 的一次完整执行：5 个 job 必须全部 SUCCESS —— **Static Checks / Unit Tests / DB Migration / Integration Tests / Contract**。不得用旧 Slice 2 CI、旧 Head CI、main CI、planning Head CI、部分 jobs、pending / cancelled / skipped / neutral 替代。必须保存：`FINAL_IMPLEMENTATION_HEAD` SHA、CI run ID / URL、CI headSha、5 项 job status；并证明 **CI headSha == `FINAL_IMPLEMENTATION_HEAD`**（依赖 T095 / T097） [VERIFY:`bun run openapi:generate` 两次 `shasum -a 256 packages/generated/openapi.json packages/generated/openapi.d.ts` 一致；`bun run openapi:check` PASS（frozen YAML ↔ runtime semantic equivalence）；`bun run coverage:audit` 输出 FR 25/25、SC 11/11、Acceptance 18/18、missing 0；`node scripts/verify-all.mjs --archive` PASS；`node .specify/scripts/validate-governance.mjs` 与 `node .specify/scripts/tests/run-governance-tests.mjs` PASS；记录 `FINAL_IMPLEMENTATION_HEAD=$(git rev-parse HEAD)`，此时 `git rev-parse origin/feat/002-case-core` 等于该 SHA（bookkeeping closeout 尚未发生）；`gh run list --workflow ci.yml --commit "$FINAL_IMPLEMENTATION_HEAD" --limit 5` 找到该 SHA 的 completed run；`gh run view <run-id> --json headSha,status,conclusion,jobs` 断言 `headSha == FINAL_IMPLEMENTATION_HEAD`、`status == completed`、`conclusion == success`、`jobs` 恰为 5 项且每项 `conclusion == success`；保存 run ID / URL 与 5 项 job status]
- [x] T100 [REQ:plan:Verification-Plan;plan:G10;AGENTS:§5;MEDIUM-01] implementation reconciliation closeout（两层验证）：**A. Implementation verification（对象 = `FINAL_IMPLEMENTATION_HEAD`）**：确认 ① `bun run typecheck` PASS；② `bun run guard:static` PASS；③ `bunx vitest run tests/domain` PASS；④ `bunx vitest run tests/db` PASS；⑤ `bunx vitest run tests/integration` PASS；⑥ `bunx vitest run` PASS；⑦ `0 failed` / `0 skipped`；⑧ `bun run db:migrate` #1 APPLY PASS、#2 SKIP PASS；⑨ `bun run db:evidence` PASS；⑩ `bun run openapi:generate` determinism PASS；⑪ `bun run openapi:check` PASS；⑫ coverage FR 25/25、SC 11/11、Acceptance 18/18；⑬ `node scripts/verify-all.mjs --archive` PASS；⑭ governance validator PASS、self-test PASS；⑮ **CI 5/5 PASS**（Static Checks / Unit Tests / DB Migration / Integration Tests / Contract），且 **CI headSha == `FINAL_IMPLEMENTATION_HEAD`**；⑯ remaining implementation gap = 0。**不要求 CI headSha == `FINAL_CLOSEOUT_HEAD`。** **B. Closeout verification**：A 全部成立后，允许一次**纯 bookkeeping closeout commit**（只把 T088–T100 标记 `[x]` 并记录 CI evidence）；生成 `FINAL_CLOSEOUT_HEAD=$(git rev-parse HEAD)`；验证 `origin/feat/002-case-core == FINAL_CLOSEOUT_HEAD`；`git merge-base --is-ancestor "$FINAL_IMPLEMENTATION_HEAD" "$FINAL_CLOSEOUT_HEAD"` exit 0；`git diff --name-only "$FINAL_IMPLEMENTATION_HEAD".."$FINAL_CLOSEOUT_HEAD"` 仅包含允许的 bookkeeping/evidence 文件（优先 `specs/002-case-core/tasks.md`，以及明确列出的既有 Slice 2 closeout evidence 文件）；business code / migration / runtime tests / contracts / frozen planning semantics changes = 0；`git status --short` clean。**不得要求 `CI(FINAL_CLOSEOUT_HEAD)` 作为 T100 前置**；若 GitHub 自动触发，仅作 supplemental evidence。不得 merge main、不得宣布 Slice 2 PASS / CLOSED（依赖 T098 / T099） [VERIFY:A：最终报告逐项列出 ①–⑯ 的真实输出与证据；`gh run view <run-id> --json headSha,status,conclusion,jobs` 断言 `headSha == FINAL_IMPLEMENTATION_HEAD`、`status=completed`、`conclusion=success`、5 项 job 全部 success。B：记录 `FINAL_CLOSEOUT_HEAD=$(git rev-parse HEAD)`；`git rev-parse origin/feat/002-case-core` == `FINAL_CLOSEOUT_HEAD`；`git merge-base --is-ancestor "$FINAL_IMPLEMENTATION_HEAD" "$FINAL_CLOSEOUT_HEAD"` exit 0；`git diff --name-only "$FINAL_IMPLEMENTATION_HEAD".."$FINAL_CLOSEOUT_HEAD"` 仅 bookkeeping/evidence；`git diff --name-only "$FINAL_IMPLEMENTATION_HEAD".."$FINAL_CLOSEOUT_HEAD" -- apps packages db tests/domain tests/db tests/integration scripts .github Docs specs/001-family-identity-core specs/002-case-core/spec.md specs/002-case-core/plan.md specs/002-case-core/contracts` 为空；`git status --short` clean；不要求 `gh run` 对 `FINAL_CLOSEOUT_HEAD` 绿色]

### Current Dependency Chain（T088–T100）

```text
T088 → T089 → T090 → T091 → T092
             ↘ T093 → T095
             ↘ T094
T090–T096 → T097
T092 → T098
T095 / T097 → T099
T098 / T099 → T100
```

- `T088` 是唯一入口（merge）；未完成前 `T089–T100` 不得执行。
- `T090`（授权）、`T093`（schemas）、`T094`（app/runtime）在 `T089` 后可并行准备，但 `T091` 依赖 `T090`，`T095` 依赖 `T093`。
- `T097`（full regression）必须等实现类任务 `T090–T096` 全部完成。
- `T098`（migration evidence）依赖 `T092`（bytea storage）。
- `T099`（OpenAPI / coverage / verify-all / governance + `FINAL_IMPLEMENTATION_HEAD` CI 5/5）依赖 `T095` / `T097`。
- `T100`（closeout）只能在 `T098` / `T099` 全 PASS 后执行；A 层核验 `FINAL_IMPLEMENTATION_HEAD` 的 CI 5/5，B 层核验 `FINAL_CLOSEOUT_HEAD` 的 ancestry / allowed diff / remote sync / clean tree。

### Closeout Head Semantics（HIGH-04 冻结）

#### 1. `FINAL_IMPLEMENTATION_HEAD`

定义：所有 Slice 2 implementation reconciliation 的业务实现、migration、tests、generated artifacts、verification artifacts 已完成，并已经 commit + push，但尚未做最终 Tasks/evidence bookkeeping closeout 的 commit SHA。它是**唯一 required CI 验证对象**。

必须满足：

```text
CI headSha == FINAL_IMPLEMENTATION_HEAD
Static Checks       SUCCESS
Unit Tests          SUCCESS
DB Migration        SUCCESS
Integration Tests   SUCCESS
Contract            SUCCESS
```

即 **5 / 5 SUCCESS**。

#### 2. `FINAL_CLOSEOUT_HEAD`

定义：在 `FINAL_IMPLEMENTATION_HEAD` 的 CI 5/5 PASS 之后，仅用于记录完成状态、CI evidence、Task checkbox 和最终 closeout evidence 的**纯 bookkeeping commit Head**。

允许：

```text
FINAL_CLOSEOUT_HEAD != FINAL_IMPLEMENTATION_HEAD
```

这是正常且预期的。

#### 3. 正式 ancestry

```bash
git merge-base --is-ancestor \
  "$FINAL_IMPLEMENTATION_HEAD" \
  "$FINAL_CLOSEOUT_HEAD"
```

必须 `exit 0`。

#### 4. Closeout diff 允许范围

`FINAL_IMPLEMENTATION_HEAD..FINAL_CLOSEOUT_HEAD` 只允许 **bookkeeping / completion evidence changes**：

- `specs/002-case-core/tasks.md`
- 明确列出的既有 Slice 2 closeout evidence 文件（若存在）

**明确禁止**：`apps/**`、`packages/**`、`db/**`、`tests/domain/**`、`tests/db/**`、`tests/integration/**`、`scripts/**`、`.github/**`、`Docs/**`、`specs/001-family-identity-core/**`、`specs/002-case-core/spec.md`、`specs/002-case-core/plan.md`、`specs/002-case-core/contracts/**`，以及 migration、business implementation、runtime schema、authorization、idempotency implementation、OpenAPI implementation、test assertions、CI workflow、frozen planning semantics。

#### 5. 有限状态证明

```text
H1 = FINAL_IMPLEMENTATION_HEAD
CI(H1) = 5/5 PASS

H2 = FINAL_CLOSEOUT_HEAD
H1 ancestor-of H2
H1..H2 = bookkeeping only

origin/feat/002-case-core = H2
working tree = clean

T088–T100 = [x] 在 H2 中稳定成立
```

不会要求 `CI(H2) == H2` 作为再次勾选 T100 的前置；required CI 只锚定 `FINAL_IMPLEMENTATION_HEAD`。

#### 6. Independent Converge 输入

- 审计对象：`FINAL_CLOSEOUT_HEAD`（branch Head）。
- 代码级 CI evidence 锚定：`FINAL_IMPLEMENTATION_HEAD`。
- 审计 AI 必须验证：
  - `CI headSha == FINAL_IMPLEMENTATION_HEAD`；
  - `FINAL_IMPLEMENTATION_HEAD` ancestor of `FINAL_CLOSEOUT_HEAD`；
  - `FINAL_IMPLEMENTATION_HEAD..FINAL_CLOSEOUT_HEAD` diff 仅 bookkeeping/evidence。

---

## Historical Implementation Record — T001–T087（NOT VALID AS CURRENT FINAL EXECUTION STATUS）

> 下列 T001–T087 的 `[x]` **仅表示旧基线（merge base `ed0d5fb`）上的历史实现记录**，不是当前 Post-Slice1 Final 的执行状态。
> 特别是：T002（旧 merge）、T081（旧 full regression）、T084（旧 CI）、T087（旧 final handoff）均已失效；当前对应任务为 **T088 / T097 / T099 / T100**。
> 旧 390 tests / 旧 CI / 旧 Converge 输出 = historical evidence only；不得作为当前 Slice 2 结论。

## 0. Implement Gate（hard prerequisite — historical execution context）

> 以下 11 项是 `plan.md` §0.2 的 G1–G11。**任一失败即停止**，不得在 Slice 2 私建替代基础设施。
> 失败文案固定为：`BLOCKED — SLICE 1 IMPLEMENTATION DEPENDENCY`；G11 失败固定为：`BLOCKED — SLICE 1 CURRENT FAMILY SEMANTICS NOT STABLE`。

- [x] T001 [REQ:plan:G1] 现场验证 G1：Slice 1 已正式合并到 main；记录 `<slice1-final-head>`、`origin/main` 实际 SHA 与判定结果（依赖 ∅） [VERIFY:`git fetch origin` 后执行 `git merge-base --is-ancestor <slice1-final-head> origin/main` 退出 0；保留两条 SHA 输出]
- [x] T002 [REQ:plan:G2] 现场验证 G2：在 `feat/002-case-core` 上**普通 merge** 最新 `origin/main`，禁止 rebase / force push；冲突按正常 merge 解决后重跑 governance 与测试并普通 push（依赖 T001） [VERIFY:`git merge-base --is-ancestor origin/main HEAD` 退出 0；`git status --short` clean；`git log --oneline -1` 为 merge / fast-forward 记录]
- [x] T003 [REQ:plan:G3] 现场验证 G3：Slice 1 final schema / migration 与 Plan 假设一致：`families.created_by_person_id NOT NULL UNIQUE`、`family_members` UNIQUE、`business_audit_events` / `idempotency_keys` 列与 CHECK 真实存在、`schema_migrations` 记录一致（依赖 T002） [VERIFY:`psql "$MIGRATION_DATABASE_URL" -c "\d families" -c "\d family_members" -c "\d business_audit_events" -c "\d idempotency_keys"` 输出逐项核对；`SELECT filename FROM schema_migrations ORDER BY filename` 与 Slice 1 文件一致]
- [x] T004 [REQ:plan:G4] 现场验证 G4：`authorize()` final shape 可增量扩 Case，且现有 Family / Consent 行为测试 green（依赖 T002） [VERIFY:`bunx vitest run tests/domain/authorization.test.ts tests/domain` 全绿；记录 `Action` / `Purpose` / `case` 维度现状]
- [x] T005 [REQ:plan:G5] 现场验证 G5：`withRlsTransaction` 签名仍为 `(pool, {familyId, accountId, personId, purpose}, fn)` 且事务内 `set_config(..., true)`；`xiaoshuyin_app` 对 `families` 具备 `UPDATE`（`SELECT ... FOR UPDATE` 前提）（依赖 T002） [VERIFY:`rg "export async function withRlsTransaction" apps/server/api/src/db/tx.ts`；`psql -c "SELECT has_table_privilege('xiaoshuyin_app','families','UPDATE')"` 返回 t]
- [x] T006 [REQ:plan:G6] 现场验证 G6：`idempotency_keys` final behavior 全绿：同 key 同 hash → 原结果；同 key 异 hash → 409（shared contract）；身份级 RLS；lookup / insert / replay 均在 identity 上下文事务内（依赖 T002） [VERIFY:`bunx vitest run tests/domain/idempotency-hash.test.ts tests/integration/idempotency.test.ts`（存在即运行）；并记录 `rg "pool.query|withIdentityTransaction|withRlsTransaction" apps/server/api/src/routes/families.ts` 的实际上下文]
- [x] T007 [REQ:plan:G7] 现场验证 G7：`business_audit_events` final structure 全绿：`event_type` / `resource_type` 为 reviewed CHECK、family 级 RLS、追加语义可用（依赖 T002） [VERIFY:`psql -c "\d business_audit_events"`；`SELECT policyname, tablename FROM pg_policies WHERE tablename='business_audit_events'` 输出]
- [x] T008 [REQ:plan:G8] 现场验证 G8：RLS / roles / cross-family tests 全绿：`relrowsecurity` / `relforcerowsecurity`、`rolbypassrls=false`、owner 非 app、无上下文零行、跨家庭零行（依赖 T002） [VERIFY:`bunx vitest run tests/db/rls.test.ts tests/db/roles.test.ts` 全绿；保留查询输出]
- [x] T009 [REQ:plan:G9;R1] 现场验证 G9：Slice 1 Final 的 OpenAPI 由 `apps/server/api/src/openapi-spec.ts` 构建，且 `openapi:check` 执行 **frozen YAML ↔ runtime semantic equivalence**；幂等键 transport 为 **`Idempotency-Key` header**（`readIdempotencyKey`）。R1 已在 Plan reconciliation 更新为 header；本任务确认 Final 形状，不再触发额外 Plan Review（依赖 T002） [VERIFY:`bun run openapi:check` PASS；`rg "readIdempotencyKey|Idempotency-Key" apps/server/api/src/idempotency.ts`；`rg "idempotencyKey" packages/contracts/src/schemas.ts` 在 Slice 1 六命令中为空；记录 header 结论]
- [x] T010 [REQ:plan:G10] 现场验证 G10：Slice 1 final CI 全 job green、independent converge PASS；`package.json` 引用的验证脚本真实存在（依赖 T002） [VERIFY:CI workflow run 链接 5/5 success；converge 报告无未解决 gap；`ls scripts/db-migrate.mjs scripts/guard-static.mjs scripts/openapi-generate.mjs scripts/openapi-check.mjs`]
- [x] T011 [REQ:plan:G11] 现场验证 G11：current Family 解析具备确定性；对属于 ≥2 Family 的 actor 重复请求结果一致且可解释；不得依赖无 `ORDER BY` 的 `rows[0]`（依赖 T002） [VERIFY:至少 5 次 `GET /api/v1/families/current` 结果一致；`rg "getCurrentFamily|ORDER BY" packages/domain/src/repository.ts apps/server/api/src/routes/families.ts` 显示确定性依据；失败即 `BLOCKED — SLICE 1 CURRENT FAMILY SEMANTICS NOT STABLE`]
- [x] T012 [REQ:plan:0.2] Gate 判定与阻断协议：逐项记录 G1–G11 结果；任一失败按固定文案停止，**不得开始 T013**（依赖 T003–T011） [VERIFY:11 项结果清单；失败项现场输出与 `BLOCKED` 文案；全部 PASS 才允许进入 Phase 1]

---

## Phase 1 — Baseline Alignment（Gate 通过后，只读对齐，不重新设计 Slice 1）

目标：确认最终 migration 编号、既有 CHECK 真实约束名、contracts / authorize / error handler / current Family / CI 脚本的真实形状，并确定 Case 数据访问边界。只做必要 baseline alignment。

> **Implement base 记录**：进入 Phase 1 之前（T013 执行前），Implement AI 必须记录 `IMPLEMENT_BASE_SHA=$(git rev-parse HEAD)` 并归档到 T085 证据链。T085 的所有 diff 分类都以该 SHA 为基线，**不以 `origin/main` 为基线，也不要求 diff 为 0**。

- [x] T013 [REQ:plan:D-11;FR-002] 确定 Slice 2 reviewed migration 文件名与编号：读取 `db/migrations/`，按 Slice 1 final 实际编号取下一个序号，命名为 `<next-after-slice1-final>_case_core.sql`；不修改 `001_initial_schema.sql`（依赖 T012） [VERIFY:`ls db/migrations` 输出；目标文件名在仓库中不存在；`git diff --name-only origin/main -- db/migrations/001_initial_schema.sql` 为空]
- [x] T014 [P] [REQ:plan:D-11;data-model:§4.3/§5.4] 读取 `pg_constraint` 确认 `business_audit_events.event_type`、`business_audit_events.resource_type`、`idempotency_keys.command_type` 的真实约束名；不得假设默认名（依赖 T012） [VERIFY:`SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid IN ('business_audit_events'::regclass,'idempotency_keys'::regclass)` 输出真实名字]
- [x] T015 [P] [REQ:plan:G9;§27A] 确认 `packages/contracts/src/schemas.ts` 当前 shape 与导出方式；确认新增 Case schema 不修改既有 schema（依赖 T012） [VERIFY:`rg "export const" packages/contracts/src/schemas.ts`；`git diff --name-only origin/main -- packages/contracts/src/schemas.ts` 当前为空]
- [x] T016 [P] [REQ:plan:G4;D-6] 确认 Slice 1 Final `authorize()` 与 `authz.ts` 的真实形状：结构化 `AuthorizeFacts`、结构化 `Resource` 对象、`case: null`、`family: { familyId }`、`basis = { membership, manager, purpose }`；记录 `decideFamilyAction` / `requireFamilyAction` / `denyToError`（依赖 T012） [VERIFY:`rg "AuthorizeFacts|familyCreatedByPersonId|decideFamilyAction|requireFamilyAction" packages/authorization/src/authorize.ts apps/server/api/src/authz.ts`；`bunx vitest run tests/domain/authorization.test.ts` 绿]
- [x] T017 [P] [REQ:plan:D-6.5] 确认 `error-handler.ts` 当前错误码映射；确认 `CASE_NOT_FOUND` / `CASE_ACCESS_DENIED` 尚不存在，既有 `CURRENT_FAMILY_NOT_FOUND` / `VALIDATION_ERROR` / `IDEMPOTENCY_PAYLOAD_MISMATCH` 存在（依赖 T012） [VERIFY:`rg "CASE_|CURRENT_FAMILY_NOT_FOUND|VALIDATION_ERROR|IDEMPOTENCY_PAYLOAD_MISMATCH" apps/server/api/src/plugins/error-handler.ts` 输出]
- [x] T018 [P] [REQ:plan:D-6.5;R5] 确认 current Family 的调用点与错误码：`getCurrentFamily`、`CURRENT_FAMILY_NOT_FOUND`；Case 端点复用同一语义，不定义第二套 Family 错误码（依赖 T012） [VERIFY:`rg "getCurrentFamily|CURRENT_FAMILY_NOT_FOUND" apps packages tests` 输出]
- [x] T019 [P] [REQ:plan:G10] 确认 CI 与验证脚本真实存在且命令名与 `quickstart.md` 一致（依赖 T012） [VERIFY:`ls scripts/db-migrate.mjs scripts/guard-static.mjs scripts/openapi-generate.mjs scripts/openapi-check.mjs`；`jq .scripts package.json`]
- [x] T020 [P] [REQ:plan:D-1.2;guard:R4] 确定 Case 数据访问归属：所有 `cases` / `case_events` SQL 放在 `packages/domain`（建议新增 `packages/domain/src/cases.ts`），`apps/` 路由只调用 repository；不新建第二套 scope checker（依赖 T012） [VERIFY:`rg "FAMILY_TABLES" scripts/guard-static.mjs` 确认 R4；设计约束记录：`apps/` 内不得出现 `FROM cases` / `INTO cases` / `UPDATE cases`]

---

## Phase 2 — Failing Tests（RED，test-first；只写测试，不写实现）

目标：在 migration 与实现之前，先定义可执行的结构 / 权限 / 授权 / 契约 / scope 期望。每个 RED 任务必须记录“失败原因是目标产物尚不存在”，不得把环境故障当 RED。

- [x] T021 [P] [REQ:FR-001;FR-002;FR-003;FR-013;CHK080] 新增 `tests/db/cases-schema.test.ts`：断言两表存在；`cases` 列集合恰为 `id, family_id, created_by_person_id, status, phase, is_primary, version, created_at, updated_at`；`case_events` 列集合恰为 `id, family_id, case_id, actor_account_id, event_type, metadata, occurred_at`；两表 `id` 默认 `uuidv7()`；`case_status` / `case_phase` 词汇与顺序；`UNIQUE (id, family_id)`；`cases_one_primary_open_per_family` partial unique 谓词；`version >= 1`；`title/summary/description/problem_description` 不存在（依赖 T013、T014、T020） [VERIFY:`bunx vitest run tests/db/cases-schema.test.ts` 运行并预期 RED；失败原因是目标 schema 不存在，保留输出]
- [x] T022 [P] [REQ:FR-011;CHK055;CHK057] 新增 `tests/db/cases-rls.test.ts`：两表 `relrowsecurity=true`、`relforcerowsecurity=true`；`xiaoshuyin_app` 非 owner、`rolbypassrls=false`；无 `app.family_id` → SELECT 0 行 / INSERT 拒绝；错误 Family → 0 行；正确 Family → 只见本 Family；RLS 不含 manager 判定（依赖 T013、T020） [VERIFY:`bunx vitest run tests/db/cases-rls.test.ts` 预期 RED，保留输出]
- [x] T023 [P] [REQ:FR-001;FR-014;CHK068] 新增 `tests/db/cases-events-metadata.test.ts`：`case_events_metadata_shape_check` 存在；合法 `{primary:true,version:1}` 通过；额外 key（title / description / PII）、非 object、缺 key、空对象、非 boolean `primary`、非 integer-compatible `version`、`version < 1` 均被拒；`event_type` 仅 `CASE_CREATED`（依赖 T013、T014） [VERIFY:`bunx vitest run tests/db/cases-events-metadata.test.ts` 预期 RED，保留输出]
- [x] T024 [P] [REQ:FR-006;FR-007;SC-002;场景3] 新增 `tests/db/cases-primary-concurrency.test.ts`：真实 PostgreSQL 多连接、同 Family、两个不同 idempotency key 并发；期望两条 Case 均成功、一个 `is_primary=true`、一个 `false`、`is_primary AND status <> 'CLOSED'` 计数 = 1、每条各 1 条 `case_event` / `business_audit_event`（依赖 T013、T020） [VERIFY:`bunx vitest run tests/db/cases-primary-concurrency.test.ts` 预期 RED（表不存在），保留输出]
- [x] T025 [P] [REQ:FR-011;CHK055;CHK066;CHK088] 扩展 `tests/db/roles.test.ts`：保留原 10 表断言；新增 `cases` / `case_events` 的 owner 检查；新增独立断言：`xiaoshuyin_app` 对两表仅有 `SELECT, INSERT`（`UPDATE` / `DELETE` 必为 false）；`case_status` / `case_phase` `USAGE=true`；**不得**把新表塞进原四权限循环，不得删除旧断言（依赖 T013、T014） [VERIFY:`bunx vitest run tests/db/roles.test.ts` 预期 RED（新表不存在），保留输出]
- [x] T026 [P] [REQ:FR-011;CHK055] 扩展 `tests/db/rls.test.ts`：表计数 9→11、policy 计数 9→11；保留逐表 FORCE 断言；新增 `cases_family_scope` / `case_events_family_scope` 的 `USING` / `WITH CHECK` 断言；不得改成宽松 wildcard（依赖 T013） [VERIFY:`bunx vitest run tests/db/rls.test.ts` 预期 RED（计数仍为 9），保留输出]
- [x] T027 [P] [REQ:FR-002;FR-003;plan:G10] 扩展 `tests/db/migration-repro.test.ts`：enum 8→10、table 10→12、policy 9→11；新增 `case_status` / `case_phase` 枚举值断言；保留旧断言与第二次 apply no-op 检查；不得删除任何旧断言（依赖 T013） [VERIFY:`bunx vitest run tests/db/migration-repro.test.ts` 预期 RED（计数与枚举不匹配），保留输出]
- [x] T028 [P] [REQ:FR-012;§8.5] 扩展 `tests/domain/idempotency-hash.test.ts` 的 shared contract 用例：`CASE_CREATE` canonical context 为 `{familyId: verifiedCurrentFamilyId, body: {}}`；`Idempotency-Key` header、`actor` / `command_type` 不进入 hash；same scope key + different `request_hash` → `MISMATCH` → 映射 `409 IDEMPOTENCY_PAYLOAD_MISMATCH`；不改原结果；不得换 actor、伪造 Family 或新增无意义 body 字段（依赖 T015） [VERIFY:`bunx vitest run tests/domain/idempotency-hash.test.ts` 预期 RED（repository/service contract 未实现），保留输出]
- [x] T029 [P] [REQ:FR-008;FR-009;D-6.2] 新增 `tests/domain/case-authorization.test.ts` RED：manager allow（`facts.familyCreatedByPersonId === actor.personId`）；非 manager deny `NOT_FAMILY_MANAGER`；`facts.membership === false` deny `NOT_FAMILY_MEMBER`；`family=null` → `FAMILY_CONTEXT_REQUIRED`；`purpose != FAMILY_MANAGEMENT` → `UNSUPPORTED_PURPOSE`；unknown action → `UNSUPPORTED_ACTION`；`CASE_CREATE` / `CASE_LIST` + `case != null` → `UNSUPPORTED_DIMENSION`；`CASE_READ` + `case == null` → `CASE_CONTEXT_REQUIRED`；resource 与 family / case 不一致 → `NOT_FAMILY_MEMBER`；非 Case 动作 `case != null` 仍 `UNSUPPORTED_DIMENSION`（依赖 T016） [VERIFY:`bunx vitest run tests/domain/case-authorization.test.ts` 预期 RED，保留输出]
- [x] T030 [P] [REQ:FR-015;FR-016;FR-017;§28.3] 新增 `tests/domain/case-contracts.test.ts` RED：`CreateCaseRequest` strict 且**无业务字段**（不包含 `idempotencyKey`）；`idempotencyKey` / `familyId` / `createdByPersonId` / `creator` / `status` / `phase` / `primary` / `isPrimary` / `version` / `title` / `summary` / `description` / `problemDescription` 均拒绝；`CaseResponse` 恰为 `id,status,phase,primary,version,createdAt,updatedAt`；`CaseListResponse` 为 `{items}`；`CaseStatus` / `CasePhase` 完整词汇（依赖 T015） [VERIFY:`bunx vitest run tests/domain/case-contracts.test.ts` 预期 RED，保留输出]
- [x] T031 [P] [REQ:FR-005;FR-018;FR-020;SC-008] 新增 `tests/integration/cases-scope.test.ts` RED：路由枚举恰为 3 条 Case 端点；不存在 `/cases/current`、pause、resume、switch-primary、close、recurrences、messages、assessments、participants；DB introspection 不存在 `case_participants`、`assertions`、`observations`、`problem_formulations`、`scene_node_states`、`scene_artifacts`、`dialogue_messages`、Safety / Plan / Task / Notification 表；`cases` 无禁止列；`case_events.event_type` 仅 `CASE_CREATED`（依赖 T013、T017、T020） [VERIFY:`bunx vitest run tests/integration/cases-scope.test.ts` 预期 RED，保留输出]

---

## Phase 3 — Reviewed Migration（单一文件，**全串行**；中途不得 apply）

> 本 Phase 的 T032–T041 **全部编辑同一份 `<next-after-slice1-final>_case_core.sql`**，任务之间禁止并行。为保持 reviewed migration 的原子性，**不得在每个任务中途运行 `bun run db:migrate`**；只在 T042 一次性 apply 到空 schema 测试库。
> 顺序严格冻结：enum → `cases` → `cases` 自身约束 → `cases` 索引 → `case_events` → `case_events` 索引 / metadata CHECK → ENABLE/FORCE RLS → policies → GRANT → 既有 CHECK 扩展。

- [x] T032 [REQ:FR-003;data-model:§1] 在 `<next-after-slice1-final>_case_core.sql` 写入 `CREATE TYPE case_status`（OPEN, WAITING, PAUSED, LOST_CONTACT, SAFETY_HOLD, CLOSED）与 `CREATE TYPE case_phase`（INTAKE, ASSESSMENT, PROBLEM_FORMULATION, GOALS, PLANNING, EXECUTION, REVIEW, MAINTENANCE, CLOSED），顺序严格照 §6.1 / §6.2（依赖 T031） [VERIFY:`rg -n "CREATE TYPE case_status|CREATE TYPE case_phase" <next-after-slice1-final>_case_core.sql` 显示两类型先于任何 `CREATE TABLE`]
- [x] T033 [REQ:FR-001;FR-002;FR-004;data-model:§2.1] 接着写入 `CREATE TABLE cases`：9 列（`id uuid PK DEFAULT uuidv7()`、`family_id uuid NOT NULL`、`created_by_person_id uuid NOT NULL`、`status case_status NOT NULL`、`phase case_phase NOT NULL`、`is_primary boolean NOT NULL`、`version integer NOT NULL`、`created_at timestamptz NOT NULL DEFAULT now()`、`updated_at timestamptz NOT NULL DEFAULT now()`）；**不得**增加 title / summary / description / problem_description / 任何内容列（依赖 T032） [VERIFY:`rg -n "CREATE TABLE cases"` 位置在 enum 之后；列清单逐项核对 `data-model.md` §2.1]
- [x] T034 [REQ:FR-006;FR-013;data-model:§2.2] 为 `cases` 添加自身约束：`PRIMARY KEY (id)`、`UNIQUE (id, family_id)`（`cases_id_family_key`）、`CHECK (version >= 1)`（`cases_version_check`）、`family_id` FK `families(id) ON DELETE RESTRICT`、`created_by_person_id` FK `persons(id) ON DELETE RESTRICT`（依赖 T033） [VERIFY:`rg -n "cases_id_family_key|cases_version_check|REFERENCES families|REFERENCES persons"` 输出；`UNIQUE (id, family_id)` 先于任何 `case_events` 复合 FK]
- [x] T035 [REQ:FR-006;FR-007;data-model:§2.2] 为 `cases` 建索引：`cases_one_primary_open_per_family`（`UNIQUE (family_id) WHERE is_primary AND status <> 'CLOSED'`）、`cases_family_list_idx`（`family_id, is_primary DESC, created_at ASC`）、`cases_family_status_idx`（`family_id, status`）（依赖 T034） [VERIFY:`rg -n "cases_one_primary_open_per_family|WHERE is_primary AND status"` 谓词与 `data-model.md` §2.2 一致]
- [x] T036 [REQ:FR-001;FR-014;data-model:§3.1] 接着写入 `CREATE TABLE case_events`：`id uuid PK DEFAULT uuidv7()`、`family_id uuid NOT NULL`、`case_id uuid NOT NULL`、`actor_account_id uuid NOT NULL`、`event_type text NOT NULL CHECK (event_type IN ('CASE_CREATED'))`、`metadata jsonb NOT NULL`（无默认值）、`occurred_at timestamptz NOT NULL DEFAULT now()`；含 `case_events_case_family_fk` 复合 FK `(case_id, family_id) REFERENCES cases (id, family_id)`、`case_events_actor_fk` → `accounts(id)`（依赖 T035） [VERIFY:`rg -n "CREATE TABLE case_events|case_events_case_family_fk|REFERENCES cases"` 输出；复合 FK 在 `cases` 的 `UNIQUE (id, family_id)` 之后]
- [x] T037 [REQ:FR-014;CHK068;data-model:§3.2] 为 `case_events` 建索引 `case_events_case_time_idx`、`case_events_family_time_idx`，并写 `case_events_metadata_shape_check`：JSON object、key 集合恰为 `{primary, version}`、`primary` boolean、`version` integer-compatible 且 `>= 1`、无默认值；不得引入通用 JSON Schema engine（依赖 T036） [VERIFY:`rg -n "case_events_metadata_shape_check|jsonb_typeof|metadata - 'primary' - 'version'"` 输出；CHECK 表达式逐项对齐 `data-model.md` §3.2]
- [x] T038 [REQ:FR-011;data-model:§6.1] 对 `cases` 与 `case_events` 执行 `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`（依赖 T037） [VERIFY:`rg -n "ENABLE ROW LEVEL SECURITY|FORCE  ROW LEVEL SECURITY"` 输出两表各两行]
- [x] T039 [REQ:FR-011;data-model:§6.2] 建 policies：`cases_family_scope`（`USING (family_id = app_family_id())` / `WITH CHECK` 同左）、`case_events_family_scope`（同左）；不在 policy 中加入 manager / participant / purpose 判定（依赖 T038） [VERIFY:`rg -n "CREATE POLICY cases_family_scope|CREATE POLICY case_events_family_scope|app_family_id"` 输出]
- [x] T040 [REQ:FR-011;CHK088;data-model:§6.4] GRANT：`xiaoshuyin_app` 对 `cases` / `case_events` 只授予 `SELECT, INSERT`（**不授予 UPDATE / DELETE**）；对 `case_status` / `case_phase` 授予 `USAGE`（依赖 T039） [VERIFY:`rg -n "GRANT SELECT, INSERT ON cases|GRANT USAGE ON TYPE case_status"` 输出；不得出现 `GRANT UPDATE` / `GRANT DELETE` 新表行]
- [x] T041 [REQ:plan:D-11;data-model:§4.3/§5.4] 最后扩展既有 CHECK 白名单：用 **T014 查到的真实约束名** 对 `business_audit_events.event_type` / `resource_type`、`idempotency_keys.command_type` 执行 `DROP CONSTRAINT` + `ADD CONSTRAINT`，加入 `CASE_CREATED` / `CASE` / `CASE_CREATE`；不新增列、不建第二套审计 / 幂等表（依赖 T040） [VERIFY:`rg -n "DROP CONSTRAINT|ADD CONSTRAINT|CASE_CREATED|CASE_CREATE"` 输出；约束名与 T014 记录一致]
- [x] T042 [REQ:FR-002;FR-011;CHK084] 在**空 schema 测试库**一次性应用 migration 并让 DB RED 测试转绿：`bun run db:migrate` 一次 APPLY；第二次全 SKIP；`tests/db/cases-schema.test.ts`、`cases-rls.test.ts`、`cases-events-metadata.test.ts`、`cases-primary-concurrency.test.ts` 的结构部分、`roles.test.ts`、`rls.test.ts`、`migration-repro.test.ts` 转绿（依赖 T041、T021–T027） [VERIFY:`bun run db:migrate` 输出 APPLY 与 Migration complete；再次运行全 SKIP；`bunx vitest run tests/db/cases-schema.test.ts tests/db/cases-rls.test.ts tests/db/cases-events-metadata.test.ts tests/db/roles.test.ts tests/db/rls.test.ts tests/db/migration-repro.test.ts` 全绿]

---

## Phase 4 — Domain / Contracts Implementation（GREEN；不同文件可并行）

目标：实现纯函数与 repository 基础设施，让 domain RED 转绿；不实现路由，不改变既有 Family / Consent 行为。

- [x] T043 [P] [REQ:FR-023;FR-024;plan:D-6.5;R7] 在 `apps/server/api/src/plugins/error-handler.ts` 保留 Slice 1 Final 全部错误码（含 `FORBIDDEN` / `NOT_FAMILY_MEMBER` / `NOT_FAMILY_MANAGER` / `CURRENT_FAMILY_AMBIGUOUS`）与 generic 500 / 日志白名单；只追加 `CASE_NOT_FOUND: 404`、`CASE_ACCESS_DENIED: 403`；不新增 Family 错误码（依赖 T017） [VERIFY:`rg "CASE_NOT_FOUND|CASE_ACCESS_DENIED|NOT_FAMILY_MANAGER|CURRENT_FAMILY_AMBIGUOUS|INTERNAL_ERROR" apps/server/api/src/plugins/error-handler.ts`；`bun run typecheck` 通过]
- [x] T044 [P] [REQ:FR-008;FR-009;plan:D-6.2] 在 Slice 1 Final 的 `packages/authorization/src/authorize.ts` 上增量扩展：`Action` 加 `CASE_CREATE` / `CASE_LIST` / `CASE_READ`；`Resource` 加 `{ type: 'CASE'; familyId; caseId }`；`AuthInput.case` 改为 `{ caseId: string } | null`；**保持** `family: { familyId }` 与 `facts: AuthorizeFacts`；manager 判定使用 `facts.familyCreatedByPersonId`；Case 动作要求 `facts.membership === true`；`DenyReason` 加 `CASE_CONTEXT_REQUIRED`；按 D-6.2 顺序 fail-closed；**不新建 `authorizeCase()`**；非 Case 动作保持 Final 行为（依赖 T029、T016） [VERIFY:`bunx vitest run tests/domain/case-authorization.test.ts tests/domain/authorization.test.ts` 全绿]
- [x] T045 [P] [REQ:FR-015;FR-016;FR-017;§28.3] 采用 Slice 1 Final 的 `packages/contracts/src/schemas.ts`（`z.strictObject`，六命令无 body `idempotencyKey`）作为基线；只追加 `CreateCaseRequest`（strict 且**无业务字段**）、`CaseResponse`、`CaseListResponse`、`CaseStatus`、`CasePhase`；不保留旧字段名或旧 body key（依赖 T030、T015） [VERIFY:`bun run typecheck`；`bunx vitest run tests/domain/case-contracts.test.ts` 绿；`rg "idempotencyKey" packages/contracts/src/schemas.ts` 在 Case schema 中为空]
- [x] T046 [P] [REQ:FR-012;§8.5] 在 `packages/domain/src/idempotency.ts` 的 `IdempotencyCommandType` 加入 `CASE_CREATE`；不改变 `canonicalJson` / `hashPayload` / `decideIdempotency` 语义（依赖 T028） [VERIFY:`bunx vitest run tests/domain/idempotency-hash.test.ts` 绿；`bun run typecheck` 通过]
- [x] T047 [REQ:FR-006;FR-007;FR-016;plan:D-3.2] 新增 `packages/domain/src/cases.ts`（或同包 repository）实现：`lockFamilyForPrimaryDecision(tx, familyId)`（`SELECT id FROM families WHERE id = $1 FOR UPDATE`）、`existsCurrentPrimary(tx, familyId)`（**独立语句**）、`insertCase(tx, {familyId, createdByPersonId, isPrimary})`（显式 `OPEN` / `INTAKE` / `version=1`）、`getCaseById(tx, caseId)`、`listCases(tx, familyId)`（`ORDER BY is_primary DESC, created_at ASC, id ASC`）；全部参数化，不放在 `apps/`（依赖 T042、T020） [VERIFY:`bun run typecheck`；`rg "FOR UPDATE|ORDER BY is_primary DESC" packages/domain/src/cases.ts` 输出]
- [x] T048 [REQ:FR-014;CHK064] 在同一 `packages/domain/src/cases.ts` 增加 `insertCaseEvent(tx, {familyId, caseId, actorAccountId, primary, version})` 显式写 `CASE_CREATED` 与 metadata `{primary, version}`；增加 `insertCaseAudit(tx, {familyId, caseId, actorAccountId, primary, version})` 写 `business_audit_events` 的 `CASE_CREATED` / `CASE`；职责不同不得合并（依赖 T047） [VERIFY:`rg "CASE_CREATED|resource_type|metadata" packages/domain/src/cases.ts`；`bun run typecheck`]
- [x] T049 [REQ:FR-012;plan:D-5.4;D-11.1] 在同一 `packages/domain/src/cases.ts` 增加 **CASE_CREATE bytea exact identity** 幂等路径：`caseIdempotencyKeyBytes(logicalKey)` 返回 UTF-16LE bytes；`reserveIdempotency` 执行 `INSERT INTO idempotency_keys (actor_account_id, command_type, idempotency_key, idempotency_key_bytes, request_hash, response_status, response_body) VALUES ($1, $2, NULL, $3, $4, 0, '{}'::jsonb) ON CONFLICT DO NOTHING RETURNING id`（**text 列为 NULL，bytes 列为 logical key 精确身份**）；`getReservedIdempotency` 先按 `(actor_account_id, command_type, idempotency_key_bytes)` 查 `FOR SHARE`，未命中且 logical key 为 text-safe 时兼容 legacy `CASE_CREATE` text 行（`idempotency_key = $3 AND idempotency_key_bytes IS NULL`）；`completeIdempotency` 按 bytes 回填 `201` + response body；保留 `003` 的 representation CHECK、bytea unique、legacy text compatibility，Slice 1 六个命令继续走 text path（依赖 T048） [VERIFY:`rg "idempotency_key_bytes|utf16le|ON CONFLICT DO NOTHING|legacy" packages/domain/src/cases.ts`；`rg "idempotency_key_bytes|idempotency_keys_key_representation_check|idempotency_scope_key_bytes" db/migrations/003_case_idempotency_key_bytes.sql`；`bun run typecheck`]

---

## Phase 5 — Case Create（TDD：集成 RED → 实现 → 转绿）

- [x] T050 [P] [REQ:FR-008;FR-009;FR-024;D-6;场景8/9A/9B] 新增 `tests/integration/cases-authorization.test.ts` RED，显式两组：**A 组**（Family member + guardian + non-manager）create/list `403 CASE_ACCESS_DENIED`、detail `404 CASE_NOT_FOUND`；**B 组**（guardian non-member）current Family 未解析，沿用 Slice 1 `CURRENT_FAMILY_NOT_FOUND`，响应无 Case 字段，**不出现** `CASE_ACCESS_DENIED` / `CASE_NOT_FOUND`；另含 manager allow（依赖 T042、T043、T044、T045） [VERIFY:`bunx vitest run tests/integration/cases-authorization.test.ts` 预期 RED（端点未实现），保留输出]
- [x] T051 [P] [REQ:FR-004;FR-006;FR-007;FR-015;SC-001;SC-003] 新增 `tests/integration/cases-create.test.ts` RED：首 Case `primary=true` / `OPEN` / `INTAKE` / `version=1` / Family 归属正确；第二 Case `primary=false`；使用 `Idempotency-Key` header；header 缺失 / 非法 → `422 VALIDATION_ERROR`；body 携带 `idempotencyKey` / `familyId` / `creator` / `status` / `phase` / `primary` / `version` / `title` 等未声明字段 → `422 VALIDATION_ERROR` 且 `cases` / `case_events` / `business_audit_events` / `idempotency_keys` 零新增；响应无 `familyId` / creator / 内容字段（依赖 T042、T043、T045） [VERIFY:`bunx vitest run tests/integration/cases-create.test.ts` 预期 RED（端点未实现），保留输出]
- [x] T052 [REQ:FR-012;FR-014;plan:D-4] 实现 `apps/server/api/src/routes/cases.ts` 的 `POST /api/v1/cases`，严格按唯一冻结顺序：认证 → `readIdempotencyKey(req)`（header 8–128，缺失/非法 → `422 VALIDATION_ERROR`）→ 解析 current Family（identity 上下文，0 行 → `CURRENT_FAMILY_NOT_FOUND`；多 Family → 沿用 Final `CURRENT_FAMILY_AMBIGUOUS`）→ `withRlsTransaction`（purpose `FAMILY_MANAGEMENT`）→ `requireFamilyAction(tx, { accountId: actor.accountId, personId: actor.personId, familyId, action: 'CASE_CREATE', purpose: 'FAMILY_MANAGEMENT', resource: { type: 'FAMILY', familyId } })`（复用 `authz.ts`；adapter 内部读取 `AuthorizeFacts` 并构造 `authorize({ actor, product, family, case, resource, action, purpose, facts })`；DENY `NOT_FAMILY_MEMBER`/`NOT_FAMILY_MANAGER` → `403 CASE_ACCESS_DENIED`）→ 幂等占位 / REPLAY / `409 IDEMPOTENCY_PAYLOAD_MISMATCH`（bytea 路径）→ `SELECT ... FOR UPDATE` 锁 Family → 独立 `EXISTS` 判定 → 插 Case → 插 `case_event` → 插 `business_audit_event` → 回填幂等响应 → COMMIT → 201；**route 不得构造 facts / authorize 输入**；**不得**从 body 读 idempotencyKey；**不得**捕获 23505 转 201/409（依赖 T047、T048、T049、T043、T044、T045） [VERIFY:`bun run typecheck`；`rg "readIdempotencyKey|requireFamilyAction|existsCurrentPrimary|insertCaseEvent|insertCaseAudit|completeIdempotency" apps/server/api/src/routes/cases.ts` 顺序与 D-4 一致；`rg "AuthorizeFacts|authorize\(" apps/server/api/src/routes/cases.ts` 为空；`rg "body.*idempotencyKey|idempotencyKey.*body" apps/server/api/src/routes/cases.ts` 为空]
- [x] T053 [REQ:plan:D-1.2;R7] 在 `apps/server/api/src/app.ts` 保留 Slice 1 Final 的 `loadRuntimeConfig` / `createWechatProvider` / `requestLogSerializer` / logger redact / `buildApp({ env, loggerStream })`，只追加 `registerCaseRoutes(app, pool)`；不得恢复硬编码 `SESSION_SECRET` fallback 或无条件 `FakeWechatProvider`（依赖 T052） [VERIFY:`rg "registerCaseRoutes|loadRuntimeConfig|requestLogSerializer|createWechatProvider" apps/server/api/src/app.ts`；`rg "dev-secret-key-for-testing" apps/server/api/src/app.ts` 为空；`bun run typecheck`]
- [x] T054 [REQ:FR-004;FR-006;FR-007;SC-001] 运行 create 与 create/list 授权用例转绿：`tests/integration/cases-create.test.ts` 全部通过；`tests/integration/cases-authorization.test.ts` 的 POST / list 用例通过；detail 授权用例留待 T058（依赖 T050、T051、T052、T053） [VERIFY:`bunx vitest run tests/integration/cases-create.test.ts tests/integration/cases-authorization.test.ts` 输出；create 与 list 分组全绿，detail 分组仍 RED 且原因已记录]

---

## Phase 6 — Case List / Detail（TDD）

- [x] T055 [P] [REQ:FR-016;FR-017;FR-022;SC-010;SC-011] 新增 `tests/integration/cases-read.test.ts` RED：list 返回 `items`、排序 `primary DESC, createdAt ASC, id ASC`、不分页、空 Family 返回真实空集合、primary 唯一可识别、不返回其他 Family；detail 成功返回独立 `status` / `phase`；不存在 ID → `404 CASE_NOT_FOUND`；响应无 `familyId` / creator / 内容字段（依赖 T042、T043、T045） [VERIFY:`bunx vitest run tests/integration/cases-read.test.ts` 预期 RED（端点未实现），保留输出]
- [x] T056 [REQ:FR-016;FR-017;FR-023;plan:D-9.2/D-9.3] 在 `apps/server/api/src/routes/cases.ts` 实现 `GET /api/v1/cases` 与 `GET /api/v1/cases/:id`：`CASE_LIST` 调用 `requireFamilyAction(tx, { accountId, personId, familyId, action: 'CASE_LIST', purpose: 'FAMILY_MANAGEMENT', resource: { type: 'FAMILY', familyId } })`；`CASE_READ` 调用 `requireFamilyAction(tx, { accountId, personId, familyId, action: 'CASE_READ', purpose: 'FAMILY_MANAGEMENT', resource: { type: 'CASE', familyId, caseId }, caseId })`；由 `authz.ts` 内部构造 `authorize()` 输入；仍在 `withRlsTransaction` 内只读；detail 对不存在 / 跨 Family / 无资格统一 `404 CASE_NOT_FOUND`，响应体逐字节一致、无 `details`、无任何 Case 字段；不写 `case_events` / `business_audit_events`（依赖 T052） [VERIFY:`bun run typecheck`；`rg "GET /api/v1/cases|CASE_READ|CASE_NOT_FOUND|requireFamilyAction" apps/server/api/src/routes/cases.ts`；`rg "AuthorizeFacts|authorize\(" apps/server/api/src/routes/cases.ts` 为空]
- [x] T057 [REQ:FR-016;R2;R3] 在 `packages/domain/src/cases.ts` 的 `listCases` 固定 `ORDER BY is_primary DESC, created_at ASC, id ASC`；空结果返回空数组；不伪造 placeholder / 默认 Case；不实现分页参数（依赖 T056） [VERIFY:`rg "ORDER BY is_primary DESC, created_at ASC, id ASC" packages/domain/src/cases.ts`；`bunx vitest run tests/integration/cases-read.test.ts` 排序与空集合用例通过]
- [x] T058 [REQ:FR-017;SC-010;场景5] 运行 read 与 detail 授权用例转绿：`tests/integration/cases-read.test.ts` 全绿；`tests/integration/cases-authorization.test.ts` 的 detail 分组（含场景 A 404）通过（依赖 T055、T056、T057、T054） [VERIFY:`bunx vitest run tests/integration/cases-read.test.ts tests/integration/cases-authorization.test.ts` 全绿，保留状态码与响应体输出]
- [x] T059 [REQ:FR-025;D7;SC-007] 新增 `tests/integration/cases-read-no-audit.test.ts`：调用 `GET /api/v1/cases` 与 `GET /api/v1/cases/:id` 前后，`case_events` 与 `business_audit_events` 行数不变；不存在 `CASE_VIEWED` / `CASE_LISTED` / `CASE_ACCESSED` 事件；不新建 access-log 表（依赖 T056） [VERIFY:先写测试并运行，记录 before/after 计数；若读取写审计则判定 T056 实现缺陷并修复；最终测试通过且计数相等]

---

## Phase 7 — Authorization Integration（场景 A / B 必须分开）

- [x] T060 [REQ:FR-008;FR-009;FR-024;场景9A;SC-005] 在 `tests/integration/cases-authorization.test.ts` 固定 `describe('场景 A — guardian + Family 成员 + 非 manager')`：actor 是目标 Family 合法 `family_member`、current Family 已解析、具备 guardian relationship、但不是 `families.created_by_person_id`；断言 POST 403、GET list 403、GET detail 404；无 Case 写入、无 Case 数据、无 Case 字段（依赖 T054、T058） [VERIFY:`bunx vitest run tests/integration/cases-authorization.test.ts -t "场景 A"` 通过，输出三状态码]
- [x] T061 [REQ:FR-024;R5;场景9B;SC-005] 在 `tests/integration/cases-authorization.test.ts` 固定 `describe('场景 B — guardian 但不是目标 Family 成员')`：current Family 未合法解析为目标 Family；三端点沿用 Slice 1 Family 语义（如 `CURRENT_FAMILY_NOT_FOUND`），响应无 Case 字段；**不得**出现 `CASE_ACCESS_DENIED` / `CASE_NOT_FOUND`；不得用于验证 Case manager 权限（依赖 T054、T058） [VERIFY:`bunx vitest run tests/integration/cases-authorization.test.ts -t "场景 B"` 通过，输出响应 code]
- [x] T062 [REQ:FR-010;FR-023;SC-004;场景6] 验证跨家庭双层隔离：Family A 的 manager 读 Family B Case → `404 CASE_NOT_FOUND` 且无 B 字段 / 无存在性提示；以 `xiaoshuyin_app` 在 Family A 上下文直查 Family B Case → 0 行；无上下文 → 0 行 / 拒写（与 T022 互补）（依赖 T058、T022） [VERIFY:`bunx vitest run tests/integration/cases-read.test.ts tests/db/cases-rls.test.ts` 相关用例通过；输出直查 count=0]

---

## Phase 8 — Idempotency & Primary Concurrency（真实数据库连接）

- [x] T063 [P] [REQ:FR-012;SC-006;场景10] 新增 `tests/integration/cases-idempotency.test.ts`：same key + same canonical payload replay 返回原 `201` body / 原 Case ID；concurrent same key（真实多连接）只产生 1 个 Case、1 组 `case_event`、1 组 `business_audit_event`，其余为 REPLAY；Case / event / audit 行数不变；不测试 HTTP same key + different legal body（当前不存在第二种合法 payload）（依赖 T052、T053） [VERIFY:先写测试并运行并记录实际结果；若发现重放 / 并发缺口，保留失败输出并从 T049、T052 修复；最终 `bunx vitest run tests/integration/cases-idempotency.test.ts` 全绿]
- [x] T064 [REQ:FR-012;plan:D-5.4] 验证 HTTP 幂等实现：幂等 lookup / 占位 / 回填全部在 `withRlsTransaction` 内，不照抄 `families.ts` 的无上下文 `pool.query` 或事务外回填；若发现偏差，回到 T049 / T052 修复后再验证（依赖 T063） [VERIFY:`bunx vitest run tests/integration/cases-idempotency.test.ts` 输出 Case=1、case_event=1、business_audit_event=1、idempotency_keys=1]
- [x] T065 [REQ:FR-012;§8.5;CHK041] 验证 shared mismatch 合同：same scope key + different `request_hash` → `MISMATCH` → 映射 `409 IDEMPOTENCY_PAYLOAD_MISMATCH`；不修改原 Case、不写新事件 / 审计；不得换 actor（会改变 scope）、不得伪造 Family、不得新增无意义 body 字段（依赖 T028、T046、T049） [VERIFY:`bunx vitest run tests/domain/idempotency-hash.test.ts` 与 repository/service contract 用例通过；输出 mismatch 分支]
- [x] T066 [REQ:FR-006;FR-007;SC-002;场景3] 运行 `tests/db/cases-primary-concurrency.test.ts` 转绿：同 Family、两个不同幂等键、两个并发连接 → 两 Case 均成功、一 `primary=true` 一 `false`、`is_primary AND status <> 'CLOSED'` 计数 = 1、事件 / 审计各 2 条（依赖 T024、T042、T052） [VERIFY:`bunx vitest run tests/db/cases-primary-concurrency.test.ts` 通过；输出聚合 count=1；重复运行 3 次结果一致]
- [x] T067 [REQ:plan:D-3.4;R2] 验证并发细节：两个不同 key 的合法请求都返回 201（不得 500 / 409 伪装失败）；`primary=true` 唯一；旧 primary 不被改变；并发使用真实 PostgreSQL 连接而非 mock / 进程内锁（依赖 T066） [VERIFY:测试输出两条 201、聚合计数与两 Case 的 primary 值]
- [x] T068 [REQ:plan:D-3.3;R-2] 验证 unique violation 不是正常业务流程：以 migrator / app 直接插入第二个 `is_primary=true` 同 Family Case → partial unique 拒绝（23505）；应用 create 路径不得捕获 23505 转 201 / 409，若发生则整体回滚并真实失败（依赖 T067） [VERIFY:直插输出 23505；`rg "23505" apps/server/api/src/routes/cases.ts` 无正常分支捕获；`bunx vitest run tests/db/cases-primary-concurrency.test.ts` 仍绿]

---

## Phase 9 — Event / Audit / Scope Guard / Existing Test Alignment

- [x] T069 [REQ:FR-014;FR-021;SC-007;CHK063] 新增 `tests/integration/cases-audit.test.ts`：成功创建后 `case_events` 与 `business_audit_events` 各恰好 1 条 `CASE_CREATED`，`resource_type=CASE`、`resource_id=caseId`；`case_events.metadata` key 集合恰为 `{primary, version}`，无 title / description / 正文 / PII；构造 event / audit 写入失败（事务内注入非法 metadata 或 event_type）时 Case 不落库（回滚证据）（依赖 T054） [VERIFY:先写测试并运行；若 event / audit 缺失或 metadata 形状不符，保留失败输出并从 T048、T052 修复；最终测试通过，输出两表 counts 与回滚后 `cases` count=0]
- [x] T070 [REQ:FR-005;FR-018;FR-020;SC-008;场景12] 运行 `tests/integration/cases-scope.test.ts` 转绿：Case 路由恰为 3 条；不存在 `/cases/current`、pause、resume、switch-primary、close、recurrences、messages、assessments、participants；DB 无越界表；`cases` 无禁止列；`event_type` 仅 `CASE_CREATED`（依赖 T031、T053、T056） [VERIFY:`bunx vitest run tests/integration/cases-scope.test.ts` 通过；输出路由清单与越界查询为空]
- [x] T071 [P] [REQ:FR-020;SC-008;guard:R4/R6] 在现有 `scripts/guard-static.mjs` 内最小扩展：`FAMILY_TABLES` 加入 `cases`、`case_events`；R6 scope guard 的 forbidden table regex 加入 `case_participants`、`assertions`、`observations`、`problem_formulations`、`scene_node_states`、`scene_artifacts`、`dialogue_messages`、`safety_states`、`plan_versions`、`notifications`；**不新建第二套 scope checker**（依赖 T020） [VERIFY:`bun run guard:static` 输出 `PASS (0 violations)`]
- [x] T072 [REQ:FR-020;SC-008] 验证 guard 真的生效：临时注入一个违规样例（`db` 下 `CREATE TABLE assertions` 或 `apps/` 下 `FROM cases`），`bun run guard:static` 必须 exit 1；移除样例后恢复 exit 0；不得提交违规样例（依赖 T071） [VERIFY:注入后 exit 1 输出 rule 与文件行号；移除后 `PASS (0 violations)`]
- [x] T073 [REQ:FR-011;R4;CHK066] 验证 append-only 与最小授权：`xiaoshuyin_app` 对 `case_events` 只有 `SELECT, INSERT`，`UPDATE` / `DELETE` 被拒；`cases` 只有 `SELECT, INSERT`；enum `USAGE` 正确（依赖 T042、T040） [VERIFY:`SELECT has_table_privilege('xiaoshuyin_app','case_events','SELECT')` 与 `UPDATE` / `DELETE` 查询；实际 `UPDATE` / `DELETE` 尝试返回 42501 或权限错误]
- [x] T074 [REQ:FR-001;FR-015;CHK080;CHK082] 验证禁止列 / 禁止表：`information_schema.columns` 断言 `cases` 无 `title` / `summary` / `description` / `problem_description` / `problem_summary` / evidence-like 自由文本；`pg_tables` 无 `case_participants` / `assertions` / `observations` / `problem_formulations` / `scene_*` / Safety / Plan / Task / Notification 表（依赖 T021、T070） [VERIFY:查询输出逐项为空；`bunx vitest run tests/integration/cases-scope.test.ts tests/db/cases-schema.test.ts` 通过]

---

## Phase 10 — OpenAPI / Generated Client（代码侧单事实源）

- [x] T075 [REQ:§27A;FR-015;FR-016;FR-017] 为 `apps/server/api/src/routes/cases.ts` 三个端点声明 `schema`（**header `Idempotency-Key`**、**body 无业务字段**、response、params），复用 Slice 1 Final `packages/contracts` 的 Zod schema 与 `fastify-type-provider-zod`；不改变既有路由 validator 行为；422 仍映射 `VALIDATION_ERROR` 且零业务写入（依赖 T053） [VERIFY:`bun run typecheck`；`bunx vitest run tests/integration/cases-create.test.ts` 的 422 用例仍绿；`rg "Idempotency-Key|idempotencyKey" apps/server/api/src/routes/cases.ts` 仅为注释或 header 名称]
- [x] T076 [REQ:§27A;plan:D-9;R8] 适配 Slice 1 Final 的 OpenAPI 架构：扩展 `apps/server/api/src/openapi-spec.ts` 的 `buildOpenApiDocument()` 加入 Case operations（复用同一 Zod schemas）；`scripts/openapi-generate.mjs` 调用该 builder；**不得**使用 inline swagger 临时脚本（依赖 T075） [VERIFY:`rg "buildOpenApiDocument|createCase|listCases|getCase" apps/server/api/src/openapi-spec.ts`；`bun run openapi:generate` 输出 Case operations 且不报 not connected]
- [x] T077 [REQ:§27A] 运行 `bun run openapi:generate` 生成 / 更新 `packages/generated/openapi.json` 与 `packages/generated/openapi.d.ts`；**不得 hand-edit generated artifact**；不得把生成物当第二真相源。验证必须**路径限定**（只检视 `packages/generated/`，不得用全分支 `git diff --name-only` 判断）且**可重复**：记录两文件 hash 后再次运行同一 generator，hash 必须完全一致；Case 3 operations 必须真实进入 generated output（依赖 T076） [VERIFY:`git diff --name-only -- packages/generated/` 只能出现 `openapi.json` / `openapi.d.ts` 两个 generator 管理文件（本次生成未改变文件时允许为空，此时以两次生成 hash 一致为准）；首次生成后 `shasum -a 256 packages/generated/openapi.json packages/generated/openapi.d.ts` 记录值，再次 `bun run openapi:generate` 后重新计算且完全一致；第二次生成后 `git status --short -- packages/generated/` 无残留；`bun run openapi:check` PASS；generated output 含 createCase / listCases / getCase 三个 Case operation]
- [x] T078 [P] [REQ:FR-018;CHK077;§28.3] 新增 `tests/integration/openapi-cases.test.ts`：Case operation 恰为 3（`createCase` / `listCases` / `getCase`）；`/api/v1/cases` 有 POST / GET，`/api/v1/cases/{id}` 有 GET；错误响应结构引用 `CaseNotFound` / `CaseAccessDenied` / `CurrentFamilyNotFound`；`code` 为 literal / enum 可机械验证；不存在 `/cases/current` 等越界路径（依赖 T077） [VERIFY:`bunx vitest run tests/integration/openapi-cases.test.ts` 通过，输出 `3/3`]
- [x] T079 [REQ:§27A;plan:G9;R8] 运行 `bun run openapi:check`：必须执行 **frozen YAML ↔ runtime semantic equivalence**（paths / methods / operationId / parameters / requestBody / response status / components.schemas 结构），不得只比较生成文件 diff；二次生成 hash 一致（依赖 T078） [VERIFY:`bun run openapi:check` 输出 `PASS (no drift)` 且包含 semantic equivalence；`shasum -a 256 packages/generated/openapi.json packages/generated/openapi.d.ts` 两次一致]
- [x] T080 [REQ:CHK077;plan:D-9;R8] 将生成 OpenAPI 与 `specs/002-case-core/contracts/cases-api.openapi.yaml` 做 **semantic equivalence** 比对：3 operations、`Idempotency-Key` header parameter、`CreateCaseRequest` strict 且无业务字段、`CaseResponse` 7 字段、错误结构；若不一致 → `BLOCKED — CONTRACT DRIFT`，**不得修改 specs 契约**或 hand-edit generated artifact（依赖 T079） [VERIFY:比对脚本或测试输出；差异清单为空；否则停止并报告]

---

## Phase 11 — Implement Final Verification & Implementation Convergence Evidence

> **语境**：本 Phase 是**未来 Implement 执行完 T001–T080 之后**的收尾，不是本轮 Tasks authoring。
> - T081–T084：最终验证（全量回归、coverage、quickstart、CI）。
> - T085：**Implement final governance**——保护 frozen upstream，并证明 implementation diff 可解释（不是要求 diff = 0）。
> - T086：**Implementation Convergence Evidence**——Implement AI 自己的自检，**不是**独立 Converge。
> - T087：**Implement Final Handoff**——输出固定文案后立即停止，移交全新独立 AI。

- [x] T081 [REQ:plan:Verification-Plan;constitution:VI] 全量回归：`bun run typecheck`、`bun run guard:static`、`bunx vitest run tests/domain`、`bunx vitest run tests/db`、`bunx vitest run tests/integration`、`bun run openapi:check`、空库 `bun run db:migrate` replay；逐条检查输出（依赖 T042、T054、T058、T064、T067、T069、T072、T079） [VERIFY:全部命令退出 0；无跳过 / 无 expected-fail；输出归档]
- [x] T082 [REQ:FR-001–FR-025;SC-001–SC-011;Acceptance 1–18] Coverage 审计：逐条确认 25 条 FR、11 条 SC、18 个 Acceptance 均有至少一个测试文件与用例；缺口必须为 0；不得用“设计已存在”代替测试（依赖 T081） [VERIFY:审计输出 `FR 25/25`、`SC 11/11`、`Acceptance 18/18`；missing 列表为空]
- [x] T083 [REQ:quickstart:§2–§7] 按 `quickstart.md` 真实执行关键路径：migration、创建首个 / 第二个 Case、列表、详情、422 越权字段、404 反枚举、场景 A / B、幂等 replay、并发、读不写审计；记录真实响应（依赖 T081） [VERIFY:状态码与响应字段逐项匹配 quickstart 期望；记录归档]
- [x] T084 [REQ:plan:G10;§40] CI 全 job green：`static`、`unit`、`db-migrate`、`integration`、`contract` 在 feature branch 全部真实 success，不得 placeholder / 假成功（依赖 T081） [VERIFY:GitHub Actions run 链接，5/5 success]
- [x] T085 [REQ:constitution:V/VI;AGENTS:§7] **Implement final governance（不是 Tasks 生成阶段的验证）**：此时 T001–T084 已完成，业务代码 / 新 migration / tests / generated OpenAPI / generated types / `guard-static` 合法增量 / 本文件 checkbox 与 evidence 都属于**预期 diff**，T085 **不要求这些 diff 为 0**。① **Frozen upstream 未被擅改**：`Docs/**`、`AGENTS.md`、`.specify/memory/constitution.md`、`spec.md`、`plan.md`、`research.md`、`data-model.md`、`contracts/**`、`quickstart.md`、`checklists/requirements-quality.md` 相对 `IMPLEMENT_BASE_SHA` 无语义修改，除非经过明确的上游回退与重新审核；② `tasks.md` 仅允许 `[ ] → [x]`、completion / evidence 状态与必要的执行证据引用，不得借 checkbox 更新改变 requirement / design；③ **Implementation diff 必须 explainable 而非 zero**：`git diff --name-only "$IMPLEMENT_BASE_SHA"...HEAD` 的每一项都必须能追溯到 T001–T084 中至少一个明确 Task，并分类为 expected implementation changes / expected generated artifacts / expected tests 与 evidence / unexpected；不得存在 unexplained file、scope creep、future Slice placeholder、Docs semantic drift、为让测试通过而删除既有断言（依赖 T081） [VERIFY:`node .specify/scripts/validate-governance.mjs` 与 `node .specify/scripts/tests/run-governance-tests.mjs` 均 PASS；`git diff --name-only "$IMPLEMENT_BASE_SHA"...HEAD -- Docs AGENTS.md .specify/memory/constitution.md specs/002-case-core/spec.md specs/002-case-core/plan.md specs/002-case-core/research.md specs/002-case-core/data-model.md specs/002-case-core/contracts specs/002-case-core/quickstart.md specs/002-case-core/checklists` 输出为空；`git diff "$IMPLEMENT_BASE_SHA"...HEAD -- specs/002-case-core/tasks.md` 仅含 checkbox 与 completion / evidence 行变更、无 requirement / design 语义改动；`git diff --name-only "$IMPLEMENT_BASE_SHA"...HEAD` 全量清单按四类归档并输出计数，unexpected 计数 = 0]
- [x] T086 [REQ:constitution:VI;plan:Verification-Plan] **Implementation Convergence Evidence（Implement AI 自检，不是最终独立 Converge）**：由 Implement AI 整理 requirement coverage、scope、contracts、tests、RLS、concurrency、idempotency、CI、remaining gaps 的对照证据；重读 `spec.md` 的 FR / SC / Acceptance 与 `contracts/**` 逐项比对，记录 frozen upstream 未改与 implementation diff 的分类结果；本任务不得替代独立 Converge review，不得据此宣布可 merge（依赖 T082–T085） [VERIFY:自检记录含上述各项与真实命令输出；`git diff --name-only "$IMPLEMENT_BASE_SHA"...HEAD` 的四类计数归档；remaining gaps 为空，或逐项列出并转 BLOCKED]
- [x] T087 [REQ:AGENTS:§3;constitution:VI] **Implement Final Handoff（Implement 阶段终点）**：仅当 T001–T086 全部完成、G1–G11 PASS、全部测试 PASS、migration replay PASS、OpenAPI check PASS、CI 全 job PASS、governance PASS、coverage FR 25/25 与 SC 11/11 与 Acceptance 18/18、remaining gap = 0 时，输出 `IMPLEMENT COMPLETE — READY FOR INDEPENDENT CONVERGE` 并停止；存在任一未解决问题则输出 `BLOCKED` 并报告具体 Task 与证据。**停止边界**：不得自行充当独立 Converge reviewer、不得自行宣布可 merge、不得 merge 到 main、不得重新进入 Analyze、不得修改冻结需求以消除 gap；下一步必须交给一个全新的独立 AI 执行 Converge / final review / CI verification（依赖 T086） [VERIFY:最终报告含 T001–T086 逐项完成状态、G1–G11 PASS、测试 / migration / OpenAPI / CI / governance / coverage 证据、remaining gap = 0；`git status --short` 无未提交残留；输出固定文案 IMPLEMENT COMPLETE — READY FOR INDEPENDENT CONVERGE；无 merge / Analyze / Implement 后续动作]

---

## Execution Batches（并行设计）

| Batch | 内容 | 并行性 |
|---|---|---|
| G | Phase 0 Gate G1–G11 | **串行门禁**；T012 未 PASS 不得进入 Phase 1 |
| A | Phase 1 baseline alignment | T014–T020 可 `[P]`（只读、不同目标） |
| B | Phase 2 RED tests | T021–T031 可 `[P]`（不同测试文件） |
| C | Phase 3 reviewed migration | **全串行**（同一份 migration，中途不得 apply） |
| D | Phase 4 domain / contracts | T043–T046 可 `[P]`（不同文件）；T047–T049 **串行**（同一 repository 文件） |
| E | Phase 5 Case create | T050、T051 可 `[P]`（不同测试文件）；T052–T054 串行 |
| F | Phase 6 Case read | T055 可 `[P]`；T056–T058 串行；T059 独立测试文件 |
| G2 | Phase 7 authorization integration | T060–T062 串行（同一测试文件 / 同一响应断言） |
| H | Phase 8 idempotency / concurrency | T063 可 `[P]`；T064–T068 串行（同一行为验证链） |
| I | Phase 9 event / audit / scope | T069、T070、T072–T074 串行验证；T071 可 `[P]`（独立脚本） |
| J | Phase 10 OpenAPI | T075–T077 串行；T078 可 `[P]`；T079–T080 串行 |
| K | Phase 11 Implement final verification | **全串行**：T081 → T082–T085 → T086（Implement 自检）→ T087（Handoff，输出后停止并移交独立 Converge） |

---

## Dependency Graph

下表是逐任务依赖边（`T### ← 依赖`），与任务正文的 `（依赖 T###）` 一致；用于校验无前向依赖、无环、无不可能前置。
Phase 11 中 T086 是 Implement 自检、T087 是 Implement handoff，均属于**未来 Implement 执行阶段**；本轮 Tasks authoring 不执行它们，依赖图仅用于未来执行校验。

| Phase | 边 |
|---|---|
| 0 | T001 ← ∅；T002 ← T001；T003 ← T002；T004 ← T002；T005 ← T002；T006 ← T002；T007 ← T002；T008 ← T002；T009 ← T002；T010 ← T002；T011 ← T002；T012 ← T003–T011 |
| 1 | T013 ← T012；T014 ← T012；T015 ← T012；T016 ← T012；T017 ← T012；T018 ← T012；T019 ← T012；T020 ← T012 |
| 2 | T021 ← T013、T014、T020；T022 ← T013、T020；T023 ← T013、T014；T024 ← T013、T020；T025 ← T013、T014；T026 ← T013；T027 ← T013；T028 ← T015；T029 ← T016；T030 ← T015；T031 ← T013、T017、T020 |
| 3 | T032 ← T031；T033 ← T032；T034 ← T033；T035 ← T034；T036 ← T035；T037 ← T036；T038 ← T037；T039 ← T038；T040 ← T039；T041 ← T040；T042 ← T041、T021–T027 |
| 4 | T043 ← T017；T044 ← T029、T016；T045 ← T030、T015；T046 ← T028；T047 ← T042、T020；T048 ← T047；T049 ← T048 |
| 5 | T050 ← T042、T043、T044、T045；T051 ← T042、T043、T045；T052 ← T047–T049、T043–T045；T053 ← T052；T054 ← T050–T053 |
| 6 | T055 ← T042、T043、T045；T056 ← T052；T057 ← T056；T058 ← T055–T057、T054；T059 ← T056 |
| 7 | T060 ← T054、T058；T061 ← T054、T058；T062 ← T058、T022 |
| 8 | T063 ← T052、T053；T064 ← T063；T065 ← T028、T046、T049；T066 ← T024、T042、T052；T067 ← T066；T068 ← T067 |
| 9 | T069 ← T054；T070 ← T031、T053、T056；T071 ← T020；T072 ← T071；T073 ← T042、T040；T074 ← T021、T070 |
| 10 | T075 ← T053；T076 ← T075；T077 ← T076；T078 ← T077；T079 ← T078；T080 ← T079 |
| 11 | T081 ← T042、T054、T058、T064、T067、T069、T072、T079；T082 ← T081；T083 ← T081；T084 ← T081；T085 ← T081；T086 ← T082–T085；T087 ← T086 |

**一致性结论**：87 条边全部满足 `依赖 id < 任务 id`（无前向依赖）；边集构成 DAG（无环）；无“先实现后测试”的边——Phase 2 的所有行为测试均先于 Phase 3 / 4 / 5 的实现；Phase 3 是单一 reviewed migration，T032–T041 串行链保证 statement 顺序与 `plan.md` D-11 完全一致。

**不可并行点**：

- T032–T041 编辑同一份 migration；T042 之前不得 apply。
- T047–T049 编辑同一 `packages/domain/src/cases.ts`。
- T052、T056、T075 编辑同一 `apps/server/api/src/routes/cases.ts`。
- T060、T061 编辑同一 `tests/integration/cases-authorization.test.ts`。
- T064–T068 是同一条行为验证链，后一步依赖前一步输出。

---

## Parallelizable Tasks

| 并行组 | 任务 | 共同前置 | 文件独立性 |
|---|---|---|---|
| P1 | T014、T015、T016、T017、T018、T019、T020 | T012 | 只读 baseline，各自不同目标 |
| P2 | T021、T022、T023、T024、T025、T026、T027、T028、T029、T030、T031 | T013–T020 | 各自不同测试文件 |
| P3 | T043、T044、T045、T046 | T017、T029、T030、T015、T028 | `error-handler.ts` / `authorize.ts` / `schemas.ts` / `idempotency.ts` 互不重叠 |
| P4 | T050、T051 | T042–T045 | 两个不同集成测试文件 |
| P5 | T055、T059 | T042、T043、T045、T056 | 两个不同集成测试文件（T059 在 T056 后） |
| P6 | T063 | T052、T053 | 独立集成测试文件 |
| P7 | T071 | T020 | 独立脚本 `guard-static.mjs` |
| P8 | T078 | T077 | 独立 OpenAPI 测试文件 |

> 说明：`[P]` 不等于“可以忽略前置”。每组任务必须先满足其共同前置；`[P]` 仅表示同组之间无文件冲突、无互依赖。

---

## Critical Path

```text
T001 → T002 → T003–T011 → T012 → T013 → T021–T031 → T032 → T033 → T034 → T035 → T036 → T037 → T038 → T039 → T040 → T041 → T042
→ T047 → T048 → T049 → T052 → T053 → T054 → T056 → T058 → T064 → T067 → T069 → T081 → T086 → T087
```

关键路径上的单点串行文件：`<next-after-slice1-final>_case_core.sql`、`packages/domain/src/cases.ts`、`apps/server/api/src/routes/cases.ts`。

---

## Coverage

### FR → Tasks

| FR | Tasks |
|---|---|
| FR-001 | T021、T033、T036、T074 |
| FR-002 | T013、T021、T032–T042、T071 |
| FR-003 | T021、T032、T045、T057 |
| FR-004 | T033、T051、T052、T054 |
| FR-005 | T031、T070、T071 |
| FR-006 | T024、T034、T035、T052、T066 |
| FR-007 | T035、T051、T052、T066、T067 |
| FR-008 | T029、T044、T050、T060 |
| FR-009 | T029、T044、T050、T060、T061 |
| FR-010 | T022、T062、T073 |
| FR-011 | T022、T038–T042、T062、T073 |
| FR-012 | T028、T046、T049、T052、T063–T065 |
| FR-013 | T021、T034、T047、T054 |
| FR-014 | T023、T036–T037、T048、T052、T069 |
| FR-015 | T030、T045、T051、T075 |
| FR-016 | T030、T055–T058、T078 |
| FR-017 | T030、T055–T058、T078 |
| FR-018 | T031、T070、T078 |
| FR-019 | T054、T058、T064、T069 |
| FR-020 | T031、T070–T072 |
| FR-021 | T054、T058、T069、T070 |
| FR-022 | T055、T057、T058 |
| FR-023 | T043、T056、T058、T060、T062 |
| FR-024 | T043、T050、T060、T061 |
| FR-025 | T059、T069 |

### SC → Tasks

| SC | Tasks |
|---|---|
| SC-001 | T051、T054、T055、T058 |
| SC-002 | T024、T066、T067 |
| SC-003 | T021、T030、T033、T045、T051、T054 |
| SC-004 | T022、T062 |
| SC-005 | T029、T044、T050、T060、T061 |
| SC-006 | T028、T063–T065 |
| SC-007 | T048、T052、T069 |
| SC-008 | T031、T070–T072、T074 |
| SC-009 | T021、T034、T047、T054 |
| SC-010 | T055–T058、T070 |
| SC-011 | T055、T057、T058 |

### Acceptance 1–18 → Tasks

| Acceptance | Tasks |
|---|---|
| 1 | T051、T052、T054 |
| 2 | T051、T054、T058 |
| 3 | T024、T066、T067 |
| 4 | T055、T057、T058 |
| 5 | T055、T056、T058 |
| 6 | T062 |
| 7 | T022、T062 |
| 8 | T050、T060 |
| 9A / 9B | T050、T060、T061 |
| 10 | T063、T064、T065 |
| 11 | T069 |
| 12 | T031、T070、T071、T074 |
| 13 | T030、T045、T051 |
| 14 | T054、T058、T070 |
| 15 | T055、T058 |
| 16 | T059 |
| 17（空 Family 真实空结果，场景 15 / SC-011） | T055、T058 |
| 18（RLS / 角色 / migration / uuidv7，FR-002 / FR-011） | T021、T025、T027、T042 |

### Gate / Frozen Decisions

| 项 | Tasks |
|---|---|
| G1–G11 | T001–T012 |
| R1（`Idempotency-Key` header） | T009、T045、T052、T080 |
| R6（复用 Final `AuthorizeFacts` + `authz.ts`） | T016、T029、T044、T052 |
| R7（保留 runtime-env / log privacy / provider） | T053、T043 |
| R8（OpenAPI semantic equivalence） | T076、T079、T080 |
| R9（采用 Final schemas 基线） | T015、T045 |
| R2（不分页） | T055、T057、T058 |
| R3（API `primary` / DB `is_primary`） | T033、T047、T055 |
| R4（append-only / 最小 GRANT） | T040、T073 |
| R5（沿用 Slice 1 Family 语义） | T043、T061、T062 |

---

## TDD Map

| 类别 | RED / 先行测试 | GREEN（实现后转绿） | Final（全量证据） |
|---|---|---|---|
| schema / enum / 禁止列 | T021 | T032–T042 | T074、T081 |
| RLS / roles / append-only | T022、T025、T026 | T038–T042、T073 | T062、T081 |
| metadata shape | T023 | T037、T042 | T069、T074 |
| primary 并发 | T024 | T035、T047、T052 | T066–T068 |
| authorization | T029 | T044 | T050、T060、T061 |
| contracts | T030 | T045 | T078、T080 |
| CASE_CREATE idempotency | T028（严格 RED）、T063（先行测试） | T046、T049、T052 | T064、T065 |
| create / list / detail | T051、T055 | T052、T056、T057 | T054、T058 |
| read-no-audit | T059（先行测试） | T056 | T083 |
| event / audit | T069（先行测试） | T048、T052 | T081 |
| scope guard | T031 | T070、T071 | T072、T074 |
| OpenAPI | T078 | T075–T077 | T079、T080 |

> 严格 RED（首次运行必须失败）：T021–T031、T050、T051、T055。T059、T063、T069 是在实现链中“先写测试再验证边界”的先行测试；若首次运行即绿，必须保留输出并说明为何不是 RED（例如读取路径本就不写审计），不得把已绿测试伪造成 RED。
> 禁止“先实现全部功能，最后统一补测试”。任何行为实现任务都必须有前置 RED 任务；RED 输出必须保留，且失败原因必须是目标产物尚不存在。

---

## File Ownership（并发安全）

| 文件 / 目录 | 任务 | 并发规则 |
|---|---|---|
| `db/migrations/<next-after-slice1-final>_case_core.sql` | T032–T041 | **全串行**；同一 reviewed migration；中途不得 apply；不得改 `001_initial_schema.sql` |
| `packages/authorization/src/authorize.ts` | T044 | 单写；在 Slice 1 Final `AuthorizeFacts` 模型上增量；不得新建 `authorizeCase()` |
| `apps/server/api/src/authz.ts` | T052 | 复用 Final adapter；只扩 `caseId` 与 Case 错误映射；不得第二套 facts 读取 |
| `packages/contracts/src/schemas.ts` | T045 | 单写；采用 Final `z.strictObject` 基线，只追加无业务字段的 Case schema |
| `packages/domain/src/idempotency.ts` | T046 | 单写；只加 `CASE_CREATE` 类型 |
| `packages/domain/src/cases.ts` | T047–T049 | 同文件串行；所有 Case SQL 归此，不放 `apps/` |
| `packages/domain/src/repository.ts` | T047（只读复用） | 不得为 Case 复制第二套 repository 框架 |
| `apps/server/api/src/routes/cases.ts` | T052、T056、T075 | 同文件串行；T075 只加 schema；header 使用 `readIdempotencyKey` |
| `apps/server/api/src/app.ts` | T053 | 单写；保留 Final runtime-env / log privacy / provider，只追加 `registerCaseRoutes` |
| `apps/server/api/src/openapi-spec.ts` | T076 | 单写；扩展 Case operations；不得回退 inline swagger |
| `apps/server/api/src/plugins/error-handler.ts` | T043 | 单写；保留 Final 全部码 + generic 500，只加两个 Case 错误码 |
| `apps/server/api/src/runtime-env.ts` | T053（只读复用） | 不得复制第二套 runtime boundary |
| `scripts/guard-static.mjs` | T071 | 单写；在现有规则内扩展，不新建 checker；保留 Final guard |
| `scripts/openapi-generate.mjs` | T076 | 单写；调用 `openapi-spec.ts` builder |
| `scripts/openapi-check.mjs` | T079 | 单写；frozen YAML ↔ runtime semantic equivalence |
| `packages/generated/openapi.json` / `openapi.d.ts` | T077 | 只由 `openapi:generate` 生成；禁止 hand-edit |
| `tests/setup/api.ts` | T050–T063（只读复用） | 复用 Final helper；不复制第二套 app builder |
| `tests/db/rls.test.ts` | T026 | 单写；保留 Final 断言，只做表 / policy 计数与新表覆盖扩展 |
| `tests/db/roles.test.ts` | T025 | 单写；保留 Final 10 表断言，新增独立最小权限断言 |
| `tests/db/migration-repro.test.ts` | T027 | 单写；保留旧断言，只更新最终对象集合 |
| `tests/integration/cases-authorization.test.ts` | T050、T060、T061 | 同文件串行；场景 A / B 分 `describe`，不得合并 |
| `tests/integration/cases-*.test.ts` | T024、T051、T055、T059、T063、T069、T078 | 各自独立文件；不同任务不写同一文件 |

---

## Blockers / Stop Conditions

- Gate 任一失败：`BLOCKED — SLICE 1 IMPLEMENTATION DEPENDENCY`，停止并列出失败项与现场输出；不得私建替代 Family / Consent / RLS / 幂等 / 审计基础设施。
- G11 失败：`BLOCKED — SLICE 1 CURRENT FAMILY SEMANTICS NOT STABLE`；由 Slice 1 修复，Slice 2 不实现 Family switching。
- G5 发现 `families` UPDATE 权限被收紧：回到评审，不得改为无锁 check-then-insert。
- G9 / R1 发现 Slice 1 final 改为 `Idempotency-Key` header：先返回 Plan Review 更新契约，不得两套并存。
- T080 生成 OpenAPI 与 `specs/002-case-core/contracts/cases-api.openapi.yaml` 结构不一致：`BLOCKED — CONTRACT DRIFT`，不得修改 specs 契约或 hand-edit generated artifact。
- 任何需要修改 `Docs/**`、`spec.md`、`plan.md`、`contracts/**`、`checklists/**` 的实现便利：停止并回到上游变更流程，不得在 Slice 2 分支私改。
- 任何未批准的新表、新路由、新错误码、Case role / RBAC / Visibility Matrix / Participant / Evidence / Safety / Plan / Task / Notification / AI：停止，不实现。

---

## Completion Contract

### Historical：Tasks authoring（T001–T087；已完成、仅作历史）

历史 Tasks authoring 只产出任务图，不执行实现。T001–T087 的 `[x]` 是旧基线记录，**不是当前最终执行状态**。

### Current：Post-Slice1 Reconciliation Execution（T088–T100，全部 `[ ]`）

一个任务只有满足下列全部条件才算完成：

1. 其声明的产物存在（merge / 代码 / migration / tests / generated，以对应 Task 为准）；
2. `[VERIFY:...]` 指定的命令**实际执行**并保留输出；
3. 观察到的结果与 Expected 一致；
4. 没有为了变绿而削弱 Slice 1 Final 断言、CHECK、RLS、GRANT 或需求；
5. 偏离已记录；若改变意图，必须先回到上游文档。

当前阶段未完成，直到 T088–T100 全部 `[x]`，且 **A. Implementation verification（对象 `FINAL_IMPLEMENTATION_HEAD`）** 全部成立：

- typecheck / guard / domain / db / integration / full vitest PASS；
- `0 failed` / `0 skipped`；
- `db:migrate` #1 APPLY、#2 SKIP；`db:evidence` PASS；
- `openapi:generate` determinism、`openapi:check` PASS；
- FR 25/25、SC 11/11、Acceptance **18/18**；
- `verify-all` PASS；
- governance validator + self-test PASS；
- **CI 5/5 PASS**（Static Checks / Unit Tests / DB Migration / Integration Tests / Contract），且 **CI headSha == `FINAL_IMPLEMENTATION_HEAD`**；
- remaining implementation gap = 0。

**B. Closeout verification（对象 `FINAL_CLOSEOUT_HEAD`）** 必须成立：

- `FINAL_CLOSEOUT_HEAD = git rev-parse HEAD`（纯 bookkeeping closeout commit）；
- `origin/feat/002-case-core == FINAL_CLOSEOUT_HEAD`；
- `git merge-base --is-ancestor "$FINAL_IMPLEMENTATION_HEAD" "$FINAL_CLOSEOUT_HEAD"` exit 0；
- `FINAL_IMPLEMENTATION_HEAD..FINAL_CLOSEOUT_HEAD` diff 仅 bookkeeping/evidence；
- business code / migration / runtime tests / contracts / frozen planning semantics changes = 0；
- `git status --short` clean。

正式 completion sequence：

```text
Implementation reconciliation
↓
全部 implementation verification PASS
↓
commit + push
↓
FINAL_IMPLEMENTATION_HEAD
↓
CI(FINAL_IMPLEMENTATION_HEAD) = 5/5 PASS
↓
记录 CI evidence / Tasks completion
↓
纯 bookkeeping closeout commit
↓
FINAL_CLOSEOUT_HEAD
↓
验证 ancestry + allowed diff + remote sync + clean tree
↓
IMPLEMENT COMPLETE — READY FOR INDEPENDENT CONVERGE
```

**不得要求 `CI(FINAL_CLOSEOUT_HEAD)` 作为 T100 前置。** 若 GitHub 因 push 自动触发，仅作 supplemental evidence。若 required CI（`FINAL_IMPLEMENTATION_HEAD`）尚未完成、失败、不是同一 Head、或只有历史 CI，当前阶段不得标记完成。

此后开发 AI **必须停止**：Independent Converge / final review / CI verification 由全新 AI 执行，merge 是另一项独立决定。

**当前任务状态：T088–T100 全部 `[x]`；T001–T087 仅历史记录。**

## Post-Slice1 Reconciliation Completion Evidence（2026-11-07）

| 项 | 值 |
|---|---|
| `FINAL_IMPLEMENTATION_HEAD` | `d3c729bf15ca74d43e9bd42d846555619f9d2723` |
| Required CI workflow | `.github/workflows/ci.yml` |
| CI run ID | `42360174954` |
| CI run URL | https://github.com/pyxm1618/xiaoshuyin/actions/runs/42360174954 |
| CI headSha | `d3c729bf15ca74d43e9bd42d846555619f9d2723`（== `FINAL_IMPLEMENTATION_HEAD`） |
| Static Checks | SUCCESS |
| Unit Tests | SUCCESS |
| DB Migration | SUCCESS |
| Integration Tests | SUCCESS |
| Contract | SUCCESS |
| CI 5/5 | PASS |

本地验证（同一实现 Head）：

| 验证 | 结果 |
|---|---|
| `bun run typecheck` | PASS |
| `bun run guard:static` | PASS (0 violations) |
| `tests/domain` | 10 files / 125 tests / 0 failed / 0 skipped |
| `tests/db` | 12 files / 79 tests / 0 failed / 0 skipped |
| `tests/integration` | 39 files / 270 tests / 0 failed / 0 skipped |
| full `bunx vitest run` | 61 files / 474 tests / 0 failed / 0 skipped |
| `db:migrate` #1 / #2 | 隔离临时库 APPLY 001–003 / 二次全 SKIP；共享库两次全 SKIP |
| `db:evidence` | PASS |
| `openapi:generate` determinism | PASS |
| `openapi:check` | PASS（001 + 002 frozen semantic equivalence） |
| coverage | FR 25/25、SC 11/11、Acceptance 18/18、missing 0 |
| `verify-all --archive` | PASS（36 PASS / 0 FAIL；FR-002 平台真实性 NOT VERIFIED） |
| governance validator | PASS |
| governance self-test | 15/15 PASS |

`IMPLEMENT COMPLETE — READY FOR INDEPENDENT CONVERGE`

## Audit II Remediation Evidence（2026-11-07）

| 项 | 值 |
|---|---|
| MEDIUM-01 Runtime ↔ OpenAPI contract drift | CLOSED |
| LOW-01 `CASE_ACCESS_DENIED` message | CLOSED |
| Previous `FINAL_IMPLEMENTATION_HEAD` | `d3c729bf15ca74d43e9bd42d846555619f9d2723` |
| New `FINAL_IMPLEMENTATION_HEAD` | `b3e86dd71655bc40bc229bdf7ca347250d5ce689` |
| Required CI run | `42362602650` |
| Required CI URL | https://github.com/pyxm1618/xiaoshuyin/actions/runs/42362602650 |
| CI headSha | `b3e86dd71655bc40bc229bdf7ca347250d5ce689`（== new `FINAL_IMPLEMENTATION_HEAD`） |
| Static Checks | SUCCESS |
| Unit Tests | SUCCESS |
| DB Migration | SUCCESS |
| Integration Tests | SUCCESS |
| Contract | SUCCESS |
| CI 5/5 | PASS |

修复内容：

- `GET /api/v1/cases`、`GET /api/v1/cases/{id}` 正式声明真实可达的 `409 CURRENT_FAMILY_AMBIGUOUS`；
- `POST /api/v1/cases` 的 409 同时表达 `CURRENT_FAMILY_AMBIGUOUS`（真实可达）与 `IDEMPOTENCY_PAYLOAD_MISMATCH`（共享幂等合同，当前 public HTTP command shape 下不可达）；
- 新增真实 Fastify `onRoute` 捕获，机械比较 runtime route response status set 与 generated OpenAPI status set；
- `CASE_ACCESS_DENIED` runtime message 与冻结文本统一为 `Case access denied`。

本地验证（new implementation Head）：

| 验证 | 结果 |
|---|---|
| `bun run typecheck` | PASS |
| `bun run guard:static` | PASS |
| `tests/domain` | 10 files / 125 tests / 0 failed / 0 skipped |
| `tests/db` | 12 files / 79 tests / 0 failed / 0 skipped |
| `tests/integration` | 41 files / 276 tests / 0 failed / 0 skipped |
| full `bunx vitest run` | 63 files / 480 tests / 0 failed / 0 skipped |
| `db:migrate` #1 / #2 | 隔离临时库 APPLY 001–003 / 二次全 SKIP；共享库两次全 SKIP |
| `db:evidence` | PASS |
| `openapi:generate` determinism | PASS |
| `openapi:check` | PASS（001 + 002 frozen semantic equivalence） |
| coverage | FR 25/25、SC 11/11、Acceptance 18/18、missing 0 |
| `verify-all --archive` | PASS（36 PASS / 0 FAIL） |
| governance validator / self-test | PASS / 15/15 PASS |

`AUDIT II REMEDIATION COMPLETE — READY FOR FINAL INDEPENDENT RE-AUDIT`
---

## 基线失效声明（2026-11-07 Post-Slice1 Dependency Reconciliation）

> 下方 2026-11-06 / 2026-11-07 的 Implement Completion Evidence 与 Independent Converge Round 1–4 证据，全部基于 **Slice 1 Final remediation 合并前**的旧基线（merge base `ed0d5fb`）。Slice 1 Final 合并后：
> - 这些证据**不能**作为最终 Slice 2 结论；
> - merge `origin/main`（`ee9d07e`）后必须在**新 Head** 上完整执行 **T088–T100** 并重跑 Independent Converge；旧 T001–T087 仅作历史参考；
> - 旧 Head 的测试数量 / CI / converge 结论一律作废；
> - 旧证据中 body `idempotencyKey` / 旧 `authorize()` 形状 / 旧 `app.ts` runtime / 旧 OpenAPI 弱检查的通过结果，**不证明**新契约已实现。

## Implement Completion Evidence（2026-11-06）

### Implement base

| 项 | 值 |
|---|---|
| `IMPLEMENT_BASE_SHA`（T013 前 HEAD） | `fe7d21f5ca3fcf79cea2e8baee461e01ec8526ed` |
| 上轮已审核 Head | `999295d04e90cc39ace3ef09b1d16b9d2752bfd6` |
| 合入的 `origin/main` | `438b76120b10c2738f8176f437e15269622ad1b7`（含 G11 hotfix，PR #10） |
| G11 hotfix 上游 | `1107527f2bd135cba2a707832b02299975f4a224`（Slice 1 final）+ `438b761` |

### Implement Gate（T003–T012 重新现场执行）

| Gate | 结果 | 现场证据 |
|---|---|---|
| G1 | PASS | `git merge-base --is-ancestor 1107527… origin/main` → 0；`git merge-base --is-ancestor 438b761… HEAD` → 0 |
| G2 | PASS | HEAD `fe7d21f` 双父：`fc930d3` + `438b761`；`origin/main` 为 HEAD 祖先；工作区 clean |
| G3 | PASS | `schema_migrations` = `001_initial_schema.sql`,`002_case_core.sql`；`families.created_by_person_id` NOT NULL + UNIQUE |
| G4 | PASS | `tests/domain/authorization.test.ts` 8/8 |
| G5 | PASS | `withRlsTransaction(pool,{familyId,accountId,personId,purpose},fn)`；`has_table_privilege('xiaoshuyin_app','families','UPDATE')` = t |
| G6 | PASS | `idempotency-hash` 6/6；`integration/idempotency` 20/20；`peekIdempotency` 在 identity 上下文事务内 |
| G7 | PASS | `business_audit_events_event_type_check` / `_resource_type_check`；policy `audit_scope` |
| G8 | PASS | `db/rls` 10/10、`db/roles` 9/9；两角色 `rolbypassrls=false`、非 superuser |
| G9 | PASS（historical old baseline） | 旧基线：`openapi:check` → `PASS (no drift)`；幂等键为 body 字段（R1 body，**已 superseded by `Idempotency-Key` header**） |
| G10 | PASS | CI 5 job；main run `42056003115`（PR #10 merge）success |
| G11 | PASS | 真实 HTTP probe（Scenario A/B/C，各 5 次 + heap-order disturbance）：A 恒为 actor-owned Family（before == after）；B 恒 `409 CURRENT_FAMILY_AMBIGUOUS`（响应仅 `code`/`message`/`statusCode`）；C 单成员稳定 |

### 交付验证（T081–T084）

| 命令 | 结果 |
|---|---|
| `bun run typecheck` | PASS（root + 5 workspace，exit 0） |
| `bun run guard:static` | PASS (0 violations)；注入 `CREATE TABLE assertions` 与 `apps` 内 `FROM cases` 时 exit 1（R6/R4 真实生效），移除后恢复 PASS |
| `bunx vitest run` | **44 files / 316 tests 全 PASS** |
| `bun run db:evidence` | PASS（空库重建 + 二次 apply no-op + RLS/角色/枚举/表/策略） |
| `bun run openapi:generate` ×2 | 生成物 hash 完全一致（`d357c169…` / `b8f781eb…`） |
| `bun run openapi:check` | PASS (no drift) |
| `bun run coverage:audit` | 002：**FR 25/25、SC 11/11、Acceptance 18/18、missing 0**；001：FR 17/17、SC 8/8 |
| `node .specify/scripts/validate-governance.mjs` | PASS |
| `node .specify/scripts/tests/run-governance-tests.mjs` | PASS 15/15 |
| GitHub Actions run `42149827542`（`feat/002-case-core`） | **5/5 success**：Static Checks / Unit Tests / DB Migration / Integration Tests / Contract |

### 关键行为证据

- **单 primary**：同 Family、不同幂等键、真实并发连接 → 两条 201，聚合 `is_primary AND status <> 'CLOSED'` = 1，事件/审计各 2 条；重复 3 轮一致（`tests/db/cases-primary-concurrency.test.ts`）。
- **唯一索引兜底**：直插第二个 `is_primary=true` → `23505`；`routes/cases.ts` 无 23505 分支。
- **事务原子性**：事件 metadata 非法 → 整个事务回滚，`cases` 计数 0（`tests/integration/cases-audit.test.ts`）。
- **幂等**：同 key 重放返回同一 Case、行数不变；8 路并发同 key 只产生 1 个结果。
- **授权**：场景 A（guardian + 成员 + 非 manager）create/list 403、detail 404 且与「不存在」响应逐字节一致；场景 B（guardian 非成员）三端点均 `CURRENT_FAMILY_NOT_FOUND`，无 Case 错误码。
- **读取不写审计**：连续 5 轮 list + detail，`case_events` / `business_audit_events` 计数不变。

### Implementation diff 分类（相对 `IMPLEMENT_BASE_SHA`）

| 类别 | 文件 |
|---|---|
| expected implementation | `db/migrations/002_case_core.sql`、`packages/contracts/src/schemas.ts`、`packages/authorization/src/authorize.ts`、`packages/domain/src/{idempotency,index,cases}.ts`、`apps/server/api/src/{app.ts,routes/cases.ts,plugins/error-handler.ts}` |
| expected generated artifacts | `packages/generated/openapi.json`、`packages/generated/openapi.d.ts` |
| expected tests / evidence | `tests/db/cases-*.test.ts`（4）、`tests/domain/case-*.test.ts`（2）、`tests/integration/cases-*.test.ts`（5）、`tests/integration/openapi-cases.test.ts`、既有测试计数对齐（`migration-repro`、`rls`、`roles`、`schema-structure`、`idempotency-hash`、`openapi`）、`tests/evidence/converge-002.md` |
| expected verification scripts | `scripts/guard-static.mjs`（T071/T072）、`scripts/openapi-generate.mjs`（T076）、`scripts/coverage-audit.mjs`（T082）、`scripts/db-evidence.mjs`（T081） |
| unexpected | **0** |

### 偏差记录

1. `spec.md` 的 Acceptance Evidence 表为 **18 行**，以 `spec.md` 为准执行，审计输出 **18/18**。旧 T082 / T087 曾记「16/16」，属旧基线计数；**Post-Slice1 remediation 已统一为 18/18**（T082 / T087 / T099 / T100 与 Coverage 表均为 18 项）。
2. `GET /api/v1/cases/current` 不是注册路由，但会落入 `:id` 参数并被 UUID 校验拒绝（422 `VALIDATION_ERROR`，无 Case 字段）。`/cases/x/switch-primary` 等嵌套路径为 404。
3. `db-evidence.mjs` / `coverage-audit.mjs` 的 Slice 1 硬编码计数按新增对象同步更新（8→10 enum、10→12 table、9→11 policy），未删除任何既有断言。
4. `tests/db/schema-structure.test.ts` 的 enum 断言由 8 扩为 10 并追加 `case_status` / `case_phase` 词汇断言。

### 剩余缺口

`NONE`

---

## Independent Converge Round 1 Remediation Evidence（2026-11-06）

**Old head**: `d2e9587d143d6082c35fba281fcab86a047d7a72`
**Remediation code head**: `c382b43077aece2b72af2a259fa6d3a36244eb41`（最终 head 含本证据提交）
**Migration**: 未新增（`db:migrate` 两次均 0 new）

| Finding | 状态 | 证据 |
|---|---|---|
| 1 OpenAPI operationId / security / invalid-id | CLOSED | `tests/integration/openapi-cases.test.ts` 10/10；`tests/integration/cases-http-boundary.test.ts` malformed/nonexistent/cross-family 404 一致 |
| 2 HEAD routes | CLOSED | Case 子树无 HEAD；`HEAD /cases`、`HEAD /cases/:id` → 404 |
| 3 auth before validation | CLOSED | 无 token / 非法 token + 非法 body → 401；Slice 1 回归全绿 |
| 4 `__proto__` / NUL / Unicode key | CLOSED | 422 + 四表零写入；NUL/Unicode key 首次+重放+6 路并发均 201 |
| 5 shared mismatch | CLOSED | 真实存储行 → `decideIdempotency` → MISMATCH → 409，原行/原 Case 不变 |
| 6 A07 / A06 / A13 | CLOSED | 普通 member 三端点；`case_events` 默认拒绝；真实 POST 故障注入回滚 |
| 7 scope guard | CLOSED | `guard-scope.test.ts` 12/12，注入即 exit != 0，清理后 PASS |

**全量**: `bunx vitest run` → 48 files / 347 tests，0 failed / 0 skipped；coverage 002 FR 25/25、SC 11/11、Acceptance 18/18；governance PASS；openapi:check PASS。

### Round 1 收尾证据

- 最终 head：`2ae1769`；CI run `42177284538` → **5/5 success**。
- 全量 `bunx vitest run`：48 files / 347 tests，exit 0。
- A13 故障注入改为按 Family 限定（`WHEN (NEW.family_id = ...)`）+ 每轮唯一 trigger 名，消除与并行套件的相互影响。

---

## Independent Converge Round 2 Remediation Evidence（2026-11-06）

**Owner-approved technical amendment**: logical idempotency key identity is stored exactly in bytea for new `CASE_CREATE` rows（`plan.md` D-11.1 / `data-model.md` §5.5 / `contracts/authorization-rls-and-idempotency.md` §5.1）。

| 项 | 状态 | 证据 |
|---|---|---|
| Finding 3 auth 早于 content parsing | CLOSED | Case 路由 `onRequest: app.authenticate`；无 token / 非法 token + raw `__proto__` → 401；已认证 → 422 零写入 |
| Finding 4 exact logical identity | CLOSED | migration `003_case_idempotency_key_bytes.sql`；`tests/db/case-idempotency-representation.test.ts` 7/7；`tests/integration/cases-idempotency-identity.test.ts` 5/5 |
| Finding 7 R6 完整覆盖 | CLOSED | `guard-scope.test.ts` 19/19；覆盖 tasks / case_followup_schedules / goals / intervention_instances / data_requests / memory_* 与所有 DDL 形态 |
| Logging 敏感泄漏 | CLOSED | `error-log-redaction.test.ts`：仅 requestId/method/route/sqlstate；secret/token/body 均不出现 |

**新增 migration**：`db/migrations/003_case_idempotency_key_bytes.sql`（001/002 未修改）。
**全量**：`bunx vitest run` → 51 files / 367 tests，0 failed / 0 skipped；`db:evidence` PASS；`openapi:check` PASS；governance PASS。

---

## Independent Converge Round 3 Remediation Evidence（2026-11-06）

| 项 | 状态 | 证据 |
|---|---|---|
| R6 跨行 / SQL comment 绕过 | CLOSED | 整文件 `normalizeSql()` + `\s+` 匹配；`guard-scope.test.ts` 25/25（新增 6 个跨行 / 注释形态） |
| Generic 500 契约 | CLOSED | `errorHandler` 统一处理 ≥500；Case route 5xx rethrow；placeholder / trigger 故障 / DB 异常均返回唯一 generic body |
| Owner amendment 文档自洽 | CLOSED | `plan.md` §2.3 / §5.2 / §5.4 / D-11 / Impact；`data-model.md` §5.1 baseline 化 |
| 003 重复 DDL | DONE | 删除重复 `DROP NOT NULL`；空库 replay PASS |

**全量**：`bunx vitest run` → 51 files / 375 tests，0 failed / 0 skipped。

---

## Independent Converge Round 4 Remediation Evidence（2026-11-07）

| 项 | 状态 | 证据 |
|---|---|---|
| A — R6 nested comment / literal false positive | CLOSED | 词法器改为 blockDepth + 单引号 / dollar-quote 空白化；`guard-scope.test.ts` 38/38（3 个嵌套真阳性 + 5 个字面量负向） |
| B — replay 任意 stored status/body | CLOSED | REPLAY 仅接受 `201 + CaseResponse`；status 0/200/500 与损坏 201 body 均 generic 500；`cases-idempotency-identity.test.ts` 9/9 |
| C — 003 rollback / recovery 文档 | CLOSED | `plan.md` D-11.2 状态 A/B；总 Rollback 节区分 002 与 003；删除「回滚不涉及数据迁移」的错误表述 |

**全量**：`bunx vitest run` → 51 files / 390 tests，0 failed / 0 skipped。


## FE003 R2 Proposed tasks（2026-12-02；全部未执行）

本节将原r2-tasks.md的五项任务接入规范tasks入口，只跟踪FR-R2-01–06。Proposed；未Freeze、未执行、未获实施准入。原历史任务文本与完成勾选完整保留。真实回访基准、源披露/逐动作判断、安全说明/资源、严格DTO及原FR-017窄例外仍待原owner和正式Authority链决定。当前Main的#338仅为工程规则，不提供这些来源或转换授权。

- [ ] T101 [REQ:FR-R2-01,FR-R2-02,U03,U04;技术§9/§28.3] 002与实际owner签回基准真实来源、viewer/Case/purpose/version和失效规则；收齐008/012/Safety/Referral披露/动作/支持源，逐项记录PASS/BLOCKED/UNKNOWN，来源缺失不造历史。根审核原FR-017窄例外、现有GET独立语义与备选入口，冻结严格DTO和失败语义，完成Checklist/Analyze/Audit1后才进实现。 [VERIFY:根审核记录绑定spec/plan/tasks及合同Blob、具名源回执；无基准明确比较不可核实，未决项0才可实施]
- [ ] T102 [REQ:FR-R2-01,FR-R2-03,FR-R2-06,V1-C21;技术§9.1] 冻结及获授权后，先在现有Case读取/授权测试建立RED，再最小实现当前管理者同案R2投影，按源权限过滤；保留默认七字段、current-family语义和统一详情404，禁止暴露私密/旧结论。 [VERIFY:真实PG的cases-read/cases-authorization/cases-scope定向RED-GREEN；同案通过，跨案/跨家庭/撤权/用途变化零泄漏，NEEDS_REVIEW及替代/撤回不报当前确定事实]
- [ ] T103 [REQ:FR-R2-02,FR-R2-03,FR-R2-06,U04,V1-C02,V1-C03] 先测无/失效/错误viewer或purpose基准、仅updatedAt/version变化和真实可披露变更，再实现经T101批准的最小只读比较；基准未知时不造无变化或已读事实，不新增访问历史。 [VERIFY:同合成Case实库断言比较未知与真实变更；读取前后Case/event/audit/基准回执记录不变；源漂移不得跨版本输出确定结论]
- [ ] T104 [REQ:FR-R2-04,FR-R2-05,FR-R2-06,U04,U19;产品§20–22] 先测真实/缺失逐动作资格与公开等待条件、HOLD/LOST/CLOSED、双合法并行路径、原因未获准披露及资源不可用，再消费原owner只读结果；不复制写gate、不生成资源或推进Referral。 [VERIFY:用具名owner的真实合同和合成PG场景核允许/不允许/未核实，缺源不返回行动目标；读取后资格改变的实际命令仍拒绝，显示/点击不产生CONTACTED/CONNECTED]
- [ ] T105 [REQ:FR-R2-01,FR-R2-06,U04;技术§28.11;FR-025] 串行生成正式合同并验证普通Case消费者兼容、R2严格响应与失败传播；以准确实现head跑规定测试和治理、交独立Audit2及Owner。前端#33另以匹配构建/部署、同合成案、批准Step4完成微信回访观察。 [VERIFY:openapi:generate/openapi:check、相关Case/合同tests、项目要求检查及准确六项CI实际输出；各项0业务写、真实PG RLS证据和独审记录，微信/发布缺失单列NOT VERIFIED，不用本规划或旧CI冒充]
