# Feature Specification: Slice 28 — TaskModelRegistry Foundation

**Feature Directory**: `specs/028-task-model-registry-foundation`  
**Created**: 2026-12-01  
**Status**: Draft — Specify / Clarify candidate; formal freeze requires recorded governance evidence  
**V1 Phase**: Phase 3 — Professional Knowledge & AI  
**Role boundary**: Plan AI 1 only

> This is a downstream implementation-scoped projection of the approved Xiaoshuyin Authority. It establishes the bounded task-to-model-route contract, not a model choice, provider gateway, production authorization or execution plan. No Plan, Checklist, Tasks, Audit 1, Audit 2, implementation admission or Owner merge is implied.

## Upstream Traceability

Authority snapshot: main `889b244159ab483677c2e46d42da52bd7efa532b` (historical evidence of the specification basis, not a permanent execution baseline). Re-read current Authority and actual main at each subsequent gate.

| Source / Git blob on snapshot | Applicable Authority | Projection |
|---|---|---|
| `Docs/总产品需求.md` — `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` | §§21, 28 (AI 模型不是小树荫真正的地基), 31A | AI is bounded and replaceable; no model, registry, code or AI-generated evidence creates professional/legal approval. |
| `Docs/V1产品需求.md` — `139cbe39153fcc5303b46a9d0f2b77e37a547030` | V1-C20, C21, C24, C25, C27, C28, C37, C39, C41; V1-X01, X11, X14 | Respect existing authorization/purpose, consent, safety, compliance and professional boundaries; truthful failures and costs; no new model authority or fictitious acceptance. |
| `Docs/总体技术架构.md` — `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` | §§8.1–8.3, 9, 11.1–11.5, 17.5 | Explicit lightweight task-role mapping; pinned production models, task-specific Eval, existing SDK/adapters; no gateway or second workflow. |
| `Docs/V1技术设计.md` — `f84ed89710bf040500f520e5b6e82362c2cd5a26` | §§14A.4–14A.5, 15, 19–22, 32.13, 33, 40; Phase 3 | Versioned ModelRoute, budgets, provenance, evaluated model admission and fallback; actual production release evidence is separate. |
| `AGENTS.md`, `.specify/memory/constitution.md`, `.specify/README.md` | Stage 1 and controlled ownership | Spec only; no ownership self-grant or downstream authority change. |

For product semantics use the V1 product Authority; for architecture and runtime contracts use the V1 technical Authority. Long-term documents constrain direction without expanding V1. Unresolved product/architecture semantics require an explicit upstream decision; they cannot be settled by implementation convenience.

## Selection and Current Dependency Boundary

Selection is not inferred from slice numbering or a presumed winner of A/B/C.

| Candidate | Decision and reason |
|---|---|
| Professional Retrieval Runtime | Defer. Formal route consumption and activation must follow authentic comparative evidence and pinned model approval; existing 024–026 own candidate mechanisms and shared admission; 027 owns comparison evidence. Creating another retrieval path or declaring a winner would duplicate ownership or guess results. |
| Context Builder | Defer full implementation. §14A gives a genuine future independent responsibility, but its complete contract consumes route budgets plus current authorized facts, memory, recent conversation and professional context. Do not create placeholder retrieval/memory interfaces. |
| AI Task Runtime | Defer. §15 requires authorized context, versioned route provenance, model execution and current-state validation. Do not combine these responsibilities with a registry or introduce a second state machine. |
| TaskModelRegistry | Select. §19 explicitly requires it; §§14A.4–5, 15 and 21 consume it. The contract for mapping and non-eligibility is determinate even if no production route is currently eligible. |
| Generic Model Gateway / general model evaluation platform | Excluded by §19/§21 and the long-term architecture. A separate genuine Eval responsibility is not part of this feature. |

Observed remote state at the snapshot (must be revalidated before planning and implementation):

