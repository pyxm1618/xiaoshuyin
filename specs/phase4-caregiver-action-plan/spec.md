# Feature Specification: Caregiver Action Plan and Goal Review

**Feature Directory**: specs/phase4-caregiver-action-plan
**Status**: Proposed for independent plan review
**V1 Phase**: Phase 4 — 执行闭环

## Upstream Traceability

| Upstream | Authority projection |
|---|---|
| V1 Product §§2.6–2.12, 23–24; U07–U10/U12/U13/U15; V1-C01/C03/C05–C11/C15/C28/C30/C32/C37 | Confirmed Goal, Intervention choice, versioned Plan, truthful task execution, follow-up and evidence-based review |
| V1 Product §27 Case E; V1-X03/X04; V1-D29/D40; Authority Convergence §§F–G | Parent action after refusal to sign, no fabricated child agreement, independent A5001/A5002 scopes |
| V1 Technical §§6.7–6.8, 7.3, 9, 12.8, 23–25, 28.3–28.4; Phase 4 | Common Core transitions, formal reviewed Intervention, approved endpoints, RLS and atomic follow-up |
| Overall Product V1/V2; Overall Architecture §20 | Common Core reuse in V1, actual second Scene in V2 |

## Scope

One parent-led Digital Use execution path. A current primary Case in PLANNING with a confirmed/current Goal and Formulation can select one eligible, reviewed Family Alliance Intervention, propose an ACTION_PLAN with self-performed caregiver tasks and answer whether they can carry out that exact version before explicitly confirming it. The caregiver can return, record actual execution, and review evidence against that Goal. Task direction, burden, barriers, rationale, observation, Follow-up, Review, adjustment, pause and Safety conditions are required. This command path selects one exact independently eligible Intervention per Plan and binds every task to the confirming caregiver, with no required collaborators. This is a path-specific rule, not the Common Core storage cardinality, plan-format or task-assignment invariant. Common Core must represent the V1 §2.7/§2.8 and Technical §7.3 model, including multiple compatible Interventions, ACTION_PLAN/FAMILY_AGREEMENT and authorized task owners/collaborators. This slice adds no new multi-party runtime or second Scene.

A report of signing refusal retains its actual source. The existing Evidence and phone agreement owners retain their facts. The path is independently available when professional eligibility and normal Case gates permit and requires no declaration of refusal or refusal-specific write. This slice introduces no child task, signature or inferred agreement. It changes no A/010xx node. A5001 and A5002 remain independently eligible, versioned and professionally gated. A Common Core review uses CASE_OVERALL and leaves both A5001 and A5002 untouched. The slice excludes the next Scene, real reminder delivery, autonomous proposals and automatic Outcome classification.

The catalog can expose more than one independently displayable, applicable release when the existing approval/package owners can prove their current validity together as **alternatives**, not a combined prescription. A single exact release is selected; an unverified, coupled or contraindicated asset is not admitted. A caregiver's own authorized observation of a child is caregiver-sourced evidence, not the child's statement, agreement or authorization to access private records (V1 Product §§2.2,18; Technical §§7.2,9).

## User Scenarios & Testing

1. An authorized caregiver whose child declines signing arrives via ordinary Digital Use assessment, Formulation and ConfirmGoal. With a permitted professional Intervention, the caregiver can activate their own ACTION_PLAN and see exactly what they agreed to do and when to return. Test via authenticated HTTP and persist all expected rows on an isolated database, including zero contract writes.
2. The caregiver records actual completion, difficulty, observed changes and new concerns, or returns to review before any feedback exists. The system shows the historically exact Goal, Formulation, Plan and supporting observations. Test both meaningful feedback and UNKNOWN, including an adverse protective-condition observation.
3. The caregiver can continue an unchanged Plan, make an evidence-supported Plan adjustment, or revisit the primary problem with REASSESS. Test authorized transitions, the former Plan's stop/reuse state, historical readability and the unchanged GOALS-only SAVE/CONFIRM contract.

## Acceptance Scenarios

Boundary regressions supplement, rather than replace, the existing acceptance scenarios: (a) Common Core stores legal multi-intervention, format and responsibility snapshots without enabling a new route; parent-only writers reject every child obligation or missing participation authority; (b) two independently approved applicable alternatives are offered and either can be selected alone; inconsistent, expired, withdrawn or dependent releases remain fail closed; (c) authorized caregiver GUARDIAN_OBSERVATION about a child is usable without changing provenance; unapproved child processing, private evidence and impersonated SELF_STATEMENT are denied; (d) exact historical draft/read and same-person relogin/retry retain their prior receipts and version hashes under live disclosure authority.

1. Given current confirmed Formulation and Goal and a currently eligible, approved parent-performable Intervention, a current affirmative caregiver answer and satisfied protective conditions allow exact Plan confirmation, which commits ACTIVE Plan, parent-owned tasks, next scheduled Review, required pg-boss job, audit and PLANNING → EXECUTION atomically. Case E; U08–U10/U12; V1-C06–C08/C15/C37.
2. Given unavailable professional, authorization, consent, compliance, age/development, Evidence or Safety authority as applicable, plan proposal/activation fails truthfully. A retired, out-of-scope or child-dependent Intervention cannot be activated on this pathway and no child agreement is synthesized. Case E; V1-C02/C03/C37.
3. Given active execution with sparse feedback or worsening protection conditions, opening Review preserves UNKNOWN or known adversity, keeps sources, compares actual execution and observations against the exact Goal and does not record improvement automatically. U13/U15; V1-C03/C09/C10.
4. Given material evidence and the permitted command, ADJUST_PLAN moves REVIEW → PLANNING; REASSESS moves REVIEW → ASSESSMENT. The prior execution basis ceases ordinary use as required and the original Goal remains historically readable. CONTINUE returns to EXECUTION only when existing gates allow. V1-C10/C11/C32; Technical §§6.7–6.8.
5. Given stale versions, reversals of current authority, an outsider or racing/retried requests, mutations yield no duplicate effects, activation, schedule, job or disclosure. V1-C27/C28; Technical §§7.3, 9, 25.

