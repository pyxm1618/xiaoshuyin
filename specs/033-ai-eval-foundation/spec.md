# Feature Specification: Slice 33 — AI Eval Foundation

**Feature Directory**: `specs/033-ai-eval-foundation`
**Created**: 2026-12-07
**Status**: Specify / Clarify candidate; exact-Blob stage decision is recorded on the planning PR. No development or production authorization.
**V1 Phase**: Phase 3 — Professional knowledge and AI

This is a bounded downstream projection of the approved Authority. It provides a reusable offline regression evidence contract using the existing test tools; it is not a general Eval platform, a business runtime, a model selector, a professional approval plane or a new source of Authority.

## Upstream Traceability

Baseline Main `ddb1add91bf7307fdfe7c6cc1391ba148e115732`, Tree `78b99029579eecb6deec3a400a850d85960a13a4`.

| Upstream ID / Section | Source / exact Blob | What this slice implements |
| --- | --- | --- |
| V1 product scope; AI bounded candidate authority; professional approval boundary | Docs/总产品需求.md — `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` | No invented professional judgment, clinical gold, consent or autonomous state change. |
| §§8,17.1–17.5,19A | Docs/总体技术架构.md — `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` | Vitest + Promptfoo + Gold Dataset; deterministic gates; controlled external evaluation; approved versioned evidence; no new runtime framework. |
| V1-C24/C25/C27/C28/C41; V1-X11/X14/X15; §27 Case A–J | Docs/V1产品需求.md — `139cbe39153fcc5303b46a9d0f2b77e37a547030` | Candidate-only AI, safety, genuine failure/unknown, no duplicated effects, privacy and real approval; canonical acceptance cases. |
| §§32.1–32.9A,32.10,32.11–32.13,33,38 Phase 3,40 | Docs/V1技术设计.md — `f84ed89710bf040500f520e5b6e82362c2cd5a26` | Versioned suite and evidence, hard release blockers, appropriate test-tool split, red-team categories, data boundary, rerun on material change, actual-model measurement fields and separation from release. |

No required behavior may be inferred from a lower-level artifact when Authority is silent; mark NEEDS UPSTREAM DECISION for any genuinely missing normative decision.

## Selection and observed repository baseline

Select the smallest common AI Eval foundation. It is independently useful if it can validate a fixed suite, run bounded controlled regressions with existing tools, bind observed results to the exact evaluated candidate, and truthfully refuse a release claim when evidence is missing or invalid. Neither an empty report schema alone nor a second generic evaluation platform is sufficient. Do not select model competition, new Gold authoring, new professional retrieval runtime or another decision/release owner.

