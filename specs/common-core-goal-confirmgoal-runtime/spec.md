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

依据 D5，`A2001_MODEL_PROCESSING`仅供获准成年照护者本人对确证只涉及本人的当次 A2001 新首答单独选择意愿识别。未选择、拒绝或撤回均可照常答题，提交首答不产生模型授权。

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

**FE-006 — Current Goal read contract (§28.3 / U07, existing U18 disclosure boundary, V1-C05/C21/C22/C27/C28)**

- **GRR-001** — Explicit manager-only `GET /api/v1/cases/:id/goals/current`, operationId `getCurrentGoal`, with no body or client-trusted actor/Family input. Use current Family, CASE_READ/FAMILY_MANAGEMENT and RLS; distinguish current ACTIVE public `goalId + goalVersion` from internal row PK and exact `caseId + caseVersion`. Do not filter ACTIVE NEEDS_REVIEW into absence. This supersedes only the historical POST-only *read-scope* restriction; GCR-013's sole public mutation remains unchanged.
- **GRR-002** — Return only current purpose-authorized content. Goal text fields, baseline/dependency refs and participant responsibilities require actual source/content disclosure independently of CASE_READ. Where a text body may carry private material and whole-body disclosure cannot be proven, mask the entire content. Preserve current F separately from the Goal's persisted exact F binding; never substitute the current F for an older binding, or expose protected raw source identifiers/text. A source's hidden null is not a proven absence.
- **GRR-003** — Read independently persisted lifecycle, confirmation and review state. Confirmation actor/time only when allowed for this viewer/purpose. Historical confirmation is not new command success, execution basis or permission.
- **GRR-004** — READ, SAVE attempt and CONFIRM exact-version are distinct. SAVE attempt against the currently confirmed/current, usable exact F: require current Case GOALS/primary and actor's CASE_SAVE_GOAL, Safety/Consent/Compliance and all necessary current F/dependency basis. No Goal does not block valid SAVE; an existing unconfirmed old-F Goal requires evaluation against the separate current F and never authorizes using old refs; confirmed active Goal cannot be replaced. SAVE is not validation of future payload; no generic A2010 condition. CONFIRM requires CASE_CONFIRM_GOAL, exact active unconfirmed complete persisted current Goal with current binding, current sources, all existing gates, current package A2010 COMPLETED and solution-stage READY. Unknown or restricted necessary basis yields UNKNOWN or known BLOCKED, never positive. No inference from GET/phase/Scene/receipt alone.
- **GRR-005** — Reuse existing Goal/Formulation/Consent/Evidence/Compliance/Scene owners and same rule truth. Protected 059 predicate is not an application permission: only a finite authorized Goal/Evidence owner bridge bound to verified current actor/Family/Case and server-derived exact persisted Goal/version and its protected responsibility; return only approved minimal decision. No arbitrary ref/person/action oracle, private EXECUTE grant, generic protected Assertion read, caregiver draft reader or shape-only proof. Existing private function performs transient guard INSERT/DELETE; any reuse must demonstrate true ACL/RLS, expiry/withdrawal and both winner orders, cleanup and rollback with no residual guard or business writes; not represent it as pure SQL-read-only. If missing, protected positive CONFIRM remains blocked/unknown. No mutation probe, including rollback probe.
- **GRR-006** — Strict independent read envelope; no creation of Session, AI run, Goal/version, Case event, business audit, idempotency, Scene node/artifact, Plan/Task/Reminder or state transition. The same common release boundary as FE003 applies. The original Authentication/Consent/Evidence and Goal owners retain authorization and source currentness rules; current account status/epoch/token expiry, membership/participation, current consent/source and exact Goal/F/Case basis must be proven at release. If invalidation wins first no invalidated fact/positive decision; read-first releases only its authorized boundary facts. Snapshot alone does not prove current authority. No new purpose, grant or role.
- **GRR-007** — Invalid session 401, missing/known unauthorized Case uniformly 404, existing malformed-request and real service/database failure contracts unchanged. Authorized/provable absent Goal is distinguished from neutral mask. No reason code exposes hidden Goal/source existence, internal IDs, or private text. Unknown/blocked action is not permission.
- **GRR-008** — POST `/api/v1/cases/:id/goals` remains sole mutation, strict `SAVE | CONFIRM`, If-Match, independent idempotency namespace and exact persisted version. Read is not a capability token or receipt API; all writes independently revalidate. GET does not attribute the previous request or replay it. GCR-001–018 historical runtime constraints remain.
- **GRR-009** — Real PG/HTTP RED→GREEN, contract and integration test coverage of proven empty vs mask, current/old F, SAVE/CONFIRM decisions, stale/withdrawn source, two clients/re-login, historical confirmation vs current eligibility, both invalidation orders, protected ACL and guard cleanup, failure and no business writes. FE005/FE006 actual platform verification and production approval remain separate; no claims from Authority-only tests.

