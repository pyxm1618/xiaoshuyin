# Implementation Plan: Caregiver Action Plan and Goal Review

**Feature**: specs/phase4-caregiver-action-plan/spec.md
**V1 Phase**: Phase 4 — 执行闭环
**Status**: Planning candidate. Production implementation needs its independently merged ownership prerequisite.

## Upstream Traceability

FR-001–007 project Case E, U07–U10/U12–U13/U15, V1-C05–C11/C15/C28/C30/C32/C37 and V1-D29/D40, with Technical §§6.7–6.8, 7.3, 9, 12.8, 23–25, 28.3–28.4 determining implementation. The original Goal endpoint is unchanged.

## Summary

Start at the current main branch's genuine PLANNING boundary. Use the existing authorized, transactional Intervention eligibility evaluator, then add its formal selection owner, versioned parent-only Plan, and execution-to-review path under Common Core. Preserve Digital Use canonical routing and reviewed content ownership. Stage planning, governance, and implementation as separately reviewable changes. The first independently shippable batch is the Case-scoped, read-only Intervention options entry. It can consume the established confirmed Goal and eligibility owners before Plan storage, scheduling and mutation paths exist. It returns only current eligible options or a truthful availability state. When more than one official version is included, per-item approval cannot establish their joint availability. The directory returns `ELIGIBILITY_UNVERIFIED` until the release owner can establish the whole set. It grants no selection or activation authority and does not meet Case E on its own.

## Technical Baseline