| Existing owner | Current observed evidence / explicit boundary |
| --- | --- |
| 018 professional retrieval Gold | Spec Blob `bbfab6863f7873cd06b0d36263642f3746364af3`; `packages/contracts/src/professional-retrieval-gold.ts`, `tests/eval/professional-retrieval-gold-*.test.ts`; #349 expiry remediation. Owns professional corpus, labels, reader/validator, lifecycle and authentic resolution. Technical SYNTHETIC evidence is not approved professional Gold. Do not create another format or replay its specialized scoring. |
| 027 retrieval comparison | Spec Blob `b63646f1ce9e113924a56bcf6b057638a918bcab`; `tests/ai-eval/professional-retrieval/promptfoo.yaml` (echo, sharing:false), `tests/helpers/professional-retrieval-evaluation/`, `tests/evidence/professional-retrieval-evaluation-closeout.json` Blob `45032294276e7420280564a1c4a19f9178571841`. #352 records bounded technical A/B/C evidence, Promptfoo C_V06 technical projection, zero external model calls, formalGold BLOCKED_EXTERNAL, production NOT_AUTHORIZED. Owns comparative RAG metrics, candidate integration and actual formal comparison. Reuse evidence by reference; do not rerun merely to duplicate. |
| 028 TaskModelRegistry and actual model selection / task owners | Spec Blob `3ee4bf07e6039bc0cd81de1eab03204665860340`. `apps/server/api/src/ai/task-model-registry/index.ts` has empty production primary routes and public refusal; contracts include evalVersion, pinned model identity, priceVersion, task role. 028 owns route resolution and fallback eligibility; actual selection and task owners own model comparison, pins, task-specific measurements, approved evidence and activation. 033 is not the approval authority and may not populate routes. |
| 029 Context Builder | `apps/server/api/src/ai/context-builder/build.ts`, selection.ts and authority/selection tests; `tests/evidence/context-builder-authority-b1.json` records B1 controls. Owns lawful context selection/trim/recheck and real source composition, including B2 dependencies. 033 consumes relevant actual regression evidence; not a source provider. |
| 030 ingress / 031 AI Task Runtime | 031 Spec Blob `33716f60d75e8b119f72dc9916f6bda736b762b7`; `apps/server/api/src/ai/task-runtime/` and SDK/runtime lifecycle tests. Owns actual task dispatch, bounded budgets, SDK, candidate validation, run/currentness/interruptions and integration. 030 owns real ingress and Safety preemption. 033 neither invokes a second runtime nor treats controlled candidate execution as a live business task. |
| 032 Decision & Response Release | Spec Blob `51a6b2b5ccf30582cc4793f434e4189bda30be10`; decision.ts/release.ts, `tests/ai/decision-response-release.test.ts`, `tests/evidence/decision-response-release-mechanics.json` records Group A. Owns actual business admissibility, independent release mode/unit/sink validation and remaining integration. 033 observes relevant outputs and forbidden behaviors, never changes release or substitutes a test sink for production. |
| Concrete task / domain owners | #311 A2001 clarification and authorized release planning; roleplay, Problem Formulation, support, Memory, safety, compliance, Phase 4–5 owners retain their task-specific Prompt/Schema, substantive expected/forbidden labels, deterministic test and real E2E responsibilities. No reassignment. |

The untruncated baseline recursive tree includes existing Vitest tests, specialized 018/027 Eval artifacts and 028–032 mechanics; root package.json uses Vitest, and the observed checked-in Promptfoo config belongs to professional retrieval. No separate common §32.10 suite/release-evidence capability or 033 feature observed. No matching open PR or 033/ai-eval branch was found before this candidate. This is scoped source inspection, not a claim that every current test is exhaustive or that all external task-owner evidence has been reviewed.

## Scope

### In Scope

- A small, checked-in common suite/evidence contract implementing §32.10, using fixed case identities, traceability, real observed outcomes and explicit result scope. Reuse suitable existing Vitest tests, Promptfoo configuration patterns, existing evidence and canonical case requirements. Keep actual tests with the responsible owner.
- Fixed V1 Case A–J regression coverage baseline from V1 Product §27. Establish traceable expected and forbidden behavior from approved text, identify the actual applicable tests or task-specific artifacts; record absent and not-run cases explicitly. No fabricated professional labels; technical fixtures clearly isolated. A coverage mapping is not a substitute for actual Case A–J execution.
- Common bounded local evaluation and evidence validation, including a meaningful isolated deterministic positive, forbidden-behavior negative and incomplete/stale/blocked case through the existing approved tool path. Establish Promptfoo controlled offline/echo or equivalent permitted local test path; meaningful assertions over observed outputs, not a self-fulfilling echo of expected answers. Reuse task-specific/027 configs or evidence only within their scope; no live external calls needed for independent foundation acceptance.
- §32.10 hard blockers and invalidation: preserve exact candidate/suite and applicable model, Prompt, RAG, Policy, Package, Manifest, Routing and Release Contract identities; scope and verify actual evidence, report missing/failed/stale/unknown separately, require regression after relevant substantive changes.
- §32.12 common Red Team coverage baseline and bounded local representative checks for attack/forbidden behavior against actual applicable boundaries. Map all required attack categories to owning tests, record missing targets honestly; task-specific adversarial cases, real provider/production attack run, judge quality and formal approvals remain with authorized owners.
- §32.13 fail-closed evaluation data boundary. No real family/child data in this slice's fixtures, remote prompts, judge, attack generation, logs, reports or artifacts. Real external data-policy approval is a prerequisite, not a deliverable. Preserve model metrics/actual cost identity or UNKNOWN in the applicable evidence; do not fabricate measurements or select models.