**CurrentGoal transport projection and release matrix (normative field groups)**

- 200 strict `CurrentGoalResponse`: required `caseId,caseVersion,currentFormulation,goal,save,confirm`. Extra properties forbidden. UUID/version bounds and status vocabularies reuse current Goal/F/Case contracts. currentFormulation is `{state:"AVAILABLE",formulationId,formulationVersion,status,reviewState}` or `{state:"UNAVAILABLE"}`, never raw F body. goal is `{state:"ABSENT"}` only where proven authorized absence, `{state:"MASKED"}` where existence/identity cannot safely be disclosed, or `{state:"PRESENT",goalId,goalVersion,lifecycleStatus,confirmationState,reviewState,boundFormulation,content,confirmation}`. Bound F is an independently authorized exact `{state:"AVAILABLE",formulationId,formulationVersion}` or `{state:"UNAVAILABLE"}`; do not infer equality. PRESENT requires all disclosed identity/status fields lawful and current. Only ACTIVE current Goal may be PRESENT.
- Content is `{state:"AVAILABLE",value:GoalReadContent}` or `{state:"MASKED"}`. GoalReadContent is strict and has `targetDescription,observationMethod,observationWindow,protectiveConditions,parentActions,reviewPoint` with existing SAVE field constraints plus independently gated `baselineRefs,dependencyRefs,participantResponsibilities`, each a strict `{state:"AVAILABLE",value:...}` (reuse existing SAVE item schemas) or `{state:"MASKED"}`. A list may be AVAILABLE only if its contents, identities and completeness are all approved; no partial list as full truth. Protected responsibility proof alone is not content permission; raw protected Assertion content/id and any restricted refs must not be released. If the text group itself may contain undisclosable source material, entire content MASKED. confirmation is independently gated `{state:"AVAILABLE",confirmedBy,confirmedAt}` only for actual confirmed history or `{state:"UNAVAILABLE"}`; no synthetic actor/time.
- save/confirm are independent strict discriminated unions. For save, ALLOWED carries `basis:{caseVersion,formulationId,formulationVersion}`; for confirm, ALLOWED carries `basis:{caseVersion,goalId,goalVersion}`. BLOCKED and UNKNOWN contain only `decision` (known negative gate vs unverified). ALLOWED requires lawful release of exact basis; otherwise neutral UNKNOWN/BLOCKED and no actionable basis. No private denial reasons, inference from a missing field or arbitrary DTO. The DTO is a read view, not a reusable write grant or assertion of payload validity.
- For release, invalidation-first (including Hard Disable/epoch, session expiry, membership/participation, Consent, correction/retraction/source expiry) denies release of affected fact/decision, whole Case denial same 404 and authentication failure 401. Read-first only within provable authorized boundary; subsequent POST always fresh. Use existing owner-controlled identity/Family/Evidence locks/currentness as applicable, not a new global lock or copied professional release semantics. 059 proof owner retains finite scope and ACL. Unknown evidence may block positive subresult; real infrastructure exceptions remain failures.
- Maintain original T2015–T2019 work line. No new source privileges, new runtime phase or domain writer; actual bridge migration/path if necessary must be separately admitted. The two approved normative contract test subjects check Authority and selected requirements only, not implemented runtime eligibility.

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

## M1-1.4 本人明确的可观察现实生活变化（有限 Spec）
[Scope / Specify / Clarify / Acceptance](m1-observable-life-change/spec.md)：Owner 2027-01-01 的正式产品裁决，补既有 Goal 唯一 owner 的本人采用与可复盘定义，不扩专业规则、资料读取或后续阶段；原 Authority 和历史版本保留。待 Plan AI1 精确冻结、Plan AI2 审核及 Mode B 有限独立准入。

## M1-1.4 当前本人目标草稿新观察来源（有限联合 Spec）
[Scope / Clarify / Acceptance：补充实际观察与后续本人采用](m1-current-goal-observation-source/spec.md)。沿既有 M1-1.4 本人可核现实改变规格，只补当前精确版本的真实 Goal-purpose 来源关联、独立物理提交与本人采用；原首次目标、普通消息、历史及权利规则不变。候选 #528 的126须先实际受保护准入，随后的003/Goal有限冻结与审核才可实施。
