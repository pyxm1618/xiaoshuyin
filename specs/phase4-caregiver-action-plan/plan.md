# Implementation Plan: Caregiver Action Plan and Goal Review

**Feature**: specs/phase4-caregiver-action-plan/spec.md
**V1 Phase**: Phase 4 — 执行闭环
**Status**: Existing B1–B3 planning retained. The 2026-11-30 T004/T005 trusted-commit supplement is a bounded planning/admission candidate; its new ownership entries must be merged before consuming implementation. No T006/T007 implementation or production readiness is asserted.

## Upstream Traceability

FR-001–007 project Case E, U07–U10/U12–U13/U15, V1-C05–C11/C15/C28/C30/C32/C37 and V1-D29/D40, with Technical §§6.7–6.8, 7.3, 9, 12.8, 23–25, 28.3–28.4 determining implementation. The original Goal endpoint is unchanged.

## Summary

Start at the current main branch's genuine PLANNING boundary. Use the existing authorized, transactional Intervention eligibility evaluator, then add its formal selection owner, versioned parent-only Plan, and execution-to-review path under Common Core. Preserve Digital Use canonical routing and reviewed content ownership. Stage planning, governance, and implementation as separately reviewable changes. The first independently shippable batch is the Case-scoped, read-only Intervention options entry. It can consume the established confirmed Goal and eligibility owners before Plan storage, scheduling and mutation paths exist. It returns only current eligible options or a truthful availability state. The number of included versions is not itself an eligibility gate. List independently displayable, currently eligible alternatives only where the existing release/package owners establish their validity at a consistent decision boundary. Per-item success from mutually incompatible owner revisions cannot establish a set; unresolved shared scope or freshness yields `ELIGIBILITY_UNVERIFIED`. Selection remains exactly one release, not a combined execution. It grants no selection or activation authority and does not meet Case E on its own.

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

### T006 caregiver feasibility and confirmation

The 2026-12-01 Owner decision approves an explicit choice before confirmation. In the existing plan review, the authenticated caregiver answers whether they can execute the tasks of the exact ACTION_PLAN. The choices are CAN_EXECUTE, NEEDS_ADJUSTMENT and UNSURE. A stated constraint, if provided, remains the caregiver's observation and can inform revision and review. The server determines readiness from that answer and verified current protective conditions. Missing or indeterminate facts keep the Plan open for additional information. A failed protective condition or a request to adjust keeps the Plan open for revision. An affirmative answer alone carries no activation authority.

Use the Phase 4 Plan command surface and the existing CASE_CONFIRM_PLAN scope for this prerequisite. Record the answer separately from confirmation using the proposed version-bound feasibility operation in the existing planning OpenAPI. Resolve the actor from current Account and Person binding. In the Common Core transaction, recheck the exact Plan ID, version and content hash, current Case/Family/Goal/Formulation/Intervention, caregiver-owned tasks, reviewed release, protective evidence and every applicable Authorization, Consent, Compliance and Safety gate. Consume structured facts from their existing owners. A plain-text description or an unavailable owner leaves protective conditions unverified. Keep one current validation result per eligible PlanVersion, with author, timestamp, outcome, reasons and the proof basis. Preserve the exact plan content, historical hashes and previous successful audit receipts. For a current eligible draft, READY_TO_CONFIRM permits the bounded DRAFT to PENDING_CONFIRMATION transition. A later non-ready answer moves a pending Plan back to DRAFT. Establish CURRENT only from the existing dependency owners after successful revalidation and preserve invalidations recorded against this version. The Case remains in PLANNING and execution stays untouched during feasibility. A revision starts with its own validation and confirmation.

At CONFIRM, lock and recheck the current validation and its source/version basis under the same authorization and Case/Plan locks as activation. Continue only when the last result for this exact Plan and same caregiver is currently ready. The existing confirm DTO keeps its version, hash and decision. The Common Core transaction commits ACTIVE Plan, its Task rows, audit, next Follow-up and queue job together using the existing 052 and 053 foundations and reviewed same-database adapter. A stale result, later non-affirmative answer or authority change prevents activation. An eligible retry after the successful response is lost returns the original immutable confirmation receipt under current authority, including when activation already moved the version to ACTIVE. The new-activation state check applies to new requests. A later feasibility answer cannot modify an ACTIVE Plan. A failure in any downstream write rolls back the whole activation. Project the current result and optional constraint note only to the authenticated caregiver with current disclosure authority. An out-of-date result may remain stored as history, but the client must only receive current readiness. Older authorized plans with no stored result remain readable. Activation of a previously unanswered current draft requires a new answer.

T006 is the next implementation task after T004/T005 boundary correction and regression proof. Before implementation, register any exact forward migration needed for the technical design's existing PlanVersion validation_result and parent_confirmation fields in a separate ownership change. Keep direct application-role writes closed and the existing immutable content/history guard intact. Reuse the registered Phase 4 route, service, contract and domain owners. Compose the actual OpenAPI and generated clients only after the implementation owners coordinate the shared files. Isolated fixtures verify the mechanism and applicable denial. Live professional content and release authority still govern production activation. T007 continues after verified T006.

### Data and Migration Impact

- Reuse draft storage in 045 and its protected writer 047/048, execution storage candidate 053, queue producer candidate 052, and Checkin storage candidate 054. Reviews and activation still require their existing command/ownership prerequisites. Correct the common data boundary as specified below by a forward migration after the composed migration inventory, with separately admitted exact path and static scope. Use the existing artifact dependency representation where possible. Use version history, composite Family/Case-scope keys, approved foreign keys to current-version identities, RLS and least runtime grants. Verify a real upgrade with 041–044 present once merged and a clean install.
- Use independent lifecycle and CURRENT/NEEDS_REVIEW state. A change in material upstream dependencies marks affected records and stops downstream use without overwriting prior source facts. Reuse current invalidation owner events and extend the affected-object fan-out through the migration. Store real source refs; no arbitrary settings or grants bypass object ownership. Membership, Case advancement, Consent, Safety, external release and exact object versions are checked at commit.
- Make ActivatePlan, OpenReview and CompleteReview explicit Common Core commands with guarded phase transitions. The existing Goal planning guard must permit the formal REVIEW → PLANNING route under its own command proof while keeping GOALS → PLANNING exclusive to ConfirmGoal. Review-specific producers cannot write cases.phase, including A5001/A5002.
- Drafts and historical versions retain the exact plan/formulation/goal identity. An authorized read projects the bounded exact Goal contract (description, baseline refs, observation, protection, review point, validity; no added mutation route). Checkins hold independently authenticated source, execution state and observation/ref inputs. A Review compares the pinned historical basis with actual Checkin/other authorized evidence. No supplied boolean declares verified improvement.
- OpenReview supports due or manual return and UNKNOWN, retains an incomplete review until a supported decision is grounded. CONTINUE returns to existing execution if the basis remains valid. ADJUST_PLAN stops old ordinary execution and enters PLANNING for a separate new version. REASSESS returns to ASSESSMENT with materially affected dependencies marked. When another next action is warranted, call the existing authoritative owner if deployed or return explicit unavailability and retain the observations. Never invent a REVIEW/PLANNING → GOALS transition.

### Bounded boundary correction — T004/T005 before T006/T007

This is a planning delta only. Authority is unchanged. The evidence below is from immutable GitHub objects, not a running test.