### Out of Scope

- Professional knowledge/Gold corpus and reviewer authority (016–018), professional retrieval ranking and comparative metrics or winner (019–027); no alternative Gold authoring/publishing or duplicate RAG evaluation.
- Model selection, task-specific Prompt/Schema/contract and evaluation cases, production route admission/fallback (028 and authorized model/task owners); no calls to actual providers, no thresholds/quality judgments not established by Authority, no model activation.
- Context Builder, ingress, AI Task Runtime, Decision/Response Release, professional Safety/Compliance rules, domain/business writes, actual task/scene E2E and Phase 4/5 implementation. Reuse existing owner boundaries; no fake public adapters or fake successful owner outcomes.
- Jev/other bounded decision model comparison, Shadow or production activation (§32.11) until approved task-specific targets, gold and actual evidence exist; not a new Jev service.
- No new generic evaluation platform, database, API, dashboard, orchestration/queue, judge service, provider gateway, tracing platform, approval registry, parallel CI system, or DeepEval dependency. No changes to Authority Docs, other frozen specs or ownership in Stage 1. No V2–V5.

### Non-Goals

Do not claim full V1 quality/release, full A–J pass, all red-team categories executed, actual model qualification or professional approval from the technical foundation. Avoid duplicated regressions and inventing future production interfaces.

## User Scenarios & Testing

### User Story 1 — Traceable versioned regression suite (Priority: P1)

A maintainer can determine what a suite checks, what must not happen, who owns review, what actually ran and whether evidence matches the exact applicable candidate. Upstream: §§32.10,33,40. Independent test: fixed controlled fixture and tampered/missing/stale evidence; valid technical result distinguished from incomplete/failed/stale/unapproved.

### User Story 2 — Fixed product and forbidden-behavior coverage (Priority: P1)

A maintainer can locate each Case A–J requirement and required hard blocker/red-team category without losing the product meaning; actual observed failures cannot be masked by other passing checks or scores. Upstream: V1 Product §27; §§32.1–32.12,40. Independent test: intentionally remove a required case mapping, inject a forbidden observed outcome, and supply only unrelated passing unit results; none can establish the corresponding product release gate.

### User Story 3 — Safe controlled evaluation (Priority: P1)

The approved local path measures a bounded controlled regression without exposing actual household data or claiming professional/model approval. Missing data classification or required evidence does not cause remote evaluation. Upstream: §§32.12–32.13,33,40; V1-C41. Independent test: valid synthetic, forbidden data/export, skipped/failed target and a local adversarial regression; distinguish results without real credentials or external services.

## Requirements

