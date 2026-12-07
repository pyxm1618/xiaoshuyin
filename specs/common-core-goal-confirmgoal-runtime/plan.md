# Common Core Goal / ConfirmGoal Runtime — Implementation Plan

## Upstream Traceability

This plan implements only the current Authority projected in `spec.md`. Authority Docs are immutable inputs for this feature.

## Constitution Check

- Authority Phase: `Phase 4 — Execution Closure / 执行闭环`.
- Early prerequisite rationale: current Phase 3 T1 canonical deterministic E2E requires the real `GOALS -> ConfirmGoal -> PLANNING` path; this prerequisite does not start full Phase 4 or reorder the roadmap.
- One Common Core Case phase authority: PASS by design.
- A2010 completion is required for ConfirmGoal eligibility: PASS by design.
- No Scene/A2010 direct phase write: PASS by design.
- ConfirmGoal re-checks current primary / advancement authority at execution time: required.
- Authorization / Consent / Safety / Compliance fail closed: required.
- No Plan/Intervention/Review expansion: required.
- No Authority changes: required.
- Runtime work MUST NOT begin until the implementation-ownership prerequisite has merged into main.

## Implementation Topology

Expected production paths after the governance prerequisite is merged and latest main is re-read:

- `packages/domain/src/goal-*.ts` — typed Goal schema/repository/domain primitives; use only the finite modules actually needed by the runtime implementation.
- `packages/domain/src/index.ts` — SHARED Goal public-domain export composition only.
- `packages/authorization/src/authorize.ts` — SHARED existing single authorization owner; future runtime may add the explicit `CASE_CONFIRM_GOAL` action through the registered feature allowlist and MUST NOT create a second authorization framework.
- `apps/server/api/src/services/goals.ts` — Goal application orchestration and `ConfirmGoal` transaction composition.
- `apps/server/api/src/routes/goals.ts` — `POST /api/v1/cases/:id/goals` boundary.
- `apps/server/api/src/app.ts` — SHARED route composition only.
- `apps/server/api/src/openapi-spec.ts` — SHARED existing static OpenAPI projection only if required by the current contract workflow.
- `packages/generated/openapi.json` — SHARED generated output from the existing OpenAPI generator; MUST be regenerated/committed when the source projection changes.
- `packages/generated/openapi.d.ts` — SHARED generated output from the existing OpenAPI generator; MUST be regenerated/committed when the source projection changes.
- `db/migrations/026_common_core_goal_confirm_goal_runtime.sql` — planned next migration on the current baseline; MUST be renumbered through a new governance prerequisite if latest main occupies 026 before implementation starts.

No Plan runtime module is permitted.

## Shared Error Contract Constraint

The future Goal runtime MUST first reuse the repository's existing public error contracts and schemas when they can express the Authority-required failure semantics.

This prerequisite does **not** pre-authorize `apps/server/api/src/plugins/error-handler.ts`, `packages/contracts/src/schemas.ts`, or other shared error infrastructure. If runtime implementation proves that the current formal error contract cannot express an Authority-required Goal/ConfirmGoal error or schema, the runtime developer MUST stop and create a separate minimal governance/ownership prerequisite before modifying that shared infrastructure.

## Persistence Design

The migration will project the V1 Goal minimum model with:

- Case and Problem Formulation version identity;
- Goal contract fields;
- dependency references;
- confirmation actor/time;
- review state;
- immutable/auditable confirmation identity;
- same-Case/formulation integrity;
- current-confirmed uniqueness/concurrency defense appropriate to the repository pattern;
- forced RLS/family isolation consistent with existing Case/Problem Formulation tables.

## Application / Command Design

`ConfirmGoal` executes as one atomic database transaction. The concrete code ordering may follow the repository's established transaction/authorization pattern, but the following semantic gates MUST all be re-read/re-validated at execution time before advancement:

1. lock/re-read Case and validate expected Case version;
2. verify current Case `phase = GOALS`;
3. verify current primary / advancement authority still permits this Case to advance;
4. read/lock current Problem Formulation and require `CONFIRMED / CURRENT`;
5. read Goal and verify exact binding to the current formulation/version;
6. verify Goal contract completeness;
7. verify Digital Use A2010 solution-stage prerequisite = `COMPLETED`;
8. verify the current user confirmation is real, traceable and attributable to an authenticated actor;
9. re-check Authorization through the existing single authorization owner;
10. re-check Consent;
11. re-check Safety;
12. re-check Compliance;
13. perform stale/concurrency checks for Case/formulation/Goal and reject competing or stale advancement;
14. atomically persist Goal confirmation/audit and perform exactly one `GOALS -> PLANNING` Case advancement;
15. return the existing authoritative result on exact idempotent replay.

