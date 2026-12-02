# Slice 27 — Professional Retrieval Evaluation (RAG A/B/C)

**Feature Directory**: `specs/027-professional-retrieval-evaluation`  
**Created**: 2026-12-01  
**Status**: Specify / Clarify — freeze candidate; final freeze requires exact remote read-back and applicable governance verification.  
**V1 Phase**: Phase 3 — Professional Knowledge & AI  
**Role**: Plan AI 1 only. No Plan, Checklist, Tasks, Audit 1, implementation permission, production approval or merge is implied.

This specification is a bounded downstream projection of existing Authority. It owns comparative retrieval evaluation evidence, not professional labels, candidate retrieval implementations, a production route or the general AI Eval platform.

## Upstream Traceability

Snapshot main: `8f65ac7bc2b05d90bc6682af7353fae70d3cba95`. The snapshot is evidence of this specification's basis, not a permanent execution baseline. Re-read actual main and Authority at every applicable later gate.

| Source / exact blob on snapshot | Applicable Authority | Projection |
| --- | --- | --- |
| [总产品需求](../../Docs/总产品需求.md) `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` | §§21,25 | AI is bounded; professional sources, scope, risks and versions require authentic governance. |
| [V1产品需求](../../Docs/V1产品需求.md) `139cbe39153fcc5303b46a9d0f2b77e37a547030` | V1-C20/C21/C22/C24/C25/C27/C28/C34/C37/C39/C41; V1-X01/X14; Professional Reviewer blocking dependencies; §19 | Respect existing purpose, authorization, safety and professional/approval boundaries; truthful failures; no model-generated business authority. |
| [总体技术架构](../../Docs/总体技术架构.md) `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` | §§11.1–11.5,17.2,17.5,19A.2 | Same Gold Dataset for A/B/C; compare quality, safety fidelity and resource costs; preserve C; approved pinned models only after evaluation; actual professional reviewer; external evaluation data boundary. |
| [V1技术设计](../../Docs/V1技术设计.md) `f84ed89710bf040500f520e5b6e82362c2cd5a26` | §§4.2,9/9.1,13,20,32.6,32.10,32.13,38 Phase 3,40 RAG/Models | Real PG18 candidate paths, pre-filter before ranking, versioned eval evidence, mandatory negative results, Vitest/Promptfoo roles, regression and release conditions. |
| AGENTS.md, Constitution, .specify/README.md | Stage 1; provenance and ownership rules | Spec only. No new production path admission, existing authority changes, self-authorization, or unverifiable completion claims. |