Node.js 26.13.0, Bun 1.4.4 tooling, TypeScript/ESM, Fastify and Zod, PostgreSQL 18, Drizzle with node-postgres, Vitest, PostgreSQL RLS and the existing migration runner. Technical §25 explicitly requires pg-boss and its Drizzle transaction adapter. The current lockfile/runtime has neither. Admit the approved dependency and the verified adapter composition explicitly with this implementation, plus the existing defined runtime/worker ownership. Use pg-boss 12.40.0 as the verified compatibility candidate with the locked Drizzle 0.45.4/node-postgres 8.23.1. A disposable PostgreSQL 18 spike exercised the existing withDrizzleRlsTransaction seam as the application role. One probe row and one queue entry committed together; a thrown error after enqueue left zero rows and zero jobs for the rolled-back transaction. The spike does not grant production queue privileges or prove worker operation. Reproduce the final grants and rollout using reviewed migrations and verify the exact lockfile before enabling the runtime. [Official Drizzle adapter](https://pgboss.io/api/adapters) There is no notification provider or cross-database transaction in this slice.

## Constitution Check

- [x] Plan follows Case E and the existing approved commands.
- [x] No V2 features, new Scene, canonical node change or alternative phase state.
- [x] Use the approved runtime, stack and deterministic business gates.
- [x] Use current Authorization, RLS, Consent, Safety, Compliance and Professional owners.
- [x] Preserve exact identity, history and uncertainty.
- [x] Verify idempotency, concurrency, invalidation and atomicity.
- [x] Identify evidence for each requirement and external conditions.

## Design

### Existing Contracts Reused

- Use the genuine Goal SAVE/CONFIRM endpoint and exact confirmed/current Goal row. Use the current Formulation owner and A2010 eligibility prerequisite rather than recreating a Goal save path.
- Use evaluateCurrentInterventionEligibilityInTransaction with exact definition ID/version and owner-backed inputs. Digital Use's adapter resolves FAMILY_ALLIANCE inclusion. Under §12.8, select only current reviewed/published, professionally admissible instances; store its actual bound rationale, evidence/definition references and decision fingerprints. Reject task content that changes reviewed action semantics. Use parent-sourced execution specifics only where the contract permits.
- Use the existing authenticated current Family resolution, requireFamilyAction, Safety progression and shared idempotency abstractions. Canonical If-Match and stable Idempotency-Key rules apply at the existing case-scoped write seams. New write actions require an authorized adult making their own confirmation. A role label or request field cannot establish adult or guardian identity.

### Data and Migration Impact

- Reserve 045_phase4_caregiver_action_plan.sql for reviewed exact tables: intervention_instances, plan_versions, tasks, checkins, reviews and case_followup_schedules. Use the existing artifact dependency representation where possible. Use version history, composite Family/Case-scope keys, approved foreign keys to current-version identities, RLS and least runtime grants. Verify a real upgrade with 041–044 present once merged and a clean install.
- Use independent lifecycle and CURRENT/NEEDS_REVIEW state. A change in material upstream dependencies marks affected records and stops downstream use without overwriting prior source facts. Reuse current invalidation owner events and extend the affected-object fan-out through the migration. Store real source refs; no arbitrary settings or grants bypass object ownership. Membership, Case advancement, Consent, Safety, external release and exact object versions are checked at commit.
- Make ActivatePlan, OpenReview and CompleteReview explicit Common Core commands with guarded phase transitions. The existing Goal planning guard must permit the formal REVIEW → PLANNING route under its own command proof while keeping GOALS → PLANNING exclusive to ConfirmGoal. Review-specific producers cannot write cases.phase, including A5001/A5002.
- Drafts and historical versions retain the exact plan/formulation/goal identity. An authorized read projects the bounded exact Goal contract (description, baseline refs, observation, protection, review point, validity; no added mutation route). Checkins hold independently authenticated source, execution state and observation/ref inputs. A Review compares the pinned historical basis with actual Checkin/other authorized evidence. No supplied boolean declares verified improvement.
- OpenReview supports due or manual return and UNKNOWN, retains an incomplete review until a supported decision is grounded. CONTINUE returns to existing execution if the basis remains valid. ADJUST_PLAN stops old ordinary execution and enters PLANNING for a separate new version. REASSESS returns to ASSESSMENT with materially affected dependencies marked. When another next action is warranted, call the existing authoritative owner if deployed or return explicit unavailability and retain the observations. Never invent a REVIEW/PLANNING → GOALS transition.

### Authorization / Safety / Compliance Impact

Resolve scope via the authenticated actor, current Family and exact Case in the same transaction. Preflight permissions before replay and revalidate live facts inside mutation transactions. Lock in established Family/Case order, then lock Formulation, Goal, Intervention/Professional version and execution basis, followed by dependent rows. Follow existing Consent/Compliance authorities and their lock orders. Include explicit checks for adult/guardian authority, hard-disabled actors, participation dependencies, safety race, review-state drift, and no cross-Family enumeration. Draft data and referenced evidence are private. Read historical status under currently sufficient authorization and distinguish it from availability for execution.

### API / Contract Impact

Freeze strict Zod and matching OpenAPI YAML before routes. Register only the approved paths for the selected action path.

| Method and path | Operation intent |
|---|---|
| GET /api/v1/cases/:id/interventions | First independent read-only delivery. Current exact Goal ref and released eligible options or an explicit availability/eligibility reason |
| POST /api/v1/cases/:id/interventions/:code/select | Select exact reviewed Intervention; server resolves current authorities |
| POST /api/v1/cases/:id/plans/propose | Propose a versioned ACTION_PLAN based on the selected instance and exact Goal |
| GET /api/v1/plans/:id | Authorized exact version, rationale, owner, task/schedule/Goal summary and reuse validity |
| POST /api/v1/plans/:id/confirm | Explicit exact-version caregiver confirmation |
| GET /api/v1/cases/:id/tasks | Scoped executable tasks, with their version and validity |
| POST /api/v1/cases/:id/checkins | Actual execution/observation owned by this authenticated caregiver |
| GET /api/v1/cases/:id/reviews | Authorized scope and exact version history |
| POST /api/v1/cases/:id/reviews | Strict OPEN or COMPLETE intent for this versioned CASE_OVERALL flow |
| GET /api/v1/cases/:id/followups | Read actual tracking mode and next review schedule |

The [OpenAPI candidate](contracts/caregiver-action-plan.openapi.yaml) and its [authority/source notes](contracts/caregiver-action-plan.md) specify the proposed DTOs for the nine remaining operations. Detailed DTOs, Case and version preconditions and failure codes require independent review and freezing before implementing API dependencies. The command always returns the authoritative Case/Plan versions. Current scoped APIs retain their existing shapes.

### AI / RAG / Eval Impact

No new model or recommendation role. Production requires actual admissible professional artifacts, exact review/version evidence and applicable legal/consent/Compliance approval. Local tests may supply a clearly isolated authority fixture to the same ports. No test switches or default success values in production.

### Async / Notification / Side-Effect Impact

Create the business schedule and approved same-database pg-boss job in the Plan activation Drizzle transaction. Use the official fromDrizzle(tx, sql) per-call db option on the existing withDrizzleRlsTransaction handle; the existing raw query owner shares the same connection. Provision the queue schema and exact grants separately under the approved migration role. App job send must not hold normal worker or DDL authority. The narrow mode is user-initiated return. The worker verifies Case, schedule revision, Plan, Consent and Safety through an exact-key, least-privilege owner operation and cannot make contact absent required authority. Keep job payloads to schedule identity and revision. The same job key/retry cannot duplicate schedule or business effects. Use the schedule ID/revision as the business idempotency key and commit any effect against the current schedule condition. The pg-boss job key by itself does not protect domain effects. The worker starts with migrate=false and exits gracefully on SIGTERM/SIGINT with a bounded shutdown deadline. Reviewed migration provisioning is separate from runtime. Install only required pg-boss metadata/queue permissions for the producer and consumer. On an isolated PostgreSQL database, a limited worker started and stopped without DDL or Family reads; a deliberate throw after the first effect caused two handler attempts and one stored effect. The application role could not change a worker job. The spike exercised the stock queue metadata and job relations, including instance registration, but does not establish full supervisor, production role, notification or rollout evidence. Prove injection rollback, worker cancellation/revision and no unconsented contact again through the final Plan implementation.

## Project Structure

Initial exact ownership proposal. Test and frozen contract paths are listed independently. Any additional production path needs reviewed finite ownership before a consuming implementation change.

| Role | Paths |
|---|---|
| Feature-owned domain and contract | packages/domain/src/caregiver-action-plan.ts; packages/contracts/src/caregiver-action-plan-schemas.ts |
| Feature-owned API | apps/server/api/src/routes/caregiver-action-plan.ts; apps/server/api/src/services/caregiver-action-plan.ts |
| Feature-owned release migration | db/migrations/045_phase4_caregiver_action_plan.sql |
| Shared authorization and idempotency | packages/authorization/src/authorize.ts; apps/server/api/src/authz.ts; packages/domain/src/idempotency.ts |
| Shared API composition and evidence | apps/server/api/src/app.ts; apps/server/api/src/openapi-spec.ts; apps/server/api/src/plugins/error-handler.ts; packages/generated/openapi.json; packages/generated/openapi.d.ts; scripts/openapi-check.mjs |
| Approved pg-boss integration, before implementation freeze | apps/server/api/package.json; apps/server/api/src/db/caregiver-followup-queue.ts; apps/server/worker/package.json; apps/server/worker/src/caregiver-followup.ts; bun.lock (build tooling in change binding); freeze minimal startup/package/database-role additions before admission |
| Frozen API and tests | specs/phase4-caregiver-action-plan/contracts/caregiver-action-plan.openapi.yaml; tests/domain/phase4-caregiver-action-plan.test.ts; tests/db/phase4-caregiver-action-plan.test.ts; tests/integration/phase4-caregiver-action-plan.test.ts |

## Verification Plan

| Requirement | Command / evidence | Expected result |
|---|---|---|
| FR-001/002/005 | bunx vitest run tests/domain/phase4-caregiver-action-plan.test.ts | Reviewed version and caregiver ownership, legal commands, factual uncertainty |
| FR-003/004/005/006 | bunx vitest run tests/db/phase4-caregiver-action-plan.test.ts tests/integration/phase4-caregiver-action-plan.test.ts | Clean + upgrade RLS, real owner/transaction integrity, unauthorized and stale denial, rollback/race, genuine Goal and review |
| FR-007 | bunx vitest run tests/integration/digital-use-canonical-no-model.test.ts tests/integration/digital-use-review-runtime-authority-reconciled.test.ts | Existing Goal transition and independent professional reviews |
| All API changes | bun run openapi:generate; bun run openapi:check | Frozen API equivalent and exact generated outputs |
| All code | bun run typecheck; bun run guard:static; node scripts/verify-all.mjs | Real outputs on isolated PostgreSQL; current exact-head required CI and independent review still required |

## Rollback / Recovery

If proposed deployment fails before use, pause the feature and keep the append-only migration history. After use preserve all version, audit and source facts. A rollback that needs a data migration must be a separately reviewed forward corrective migration with mixed-version and replay evidence. Worker replay checks the current schedule revision and guaranteed Case gates.

## Complexity Exceptions

None. The existing architecture requires the same-database queue adapter. Production enabling remains gated by actual owner inputs.