A Goal that was saved while the Case was primary does not retain permanent advancement permission. If primary / advancement authority changes before `ConfirmGoal`, the command rejects and Case remains GOALS.

A2010 completion is only an eligibility prerequisite. A2010, Scene services and clients cannot write `cases.phase = PLANNING`; only Common Core `ConfirmGoal` owns that transition.

## API Boundary

Use only the Authority-listed `POST /api/v1/cases/:id/goals` capability. Its request body is a strict discriminated union with required `operation = SAVE | CONFIRM`; missing or unknown operations are rejected and branch selection MUST NOT be inferred from field presence, `goalId` presence, repeated calls, Goal completeness, or a `confirm: true/false` flag. No second Goal confirmation endpoint is permitted.

### SAVE branch

`operation = SAVE`:

```text
validate current GOALS / primary-advancement eligibility / exact current confirmed formulation
→ persist unconfirmed Goal/version bound to that formulation
→ return exact persisted goalId + goalVersion
→ do not write confirmation actor/time
→ do not execute ConfirmGoal
→ Case remains GOALS
```

### CONFIRM branch

`operation = CONFIRM`:

```text
read explicit exact persisted goalId + goalVersion
→ reject if missing/nonexistent/stale or not bound to the exact current formulation
→ reject any attempt to create, save, or mutate Goal contract content in the CONFIRM payload
→ execute the formal ConfirmGoal gates and one atomic transaction
→ success => persist server-derived confirmation actor/time and GOALS → PLANNING
```

SAVE and CONFIRM are intentionally time-separable. A Goal saved while primary does not retain advancement authority: if primary/advancement eligibility changes before CONFIRM of that same exact saved Goal/version, CONFIRM rejects and Case remains GOALS.

The `operation` discriminator only expresses SAVE vs CONFIRM intent. Authentication, `If-Match`, `Idempotency-Key`, ETag and Case-version/concurrency semantics continue to follow the repository's canonical patterns and are not replaced by `operation`. `SAVE` is a persistence operation, not a new formal `SaveGoal` Domain Command.

The current OpenAPI workflow generates `packages/generated/openapi.json` and `packages/generated/openapi.d.ts` from `apps/server/api/src/openapi-spec.ts`, and CI requires the committed generated artifacts to remain synchronized.

## Migration Strategy

Before runtime coding, re-read the actual latest migration sequence. Current planning baseline ends at `025_slice16_post_merge_forensic_remediation.sql`; therefore `026_common_core_goal_confirm_goal_runtime.sql` is only reserved by this topology prerequisite. If main changes first, stop and reconcile governance rather than reusing an occupied number.

## Verification Plan

- Contract completeness and pure validation.
- A2010 incomplete rejection: `ConfirmGoal` rejected, Case remains GOALS, Goal not promoted to authoritative confirmed Goal.
- Primary/advancement eligibility changed after Goal creation: `ConfirmGoal` rejected and Case remains GOALS.
- Authorization / Consent / Safety / Compliance gate matrix.
- Wrong phase / stale formulation / stale Case version.
- Duplicate and concurrent confirmation.
- DB FK, same-Case binding, RLS/family isolation.
- Atomic rollback.
- Real canonical integration path from confirmed/current Problem Formulation through A2003-A2010, A2010 COMPLETED, valid Goal and `ConfirmGoal` to PLANNING with no administrator SQL phase fabrication.
- Static guards proving A2010/Scene cannot directly write PLANNING and proving A2010 completion is required before `ConfirmGoal`.
- OpenAPI source + generated output synchronization through the existing generator/check.
- Exact-head repository Contract, Static Checks, DB Migration, Unit Tests, Integration Tests, Spec Governance and `verify-all` in the runtime PR.

## Stop Conditions

Stop rather than guess if latest main changes the Goal Authority, phase command, gate ownership, migration sequence, implementation ownership, or current Problem Formulation/Case transaction pattern.

Also stop if the current formal public error contract cannot express an Authority-required Goal/ConfirmGoal failure. Do not expand error-handler/contracts under this prerequisite; create a separate minimal governance/ownership prerequisite only when that need is proven.

## Confirmed Goal source correction