- Slice 017: existing knowledge authority and merged consumption seam, #260. Its actual publication/reviewer dependencies are not satisfied by registry metadata.
- Slice 018: reconciled spec blob `1d18fa97a29b3a26d3ff9b0da8dbaf4007649af3` on `plan/018-professional-retrieval-gold-dataset-authority-reconciliation`. No 018 runtime feature on main; no authentic released Gold Dataset established. #268 is separate real-authority intake.
- Slices 019–023: existing PG/vector readiness and capability-specific provider contracts. Main Embedding and Reranker modules are not a task-role registry. In particular 023 records immutable reranker revision as UNKNOWN_NOT_DOCUMENTED; a provider configuration or successful technical invocation is not a pinned production route.
- Slice 024: #274 merged Candidate C foundation. T2410 is a separate same-round interface planning obligation; do not infer its completion or change 024.
- Slice 025: #213 is an open draft; no completed Candidate B integrated evaluation inferred.
- Slice 026: #279 merged integration planning only; #263 independent mechanisms and #282 ownership admission remain open drafts. No Candidate A production or quality pass inferred.
- Slice 027: #272 is an open draft at `5eb45dfe4f982e1be35680b39ebbe9cbede2d3a7`, spec blob `b63646f1ce9e113924a56bcf6b057638a918bcab`. Comparative retrieval evidence only; neither route activation nor TaskModelRegistry is in its scope.
- Main tree contains capability-specific embedding, reranker and dense-retrieval code; no dedicated TaskModelRegistry source directory or Slice 028 feature observed. The finite ownership registry has existing AI capability ownership and no observed 028 production entitlement. No branch matching 028 existed before this work. The actual changed filenames of all 17 observed open PRs were checked; none overlaps this feature's Spec path or a dedicated registry path. Concurrent ownership/Authority admissions remain independent and must be rechecked at later gates.

These are observations, not newly frozen upstream contracts. 017–027 completion is not a prerequisite to define §19. They remain prerequisites to any specific production retrieval route where applicable. Registry design must not depend on speculative future interfaces, and implementation must not invent the approvals needed by a consumer.

## Scope

**Goal and sole responsibility**: one explicit, versioned mapping from a V1 model-task role to a specific eligible model route, with route provenance, capability and budget requirements, and the approved fallback boundary. Registry eligibility is necessary but never sufficient for model invocation or product release.

### In Scope

- The role vocabulary and route metadata required by the approved technical design; version-bound deterministic route resolution for the requested role and intended use.
- Validation of required pinned identity, model capabilities, operational/budget settings, and relevant task-specific Eval and data/region/cost evidence; distinguish non-production candidates from routes eligible for production use.
- Explicit missing, invalid, stale, unavailable or unapproved route outcomes. A legitimate empty production mapping is allowed; absence must not authorize a substitute.
- The existing NONE / APPROVED_MODEL_ONLY fallback contract, evaluated for the same task role and applicable data, capability and business constraints; no automatic provider downgrade or bypass.
- Read-only route metadata and exact route-version provenance consumable by Context Builder and AI Task Runtime; evidence of eligibility or refusal without exposing secrets or family content.
- Deterministic verification using permitted synthetic fixtures; real evidence required before any real production-route claim.

### Out of Scope

- Selecting, comparing, approving, activating or deploying an actual production model or professional retrieval candidate; inventing model IDs, immutable revisions, numeric budgets, costs, thresholds or approval records.
- 017–027 responsibilities, including knowledge/Gold Dataset/review, document or query embedding, reranking, candidate admission, ranking/fusion, retrieval evaluation, RAG winner/route/embedding/reranker activation. The `rag_query` role is a model task role, not authority to choose the professional retrieval pipeline.
- Context assembly, Family Domain Memory, authorization/consent adjudication, Safety decisions, AI Task Runtime, ai_run persistence, domain commands, tool execution, prompt construction, provider invocation, streaming, retries, output/schema validation or release decisions. Those owners retain their contracts.
- New provider adapters, changing existing 020/023/024 APIs or configs, replacing Vercel AI SDK 7, generic gateway, proxy, plugin system, dynamic routing, traffic balancing, automatic model discovery, billing platform, administrative UI or public API.
- New evaluation platform or generating approval evidence; new professional/legal/compliance authority; V2–V5; changes to Authority Docs, other slices, ownership registries, validators or CI in Stage 1.

### Non-Goals

No multi-provider optimization, speculative abstraction, new durable workflow or infrastructure. Do not treat every AI task request name (§15) as a distinct model task role (§19), create new role-to-task semantics, or preassign models. Existing capability-specific technical settings are not production registrations and are not migrated in this Spec.

## User Scenarios & Testing

### User Story 1 — An explicit eligible route for a task role (Priority: P1)

A future authorized consultation application service requests its existing task role. It can obtain only the matching validated and versioned route metadata or a truthful refusal. No business service selects a concrete model ad hoc.

