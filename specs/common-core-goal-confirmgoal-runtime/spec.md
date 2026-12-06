# Feature Specification: Common Core Goal / ConfirmGoal Runtime

**Feature Directory**: `specs/common-core-goal-confirmgoal-runtime`  
**Status**: PLANNED / GOVERNANCE-PREREQUISITE ONLY  
**Authority baseline**: `origin/main@9b474bb633c3e62c162cf810d759014008e43950`  
**Authority Phase**: `Phase 4 — Execution Closure / 执行闭环`

> This feature is a downstream implementation projection of the current V1 Authority. It does not create or modify product semantics.
>
> Goal belongs to Phase 4, but this PR does **not** start or reorder full Phase 4 implementation. The prerequisite is being registered early only because the current Phase 3 T1 canonical deterministic E2E must traverse the real Common Core `GOALS -> ConfirmGoal -> PLANNING` path, while current main lacks the finite governance/ownership prerequisite required for a future runtime PR. Plan / Intervention / Review runtime remains out of scope.

## Upstream Traceability

| Authority | Projection |
|---|---|
| `Docs/V1产品需求.md` §2.4 | Case phase is distinct from service status. |
| `Docs/V1产品需求.md` §2.5 | A current confirmed Problem Formulation is required before Goal confirmation. |
| `Docs/V1产品需求.md` §2.6 | Goal contract: baseline, target change, observation method/window, protective conditions, parent actions, participant responsibility evidence when required, review point. |
| `Docs/V1产品需求.md` Case Phase / Digital Use parallel-lanes contract | `GOALS` does not skip A2003-A2010; A2010 solution-stage prerequisites remain part of the normal flow. |
| `Docs/V1技术设计.md` §6.7 | `GOALS --ConfirmGoal--> PLANNING` is the formal phase transition; primary and Safety guard Confirm Goal. |
| `Docs/V1技术设计.md` §7.3 | Goal minimum model and `CURRENT / NEEDS_REVIEW` review state. |
| `Docs/V1技术设计.md` §12.3B.6 | Common Core Case aggregate is the single Case phase authority; A2010 completion is a ConfirmGoal eligibility prerequisite and A2010 is not a phase writer. |
| `Docs/V1技术设计.md` §28.3 | Public Goal capability is `POST /api/v1/cases/:id/goals`. |
| `Docs/V1技术设计.md` Phase 4 | Goal is part of `Phase 4 — Execution Closure / 执行闭环`. |

## Scope

In scope for the future runtime only:

1. V1 minimum Goal persistence owned by Common Core.
2. Goal creation/save only for a legal current `GOALS` Case and the current confirmed Problem Formulation.
3. Exact persistence of Goal contract fields, dependency refs, review state, confirmation actor and confirmation time.
4. A server-owned `ConfirmGoal` application/domain command.
5. Atomic Goal confirmation plus `cases.phase: GOALS -> PLANNING`.
6. Authorization, Consent, Safety and Compliance fail-closed gates.
7. Stale formulation / stale Case version protection.
8. Duplicate and concurrent `ConfirmGoal` convergence.
9. Family / Case isolation, FK integrity, RLS and auditable confirmation.
10. The existing Authority endpoint shape `POST /api/v1/cases/:id/goals`; no product endpoint invention.

This prerequisite PR itself contains no production/runtime implementation.

## Explicit Out of Scope

- Full Phase 4 implementation or roadmap reordering.
- Plan persistence/runtime, `ActivatePlan`, Intervention Selection, Review runtime.
- Phase 3 C4/C5/C6/T1/T2 production code.
- C8-C12, Slice 17, Professional Knowledge, frontend, production-readiness work.
- Direct A2010 or Scene writes to `cases.phase`.
- Admin-SQL phase fabrication in tests.
- Authority Doc changes.
- Changes to PR #70, #58, #63 or #67.

## Requirements