V1 Technical Design §29.6 allows dependency invalidation to change an affected confirmed Goal from `CURRENT` to `NEEDS_REVIEW` while retaining its exact confirmation and lifecycle. Migration 049 reconciles the persistence check with the existing controlled review-state transition. The existing confirmation command continues to require a current Goal and its exact current basis. Use the canonical A3000 reassessment route to prove that a parent can supersede their own supporting assertion while the original evidence and confirmation remain recorded.

## 08 / O1 bounded delivery plan — 2026-12-01

**Status: candidate for independent Audit 1, not implementation authorization.** Base main `a38256b8f849c7926e48fc48da86b4c934e5c300`. No changes to Authority Docs or historical SQL. Reuse AGENTS, existing 003/004/Goal, 044, 049, 056, 033/035/040 propagation and shared authorization/transaction/idempotency owners. Phase 4; limited Phase 1 Participation/Evidence seams only. See [strict candidate contract](contracts/participant-goal-responsibility.md).

### Root cause and decisions
- Current routes/participations.ts response records DIALOGUE_MESSAGE under PARTICIPATION, without general Case authority. Current recordStatement/insertEvidenceAssertion uses manager-oriented CASE_READ/FAMILY_MANAGEMENT and source confirmation identity checks. 044 app.goal_responsibilities_supported requires every person be the transaction actor with that actor's matching DIALOGUE_MESSAGE. Goal SAVE and CONFIRM both call it; changing only Evidence producer cannot pass. 056 app.require_sourced_plan_task_responsibility already requires exact confirmed/current Goal and child's current SELF_STATEMENT/SOURCE_CONFIRMED assertion, but seeded evidence is not a live path. Maintain all existing adult/self-only and privacy negatives.
- Narrowly extend the existing participation responses transport with an explicit responsibility command variant, rather than adding a generic writer or second Goal endpoint. Legacy requests without discriminator retain their exact strict request and response behavior. Do not auto-convert any feedback.
- Use an append-only marked Assertion with an immutable binding to the active predecessor Goal row, participation, exact action and intended next version. This is action-specific source metadata on the Evidence Owner, not a consent or task ledger. For the final Goal, use one real successor SAVE; compare immutable substantive predecessor content, allow only the validated responsibility/ref additions and their exact evidence dependencies; then normal exact CONFIRM. Save without child obligations remains possible; no draft may silently assign them. No reuse across successor versions. The producer may resolve only its actor's authorized draft identity and action, never return broad Goal/Case contents.
- The user must explicitly submit the action for shared Goal/Plan responsibility; no reliance on age-gate alone, hidden prompt, inferred consent, or release of private messages. The output is an opaque evidence reference and exact basis identity for the actor to share with the authorized Goal writer. Backend E2E uses separate real identities and this explicit transfer. Normal client presentation/handoff is FE-010/appropriate goal slice work and needs its own approved Step 4. No new notification, invitation type, or multi-member portal.
- Do not use plain family-scoped Assertion visibility as permission. New marked source rows must be inaccessible to generic Evidence readers/writers and direct arbitrary insertion; authorized narrow Goal/Plan consumers validate exact source identity, binding and current validity without releasing unrelated content. Keep regular RLS unchanged for old rows. If direct app-role arbitrary SQL can construct acceptable marked evidence using mutable caller context, it is not a trusted producer; require finite DB-verifiable identity/provenance (reuse established trusted session/commit patterns where needed, no second system). Use the selected exact trusted signer/definer/ACL/RLS reader and key provisioning contract; Audit 1 must validate it before implementation. The new function and ACL cannot be a generic caller-supplied positive JSON verifier.
- Preserve 044 existing owner rules for DIALOGUE_MESSAGE and replace only the finite confirmation guard for exact marked-child references; 056 must resolve the same child proof through the narrowly scoped owner, preserving its current checks. Do not weaken any common Plan admission. Goal-specific dependency revalidation must check marked refs without enabling generic Formulation or RAG use. Retraction is an append-only successor (UNCONFIRMED with explicit withdrawal marker, not FACT or a fabricated dispute), not mutating history or using a Consent record.
- Use the selected independent signed commitment and exact existing Family serialization fence in [trusted commitment and serialization contract](contracts/goal-responsibility-trusted-commit.md). This replaces the former command-first tentative ordering; #247 has Family before its command key and the existing Goal/withdrawal/revoke runners have distinct command namespaces. The actual reachable path inventory and precise corrections are specified there.
- Explicitly reuse current authorities for actual Safety, compliance, session hard disable, current Case, current formulation, active membership/participation; no minor direct family-management action. A minor's own current undertaking is not approval for Under-14 CASE coverage or any other purpose.