**Upstream IDs**: V1-C24, V1-C27; V1 technical design §§19–21.

**Independent Test**: synthetic approved-route evidence and role metadata resolve deterministically; unknown roles and missing, mismatched or unapproved evidence cannot yield a usable production route.

### User Story 2 — A downstream task receives its actual limits and provenance (Priority: P1)

Context Builder and AI Task Runtime can consume the exact route version and required capabilities/budgets rather than inventing a token allowance or losing provenance. Route identity does not grant access to family information.

**Upstream IDs**: V1-C20, V1-C21, V1-C24, V1-C25, V1-C41; technical design §§14A.4–5, 15, 19, 21.

**Independent Test**: route-version mismatch, invalid limits or stale approval prevent use; a valid fixture returns only the route metadata needed by the downstream owner.

### User Story 3 — Missing route or failed model does not weaken constraints (Priority: P1)

When the requested route is absent or a model fails, a downstream consumer must not silently switch to an unapproved provider or pretend that a task succeeded.

**Upstream IDs**: V1-C24, V1-C25, V1-C27, V1-C28, V1-C39, V1-C41; technical design §§19–20, 32.13, 40.

**Independent Test**: distinguish NONE and APPROVED_MODEL_ONLY; an otherwise valid alternative lacking the applicable task, evidence or processing permissions is ineligible. No network call or domain write is necessary to prove the registry rule.

## Business Semantics and Ownership

| Owner | Contract boundary |
|---|---|
| Domain / Authorization / Consent / Safety / Compliance | Own current business state, purpose, data access, safety constraints and processing/release policy; registry cannot clear or replace them. |
| TaskModelRegistry (028) | Own explicit versioned model-task mapping and metadata eligibility/fallback policy; consumes evidence from its authorized owners; not a new approval ledger. |
| Model Eval and real provider/data approval owners | Own task-specific measurement, actual model/version validation, data terms, region, costs and approved evidence. Registry neither authors nor approves these. |
| Context Builder | Consumes §14A budget and route version; owns authorized context selection, trimming and provenance assembly. |
| AI Task Runtime / Vercel AI SDK 7 | Consume eligible route metadata; execute explicit tasks, handle actual invocation/failures and preserve exact run provenance. Output remains candidate-only; domain validation and release remain external. |
| Professional Retrieval / 017–027 | Own knowledge eligibility, candidate contracts, actual retrieval and comparative evidence; a registry model route never establishes professional/RAG release. |

### Key Invariants

1. Explicit task role, explicit version: no implicit default model, arbitrary caller override, hidden automatic upgrade or silent floating alias on a production route.
2. Route eligibility depends on current applicable approved evidence, not a provider label, fixture boolean, adapter test, credential, code flag, previous success or existence of a candidate.
3. Version identity binds the actual route contract. A mapping change requires corresponding Eval (§19). Changed identity, capabilities, limits, region, evidence or policy must not masquerade as the unchanged route. A stale version does not silently resolve to a new one.
4. Registry supplies metadata only. It does not fetch or process raw family content, transfer it, call a provider, execute a tool, authorize a user, decide high risk or write business truth.
5. If any necessary eligibility evidence or current constraint is unknown, invalid, stale, denied or unavailable, the affected route is not eligible for the intended use. Preserve the truthful distinction; no successful fake result.
6. Fallback never changes the task's required business Gate, scope or permissions; selection does not execute fallback.
7. Production candidate, technical contract fixture, evaluated model, eligible route and production release are distinct statuses of evidence, not interchangeable assertions.

## Requirements