- **GCR-001 — Goal contract fidelity:** a confirmable Goal MUST contain non-empty baseline refs, target description, observation method, observation window, protective conditions, parent actions, review point, dependency refs, and participant evidence whenever a participant responsibility is represented.
- **GCR-002 — Formulation binding:** every Goal MUST bind the exact current confirmed Problem Formulation version for the same Case.
- **GCR-003 — Legal creation state:** Goal creation/save MUST reject a Case that is not in `GOALS`, is not primary/eligible under current Case advancement authority, or has a non-current/non-confirmed formulation.
- **GCR-004 — Real confirmation:** AI MUST NOT manufacture user confirmation. Confirmation actor/time MUST be server persisted and traceable to an authenticated authorized actor.
- **GCR-005 — ConfirmGoal gate:** `ConfirmGoal` MUST lock/re-read the current Case and server-side re-check all advancement prerequisites at execution time: current Case phase is `GOALS`; the Case still satisfies current primary / advancement authority; the current Problem Formulation is `CONFIRMED / CURRENT`; the Goal contract is complete; the Goal is bound to the exact current formulation/version; the user confirmation is real and traceable; Digital Use A2010 solution-stage prerequisite is `COMPLETED`; and Authorization, Consent, Safety and Compliance are not blocking. A2010 completion is an eligibility prerequisite only; it is not a phase writer.
- **GCR-006 — Single phase writer:** only the Common Core owner executing `ConfirmGoal` may perform `GOALS -> PLANNING`; A2010, Scene services and clients MUST NOT write that transition.
- **GCR-007 — Atomicity:** Goal confirmation, confirmation audit and Case phase advancement MUST commit or roll back as one transaction.
- **GCR-008 — Idempotency/concurrency:** replay of the same Goal/version returns the authoritative result without a second transition; a competing Goal/version or stale Case version conflicts; concurrent confirms converge to one authoritative confirmed current Goal.
- **GCR-009 — DB integrity:** Goal belongs to one Case/Family, references a valid formulation version for that Case, and invalid cross-case/cross-family references fail closed.
- **GCR-010 — Review state:** a Goal usable as downstream execution basis MUST expose `CURRENT / NEEDS_REVIEW` separately from lifecycle/confirmation state. When dependency invalidation moves a confirmed Goal to `NEEDS_REVIEW`, preserve its existing confirmation actor, time, and lifecycle (V1 Technical Design §29.6).
- **GCR-011 — No empty confirmed Goal:** DB/application invariants MUST prevent construction of a confirmed/current Goal that bypasses the formal command where the existing lifecycle defense pattern requires database enforcement.
- **GCR-012 — Integration proof:** a real canonical path MUST prove `confirmed/current Problem Formulation -> Case GOALS -> A2003 ... A2010 normal solution-stage flow -> A2010 solution-stage prerequisite COMPLETED -> valid Goal -> ConfirmGoal -> Case PLANNING` without administrator SQL phase writes. A2010 completion MUST NOT itself write `PLANNING`.
- **GCR-013 — Single-endpoint Goal transport:** the only public Goal mutation endpoint is `POST /api/v1/cases/:id/goals`, and its request body MUST be a strict discriminated union with required `operation = SAVE | CONFIRM`. `SAVE` persists an unconfirmed Goal/version bound to the exact current Problem Formulation, returns its exact persisted identity/version, never executes `ConfirmGoal`, never writes confirmation actor/time, and never advances Case phase. `CONFIRM` MUST explicitly target an already-persisted exact `goalId`/`goalVersion`, MUST NOT create a missing Goal or mutate/save Goal contract content, and is the only operation that maps to the formal `ConfirmGoal` command. Missing/unknown `operation`, implicit field-presence inference, `goalId`-presence inference, second-call inference, `confirm: true/false`, automatic confirmation of a complete Goal, and any second public Goal confirmation endpoint are forbidden. Existing Authentication, `If-Match`, `Idempotency-Key`, ETag and Case-version concurrency conventions remain independent of this discriminator.

## Acceptance Scenarios