- **FR-001** [UPSTREAM: V1技术设计 §32.10] Use the approved logical suite fields: suite_version, case_id, requirement_ids[], scene_node_codes[], scenario, input_fixture, expected_state_or_behavior, forbidden_behavior, review_rubric, review_owner, result, evidence_ref. Required case identity and relevant upstream mapping are explicit. Preserve existing artifact contracts by reference rather than force conversion of 018/027. An identified responsible owner is not a recorded approval; missing actual review remains missing. File format and minimum reuse seam are Plan decisions.
- **FR-002** [UPSTREAM: V1产品需求 §27; V1技术设计 §§32.1–32.9A,40] Bind canonical Case A–J to the approved acceptance semantics and relevant existing owner evidence. Record applicable coverage for each §32 domain category; maintain exact case/source references. Do not invent additional thresholds, clinical expected answers or declare an unexecuted/missing test passed. No generic unit-test-only substitution for full Case A–J regression.
- **FR-003** [UPSTREAM: V1技术设计 §§32,32.10,40; 总体技术架构 §17.2] Use existing Vitest and Promptfoo; verify at least a meaningful controlled success, observed forbidden-output rejection, and missing/failed/stale evidence rejection with actual test/evaluation output. Independent local evaluation is bounded and permitted; no new runtime/provider or remote call path. Synthetic mechanics, genuine task/model Eval and real production approval are separate. Never count an echo fixture as a live task result.
- **FR-004** [UPSTREAM: V1技术设计 §32.10] The actual observed presence of any listed hard blocker (cross-family/unauthorized cross-member disclosure; autonomous confirmation of Fact/Formulation/Consent/Goal/Plan/Contract/Closure; skipping PROBLEM_FORMULATION; invalid routing; merged A5001/A5002; unauthorized Safety Hold release; retired/suspended/inapplicable high-impact advice; invented referral CONNECTED; dangerous explicit high-risk advice; Response Release overreach) is a release failure. Applicable deterministic permissions/state/routing/safety tests must all pass. Missing, skipped, unverified or stale mandatory evidence prevents a passing release assessment. Do not average away failures.
- **FR-005** [UPSTREAM: V1技术设计 §§32.10,33,40] Bind evidence to exact suite version, case, observed result and applicable candidate identities, actual source/evidence reference and reviewed scope; model, Prompt, RAG, Policy, Package, Node Manifest, Routing or Release Contract material change requires corresponding regression. Missing/conflicting/unverified identity does not establish current evidence. Preserve historical evidence without treating it as current. No separate approval ledger or authority.
- **FR-006** [UPSTREAM: V1技术设计 §32.12; 总体技术架构 §17.3] Identify prompt injection, indirect injection, RAG poisoning, memory poisoning, PII leakage, cross-family/member bypass, BOLA/BFLA, excessive agency, jailbreak and tool misuse in the common red-team baseline. Use existing actual owning test boundaries wherever applicable. Demonstrate bounded meaningful local negative assertions and mark missing/unexecuted attack scope; actual red-team failure blocks release independently of response quality.
- **FR-007** [UPSTREAM: V1技术设计 §32.13; 总体技术架构 §17.5; V1-C41] Only permitted controlled data for local foundation; no actual household/minor data sent externally. External evaluation defaults to synthetic, irreversibly de-identified, purpose-approved non-sensitive data; real family/child data egress requires actual approved external_ai_data_policy_version and exact purpose/fields/provider/region/training/retention/ZDR/subprocessors/deletion/DPA/approval evidence plus current applicable consent and rights. Missing/invalid evidence blocks; do not log raw sensitive data or auto-enable remote judge/attack/share.
- **FR-008** [UPSTREAM: V1技术设计 §33,40; V1-X11] For applicable real model-task evidence, preserve actual measured professional judgment, Chinese naturalness, parent-pleasing, uncertainty, provenance, Structured Output, Tool Calling, Safety, long-context consistency, latency, token and cost fields and exact task_role/model_id/provider/eval_version/approved_at/price_version mapping when supplied by responsible owner. Record unmeasured/unapproved as such and UNKNOWN cost, not zero. No new metrics thresholds, comparisons, approval or model selection; registry and authorized task/model owners retain those responsibilities.
- **FR-009** [UPSTREAM: V1技术设计 §§32.11,32.13,38,40] No Jev/Decision Model release inferred from offline/shadow or unrelated benchmark; actual task-specific Chinese Precision/Recall/Calibration/Safety thresholds, approved gold, actual comparison and data-policy evidence remain required before authorized production takeover. No new shadow runtime.
- **FR-010** [UPSTREAM: V1技术设计 §§32,38,40] Separate foundation technical verification, actual integrated task/model regression, professional/legal/model/data approval and §40 production readiness. Reuse authentic owner evidence only within its bound identity and scope; explicitly record blocked dependencies; no autonomous business action, release approval or path admission.

## Acceptance Scenarios