- **FR-001** [UPSTREAM: V1-C24; 总体技术架构 §8.2; V1技术设计 §19] System MUST support explicit task-role-to-versioned-route mapping for the approved role vocabulary: `consultation_high_impact`, `consultation_normal`, `bounded_decision`, `background_extract`, `memory_extract`, `risk_review`, `rag_query`. No obligation to populate them before approval. No new task-role taxonomy, default provider or ad hoc business-code model ID. Unknown or unsupported roles fail closed.
- **FR-002** [UPSTREAM: V1-C27; V1技术设计 §19] Each usable ModelRoute MUST carry the approved contract's `taskRole`, `provider`, `modelId`, `region`, `structuredOutput`, `streaming`, `timeoutMs`, `maxTokens`, `priceVersion`, `evalVersion`, `routeVersion`, `fallbackPolicy`, plus the explicitly required pinned model/version identity. Fields must be valid for their meanings and required capabilities; absence cannot be hidden with fabricated defaults. Representation and storage are Plan decisions.
- **FR-003** [UPSTREAM: V1-C21, V1-C25, V1-C27; V1技术设计 §14A.4] The Model Route contract MUST provide `max_context_tokens`, `reserved_output_tokens`, `memory_budget`, `rag_budget`, `recent_conversation_budget` with coherent finite limits for intended use. Registry validates the declared limits; Context Builder owns budgeting/trimming behavior. No invented numerical production settings or weakening of mandatory gates to fit the budget.
- **FR-004** [UPSTREAM: V1-C24, V1-C27, V1-X11; 总体技术架构 §8.3; V1技术设计 §§19–20,40] A production-eligible route MUST bind a demonstrably pinned actual model/version and applicable task-specific approved Xiaoshuyin Eval; confirm applicable model capabilities (including actual Structured Output / Tool Calling where required), provider data terms, region and cost evidence. A candidate, undocumented revision, floating alias, unknown cost/evidence or generic Eval success cannot stand in for required confirmation. No production registration is required by this Spec.
- **FR-005** [UPSTREAM: V1-C20, V1-C21, V1-C25, V1-C39, V1-C41; V1技术设计 §§19–20,32.13,40] Registry eligibility and fallback MUST respect the applicable approved data processing and purpose restrictions and versioned external AI data policy where Authority requires it. A route cannot make unapproved real family/child data export eligible. External Eval defaults to permitted synthetic, irreversibly de-identified or purpose-approved non-sensitive data. Existing authorization, consent, RLS, safety, compliance and release checks remain mandatory at their owners.
- **FR-006** [UPSTREAM: V1-C27, V1-C28; V1技术设计 §§14A.5,15,19] Resolution MUST identify the exact route version and preserve binding to the requested task and applicable evidence. Mapping changes require corresponding Eval; conflicting/ambiguous mapping, mismatched expected version or stale/invalid evidence cannot yield a usable route. A later consumer must still revalidate current business and policy state as its contract requires.
- **FR-007** [UPSTREAM: V1-C24, V1-C25, V1-C27, V1-C41; V1技术设计 §§19–20,40] Fallback policy MUST be limited to NONE or APPROVED_MODEL_ONLY. NONE permits no fallback. An alternative must be independently approved for the same task, required capabilities, data/terms/region and applicable constraints. No fallback may be inferred from provider availability alone or change a business gate. No provider call is made by the registry.
- **FR-008** [UPSTREAM: V1-C27, V1-X11, V1-X14; V1技术设计 §§15,19–21] Resolution MUST make missing, invalid, denied, stale or unavailable route/evidence a truthful non-success for intended use; an empty eligible mapping is valid. No fabricated result, latency/cost/quality value, secret, prompt, or raw family data in registry evidence. Use safe versioned references sufficient for downstream provenance without changing the ai_run schema.
- **FR-009** [UPSTREAM: V1-C24, V1-C25, V1-C37, V1-X01; V1技术设计 §§13,19–21,40] Registration/resolution MUST NOT approve or activate A/B/C, embedding/reranker production routes or professional content. Such production eligibility must additionally consume the authentic approved retrieval and pinned-version evidence when relevant; until available no corresponding production RAG authorization can be asserted. Preserve existing 020/023 capability contracts.
- **FR-010** [UPSTREAM: V1-C24, V1-C28; 总体技术架构 §8.1–8.3; V1技术设计 §§15,19,21–22] Registry MUST remain a bounded metadata capability; no model invocation, provider SDK replacement, generic gateway, separate workflow, direct domain writes, tool permissions or new approval process. Downstream services remain responsible for business operations, current-state validation and candidate-only outputs.

## Acceptance Scenarios