1. Case remains current primary/advancement-eligible, current formulation is confirmed/current, A2010 solution-stage prerequisite is COMPLETED, Goal is complete and exactly bound, all gates allow, and real actor confirmation advances exactly once to PLANNING.
2. Incomplete Goal is rejected and Case remains GOALS.
3. Goal bound to a stale formulation is rejected.
4. Case outside GOALS is rejected.
5. Invalid/unauthorized actor is rejected without information leakage.
6. Authorization, Safety, Consent or Compliance block prevents confirmation and phase change.
7. Duplicate replay returns the existing authoritative result without duplicate confirmation side effects.
8. Concurrent confirms yield one authoritative confirmed current Goal and one phase advancement.
9. Cross-family/cross-case Goal or formulation references fail at application and/or DB defense.
10. Tests never fabricate PLANNING with administrator SQL.
11. **A2010 incomplete negative:** with Case phase = GOALS, Problem Formulation = CONFIRMED/CURRENT and a complete Goal, if A2010 solution-stage prerequisite != COMPLETED, `ConfirmGoal` is rejected, Case remains GOALS, and the Goal is not promoted to the authoritative confirmed Goal.
12. **Primary changed negative:** after `operation = SAVE` persists a Goal while the Case is primary, if primary / advancement authority changes before `operation = CONFIRM` targets that same exact saved Goal/version, `ConfirmGoal` is rejected and Case remains GOALS.

## Acceptance Evidence

Future runtime PR must provide:

- domain/service tests for GCR-001 through GCR-008;
- explicit negative tests for A2010 incomplete and primary/advancement eligibility changing after Goal creation;
- PostgreSQL migration/integrity/RLS tests for GCR-009 through GCR-011;
- integration proof for GCR-012;
- architecture/static guards proving both that A2010/Scene runtime cannot write `GOALS -> PLANNING` and that A2010 completion is required before `ConfirmGoal`;
- canonical Contract, Static Checks, DB Migration, Unit Tests, Integration Tests, Spec Governance and `verify-all` evidence on the exact candidate Head.

This prerequisite branch intentionally contains no production/runtime implementation.

## Bounded 08 / O1 — Self-confirmed Goal responsibility (admission candidate, 2026-12-01)

**Status: PROPOSED / NOT YET ADMITTED.** This is a finite Phase 4 projection of V1 Product §1.2, §2.2, §2.6–2.7, §17.3, §18, V1-C02/C05/C06/C08/C20/C21/C22/C24/C28/C39 and V1-X05/X06; Technical §§7.2–7.3,7.10,9,10,28.3,28.8,29.5–29.6. Existing 004 FR-036/037, 003 Evidence and GCR-001/004/005/010/013 remain the owners. This supplement supersedes only the historical restriction that all Goal responsibility evidence must be the Goal writer's own DIALOGUE_MESSAGE, for the single new explicitly authorized minor path. It never makes a private participation message usable.

### Clarifications and requirements
- **GCR-014** — An authenticated 14–17 Person in a currently ACTIVE participation may expressly undertake their own action for the current shared Goal basis. This is a new, deliberately shared action statement, not promotion of a private message, acceptance of an invitation, agreement to a parent's obligations, broad cross-member information Consent, guardian Consent, or confirmation of the Goal. Require current server age provenance, minor mode, current same Family membership, Case/participation authority, current processing permission and applicable Safety/Compliance. UNKNOWN, UNDER_14, non-active or unauthorized actor are denied on this new branch. Existing adult path remains intact. Actual legal/platform processing gates remain applicable; no claim of release.
- **GCR-015** — The Evidence Owner produces an append-only exact STATEMENT / SELF_STATEMENT / SOURCE_CONFIRMED with subject and source both the authenticated Person; server derives Case, Family, participation, record time and exact draft basis. The action is explicitly submitted for use only in that shared Goal's responsibility and corresponding Plan/Task responsibility, not general evidence, Formulation, Assessment, other Case, AI/model use, or private message disclosure. Do not grant CASE_READ or arbitrary evidence-write access. Use existing assertions, not a parallel undertaking/Consent table. Ordinary FR-036 raw feedback remains unchanged.
- **GCR-016** — Bind to existing active unconfirmed Goal draft and its exact version, current confirmed Formulation, action text and current actor. Parent may first SAVE a complete Goal with no child responsibility. Child confirms against that persisted basis; only the immediately succeeding Goal version, with identical substantive basis and that exact action/ref, can consume it. No circular requirement for an already-confirmed Goal. Altering target, baseline, Formulation, observation, protections, parent actions, review point or unrelated dependencies requires new explicit confirmation; no copying to another draft/version. The Goal Owner alone SAVE/CONFIRM and advances phase; keep the caregiver command self-only and existing 056 exact current non-conflicting source-confirmed predicate.
- **GCR-017** — A child may retract this undertaking without withdrawing unrelated participation; participation withdrawal, loss of current authority, conflict, supersession, invalidity or changed basis must disqualify it. Retraction/correction preserves original history and disables affected future execution and reminders; route precise dependents to existing independent NEEDS_REVIEW/invalidity via Evidence/Dependency Owner; do not change lifecycle mechanically or expose original private text. Require current authority before any receipt disclosure or replay. An action commitment is not a Consent grant/revoke.
- **GCR-018** — A genuine authenticated application flow (not administrator-created Assertion or phase writes) must reach Goal confirmation and a common Plan snapshot referencing the exact same evidence/action, with independent tests for misuse, stale/revoked source, concurrent change and rollback. No new common Plan writer, child task execution UI, FE reorder, general Consent purpose, or under-14 processing expansion. This scope does not close O2/O3 or T004–T007.

