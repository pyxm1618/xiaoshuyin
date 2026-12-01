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