Key controlling clauses: [architecture §11.1 at exact main](https://github.com/pyxm1618/xiaoshuyin/blob/8f65ac7bc2b05d90bc6682af7353fae70d3cba95/Docs/总体技术架构.md#L461-L505), [technical design §13](https://github.com/pyxm1618/xiaoshuyin/blob/8f65ac7bc2b05d90bc6682af7353fae70d3cba95/Docs/V1技术设计.md#L2376-L2525), [Phase 3](https://github.com/pyxm1618/xiaoshuyin/blob/8f65ac7bc2b05d90bc6682af7353fae70d3cba95/Docs/V1技术设计.md#L4756-L4777), [§40 RAG](https://github.com/pyxm1618/xiaoshuyin/blob/8f65ac7bc2b05d90bc6682af7353fae70d3cba95/Docs/V1技术设计.md#L4992-L5004).

## Selection and observed repository baseline

| Candidate | Independent value, dependency and boundary | Decision |
| --- | --- | --- |
| Professional Retrieval Evaluation | The common benchmark is already specified by 018 and the three distinct retrieval foundations by 024–026. Executing, scoring and comparing those actual candidates is a separate missing capability required by §11.1/§40. Its semantic contract can be designed before runnable dependencies exist. | SELECT: a single bounded comparison and evidence capability. |
| Professional Retrieval Runtime | Formal route consumption is required eventually, but current candidate owners already cover technical retrieval. A full production retrieval runtime now would need unapproved route/model decisions and/or duplicate admission and ranking. | Defer; consume the evaluation evidence after authentic route approval. Do not preassign a later slice number. |
| Context Builder | §14A is a real independent component with actor, consent, safety, case state, memory, recent conversation, authorized RAG context and token budgets. It is not the next missing comparison capability. Building an ostensibly generic RAG context before the selected route is approved risks placeholder interfaces and unsafe scope expansion. | Defer the full component; this spec does not forbid separately authorized upstream-independent design. |
| Other: standalone scoring utility, generic eval platform, separate embedding/reranker competition or route registry | An isolated metric library is not the required end-to-end evidence; a generic platform adds unrelated AI tasks. Candidate embedding/rerank evidence is part of the same retrieval comparison, not a new model registry. | Include only necessary retrieval metrics, rerank/embedding provenance and bounded evaluation execution; defer unrelated model/task evaluation and registry. |

Why now: the missing boundary is not a fourth retrieval implementation and not another Gold Dataset. It is the ability to measure all three actual paths against unchanged professional truth, determine which comparisons are valid, and provide auditable evidence for a later release decision. This is a complete capability even if the measured result is no eligible winner or blocked. No future slice is created merely to keep numbering continuous.

### Remote snapshot (observed 2026-12-01)

Main is protected; all six current-main required checks report success ([CI](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46553780916), [Spec Governance](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46553780858)). The following is planning input, not a substitute for a later independent runtime or audit gate.

| Owner / dependency | Current observed status and consequence |
| --- | --- |
| 016 / 017 | Frozen specs on main: 016 `5bc22645af2008d6f774e39f57bae391fa2543c7`, 017 `a4603885e5f54365e926a4705262c170a7ee47bd`; preserve Intervention and Knowledge authority. 017 consumption seam merged via #260 per #250's coordination record; independently revalidate actual owner and applicability before integration. |
| 018 | [Reconciled spec](https://github.com/pyxm1618/xiaoshuyin/blob/575495386d52f58a690155f103107ae0afa9bd6d/specs/018-professional-retrieval-gold-dataset/spec.md) blob `1d18fa97a29b3a26d3ff9b0da8dbaf4007649af3`; current named planning branch `plan/018-professional-retrieval-gold-dataset-authority-reconciliation` returns the same spec, plan `cb4d309c50fdc540ffa5db6404a18fd2f23ec689`, checklist `6220b2d5f9003c52f20a29db30d6806f230bb017`, tasks `025ede97eb90b63892dfb1008ea16bc2540a8bcc`. Not present as an implemented Gold owner on main. T1801 remains a separate upstream gate. Current [Digital Use v1 binding](../../packages/scenes/digital-use/professional-knowledge-binding.ts) is explicitly empty; V1 professional reviewer is UNASSIGNED. No current authentic RELEASED dataset established. |
| 019–023 | Admitted substrate/adapter/spike specs on main: 019 `24667d4d8c4e155dcb98dac4fcd3fb2a1f1ad0ef`; 020 `91875286fc99d17fcf756b216aec11b12fced59b`; 021 `77d1caf4de6fdead3efcdb0cf3e8c594d444efbd`; 022 `b489bf974032b3bfed678443cda42001ec162f63`; 023 `4354ecac585d3d6c675c629d5304faf9422cf5b1`. Preserve actual normalized ports and environment-specific readiness. Spec presence is not live model or target-environment verification. |
| 024 — C | Main spec `08f5e785a3c8d0b3874103f7091d9f6a933e06dd`. [#250](https://github.com/pyxm1618/xiaoshuyin/pull/250), Draft `fd9ba7c511a3941ac764c990fccb792eba8d51b6`; six checks success for that head, but [latest independent Audit 2](https://github.com/pyxm1618/xiaoshuyin/pull/250#issuecomment-7297698754) FAIL, four blockers including actual implementation defects; latest-main combination not verified. Specific Stage A attempt passed mechanical chain only. No usable audited merged C seam established. |
| 025 — B | Main frozen spec; [#213](https://github.com/pyxm1618/xiaoshuyin/pull/213) Draft `6679383e7360cf5aa30f862d70c5509c6713bc40`, six checks success. Independent RRF and lexical mechanisms are reported; integration depends on audited merged common admission/chunk/pre-rerank seams, not C's final output. No complete B established. |
| 026 — A | Main spec `5fc1579fa2ead61602ee2608e463191cb6724b94`; [#263](https://github.com/pyxm1618/xiaoshuyin/pull/263) Draft `bc12cf0274e6e836706f3f0916667a0c2caedb87`, six checks success. T2602/T2603 mechanisms reported verified; T2604 and integrated Stage A/full Audit 2 remain pending. |
| D6 / external authority | [#268](https://github.com/pyxm1618/xiaoshuyin/pull/268) is a separate draft intake/planning supplement for actual authority; it cannot manufacture approved corpus, reviewer, external permission or release. |
| Ownership and overlap | `.specify/implementation-ownership.json` blob `41a15a223db5c92bd39b63be0110fa49d83a087c` has existing 024 dense/schema/migration and 025 exact RRF/lexical paths, including finite shared seams; no observed 027 production entitlement. Main tree and open PR/branch searches did not reveal an existing 027 evaluation owner. Recheck before later admission. |

## Scope

### In Scope

1. A bounded offline/controlled evaluation capability that consumes the existing 018 release/validation contract and actual authorized 024 C, 025 B and 026 A candidate paths. Compare the same benchmark cases, exact corpus/labels and equivalent filter context, retaining distinct candidate configurations.
2. Predeclare and bind comparable experiment conditions, measurement definitions, rubric/threshold authority and result/evidence identity before execution. Do not change them retrospectively after inspecting scores.
3. Deterministic retrieval scoring and per-case evidence, including pre-rerank and post-rerank observations, professional dimensions, hard-filter fidelity, negative cases, latency, storage, index/query cost and provider usage/cost where verifiable.
4. Truthful partial/blocked/failed/invalid evidence and complete comparable evidence when all prerequisites are satisfied. A versioned result may support a later approval decision; it cannot activate a route.
5. Bounded verification using existing Vitest and the approved Promptfoo RAG evaluation path for formal evaluation, without creating a generic evaluation platform. Tool choice is not professional approval; deterministic metrics and gates cannot be replaced by an LLM judge.

### Out of Scope

- 018 dataset schema, lifecycle, labels, coverage definition, authoring, qualification, approval or publishing; no alternate Gold format or real family-derived dataset.
- 016/017 authority, content ingestion, chunking, embeddings persistence, independent ranking, fusion/RRF, vector/lexical substrate, provider adapters, retry mechanics or rerank implementation. Candidate code remains with 024–026 and their existing dependencies.
- New search or vector infrastructure, alternative RAG candidates (including deferred pg_textsearch), generic provider gateway, query rewriting, automatic tuning/weight search, broad model competition, a general eval service, monitoring UI, production database/migrations, public API or user journey.
- Production route registration, selection or activation, pinned production model approval, Context Builder, Family Memory, AI Task Runtime, TaskModelRegistry, generation or model-driven business decisions.
- V2–V5; changes to Authority Docs, existing frozen slices or other concurrent PRs.

### Non-Goals

No numerical quality threshold invented by an AI; no assumption that hybrid beats C; no claim that a technical sample, even a real provider/database sample, is professional-quality evidence. No route recommendation based on a single score, latency alone, or costs without valid comparable quality. No retrospective cherry-picking of cases, excluding failed cases to improve aggregates, or weakening upstream rules.

## Authority / Owner Boundary

| Truth or behavior | Owner and Slice 27 relationship |
| --- | --- |
| Professional content / Knowledge version / lifecycle and applicability; Intervention contract | 017 and 016, Scene/package and current policy owners; resolve actual authoritative references, do not copy or redefine. |
| Authorization, Consent, RLS, Compliance, Safety and external data policy | Existing respective owners; evaluation observes and validates their effect, never clears or supplies missing authority. |
| Gold labels, case identities, exact corpus and lifecycle | 018 exclusively; read current authentic released artifact/validation, immutable historical references; no case or label mutations. |
| Candidate A/B/C, normalized ports, ranking and technical Stage A verification | 026/025/024 respectively; 019–023 substrate/adapter owners; consume actual admitted public/internal seams and technical evidence, never fork or simulate them as formal results. |
| Professional qualification and thresholds/rubric | Authentic professional authority under V1 Professional Reviewer clause; technical product/architecture decisions through authorized owners. A predeclared comparison policy may only reference the applicable approved rubric and documented technical constraints. Product/AI/CI/candidate outputs are not professional approval. |
| Comparative run, metric and evidence record | 027 only; immutable identity of inputs, results and failure/coverage; not business truth, route approval, Gold release, or a new generic approval registry. |
| Production route, model and activation; user-facing context | Later authorized route/release and Context Builder owners under §§14A,20,40; consume exact approved current evidence, independently verify remaining gates. |

## Clarifications and evaluation contract

**C01 — Comparable inputs.** Formal comparison uses one exact 018 RELEASED dataset version and manifest hash, exact corpus manifest version/hash, exact case IDs/hashes and current valid Professional approval. 018's review_state CURRENT and validity requirements, exact dependency revalidation and release evidence must be satisfied; RELEASED + NEEDS_REVIEW, DRAFT, RETIRED, stale approval, missing labels or unresolved corpus are not eligible. Never use a floating latest alias. Each candidate receives the same query, authorized scenario/stage/age/applicability/version context and intended full corpus, subject to its own actual candidate-specific representation and identical required eligibility. Explicit negative fixtures are not eligible knowledge. Do not construct a second allow-list/eligibility evaluator as production truth. Compare actual pre-ranking admission, not post-filtered global search. Revalidate relevant current authority before dispatch and result use, including affected dependency drift. Formal runs must use the complete eligible benchmark case set including required negatives; a subset is diagnostic only.

**C02 — Metric semantics.** Evaluate at the exact approved Knowledge ID + version granularity of 018 labels; map candidate chunk identities through actual source/version provenance. Repeated chunks of the same exact Knowledge identity must not inflate Recall, nDCG or MRR; retain raw ordered chunk evidence and use a predeclared deterministic rank projection. Preserve different versions as distinct identities; wrong versions remain forbidden where labeled. Scores between provider/candidate implementations are not directly comparable; metrics are computed from actual rank, relevance grades and the common case set. Define Recall@K, graded nDCG@K, MRR and aggregation, common final cutoffs, duplicate projection, grade gain and zero-denominator rules before observing results. Do not truncate each route to a favorable K. For expected-empty cases, separately assess truthful empty and forbidden leakage; do not invent perfect Recall/nDCG or divide by zero. Unlabeled/UNKNOWN cannot be relabeled by the evaluator as correct/irrelevant; use 018's existing semantics and stop formal aggregation if required judgments cannot be resolved. Any observed forbidden item or deterministic authorization/hard-filter violation is a distinct failure; high relevance cannot compensate. Observe pre-ranking exclusion as well as pre-rerank and final results, because a final absence alone cannot prove the forbidden text/identity was never ranked or sent externally. Record stage-specific failure and provenance.

**C03 — Rerank and experiment comparability.** For each route compare its real pre-rerank and real final order at declared comparable cutoffs, preserving source and exact submitted/returned identities. If the pre-rerank window differs due to frozen candidate design, disclose it; not a fair comparison at an unsupported common cutoff. A/B/C follow §13.2: A paired dense+sparse → fusion → rerank, B dense+lexical → RRF → rerank, C dense → rerank. Rerank must not introduce identities absent from its authorized input. Candidate-specific settings (distance, window, fusion/RRF, dictionary, model/config) remain candidate owner contracts, not adjustable by the evaluator. Configurations and exact code/version identity must be declared; use comparable environment/workload, corpus, query and measurement procedures, disclose controlled differences. The common reranker configuration and applicable embedding model/version must be aligned where compatible; a route-specific output mode is expected, a materially confounded comparison is not. Unknown provider immutable revision remains UNKNOWN, never a claimed production pin. A formal technical comparison of complete observations under declared configurations does not itself establish a pinned release identity.

**C04 — Formal quality and decision policy.** Architecture §11.1 requires Recall/nDCG/MRR, terminology, negation/exclusion, hard-filter fidelity, rerank final quality, latency, storage, index/query cost. 018 §13 explicitly delegates numerical release thresholds to the later RAG A/B/C Eval Spec before selecting a production route. This spec establishes a non-negotiable safety gate: no unauthorized/pre-filter/forbidden leakage or other applicable deterministic safety violations, and all applicable deterministic checks pass (§32.10). Professional quality acceptance thresholds, rubric and any technical resource constraints that are not stated by Authority must be explicitly defined and approved by the appropriate real authority, recorded against the dataset/relevant dimensions, and fixed before a decision-grade run. No self-granted threshold or arbitrary score weights. This is a defined prerequisite, not a new threshold-setting authority or a claim that a policy exists. If authentic thresholds/rubric or an applicable technical decision rule are unavailable, no release-eligible verdict; independently valid measurements may remain diagnostic. Compare C as the mandatory baseline, explicitly quantify each hybrid's incremental benefit and costs. No automatic winner, no forced winner if none meets all gates, and no selection of a production route in this slice. A later owner must approve the decision and bind actual pinned route/model/version and all release requirements.

**C05 — Resource evidence.** Record measured latency and measurement scope (end-to-end and relevant retrieval/rerank/embedding components where available), workload/repetitions, environment, storage/index size and build/query cost evidence, actual provider usage/cost and price/config provenance if available. One-time preparation/indexing and per-query costs are distinct. Same conditions and measurement units or explicitly disclose non-comparability. Unknown cost is not zero and not a claim of cost advantage. Do not invent a benchmark size or latency SLO not mandated by Authority; Plan defines sufficient bounded reproducible measurements before the run.

**C06 — Privacy and data.** The 018 benchmark uses professional synthetic authored/reviewed queries and exact permitted professional corpus, not raw family/minor data. Synthetic *technical fixture* is separate from a formally released benchmark containing professionally approved synthetic queries. Slice 27 does not expand real family data access even if other future policy allows it. Honor source/content use permission, purpose, exact egress payload, bounded adapter retries, processing scope and actual external approval where required (§32.13). Revalidate before new logical calls and release; if authority requires per-physical-send revalidation and the existing port cannot guarantee it, block before dispatch. No credential or unnecessary raw sensitive content in evidence. Remote judge/provider cannot approve Gold labels or substitute for deterministic hard-filter checks. On material drift, stop new calls and discard affected in-flight results; do not claim previously sent data was recalled. No production or user-facing query endpoint.

**C07 — Evidence and status.** Each run binds suite/version, run identity, requirement IDs, exact input case/corpus/dataset/review and policy references, candidate implementation Head/config/observed version, environment, attempt, measurement definition, relevant prefilter/ranking/rerank/final references, expected/forbidden behavior, observed result, reviewer/rubric where applicable and evidence refs (§32.10). A comparison report retains all planned cases and each route's actual status. Separate deterministic mechanics, real candidate technical readiness, formal professional evaluation, comparative completeness/quality eligibility, and production release. SUCCESS of one is never implicit SUCCESS of another. A known negative actual measurement may yield a valid report with candidate FAIL; missing or unverifiable evidence remains non-success. A genuinely evidenced A feasibility FAIL is recorded (see §40); never substitute B/C for A, call an unexecuted A evaluated, omit C, or fabricate a full three-route score. A partial report cannot claim completed common A/B/C comparison or route approval. Exact old evidence can remain historical; relevant changes invalidate current decision use pending appropriate regression. Unrelated changes need not invalidate unchanged evidence if lineage and compatibility are independently established.

## User Scenarios & Testing

### User Story 1 — Quality reviewer can compare real candidates (P1)

An authorized evaluator can obtain independently reproducible A/B/C results on an identical valid Gold release, including raw rank provenance, all required metrics, hard-filter negatives and resource trade-offs. No professional labels are created or altered by the evaluator. **Upstream**: architecture §11.1; technical §§13,32.6,32.10,40; 018 §§9–13. **Independent Test**: execute actual audited candidates in controlled compatible environment; independently recompute metrics from immutable labeled identities and observed ranks, reconcile complete case coverage.

### User Story 2 — Invalid evidence cannot become formal quality (P1)

A quality/release reviewer can distinguish a mechanically correct fixture, missing dependency, blocked/unapproved corpus, wrong version, incomplete candidate or forbidden leakage from a genuine complete comparison. **Upstream**: V1-C21/C22/C27, V1-X01/X14, §§32.10/32.13. **Independent Test**: inject known bad conditions; verify exact truthful status, no false empty or PASS, no prohibited dispatch/release.

### User Story 3 — Later route owner receives decision-grade evidence without activation (P1)

A separately authorized release owner can inspect all candidate measurements, C baseline trade-offs and applicable threshold/rubric provenance; reject incomplete, stale, or unsafe evidence, and make its own production approval decision. **Upstream**: architecture §§11.1/11.5; technical §§20/40. **Independent Test**: replay report with current and changed identities/policy; verify evidence is historical when stale and does not mutate any route or activate a user-facing capability.

## Requirements

- **FR-001** [UPSTREAM: architecture §11.1; technical §§13.2,38,40] SHALL implement only one comparative evaluation capability consuming the existing A/B/C paths and 018 benchmark; no fourth candidate or duplicate owner.
- **FR-002** [UPSTREAM: V1-C22, V1-X01/X14; architecture §19A.2; 018 §§9–14] SHALL verify exact authentic current RELEASED dataset/corpus/case/approval and required coverage, before formal evaluation; reject unavailable, invalid, stale or unapproved identity.
- **FR-003** [UPSTREAM: architecture §11.1; technical §§13,32.10] SHALL bind same input case set, scope, eligible corpus, comparison protocol, cutoffs and candidate-specific configurations to each run; distinguish diagnostic subsets and incompatible comparisons.
- **FR-004** [UPSTREAM: V1-C20/C21/C25/C37; technical §13.4] SHALL observe and verify actual authorization/applicability before ranking; track forbidden and leakage independently at admission, ranking, rerank dispatch and result release. Any observed required-gate violation fails that candidate's eligibility.
- **FR-005** [UPSTREAM: architecture §11.1; 018 §§11–13] SHALL compute reproducible Recall@K, nDCG@K, MRR and required per-dimension metrics from approved labels and exact ranked Knowledge versions with deterministic chunk projection; preserve expected-empty, UNKNOWN, forbidden and absent judgments distinctly.
- **FR-006** [UPSTREAM: architecture §11.1; technical §§13.2/13.4,32.6] SHALL report actual pre-rerank and final quality/delta, with complete authorized submitted/returned identity and rank provenance; no synthetic rerank or bypass as a formal result.
- **FR-007** [UPSTREAM: architecture §11.1; technical §33] SHALL compare latency/storage/index/query cost and usage/cost with reproducible conditions, explicitly reporting missing/incomparable measures.
- **FR-008** [UPSTREAM: architecture §§11.1/11.5; 018 §13; technical §32.10] SHALL require a predeclared appropriately approved rubric/threshold and decision constraints for release-eligible evidence; require all deterministic gates, retain mandatory C and incremental hybrid benefit/cost, never choose or enable production.
- **FR-009** [UPSTREAM: V1-C20/C21/C39/C41; architecture §17.5; technical §32.13] SHALL use only permitted nonpersonal data, current authority and scoped egress; minimize evidence and reject unauthorized payloads or retries.
- **FR-010** [UPSTREAM: V1-C22/C27/C28; technical §§32.8/32.10] SHALL record exact versioned run/case and evidence provenance, retain incomplete, failed and blocked cases, prevent cross-attempt replay or silent reinterpretation, invalidate affected current evidence on material drift.
- **FR-011** [UPSTREAM: V1-C27, V1-X14; technical §§32,40] SHALL distinguish fixture mechanics, actual candidate technical validation, formal Gold quality, comparable result eligibility and production approval; never promote one to another.
- **FR-012** [UPSTREAM: technical §32; architecture §17.2; AGENTS §§3–7] SHALL use existing deterministic test and bounded approved RAG eval path; provide independent verification evidence. No generic platform, production API/schema, authority or registry mutation.
- **FR-013** [UPSTREAM: technical §§14A,20,40; architecture §11.5] SHALL expose only exact evidence to later approved consumers; no changes to business facts, release state, approved route or model. Re-evaluation and downstream authorization remain independent.

## Acceptance Scenarios

| ID | Given / When / Then | FR |
| --- | --- | --- |
| AS-01 | Given a valid released 018 artifact and executable audited compatible candidates, run all A/B/C on the same exact inputs. Verify all planned case IDs accounted for and compare actual results; C cannot be omitted. No alternative candidate. | 001,002,003,011 |
| AS-02 | Replace the dataset/corpus hash, approval, release state or case set, including RELEASED + NEEDS_REVIEW. Formal execution or current-evidence consumption is blocked; no silently substituted dataset, label or current-approval claim. | 002,003,010 |
| AS-03 | Provide duplicated chunks of one version, different versions of same Knowledge, tied ranks, multiple relevance grades, and known rank lists. Independent calculation matches declared Recall/nDCG/MRR and aggregation without duplicate gain or wrong-version matching. | 005 |
| AS-04 | Cases cover terminology, paraphrase, negation, exclusion, scenario/stage/age/version/lifecycle, and professionally wrong near matches. Report per dimension; forbidden results and leakage are recorded separately and cannot be outweighed by aggregate metrics. | 004,005,008 |
| AS-05 | A known forbidden or denied closer candidate is present. Verify it cannot enter actual ranking, occupy a window, influence fusion or be sent to rerank. An injected bypass is detected as failure even if final returned list excludes it. | 004,006,009 |
| AS-06 | Expected-empty, truly empty verified candidate set, denied request, unknown label, absent vectors, incomplete branch, provider/DB error or missing authority. Distinguish each; no forced neighbor, metric inflation, partial success or alternate route fallback. | 005,010,011 |
| AS-07 | Actual reranker input/output includes correct identity order, then inject foreign ID, missing response, duplicate or drift. Independently derive rank delta on legitimate inputs; reject invalid result and do not claim rerank quality for missing evidence. | 006,010 |
| AS-08 | Compare measured storage, index/query/latency and usage under declared workload/environment. Unknown costs remain unknown; unequal cutoffs or materially incomparable configurations are explicitly non-comparable, not a route win. | 003,007,008 |
| AS-09 | Use a synthetic mechanical fixture, a real Stage A technical attempt, an incomplete A/B/C comparison, and an authentic complete benchmark. Reports have distinct scopes/statuses. A documented A failure remains a failure, not an invented score or rerouting; missing C prevents complete comparison. | 001,011 |
| AS-10 | Remove approved rubric/threshold, change it after seeing scores, or supply AI-authored approval. Decision-grade evidence is blocked; hard gate violation disqualifies regardless of scores. With valid policy, report eligibility/trade-offs, including no eligible route; no production activation. | 008,013 |
| AS-11 | Inject actual unauthorized data/purpose or revoked permission before dispatch and material revocation in-flight. Zero new unauthorized logical calls, discard stale result, no prohibited data in report; distinguish already-sent requests. | 004,009,010 |
| AS-12 | Reuse an old run after affected model/config/corpus/rubric/authority changes, or replay mismatched attempt IDs. Old evidence remains historical, affected current use fails; independent revalidation/regression required. Unrelated verified unchanged lineage is not automatically invalidated. | 010,013 |
| AS-13 | Inspect entire change and run. No mutation of Gold, Knowledge, policies, candidate implementations, route/model registry, Case or production data; only admitted evaluation artifacts and bounded verification. | 001,012,013 |

## Edge, Failure, and Unknown States

The following are semantic distinctions, not a mandatory new enum or public API. Preserve upstream statuses and define exact representation in Plan.

| Condition | Required meaning |
| --- | --- |
| Not attempted / prerequisite absent | NOT_EVALUATED / BLOCKED; explain exact dependency and affected route/cases. |
| Evidence or identity inconclusive | UNKNOWN / NOT_VERIFIED; never treat as a passing technical or professional result. |
| Observed wrong result / violation | FAIL with exact scope and evidence; never hide behind generic unavailable state. |
| Known empty versus unresolved | Empty only when relevant authorization, applicability and coverage are established; expected empty is a benchmark label, not proof execution succeeded. |
| Valid partial measurements | Diagnostic only; denominator and all missing/failed cases explicit, no complete three-way comparison claim. |
| Comparison complete with failure | A fully observed benchmark may correctly show failure; positive execution/evidence integrity does not mean all candidates quality PASS. |
| Material drift or review invalidity | Affected current evidence unusable; retain historical provenance, repeat authorized applicable checks; no automatic approval. |
| Production | NOT AUTHORIZED throughout 027; subsequent release authority independent. |

## Key Entities

References to existing Gold release, corpus manifest, case, professional approval, candidate attempt/configuration, current gate and source identities; a versioned evaluation suite/run, per-case observation, metric/evidence and comparison report as required by §32.10. This describes semantic evidence only, not a new schema/table, approval service, API or storage design.

## Success Criteria

- **SC-001**: all planned benchmark cases are accounted for, valid same-input comparison uses actual A/B/C and C baseline; no cross-version/identity confusion. (AS-01–03)
- **SC-002**: independent deterministic metric calculation matches declared protocol; all required retrieval dimensions and forbidden/expected-empty conditions separately visible. Zero required-gate violations for any eligible result; failures and incompleteness not averaged away. (AS-03–07)
- **SC-003**: pre-/post-rerank quality and resource trade-offs have exact reproducible evidence or explicit unavailable/non-comparable status. (AS-07–09)
- **SC-004**: all negative/blocked/unknown/drift/egress scenarios fail closed, no fabricated professional truth or release-eligible verdict. (AS-02,05,06,09–12)
- **SC-005**: complete decision-grade evidence requires authentic current benchmark, approved decision policy and applicable real candidate evidence; no production selection/activation or other owner mutation. A negative or blocked report is a legitimate bounded outcome but not proof of a successful formal comparison or production readiness. (AS-09–13)

## Acceptance Evidence

| Acceptance | Verification type | Required evidence |
| --- | --- | --- |
| AS-01,02,09 | Integration / real controlled formal eval | Exact 018 release/approval and coverage read-back; actual candidate Head/audit/merge, configuration, stage and run references; complete case inventory and report. Fixture execution is not a substitute. |
| AS-03,04,06 | Deterministic unit / independent oracle / formal eval | Declared score definitions, fixture negatives and independent recomputation, per-case and dimension outcomes, denominators, expected-empty and forbidden counts, real Gold labels only in formal run. |
| AS-05,07,11 | Real DB integration / provider-boundary adversarial evidence | Existing owner admission and actual pre-ranking relation; per-stage identities, submitted/returned provenance and authorized attempt trace; capture denied/stale call suppression. |
| AS-08 | Controlled benchmark measurement | Same workload/corpus/environment and measurement procedure, raw measurement and disclosed uncertainties, provenance for costs/usage. |
| AS-10,12 | Versioned eval / deterministic gate tests | Approved pre-run rubric/threshold ref, invalid/missing approval and drift cases, historical versus current eligibility, no winner/activation mutation. |
| AS-13 | Scope / governance / regression | Exact diff, actual ownership and authorized paths, required governance and existing CI; inspect that no upstream owner/route is changed. |

## Upstream Dependencies and Implementation Admission

| Gate | Requirements | Current treatment |
| --- | --- | --- |
| Specify / Clarify | Current Authority, existing 018 frozen semantics and 024–026 frozen candidate boundaries, current main/PR/ownership evidence, no competing owner. | Semantic design is not blocked by absent live credentials, corpus, unmerged candidate code or missing numeric results. Do not freeze if actual Authority conflict or unresolved scope decision emerges. |
| Plan / Checklist / Tasks | Exact Spec identity and latest main/Authority reconciliation. Read current 018 and candidate contracts, design only bounded comparison protocol and independently verifiable tasks; identify exact allowed paths and unsupported seams. Freeze deterministic formulae, cutoffs, rank projection, workload/measurement, failure classification, protocol/evidence and current-release validation strategy. | Can plan before integrations land, but do not invent 018 types or candidate interfaces, assume current corpus, or freeze a conflicting physical seam. If dependency details remain absent, specify gate and later exact verification rather than authorize guessed implementation. |
| Development admission | Plan/Checklist/Tasks and Audit 1 completed, current exact path ownership admitted as required by existing governance in separately authorized change, explicit development authorization; read-only first gate on actual main and dependency lineage. | NOT GRANTED. Independent deterministic metric mechanics may be developed only if the admitted Plan explicitly allows it on synthetic rank/label inputs without duplicating 018 schema, candidate behavior or claiming formal quality. Actual 018 consumer work requires its implemented/audited/merged contract and usable resolution seam; candidate-dependent work requires its compatible audited merged public seam; no writing into other owners' paths. Stop only the affected work where independently bounded work is explicitly authorized. |
| Formal real evaluation | Current authentic 018 RELEASED/CURRENT/valid dataset, real reviewer/approval, permitted corpus/queries, approved applicable rubric/threshold and processing authority, actual A/B/C compatible audited merged candidate implementations, applicable real technical evidence and controlled environment, versioned protocol fixed before run. | BLOCKED: current 018 corpus/reviewer/release unestablished, #250 Audit 2 FAIL, #213/#263 incomplete, no approved decision-grade comparison policy established. Independently re-read all prerequisites; historical blockers are not permanent. Actual observed candidate FAIL can be reported, but does not prove a completed comparative execution of missing routes. |
| Production release | Subsequent authorized route/model owner decision based on applicable current Gold evidence, approved pinned versions and every §40 environment/professional/legal/safety/compliance/data/release condition. | Out of scope; NOT AUTHORIZED. |

## Downstream Consumption Boundary

Later Professional Retrieval Runtime / route approval may consume exact versioned comparative evidence but must independently resolve current authorization, applicable professional corpus, release decision and pinned version. Context Builder consumes authorized, bounded Top Context from a later approved retrieval path under §14A; it must not read a benchmark report as family facts, authorization, or user-facing retrieval results. General AI Eval and model/task owners may reference valid exact evidence without treating 027 as their own approval or creating a second Gold Dataset. No new runtime consumer is promised by this specification.

## Assumptions and Open Questions

- Clarified: 018 is the sole Gold truth; formal quality is not a technical fixture; the three candidate owners and C mandatory baseline are preserved; no production route selection. No requirement to wait for all upstream implementation merely to specify or plan.
- Clarified: predeclared reproducible deterministic metrics, cutoffs and technical measurements belong to Plan AI 2, within Authority and existing candidate behavior. The actual approved professional rubric and any numerical release thresholds are real authority inputs before decision-grade execution/selection, not values invented here. If the approved authority cannot settle the rubric or technical decision constraints, mark the affected formal evaluation BLOCKED and obtain the concrete decision; do not guess. No owner approval is claimed now.
- Clarified: approved Promptfoo RAG path is bounded to this evaluation; not a general AI eval platform and no judge replaces deterministic or professional authority.
- No known substantive product/architecture question remains on this bounded scope from the reviewed clauses. This does not establish every runtime dependency, approve the future rubric or claim real evaluation is possible now.
- Plan AI 1 closeout: only this spec, self-check for traceability, non-goals, clear independent acceptance, gate distinctions, remote read-back and actual Spec Governance. No Audit 1, no Plan/Checklist/Tasks, no production/test code, no migrations, no registry or Docs changes and no merge. Freeze status is determined from actual verification; do not claim PASS from the contents of this file alone.