### Acceptance
GCR-014–018 use the finite internal/HTTP contract in [participant-goal-responsibility.md](contracts/participant-goal-responsibility.md), supplemented by the existing 004 and 003 projections. Explicit confirmation binds only one child action. A parent may save/confirm a Goal containing only their own responsibility or no child undertaking without new child participation. The existing legal adult positive and arbitrary private response negative must stay green. Any authority conflict or inability to isolate this narrow source at database and consumer boundaries stops the candidate before implementation.

## Current Goal read projection — approval candidate, NOT ADMITTED

This bounded addition continues the existing Phase 4 feature. Requirements GRR-001–009 below carry the earlier 2026-12-02 Goal read proposal; they are proposed downstream requirements, not API/Authority approval. Serve only the existing authenticated current management actor through CASE_READ/FAMILY_MANAGEMENT, with source/purpose disclosure checked separately. No other member or child gains full-Goal access.

Prior to implementation: independently register real downstream topology for AUTH-V1T-139 and necessary finite read-proof production/migration paths; separately converge the Technical Authority API addition, the original POST-only spec/plan restriction and all declared artifacts through normal impact governance. No unimplemented-unit exemption, private predicate grant, new confirmation endpoint, client rule or borrowed caregiver eligibility is authorized by this candidate. Existing tasks, completion flags and #298 behavior remain unchanged.