### Path admission candidate (finite; no implementation here)
`.specify/implementation-ownership.json` adds 059, exact goal-responsibility provisioning script and narrow Evidence/service seam entries only; existing ownership of route, schema, auth, Goal, shared outputs and idempotency retained/selected per longest-match rule. No broad prefix or new feature owner.
| Path | Existing / proposed Owner |
|---|---|
| apps/server/api/src/routes/participations.ts; packages/domain/src/participants.ts; packages/contracts/src/schemas.ts | 004 (transport/participation) |
| apps/server/api/src/services/goal-responsibility.ts; packages/domain/src/goal-responsibility.ts; apps/server/api/src/services/goals.ts; packages/domain/src/goal-runtime.ts | common-core-goal-confirmgoal-runtime |
| packages/domain/src/evidence.ts; packages/domain/src/internal/evidence-authorization.ts; packages/domain/src/repository.ts | 003 (exact entries proposed for first two, existing shared repository) |
| db/operations/provision-goal-responsibility-commit-key.mjs | common-core-goal-confirmgoal-runtime (independent scoped key provisioning) |
| db/migrations/059_goal_self_responsibility.sql | common-core-goal-confirmgoal-runtime (proposed exact forward migration; reservation not effective until merge) |
| packages/domain/src/idempotency.ts; apps/server/api/src/idempotency.ts; packages/authorization/src/authorize.ts; apps/server/api/src/authz.ts | existing Goal / 004 owners |
| apps/server/api/src/openapi-spec.ts; packages/generated/openapi.json; packages/generated/openapi.d.ts | existing shared 004/Goal owner; exclusive sync coordination with #247, #161/#164/#185 |
| packages/domain/src/index.ts | existing Goal owner if export needed |
| apps/server/api/src/app.ts | existing shared-api-composition owner 004; pass already-existing runtime.sessionSecret to participation route registration only, no token issuer/auth plugin or other registration change |
Tests: `tests/integration/goal-self-responsibility.test.ts`, `tests/db/goal-self-responsibility.test.ts`, `tests/domain/goal-self-responsibility.test.ts`, plus existing `tests/integration/participations-responses.test.ts`, `tests/integration/openapi-participations.test.ts`, `tests/integration/openapi-runtime-drift.test.ts`, `tests/integration/openapi.test.ts`, `tests/integration/digital-use-canonical-no-model.test.ts`, `tests/db/goal-responsibility-evidence-upgrade.test.ts`, `tests/db/goal-runtime-schema.test.ts`, `tests/db/migration-atomicity.test.ts`, `tests/db/evidence-rls-grants.test.ts`, `tests/integration/evidence-writer-authorization.test.ts`, Phase 4 common snapshot suite. No changes to other production files without prior separate exact admission. If migration helpers, dependency owner, or additional source paths beyond the selected provisioning seam prove necessary, stop and obtain exact supplemental approval; never silently widen. Tests are not a source of new authority.
Current main registry reserves through 058. The bounded remote reservation inventory is now recorded in [exact evidence](evidence/migration-reservation-059-060.json), classifying every listed ref at the pinned Main and comparing all outstanding tips. No competing 059 allocation found. The snapshot excludes ancestor/exact closed historical tips from active reservations and cannot establish unpublished local-only work. Independent recheck, latest-main/refs drift gate and AI 2 shared-writer acknowledgement still required before actual admission. No simultaneous edits to #247. See selected lock/trust contract for concrete ownership sequencing.

### Verification / release
Independent Audit 1 must review this exact plan/spec/checklist/tasks/contract and all path allocations. No task marked completed, no new implementation or tests here. T2010–T2014 are the only new tasks; don't reopen historical T2001–T2009. Required RED/GREEN covers live two-person HTTP and real runtime-role SQL, fresh/upgrade/replay, auth before replay, exact current basis/actions, privacy and derived data, deterministic failure and rollback, withdrawal races, existing 044/056, full static/contract/governance/CI and independent Audit 2. Actual WeChat delivery and O2/O3 remain independent.

## Baseline refresh
The original inspected Main was f4be97589aa71e95ca780931e41fbbdce37eaa5c. Main a38256b8f849c7926e48fc48da86b4c934e5c300 adds R05 family alliance changes only (no change to the nine candidate files or 044/056/Consent/Goal source paths); preserve the new Authority and generated files verbatim. The supplement's cited §1.2, §2.6, §7.10, §9 and other relevant rules are unchanged. Independently recheck actual Main before final admission. No runtime writes.