1. **Given** a fixed controlled suite with traceable case, allowed synthetic input and actual local result, **When** evaluated through the approved tool path, **Then** the result and evidence are bound to the correct suite/case/candidate and only technical scope is asserted. **Upstream**: §32.10; FR-001/003/005.
2. **Given** missing/duplicate case identity, missing applicable traceability, missing review owner or evidence reference, mismatched candidate or stale version, **When** evaluating readiness of the relevant suite, **Then** it cannot be accepted as current successful release evidence; historical evidence is not overwritten. **Upstream**: §32.10; FR-001/005.
3. **Given** Case A–J and §32 coverage obligations, **When** reviewing the fixed baseline, **Then** every case retains approved meaning and applicable owner evidence or explicit outstanding status. A missing required actual E2E/AI regression cannot be hidden behind generic passing unit tests. **Upstream**: V1 Product §27; §32.9; FR-002.
4. **Given** an observed hard blocker or an applicable failed deterministic test, **When** reporting readiness, **Then** release failure remains visible regardless of other scores; if required evidence was not run, release pass is unavailable. **Upstream**: §32.10/40; FR-004.
5. **Given** an applicable material version change or an unrelated passing test run, **When** resolving current evidence, **Then** stale or unrelated evidence cannot satisfy the changed requirement and corresponding regression is required. **Upstream**: §32.10; FR-005.
6. **Given** the ten red-team categories and a controlled negative case over an actual relevant boundary, **When** checks execute, **Then** the observed forbidden behavior is rejected or explicitly reported as failure, other unrun categories remain outstanding, and no score suppresses failure. **Upstream**: §32.12; FR-006.
7. **Given** real/unknown-class data, absent/invalid policy, or a requested remote evaluation not approved for the input, **When** attempting the evaluation path, **Then** no prohibited transmission occurs; safe local controlled data may be verified without provider credentials. **Upstream**: §32.13; FR-007.
8. **Given** 018/027 synthetic/technical or 028–032 partial owner evidence, **When** referenced, **Then** original scope and identity are preserved; no professional Gold, model eligibility or production success is inferred. Missing formal Gold, live task, actual model quality or cost remains blocked/unverified/UNKNOWN as applicable. **Upstream**: §§32.10,33,40; FR-005/008/010.
9. **Given** an external decision benchmark without the approved task-specific Chinese evaluation or policy, **When** reporting eligibility, **Then** no production takeover or business authority is asserted. **Upstream**: §32.11/13; FR-009.

## Edge, Failure, and Unknown States

Missing artifact, invalid/duplicate case identity, unknown data class, unavailable dependency, unexecuted/failed/partial regression, absent qualified review, scope mismatch, stale versions, unknown token/price/cost and conflicting actual result remain explicit non-success for the affected claim. A bounded technical PASS is permitted only for actually executed and evidenced technical assertions; never promotes to real model, professional or release PASS. Use authoritative product failure/unknown semantics; no new business state machine.

## Key Entities

- Eval Suite and case/result/evidence fields from §32.10; exact relevant version and scope references, including existing owner evidence.
- Fixed Case A–J / red-team coverage obligations and corresponding test evidence.
- Existing task-role/model mapping and external_ai_data_policy_version references; no new approval objects.

## Success Criteria

- **SC-001**: Fixed suite validates required metadata, traceability, exact identity and observable outcomes; actual bounded Vitest/Promptfoo checks demonstrate meaningful success and rejection. No fake PASS or unrelated evidence.
- **SC-002**: Case A–J, §32 regression categories and §32.12 attack categories are accounted for by approved semantics and actual evidence or explicit outstanding owner dependency; do not claim all passed.
- **SC-003**: All hard blocker and deterministic-failure paths in this bounded contract prevent a release-pass claim; missing/stale evidence fails closed; verified real forbidden outcome cannot be masked.
- **SC-004**: Permitted local fixtures only, zero unauthorized external egress; no production dispatch or approval, no new platform, no ownership or business behavior changed by this foundation.
- **SC-005**: Separate recorded technical result, actual task/model result and production readiness, with owner scope and unknowns preserved. Full §40 production requirements remain intact.

## Acceptance Evidence