- **GRR-001**：已认证且获准的同案读取返回精确 Case identity/version 与当前 ACTIVE Goal 的稳定 `goal_id + version`。`goals.id` 是内部 version-row PK，不替代 public Goal identity。不得筛掉 NEEDS_REVIEW 后谎报无目标。没有可披露目标时保持批准的中性掩蔽，不曝光存在、数量、来源和原因。
- **GRR-002**：只有获准正文可返回；正文至少承接现有 GoalContractInput 的目标、观察方法/窗口、保护条件、家长行动、复盘点、精确绑定。baseline/dependency/responsibility refs 和文字需要独立披露/用途证据；没有“Family 内全可见”默认。与当前 Formulation 的区别必须可表达，不能把旧 binding 改写为当前 F。
- **GRR-003**：lifecycle、confirmation、persisted review_state 三维原样投影；既有确认 actor/time 只在受众允许时返回。确认历史不证明当前 execution basis，也不证明客户端上一命令成功。
- **GRR-004**：READ、SAVE、CONFIRM 分别计算。READ 是访问授权，不依赖 GOALS/primary/A2010 等写前置；SAVE 资格绑定当前 confirmed/current、可用于目标的 exact Formulation，表示本次可尝试提交，未知用户内容仍由原 POST 验证；CONFIRM 资格绑定已经持久化且完整、当前、未确认的 exact Goal/version，并核对全部现行写前置。不得从 A2010 完成、Scene downstream.available、phase、旧回执或 GET 权限推出写许可。
- **GRR-005**：读与写使用同一 server-owned predicate/owner facts，不复制规则。SAVE 不要求一般 A2010 完成；CONFIRM 独立核对绑定包、A2010 COMPLETED 和当前时间线/总结 READY。读不能执行 mutation 作为探测；受保护责任必须经过原私有 source predicate 的获批有限只读接缝。
- **GRR-006**：一次一致授权快照内组合 Case、当前 F、Goal、公开资格。读不创建 Session、ai_run、Goal/version、Case event、业务 audit、idempotency slot、Scene node/artifact、Plan/Task/Reminder，不推进或重写状态。现有身份认证沿用，不为了跨设备再造领域状态机。
- **GRR-007**：无效会话 401，资源不存在与已知无权同形 404，未知 DB/服务错误真实失败，不伪装空/权限拒绝。authorized empty 只在批准可披露无目标且实际证明时表达；掩蔽 null 不能被标成“你还没有目标”。动作失败或 unknown 不压成允许。
- **GRR-008**：后续原 POST 不改变严格 SAVE/CONFIRM discriminator、If-Match、独立幂等命名和精确版本。GET 资格不是 capability token，POST 必须重新验证。更正/撤回/权限变化/并发后的最新读只能证明现状；请求归因仍需原命令回执，GET 不自动重放、不另造 receipt read API。
- **GRR-009**：真实 HTTP/PG 验证无目标、保存、后继版本、确认、待复核、掩蔽与读取失败；正常 FE005 同案确认进入，模拟两个客户端/重登恢复，后续在批准环境完成真实设备与 #298 本人责任串验。未经新证据不得宣称完整 U07 或可上线。

### Proposed increment decision ledger

Planning-only candidate on `ceab3a8ff9ea2e0a21df49fc68708aa1f5559c36`. #330 changed delivery process and CI configuration, not the Goal business baseline. Spec Freeze: NOT RECORDED for this increment. Planning Freeze / Audit 1: NOT PERFORMED. Owner development authorization: NOT GIVEN. Audit 2 / implementation / technical delivery / production approval: NOT PERFORMED or NOT GRANTED. The appended plan and tasks are provisional review material, not permission to start implementation or completed Spec Kit stages.

Existing approved facts below are constraints to carry forward, not new questions for the Owner. A new GET, its audience/content contract and public decision shapes remain Proposed even when their underlying gate already exists.

| Proposed requirement | Existing authority/fact; no new decision needed | Increment still requiring approval or verification |
| --- | --- | --- |
| GRR-001 | Same-Case identity, public goal_id/version and current ACTIVE row are existing persistence facts. | Publish a current-Goal read operation and choose authorized empty versus neutral masking. |
| GRR-002 | Existing Goal contract fields and original source/purpose boundaries remain authoritative. | Approve the exact public read shape and content scope for the existing management actor; no child/member grant is proposed. |
| GRR-003 | Lifecycle, confirmation and review_state are separate; persisted history is not execution permission. | Freeze which actor/time and dependency details may be disclosed in the new response. |
| GRR-004 | CASE_READ, CASE_SAVE_GOAL and CASE_CONFIRM_GOAL are existing distinct actions. SAVE and CONFIRM are distinct operations. | Approve the new read-side action result shape, including unavailable/unknown and attempt-only SAVE meaning. |
| GRR-005 | Existing Goal/Formulation/Evidence/Consent/Safety/Compliance/A2010 owners retain their rules; no client eligibility. | Independently admit a finite protected-source proof bridge and verify same-truth behavior; no private EXECUTE grant. |
| GRR-006 | Read/navigation must not change business state or create a command intent. | Verify the chosen snapshot and expiry/withdrawal protocol; distinguish private transient guard writes from business writes. |
| GRR-007 | Authorization and infrastructure failure remain distinct; unknown cannot become success or no Goal. | Approve public masking/error/blocked reason disclosure using existing error contracts where applicable. |
| GRR-008 | Original POST discriminator, If-Match, exact Goal/version, idempotency and write-time rechecks remain binding. | Verify new read projection preserves them; no new receipt or confirmation route is requested. |
| GRR-009 | Actual PG/HTTP, contract and eventual real-platform evidence remain separate obligations. | Execute only after actual dependency admission; planned examples are not evidence. |