### Revision 3 lineage predicate and current baseline
Use the exact private LINEAGE_EXISTS guard described in the trusted-commit contract to detect retraction before any dependent Goal exists, not a generic RLS-filtered successor query. T2011–T2013 include the real pre-first-SAVE negative. Base now 8f65ac7bc2b05d90bc6682af7353fae70d3cba95; preserve intervening unrelated main changes. No product code or shared generator write; pending independent Audit 1 and complete reservation evidence.

## FE-006 当前 Goal 正式技术计划（Planning AI 2，2026-12-07）

基线 Main `b091479141ac2943fddaf813189c0972190b7b55`，冻结 Spec `a103e946371b058f763a1b20eb0f2e4aaa984c27`，GRR-001–009 与历史 GCR-001–018。承接 U07/U18、V1-C02/C05/C20/C21/C27、技术 §9、§28.3/28.11、§29.5–29.6。共同结果释放采用 [case-read-release.md](contracts/case-read-release.md)。历史提案的 Authority/topology 初始条件已由 #367 关闭。

### 当前性、披露与动作

| 需求 | 实施合同 |
| --- | --- |
| GRR-001 / 006 / 007 | `routes/goals.ts` 增加唯一独立 GET `/api/v1/cases/:id/goals/current`，operationId `getCurrentGoal`、strict `CurrentGoalResponse`。复用公共事务与 Case 错误约定，沿现有 Goal malformed 规则。Case version 源自锁内 Case，当前 ACTIVE Goal 用 `lockActiveGoal` 或同一既有 repository 的合法读取接缝。只有已获准区分存在/可见性且证明确无 ACTIVE 可给 ABSENT，否则 MASKED。NEEDS_REVIEW 有资格按证据 PRESENT。 |
| GRR-002 / 003 | 当前 F 复用 008 同事务 `readCurrentFormulationDisclosure`，Goal 持久绑定则按其精确 F row/version 和源许可独立判断，不使用当前 F 替换其绑定。goalId 为稳定公开 ID，goalVersion 为持久版本，禁止暴露 row PK。身份与状态、正文、各 refs 列表、确认人/时间独立判定。全部正文来源才可释放整体，列表须完整且逐项可披露，仅被应用角色 RLS 读到、历史确认或 protected proof 通过均不能授正文/引用披露；traceability 缺失时 MASKED。合法空 list 须证明为空，不能把被过滤结果改成公开空列表。 |
| GRR-004 SAVE | 独立 CASE_SAVE_GOAL、GOALS/primary/open、各现有 Safety/Consent/Compliance、当前已确认且可执行的 F、全部必需当前依赖，最终只有可披露 caseVersion + F id/version 才可 ALLOWED。无 Goal 或未确认旧 F Goal 都检查当前 F；确认的 ACTIVE 阻断覆盖。SAVE 不预测未来 payload 或引用，不附加一般 A2010 门槛。不从 nullable 投影推可写。 |
| GRR-004 CONFIRM / 008 | 独立 CASE_CONFIRM_GOAL、同事务 exact ACTIVE UNCONFIRMED CURRENT Goal、持久合同完整且精确绑定当前 F，调用既有 `assertStoredGoalCurrent` 及相同 package/Consent/source/Compliance 门禁。复用 `assertA2010Completed`，其 `getScenePackageBinding`、当前包 A2010 COMPLETED 和 solution-stage READY 均为必需。下列 059 防线同样属于 CONFIRM read gate，读取不得调用 transition。已知失败 BLOCKED，不可安全证明 UNKNOWN，两者均只有 decision。合法 ALLOWED 还需要可公开的 exact goalId + goalVersion + caseVersion。POST 保留 SAVE/CONFIRM、If-Match、idempotency 命名空间及唯一阶段 writer，GET 不返回写许可凭证。 |
| GRR-005 / 009 | protected 方案见下文；新 GET、双会话、零业务写、原 POST 和生成合同覆盖见 T2015–T2019。 |

Case / F / Goal 的锁序为 Family→Case→F→Goal，保持 059 与 Goal writer 的顺序。ABSENT 使用 Family/Case 稳定窗口下查询真实 ACTIVE 行的结果，且要先确认数据库的现有 `goals_family_scope` 和管理者披露合同均允许区分空态。008 的当前 F 函数复用给两线，Goal 持久绑定使用同一 source owner 的 exact-row 包装，防止只校验碰巧同 ID 或用当前 F 的访问许可替换旧绑定许可。