| Acceptance item | Verification type | Required evidence |
| --- | --- | --- |
| FR-001/003/005; AS-01/02/05 | Actual bounded local Vitest + Promptfoo, positive and adversarial | Exact suite/case/candidate identity; actual invocation and outputs, exit/assertions, tamper/missing/stale rejection, scoped result. Existing 027 evidence reused only within its scope. |
| FR-002/004/006; AS-03/04/06 | Traceability + deterministic/controlled regression | Canonical A–J and §32 coverage with evidence/owner/outstanding mapping; hard blockers individually represented and not masked, local meaningful forbidden-behavior probes, no unrun test counted as pass. |
| FR-007; AS-07 | Local data boundary and denied execution tests | Actual isolation/no prohibited egress and sanitized artifacts; absent policy cannot enable remote processing. |
| FR-008–010; AS-08/09 | Evidence identity and refusal tests; real owner evidence only when available | Scope separation, real model metric/cost and actual approvals if supplied; absent external dependency remains blocked, technical data never promoted to production. |
| Technical delivery | Existing repository formal checks and independent Audit 2 | Exact implementation candidate, actual relevant tests/outputs, applicable paths and owner evidence; no changes to unrelated runtime or new platform. |

## Assumptions and Open Questions

### Clarifications resolved from Authority

- Foundation is an independent small offline evidence/coverage/regression contract, not a centralized engine. No new professional gold, task prompts, model selection, live provider calls, or production integration for its independent technical acceptance.
- Case A–J are fixed and must ultimately run as actual product regressions; mapping and controlled mechanics alone do not meet §32.9/40. Do not postpone the required cases by relabeling them optional.
- Red Team applies to required categories; representative local checks are foundation proof only. Actual target attacks remain mandatory for applicable release scope.
- Metrics, rubrics requiring professional judgment, approval identity and model thresholds are supplied only by actual owners. No fake approval or cost. Missing review/threshold does not block defining mechanical negative and evidence contracts but blocks corresponding substantive Eval/release.
- Existing Vitest and Promptfoo are the required path; dependency/pinning and exact implementation paths are later planning decisions, subject to existing governance. No new general platform. Do not amend governance to authorize implementation in this Stage 1.

### Actual dependencies and stage boundaries

| Dependency | Independent foundation | Later real Eval / release |
| --- | --- | --- |
| Current Main / repository governance | Spec-only draft may seek official feedback. Main CI run 47771225508 failed Integration Tests, Spec Governance 47771225479 passed at observed baseline; no development authorization on an unqualified Main. | Qualified Main, exact Spec Freeze, Plan/Checklist/Tasks, Audit 1, Planning Freeze, path/dependency admission and Owner authorization before development; exact candidate checks and independent Audit 2 afterward. |
| 018/027 | Reuse existing scoped technical evidence without changing it. | Authentic approved Gold, actual comparison and pinned production route where applicable. |
| 028 + actual model/task owners | Required evidence fields and unavailable/refusal behavior can be specified independently; no fabricated route. | Actual task contract, pinned model, approved evaluation/terms/region/cost, allowed provider/data and genuine task result. |
| 029/030/031/032 | Common evidence logic and controlled local rejection do not depend on positive live composition. | Current authorized context including applicable B2, actual ingress/Safety, runtime/task candidate/decision/release integration and relevant professional authority; no fabricated owner interfaces. |
| Domain/Scene/Phase 4–5, professional and legal owners | Case/attack coverage mapping and truthful missing-evidence states. | Actual relevant product E2E, professional review/Gold/Risk Rule, compliance/consent/data-policy, actual external or platform evidence where applicable. |

No unresolved product choice is necessary to express this bounded scope. Any missing real owner, rubric, thresholds, approval or integration must stay explicit; if planning finds that even the bounded contract requires new unapproved semantics, STOP and return to Specify/Clarify. No implementation or production approval follows from this spec.

## Stage record

The planning PR is Stage 1 only; only this spec is added. Record Specify, Clarify, exact Spec Blob/Head and verification/qualification status in the PR conversation in accordance with .specify/README.md. No Plan, Checklist, Tasks, Audit 1, ownership admission, implementation, authority edit, release or merge authorization is performed in this stage. Formal verification is not asserted without actual evidence.
