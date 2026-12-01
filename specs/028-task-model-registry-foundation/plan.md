# Implementation Plan: Slice 28 — TaskModelRegistry Foundation

**Feature**: [Frozen Spec](./spec.md) blob `3ee4bf07e6039bc0cd81de1eab03204665860340`  
**Date**: 2026-12-01  
**V1 Phase**: Phase 3 — Professional Knowledge & AI  
**Status**: Plan AI 2 candidate; final freeze requires exact-head Audit 1, governance and CI read-back in PR #285. No implementation authorization.

## Upstream Traceability

Planning main `99f9a508c16a26300f711a1a0c5109697a39ecf4`; Stage 1 head `a2c143bb11187d7a5ffa73e9216f8c41fc2ced39`. [Stage 1 final freeze](https://github.com/pyxm1618/xiaoshuyin/pull/285#issuecomment-7308446568). Re-read actual main at each gate. All four blobs match Stage 1.

| Authority | Git blob | Applicable scope |
|---|---|---|
| Docs/总产品需求.md | 97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29 | §§21,28,31A; bounded replaceable AI, separate external approvals |
| Docs/V1产品需求.md | 139cbe39153fcc5303b46a9d0f2b77e37a547030 | V1-C20,C21,C24,C25,C27,C28,C37,C39,C41; V1-X01,X11,X14 |
| Docs/总体技术架构.md | f2e1589e3f87d1970f5ce342887fc7d3bf95dee4 | §§8.1–8.3,9,11,17.5; roles, pins, eval, no gateway |
| Docs/V1技术设计.md | f84ed89710bf040500f520e5b6e82362c2cd5a26 | §§14A.4–5,15,19–22,32.13,33,37.1,38 Phase 3,40 |

AGENTS.md, .specify/memory/constitution.md, .specify/README.md and formal templates apply; finite ownership, actual task provenance, no self-grant. Neither this Plan nor its implementation can create a second product or approval authority.

## Summary

Small server-local TypeScript metadata module: validate explicit role/route contracts, bind immutable version, mechanically compare required evidence and use constraints, resolve exact active role/version and one explicit fallback. Deterministic offline fixtures prove positive and negative mechanics. Actual production mapping remains empty; no authoritative production model approval/Eval/data/price/retrieval composition has been established. Public production resolution stays fail-closed until separately reviewed real owner-evidence integration. No caller assertion or environment flag can enable it. No DB/API/SDK invocation, new service or approval ledger.

## Technical Baseline

**Runtime / Language**: Node 26.13.0, ESM, TypeScript, Bun 1.4.4.  
**Dependencies**: existing TypeScript guards, immutable copies, native node:crypto for SHA-256, Vitest; no new dependencies. AI SDK 7 remains future model execution owner, not used here.  
**Storage / Migration**: empty immutable checked-in production snapshot, no persistence, migrations or env inputs.  
**Testing / Eval**: deterministic unit/contract and architecture verification; actual task Eval and §40 release independent.  
**Deployment target**: current server AI capability directory; no runtime wiring.

## Constitution Check

- [x] No new product semantics or A/010xx change.
- [x] No V2–V5 scope; no gateway/new service.
- [x] Frozen stack and exclusions respected.
- [x] Deterministic rules, exact binding and explicit non-success.
- [x] Authorization/Consent/RLS/Safety/Compliance and external approval remain independent.
- [x] Version/provenance, unknown/stale/conflict and repeated-read behavior designed.
- [x] Every FR/AS/SC has concrete verification; planning is not development evidence.

## Design

### Existing Contracts Reused

Reuse local ESM AI layout and validation/discriminated-result idiom from `apps/server/api/src/ai/embedding/contracts.ts`, `embedding/config.ts`, `reranker/config.ts`, `reranker/evidence.ts`, and TypeScript AST boundary pattern from `tests/architecture/dense-retrieval-boundary.test.ts`. No changes/import dependencies on these adapters. Actual `apps/server/api/src/compliance/evaluate-compliance.ts` composes authorization/RLS/compliance, not model approval. Actual `services/professional-knowledge-consumption.ts` and `ai/dense-retrieval/admission.ts` own professional consumption; do not replace or repurpose as model evidence.

| Slice | Observed remote dependency scope |
|---|---|
| 017 | Main spec a4603885e5f54365e926a4705262c170a7ee47bd; #260/#273/#271 merged; verified consumption seam, not model approval. Dense admission defaults to unavailable production professional approval/qualification. |
| 018 | Reconciliation branch head 575495386d52f58a690155f103107ae0afa9bd6d, spec 1d18fa97a29b3a26d3ff9b0da8dbaf4007649af3 absent from main; approved reviewer/corpus/Gold prerequisites blocked in spec; #268 intake separate. |
| 019 | Main spec 24667d4d8c4e155dcb98dac4fcd3fb2a1f1ad0ef; PG/vector readiness only. |
| 020 | Main spec 91875286fc99d17fcf756b216aec11b12fced59b; actual embedding config/contract is technical, not task Eval approval. |
| 021 | Main spec 77d1caf4de6fdead3efcdb0cf3e8c594d444efbd; #168 merged technical sparsevec readiness. |
| 022 | Main spec b489bf974032b3bfed678443cda42001ec162f63; #149 merged technical lexical readiness. |
| 023 | Main spec 4354ecac585d3d6c675c629d5304faf9422cf5b1; actual reranker revision null / UNKNOWN_NOT_DOCUMENTED; technical capability and pin evidence distinct. |
| 024 | Main spec 08f5e785a3c8d0b3874103f7091d9f6a933e06dd; #274 merged C technical foundation; #287 same-round interface open. |
| 025 | Main spec 4f8c8d3631403f4138d5d5e62e5b1e5fd24cac35; #213 open, no integrated B inferred. |
| 026 | Main spec 5fc1579fa2ead61602ee2608e463191cb6724b94; #279 planning and #282 ownership merged; #263 independent implementation open, not integrated A. |
| 027 | #272 open draft head 50144d542cf634af7001e419906f04ab5b08d8e1 spec b63646f1ce9e113924a56bcf6b057638a918bcab; comparative evidence, not winner. |

None blocks foundation mechanics. Main tree, relevant code and search did not establish authentic approved model route/Eval/terms/price/policy composition; absence is not a substitute for positive evidence. No speculative upstream DTO, callback, approval provider or placeholder implementation. Future real production admission must identify exact existing owner contract, authentic versioned evidence, separate authorized change and current gates. No automatically enabled feature if other slices merge.

### A. Route contract and version (FR-001, FR-002, FR-003, FR-006)

- Closed union of seven §19 roles: consultation_high_impact, consultation_normal, bounded_decision, background_extract, memory_extract, risk_review, rag_query. Distinct from individual §15 AI Task names; no new role or assignment.
- ModelRoute retains taskRole, provider, modelId, region, structuredOutput, streaming, timeoutMs, maxTokens, priceVersion, evalVersion, routeVersion, fallbackPolicy; adds explicit modelVersionOrRevision (immutable actual provider identity required), toolCalling capability for applicable tasks, context budget and §37.1 operational metadata. Strict booleans, safe integers, nonblank exact identifiers, reject missing/coerced/unknown fields and unsupported roles/policies. Floating alias, arbitrary version string, credentials or technical invocation cannot establish real pin; require independent exact actual-model/version evidence. No real model selection or production values.
- §14A.4 exact fields: max_context_tokens, reserved_output_tokens, memory_budget, rag_budget, recent_conversation_budget. Total and reserve positive safe integers, reserve strictly below total; component ceilings nonnegative safe integers, checked sum ≤ effective input ceiling. Zero optional source cap means none for that source, never disables mandatory Case/Scene/Policy/Safety/Consent/key facts; actual trimming or CONTEXT_TOO_LARGE owned by Context Builder.
- §37.1 requires max_foreground_calls, max_retries, per_call_timeout_ms, chain_deadline_ms, max_input_tokens, max_output_tokens, estimated_cost_limit. Include declared metadata only. Technical representation: timeoutMs equals per_call_timeout_ms; maxTokens is per-call output cap and equals max_output_tokens. Positive safe input/output/time bounds; timeout ≤ deadline; output ≤ reserve; input ≤ total minus reserve; component sum ≤ input; nonnegative integer foreground/retry caps respecting applicable §37.1 ordinary (2), high-impact (3), at most one foreground chain retry; background job policy separate. Do not allocate chain budgets or invent task classifications. Explicit finite nonnegative cost cap with currency/unit and priceVersion, unknown never 0, explicit zero only with authentic evidence. No numeric production values; actual enforcement and pilot_budget_version remain separate runtime/release duties. 
- Route includes safe immutable reference IDs/versions for required task Eval, actual pin/capabilities, terms, region, price/cost, applicable purpose/data policy and relevant retrieval evidence; explicit alternative-version references. References are not approvals. No payload, secrets, URL endpoints, prompts or family identifiers. Strict fixed keys; no raw malformed values echoed.
- Content-address routeVersion: `sha256:<lowercase hex>` over fixed ordered canonical primitive tuple including schema discriminator, all normalized route fields except routeVersion, all declared evidence/constraint identity versions and fallback refs. Stable ordered encoding, unique sorted unordered ref sets, reject invalid fields before hashing. Compute independent expected digest in tests. Evidence reference identities selected before hashing; evidence separately binds computed version, avoids circular digest. Any change to model/pin/capability/limits/region/Eval/price/policy/fallback changes version; corresponding Eval required. No mutable alias or silent substitution. Authentic owner must guarantee immutable evidence content per reference; changed content under same identity is invalid, not self-resealed. Hash binding does not prove approval.

### B. Eligibility, trust and exact resolution (FR-004, FR-005, FR-006, FR-008, FR-009)

Two boundaries, no caller-selectable test/production mode:
1. Internal deterministic mechanics compare candidate metadata, exact requested role/version, bounded intended-use descriptors (purpose/data class, required capabilities, permitted regions, policy versions, field identifiers, chain constraints), and normalized comparison facts. These are local mechanical comparison inputs, not an upstream DTO or approval authority. Validate each required reference's exact identity/version, route/role/provider/model/revision/region, task-specific Xiaoshuyin Eval, measured capabilities (Structured Output / Tool Calling where required), terms/price/cost, purpose/data class/minimal fields, approved external_ai_data_policy_version where applicable, and relevant retrieval evidence. Current applicable status and exact scope required; denied/revoked/conflict/unknown/unavailable/expired/mismatch refuse. Deterministic clock only in internal testable mechanics; validFrom inclusive, validUntil exclusive, no invented expiry; no-expiry evidence needs authoritative current-validity check in future real composition. A matching reference or boolean alone never proves approval. Internal MATCH means **mechanical agreement only**, not production eligibility.
2. Public production `resolveTaskModelRoute` and `resolveTaskModelFallback` accept role, required exact expected version and bounded intended-use descriptors; fallback adds explicit alternate version. No arbitrary raw config, clock, evidence, approved=true, mode flag, provider override or injected approval source. Unexported immutable empty production snapshot. Current public functions return only non-success; no constructor or mutation/population route, no environment/config loader, no internal MATCH-to-ELIGIBLE conversion in this slice. Production result type reserves ELIGIBLE metadata for separately admitted real composition but never emits it now. Even if a candidate were inserted, missing authentic evidence integration cannot become success. Test-only fixtures import internal comparison directly, marked SYNTHETIC; no production imports of tests or synthetic approval factories. Actual real proof cannot be simulated. Future lawful integration is a separate reviewed change; no placeholder API invented.
3. One explicit active primary per role, alternative versions indexed separately for same role and explicitly bound by primary. Exact case-sensitive version mandatory; unknown role, empty/missing, invalid, duplicate/conflicting mappings (even identical duplicates), version mismatch, tuple drift, invalid or stale evidence all explicit non-success. Never choose first, latest, another role or default. Validate applicable mapping before use; no mutation, no stale eligibility cache. Return immutable normalized metadata only on internal match; public refusal safe fixed reason and validated references only. Stable categories INVALID_REQUEST, UNKNOWN_ROLE, ROUTE_MISSING, ROUTE_CONFLICT, ROUTE_INVALID, VERSION_MISMATCH, EVIDENCE_MISSING, EVIDENCE_INVALID, EVIDENCE_STALE, EVIDENCE_DENIED, EVIDENCE_UNAVAILABLE, CONSTRAINT_MISMATCH, FALLBACK_FORBIDDEN. Precedence request→role→lookup→version/metadata→evidence→constraints. No secret/raw payload in diagnostic.
4. §32.13 external Eval defaults permitted synthetic, irreversibly de-identified or purpose-approved non-sensitive data. Real family/child external transfer additionally requires authentic approved versioned policy with provider, purpose, allowed_fields, region, training_use, retention, zero_data_retention, subprocessors, deletion_capability, dpa_evidence, approved_at/by as Authority requires. Registry only compares safe references/scope, never receives real family content, decides consent/Safety or authorizes export. Actual authorization/Consent/RLS/Safety/Compliance/PIPIA/release and current-state validation remain mandatory at owners. RAG additionally requires authentic common Gold comparison, approved rag_route_version and pinned embedding/rerank evidence where applicable (§13/20/40); rag_query role cannot choose A/B/C, technical C/A/B or adapter success cannot substitute. No production eligibility if absent.

### C. Fallback (FR-005, FR-006, FR-007, FR-010)

NONE refuses every alternative. APPROVED_MODEL_ONLY evaluates one explicitly requested, declared alternate routeVersion. Exact primary role/version and policy/alternative binding must be established; absent/invalid/ambiguous primary, drift or unverified policy refuse. Runtime owns failure/availability detection; registry does not call or retry. Independently compare alternate's own current applicable evidence and exact pin, same role, capabilities, data/purpose/terms/region, policy and chain constraints. Never weaken business Gate or enlarge budget; tighter alternate budget requires downstream rebuild/revalidation. Reject undeclared/self/cross-role, missing/invalid/stale/denied alternate and chained fallback. Internal synthetic match returns exact alternate metadata/version, not primary relabeled. Production fallback currently always non-success. No inference of approval from availability.

### D. Downstream metadata and boundaries (FR-003, FR-006, FR-008, FR-010)

Public module exports only role/route/budget/result types and read-only production resolution functions. Future genuine success carries exact routeVersion, provider/model/pin, region, capability, timeout, budget, priceVersion/evalVersion, fallback and safe refs (§14A.4–5, §15 model_route_version). Internal synthetic metadata tested for consumer shape; no real consumer implemented. Current-state checks, Context Builder, AI Task Runtime/AI SDK, prompt/tools, ai_run persistence, output validation, release and Domain Command belong to other owners. Necessary eligibility is not sufficient authorization.

### Data and Migration Impact
N/A; no tables, migrations, RLS, writes, data ingestion or secrets.

### Authorization / Safety / Compliance Impact
No family data, authorization decisions or gate mutation; absent real data policy denies intended production use. No professional approval, release or safety clearance.

### API / Contract Impact
Internal TypeScript only; no OpenAPI/client/shared domain changes. No provider, SDK, DB, services, route or app imports/wiring; preserve existing adapters.

### AI / RAG / Eval Impact
Deterministic synthetic mechanics only; actual task Eval/pin/capability/terms/region/price/policy/relevant RAG and §40 release blocked pending real inputs. No model calls or remote Eval.

### Async / Notification / Side-Effect Impact
N/A; synchronous pure reads, no I/O, retries or business writes.

## Project Structure

Proposed exact production paths (absent on Main; no matching finite ownership rule):
- apps/server/api/src/ai/task-model-registry/contracts.ts — strict metadata types, normalization and version binding.
- apps/server/api/src/ai/task-model-registry/resolve.ts — internal deterministic lookup/evidence/fallback; no production approval factory.
- apps/server/api/src/ai/task-model-registry/index.ts — narrow consumer types and empty noninjectable production resolution boundary.

Proposed tests/evidence and implementation manifest:
- tests/ai/task-model-registry.test.ts — mechanics, consumer shape, synthetic/production separation.
- tests/architecture/task-model-registry-boundary.test.ts — AST imports/exports and no wiring or I/O.
- tests/evidence/task-model-registry-foundation.json — actual future sanitized verification/run evidence, not approval source.
- .specify/change-bindings/028-task-model-registry-foundation.json — future schemaVersion 2 FEATURE_IMPLEMENTATION exact three production paths, no self-grant.

Separate reviewed Owner-merged ownership admission for those three EXACT production paths required before implementation, not broad prefix. Tests are fixed-exempt under current change validator, not production ownership grants. At snapshot 21 other open PR actual file sets checked, no direct overlap on proposed paths; #288 independent registry change, #286 workflow change, #287 024 seam. Recheck actual effects and open PR path sets at gate. No Docs/CI/registry/validators/other slices/packages/app changes. New path requires bounded review and prior admission.

## Verification Plan

Node 26.13.0 / Bun 1.4.4; bun install --frozen-lockfile. Target suites no DB/network/provider/credentials; actual zero skipped target cases. Existing hosted canonical regression unchanged.

| V | Requirements / scenarios / success criteria | Exact command/evidence and expected result |
|---|---|---|
| V01 | FR-001, FR-002, FR-003, FR-006; AS-01, AS-02, AS-03, AS-06; SC-001, SC-002, SC-004 | bunx vitest run tests/ai/task-model-registry.test.ts — seven roles, valid fixture shape, empty/unknown/missing/conflict, malformed budgets incl overflow/NaN/fraction/missing/zero, independent digest oracle and changed field/version mismatch. |
| V02 | FR-004, FR-005, FR-006, FR-008, FR-009; AS-04, AS-05, AS-06, AS-08; SC-002, SC-004, SC-005 | same test file — wrong/missing model pin/Eval/task/region/capability/terms/price/purpose/fields/policy; stale/denied/revoked/unavailable evidence, real export blocked; technical RAG not approval. |
| V03 | FR-005, FR-006, FR-007, FR-010; AS-07; SC-003 | same test file — NONE, same-role independently matched explicit alternate; deny undeclared/self/wrong-role/invalid/stale/constraint mismatch, no chained call or weaker gates. |
| V04 | FR-001, FR-003, FR-004, FR-008, FR-009, FR-010; AS-01, AS-02, AS-03, AS-08, AS-09; SC-001, SC-002, SC-004, SC-005 | bunx vitest run tests/ai/task-model-registry.test.ts tests/architecture/task-model-registry-boundary.test.ts — public empty, no injection/cast/extra input/env/test flag bypass, safe refs/immutable results and repeated reads, internal fixture only, AST no provider/SDK/DB/domain writes/fixture imports/wiring. |
| V05 | FR-001–010; AS-01–09; SC-001–005 | bun run typecheck; bun run guard:static; bunx vitest run tests/ai/embedding-provider-contract.test.ts tests/ai/reranker-provider-contract.test.ts tests/ai/dense-retrieval-contract.test.ts tests/architecture/dense-retrieval-boundary.test.ts — unchanged existing contracts. |
| V06 | all | node .specify/scripts/validate-governance.mjs; node .specify/scripts/validate-change-governance.mjs --base <actual-main> --head HEAD; exact candidate six required hosted checks Static Checks, Unit Tests, Contract, DB Migration, Integration Tests (canonical verify-all), Spec Governance. Inspect actual canonical test execution evidence and separately exact-head target outputs if needed; not generic green. |
| V07 | FR-004, FR-005, FR-007, FR-009; §20/32.13/37/40 | Future real owner-approved task Eval, actual provider pin/capability/terms/region/price/policy, applicable Gold/pinned retrieval, release. BLOCKED/NOT VERIFIED for production; not foundation completion duty. |

## Implement Gate and evidence

Planning freeze requires exact four artifact blobs, current Main/head, actual scope, Audit 1, governance and all six checks, no unresolved threads. Implementation separately requires explicit Owner development authorization, separate prior Owner-merged exact ownership, compatible current Main and actual governance, no unresolved dependency conflict; T2801 pre-write gate. No authentic production evidence necessary for isolated deterministic mechanics; no production activation. Test-first, no weakening tests. All tasks remain unchecked through planning and unmerged implementation. Record actual implementation PR/head, real changed paths, exact VERIFY/REQ contracts, actual outputs and sanitized evidence in implementation delta; no fabricated approval. After independent exact-head Audit 2 and Owner merge, separate governed task-evidence closeout with actual merged PR/head and applicable task-provenance schema/admission; not generic CI or planning evidence. Audit 2 checks scope, negative boundaries, actual tests, governance, blockers and exact head; Owner merge separate.

## Rollback / Recovery
No schema/data/release changes. Revert isolated implementation/binding via normal review; no runtime consumer wiring. Missing route stays unavailable; never fallback unapproved.

## Complexity Exceptions
None.