Decision coverage: 9 requirements reviewed = 9 Proposed increments with explicit existing constraints + 0 rejected + 0 unreviewed. No requirement is admitted by this ledger. The smallest requested Owner choice is the management-only current Goal read and server action projection; existing write rules and roles require no re-approval. Normal Authority/API convergence and necessary independent registry admission still precede implementation.

### Owner scope approval record — 2026-12-02, relayed by the coordinating work line

The Owner replied “批准按这个范围推进” to the two bounded read projections: first audience is only the account already authorized to manage the Case; FE-003 may receive disclosable changes, next action or waiting, and approved help; FE-006 may receive the current Goal/version and separate SAVE/CONFIRM judgments. The coordinating work line relayed authorization to prepare and submit backend technical-document and development planning changes; merge remains a separate Owner decision. This records actual scope approval, not a new role, source-disclosure bypass, approved API schema, Spec Freeze, Planning Freeze, Audit 1, implementation authorization or merge authorization. The earlier Proposed decision ledger is preserved as the historical pre-reply state; its open public shape, proof and formal Authority-chain prerequisites remain open unless explicitly resolved by this approval.

### Current read decision matrix — proposed clarification, not Spec Freeze (2026-12-06)

The original management-only audience and product scope are inherited. The following are a bounded clarification of GRR-001–009, not an approved public DTO or a new permission. U18 is used only for existing disclosure/revocation/correction boundaries; this increment does not implement the data-rights system.

- READ returns current authorized facts independently of write eligibility. The stable public Goal identity is goal_id + version; preserve the persisted exact F binding and current F as distinct facts. Internal row PK, protected raw refs and reasons that reveal hidden existence are not public fields. A proven and disclosable absence may be explicitly empty; absence of visibility is a neutral mask, not a claim of no Goal. 401 / uniform 404 / actual infrastructure failure retain separate meanings.
- SAVE: even with no Goal, a current exact CONFIRMED/CURRENT F, legal GOALS/primary Case, actor-specific command authority and current required dependency/purpose/Consent/Compliance/Safety basis must be established. An existing unconfirmed Goal tied to an old F does not authorize use of that F; a new SAVE attempt can be evaluated only against the separately proven current F, without treating old refs as current. An active confirmed Goal blocks replacement. A necessary but restricted, missing or unverified dependency makes the affected decision UNKNOWN or BLOCKED, never ALLOWED. A positive SAVE decision is attempt-only against this basis, not validation of proposed content or its future evidence. Final POST revalidates all content, version and current gates.
- CONFIRM: requires the exact persisted active unconfirmed Goal version, complete contract, same current F, current sources/dependencies, current command authority, A2010 COMPLETED on the current package and solution-stage READY. Any known blocking gate is BLOCKED; unresolved proof is UNKNOWN. If authorized disclosure of the reason itself is absent, release only the approved neutral decision, never a hidden source identifier or existence clue. A historical confirmation remains history, not a new CONFIRM action or execution permission.
- Both reads share the existing Identity/Authz, Consent and Evidence owners; a response is eligible for release only at a defined owner-approved authorization/source boundary. For both winner orders, require: invalidation that wins before the boundary (Hard Disable/session epoch, token expiry, membership/participation/Consent revocation, source withdrawal/retraction) cannot expose the invalidated fact or positive action; a read that wins may only release what was authorized at its recorded boundary, and no subsequent POST gains authority from that GET. Exact serialization, clock/expiry check, public denial shape and owner-approved safe decision vocabulary remain pending. REPEATABLE READ alone is not proof of this contract.

Public path/strict DTO/empty-mask/error reason allowlist and protected proof bridge still need actual Authority/owner convergence. The above matrix does not grant new database access, introduce a new source purpose, or permit protected proof from the existing caregiver reader. No task is commenced.