CONFIRM 必须覆盖 `059::app.confirm_goal_transition` 的写前资格：精确 manager/Case OPEN+GOALS+primary+version、F current/version/status/review、Goal ACTIVE/UNCONFIRMED/CURRENT、完整合同及 F dependency coverage、A1001 package 锚/A2010、时效及后继/冲突、参与者的 current attributable source、exact Consent 链头、actor/creator/ACTIVE participants/实际 Digital Use target 的 CASE-processing Compliance。用现有 `goals.ts` 的 `assertStoredGoalCurrent`、`assertGoalEvidence`、`assertGoalDependencyConsents`、`assertGoalCompliance` 和 `assertA2010Completed` 作为 read gate。仅 DB 才能确认的 protected 条件继续交 059，任何其他 SQL-only 前置在本 Plan 路径内未建立同源判定时先返回 UNKNOWN，按影响确定具体补充路径，不得从应用 shape 直接给 ALLOWED。原 POST 保留 DB 拒绝保障。T2017 的逐项 fixture 同时指向 GET 与真实 POST，检测两处决策偏差。

### 059 有限 proof bridge

历史 DDL 不修改。为 `db/migrations/077_goal_current_read_proof.sql` 请求具体前向路径；076 已有原 owner 登记，077 仍以协调窗口重验为准。新 SQL 入口只接受短效且事务绑定的已签名 proof envelope及其 keyId/MAC，返回内部“全部必要 protected proof 通过”布尔量。重复使用现有 Goal responsibility 信任根、key 生命周期和签名编码；新增只读 protocol tag，与 commit tag 分域，复用 `services/goal-responsibility.ts` 的签名组件及现有本地 provision 路径，现有配置和密钥权限保持。无 key 无正向 proof。不同于私有谓词的既有 app ACL，桥先验证 session_user/owner、MAC、transaction ID、精确 current account/person/epoch/expiry、Family scope 与 session GUC、真实 manager membership、目标 Case 以及签名中仅随真实服务器派生的公开 Goal id/version。不得用客户端传入的 Goal 或 Assertion 来构造该签名。签名绑定 protocol、accountId/personId/epoch/sessionExp、familyId、caseId/caseVersion、goalId/goalVersion、transactionId、同事务 DB releaseAt 与短签发/过期时间。签名只是服务端请求来源证明，SQL 继续按事实重验。拒绝其他事务的重放、超出短有效窗的 releaseAt 或未命中当前 Case version。

桥锁定/重读 Case、exact active unconfirmed current Goal 及绑定；所有 protected refs、person/action 从该持久版本中派生，拒绝历史、异案、其他 Purpose、任意参与者/Assertion 参数，禁止暴露源、存在或拒因。用同一份原 059 私有 lineage/membership/active minor/protected Assertion 逻辑，需对时效接受统一的 DB `releaseAt`，并在原 4 参数调用处保留既有 wall-clock 默认；通过前向迁移将该逻辑抽为私有带时点的内部函数，原 ACL、owner、检查及已有调用行为保持，应用角色不能调用两个私有入口。bridge 负责扩展**读取期间**对 protected 源的参与、membership 和 account 失效锁。对另一个 Account/Person 要在 Family 之后取得的读锁使用 NOWAIT 并失败整笔，避免与其 Account→Family writer 形成反向等待；与 participation/Consent/Evidence 锁实际配对应进双会话验收。若早先在释放前观察到数据变化，可完整重开一次，超过则按真实失败处理。

沿 059 `goal_responsibility_access` 的 backendPid/xid/row scoped guard，由原 owner 建立、清除，异常由事务撤回。GET 允许该暂态 DML，业务状态不写入，禁止 rollback mutation 试探、泛用 protected Assertion 读取、直接授予私有谓词 EXECUTE。Protected proof 即使为 true，仍不得暴露受限正文或 refs。真实生产桥需测试精确正例、交叉 Family/Case/Goal/version、过期/重放 envelope、token/参与撤回、不同承诺 action、后继更正、旧 F、故障清理、ACL 与 Guard=0；可重用原 059 的真实两人 HTTP fixture，不仅断言形状。

### 路径与 Mode B

按最长匹配，Goal 现有 `apps/server/api/src/routes/goals.ts`（schema 与 SAVE/CONFIRM Schema 共处）、`apps/server/api/src/services/goals.ts`、`apps/server/api/src/services/goal-responsibility.ts`、`packages/domain/src/goal-runtime.ts`、`apps/server/api/src/app.ts`、`apps/server/api/src/openapi-spec.ts` 与两个现有 `packages/generated/openapi.{json,d.ts}` 已有归属。Goal 狭义 read gate 在这些路径内重用，不修改原 OpenAPI POST/旧写语义。新增 `tests/integration/current-goal-read.test.ts`、`tests/db/current-goal-read.test.ts`；已存在测试作回归。原 059 的迁移归属不授权新迁移。Mode A 缺应用可调用的有限 bridge 和两线共用源接缝，裁定 **Mode B**。