| Source | Exact inspected identity / finding |
|---|---|
| Authority + AGENTS | Current main `142906ed6d5f1724b888d9f2ac974432f897b9b8` and draft base `00bddb3daa8a8f6fb9cec4de7dcbde5c6afdb410` have identical blobs for AGENTS and all four Authority documents. Product §§2.2,2.6–2.12,18,27 Cases E/F/G/I; Technical §§7.2–7.3,8,9,12.8,24–25,28.4,29.2; Overall Product §§11–14,28 V1/V2/V3 and Overall Architecture §§3.2,19A,20. |
| Draft schema + writer | [045](https://github.com/pyxm1618/xiaoshuyin/blob/00bddb3daa8a8f6fb9cec4de7dcbde5c6afdb410/db/migrations/045_phase4_caregiver_action_plan.sql#L20-L95): scene/stream equality, scalar selection FK, ACTION_PLAN only; [draft trigger](https://github.com/pyxm1618/xiaoshuyin/blob/00bddb3daa8a8f6fb9cec4de7dcbde5c6afdb410/db/migrations/045_phase4_caregiver_action_plan.sql#L98-L155): same-owner/empty-collaborator check and whole-row hash. 047 current-basis guard and [048 write gateway](https://github.com/pyxm1618/xiaoshuyin/blob/00bddb3daa8a8f6fb9cec4de7dcbde5c6afdb410/db/migrations/048_phase4_caregiver_draft_gateway.sql#L40-L166) bind exact draft scope/release and hard-code the caregiver path. |
| Execution schema | [053](https://github.com/pyxm1618/xiaoshuyin/blob/0c8ba45412222f6b31ca7c93f29cf68530a301ce/db/migrations/053_phase4_caregiver_plan_execution.sql#L6-L81): empty collaborators, Task FK equates owner to Plan owner and insert guard uses same equality; exact position snapshot check is valuable. [054](https://github.com/pyxm1618/xiaoshuyin/blob/fb3f7d650723f66974b7c37cbd25ab1055d16ef0/db/migrations/054_phase4_caregiver_checkin.sql#L18-L43) similarly equates Checkin author to Plan owner; preserve that rule for this command, not as a generic author invariant if common storage is corrected. |
| Catalog and selection | [service lines 98–122, 293–312](https://github.com/pyxm1618/xiaoshuyin/blob/00bddb3daa8a8f6fb9cec4de7dcbde5c6afdb410/apps/server/api/src/services/caregiver-action-plan.ts#L98-L122): additionalRelease → unavailable; prepareCaregiverDraftIntent requires includes.length === 1; exact approval proof rechecked for proposal/replay. [Existing rotating-owner test](https://github.com/pyxm1618/xiaoshuyin/blob/00bddb3daa8a8f6fb9cec4de7dcbde5c6afdb410/tests/integration/digital-use-canonical-no-model.test.ts#L1175-L1216) models two individually certified but never simultaneously certified releases. Retain its substantive negative result, not the incidental zero evaluator-call assertion. |
| Evidence | [caregiverOwnsDraftBaseline](https://github.com/pyxm1618/xiaoshuyin/blob/00bddb3daa8a8f6fb9cec4de7dcbde5c6afdb410/packages/domain/src/caregiver-action-plan.ts#L222-L243) requires structured source_kind=SELF_STATEMENT and source=subject=actor; DIALOGUE_MESSAGE branch separately verifies account/source. [readAuthorizedDraftGoal/projectCaregiverDraft](https://github.com/pyxm1618/xiaoshuyin/blob/00bddb3daa8a8f6fb9cec4de7dcbde5c6afdb410/apps/server/api/src/services/caregiver-action-plan.ts#L147-L240) uses it for exact draft history and predecessor disclosure. Existing [Evidence contract §4A](https://github.com/pyxm1618/xiaoshuyin/blob/00bddb3daa8a8f6fb9cec4de7dcbde5c6afdb410/specs/003-evidence-core/contracts/evidence-domain.md#L105-L130) already admits GUARDIAN_OBSERVATION only through recordObservation and GUARDIAN_RELAY only through recordStatement with verified guardian relationship and Family/Case authority. |

#### B1 — Common model vs caregiver command

- Choose a normalized, ordered PlanVersion-to-InterventionInstance relation (proposed `plan_version_interventions`, position + unique instance per version; no generic workflow tables). The existing scalar FK cannot express Technical §7.3's `intervention_instance_ids[]`. Use composite FKs from both sides to the exact PlanVersion/Case/Family/Goal/Formulation basis, not merely an ID array. Require a nonempty complete set for every new finalized snapshot at the protected atomic creation boundary (including deferred integrity check if needed); all instances reference their exact definition version/hash, scene and package. Validate the scene/stream pair against the existing Scene owner: V1 still only DIGITAL_USE with its two existing streams. Neither arbitrary strings nor an unapproved second scene become usable. Plan format accepts only ACTION_PLAN/FAMILY_AGREEMENT. Keep the Plan owner/confirming actor distinct from per-task owner; require valid same-Family/Case participant refs and independently authorized, consented responsibility for each task/collaborator, including duplicate/invalid identity rejection. Use exact snapshot position and dependency equality for Task materialization, plus same-Family member FKs and protected participant validation; remove owner equality from the generic Task-to-Plan composite FK, not the Case/Family/version binding. Schedule remains bound to exact Plan owner; Checkin author is independent in common data but this T007 command strictly admits the same caregiver only, with exact Task scope and existing submission key (if 054 participates in the forward correction, replace its author-equality FK with exact Plan scope + author membership and enforce same-caregiver in the protected command). No new assignment/checkin UI or multi-person writer is admitted.
- Preserve Case E/ordinary caregiver command as a narrow protected writer: current primary OPEN PLANNING Case, current confirmed Goal/Formulation, exactly one independent permitted FAMILY_ALLIANCE selection, ACTION_PLAN, authenticated verified adult actor as Plan owner and each task owner, collaborators empty, approved steps independently performable with no required child action/participation or inferred consent. Both ordinary entry and refusal entry use the same commands; no refusal record, invitation or contract signature is required. Preserve actual refusal provenance; no phone agreement writes. Apply rules at select/propose, raw protected gateway, activation and materialization; reject mixed format/stream, multi-selection, forged child task, collaborator or child agreement on this path. Do not expose a more general SQL entry or app-role DML to compensate for relaxed table constraints. Keep 047/048's owner/current-basis checks and verify that eligibility/approval/task inputs consumed by the protected gateway originate from the authorized server owner, not a caller-constructed JSON assertion (its consistency fields alone are not proof); derive or bind trusted owner result to exact actor, transaction, release, versions and expiry using existing protected authorization/writer seams. If raw application-role invocation can forge the decision, it must fail before any write; stop if trusted owner proof cannot be supplied without a separately reviewed boundary. No new professional approval platform.
- Preserve forced RLS, least privileges, Family/Case/Goal/Formulation/release/owner links, immutable history and exact predecessor ordering. For T006 allow only guarded lifecycle/review-state updates to explicitly permitted fields; do not disable immutable content guards or permit a raw ACTIVE write. The already narrow caregiver domain activation predicate (format, same owner, empty collaborators) remains command-specific. Generic storage positives prove model representability under an isolated owner/fixture, not that an unsupported generic command is authorized.
- Forward migration: do not edit migrations whose bytes have been applied or rewrite other AI branches. Compose 045/047/048 with 052/053 and, if present, 054; reserve the next unused migration number after verifying the latest main and all pending migration reservations (no number is granted here). Backfill one ordered association from each legacy scalar under the exact old FK; retain legacy scalar only as a v1 compatibility representation, require it to agree with the sole link for legacy versions. For new snapshots use the relation as the authoritative list, not two independently writable sources; allow legacy scalar null for new format. Explicitly distinguish v1/v2 hash scheme (existing rows implicitly v1 or an equivalent discriminator); retain v1 content_hash bytes and receipts, normalize timestamp as existing trigger, and for v2 canonically bind ordered exact instance/release IDs, scope, format, immutable task owners/collaborators, rationale, dependencies, review/conditions and predecessor. Freeze membership/order before publishing hash. A new version for material changes, never rehash old content or accept a hash calculated over a lossy singular projection. Compare fresh installation to upgrade from the actual merged/composed predecessor, with migration no-op replay and historical read/hash golden assertions. During rollout keep old readers on v1/narrow compatible records or fail closed on unsupported snapshot format; no silent truncation of multiple instances. Existing caregiver HTTP selection/proposal and exact historical read DTOs are correctly singular for this command; do not expand public input or drop strict fields. Update common internal stored types/readers and caregiver projection from the relation, explicitly reject unsupported projection; a later generic HTTP surface would need its own compatible versioned contract. Do not claim its delivery here.

#### B2 — Catalog consistency, not cardinality

- Use existing `PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS`, exact definition lookup and `previewCurrentInterventionEligibilityInTransaction` / `evaluateCurrentInterventionEligibilityInTransaction`. In the existing READ COMMITTED transaction, pin Case/Goal/Formulation/package and prelock distinct definition chains in a stable order before final reads; keep the same chain locks used by retirement/supersession and do not switch to REPEATABLE READ to hide a committed invalidation. The existing eligibility owner revalidates its exact Professional Approval proof after dependencies, includes definition hash, package inclusion, applicability, age, exclusions, Consent, Safety and combination/conflict rules (§12.8). Reuse it, do not infer validity from a directory entry.
- To publish a multi-option response, the existing release/package owners must supply either a common stable revision/snapshot covering the returned independent alternatives or jointly verifiable independent approval artifacts bound to exact definitions, scope, effective windows and unchanged owner proofs at one decision boundary. Pin and revalidate the owner revision/proofs and effective periods immediately before response; if the provider cannot demonstrate consistency (including rotating single-proof source), return UNAVAILABLE/ELIGIBILITY_UNVERIFIED, not a concatenation of transient individual PASSes. Stable independent assets may be shown as alternatives even if they conflict when combined; combination-dependent, inseparable or unproven standalone steps stay unavailable to this single-selection path. A proof must establish the reviewed release permits independent display and standalone execution; no new invented clinical rule, approval status or release authority. Exclude clearly blocked/retired/expired/revoked items; when a remaining subset is independently proven and shared package/approval consistency remains intact, AVAILABLE means these verified options only, not a claim of exhaustive catalog eligibility. NONE_ELIGIBLE only if the relevant scope is known and no eligible option; if no verified option and material unknown remains, UNAVAILABLE/ELIGIBILITY_UNVERIFIED; if unknown undermines a shared proof, fail closed for that set. Preserve existing error/anti-enumeration envelope.
- Select requires one unambiguous exact code + definition ID/version/hash in the current package, not total directory length; reject duplicates/ambiguous identities, unavailable proof and direct POST bypass. Proposal derives the exact selected release from stored selection and rechecks it with current authority (including matching proof identity and package); confirmation revalidates same bound release, all scope and eligibility, and exact Plan version/hash. No automatically chosen second option, joint execution or automatic fallback. Catalog OpenAPI already uses minItems:1 with no maximum for AVAILABLE and empty lists for NONE/UNAVAILABLE; existing selection request correctly names one release. Keep schemas unchanged; change normative behavior in this plan and contract notes.

#### B3 — Source vs subject

- Replace the blanket predicate in `caregiverOwnsDraftBaseline` with a finite, type-aware **authorized caregiver-sourced baseline** check shared by selection/proposal and exact history/receipt projection. For every ref verify exact row identity/type, Case/Family, authenticated account↔Person, sourcePersonId=actor, current resource/visibility/purpose and applicable subject data processing authority through existing Evidence/Consent/Compliance owners (not just RLS or membership). Preserve `DIALOGUE_MESSAGE` account and source checks; parent message text may describe a child without being a structured child statement. Do not parse it to forge structured provenance. Keep `SELF_STATEMENT` source=subject=actor for its genuinely self-only events. Accept `OBSERVATION + GUARDIAN_OBSERVATION` where source is caregiver, subject is a distinct known child in the same permitted Family/Case, real guardian relationship is verified and applicable scope/processing/visibility/Consent allow that observation; reuse recordObservation contract. `ASSERTION + GUARDIAN_RELAY` may only be a genuinely authorized guardian relay of statement under the existing recordStatement contract, never a direct child statement or consent; do not expand other source kinds in this path. Subject/member status alone is insufficient. Keep wrong type/source, other actor/account, cross-Case/Family, missing/invalid/withdrawn required Consent, unapproved under-14 processing, private child/other member input, unsupported source and impersonated SELF_STATEMENT fail closed. Preserve kind, confirmation, conflict and unknown distinctions. No inferred participation or signature.
- Keep Goal saved_by/confirmed_by caregiver checks in readAuthorizedDraftGoal, and separate historical disclosure from current execution validity. A retired release must not erase authorized historical snapshots; expired/superseded evidence is not a current execution basis but remains historical when disclosure is still authorized. Unauthorized refs/predecessor are not returned; preserve existing anti-enumeration, receipt replay and current-read-permission checks, do not replace exact history with a newer Goal or change stored hashes. Where a child-data purpose/notice or Evidence read seam cannot prove authorization, return existing unavailable/denial and identify the owner dependency; no default blanket guardian consent or new purpose.

### Historical B1–B3 dependency snapshot

The earlier B1–B3 correction used #224 exact head `00bddb3daa8a8f6fb9cec4de7dcbde5c6afdb410`. The following numbers describe that historical inspection, not current branch instructions or live PR status. The trusted-commit supplement below is based on latest main, as requested. At the earlier check #196 `7f5789fbd8e415bf982a343f1be5c9a54b32096b` (base 947db043…) was open/draft and not mergeable; #198 `90c1b45d2b677ac012f6283c9cf347db042e4efa` was based on catalog entry 87ab93cc…; #199 `38b1c4c5355dd716d83aa6beb1987e01d44075a7` depended on #198. #224 included earlier catalog/contract, exact history, verified age and gateway #223 prerequisites. Its then-main comparison was +49/-37, merge base 947db043511b27966c1ee61a36eb0803975e6610. Re-read current refs instead of reusing that comparison.

- Preserve #228 `31d63628099e9a95bc38600201c6bd4d3f38c8de` UUID normalization/retry as a sibling of #224 and #229 `feb2ee59b1fb9a3f42751151387c78e46f50eb40` confirmed adult authorization prerequisite. #234 `0c8ba45412222f6b31ca7c93f29cf68530a301ce` descends from #224 (+7/-0), through #229/#230/#231; #235 `445b1193e844e4f8e2251dc6056c1d704135123d` descends separately from #224 (+3/-0), through #233; #234 and #235 diverge (+3/-7 relative to #234). #239 `fb3f7d650723f66974b7c37cbd25ab1055d16ef0` descends from #234 (+3/-0) via #237/#238, not #235. All are open drafts at check. Reuse their valid narrow storage/producer intent, including exact Task snapshot, forced RLS, no runtime table writes, exact schedule/job payload and immutable Checkin. Compose reviewed branches and main with conflicts resolved without overwriting siblings, then redo only the affected exact-head regressions; this document PR does not combine them.
- The old inspected main had no Phase 4 rules. This is superseded: main `35a411bebaface122768e2ff86ccf9ebe6aae963` includes admission commit `0101553ffc7ab3c90999284ae0724de8cae3836b`, including caregiver domain/service/route/schema, shared eligibility/authorization/idempotency/generated API, 045/047/048/053 and B1 migration 056. It does not turn the new trusted-commit boundary into an existing grant. Queue 052 and Checkin 054 still have their own pending admission/implementation chains and are not prerequisites newly implemented by this supplement. Any needed future Scene/Professional/Evidence owner change must follow its existing longest-match ownership and separate bounded admission. Never alter registries in the consuming product change. No additional human GitHub approval gate.
- Existing remote PR descriptions report targeted evidence: #224 79 tests including real PostgreSQL draft/retry/relogin/retirement; #234 94 tests and migration/forced-RLS inventory; #235 isolated pg-boss 12.40.0 transactional enqueue/rollback and upgrade/replay (runtime package/lock not yet adopted); #239 78 tests and 053→054 upgrade/replay. #228 reports uppercase UUID replay; #229 74 auth/domain tests without activation. The GitHub PR discussions for the seven requested PRs returned no comments; exact-head PR workflow-run lookup for #224/#234/#235/#239 returned no runs. Treat these as author-reported evidence on the listed heads, not independent verification or integrated CI. All T001–T008 checkboxes remain open.
- Formal Professional Approval artifacts, scene package inclusion, independently applicable release/facts, legal/Consent/Compliance scope evidence remain production gates; current provider may truthfully be unavailable. Isolated approved development fixtures can exercise the same real owner gates but never certify production. No new clinical approval, external legal conclusion, production rollout or human-review platform in this candidate.

### Bounded trusted-commit supplement — T004/T005 only (2026-11-30)

**Concrete contract:** [caregiver-draft-trusted-commit.md](contracts/caregiver-draft-trusted-commit.md). Its protocol, custody, transaction/replay/revocation rules, SQL objects, TC01–TC13 tests and O1–O3 dependencies supplement B1–B3; they do not replace the existing Specify or reopen the whole planning audit. Preserve the existing single-selection, caregiver-performed ACTION_PLAN with no collaborators. No T006/T007 implementation is admitted by this supplement.

#### Current source binding and why this is necessary

The planning base is main `d9c8e083c0bd4443af1297a48911551756b359f6`, refreshed from `35a411bebaface122768e2ff86ccf9ebe6aae963` through the Registry-only #219 and #160 merges. The latter admits already inventoried 041 and Family Alliance ownership/Authority downstream topology; it changes no Authority document or product implementation. Intake #247 was `19c1fc9fae7d1a8d5a60287b00df89e055f07139`; a live refresh found `81d0947f57cbb8ab3f06335720bcd238fe7ca789`, and its delta was read. The four Authority files and AGENTS are unchanged between these inputs. The 048 gateway remains app-executable with only caller-JSON consistency checks. Its blob is `63080a100be823ee587429d7d8654504003066b6`; caregiver service/domain are unchanged by the latest #247 update. Thus an app-role SQL caller can still construct the shape that purports to be a positive Eligibility decision. Existing strict HTTP requests and service Owner evaluation do not close that separate database boundary.

Use the main 051 pattern with **independent Phase 4 key custody, key ring, HMAC protocol and finite verifier**, preserving the actual existing Ownership/Eligibility decisions. Sign the complete write intent, current authenticated account/person/session/Family/Case/purpose, exact versions and release provenance, canonical request/idempotency binding, physical transaction and short lifetime. The database verifies provenance and independently rechecks its current local basis. Do not reuse Professional Knowledge's key, assignment, publication command or scope. Reuse the protected pgcrypto primitive only. Keep the signer in the existing caregiver service; no generic signing module or public token route.

#### Migration inventory before proposing the path

At the planning-base check there are 47 actual main migration files, ending at 055; registration and pending PRs extend through 056. Read pending reservations as well as files. All 319 initially fetched remote branch registries/migration lists were checked; no 057-or-higher three-digit migration path was found. A subsequent fetch added the Slice 24 implementation branch and main's 049 admission; an independent refresh covered 320 refs and 60 distinct Registry blobs with no competing 057. The later #160 merge brings the already inventoried 041 admission into main, without another migration reservation. This is a timestamped inventory, not permission to reuse lower gaps.

| Number | Exact occupied/reserved path | Evidence at inspection |
|---|---|---|
| 041 | `db/migrations/041_evidence_conflict_group_immutability.sql` | Main admission #160 now merged, incorporating #189; pending #162 implementation. |
| 042 | `db/migrations/042_knowledge_embeddings.sql` | Already in main Registry, even though SQL is not present. |
| 044 | `db/migrations/044_goal_responsibility_evidence.sql` | Main Registry; pending #184 implementation. |
| 046 | `db/migrations/046_a4003_verified_usage_storage.sql` | Pending #202/#204. |
| 049 | `db/migrations/049_goal_confirmation_review_state.sql` | Main admission #219 now merged; pending #221 implementation. |
| 052 | `db/migrations/052_phase4_caregiver_followup_queue.sql` | Pending #233/#235. |
| 054 | `db/migrations/054_phase4_caregiver_checkin.sql` | Pending #237/#238/#239. |
| 055 | `db/migrations/055_initial_problem_statement_provenance.sql` | Actual main migration. |
| 056 | `db/migrations/056_phase4_caregiver_plan_boundary.sql` | Main admission for B1; SQL in #247. Not a grant for new trust/credential objects. |
| 057 | `db/migrations/057_phase4_caregiver_draft_trusted_commit.sql` | New exact proposal in this planning/Registry PR, after inventory verification. No SQL file is created here. |

The 057 reservation becomes authoritative only after Owner merges this admission. Immediately before implementation, refresh main, #247 and pending reservations. If a competing 057 reservation appears, resolve it through an updated finite admission before creating SQL; never silently rename, renumber or edit an applied migration. The forward migration requires the reconciled 045/047/048/053/056 predecessor objects, including 051's protected pgcrypto availability; re-run actual composed upgrade checks. Queue/Checkin development is not pulled in merely because their numbers are lower.

#### Complete finite path/owner inventory

| Path | Ownership and allowed responsibility |
|---|---|
| `apps/server/api/src/services/caregiver-action-plan.ts` | Existing exact Phase 4 owner: live Owner composition, private signer/config, complete intent, precommit/replay checks. |
| `packages/domain/src/caregiver-action-plan.ts` | Existing exact Phase 4 owner: typed private envelope, same-client transaction/time/result-ID acquisition and call to the new verifier. |
| `apps/server/api/src/routes/caregiver-action-plan.ts` | Existing exact Phase 4 owner: forward verified existing session epoch/expiry to the private command; HTTP DTO unchanged. |
| `apps/server/api/src/app.ts` | Existing shared owner includes Phase 4: supply existing session verifier to these routes; no new auth subsystem or global credential permission. |
| `apps/server/api/src/services/intervention-eligibility.ts` | Existing shared Slice 16/Phase 4 owner: preserve/reuse current evaluate/preview and exact standalone release-set checks; no fabricated approval or default PASS. |
| `db/migrations/057_phase4_caregiver_draft_trusted_commit.sql` | **New EXACT FEATURE admission, Phase 4 only.** New private key ring/verifier, revoke old entry, signed result-ID INSERT and preserved local checks, as contract §5. |
| `db/operations/provision-caregiver-draft-commit-key.mjs` | **New EXACT FEATURE admission, Phase 4 only.** Offline install/retire with isolated credentials; contract §7. |
| `.github/workflows/ci.yml` | Existing repository CI ownership/exemption: later isolated test-key provisioning only. No production secret or approval artifact. Not modified by this planning PR. |
| `tests/integration/phase4-caregiver-trusted-commit.test.ts` | New finite test file for TC01–TC13; test paths do not grant production ownership. |
| `tests/db/phase4-caregiver-draft-persistence.test.ts` | Existing real app-role/upgrade/bare-gateway regression; preserve historical storage assertions. |
| `tests/integration/digital-use-canonical-no-model.test.ts` | Existing full service/HTTP positives, Owner failures, replay and B2/B3. |
| `tests/integration/phase4-caregiver-command-authorization.test.ts` | Existing verified-session/command authorization regression. |
| `tests/setup/phase4-migration-inventory.ts` | Existing composed migration inventory; append only the finally admitted exact migration. |
| `tests/db/phase4-caregiver-plan-execution.test.ts` | Existing B1 responsibility/storage regression; no new activation. |
| `tests/domain/phase4-caregiver-action-plan.test.ts` | Existing caregiver command and common model regression. |
| `tests/professional-knowledge-trusted-commit.integration.test.ts` | Existing regression to run for credential-domain isolation; Professional implementation unchanged. |

Existing `apps/server/api/src/idempotency.ts`, `apps/server/api/src/db/drizzle-tx.ts`, `apps/server/api/src/db/tx.ts`, `apps/server/api/src/auth/session-token.ts` and `packages/domain/src/idempotency.ts` are consumed as-is. Existing Professional, Evidence, Consent/Compliance and Participant implementation paths are not newly admitted by this supplement. Do not change their scopes to make a fixture pass. There is no need to change global runtime config, root `.env.example`, dependencies, static guards, SQL extension ownership or API generation for this internal credential. Environment variables and operator procedure are fully specified in the internal contract.

The only Registry delta is the two new EXACT entries above. This PR changes planning/contracts/checklist/tasks plus `.specify/implementation-ownership.json`; it changes no product code, SQL, tests, Authority, Authority Unit registry, task completion or change-binding. The later product change must use the merged Registry and its one exact actual-diff change binding, retaining #247's already admitted paths. It cannot carry a Registry self-grant.

#### Implementation order and completion conditions

1. Reconcile #247 with admitted latest main; bind the actual implementation Head and migration/Authority inputs. Keep historical 045/047/048/051/053 bytes and existing B1/B2/B3 semantics. This planning branch does not merge or alter #247.
2. Establish the real app-role bare-JSON bypass RED and the two legitimate service-path contracts. Prepare independent test credentials through the finite operations path. Isolated fixtures must identify their test-only Owner provenance.
3. Implement 057 and the existing service/domain/route composition as one bounded trust correction. Atomic ACL closure, full signed intent/session/request/transaction binding, result-ID uniqueness, current checks and rollback are inseparable acceptance conditions.
4. Run TC01–TC13 plus existing B1–B3/relogin/UUID/history regressions on PostgreSQL 18; exercise clean install, real-main upgrade and no-op replay. Keep production fail-closed and record O1–O3 separately.
5. Run the updated T004/T005 VERIFY commands and exact-head governance/CI; obtain bounded independent review of the trust correction. T004/T005 stay open until their full current contracts are actually satisfied. This supplement does not authorize their completion, T006/T007 execution, merge or deployment.

The detailed Owner gaps are contract §8: latest #247 already has the 14–17 responsibility **consumer**, but Evidence/Authorization/Participant must supply the legitimate self-confirmed Assertion **producer**; Legal/Compliance/Consent must supply real **CASE processing coverage**, not a new free-form purpose or wider v1 grant; Professional/Scene must supply the actual release-set/current-validity/revocation guarantee. These are concrete interfaces/evidence to obtain, not permission to relax the existing gates.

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
| Feature-owned release migration | existing 045/047/048; composed 052/053/054; next free exact forward correction path and one association-table static admission (separate prerequisite, not reserved here) |
| Shared authorization and idempotency | packages/authorization/src/authorize.ts; apps/server/api/src/authz.ts; packages/domain/src/idempotency.ts |
| Shared API composition and evidence | apps/server/api/src/app.ts; apps/server/api/src/openapi-spec.ts; apps/server/api/src/plugins/error-handler.ts; packages/generated/openapi.json; packages/generated/openapi.d.ts; scripts/openapi-check.mjs |
| Approved pg-boss integration, before implementation freeze | apps/server/api/package.json; apps/server/api/src/db/caregiver-followup-queue.ts; apps/server/worker/package.json; apps/server/worker/src/caregiver-followup.ts; bun.lock (build tooling in change binding); freeze minimal startup/package/database-role additions before admission |
| Frozen API and tests | specs/phase4-caregiver-action-plan/contracts/caregiver-action-plan.openapi.yaml; tests/domain/phase4-caregiver-action-plan.test.ts; tests/db/phase4-caregiver-draft-persistence.test.ts; tests/integration/digital-use-canonical-no-model.test.ts |

## Verification Plan

| Requirement | Command / evidence | Expected result |
|---|---|---|
| FR-001/002/005 | bunx vitest run tests/domain/phase4-caregiver-action-plan.test.ts | Reviewed version and caregiver ownership, legal commands, factual uncertainty |
| FR-003/004/005/006 | bunx vitest run tests/db/phase4-caregiver-draft-persistence.test.ts tests/integration/digital-use-canonical-no-model.test.ts | Clean + upgrade RLS, real owner/transaction integrity, unauthorized and stale denial, rollback/race, genuine Goal and review |
| FR-007 | bunx vitest run tests/integration/digital-use-canonical-no-model.test.ts tests/integration/digital-use-review-runtime-authority-reconciled.test.ts | Existing Goal transition and independent professional reviews |
| All API changes | bun run openapi:generate; bun run openapi:check | Frozen API equivalent and exact generated outputs |
| All code | bun run typecheck; bun run guard:static; node scripts/verify-all.mjs | Real outputs on isolated PostgreSQL; current exact-head required CI and independent review still required |

### Bounded implementation verification additions

Run the real existing tests on the reconciled exact implementation subject, with RED before correction and GREEN after it; do not mark the tasks complete based on this plan. The task VERIFY contracts now name existing integration/DB suites on the inspected branches. Extend those suites with the required cases rather than create parallel suites merely to satisfy the original placeholder names.

| Boundary | Existing test locations and minimum added cases |
|---|---|
| B1 T004/T005 | `tests/db/phase4-caregiver-draft-persistence.test.ts`, `tests/db/phase4-caregiver-plan-execution.test.ts` (from #234), `tests/db/phase4-caregiver-checkin-storage.test.ts` (from #239 when composed), `tests/domain/phase4-caregiver-action-plan.test.ts`: common valid two linked exact interventions, both formats, valid distinct task owner/collaborator and exact snapshot; wrong Case/Family/Goal/Formulation/release, orphan/empty/duplicate links, invalid participant, app direct-write/forged gateway, invalid caregiver format/stream/owner/collaborator and child obligations all rejected. Clean, actual upgrade, replay and v1 exact hash/history; v2 changes alter hash, not v1; no lost predecessor or snapshot. |
| B2 T005 | `tests/integration/digital-use-canonical-no-model.test.ts`, `tests/integration/intervention-eligibility-snapshot.test.ts`, `tests/domain/caregiver-draft-command-contracts.test.ts`: independent two available and select either alone, one selected/proposed only, direct wrong ID/version/hash/code denied, rotated single-proof negative retained, retire/supersede/expiry/revocation between preview and select/propose/confirm, duplicate/unknown/coupled release and no-approval production default, READ COMMITTED post-lock consistency; unchanged DTO semantics. |
| B3 T005 | `tests/integration/digital-use-canonical-no-model.test.ts`, `tests/domain/evidence-provenance.test.ts`, `tests/domain/evidence-observation.test.ts`, `tests/integration/evidence-person-processing-gate.test.ts`, `tests/integration/evidence-scope.test.ts`: owner-written guardian observation about a distinct child on a permitted scope, legitimate relay and self-message cases; wrong source kind/type, impersonated SELF_STATEMENT, absent guardian relationship, other Family/Case, private evidence, missing/revoked required Consent and child processing unknown blocked. Preserve exact source and subject, no child consent/contract rows. Re-run existing draft retries (including #228 uppercase UUID), changed-key conflict, re-login by same person, exact historical version after retirement, permission-loss concealment and predecessor read. |
| T006 after B1–B3 | Existing draft, 053 execution and 052 queue DB suites plus actual HTTP integration. Verify recorded affirmative, adjust and unsure answers, failed and unverified protective conditions, refreshed same-author reads, current exact Plan/release, stale old result after revision, and simultaneous confirmation/answer change or revocation. Then force enqueue failure after business writes and verify zero Plan activation/task/audit/schedule/job/phase remainder. Verify actual adopted pg-boss package/lock and same transaction, schedule/job revision; no unauthorized contact. |
| T007 after T006 | 054 storage suite plus same-caregiver authenticated feedback and history/review HTTP tests; real ACTIVE Plan/Task refs, UNKNOWN/declined/barriers/adverse evidence, source/subject preserved, exact old history, safety interruption during execution (Case I), no ordinary CONTINUE under Safety, allowed ADJUST/REASSESS or truthful owner unavailable. Independent A5001/A5002 regression. |

Re-run the existing relevant suites and all updated task VERIFY contracts on the exact composed implementation. Retain the original behavioral assertions and record the implementation checks separately from planning validation.

## Rollback / Recovery

If proposed deployment fails before use, pause the feature and keep the append-only migration history. After use preserve all version, audit and source facts. A rollback that needs a data migration must be a separately reviewed forward corrective migration with mixed-version and replay evidence. Worker replay checks the current schedule revision and guaranteed Case gates.

## Complexity Exceptions

None. The existing architecture requires the same-database queue adapter. Production enabling remains gated by actual owner inputs.

## T007 bounded execution-feedback Planning Freeze — 2026-12-03

This additive supplement is the current T007 continuation, not a replacement roadmap or a claim that the preceding historical status paragraphs describe current delivery. Preserve the Spec and all existing Plan/Checklist/Tasks bytes. T006 has been merged via #333; original task registration remains separate. Owner intake authorizes development of already admitted paths after this bounded Audit 1, not merge or production. Full T007, including CASE_OVERALL Review, stays open with its original VERIFY contract.

**Frozen contracts:** [caregiver-execution-feedback.md](contracts/caregiver-execution-feedback.md) and [three-operation OpenAPI](contracts/caregiver-execution-feedback.openapi.yaml). They bind FR-004–FR-006, U13/U15, V1-C02/C03/C09/C10/C20/C25/C28/C32, Case H/I/J and Technical §§7.3,8.5–8.6,9,23–25,27.3,27A,28.4. Use intake Head `f4cb1a7b3ea3532efb25c941a1a95a49a24ac981`, current Main `9aa91fc00c3949d6874cdcbf607221c78363b4bc`, and retained opening base `25d7c753933861bf37f06c15ace2fea7d3a43aee`. Main refresh changed AGENTS only; intake is planning-only. The four Authority and existing production/Registry blobs are unchanged.

### Analyze and legal migration boundary

The 054 EXACT ownership and unique Checkin declaration admission are on Main (#256). The actual unmerged #239 file and discussion do not establish an immutable whole-file freeze that prevents this explicit later Common Core command. Its initial 66 lines/3212 bytes remain exact prefix, blob `3ea4bbec1db53c54631c85ca6b832e949fb1e9be`, SHA-256 `6668c9ca9ab5dcc9f81f7047406b43759ed1d7d8b984c316b1529cacf71f82ba`. This is not authority to modify an applied file: runner checksum validation applies to the entire file, including additions. Support clean install and current Main upgrade only where 054 is absent from migration history; a real old 054 checksum/freeze stops this append scheme and needs separately admitted forward correction. Do not modify old migrations/checksums, registries or the old branch. 071 is reserved to AI Task Runtime; 072 is only an inventory observation, not permission. No new forward path is needed for this supported bounded scheme.

054 is installed before 056/057/062 on clean databases, but late on current Main upgrades. New future-dependent bodies are PL/pgSQL with primitive/record/jsonb types, no future table `%ROWTYPE`, eagerly resolved SQL body or early verifier invocation. Empty install has no live API or affected business rows. Upgrade uses the already installed 062 invalidation guards and backfills existing Hold using the private consumer. FORCE RLS remains on: enumerate FK-bound Case/Family scopes through the existing migrator-readable active Plan policy, set/restore transaction-local Family context per private backfill call, and prove two-Family Hold/non-Hold coverage without admin or broad policy. Prove catalog/ACL/vocabulary equivalence, prefix bytes, all old hashes/receipts and no-op replay on actual PG18; an old checksum rejection is a required negative, not a supported upgrade.

### Bounded runtime and state contract

1. Register explicit `CASE_RECORD_EXECUTION` in the already shared Authorization and idempotency vocabulary; verified active adult Family manager, actual author and exact Case/Plan are required. CASE_READ never grants write. Add only the new action's age-fact read; do not change existing actions/purposes.
2. POST Checkin keeps seven required fields and optional Task, source types and all five reported states. Four report categories remain the caregiver's statements; refs are individually authorized and preserved without impersonating the child or promoting a report to Fact. UNKNOWN/negative/no feedback are not success.
3. Ordinary write/replay requires current OPEN/primary/EXECUTION Case, current exact ACTIVE/CURRENT narrow Plan, valid confirmation/execution digest and current release/protective/source/session proofs. Checkin does not bump Case or update Task state, rehash Plan or change T006 shape. Stored T006 READY is not a current proof; its one-activation Case-version matcher is not a general T007 validator.
4. GET tasks has `{planVersionId, items, checkins}` for the mandatory exact version. GET followups includes stored SCHEDULED/CANCELLED and cancellation time in its own schema. History uses current disclosure/processing authorization, not current professional release validity; no hidden source is silently removed to manufacture empty feedback.
5. The purpose-separated 057-derived T007 verifier writes immutable Checkin/audit with same-client idempotency receipt. Original direct table ACL closure remains. No new key table, professional platform, ordinary Task writer or extra route.
6. Consume a genuinely persisted Case SAFETY_HOLD after its original command transition: exact active caregiver Plans/linked Interventions/Tasks NEEDS_REVIEW; unfinished Task states paused; true schedule and exact job revision cancelled with history retained. Plan/Intervention lifecycle and all content remain unchanged. A narrow queue insert consumer denies the resolved cancelled/Hold revision's re-enqueue. No ordinary Case writer or Safety-owned TS change, no new high-risk decision, no automatic restoration after ResolveRisk.

### Finite paths and dependencies

Contract §5 records every current longest-match rule. Required production paths are 054, the existing caregiver route/service/domain/Zod file, shared `packages/authorization/src/authorize.ts`, `apps/server/api/src/authz.ts`, `packages/domain/src/idempotency.ts`, OpenAPI composer and generated JSON/types. `app.ts` is optional already-shared composition only; queue producer is unchanged. `scripts/openapi-check.mjs` may add the new YAML to its fixed tooling comparison without weakening validation. No DB schema/root export/runtime-env/global idempotency runner/global error-handler/Safety-owned TS/worker edits are admitted here. Actual diff and current Registry must still be verified before implementation submission.

Review storage/static admission, protected phase/Plan transitions and evidence decisions remain open. Current 059 already supplies the previously missing self-responsibility producer; do not reuse obsolete O1 as a blocker for this self-only command. Current production release-set, protective-facts, CASE processing and operational proofs are not established by intake fixtures. Under new AGENTS, report missing release/legal/consent/interface records to their own worklines, never as missing professional source material or a request for author credentials. No new professional judgment is introduced by this supplement.

### T007 subordinate execution order and verification

These groups refine T007 only; see the Tasks supplement and EF01–EF17 matrix:

1. **F1 source/RED:** retain source blobs and exact base; check actual no-054 target, roles/inventory; preserve #239 storage assertions and add expected missing-API/verifier/consumer RED using real app SQL/network HTTP.
2. **F2 SQL boundary:** import original 054 bytes and append only the finite verifier/readers/Hold consumer/queue suppression/vocabulary; prove clean vs Main-upgrade creation order and old-checksum failure.
3. **F3 command/contracts:** explicit adult authorization, strict Zod, source/current-proof gate, purpose-isolated signing, same-transaction audit/receipt, unchanged Case/T006 behavior, actual network routes and generated contract.
4. **F4 read and Safety:** full exact Checkin/schedule history under current disclosure; real EnterSafetyHold/ResolveRisk consumer and rollback/races with unrelated versions preserved; no worker/dispatch claim.
5. **F5 converge:** run all bounded tests and original T007-related regressions, six exact-candidate CI checks and new independent Audit 2. Record the real bounded delivery and full Review/worker/production remainder. Do not check T007 or alter its VERIFY.

Required verification evidence is the full actual output and before/after rows for EF01–EF17, not an author PR narrative or confidence. PG18.6+pgvector0.8.7, non-superuser/NOBYPASSRLS and Main 121/121 are intake observations only until Development independently rechecks its actual subject. The new suite must actually listen and use network HTTP; Fastify injection remains useful regression evidence but does not meet that criterion. Planning AI 2 records the exact final planning Blobs and bounded Audit 1 in `t007-planning-audit1.md`; this is not independent implementation Audit 2.

## 问题 2：旧主线普通随访调度取消

Feature：现有 Phase 4 caregiver action plan。基线 Main `f7abaa5ea17bff299d9dda3adee909451085a21e`。**Mode B 有限准入。正式冻结以本准入 PR 的阶段记录为准。**

v2 仅收口独立 Planning AI 2 预审的历史异常、真实正向 fixture 与路径 finding；可从[v2 四份可核验原件](https://github.com/pyxm1618/xiaoshuyin/issues/394#issuecomment-7559049734)核对 v1 交接与 v2 原件。[v2 三项定向 findings 复核](https://github.com/pyxm1618/xiaoshuyin/issues/394#issuecomment-7559133482)记录了三项关闭结果。预审不是正式 Audit 1 / Planning Freeze；此修订不表示新增验证已执行。

### Upstream Traceability

`spec.md` 的问题 2 补充 P4-SW-01–06 → V1-C01/C28；V1 产品 §2.1；V1 技术 §§5,9.1,24–25,29.4；007 FR-019 / §13.7；现有 Phase 4 FR-003/006 / T002/T006/T008。四份 Authority 绑定本节给出的 Main 基线，需求、栈和授权依据原批准条文。

### Root cause / 已有证据

`routes/cases.ts` 的合法切换只调用 `demotePrimaryCase()` / `promotePrimaryCase()` 后写事件 / 审计 / 幂等；`domain/cases.ts` 的 UPDATE 仅改 primary/version/updated_at。054 只在 status→SAFETY_HOLD 触发，073 只在 OpenReview 显式取消，当前无 primary true→false consumer。不能复用 Safety 函数直接处理此 defect，因为它会改 Plan/Task review_state / 暂停任务，超出本项合同。

新 RED 在已完成实际 Plan 激活 / 同事务 job 后，准确失败于 Schedule=SCHEDULED；同一案 A v7→8→9，job=created。首述 / HTTP / 专业 fixture 的环境错误不是 RED。当前没有修复后 GREEN。

### Technical Baseline

保持 Node 26.13.0、Bun 1.4.4、ESM / Fastify 5.12.8、Drizzle / pg、PostgreSQL 18、pg-boss 12.40.0、Zod / Vitest。没有新依赖、服务、表、列、索引、enum、API、模型调用、队列或 outbox。只 forward migration，不改 007/052/053/054/062/073/075 历史 SQL。

### 最小方案

[081 正式保留与准入裁决](https://github.com/pyxm1618/xiaoshuyin/issues/394#issuecomment-7570827962)已为本项独占保留 `db/migrations/081_phase4_primary_switch_followups.sql` → 现有 `phase4-caregiver-action-plan` EXACT。080 归 W，076/078/079 及 017 保持原协调安排。

1. 一个私有有限 cancellation helper，固定 `search_path=pg_catalog,pg_temp`，所有表 / accessor 全限定。参数只来自当前受锁 Case / Family 和内部已解析 Schedule 集合。显式撤销 PUBLIC / app EXECUTE；不新增 Schedule/job table DML 或通用 Queue Admin 入口。
2. 一个 AFTER UPDATE OF is_primary 的 trigger consumer，只在 OLD.is_primary=true、NEW.is_primary=false 且旧案未关闭时触发，消费该已获准主线写入。它**不写 is_primary、status、phase**，不建立第二主线写入路径或替代 SwitchPrimaryCase 授权。
3. helper 锁定同 Case/Family 的 SCHEDULED 记录，按 `(plan_version_id,schedule_revision,id)` 稳定顺序固定实际集合；再按 `(schedule_id,schedule_revision,job_id)` 锁 exact caregiver-followup job。仅 Schedule → CANCELLED/cancelled_at，job created/retry/active → cancelled/completed_on。时间取真实 `clock_timestamp()`，同次取消共用一个时间；不动终态 / 无关 job、旧 cancelled_at。
4. 取消发生在原 demotion UPDATE 的同一事务，promote / 事件 / 审计 / 幂等任一后继失败均自动回滚。runtime consumer 不要求 revoke event 已存在，因为该事件在 demotion UPDATE 之后写入。原 SwitchPrimaryCase replay 在 UPDATE 前返回，故不触发二次取消；promotion 不调用 consumer，不恢复旧调度。该精确 replay 指切换回执，不把已 stale 的 Plan 确认重放改为成功。
5. 先不改任何 routes / domain repository / auth / app / schema projection / OpenAPI / generated / guard。现有数据表与 API形状不变；实际测试若发现新必需生产路径，停止该差量并重新办理有限准入，不能塞入既有路径绕过 registry。

### 历史升级（必须受审，不以“只修未来”关闭）

当前 Schedule 只有 SCHEDULED/CANCELLED，没有 created_at；Plan 的 draft created_at、Case updated_at、case_event occurred_at（默认事务开始时间）、pg-boss created_on 均不能代替本业务顺序。当前已交初始 producer 只生成 `schedule_revision=1 / created_reason=CAREGIVER_PLAN_ACTIVATED`，同 Case version 在激活时 +1；受保护 validation 保存此前 `validation_basis.caseVersion`。

候选采用两类有证选择，均在受锁 Case 下分类，经相同 helper 在 migration runner 的一事务内完成：

- **仍非 primary**：锁当前 Case 后，取消该 Case/Family 所有 ordinary SCHEDULED 及 exact job，保留其业务对象。包括 overdue 未结调度；不要求旧 validation 或专业 proof 现在仍有效，不因历史来源过期遗漏应取消行。
- **当前 primary**：当前基线仅对初始 revision=1 / CAREGIVER_PLAN_ACTIVATED 行作先后判断；切回后首次新激活与从未切走的当前调度须保留，旧初始调度在更晚降级前已存在则取消。

当前 primary 分支的确定预检/分类合同如下，不能通过 inner JOIN 或 NULL 比较静默漏掉候选：

1. 枚举所有需要先后判断的初始行，验证 Schedule/Plan/protected validation 的 Case、Family、owner 精确一致。parent confirmation 存在且绑定该合法原激活 actor；验证唯一真实 activation event 的 Plan ID、Plan version、content hash、validationId 与同一受保护记录一致。只匹配其中一部分不合格，不按当前 Plan lifecycle、review_state 或 proof liveness 过滤历史。activation event 的 `metadata.version` 是 **Plan version**，不能当 Case version。
2. `validation_basis.caseVersion` 和同 Case/Family 所有参与判断的 `CASE_PRIMARY_REVOKED.metadata.version` 必须是 JSON 数值、正整数，不能是数字字符串/小数/null，且不超出 Case 的整数域；在加一前检查溢出。令 `activationCaseVersion = validationCaseVersion + 1`，必须 `activationCaseVersion <= 当前 Case.version`；revoke version 同样不得越过当前版本。同一 revoke version 重复或来源/版本矛盾不作任选。
3. 明确三态分类：存在 `revokeVersion > activationCaseVersion` → CANCEL；所有 revoke 均 `< activationCaseVersion` 或没有其后 revoke → KEEP；任何 `revokeVersion == activationCaseVersion`、来源缺失/重复/矛盾、版本异常/越界 → ERROR。先检完该候选涉及的全部来源，不从一条合法 revoke 推出其余异常可忽略。
4. 所有需判断的候选必须得到明确分类，先完成预检再写取消。ERROR 使**本迁移事务**失败并报告实际 Case/Schedule 范围；新函数/trigger、所有取消、ledger 元数据均回滚，不将“部分取消 + 静默跳过”登记为完整升级。异常损坏只作为已真实创建的本实验历史行的负向输入，不替正向 owner-created 业务状态。

本轮实际旧例为 validation=6 → activation=7 → revoke=8 → return=9，应 CANCEL；不比较时间戳或 UUID，不用 admin seed / updated_at cutoff 掩盖缺口。当前不存在的 #370 新 cycle 不构成本项 blocker；只有真实 Main 引入新的 producer/revision/created_reason 时才定向重核受影响范围，不能把未来 cycle 猜成最初 activation 或擅自扩 Review 能力。未来实际降级仍取消全部 ordinary unsettled 集合。历史状态与已合迁移 ledger/checksum 保持，重复 replay 应为零。

### 切回后首次新激活的确定正向 fixture

复用 `tests/integration/phase4-caregiver-execution-feedback.test.ts:208–288` 的现有 `activeFixture(false)` 真实 TCP 路径与隔离技术发布，在**独立 Case**中：

1. 实际完成原 Assessment/Formulation/Goal/Intervention/Plan 到 OPEN/PLANNING + DRAFT，此时尚无 Schedule/job。
2. 合法切走再切回；status/phase/Draft 不变，保存实际响应 Case 版本。
3. 使用新 key 和当前响应版本重新 feasibility，取得新的 validation basis；使用另一新 key、相同当前 Case 版本和 exact Plan version/hash confirm，首次产生 Schedule/job。
4. 读取真实 validation、revoke、activation Case 版本，确认这份 activation 晚于旧 revoke；predecessor upgrade 后保留为 SCHEDULED/created。

例如现 fixture 的 DRAFT v6 → revoke v7 → return v8 → feasibility basis v8 → activation v9，因 7<9 必须 KEEP；测试读实际响应，不写死数字。这不是把旧 ACTIVE Case 管理员改回 PLANNING，不构造 #370 Review cycle。源码入口已定位；本次未执行，正向结果仍 **NOT VERIFIED**，只在获得实施授权后验证。

### 权限与锁序

- 继续原 Family → sorted Case 锁，consumer 在原 Case UPDATE 已持锁后，只新增 schedule → exact job 锁；不反向获取 Account / Family / Case / Plan / Evidence / Consent / Professional locks，不调用 Safety/Review/activation writer。
- 既有受保护 activation、Checkin、Safety、Review 先持 Case 再依赖 / Schedule；consumer 跳过未修改对象的锁，不反转顺序。真实两连接证明 activation-first 与 switch-first、Review-first 与 switch-first、旧取消与新 switch、幂等竞争的最终状态和整体回滚；不得用 sleep 或 fake-client 判成功。
- backfill 先从既有 migrator-owned Schedule/Plan 验证有限 Family scopes，再在事务内真实 family context 下锁住 Case，读取 FORCE RLS Case/events并处理 Schedule/job，稳定 Family/Case 顺序。runner advisory lock只串行迁移，不能代替业务锁；不得 `SET row_security=off`、BYPASSRLS 或关闭触发器。结束恢复原上下文，app role仍非owner/NOBYPASSRLS。
- 私有执行链明确 owner / SECURITY DEFINER 边界、全限定对象引用和固定 `search_path=pg_catalog,pg_temp`，无 PUBLIC/app EXECUTE；runtime 必须从已授权 Case 写入进入，只能接触 NEW 的同 Case / Family。保留既有 narrow producer INSERT，不授 Schedule/job UPDATE 或 Queue Admin。验证 bare runtime 无权调用或修改、错误 Family/无上下文零作用及实际 owner/search_path/ACL。
- 不调用 enqueue guard做取消：既有 guard 是 BEFORE INSERT，取消 UPDATE 不进入其 Case/依赖锁链，避免反向 owner 锁。

### 实际写集候选 / Mode B

PR-1：仅现有 `specs/phase4-caregiver-action-plan/{spec.md,plan.md,checklist.md,tasks.md}` 追加本次有限补充，保留原冻结内容与验收；`.specify/implementation-ownership.json` 仅一条最终 SQL 的 Phase 4 EXACT ownership 提议。不带 SQL实现、生产 TS、测试、generated、G1 或 change-binding。须准确有限 Spec Freeze / Audit 1 / Planning Freeze、正式 CI、协调者窗口、Owner 合入和 Main 后验收；不是本专项自批。

PR-2 最小候选仅：
- 唯一 forward SQL `db/migrations/081_phase4_primary_switch_followups.sql`；
- 新 `tests/integration/case-primary-switch-followup-cancellation.test.ts` 与 `tests/db/case-primary-switch-followup-cancellation.test.ts`；
- `tests/db/migration-atomicity.test.ts`，按实际新增 definer有限登记，保持严格完整库存；
- `scripts/g1-case-inventory.json`，官方 updater仅新增测试及上述实际修改测试的 source digest；
- `tests/evidence/case-primary-switch-followup-cancellation.json` 与一个真实 Phase 4 feature-bound change-binding。

当前无理由修改 `tests/setup/migrations.ts`、`tests/setup/phase4-migration-inventory.ts`、`tests/db/migration-repro.test.ts` 或 `tests/db/migration-case-primary-switch-upgrade.test.ts`；最后一项精确新增对象断言只到040，全量升级阶段验证 replay 稳定。逐路径以真正 diff 定稿；实际必要范围改变先回受影响门禁，不偷增共享文件。无未知生产归属、无 Registry修改或编造 completed task evidence；技术交付/任务注册/生产批准分开，必要时登记 DEFERRED，不篡改原冻结文件凑 provenance。

#370/#387/#393 的现有迁移 / DB inventory / G1 / vocab / guard增量完整保留；#311 W 原共享写序不变，本项不碰 messages / app / schemas / OpenAPI。单一开发 AI 和单写者。不抢实施窗口，正式整改 CI / 新独立 Audit 2 通过后才申请唯一窗口。

### Verification Plan

| 合同 | 新必要验证 | 复用 / 回归边界 |
|---|---|---|
| P4-SW-01/03 | 真实 TCP HTTP / app PG18，激活 A→切 B→切 A、首次取消、GET历史与 replay精确不变；无Schedule的普通切换 | 复用已有隔离技术professional fixture，不另造专业判断 / Gold；未runWorker不称已发送 |
| P4-SW-02 | created/retry/active、completed/failed/cancelled、错queue/id/revision/singleton/payload、同Family别Case / 别Family；只针对本实验自己持有的行 | 状态构造只作为 queue技术输入，不 seed业务Plan/Task/EXECUTION/Schedule |
| P4-SW-04/06 | Schedule/job/事件/audit/receipt故障回滚、两个独立连接与观测锁屏障、旧key稳定retry、scope/ACL拒绝 | 原 Switch求值、Safety、幂等、授权保持；不扩大并发框架 |
| P4-SW-05 | 真实 predecessor owner路径建立：未切走当前、仍降级、已切回旧初始、独立 Draft切回后首次新激活；真实 runner升级/完整分类/replay=0、异常与写后故障整事务回滚 | 使用本计划确定的activeFixture(false)正向路径；不admin改phase/伪造激活，不要求#370 cycle；所有尚未执行项保持NOT VERIFIED |
| 全部 | 固定Node下新两test的RED→GREEN、相关原case-primary-switch / Phase4execution/Safety/Review / db migration/ACL/RLS回归、typecheck/static/OpenAPI/governance/verify-all、正式六checks+双G1 | 不重跑 #352有效正式评测或其历史独审；保留当前Main真实平台条件跳过 |

新必要测试的命令为 `node node_modules/vitest/vitest.mjs run --allowOnly=false tests/integration/case-primary-switch-followup-cancellation.test.ts tests/db/case-primary-switch-followup-cancellation.test.ts`。真实定向回归路径在 `tasks.md` 逐条绑定，保留原始 RED；不存在的路径不得 silent skip。后继验证不在本次预审执行，不能以源码可达性改称正向PASS。

正式 Audit 2须由全新最高智能模型AI对真实准确候选发起，记录Head/Base/merge-base/testedcommit/Tree/run/attempt与实际证据；不能以本规划候选或开发者结论代签。Owner独占合并，实际Main后验收另记。

### Rollback / Recovery

任何 uncommitted 失败由既有 runner / tx整体回滚；不回滚已合迁移、不复活被取消调度、不补发或删除历史。上线问题停止相关普通执行并报告；新forward整改须重新准入。无生产就绪、业务发布或真实触达声明。

### Blockers

[081 正式保留与准入裁决](https://github.com/pyxm1618/xiaoshuyin/issues/394#issuecomment-7570827962)已确认路径、归属、共享写序和 PR-1 提交窗口。[v2 三项定向 findings 复核](https://github.com/pyxm1618/xiaoshuyin/issues/394#issuecomment-7559133482)已关闭历史预检、正向 fixture 和准确写集三项 finding。有限 Spec Freeze、Audit 1 和 Planning Freeze 以 PR-1 的精确阶段记录为准；实施须等准入在 Main 生效和 Owner 开发授权。未合#370不是当前前置，真实Main变化仅重核实际影响。**NO IMPLEMENTATION**。