1. **AS-01 — Explicit route. Given** a recognized role and one complete eligible synthetic route bound to applicable synthetic evidence, **When** metadata resolution requests that role/version, **Then** the matching route metadata and provenance are returned without provider calls. Unknown role does not resolve. **Upstream**: V1-C24; §19. (FR-001/002/006)
2. **AS-02 — Empty/invalid configuration. Given** no eligible route or incomplete/contradictory metadata, **When** production resolution is requested, **Then** no usable route is returned; no default model is selected. **Upstream**: V1-C27; §19. (FR-001/002/008)
3. **AS-03 — Budget. Given** a declared route with valid limits, **When** the context consumer requests its metadata, **Then** the §14A.4 budget contract is available. Missing, nonfinite or incoherent limits cannot produce eligible metadata. Registry does not trim context or redefine safety gates. **Upstream**: V1-C21, V1-C25; §14A.4. (FR-003/010)
4. **AS-04 — Candidate is not approval. Given** a technical invocation, floating alias, unverified immutable revision, unrelated Eval or missing cost/terms/region confirmation, **When** production eligibility is requested, **Then** no eligible production mapping is asserted. **Upstream**: V1-C27, V1-X11; §§19–20,40. (FR-004/008)
5. **AS-05 — Data boundary. Given** a route that lacks currently applicable processing permission for the intended real family/child data, **When** eligibility is requested for that use, **Then** it is not eligible; a registry result cannot grant consent, external transfer or release. **Upstream**: V1-C20, V1-C21, V1-C39, V1-C41; §§19–20,32.13. (FR-005/010)
6. **AS-06 — Version drift. Given** a consumer binds a specific route version, **When** mapping or relevant evidence changes or a conflicting version is supplied, **Then** no silent substitution occurs; a change requires corresponding evaluation, and stale/unavailable evidence is not treated as current. **Upstream**: V1-C27; §§14A.5,15,19. (FR-006/008)
7. **AS-07 — Fallback. Given** NONE or APPROVED_MODEL_ONLY, **When** the primary route is unavailable and fallback eligibility is evaluated, **Then** NONE refuses all substitutes; the other policy permits only a separately eligible alternative satisfying the same task and applicable constraints. No provider request or changed business gate. **Upstream**: V1-C25, V1-C27, V1-C41; §§19–20,40. (FR-005/007/010)
8. **AS-08 — Retrieval isolation. Given** 024 technical C evidence and unfinished 018/025/026/027, **When** model-route metadata is validated, **Then** neither a retrieval winner nor a production embedding/reranker/RAG route is inferred; existing candidate code is untouched. **Upstream**: V1-C24, V1-C37, V1-X01; §§13,19–20,40. (FR-004/009)
9. **AS-09 — No authority/side effects. Given** either successful fixture resolution or any failure, **When** registry verification runs, **Then** no provider invocation, raw family payload, business-state change, safety clearance or new approval occurs; sanitized evidence identifies the applicable versions/outcome only. **Upstream**: V1-C20, V1-C24, V1-C25, V1-C28, V1-X14; §§15,19,21–22. (FR-008/010)

## Edge, Failure, and Unknown States

- Unknown/unsupported task role; missing or conflicting mapping; missing, invalid, ambiguous, floating, changed or unverifiable model version; unavailable Eval/approval/terms/cost evidence; version or purpose mismatch: explicit non-success for the affected intended use.
- Safety/Consent/Authorization/Compliance and Data Rights are independent. UNKNOWN, DECLINED, CONFLICT, revoked or stale authority is never inferred as approval; do not cache an eligibility answer as continuing authorization after an applicable constraint changes.
- An eligible route does not guarantee invocation success. Provider/network failures remain owned by the runtime; no synthetic success or automatic unapproved fallback. No side effect from repeated registry reads or rejection.
- Technical fixture evidence cannot populate real production eligibility. Actual model unavailability, lack of immutable pin or unresolved professional approval is a real blocker to the corresponding production usage, not a reason to lower the requirement.

## Key Entities

- Model task role (§19), ModelRoute (§19), exact model/version identity, route version, context budget (§14A.4), capability and fallback policy.
- Existing task-specific Eval, data/region/cost and processing-policy evidence references; their owners retain authority.
- Consumer provenance references (§14A.5, §15). No new DB entity, registry storage medium, approval state machine or public transport is specified.

## Success Criteria

- **SC-001**: All approved role examples and required ModelRoute/budget fields are represented without adding model choices, invented production defaults or an alternative role taxonomy (AS-01–03).
- **SC-002**: All specified invalid/missing/stale/denied/unavailable and unpinned evidence cases produce explicit non-success for production use; no fixture or candidate can satisfy real evidence (AS-02,04–06,08).
- **SC-003**: NONE and APPROVED_MODEL_ONLY produce only their authorized eligibility outcomes; fallback cannot weaken any applicable business/data gate (AS-07).
- **SC-004**: Exact version/provenance and budget metadata are consumable without requiring new Context Builder/AI Runtime implementations or modifying other capability contracts (AS-01,03,06).
- **SC-005**: No provider execution, raw family payload, domain mutation, professional approval, retrieval winner or release activation attributable to registry work; actual scope and required checks verified (AS-08–09).

