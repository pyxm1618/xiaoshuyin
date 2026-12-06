# Implementation Plan: Slice 29 — Context Builder Foundation

**Feature**: [Frozen Spec](./spec.md), Git blob `14aed054b2cb43c375be8cc88adfb0689e5c004b`  
**Date**: 2026-12-02  
**V1 Phase**: Phase 3 — Professional Knowledge & AI  
**Status**: Group A technical delivery verified (#344); bounded B1 dependency/Ownership admission candidate. Inherit unaffected #299 Spec Freeze/Audit 1. New limited exact-head Audit 1/Planning Freeze, Owner merge and separate B1 Implement Authorization pending. B2 remains blocked. 

## Upstream Traceability

Inherit [formal Spec Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/299#issuecomment-7338795927) at `b4f585ba0922539212c5a91e83290794ab5e0a05`; the historical candidate status in spec.md is intentionally unchanged. The qualified planning baseline `497492e98552bd49e94722ea53200e23b371bcef` has six successful checks; current observed Main `3e9fc6ab5eb8aec1453b7a48160ff994ee1ce86c` had 5/6 success with Integration Tests in progress. The actual 37-commit/32-file delta is Goal responsibility, participation/Goal and shared contracts, migration 059 and corresponding checks; no changed Authority, 029, authorization, Safety, message or AI selection paths. Re-evaluate any later drift at the applicable gate. Do not synchronize unqualified Main. 

| Authority | Git blob | Scope |
|---|---|---|
| Docs/总产品需求.md | 97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29 | §§16,18,21,21A,22; Family privacy, accountable AI |
| Docs/V1产品需求.md | 139cbe39153fcc5303b46a9d0f2b77e37a547030 | V1-C02/C03/C20/C21/C22/C23/C24/C25/C27/C28/C32/C37/C39/C40/C41; V1-X01/X04/X05/X07/X13; §§17–19A; U06/U08/U14/U15 |
| Docs/总体技术架构.md | f2e1589e3f87d1970f5ce342887fc7d3bf95dee4 | §§7–8,10,13,17; authoritative facts, bounded AI, privacy |
| Docs/V1技术设计.md | f84ed89710bf040500f520e5b6e82362c2cd5a26 | §§9,11,13–14A.5,15–16,18–20,22,27/27B,29.5–30,34,37.1,38,40 |

Authority-inputs remains 9b3766c615e793cc244b06c8486a26471ee4b807. Observed Main registry 59e0f410fc6bb0ffe5bdc24ab9c87a584d1dfa4e identifies AUTH-V1T-089–094 as FUTURE_UNIMPLEMENTED, not permission to add other authority. Original review registry 93f8b11ba0d6fb95cef7c00de3db104c4b7342a0 had no 029 grant; current Main registry f4e3ee0a2d6e4774ce6c22c54959c0780ecb82d1 has only context-builder-selection-029. This bounded Mode B candidate proposes one additional EXACT build.ts rule, effective only after Owner merge. AGENTS.md, .specify/README.md, constitution, workflow and finite ownership/change/task evidence controls apply. 

## Summary

Build a small, read-only, server-local Context Builder boundary, not a Prompt concatenator. Distinguish (A) independent deterministic selection mechanics from (B) actual owner-composed assembly. A can prove ordering, source-state/protection semantics, trimming candidate order and projection of selected source identities without inventing production authorization, readers, model or token counter. A is delivered. B1 may implement only the admitted model-independent control observation/re-observation below; B2 retains its actual task/source/route/accounting/hand-off gates. No callable production context builder, runtime hook or positive production success in A. Neither A nor B authorizes actual model dispatch, result application, release or business writes.

## Technical Baseline

**Runtime / Language**: existing Node 26.13.0, ESM, TypeScript, Bun 1.4.4, Fastify 5.  
**Dependencies**: existing TS/Vitest only for A; no new package, framework, model or SDK dependency. B consumes approved existing owner seams only; if needed capability absent, report dependency rather than create substitute.  
**Storage / Migration**: none; current PostgreSQL 18, authorize() plus RLS; no table, migration, cache, second ledger or retained context.  
**Testing / Eval**: deterministic test-first mechanics, architecture guards; real PG18 ordinary runtime-role integration, authorization and provenance evidence for B; actual role model pin/token accounting, applicable Gold/Eval and §40 release independent.  
**Deployment target**: existing server AI layout; A not wired or exported as a production capability; B remains internal application service for a future legitimate task owner. No API or deploy changes.

## Constitution Check

- [x] No new product semantics, V2–V5 scope or A/010xx flow changes.
- [x] Existing stack and deterministic authority respected; no new agent/gateway.
- [x] Authorization, Consent, RLS, Safety and Compliance remain independent and precede protected reads.
- [x] Provenance, version, explicit UNKNOWN/CONFLICT, failure and concurrency specified.
- [x] Every FR/AS/SC has a mechanical or real-owner verification obligation; no fixture as release evidence.
External final planning gate (not a content checkbox): qualified current Main, exact-head governance/CI and Audit 1 receipt must be independently observed and recorded in the original PR conversation. This is a candidate, not implementation authorization.

## Design

### Existing Contracts Reused

The following are actual Main paths reviewed for their stated responsibilities; no edits or new permissions in this planning PR.

| Contract / existing path | Reuse and limitation |
|---|---|
| apps/server/api/src/authz.ts; packages/authorization/src/authorize.ts | decideFamilyAction / requireFamilyAction and closed Action/Purpose/Resource vocabulary; actual identity, family membership and resource checks. Existing CASE_READ/FAMILY_MANAGEMENT or participation does not grant model processing. |
| apps/server/api/src/compliance/evaluate-compliance.ts; packages/compliance/src/consent-runtime.ts | evaluateAuthorizedCompliance uses authorize first, current policy/profile/guardian state in REPEATABLE READ, downstreamAllowed only when ALLOW. Technical §9 exact consent purpose vocabulary remains UNDER_14_GUARDIAN_CONSENT and DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT; no generalized AI permission. Do not extend owner feature descriptors or purposes in 029. |
| apps/server/api/src/db/drizzle-tx.ts; packages/domain/src/internal/evidence-authorization.ts | RLS transaction identity and source scope. Existing Evidence case check is necessary, not sufficient for cross-member AI/source processing. |
| packages/domain/src/cases.ts; packages/domain/src/evidence.ts; packages/domain/src/scene-runtime-repository.ts; packages/scenes/digital-use/node-manifest.ts | existing Case, Evidence, Scene and version ownership; consume only an actually approved task-scoped reader. No duplicate Scene routing or truth store, no direct broad read as substitute. |
| packages/domain/src/safety/precheck.ts; apps/server/api/src/safety/enter-safety-hold.ts; apps/server/api/src/safety/resolve-risk.ts | current Safety decision/freshness belongs existing owner. Persisted HOLD and missing/invalid rule result block normal task. No rule recreation, no HOLD clear, no inference from absence of risk event. |
| apps/server/api/src/routes/messages.ts; packages/domain/src/internal/message-writer.ts | existing committed message/receipt path; not a task-scoped recent message read or cross-member processing grant. |
| apps/server/api/src/services/professional-knowledge-consumption.ts; apps/server/api/src/ai/dense-retrieval/admission.ts | withVerifiedProfessionalKnowledgeConsumption and scoped admission are existing exact consumption controls, default production approval/qualification may be unavailable. No alternate retrieval route or direct DB access. |
| apps/server/api/src/ai/dense-sparse-hybrid-retrieval/{fusion,representation,retrieval}.ts | merged technical Candidate A foundation; #327 additionally verifies reviewer authority drift. Neither authorizes production route, data release or professional content. |
| 028 #322 merged at b7e952e8754f7df0bc3d6393ce2b19cf75827933; apps/server/api/src/ai/task-model-registry/index.ts | Public resolveTaskModelRoute/resolveTaskModelFallback and TaskModelRouteResult; immutable productionPrimaryRoutes is empty; no eligible production result (valid unmatched request is ROUTE_MISSING). Public contextBudget and operationalBudget contract, no actual approved accounting. No internal resolve.ts import or duplicate route validator/resolver/fallback. |
| 030 #326 merged at f44ba73d7e8565539dd91171647f5caa0fc088bd; apps/server/api/src/services/dialogue-run-ingress.ts | recordFailedDialogueRun/readDialogueRun terminal receipts; routes/messages.ts private session/Case command admission. Neither provides task policy, AI source reader, approved Safety evaluation, execution worker or release. No private ingress helper import/copy. |
| 031 apps/server/api/src/ai/task-runtime/contracts.ts, budget.ts, candidate.ts, run-store.ts; #355 merged SDK admission | bindTaskRequest/compareTaskRequest compare full supplied owner bindings including route/model and source versions; assessAttemptBudget enforces attempt limits. Neither acquires actual context data nor issues task authority. No duplicate binding, budget, candidate, run or dispatch logic. |


### B1 — bounded ordinary-control observation and re-observation (FR-001/002/004/011/012/013; not complete task acceptance)

Bounded review at exact Main `2c0265b36798fd2c99fe606d7fed71f5c078188f`, Tree `aa45f1570dee72897e2968fdd5521e5e81222550`: [CI 47494048014](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47494048014) and [Spec Governance 47494047977](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47494047977), six checks succeeded. Inherit [#299 Audit 1/Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/299#issuecomment-7339325879), [Mode B delivery](https://github.com/pyxm1618/xiaoshuyin/pull/299#issuecomment-7346609800) and [#344 Group A final delivery](https://github.com/pyxm1618/xiaoshuyin/pull/344#issuecomment-7430131321). Four Authority and frozen Spec blobs unchanged. A task provenance deferred; no repeat implementation or registration.

B1 is limited to **internal acquisition and repeat observation of actual, ordinarily authorized, non-payload control metadata**. This is a sub-operation of the ordered §14A build, not a new management service, AI task authority, production entry point or executable context. Distinct value: acquire real owner-backed control observations and discard an earlier observation if the same scope is no longer authorized or observed versions/status differ on re-observation. Slice 30 checks its command admission; Slice 31 compares supplied task bindings; Group A ranks descriptors. Do not duplicate these mechanisms.

| Admitted observation | Actual public owner and contract | Scope / non-claim |
|---|---|---|
| Ordinary identity/scope and authorization at control reads | apps/server/api/src/db/tx.ts: withRlsTransaction(..., isolationLevel: REPEATABLE READ), assertIdentityContextMatches; apps/server/api/src/authz.ts: requireFamilyAction; packages/authorization/src/authorize.ts: CASE_READ, FAMILY_MANAGEMENT, exact CASE resource | Each observation consumes an actual authenticated application-owner-established actor and ordinary-role scoped transaction. Test driver authenticates a fresh request using real createAuthenticate (plugins/auth.ts, actual signed session/current Account), then opens the actual RLS transaction; no fabricated ALLOW or authority. Internal build.ts sub-operation consumes that transaction and rechecks exact identity context and authorization before the control read; no naked caller identity/ALLOW DTO, bearer/secret handling or production wiring. Current auth hook returns actor IDs, not reusable task-session binding. Authentication before these limited observations is not proof of session validity through later task build/dispatch; complete session epoch/expiry/disabled and task-owner revalidation remain B2. |
| Persisted ordinary progression blocker | @xiaoshuyin/domain public assertOrdinaryProgressionAllowedRaw (safety/guard.ts), real Case status read in same transaction | Real negative guard after scope authorization. HOLD/WAITING/CLOSED/invisible blocked by existing owner; no blocker is NOT Safety clearance. No duplicate guard rules or fabricated runSafetyPrecheck inputs. Actual task-specific approved deterministic evaluation/policy remains B2. |
| Case control projection | @xiaoshuyin/domain public getCaseById(tx, caseId) (cases.ts:94–103); cases_family_scope FORCE RLS (002_case_core.sql) | Verify returned family_id matches authorized family; project only necessary Case identity/status/phase/version, not creator/timestamps or other payload. No full facts, Domain Policy, context_revision or requiredness claim. |
| Narrow Scene binding observation | requireFamilyAction CASE_READ_ASSESSMENT_SCENE / FAMILY_MANAGEMENT exact CASE resource; @xiaoshuyin/domain public getScenePackageBinding(tx, caseId) (scene-runtime-repository.ts:146–157); actual assessment service uses it after authorization (digital-use-assessment.ts:827–850); scene_node_states_family_scope FORCE RLS (015_digital_use_assessment_runtime.sql) | Only explicit ordinary authorized Digital Use assessment control scope; A1001 package binding metadata, not generic task Scene/current-node selector. Null/unavailable not authorized empty or not-applicable. Do not call getSceneNodeState/listSceneNodeStates or getDigitalUseScene/Node (refs, artifacts, broader content); no arbitrary Scene or node applicability inference. Current node, task-specific package/Policy and requiredness remain B2. |

Both observations use fresh actual independent transactions, not two reads in one REPEATABLE READ snapshot or caller-created version objects. Repeat real identity/scope authorization and applicable negative guard, compare only observations of the same exact actor/family/case/purpose and admitted control scope. Denied/invisible/stale/unavailable/contradictory scope or changed Case status/phase/version or binding => discard prior observation, sanitized non-executable failure, no rejected IDs/protected details. Matching second observation means only that subset agreed at that observed snapshot; not atomic currentness through subsequent reads/dispatch/commit, not consent/Compliance/Safety ALLOW or global context_revision. No full provenance, claimed AI-authorized descriptors, source text, prompt or successful Context Builder result. No cache, DB writes, external transfer or production consumer.

B1 actual test scope: PG18 normal runtime role, real authenticated request-owner test driver, actual RLS, no direct SQL in build.ts/private owner import/fabricated authority. Use independent committed mutation barriers with existing legal Case transitions/version changes and persisted HOLD; repeat-observation denial/unavailability, wrong actor/family/case/purpose, RLS isolation; real session-owner denial before entry with disabled/expired/old-epoch credentials, without claiming atomic session binding inside Builder. Verify authorized assessment binding and missing binding; do not invent a transition where package binding is immutable. Query/reader traces prove zero Evidence/message/Memory/Scene artifact or ref/RAG/model protected reads, writes or egress; errors expose no unauthorized values. Fixtures are nonproduction records under real ordinary authorization, never AI task/professional approval. If any sub-operation cannot consume its exact owner as stated without copying private helpers or expanding access, block only that sub-operation at T2905; no substitute owner.

B1 does NOT admit task-specific authorization, Compliance (evaluateAuthorizedCompliance requires a legitimate server descriptor/target/supported obligations; createServerFeatureDescriptor is registration, not approval), consent version, task-specific Safety evaluation, protected source identity/validity or revalidation, facts/Memory/message/RAG retrieval or body assembly. B2 retains all of these, source necessity/omission, current Scene node/Domain Policy, actual Model Route/Token Accounting, full trimmed provenance and Runtime handoff. No new data purpose, feature registration, task/source/model/professional approval. No production callers of build.ts or selection.ts. B1 cannot pass complete AS/SC.

### Input, output and assembly boundary (FR-001–002, 011–013)

Full B/B2 takes a task request established by the legitimate application/task owner, not a client-provided authority snapshot, role string, boolean allow or caller token budget. Confirm exact task identity/role, authenticated Account/Person and current Family/Case/purpose against owner; task policy defines source requirements, safe optional omission, necessary constraints, authorized data processing, allowed tools and prompt/system/response policy versions. Until concrete applicable owner contract exists do not freeze its TS DTO, invent an adapter or wire production. A uses internal mechanical selection descriptors only (synthetic in tests); descriptors are not authorized source objects or an application input contract. No runtime accepts A's result as dispatch permission.

B preserves §14A logical steps:
1. Resolve actor/family/case/purpose/task via current identity and minimum authorization facts; no private payload. Disabled or stale identity and wrong Family/Case stop.
2. Invoke existing exact application authorization, Consent, Compliance and applicable external processing/visibility gates; enforce RLS on subsequent approved reads. Identity binding, guardian, family membership, ordinary CASE_READ and participant receipt are not AI/source consent.
3. Consume current Safety owner state/decision. HOLD, unknown, stale or unavailable blocks ordinary task; only separately approved Safety-specific task contract can proceed.
4. Read authorized current Case/phase/Scene Node and revision, including independently valid lanes; no routing or writes.
5. Consume current Domain Policy/Scene Package and task source policy; policy absence is non-success. Preflight non-payload metadata (task/route/requiredness) may be checked earlier as necessary to refuse without content; it must not reorder protected access or replace these gates. Verify actual applicable model/data authority before any processing/dispatch, including route budget before choosing a window.
6. Read only necessary current structured facts/evidence through approved owner under exact scope and version; no unrestricted Family object.
7. Read purpose-allowed, valid Memory with source links and inherited restrictions only through admitted Memory owner; if no lawful reader and source required, non-success.
8. Read task-relevant dynamic authorized recent window; no full-history fetch then filter.
9. Consume applicable professional RAG through real approved retrieval owner; before restricted reads or query rewrite/embedding/reranking/external transfer independently verify task/purpose, allowed fields, legal processing, professional eligibility and route. Builder never directly calls provider, selects A/B/C or approves a query. No restricted input is sent for token measurement either without appropriate processing permission.
10. Consume current allowed tool definitions/identities from owner, not execute tools.
11. Consume actual system/response policy and prompt version, serialize only the required input via the agreed task/runtime format. Apply budget and final freshness check before handoff.

B success is context and exact provenance for one task and exact scope, never an execution grant. Non-success discriminates DENIED, DEPENDENCY_UNAVAILABLE, STALE and CONTEXT_TOO_LARGE (semantic local outcomes; use existing owner errors/approved contract, no global error enum/API). Malformed/contradictory evidence and infrastructure errors fail closed with truthful sanitized classification; no private payload, source identifiers or raw exceptions in failure. Distinguish not collected/unknown facts from missing required owner. No default route or source. Only current legitimate task owner may decide when absence can satisfy a task, or authorize a smaller task; a smaller task requires fresh scope/authority and construction, not a silent source drop.

| Source state | Mechanical treatment; actual decision remains owner-bound |
|---|---|
| Authorized empty | Real completed authorized read returned no rows; only satisfies required source if task contract explicitly permits empty as sufficient; otherwise non-success. |
| Legitimately not applicable | Task policy establishes source not applicable; no payload read. |
| Optional and lawfully omitted | Explicit current task policy permits omission, with scope/processing checked; omit before read if unavailable/denied where policy lawfully allows omission; preserve sanitized underlying state internally, not denied IDs. |
| Denied | No protected read or release; required source blocks. Never relabel as authorized empty. |
| Dependency unavailable | Missing/failed owner, rule, route, evidence or counter; required dependency blocks; not empty. |
| Stale | Do not consume; discard and return stale or restart under fresh owner decision; no reuse. |
| CONTEXT_TOO_LARGE | Necessary content cannot fit actual route; no truncated gate/required source and no context on failure. |

A tests the distinction and lawful omission rule purely as mechanical input classification; no production authority issuance, callback-based fake reader, or successful context interface. A must not label any data as actually authorized/current. B must verify the actual current task policy (requiredness for each source, prompt, tools, protected content, permission to omit) before any private reads; unknown requiredness blocks rather than assumes optional.

### Source selection, factual integrity and protection (FR-003–007,009,011)

Use §14A.2 ordering as authority rank, never overwrite current facts with lower-rank phrasing. Preserve independent Policy/Consent/Safety gates ahead of content (rank cannot waive them). Preserve Statement/Observation/Fact/Hypothesis, temporal/source version and status including UNKNOWN, CONFLICT, not confirmed; no inference or conflict resolution. Select only lawful current data needed by task; no dedup by text that collapses different facts, distinct references or conflict members. In A, generic internal descriptors express only source class, protection/necessity derived from a declared test case, stable selection identity, deterministic relevance rank and proven duplicates; no payload, new domain fact schema, authority or hard-coded task policy. Stable ties follow declared owner order then stable identity; distinct sources remain distinct unless legitimate exact duplicate relation is established. Missing/conflicting necessity or rank where a safe choice is impossible yields no safe selection; never make protected sources removable. No production ID leakage or public success in A.

B consumes original owner-record identity and version, validity and permitted audience/use. Derived content inherits current source links and applicable allowed/forbidden use; no summary/redaction/embedding as privacy bypass, no stale Memory, no simulation becoming fact. Context Builder does not derive Memory, read all messages, choose knowledge, create professional approval or turn candidate into PUBLISHED. Real source freshness and read authorization independently proven at B.

### Model Route / actual token accounting and trimming (FR-008–009)

After B gate, consume actual 028 public eligible route for the exact task role/capability and version; use its five context fields plus operationalBudget.max_input_tokens and any stricter approved limit. Required output reserve cannot be borrowed. Input ceiling = min(max_context_tokens - reserved_output_tokens, max_input_tokens, applicable stricter approved cap); every memory/rag/recent cap must also hold. Reject invalid/missing/stale/contradictory route or budget. No caller values as authority, default, fallback or locally selected model.

Use the exact selected model revision and actual runtime/provider input serialization (including messages/roles/framing, system/response policy, prompt, tools schema and protocol overhead); require version-bound provider-supported token counter or validated model-compatible local accounting against known actual format and trusted evidence. Agree a verifiable per-source counting/attribution contract accounting for framing and non-additive token boundaries and a whole-input independent recount; arithmetic sum of fragment counts cannot substitute for the actual total. Counter input/version/format must match final bytes and route. Unknown measurement, missing tokenizer, model drift or accounting disagreement cannot produce B success. No character/byte ratio, fixed token guess, unapproved extra provider request, or model call solely to obtain count. If accounting owner is missing, T2905 blocks B2 and full B success, not the admitted B1 control observations; do not design fake counter interface. Count after each removal and final serialization with actual bounded accounting; use finite candidate set, each removal strictly decreases set, no unbounded retries. If overhead alone or protected inputs exceed a cap fail. A may prove next-removal ordering on test descriptors, not numerical model budget compliance.

Trim only removable duplicate/low relevance recent conversation, then low relevance derived Memory, then low relevance RAG chunks, preserving necessary facts and case/scene/policy/safety/consent and all other task requirements. When a component cap alone fails, only removal within that component can fix it; when total fails, respect §14A.4 order, never waive a component cap; preserve protected chunks and exact semantics. No partial truncation that changes meaning or provenance; do not remove required professional basis or a required source's minimum sufficient content. If no legal removal satisfies all constraints, CONTEXT_TOO_LARGE or fresh task-owner-approved reduction. Route version or tighter budget change invalidates previous count and context. No numeric real route values invented in 029.

### Provenance, freshness and privacy (FR-010,012–013)

Produce §14A.5 fields from actual final selected inputs and owner versions only: case_version, context_revision, scene_node_code, purpose, consent_version, policy_version, scene_package_version, memory_ids[], knowledge_ids[], recent_message_ids[], allowed_tools[], model_route_version, prompt_version. context_revision from actual authoritative input revision contract, not random timestamp/hash standing in for absent owner. Include necessary current source identity/version/validity proof and exact task/actor/family/case binding in internal handoff, as required to revalidate. Maintain one-to-one association of actual serialized selected units and provenance identities; only deduplicate identical valid references, never collapse version conflict; no removed, denied or stale reference in success, no leakage of private IDs to unauthorized audience. Empty arrays only represent the actual lawful zero consumed, not missing proof. A tests projection over synthetic selected descriptors only, never claims actual owner versions.

B uses existing owner transaction snapshots for protected local reads and current validity checks before release; if source or scope differs, fail stale. Where multiple transactions or external retrieval are necessary, collect owner versions, check before restricted reads/transfer, after each independently versioned dependency read and at final handoff; don't hold DB transaction over model/provider network. Revalidate exact current identity, authorization/consent/compliance, Safety, Case/Scene/Policy/package, source versions/revocation/validity, task/prompt/tool policy and route/measurement. Missing recheck capability blocks the corresponding observation/source and full B2 handoff; B1 proves only repeat observation of its admitted subset. Concurrency tests use independent transactions and deterministic barriers, including changes after selection before final handoff; no stale payload released. The handoff is scoped and transient, no cache/reuse across requests or retry, no body/log/ledger duplication, no writes, no model or tool execution. Runtime owns actual dispatch-time recheck and persisted ai_run; result-time/command owner checks before result release/application (and retry); post-handoff change invalidates execution basis. Do not claim external transmissions can be recalled. A4003 simulation and private youth participation remain separated from real evidence.

### Data and Migration Impact

N/A — consume existing owner snapshots/RLS; no SQL reader, raw all-family query, RLS relaxation, new table/queue/cron, ledger, migration, data retention or source write in 029. B use normal runtime role, not migrator/BYPASSRLS.

### Authorization / Safety / Compliance Impact

Independent gates as above; no generic CASE or guardian permission. Denial paths have zero forbidden payload access including error, logs, provenance and external calls. Exact source authorization precedes each protected read; scoped source identifiers also protected. No risk classifier or professional decision. 

### API / Contract Impact

N/A public API, generated contracts, clients or ingress. B internal contract shape derives only from actual approved owner seams. No temporary production API, public fixture path or generic callback adapter. No route/response/Scene transitions.

### AI / RAG / Eval Impact

No model/provider invocation by Builder, no route approval or retrieval implementation; real B consumes authorized retrieval results via owner after applicable outbound policy. Actual model accounting and §40 release evidence independent. Same Gold A/B/C and professional review not replaced with fixtures.

### Async / Notification / Side-Effect Impact

N/A notifications, scheduling, retry executor or AI run writes. Pure A; B read-only, scoped, finite per attempt, no context persistence. Repeated build has no business effect; retry uses fresh owner scope. Existing runtime handles later dispatch/result lifecycle.

## Dependencies and Implement Gate

Main `2c0265b36798fd2c99fe606d7fed71f5c078188f` six checks succeeded. #213 (025), #322 (028), #326 (030), #344 (029 A), #352 (027 B) merged; #327 (026) technical proof only. #355 (031 SDK admission) merged. None proves actual professional release, selected production retrieval, task-specific data authorization or Model Route eligibility.

| Dependency | Current contract / missing proof | B1 | B2 / complete B gate |
|---|---|---|---|
| Identity/Authorization/Consent/Compliance | Actual auth, closed action/purpose, RLS ordinary Case scope; no proved AI task-specific authority/descriptor/processing or reusable live task-session binding | Ordinary scoped control observations and actual owner denial only; no task/session/Consent/Compliance clearance | Exact actual actor/family/case/task/purpose/source, current verified session, applicable consent/legal/Compliance and data processing |
| Safety | Persisted guard; precheck requires approved rule evaluation and trusted identity | Persisted ordinary progression refusal only | Actual approved rule/policy/applicable evaluation and task-specific gate |
| Case/Scene/facts/policy | Ordinary Case metadata and assessment binding reader; broader node rows contain refs | Exact ordinary Case/assessment binding and same-scope repeat observation only | Legal task-specific facts, Scene node, Domain Policy, owner versions/source revalidation |
| Family Memory | No lawful 029 task reader/source-link validity proof identified | No reads | Real Memory owner, purpose and inherited source permissions, deletion/revocation/currentness; required source unavailable otherwise |
| Recent Conversation | Terminal message/receipt ingress only; no lawful AI window reader | No reads | Exact source owner, private/minor/data processing scope, bounded dynamic reader/recheck |
| Professional RAG | 016/017 consumption seam; technical 019–027 not release/route choice | No reads/query egress | Formal publication/eligibility, Gold/eval/approved route, outbound approval and legitimate retrieval owner |
| 028 Model Route | #322 public resolver present, empty production mapping | No route dependency, calls or budget assertion | Actual eligible version, applicable task/terms/capability/Eval/pin and actual model-specific accounting |
| Task requiredness/Prompt/Tools/response policy | No actual task-specific full authority contract identified | No task policy/omission decision | Legitimate task owner, necessity/omission, prompt/tools/policy and versions, approved use and actual serialization/counter |
| 030/031 / Runtime | Terminal receipts and partial runtime mechanics; no actual production task-owner binding or dispatch permission | No wiring, no duplicate binding/budget | Actual bounded handoff/recheck; dispatch/result/ai_run and production independently admitted under §40 |
| Governance | Only selection.ts currently admitted; original Spec/Authority and A delivery retained | One EXACT build.ts in same Mode B planning PR; final limited Audit 1/Freeze, qualified Main, Owner merge/post-merge checks and separate explicit B1 authorization | Remaining actual contracts/approvals and separate authorization; build.ts path reuse not B2 scope authorization |

Planning Freeze is planning quality, not delivery or production permission. A technically verified; task provenance deferred. T2905 partitioned: only B1 exact ordinary-control owner contracts and negative space eligible for limited admission; unknown evidence blocks affected sub-operation. B2 retains original actual task/source/route/measurement/handoff gates and full acceptance. No B1 writes before effective Owner-merged Mode B admission, qualified Main checks, limited freeze and explicit Owner B1 authorization. No B2 work/full context until separate real gates and Owner authorization. No production release implied.

## Project Structure

Use existing server AI layout (Technical §3). A delivered. Only B1's build.ts is proposed for production ownership; no broad prefix or future B2 path. B2 may reuse build.ts only after its own real gate/authorization. 

| Group | Proposed exact change paths (after gate only) |
|---|---|
| A | apps/server/api/src/ai/context-builder/selection.ts; tests/ai/context-builder-selection.test.ts; tests/architecture/context-builder-boundary.test.ts; tests/evidence/context-builder-selection.json; .specify/change-bindings/029-context-builder-selection.json |
| B1 | apps/server/api/src/ai/context-builder/build.ts; tests/ai/context-builder.test.ts; tests/integration/context-builder-authority.test.ts; tests/architecture/context-builder-boundary.test.ts (bounded allowlist update only); tests/evidence/context-builder-authority-b1.json; .specify/change-bindings/029-context-builder-authority-b1.json |
| B2 (conditional, no authorization now) | apps/server/api/src/ai/context-builder/build.ts; tests/ai/context-builder.test.ts; tests/integration/context-builder-authority.test.ts; tests/evidence/context-builder-authority.json; .specify/change-bindings/029-context-builder-authority.json |

No package barrel/public index, routes, app.ts, schema, generated contracts, migration, provider, owner, test infrastructure, Authority registry, CI or validator edits. Only B1 production rule proposed: EXACT context-builder-build-029 for build.ts; no writes before limited T2905 gate, Owner-merged admission and explicit B1 authorization. Preserve selection.ts and its selection tests/evidence. Existing architecture test requires only selection.ts; B1 implementation must minimally extend exact directory allowlist to selection.ts and build.ts, preserve all pure selection and no external wiring assertions and add bounded build owner-import/no direct SQL/egress/write/fixture/production caller assertions. No permissive prefix or removed test. B2 may integrate A selection only after its own gate. Separate B1 evidence/binding preserve original full-B VERIFY targets and immutable group evidence; no registration PR. One writer per path, no overlapping B1/B2 writes. Additional production paths require concrete reviewed ownership admission. 

## Verification Plan

Use existing commands and ordinary PG18 runtime role. A evidence inherited; AS-04/09/10/12/13/15/16 A portions mechanics only. B1 tests only admitted ordinary controls, not complete AS/SC; remaining real-owner portions B2. V01–V08 retain all original expected results and evidence; no skip/weakening.

| Requirement | Acceptance / observable verification | Task / command |
|---|---|---|
| FR-001, FR-002 | AS-01, AS-02, AS-03: positive exact owner scope/order; wrong identity/family/case/purpose, missing/withdrawn consent, minor, HOLD/unknown/unavailable; zero forbidden content read or outbound; current versions | T2905–06 V05, real PostgreSQL integration and read/outbound spies on actual seam |
| FR-003, FR-004 | AS-04: preserve source rank, distinct Statement/Observation/Fact/Hypothesis and UNKNOWN/CONFLICT; stale/lower rank cannot replace; versioned current facts | T2902–03 V01, T2906 V05 |
| FR-005 | AS-05: current source link revoked/corrected/deleted or unprovable, no use; optional only if owner allows | T2905–06, T2908 V05/V07, actual Memory owner evidence |
| FR-006 | AS-02, AS-06: private member/extra history denied, bounded actual recent query, not fetch-then-filter | T2905–06 V05, query/reader trace and source-level denial |
| FR-007 | AS-07, AS-08: no unapproved route, draft/retired/inapplicable source or unauthorized query sent; approved exact release and actual selected refs | T2905–06, T2908 V05/V07, actual consumption/Gold/route approval and real owner integration |
| FR-008 | AS-09, AS-11: exact eligible route/budget/count provenance; missing/stale/invalid route or counter blocks, tighter cap invalidates | T2905, T2907 V06, approved model-specific count and actual serialization evidence |
| FR-009 | AS-09, AS-10: finite removal sequence, immutable protected content, all actual source/total ceilings; no feasible protected set => non-success | T2902–03 V02, T2907 V06 |
| FR-010 | AS-08, AS-12: final selected references only, full thirteen fields bound to actual consumed input/current versions, no denied IDs | T2902–03 V03, T2907–08 V06/V07 |
| FR-011 | AS-03, AS-07, AS-10, AS-13, AS-16: distinct state, missing required blocks, authorized empty sufficient only if owner contract says so; no counterfeit success | T2902–03 V01/V02, T2905–08 V05–07 |
| FR-012 | AS-05, AS-11, AS-14: revoke/correct/delete/route change or Safety/Case/Scene/Policy drift during build; no old handoff; runtime recheck contract after handoff | T2905–08 V05–07 |
| FR-013 | AS-02, AS-15, AS-16: no I/O or wiring in A; B read-only, no model/tool/run/command writes, no private errors/log/IDs; repeat and concurrent runs isolated | T2902–04 V04, T2906–09 V05/V07/V08 |

V01 source priority/state/requiredness, UNKNOWN/conflict and no unauthorized equivalence; V02 exact finite removal order, protected/minimum content/no unsafe dedup; V03 selected identity projection after every removal, version conflicts non-success; V04 architecture negative space/no production success or fixture import: bunx vitest run tests/ai/context-builder-selection.test.ts tests/architecture/context-builder-boundary.test.ts.  
V05 actual owner gate/read trace with scoped PG18 RLS, authorized and denied source reads, current Safety and policy, zero forbidden reads/exports; V06 exact model-specific accounting proof, whole-input count, source caps/reserved output, version drift, protected overflow; V07 real two-transaction mutation barriers, provenance correspondence, privacy, runtime handoff/recheck contract; V05–V07: bunx vitest run tests/ai/context-builder.test.ts tests/integration/context-builder-authority.test.ts with actual owner evidence and nonproduction synthetic household fixtures under real authorization (not a synthetic approval). Actual applicable published/approved knowledge/model/terms/Eval evidence is independent; if no real authorized positive task/source case exists, keep B2 and complete B success blocked. B1 uses limited V05/V07 control subcases, not an authorized AI task.  
B1 limited V05/V07: actual scoped control reads, independent committed Case/version/HOLD mutation and re-observation, same-scope owner denial, real auth entry refusal, authorized binding/missing, privacy, zero protected reads/writes/egress. Run bunx vitest run tests/ai/context-builder.test.ts tests/integration/context-builder-authority.test.ts tests/architecture/context-builder-boundary.test.ts tests/ai/context-builder-selection.test.ts; last two preserve A boundary without reimplementing it. Record actual RED/GREEN, ordinary role, read trace/barriers, exact candidate and limitations in tests/evidence/context-builder-authority-b1.json. V08 relevant existing regressions apply, full V08 retained for B2.

V08 existing authorization, consent, Safety, Evidence and retrieval regressions: bunx vitest run tests/integration/authorization-dimensions.test.ts tests/integration/app-runtime-consent-isolation.test.ts tests/integration/consent-revoke.test.ts tests/integration/evidence-scope.test.ts tests/db/safety-concurrency.test.ts tests/ai/dense-retrieval-contract.test.ts; use actual relevant DB environment, inspect all outputs. bun run typecheck; bun run guard:static; node .specify/scripts/validate-governance.mjs; node .specify/scripts/tests/run-governance-tests.mjs; node .specify/scripts/validate-change-governance.mjs under required actual base/diff configuration; required six CI and canonical verify-all evidence at exact implementation head. 

SC-01 = V05/V07 actual zero forbidden payload/read/transfer plus V04. SC-02 = V01/V05/V07 actual currentness and absence semantics. SC-03 = V02/V06 actual route/serialized input accounting. SC-04 = V03/V06/V07 actual consumed provenance and recheck. SC-05 = V04/V05/V07/V08 no extra business effects/authority or fake production. A alone never satisfies all SC or whole Slice. 

## Implementation Ownership and sequence

A T2901–T2904 technical delivery inherited; no repeat or checkmarks. T2905-B1 read-only exact ordinary-control owner/path review -> limited Analyze/Audit 1/Planning Freeze -> Owner-merged EXACT build.ts admission, verified qualified Main and explicit Owner B1 authorization -> T2906-B1 test-first control acquisition -> T2908-B1 repeat observation/negative currentness/privacy (no T2907 dependency) -> T2909-B1 limited regression/evidence/convergence and independent Audit 2/Owner merge. B1 reports only actual subset technical evidence, not full task/SC completion.

T2905-B2 actual task/source/route/accounting/handoff gate -> T2906 remaining owner assembly -> T2907 actual accounting/final projection -> T2908 remaining currentness/privacy -> T2909 full canonical regression/convergence. B2 only after actual required contracts, separate Owner authorization, no concurrent writers. Original acceptance retained. Record exact consumed owner signatures/scope and paths; unknown blocks affected capability. No self-grant or premature provenance; full tasks require actual merged implementation PR/head, changed files, concrete [VERIFY] evidence. Independent Audit 2 and Owner merge after each implementation group. Production approval separate.

## Rollback / Recovery

A no persisted or wired behavior. B no persistence or dispatch: discard context on failure/staleness; actual rollback and retry of downstream runs belongs Runtime. Do not retain old context or promise to recall transmitted inputs.

## Complexity Exceptions

None. Explicit non-goals: no Model Gateway, Agent Framework, duplicate state/consent/safety/compliance, TaskModelRegistry or Family Memory implementation, fourth RAG route/winner, Dialogue Run Ingress, AI Task Runtime, model/tool execution, new DB/API/queue/cache/config platform, or remediation of other slices. No production/data authorization implied.