6. Given the caregiver needs an adjustment, is unsure, or has yet to answer, the Case stays in PLANNING, the Plan stays a draft and the reason remains available for revision. A protective condition that fails or cannot be verified also prevents activation. A revised Plan needs its own answer and confirmation. Case G; U09; V1-C05/C07/C10/C28; Technical §§6.7, 7.3, 25.

## Edge, Failure, and Unknown States

- A parent's account of a refusal, authentic child input, and formal signature are distinct source facts. Absence of any response does not prove refusal. Contact authorization is independent of the ability to plan and return.
- Missing feedback stays UNKNOWN, even after the agreed Review date. Adverse observations, missing evidence, protective-condition changes and workload problems are retained independently.
- Upstream material change affects execution-basis validity, separately from object lifecycle. Historical rows remain readable to currently authorized actors. A requested next action whose authoritative owner is unavailable must fail truthfully, preserve already recorded evidence, and cannot silently become CONTINUE.
- Safety and referral signals use their authoritative commands. A plan or review cannot resolve Safety, create a clinical conclusion, or substitute for a reviewed professional assessment.

## Requirements

- **FR-001** [UPSTREAM: Case E; U07/U08/U12; V1-C05/C37; V1-D40] Select an exact, published and currently eligible parent-performable Intervention using the current Case/Formulation/Goal, Scene Package and reviewed professional version.
- **FR-002** [UPSTREAM: U09/U10/U12; V1-C06–C08/C15; Technical §7.3] Persist versioned Plan drafts, confirmation states, rationale and a complete parent-only execution contract independently of phone agreements.
- **FR-003** [UPSTREAM: Case G; U09/U12; V1-C05/C06/C07/C15/C28/C37; Technical §§6.7, 7.3, 23–25] Before confirmation, record the actual caregiver's answer for the exact Plan version and validate its current protective conditions. An affirmative answer with verified conditions permits confirmation. Adjustment, uncertainty or invalid dependencies keep the Plan in its planning state. Common Core activation rechecks that result and all applicable gates and atomically creates execution, audit, next Follow-up/Review and same-database work.
- **FR-004** [UPSTREAM: U13/U15; V1-C03/C09/C10; Technical §§6.7, 7.3, 28.4] Persist actual execution and sources for the exact Plan and review against its Goal, baseline, Formulation, execution, observed change and protective conditions.
- **FR-005** [UPSTREAM: U15; V1-C10/C11/C32; V1-D29; Technical §§6.7–6.8] Expose exact-scope history and authorized completion transitions. No direct Goal mutation from PLANNING/REVIEW or special Scene phase writer.
- **FR-006** [UPSTREAM: V1-C01/C02/C07/C20/C27/C28/C32/C37; Technical §§7.3, 9, 12.8, 24–25] Enforce ownership, Case/Family isolation, lifecycle and dependency locks, idempotency, truthfulness and authority indirection.
- **FR-007** [UPSTREAM: V1-C30; Technical §§7.3, 28.3–28.4; Overall Architecture §20] Keep Digital Use stream selection and caregiver-path restrictions out of generic Common Core persistence invariants and generic commands; enforce them in the Scene/authorized caregiver command boundary. Do not add a second Scene.

## Key Entities

Goal, Problem Formulation, InterventionInstance, PlanVersion, Task, Checkin, Review, Schedule and artifact dependencies. The Case aggregate owns phase. Existing Evidence, phone agreement versions and A5001/A5002 artifacts keep their current owners.

## Success Criteria

- **SC-001** A normal positively authorized path produces exactly one active plan version with parent-owned tasks, evidence, follow-up and valid Case progression, without contract or signature changes.
- **SC-002** An authorized caregiver sees the exact Goal with actual evidence and reaches a supported next action without false certainty. Lifecycle and reusable-basis state remain independent.
- **SC-003** Missing authority or a failed write leaves the business state unchanged. A real release claim requires effective professional and applicable legal approvals and platform validation.

## Acceptance Evidence

| Requirements | Required evidence |
|---|---|
| FR-001–003 | Authenticated HTTP, real app-role/PostgreSQL writes, reviewed test-only definition gated like a live version, ordinary Digital Use entry, exact confirmation and zero phone agreement rows |
| FR-004–005 | Exact snapshot/read, UNKNOWN and adverse feedback, review transition and preserved history |
| FR-006 | RLS/upgrade and rollback, authority revocation, concurrent stale and retry scenarios, no production approval fixture |
| FR-007 | Static dependency and route inventory; A5001/A5002 and Goal contract regressions |

## Assumptions and Open Questions

- No upstream decision is required to compare the exact original Goal with execution evidence and route a material primary-problem change into REASSESS. Direct Goal editing or reconfirmation from PLANNING/REVIEW requires an explicit upstream decision and is outside the slice.
- The current production professional Intervention provider reports unavailable. Applicable professional/legal artifacts and current age, evidence and Compliance owner inputs are required before activation can be considered operational.