双方 Audit 1 后建议由原 #334 同一次有限准入提交以下规则，保持原责任域，既有路径只增列需要的消费者；新增路径为 EXACT：

| 路径 | 需准入的功能与边界 |
| --- | --- |
| `apps/server/api/src/auth/case-read-release.ts` | 002 / Goal 共用，事务、来源回调、最终 release；复用 001 认证与 Auth adapter，auth plugin 不变。由 Goal 的 PR 2 作为唯一生产 writer。 |
| `apps/server/api/src/app.ts` | 加 002；只为新 GET 使用已有 sessionSecret。Goal PR 2 只接 Goal 注册；在该变更合 Main 后由 #335 PR 2 接新 Case 路由。 |
| `apps/server/api/src/authz.ts`、`packages/domain/src/repository.ts` | 已有 authz 可由公共 helper 导入而不修改。repository 有现成 actor Account SHARE；需新增精确 Person/membership 行锁时，仅 Goal 实施改写 repository 并保留 001/003/006，授予 Goal 窄准入。无新 RLS 模型。 |
| `apps/server/api/src/services/problem-formulations.ts`、`packages/domain/src/problem-formulations.ts` | 加 Goal。由 Goal PR 2 在 008 原规则和审查下供两线消费，只提取同事务 008 披露/来源时间接缝，不另复制 008。002 不修改这两条路径。 |
| `apps/server/api/src/services/digital-use-assessment.ts` | 加 002，限 `authorizeSceneRead` / `currentSceneEnvelope` 同事务读取的提取。012 规则、写方法、Scene schema 保持。由 #335 PR 2 使用。 |
| `db/migrations/077_goal_current_read_proof.sql` | Goal 唯一 owner、有限 bridge 和私有时点接缝、精确 ACL。无工具可以代 Owner 宣告迁移排期或实际生效。 |

现行 governance CHANGE binding 逐一消费已授权路径，候选规划/准入提交不包含 implementation binding、生产代码、Authority 或模板修改。Owner 合并 PR 1 并验证 Main 后 Planning Freeze 绑定的 scope 才能进入 PR 2。共同接缝与 Goal 优先，#335 依赖前者的实际合入；共享 OpenAPI 一次一写，同一窗口前重做 drift/生成检查。

### 验收

RED 先证缺路由、错披露或无正向桥，GREEN 在真实 PostgreSQL 角色＋已批准等价 fixture 上用冻结矩阵验证。至少存在无 Goal 与旧 F 的实际可 SAVE、现有锁下成年自身有效 CONFIRM、再使用 059 两人正例验证确切 protected CONFIRM；“所有都 UNKNOWN”不算正向业务验收。历史 confirmed 但 NEEDS_REVIEW 不消失，无权方不得区分存在性。两种失效顺序与读取后独立拒绝 stale POST，既有 POST 生命周期和 OpenAPI 语义保持。用 `bun run openapi:generate` / `bun run openapi:check`，精确目标 tests 后 `bun run verify-all`、六项正式 CI、独立 Audit 2。 [T2015–T2019](tasks.md) 保持未执行。

## 历史 FE-006 读取候选

以下保留旧增量对当时规划条件的记录，当前以本节正式候选及 #367 生效合同为准。

## Current Goal read projection — conditional planning increment

NOT ADMITTED. After the separate real-topology prerequisite and normal Authority/API convergence, add the approved GET /api/v1/cases/:id/goals/current to this feature. This explicitly supersedes only the original POST-only read-scope restriction once approved; the sole mutation endpoint, SAVE/CONFIRM discriminator and phase authority are unchanged. Original implementation task states remain intact.

Reuse current actor/family CASE_READ for disclosure; CASE_SAVE_GOAL and CASE_CONFIRM_GOAL remain independent. Current ACTIVE Goal identity/version, persisted review/confirmation/lifecycle and exact formulation binding are read facts. NEEDS_REVIEW must not be filtered into absence. A SAVE decision can only authorize an attempt against the present basis: it cannot validate future user content. CONFIRM targets one persisted exact version and uses all current writer gates, including current A2010 package/node and solution-stage READY facts. Writes always recheck.