## Acceptance Evidence

| Acceptance item | Verification type | Required evidence |
|---|---|---|
| FR-001–003, FR-006 / AS-01–03,06 | Deterministic unit/contract tests | Approved vocabulary and exact route/version/budget contract; missing, duplicate/conflicting, malformed, stale or mismatched route cases; reproducible expected/actual results. |
| FR-004–005, FR-007–009 / AS-04–08 | Deterministic adversarial tests with synthetic fixtures | Candidate versus genuine eligibility separation, role/Eval/model/region/version binding, unpinned/unknown/stale/denied evidence, explicit fallback rejection; fixture truth not production approval; retrieval boundary. |
| FR-008–010 / AS-09 | Static/contract and regression verification | No direct provider invocation, family data, secrets, domain writes or authority mutations; no change to independent owners, existing adapters or business gates. Sanitized provenance and actual changed paths. |
| Actual production route eligibility, when separately requested | Real Eval and release evidence (not this slice's implementation completion) | Exact task/model/version/provider, approved applicable evaluation and real required capability verification; data terms/region/cost, policy and relevant professional/RAG evidence; current independent release authorization. If absent, production route remains blocked. |
| Stage 1 | Spec Governance / Change Governance and remote verification | Actual Spec-only diff, current Authority blob identities, actual path conflict check, exact PR Head/Spec Blob, applicable governance and hosted check outputs. No later-stage artifacts. |
| Subsequent implementation | Repository-required tests and governance | Authorized paths, exact audited head, actual required CI and scoped evidence; audit and merge remain distinct gates. |

## Stage Gates

### A. Specify / Clarify Gate

§19 and the linked Authority determine the registry's responsibility, required route fields and budgets, role semantics, evidence and fallback boundaries without knowing the winning model or retrieval pipeline. Semantic Specify/Clarify is feasible now. Stage 1 formal freeze requires the actual Spec-only PR, exact identities, path and Authority convergence and successful applicable governance verification. No Owner product decision is required on the current bounded semantics. Main Spec Governance run 46621032238 failed during historical task evidence verification with installation API rate-limit 403; this is a repository verification blocker, not approval to waive the gate.

### B. Planning Gate

Requires formal Stage 1 freeze on the exact Spec blob and fresh remote truth/Authority compatibility; resolve actual existing contracts and lawful evidence consumers before designing any production interface. Plan AI 2 owns Plan/Checklist/Tasks, concrete implementation and verification design and Audit 1. It must preserve the existing role/route boundaries, identify exact scope and path admission requirements, and distinguish fixture-only foundation verification from actual production route approval. No wait for 018–027 outcomes merely to plan the registry foundation; no invented upstream contract or placeholder approval source. If planning reveals that a required semantic cannot be traced, stop and obtain explicit upstream clarification rather than expanding this Spec.

### C. Implement Gate

Requires frozen Plan/Checklist/Tasks, Audit 1 PASS, explicit Owner development authorization, exact current main and compatible dependencies, repository-controlled path ownership admitted separately where needed, actual approved implementation inputs/interfaces, and current governance gates. No production source path is granted by this document. Controlled deterministic foundation tests may use synthetic route/evidence fixtures only; a real production registration or use additionally requires actual task-specific Eval, pinned versions, approved data terms/region/cost and all applicable processing, professional/RAG and release gates under §§19–20,40. Those later approvals are not prerequisites to test metadata rejection and resolution with synthetic fixtures, nor are synthetic tests proof of real approval. Audit 2 and Owner merge follow separate stages.

## Assumptions and Open Questions

- The existing §19 model-role examples are the V1 vocabulary for this bounded projection; any new business role semantics require approved upstream justification, not this slice's invention.
- Production model choice, actual route values and numerical budgets, Eval outcomes, authentic approval evidence, concrete implementation paths, storage/representation, API shape, binding details and test commands are not fixed here. Actual evidence absence is an explicit usage blocker, not a Spec ambiguity. Future planning must verify the real consuming contracts; it must not create substitute authority.
- No unresolved product-semantic decision identified within this scope. Stage 1 verification/freeze remains pending actual governance results. The registry's formal definition does not release any model, knowledge content, retrieval route or AI task to production.