Use existing Formulation execution-basis/Consent/Evidence/package/Compliance owners; extract shared read-compatible gate evaluation only where necessary inside existing Goal-owned paths. Do not call saveGoal/confirmGoal or run writes then roll back as a probe. Caregiver readAuthorizedDraftGoal is not the Goal reader: it requires saved_by == confirmed_by == current actor, owns baseline, and cannot read an unconfirmed draft. Intervention eligibility is for Intervention, not Goal.

Protected #298 source truth requires a separately admitted finite proof bridge, scoped to authorized actor/Family/Case and exact persisted Goal/version, with boolean or approved safe decision only. Do not grant app access to goal_self_responsibility_valid or arbitrary Assertions. The existing private predicate internally inserts/deletes access guards, so reusing it through an approved bridge is not a pure SQL-read-only transaction. Guard cleanup, rollback, no residual access, no business writes, revocation/expiry/concurrency, and current time/session checks must be demonstrated. If a pure SQL-read-only transaction is required, a new equivalent owner-owned primitive is needed; do not claim the existing predicate satisfies it. Before that bridge exists, protected CONFIRM positive remains unverified.

Read snapshot protocol is selected against actual source writers, not copied wholesale from #247. Its professional-release READ COMMITTED requirement is specific to that release owner. Existing tx helper supports REPEATABLE READ, which is a possible coherent fact snapshot but not proof of expiry/withdrawal freshness or future POST permission. Revalidate actual identity/authorization and time-sensitive facts at the defined response boundary; no new policy is invented here. Coordinate shared OpenAPI writer; generated contracts follow approved single source. No Step 4 visual design is required for this backend read/protocol work.

### Proposed delivery mode under the current Spec Kit workflow

This is provisional planning preparation while the read contract is unresolved, not Planning Freeze. Use `.specify/README.md` Slice delivery workflow: Planning AI 1 records scope/acceptance and exact Spec Freeze first; Planning AI 2 then completes Plan/Checklist/Tasks/Analyze/Audit 1 and Planning Freeze against exact Blobs. Owner development authorization is separate. Do not record a completed stage merely because this local planning commit exists.

Select Mode B when the protected-source bridge needs a new finite migration/path: planning and real Ownership admission belong in PR 1, effective only after Owner merge and actual CI; implementation/test/evidence/Audit 2 then use PR 2. Required separate Authority-unit topology admission and consuming Authority convergence have concrete machine-governance dependencies; they are not administrative splits or a reason to create a fresh PR for every stage. If the final bounded implementation needs only already-owned paths, Mode A can be selected after its actual Authority/contract dependencies are satisfied. The Owner's designated coordinator schedules the final merge window; there is no push/PR/merge authorization in this candidate.

### Current Main governance convergence correction — PROPOSED (2026-12-06)

The merged #338 finite AUTH139 compatibility interpreter and #336 real 8-feature/13-selector topology coexist on Main. The exact transition policy .specify/authority-139-compatibility.json has transitions=[]; it grants no revision. Do not reopen either governance delivery. For both FE003/FE006, the intended existing authority-only compatibility mode (AUTHORITY_ONLY_COMPATIBILITY_V1) allows precisely the two registered ## Requirements selectors to change; the other eleven must be VERIFIED_COMPATIBLE with actual unchanged requirement sections and published operation evidence. The original proposed GRR section is currently outside that selector. A future approved shared authority candidate must place the actual GRR-001–009 requirements within the registered Goal Requirements selector, preserve GCR-013 and the POST SAVE | CONFIRM contract, and use the fixed tests/authority-contracts/139-goal-read.json contract, together with the corresponding Case contract. This is not permission to modify Authority or publish an unimplemented API now. The existing helper requires a separate policy-only exact transition grant approved on protected Main (previous/new Doc Blobs, topology digest, two exact reviewed Spec/requirement identities, reviewed test Blobs and contract Blobs), followed by an authority-only candidate with exact impact, two fixed contracts, snapshot, and compatibility evidence, no production/generated OpenAPI delta. This avoids cosmetic edits to eleven unaffected requirements. The grant is not present; owner decision and exact reviewed candidate are still required. Both feature PRs remain separate planning/implementation work lines; coordinate shared Authority work once, not self-authorize in either consumer.

A new Head was necessary because the prior official Spec Governance run 47629335410 counted already-merged Main changes against the obsolete base, including 50 product files and 17 change-binding manifests. This bounded Main synchronization preserves all unrelated merged source; new candidate CI remains to be verified. No production work is authorized.
