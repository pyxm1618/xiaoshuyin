# Slice 12 Implementation Plan — 012-digital-use-assessment-runtime

Repository: pyxm1618/xiaoshuyin
Role: Slice 12 Plan AI 2
Previous Frozen Spec commit: 5e397fee86eb29da1acc1a5a1d176e0c73aa8849
Previous Frozen Spec blob: e0ed342dc144fedf5b516b5295a23cbcc31722bc
Previous Planning Head: 496f8d33c7147fcb77848fa1acc8e990d75c2ab0
Final closeout baseline origin/main: ac3e6212c06781a8597af5928a08c62a24623889 / CI #429 SUCCESS
Status: NARROW RECONCILIATION COMPLETE / AUDIT 1 FINAL PASS PRESERVED / FINAL DEVELOPMENT-START GATE PASS / IMPLEMENT GATE OPEN

This Plan translates the Frozen Spec into an executable engineering contract. It does not authorize development.



## 1. Authority Gate

Narrow reconciliation verified fresh remote truth:

- origin/main = ac3e6212c06781a8597af5928a08c62a24623889.
- PR #34 Integrated Triage Authority Remediation = MERGED / CLOSED.
- Previous Frozen Spec input commit = 5e397fee86eb29da1acc1a5a1d176e0c73aa8849; blob = e0ed342dc144fedf5b516b5295a23cbcc31722bc.
- Previous Planning input head = 496f8d33c7147fcb77848fa1acc8e990d75c2ab0.
- Docs/总产品需求.md = 67724000cb9bb81c40489c04db28d899bd1df74c.
- Docs/V1产品需求.md = 43457f881ead7b991267266bf01db1fdb2af54e4.
- Docs/总体技术架构.md = 9b08371edc976fa281469dfee8dc19962452e3b0.
- Docs/V1技术设计.md = 88db9d938a409a30addb4b86aec783301940049b.
- Selection Gate, Slice identity, A1001–A2010 topology and downstream scope are not reopened.
- Only spec.md, plan.md, checklist.md and tasks.md may change in this reconciliation.
- No Docs, production code, migration, tests implementation or historical owner artifact may be changed.

Authority drift classification: **RECONCILED — PR #34 SEMANTIC AUTHORITY DELTA ONLY, WITH CURRENT DEPENDENCY EXECUTION TRUTH REFRESHED.**

## 2. Frozen Requirement Traceability

FR-001 Single Scene runtime truth → sections 6–8 → T1203/T1205/T1206.
FR-002 Manifest-only topology → sections 4 and 8 → T1202/T1209.
FR-003 Evidence fidelity → sections 4, 7 and 9 → T1210–T1213.
FR-004 Assessment entry → section 8 → T1207.
FR-005 A1001 fidelity → section 9 → T1210.
FR-006 01002/01003 fidelity → section 9 → T1210.
FR-007 Integrated triage → section 9 → T1211.
FR-008 Severe branches → section 9 → T1211.
FR-009 Supplemental-assessment boundary → section 9 → T1212.
FR-010 A2003/A200401 fidelity → sections 7 and 9 → T1213.
FR-011 A2004–A2009 fidelity → section 9 → T1213.
FR-012 A2007 timeline artifact → sections 7 and 9 → T1214.
FR-013 A2010 summary artifact → sections 7 and 9 → T1215.
FR-014 Problem Formulation gate → section 10 → T1216.
FR-015 Authorization/RLS → sections 7 and 11 → T1203/T1204/T1218.
FR-016 Safety/Compliance/Consent precedence → sections 11–12 → T1207/T1209/T1218.
FR-017 Idempotency → section 13 → T1207/T1209/T1218.
FR-018 Concurrency → section 14 → T1218.
FR-019 Atomicity → section 15 → T1207/T1209/T1216/T1218.
FR-020 Truthful downstream unavailability → sections 9 and 16 → T1212/T1215.
FR-021 Deterministic execution → section 19 → T1219.
FR-022 No upstream mutation → section 20 → T1201/T1219/T1220.

Acceptance mapping:

- 1–8 → T1210, with 4/6/8 also exercised by T1211.
- 9–11 → T1211/T1212.
- 12–14 → T1212.
- 15–18 → T1213 and negative hardening in T1218.
- 19 → T1214.
- 20 → T1215.
- 21–33 → T1205/T1208/T1209/T1218 as applicable.
- 34 → T1216.
- 35–36 → T1219.
- T1219 must retain an explicit one-to-one evidence table for all 36 scenarios at implementation head.

## 3. Scope Contract

In scope:

- first real Digital Use Assessment/Triage/Preparation runtime;
- canonical nodes A1001, 01002, 01003, A2001, A1000, A2002, 01005, 01006, 01004, 01000, A2003, A2004, A2005, A2006, A2007, A2008, A2009, A2010;
- Scene current projection;
- Scene artifacts needed by 01000 boundary, A2007 and A2010;
- Evidence integration;
- four approved public APIs;
- StartAssessment and PresentProblemFormulation owner integration;
- Safety, Compliance, Consent and Authorization gates;
- idempotency, optimistic concurrency, atomicity, auditability and security negatives.

Explicitly out of scope:

- A3000–A3113 FAMILY_ALLIANCE runtime;
- A4001–A4012 PHONE_USE_CONTRACT runtime;
- A5001/A5002 Review runtime;
- Goal, InterventionInstance, PlanVersion, Task, Checkin, Review, Outcome;
- real follow-up schedules, pg-boss jobs and notification dispatch;
- AI, RAG, prompts, model routing and model-generated questionnaire content;
- a second Scene;
- generic workflow, rule, form or questionnaire engines;
- XState;
- one-service-per-node or one-table-per-node architecture;
- a second manifest, route table, Evidence truth or idempotency store.

A200401 is a record marker only. It is never a node, route target, scene_node_state, endpoint or second business truth.

## 4. Ownership / Reuse Mapping

### Slice 11

Consumes the merged authoritative Digital Use node-manifest and deterministic router. Slice 12 must not duplicate node identities, allowedNext, route tables or numeric adjacency. Client-provided nextNode is never authority.

### Evidence Core

Substantive facts remain in existing dialogue_messages/assertions/observations and approved Evidence writers. Scene state stores refs and progression only. No Assessment answers truth table or Assessment JSON source of truth.

### Slice 8

StartAssessment, PresentProblemFormulation, Problem Formulation state/version and reassessment remain Slice 8/Common Core ownership. Slice 12 may only call authoritative owner seams; it must not write problem_formulations directly or embed formulation JSON into Scene state.

### Slice 9

Consumes the authoritative same-client Drizzle/RLS transaction foundation and ordinary-progression Safety guard. Slice 12 does not implement Safety state transitions or a new data-access abstraction.

### Slice 10

Consumes server-owned Feature Identity and Compliance evaluation/obligation guard. Client feature codes are not authority. Common Core evaluator receives no Digital Use-specific branch logic.

### Existing merged owners

Reuse current Case/primary/version, Authorization, Consent, Participation, idempotency, business audit and Case event mechanisms. Participant presence alone does not grant Assessment authority.

Consent is an owner boundary, not Scene/Evidence truth. The 01004 accept/decline decision must be represented through the authoritative Consent owner contract with an explicit supplemental-assessment purpose/scope and auditable decision state. Slice 12 must not store a private consent boolean in scene_node_states, scene_artifacts or ordinary Evidence and then treat it as Consent truth. At development reconciliation, if the merged Consent owner cannot represent this purpose-scoped accept/decline without semantic distortion, STOP for an owner-approved narrow Consent seam/schema remediation; Slice 12 may not invent a parallel consent ledger.


## 5. Development-Start Implement Gate

Planning/Audit reconciliation is complete. The previous exact prerequisite has been closed by PR #35; production development is now authorized by this gate.

Current verified dependency state on main ac3e6212c06781a8597af5928a08c62a24623889:

1. Slice 8 Problem Formulation Core — PR #26 MERGED: PASS.
2. Slice 9 Safety Hold Control Foundation — PR #28 MERGED; PR #29 post-merge test-context remediation MERGED: PASS.
3. Slice 10 Compliance Feature Policy Foundation — PR #30 MERGED: PASS.
4. Slice 11 Digital Use Node Manifest / deterministic routing foundation — PR #31 MERGED: PASS.
5. Slice 8 caller-owned same-transaction command seam — PR #32 MERGED: PASS. Main exports the owner seam for StartAssessment and PresentProblemFormulation inside a caller-owned transaction; Slice 12 must consume it and cannot duplicate it.
6. 01004 purpose-scoped Consent owner capability — PR #33 MERGED: PASS. Main exposes recordPurposeScopedConsentDecision in the one Consent ledger; Scene/Evidence cannot become Consent truth.
7. latest main / migration order / shared-contract re-read: PASS.
8. Frozen Slice 12 semantics reconciled to PR #34 Integrated Triage Authority: PASS.
9. approved 01004 supplemental-assessment disclosure authority — PR #35 MERGED; exact purpose/reference/version/hash authority present: **PASS**.

**IMPLEMENT GATE: OPEN.**

Previous blocker closure:

> PR #35 now supplies APPROVED_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE_AUTHORITY and CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE for DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT. packages/compliance/src/supplemental-consent.ts deliberately remains fail-closed by default, so Slice 12 must explicitly inject the approved authority into the existing recordPurposeScopedConsentDecision seam. No second Consent truth or private Slice 12 disclosure authority is permitted.

Gate closure evidence:

- current main was re-read and equals ac3e6212c06781a8597af5928a08c62a24623889;
- CI #429 completed successfully;
- exact server-owned disclosure reference/version/hash authority is present;
- the single Consent owner seam is preserved;
- no new Authority / owner capability is required before development.

## 6. Planned Project Structure

Exact names may reconcile with merged Slice 8–11 structure, but responsibilities are fixed.

- db/migrations/<next>_digital_use_assessment_runtime.sql: additive tables/RLS/grants/shared vocab extensions only.
- merged shared Drizzle schema path: typed projection for new tables.
- packages/scenes/digital-use assessment-specific pure validators/builders: no second manifest/router.
- packages/domain or merged Scene application layer: narrow repository/service integration using owner seams.
- packages/contracts: request/response schemas for four approved APIs.
- packages/authorization: only minimal approved Scene/Assessment actions if merged owners do not already provide them.
- apps/server/api: four approved routes only.
- tests: domain/service/repository/migration/RLS/contract/integration/concurrency/idempotency/fault/security/acceptance.
- scripts or CI: only narrow extension of existing governance/CI; no new deployment system.

No production file may become a second node registry or route authority.

## 7. Data Model

### 7.1 scene_node_states

Purpose: current Scene progression projection, not historical family-fact truth.

Minimum fields:

- id uuid primary key.
- family_id uuid.
- case_id uuid.
- scene_package_version text.
- node_code text.
- source_node_code text.
- status: LOCKED / AVAILABLE / IN_PROGRESS / COMPLETED / SKIPPED / BLOCKED.
- branch_reason_codes text array.
- input_refs JSON array.
- output_refs JSON array.
- entered_at.
- completed_at nullable.
- revision integer >= 1.

Required invariants:

- composite Case/Family FK with RESTRICT.
- one current projection row per Case/node; package version is part of the bound projection, not a loophole for two simultaneously-current copies.
- no A200401 row.
- 01002/01003 remain strings with leading zero.
- refs are structured arrays.
- state/timestamp shape is valid.
- revision uses compare-and-set and cannot silently reset.
- table is sparse; do not prepopulate the full graph.

The first legal A1001 projection anchors the current Scene package binding. All current Slice 12 node projections must match it. Formal owner-authorized reassessment may rebind the current projection only atomically while preserving Evidence/artifact provenance; ordinary node response cannot silently rebind package.

### 7.2 scene_artifacts

Purpose: user-viewable Scene output history that is not core Evidence truth.

Minimum fields:

- id uuid primary key.
- family_id / case_id.
- scene_package_version.
- artifact_type.
- schema_version.
- source_node_code.
- structured content/data.
- owner identity.
- server-owned visibility.
- structured source_refs.
- revision.
- supersedes_id.
- created_at.

Required invariants:

- Case/Family FK with RESTRICT.
- owner resolves to same authorized Family.
- append-only normal runtime.
- correction appends a new revision; no in-place historical rewrite.
- artifact provenance carries package/source refs.
- Slice 12 writes only 01000 boundary/handoff, A2007 timeline and A2010 summary artifact classes.

If Slice 11 remains code-backed, store its validated immutable package version; do not invent a package table merely for an FK. If merged Slice 11 already owns a package table, use that owner contract after T1202 reconciliation.

### 7.3 Reference integrity

input_refs/output_refs/source_refs are typed discriminated refs to existing authoritative records such as DIALOGUE_MESSAGE, ASSERTION, OBSERVATION, SCENE_ARTIFACT and RECORD_MARKER.

A200401 may exist only as RECORD_MARKER metadata associated with A2003 content.

Every ref is resolved inside the authorized business transaction and must prove:

- same Family;
- same Case where Case-scoped;
- allowed visibility/purpose;
- current/superseded validity when current truth is required.

Cross-Case Evidence ref is a hard failure.

### 7.4 RLS / grants / retention

Both new tables:

- ENABLE ROW LEVEL SECURITY.
- FORCE ROW LEVEL SECURITY.
- runtime remains NOBYPASSRLS/non-owner.
- Family is a DB hard boundary.
- application Authorization is the stronger business permission boundary.

Node state receives only minimum SELECT/INSERT/column-level UPDATE. Artifacts receive SELECT/INSERT only in normal runtime. No normal DELETE/TRUNCATE/public grants.

Slice 12 adds no delete endpoint. RESTRICT prevents accidental cascade erasure. Later global data-right deletion remains owner-governed. Consent revocation blocks future affected processing but does not erase historical Evidence/Scene audit history by itself.

### 7.5 01004 Consent persistence boundary

01004 is not ordinary Assessment Evidence. Its accept/decline outcome is a purpose-scoped Consent fact owned by the existing Consent domain.

Development rules:

- use the authoritative Consent owner repository/service and its current version/audit semantics;
- introduce only the minimum owner-approved purpose/decision vocabulary required to represent supplemental-assessment consent if that vocabulary is not already present after upstream merges;
- acceptance and refusal must both be auditable without fabricating guardian identity or reusing UNDER_14 guardian-consent semantics;
- the decision must bind to the authorized actor/subject/Case and exact supplemental-assessment purpose required by 01004;
- 01004 Consent does not authorize unrelated processing and does not grant Family/Case/Participant access;
- node state may reference the Consent record/result but cannot become the Consent source of truth;
- if the owner contract cannot represent this safely, the implementation stops rather than falling back to Evidence or Scene JSON.

No second consent table or Slice 12 consent state machine is permitted.

## 8. Runtime Transaction Model

All mutations use one authoritative same-client transaction. No nested transaction and no second checked-out client.

### 8.1 Assessment start/resume

Flow:

1. authenticate and resolve real actor/Family/Case;
2. authorize via existing owner;
3. establish RLS context;
4. lock/re-read current Case and require current primary/open Case;
5. run authoritative Safety, Consent and Compliance gates;
6. resolve authoritative Slice 11 package version;
7. INTAKE only: invoke same-transaction StartAssessment owner seam;
8. already legal ASSESSMENT for same run: resume, do not create a second Assessment object;
9. later phase: conflict/reassessment-required, never reset via POST assessments;
10. initialize/expose A1001 current projection if absent;
11. write required owner event/audit;
12. complete shared idempotency result atomically and commit.

A StartAssessment success with failed A1001 initialization is forbidden; fault injection must prove rollback of the whole business result.

Owner-approved FE-004 W3 source binding (U05, V1-D01, FR-004 and Slice 8 FR-030):

- The existing Assessment POST accepts the historical strict body and a distinct strict `INITIAL_PROBLEM_STATEMENT` mode with required `initialStatementId` from the current W2 receipt. The mode is required for the new FE-004 flow. It accepts only the current marked W2 on the same Case for its authorized actor and Person. Payloads missing mode or a valid ID fail validation if they contain any W3 field.
- The owner resolves one source under the existing Family and Case locks. Any marked initial statement takes precedence for a new start in either mode. A stale or unusable mark cannot be replaced by ordinary dialogue or an assertion. The same validated Evidence ref feeds Compliance and A1001, whose initialization commits with the owner outcome.
- Historical callers retain the approved unmarked dialogue or STATEMENT assertion compatibility where a Case has no W2 mark. This remains a legacy caller contract. FE-004 adoption of the W3-specific request and migration or retirement of unmarked callers are separate Owner decisions.
- Only the explicit mode and ID change the successful or rejected initial-start idempotency payload. Exact authorized replay preserves the original start. A new initial-statement-mode key on an already started Case must use the ordinary GET Scene recovery flow. Invalid or unavailable source returns the Assessment POST's `TRACEABLE_PROBLEM_STATEMENT_REQUIRED` 422. No route or permission is introduced.


For a Case created by a new W1 `START_PRIMARY` 201, the first Assessment start requires the explicit `INITIAL_PROBLEM_STATEMENT` body. This rule uses the Case's immutable internal creation mark under the existing Family and Case locks, independent of the caller or message history. A legacy first-start body on such a Case returns the existing 422 and saves only its idempotent failure receipt. An unmarked Case retains the historical behavior. Existing start replays and authorized recovery of an already started Assessment retain their prior semantics.

### 8.2 Scene/node reads

GET scene and GET node:

- re-resolve authorization/RLS every request;
- return only current server projection and authorized artifacts;
- expose current Case/package/node revision tokens;
- derive current/reachable/available status from stored projection + Slice 11 topology + owner gates;
- reject fabricated node and A200401;
- never mutate state merely because the client is stale.

### 8.3 Node completion

Single bounded orchestration, not one service per node.

Transaction order:

1. resolve/authorize actor + real Family/Case.
2. perform anti-enumeration-safe idempotency acquisition.
3. lock/re-read Case and current node projection.
4. verify primary, phase, package and expected revision.
5. run Safety.
6. run Compliance and supported-obligation guard.
7. validate applicable Consent.
8. validate manifest node, reachability and input/decision schema.
9. write node-specific Evidence/marker/artifact.
10. derive structured routing facts from authoritative current data.
11. call Slice 11 deterministic router.
12. compare-and-set current node revision/status.
13. create/update only legal routed projection.
14. write event/audit.
15. invoke same-transaction owner handoff if Assessment sufficiency requires Problem Formulation.
16. complete idempotency with the stable business response.
17. commit.

No client nextNode, numeric adjacency, hidden default or route-first authorization.

## 9. Canonical Node Semantics

A1001:
- accept phone, tablet, computer, game console/game device and approved other related device.
- preserve learning/research/homework, necessary contact and entertainment/gaming/video/social/non-learning purposes.
- preserve recent two-week average daily duration by purpose.
- optional total duration is Evidence only.
- preserve sleep, study/necessary-affairs and real-world activity displacement.
- preserve estimate/uncertainty.
- historical bands for 6–11 and 12–18 are auxiliary only.
- no universal under-six rejection, no invented under-six band, no duration-only route.

01002:
- approved A–F semantics, maximum two selections.
- original response remains Evidence.
- F is priority signal to 01005, not diagnosis.
- T1210 must preserve missing / no record / NOT_COLLECTED / DECLINED / UNKNOWN-without-usable-current-value / CONFLICTING / contradictory / incompatible states so T1211 can classify them mechanically.
- T1210 does not decide A2001/A2002/A2003.

01003:
- exactly one approved A–F response.
- F is priority signal to 01006.
- remains reported Evidence.
- T1210 preserves the same legal Evidence-state distinctions and never collapses Missing into Conflict.
- T1210 does not decide A2001/A2002/A2003.

Integrated Triage evaluator — T1211:
- consumes one authoritative current Evidence snapshot; no second Evidence store.
- computes only approved pure deterministic predicates: EMOTION_F, FAMILY_CONFLICT_F, DIRECT_DIGITAL_USE_IMPACT_POSITIVE, DIRECT_DIGITAL_USE_IMPACT_NEGATIVE, OTHER_NEEDS_POSITIVE, CLEAN_NON_DIGITAL_USE_STATE, MATERIAL_UNRESOLVED, OTHER_NEEDS_MATERIAL_UNRESOLVED.
- classifies Missing Family before route predicates: missing / no record / NOT_COLLECTED / DECLINED / required Evidence absent with no approved substitute, and UNKNOWN without a usable current route value → INSUFFICIENT.
- classifies Conflict Family separately: existing route-driving Evidence that is CONFLICTING, contradictory, mutually incompatible, invalid/incompatible or cannot be safely parsed → BLOCKED.
- Missing != Conflict; NOT_COLLECTED != Conflict; DECLINED != Conflict.
- fixed priority: classify 01002 first. Missing→INSUFFICIENT; Conflict→BLOCKED; valid F→01005; only valid non-F proceeds.
- only after 01002F=false classify 01003. Missing→INSUFFICIENT; Conflict→BLOCKED; valid F→01006; only valid non-F proceeds to ordinary triage.
- both valid F → 01005 wins; preserve 01003F Evidence; emit no second normal outcome.
- direct-impact required Missing Family → INSUFFICIENT.
- direct-impact route-driving Conflict that prevents a safe sign → BLOCKED.
- DIRECT_DIGITAL_USE_IMPACT_POSITIVE, or other approved current Evidence explicitly supporting continuation of the current Digital Use problem → A2003.
- DIRECT_DIGITAL_USE_IMPACT_NEGATIVE + OTHER_NEEDS_POSITIVE → A2002.
- DIRECT_DIGITAL_USE_IMPACT_NEGATIVE + OTHER_NEEDS_MATERIAL_UNRESOLVED → A2002.
- CLEAN_NON_DIGITAL_USE_STATE + no material unresolved → A2001.
- otherwise → INSUFFICIENT.
- A2001/A2002/A2003 are mutually exclusive; if multiple normal predicates are produced, fail closed as BLOCKED/ambiguous rather than choosing by order.
- No default fallthrough, duration-only route, professional threshold invention, LLM/RAG/classifier truth or client route truth.
- evaluator derives approved predicates from Evidence, then emits at most one normal Integrated Triage condition.

A2001:
- positive proof only: CLEAN_NON_DIGITAL_USE_STATE and no material unresolved.
- cannot be inferred from absence of A2002/A2003.
- retains advice→A1000, downstream user choice to continue→A2003, approved terminal return.

A2002:
- positive proof only: DIRECT_DIGITAL_USE_IMPACT_NEGATIVE plus OTHER_NEEDS_POSITIVE or OTHER_NEEDS_MATERIAL_UNRESOLVED.
- general Missing/Unknown is never routed here merely because further information would be useful.
- retains further assessment→01004, downstream user choice to continue→A2003, approved terminal return.

A2003 initial triage:
- requires positive direct Digital Use impact or other approved current Evidence explicitly supporting continuation.
- duration/band alone and default fallthrough are insufficient.
- positive direct impact + non-severe other-needs signal still yields initial A2003 while preserving other-needs Evidence.

A1000:
- approved advice content only; content is not an eligibility threshold.

01005/01006:
- preserve priority semantics and truthful external/terminal boundary.
- no fake second Scene, Referral state or successful handoff.

01004:
- explicit purpose/method/use/burden/disclaimer and explicit accept/decline.
- accept/decline is persisted only through the merged authoritative Consent owner seam under DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT; Scene state stores only the resulting reference/projection.
- decline terminates/returns without 01000 completion.
- consent is only supplemental-assessment consent; it cannot replace guardian, identity, AI, sharing or notification consent.
- Consent owner capability is now READY on main via PR #33.
- production integration must consume the PR #35 approved 01004 disclosure authority with its exact server-owned reference/version/hash through the existing Consent owner seam; Slice 12 may not invent/self-approve disclosure content.

01000:
- only 情绪测评 and 亲子互动模式测评.
- if no approved versioned instrument exists, expose approved-instrument-unavailable.
- never invent item bank, scoring, diagnostic cut-off or model questionnaire.

A2003 content collection:
- Evidence fields remain unchanged: expected duration, reason, prior methods, observed effect and difficulties.
- missing/declined stays real missing/declined.
- A200401 is record marker only.
- distinguish the initial Integrated Triage entry into A2003 from the later approved user-decision route where a user on A2001/A2002 explicitly chooses to continue the current Digital Use problem.
- the later user choice is not an initial triage predicate and must never be back-written as positive direct-impact Evidence.

A2004:
- YES→A2005.
- approved NO-like outcomes including tried-before-not-worked→A2006.
- approved fallback may choose NO branch but must preserve original uncertainty/provenance.

A2005/A2006/A2008/A2009:
- preserve each approved willingness/motivation/family-alliance explanation branch.
- no silence-as-agreement and no Intervention/Goal/Plan activation.

A2007:
- persist user-entered timeline and user-visible artifact.
- may create reminder/follow-up basis metadata only.
- no schedule truth, pg-boss job, notification or claimed delivery.
- suggested durations are not mandatory defaults.

A2010:
- deterministic user-visible solution summary derived from approved recorded data.
- may expose canonical route intent to A3000.
- must not create/complete A3000 or activate FAMILY_ALLIANCE/Intervention/Plan.
- while owner runtime is absent, downstream status is explicitly unavailable.

## 10. Problem Formulation Handoff

Assessment never goes directly to GOALS.

Handoff point is determined only by approved Assessment sufficiency + merged Slice 11 Manifest/phase metadata + current Evidence. It is never inferred from node numbering.

Candidate must preserve:

- current Evidence refs;
- Unknown;
- Conflict;
- alternative/exit/reassessment information required by Slice 8;
- mandatory dependency refs required by owner.

If a valid candidate cannot be formed without inventing facts, remain truthfully in Assessment/blocked state.

The handoff must run through an authoritative Slice 8 caller-owned transaction seam. Direct problem_formulations SQL, embedded formulation JSON, or two-transaction Scene→formulation partial success is forbidden. If merged Slice 8 cannot expose a same-transaction seam without semantic redesign, implementation stops.

## 11. Authorization / Consent / Privacy

Every read/write uses existing authorize plus RLS. Client Family, Case, Person, node and refs are untrusted.

Ordinary Assessment progression requires current primary open Case.

Invited/active participants do not gain Assessment read/write rights merely through Case participation. Access requires an existing approved purpose/visibility contract; otherwise deny.

Negative matrix includes:

- cross-Family;
- cross-Case;
- wrong Person/subject substitution;
- wrong participant;
- revoked participation;
- wrong visibility;
- wrong purpose;
- stale primary authority;
- cross-Case Evidence/artifact refs.

01004 supplemental consent cannot satisfy unrelated Consent. Revocation blocks future affected processing but does not erase history.

## 12. Safety / Compliance

Ordinary mutation order preserves independent gates:

Authentication → Authorization/Consent context → Safety → Compliance → domain preconditions → business effect.

Safety:
- use merged Slice 9 ordinary-progression guard inside caller transaction.
- held Case makes no ordinary node progress, no A2010/A3000 activation and no fake success.
- Slice 12 does not implement EnterSafetyHold/ResolveRisk.

Compliance:
- use merged Slice 10 server-owned feature descriptor and evaluator.
- no client feature code.
- missing/ambiguous/blocked policy or unsupported required obligation fails closed.
- infrastructure failure remains infrastructure failure, not ALLOW/BLOCK fabrication.
- record exact feature/revision/policy provenance needed by owner contract without logging private answers.

## 13. Idempotency

Reuse the single existing idempotency infrastructure.

Mutation identities conceptually cover:
- Assessment start/resume, reusing Slice 8 owner command identity when that is authoritative.
- Scene node response.

Scope remains actor + command_type + idempotency_key.

Fingerprint contains canonical request semantics: Case id, node code where applicable, expected package/revision, expected Case version where owner requires it, and structured response. Mutable server state is not inserted into the request hash.

Behavior:
- same key/same payload → original replay.
- same key/different payload → conflict.
- concurrent same-key → one business execution.
- in-progress work never returns fake success.
- failed transaction leaves retry possible.
- replay duplicates no Evidence/artifact/event/formulation/state.
- authorization is re-established before replay; key is not an access token.
- business commit and idempotency completion are atomic.

No second idempotency table/store.

## 14. Concurrency

Use expected node revision plus owner Case/package expectations where applicable.

Required races:

- same-node double submit;
- mutually exclusive branch submit;
- primary switch;
- Safety transition;
- Consent change/revocation;
- Compliance policy/effective snapshot change;
- package/version drift;
- Problem Formulation/reassessment transition;
- duplicate A2007/A2010 artifact creation.

Rules:

- compare-and-set increments revision exactly once.
- one legal writer wins.
- stale writer returns stable conflict/block.
- no last-write-wins overwrite.
- no two current mutually-exclusive branch outcomes.
- current package binding cannot split.
- stale pre-lock/pre-gate snapshot cannot produce success.

## 15. Atomicity / Fault Injection

Depending on node, one successful transaction may include:

- Evidence;
- A200401 marker metadata;
- Scene artifact;
- node state/revision;
- routed next projection;
- Case/Scene event;
- business audit;
- Problem Formulation handoff;
- idempotency completion.

Inject failures at minimum:

1. after Evidence write;
2. after marker construction/write;
3. during artifact insert;
4. after node CAS before next projection;
5. after router decision before audit/event;
6. during PresentProblemFormulation;
7. after audit/event before idempotency completion;
8. during idempotency completion.

Every injected failure must roll back the whole business result. Forbidden partial states include Evidence without node completion, node completion without required artifact, route advance without required consent, formulation phase advance without formulation write, or idempotency success after business rollback.

## 16. API Surface

For FR-023 / V1-D15, deliver the complete frozen preparation text and five-question test notice before the five A4001 product-comprehension statements through the authorized reached-node read. Reuse the existing versioned Phone Contract asset and the ordered Boolean response accepted by the existing command. Verify the wrong attempt, public feedback, retry and A4002 transition on the ordinary dual-track flow.

Only:

- POST /api/v1/cases/:id/assessments.
- GET /api/v1/cases/:id/scene.
- GET /api/v1/cases/:id/scene/nodes/:nodeCode.
- POST /api/v1/cases/:id/scene/nodes/:nodeCode/responses.

POST assessments:
- start/resume only.
- path Case id is untrusted until authorized.
- mutation uses existing idempotency contract and owner-required expected Case version.
- client cannot choose Family/package/phase.

GET scene:
- authorized current projection and visible artifacts only.
- no mutation/idempotency.

GET node:
- Manifest-known node lookup only.
- server validates authorization/reachability.
- A200401/fabricated node fail.

POST response:
- structured response only.
- requires Idempotency-Key and expected node revision plus any owner-required Case expectation.
- client nextNode/feature code/Family/package selection is never authority.

Responses expose enough for safe rendering: Case/version, package version, current node/source identity, node status/revision, authorized visible artifacts, server-owned route reason, downstream availability and refresh/conflict state.

Stable error classes distinguish anti-enumerated unauthorized/not-found, validation, fabricated/A200401 node, unreachable/wrong phase, stale package/Case/node, Safety, Compliance, Consent, approved instrument unavailable, downstream unavailable and infrastructure failure. Map to existing canonical HTTP vocabulary rather than duplicating meanings.

No hidden/test/bypass/public route-mutation route.

## 17. Correction / Reassessment

Ordinary correction is legal only through Manifest-approved re-entry.

Correction:
- writes new Evidence using existing supersedes semantics;
- keeps old Evidence;
- appends artifact revision;
- increments current node revision;
- recomputes derived current projection;
- preserves audit history and original uncertain/declined values.

Formal reassessment remains Common Core-owned:
- POST assessments cannot reset history.
- use authoritative reassessment command.
- preserve Evidence/artifact history.
- reopen only Manifest-permitted work.
- update current projection by revision, not destructive delete/truncate.
- package rebind, if required, is atomic and owner-authorized.
- no direct phase reset.

## 18. Observability

Business audit metadata is sufficient to reconstruct:

- case_id and family_id;
- actor identity per existing audit contract;
- package version;
- node/source node;
- prior/new revision;
- route reason;
- Evidence/artifact refs;
- idempotency outcome;
- Safety/Compliance block class;
- Problem Formulation handoff;
- artifact type/revision;
- timestamp.

Operational logs must not copy raw private narrative, full Assessment answers, hidden consent/policy evidence or full artifact content. Logs/metrics must not become a shadow family-data store.

## 19. Verification Strategy

Required suites:

- Unit: node input validators, artifact/marker builders, triage guards, deterministic summaries.
- Domain: state/revision/ref invariants, A200401 marker-only, no invented route.
- Service: start/resume/read/complete/handoff/correction/error mapping.
- Repository: CAS, package binding, ref integrity, artifact append-only.
- Migration: fresh bootstrap + upgrade from then-current main.
- RLS: ENABLE/FORCE, grants, no-context deny, cross-Family deny.
- Contract/OpenAPI: all four routes, DTOs, errors, no hidden route.
- Integration: all canonical branches and owner gates.
- Idempotency: replay/mismatch/concurrent key/failed retry.
- Concurrency: all races in section 14.
- Fault injection: all points in section 15.
- Security negative: cross-Family/cross-Case/participant/visibility/purpose/client authority attacks.
- Scope negative: no A3000+, AI/RAG/scheduler/second Scene/second manifest/second Evidence/idempotency truth.
- Governance: Frozen Spec/Docs unchanged.
- Exact-head CI: repository-native full canonical checks.

Named mandatory regressions:

- A200401 negative-node.
- 01004 decline and consent isolation.
- 01000 no-invention.
- Unknown provenance fidelity.
- A2004–A2009 branch fidelity.
- A2007 artifact with no scheduler.
- A2010 summary with no A3000 runtime.
- fabricated and unreachable node.
- client nextNode attack.
- cross-Family/cross-Case Evidence.
- participant escalation.
- same-node concurrency.
- primary-switch race.
- atomic injected failure.
- PresentProblemFormulation handoff.
- full no-model canonical fixture.
- Integrated Triage 22-case matrix: 01002/01003 Missing-vs-Conflict, both-F, direct-impact Missing/Conflict, A2001/A2002/A2003 positive proofs, duration-only, no-normal-proof, no-default and repeat determinism.
- explicit proof that identical authoritative fixtures produce identical outcomes with zero LLM/RAG/network-classifier truth calls.
- scope negative.

The full canonical fixture traverses all intended Slice 12 branches without LLM, RAG, network routing or fake downstream runtime.

## 20. Governance / Static Guards / CI

Static/governance review must fail if Slice 12 adds:

- second node-manifest or node-registry;
- API-side route table;
- numeric next-node inference;
- client nextNode authority;
- A200401 node/route;
- Assessment/answer truth table;
- per-node service/table architecture;
- second idempotency store;
- direct problem_formulations SQL;
- duplicate Safety/Compliance policy logic;
- A3000+ runtime;
- scheduler/pg-boss/notification runtime;
- AI/RAG/model imports in Assessment routing;
- XState/workflow/rule DSL.

CI must preserve repository-native governance/static/type/unit/domain/DB/RLS/contract/integration suites and add only minimum discovery required for Slice 12 suites. Do not weaken an existing guard to make Slice 12 pass.

## 21. Implementation Order

1. T1201 Authority/dependency gate.
2. T1202 merged owner/interface reconciliation.
3. T1203 migration/schema/RLS.
4. T1204 contracts/authorization/errors.
5. T1205 repository.
6. T1206 pure projection/artifact domain.
7. T1207 Assessment start/resume.
8. T1208 reads.
9. T1209 generic node completion.
10. T1210 A1001/01002/01003.
11. T1211 A2001/A1000/A2002/01005/01006.
12. T1212 01004/01000.
13. T1213 A2003/A200401/A2004–A2009.
14. T1214 A2007.
15. T1215 A2010.
16. T1216 Problem Formulation handoff.
17. T1217 API/OpenAPI.
18. T1218 concurrency/idempotency/fault/security hardening.
19. T1219 acceptance/no-model/scope/governance convergence.
20. T1220 exact-head closeout and Audit 2 handoff.

## 22. Rollback / Migration Concerns

Migration is additive and uses next available order after T1202 reconciliation. Never edit a historical migration.

Before production data exists, application rollout can stop using new routes while additive tables remain. After real data exists, do not drop Scene tables merely to roll back application code; preserve Evidence/artifacts/audit history and use forward remediation.

Migration tests must prove clean bootstrap, upgrade from exact then-current main, RLS/grants, owner/runtime role separation, no sequence collision and preservation of prior shared CHECK vocabulary.

## 23. Pre-Development Audit 1 — Narrow Reconciliation

Previous Audit 1 remains FINAL PASS and is preserved; this final closeout only revalidates dependency truth, PR #35 blocker closure and the Implement Gate.

Results:

- Authority consistency: PASS.
- Scope isolation: PASS.
- Frozen capability / node identity unchanged: PASS.
- Spec ↔ Plan: PASS.
- Plan ↔ Checklist: PASS.
- Checklist ↔ Tasks: PASS.
- FR-001–FR-022 coverage: 22/22 PASS.
- Original Acceptance 1–36 coverage: 36/36 PASS.
- Integrated Triage Authority Matrix coverage: 22/22 PASS.
- Combined mechanical acceptance coverage: 58/58 PASS.
- Owner boundaries: PASS.
- Slice 11 sole node-manifest/routing ownership: PASS.
- Evidence Core substantive truth ownership: PASS.
- Slice 8 Problem Formulation ownership / same-transaction seam: PASS.
- Slice 9 Safety Hold ownership: PASS.
- Slice 10 Compliance ownership: PASS.
- Consent single-owner capability: PASS.
- Integrated Triage determinism: PASS.
- Missing / Conflict uniqueness: PASS.
- 01002 / 01003 priority order: PASS.
- both-F precedence / Evidence preservation: PASS.
- A2001 positive proof / no default: PASS.
- A2002 positive proof / no general-missing sink: PASS.
- A2003 positive proof / no duration-only: PASS.
- Normal-outcome mutual exclusivity: PASS.
- Exhaustiveness / fail-closed: PASS.
- No professional threshold invention: PASS.
- No LLM/RAG/classifier truth ownership: PASS.
- A200401 negative: PASS.
- 01000 no-invention: PASS.
- A2007 no-scheduler: PASS.
- A2010 no-A3000 runtime: PASS.
- Authorization/RLS/idempotency/concurrency/atomicity boundaries: PASS.
- Production code mutation by reconciliation: 0.
- Docs mutation by reconciliation: 0.
- Open Product Decisions: 0.
- Open Planning Decisions: 0.
- Scope Drift: 0.

Audit 1 verdict: **FINAL PASS.**

## 24. Current Dependency Re-Audit / Implement Gate

Revalidated against origin/main ac3e6212c06781a8597af5928a08c62a24623889:

- Slice 8 runtime PR #26: MERGED.
- Slice 9 runtime PR #28: MERGED; PR #29 remediation: MERGED.
- Slice 10 runtime PR #30: MERGED.
- Slice 11 runtime PR #31: MERGED.
- Slice 8 caller-owned same-transaction seam PR #32: MERGED and present in main.
- Consent 01004 owner capability PR #33: MERGED and present in main.
- Integrated Triage Authority PR #34: MERGED / CLOSED and reconciled.
- current Docs blobs: exact as recorded in §1.
- approved 01004 disclosure authority: **PRESENT / PASS via PR #35**.
- production default supplemental-assessment disclosure authority: fail-closed.

Dependency truth classification: **RECONCILED TO CURRENT MAIN.**

Implement Gate: **OPEN.**

Previous blocker: **CLOSED**. PR #35 provides the approved 01004 supplemental-assessment disclosure authority; Slice 12 must consume it through the existing Consent owner seam and still may not invent disclosure content or a second authority.

## 25. Planning Freeze

Plan: COMPLETE — NARROW RECONCILED.
Checklist: COMPLETE — NARROW RECONCILED.
Tasks: COMPLETE — NARROW RECONCILED.
Audit 1: FINAL PASS — PRESERVED.
FR Coverage: 22/22.
Acceptance Coverage: 58/58.
Open Product Decisions: 0.
Open Planning Decisions: 0.
Docs mutation: 0.
Production code mutation: 0.
Scope Drift: 0.
Final Development-Start Gate: PASS.
Implement Gate: OPEN — READY FOR SLICE 12 DEVELOPMENT.

## Phone Use Contract release follow-up

Keep the existing route, authorization and RLS contracts. Resolve the initial static publication proof outside locks. Reuse the current Case gate under the existing Family and Case locks, and compare the current active Contract to the one used to resolve FAQ approval. Acquire the existing Staff Account serialization lock, resolve the same external publication again under the release locks, and reject any change, withdrawal, or lookup failure. Limit each publication lookup to one second and signal cancellation so an unavailable external authority cannot hold the release transaction indefinitely. Finalize the exact Staff assignment and time windows using the database clock after the final resolution. Use the existing Compliance evaluator before returning saved simulation text. No database schema or public API changes are required for these checks.

Use the PostgreSQL-backed route suite to demonstrate rejected unscoped proof, qualification timing and scope, concurrent Staff revocation, publication withdrawal, publication and qualification expiration, a stalled publication lookup with successful recovery, concurrent Safety Hold, and supported and blocked replay under the live Compliance decision. Verify the unchanged public contract and the implementation ownership gate.

### A2001–A2003 family content delivery (Phase 2, T1211 / T1213)

Register the exact V1 product table rows in the existing Scene content registry. The authorized sparse node read delivers the A2002 explanation and a single choice using the values consumed by the existing response command. A2003 delivers the four source questions and the observed-effect field required by V1-D04. The GET binds each label to its existing response key and answer format, including the accepted unresolved states. For `DURATION_MINUTES_PER_DAY`, submit `{ state: 'KNOWN', minutesPerDay, certainty }` with minutes from 0 through 1440 and certainty `EXACT` or `ESTIMATE`. For `TEXT`, submit `{ state: 'KNOWN', text }` with 1 to 2000 characters. For an unresolved answer, submit only `{ state }` using one of the returned unresolved states. The existing response and unresolved-answer contracts continue to govern capture. Verify each A2002 selection through normal Case creation, triage, node read and response on PostgreSQL.

Render the first A2001 invitation from `question` and its choices from `question.options`. Use `explicitIntentSubmission.acceptedValues` for a submission when the parent explicitly states their intent. Derive the accepted values from the `A2001ChoiceResponse` validator at the command boundary. Keep the lack of a recorded repeat explicit in `missing`.

#### A2001 conversational continuation — implementation prerequisites

The current public message command commits user text, audit and idempotent receipt. Keep that receipt and raw message semantics. The public Scene node read projects the initial invitation and the existing explicit-intent validator. Wire the continuation through the shared message execution owner only after the persisted message and current Safety outcome are available. Validate and apply task decisions using the approved Phase 3 runtime and response release. Slice 28 supplies route metadata; Slice 29 owns authorized context. Neither should own A2001 route state or store a second copy of released responses.

The Slice 12 consumer needs server-verified references to the current Case and A2001 visit, authenticated caregiver and message, the separately validated decision (resolved intent or unclear), and the committed, actor-scoped repeat release when present. Bind second-turn classification to a distinct reply to that exact release. Any public correlation value can only locate a server-owned release; the server verifies its scope and currency. Approval, application and release are separate facts. A server release receipt must come from the actual response delivery path, and a later authorized answer can establish response correlation. Neither receipt alone proves that a person read the response. Deduplicate per current visit and caregiver under the existing Case/Scene serialization and compare versioned receipts before advancing. Replays cannot repeat the decision application or issue a fresh repeat. Reject stale/cross-actor references and keep the read side-effect free.

Register any necessary production path before implementation. A possible Slice 12 surface consists of a Scene-local dialogue service, one migration for the minimal visit/turn references, and the existing Scene read/contract. The generic runtime owns message intake, Safety, decision and response persistence, version checks and release, so defer physical foreign keys and the exact public correlation shape until those contracts are approved. Reuse the authorized release / resume transport if it can prove correlation. Use the existing A2001 scene routing command after the explicitly chosen fallback action. Verify the generated OpenAPI and mini-program transport if the public shapes change.

The planning prerequisites are a current Safety result for the ordinary-message ingress, an approved intent-decision schema and assessment route, and a supported repeat release/retrieval path with a durable, scoped receipt. No existing Case message receipt or node-read count meets any of these. Phase 2 can exercise the entire deterministic sequence using a trusted no-model decision fixture through the real storage and delivery path. Runtime behavior for open-ended replies requires the approved Phase 3 path with actual task execution, decision validation, release and relevant eval evidence.

## FE-012 current phone-use agreement versions

1. Use the existing contract Route, domain repository and RLS policies. Read the unique ACTIVE and unique DRAFT/PENDING_CONFIRMATION slots in the authorized Case snapshot. Exclude PAUSED and SUPERSEDED from both slots.
2. Use the current caregiver scene-read and exact child party/participation checks for visibility. Derive execution eligibility from the existing A4011 lifecycle, review, scope, Compliance, dependency and child-participation rules. Use the authorized child contract scope for server-side checks. Keep historical write paths and professional support checks in their existing owners.
3. Publish the typed `GET /api/v1/cases/{id}/digital-use/contract/current/versions` read in the existing phone contract OpenAPI artifacts. A companion route keeps the legacy `GET /contract/current` operation, single DTO response and generated client type compatible. Both slots use the same repeatable read transaction and the existing scoped manager or exact child party read. The active slot adds a distinct execution result. A read with neither authorized slot returns the existing not-found outcome. Verify against real HTTP on PostgreSQL 18 with the application role, including pending, atomic activation, review, Safety Hold, withdrawal and cross-household denial.


## FE004 product facts planning — 历史 PROPOSED 输入（2026-12-02）

> 以下2026-12-02草稿及隔离实验原文仅供追溯，不再裁定B04准入、文案、验收或待决项。B04的唯一有效增量计划是本文末尾2026-12-04 Planning AI 2区段；历史实验没有在本次重新执行。

原012的FR-FACT-01–06增量；承接Base正式Main 25d7c753933861bf37f06c15ace2fea7d3a43aee（保留#332手机合约、#333照护计划、#299规划/归属及历史台账；复用已审f7ba183e三文件Proposed）。未正式Freeze/实施，现有R07断言不因本计划自动失效。Node26.13.0/ESM/Fastify、Zod4、生成OpenAPI、PostgreSQL及确定性Scene规则保持；不加依赖、迁移、诊断/评分/专业阈值或UI。

### 1. 最小交付与审定顺序

先收敛A1001产品事实说明、字段映射及强类型单源，独审采用后再按原Scope012准入实施；01002/01003只保留各自现行受审范围及门禁，不在本增量重新审定、不作为A1001许可的搭车开放。真正专业问卷与解释仍等待原真实专业包。不得直接提交隔离candidate中的body，它是产品给开发者的说明，不是家长文案。

家长文案候选（仅待根审核，非新增量表题）：

> 先了解孩子现在用哪些数字设备。也可以填写你了解的孩子年龄。请分别告诉我们，最近两周平均每天用于学习、必要联系和娱乐的时间，以及是否影响睡眠、学习或必要事务、日常线下活动。时长可以填写估计值；不清楚或暂时不想回答的项目，可以如实选择。

单页事实控制的标签/单位只投影下面现有字段；不将上述说明加工为专业分数或干预结论。产品contentVersion与真实Authority blob/section绑定，不称Professional Approved；本轮不冻结实际新版本号或直接采用隔离-candidate身份。

### 2. 真实字段/来源映射（现有约束不变）

| 数据位置 | 用户事实/现有约束 | 来源与防误用 |
|---|---|---|
| reportedAgeYears（可选） | 用户所了解的年龄；沿现有校验 | USER_REPORTED_EVIDENCE_ONLY；不覆盖Compliance Profile或授权年龄 |
| devices | PHONE/TABLET/COMPUTER/GAME_CONSOLE_OR_DEVICE/OTHER_RELATED_DIGITAL_DEVICE，至少一项，既有去重 | 电脑/游戏设备不丢；OTHER只用于已知相关设备，不能代填未知 |
| purposeDurations.learningResearchHomework | 最近两周学习用途平均每日分钟 | KNOWN要求minutesPerDay与EXACT/ESTIMATE；数值0–1440为现有输入边界，不是专业阈值 |
| purposeDurations.necessaryContact | 同期必要联系 | 独立记录；不并入娱乐或只报总数 |
| purposeDurations.entertainmentGamingVideoSocialNonLearning | 同期娱乐/游戏/视频/社交等非学习用途 | 同一DurationAnswer结构，保留未知/拒答等UnresolvedState |
| functionalImpact.sleep / studyOrNecessaryAffairs / realWorldActivityDisplacement | KNOWN的impacted布尔，或现有未解决状态 | 记录家长报告，不由模型替其判断 |
| totalDuration（可选） | 原DurationAnswer摘要 | 不单独支持有无问题/是否干预结论 |
| historicalDurationBand（可选旧字段） | 首批不新增控件；保留原A–D及6–18适用校验 | 不回退旧请求合法性，不造6岁以下band，不能单独判断 |
| actor/target/Case及来源 | 后端既有事务/recordTargetStatement产生 | A1001Response没有source请求字段；不得照搬隔离映射表的概念source为客户端可写字段 |

### 3. 强类型单源：明确工程路径，暂不实施

在现有packages/contracts/src/digital-use-assessment-schemas.ts导出既有A1001Response及必要的同文件Duration/Impact/Unresolved依赖和推导类型；服务digital-use-node-semantics.ts仅import并调用同一schema，删除私有重复声明而不改合法值/normalization/跨字段校验。不要创建新通用框架、复制A2003 interview或让前端私造权威schema。

在现有apps/server/api/src/openapi-spec.ts从同一A1001输入schema登记命名组件，再沿原生成链生成两份openapi文件，前端后续只能消费该组件推导的请求类型。现有转换器默认io=output/unrepresentable=any，对含devices transform的schema不可直接套用；本组件必须验证输入结构可表达且不是any/空schema，保留additionalProperties=false、state联合及单位/枚举。superRefine等不能由静态类型表达的限制仍由服务端同一schema执行，不能因JSON转换而删除。优先只登记专用组件并保留现有responses泛型外层和旧payload，不额外创造公开表单元数据、路由或手写第二套约束。若现有工具不能无损发布有效输入结构，停在合同技术阻断交根审核，不偷偷退成any或猜前端shape。

已确证技术预检（合成隔离证据，非正式合同发布）：在准确d496上直接复用原单源recipe，声明来源blob60e512ab63f2ece1e634ac12c9a15db93daf5f50、声明SHA256 f975c19309a78890c18197f5c01d11c0c48080290e630be0b7f42d4be0f7ed75保持。沿现有contracts单源导出、服务import、原helper默认output且仅A1001具名输入用input，可由原生成入口产生非any输入，保留transform/superRefine；API编译与8个正反编译预期成立。65路径/66操作及124递归引用均保留，generic responses不缩窄，旧TS paths/operations文本不变。

必须同时保留两阶段结果：仅3源码+2生成件时原openapi:check因新增组件未登记冻结contracts并集而FAIL；另一个Proposed隔离候选只在现有specs/012-digital-use-assessment-runtime/contracts/digital-use-assessment-api.openapi.yaml登记同一Zod生成的A1001Response输入组件后，原生成入口/原openapi:check PASS，3+2文件逐字未改。源码+生成patch SHA256 d85d4d607dbaf64ecce1770a4262ab077698b1bf0228faa2950cc2b695118e8e，单YAML patch SHA256 14395ff4e6160340e7ece7d5de79dfdeda8d190b3e071ba26a1a7ff2d3f18a72；这些是本地合成审阅证据，不是正式Git Head、Freeze、产品发布、PG/HTTP/微信或专业批准。后续正式授权范围必须包括此既有合同投影的单组件同步，不能放宽checker来跳过。当前规划候选没有将上述实验源码、生成件或YAML带入diff。

### 4. 01002/01003既有受审边界（本轮不新增审定）

- 两节点继续各自现行受审范围、题面用途和正式许可门禁；本A1001事实采集增量只引用其正式回交，不新增两题用途裁决、内容版本或题面发布任务，也不等待两线另行审定才规划本事实范围。
- 01002保持同一产品blob139cbe39153fcc5303b46a9d0f2b77e37a547030的原A–F、最近两周、最多两项、A非排他及含F优先；01003保持原A–F、单项及01006路由。双F仍01005优先并保留双方来源。
- 不重写用户选项，不把F或“叛逆”等升级为诊断，不新增关系分数、筛查阈值或专业解释。A1001产品事实许可不替代两节点或真正专业内容的各自许可；未获批准内容继续原UNAVAILABLE门禁。

### 5. 正式路径与共享writer

现有registry明确012拥有digital-use-node-semantics.ts、digital-use-assessment-schemas.ts；scene包、OpenAPI源与两生成件为有限共享归属，012在允许列表。注册表不是当前写入锁。本轮只改012 spec/plan和规范tasks.md的新增Proposed区段；旧tasks前缀/证据逐字保留，不另设任务入口。未来最小实现候选涉及上述现有生产文件、适用合同投影与已有R07/内容集成测试；独立A1001/schema防护测试沿tests/scenes或contracts现有目录实现，实际有限路径由实施绑定和准确Main验证，不改registry来自授权。

#332/#333/#299均已合入当前正式Main 25d7c753933861bf37f06c15ace2fea7d3a43aee；#299仅规划/归属，不视为真实Context Builder实现。保留#332的ACTIVE/open revision双槽读取、执行资格与旧读取兼容，以及#333的照护计划精确读、feasibility与confirm命令；不再把#333旧draft/共享窗口记作仍在途。正式tasks中的T1225归#332，本Proposed继续T1231–T1236，历史tasks前缀全字节不变。当前三文件只增规划和真实技术证据，不写生产、合同YAML或共享OpenAPI。未来实施按届时Main协调唯一生成writer，从源再生并保留所有现行operation，不能覆盖回旧文件；Registry归属不是本轮写入授权。

采用现行.specify/README.md的Mode A组织候选：既有012及允许共享路径已在正式Main归属内，本三文件作为同一独立Draft的规划阶段，由总负责人按已获窄事实规划提交授权复核提审，不冒称Mode B准入、另开Ownership授权或已冻结。本轮窄事实规划范围已获同意，但尚无正式Spec Freeze；Planning AI 1需完成相应澄清并明确Spec Freeze；Planning AI 2按Checklist/Tasks/Analyze完成Audit 1与Planning Freeze，绑定实际Spec/Plan/Checklist/Tasks及适用验收合同的准确Blobs；阶段记录按既有PR评论/复审记录方式办理，本轮不发评论。旧012的Audit1/Implement Gate只保留旧范围，不能覆盖本增量；实施仍须Owner独立开发授权，后续精确候选交新的独立AI做Audit2及自动门禁，Owner另决合并。

### 6. 验证与冻结清单

先保留旧R07/Scenario38证据：隔离13schema检查成立；原R07两文件20项中19pass/1fail，失败就是A1001 must be UNAVAILABLE。该结果只说明旧规划将事实与专业按整节点合并；不是将失败重命名为PASS。本规划已在spec现行§12.8和Scenario38锚点明确当前保护与待审目标。应在Spec/Planning Freeze前将这一唯一窄验收及文案/映射交独审并定稿，Freeze绑定实际Blobs；不能先Freeze再由实施者自行改验收。后续另获实施授权后，代码与R07-REG-04/R07-CONTENT-03才依该冻结矩阵同步：A1001事实正例和临时不可用负例、01002/01003/01000及专业扩展负例、授权/版本/来源与原子回归。不删除保护，不改本轮之外的冻结验收。

验收必须覆盖：家长body无内部指令或诊断；原字段与共用schema/生成type一致，输入schema不退any；非法diagnosis/professionalApproved/source/score等字段被拒且零写；三用途、UNKNOWN/DECLINED/ESTIMATE、设备去重、旧band与under6负例保持；无权/跨案/错误target/包版本/node revision/Safety/Consent/Compliance拒绝；事实读不授权提交；旧幂等/重放/Scene路由/双F优先与不足冲突不变；真正专业问卷无批准仍不可用。JSON类型不能单独证明来源或专业批准。

真实PG/HTTP测试与官方静态/类型/合同/全量CI由获准实施线运行并绑定准确Head，独立Audit2与Owner merge仍分离。前端正式合同、宿主/设计/微信验收在后续获准同步线做，不用本规划或旧13项替代。当前至少等待A1001最终文案/单源组件方案的独审及Freeze、共享writer窗口与正式下游准入；01002/01003继续各自现行受审范围，不在本线新增裁决；不得据旧“IMPLEMENT GATE OPEN”标题声称本增量可实施。

## FE004 / B04 A1001 — Planning AI 2（2026-12-04）

**范围：原PR #339 / codex/fe004-a1001-facts-planning / Scope012 / Phase 2。Planning Freeze；Owner开发授权 NOT OBTAINED，IMPLEMENT BLOCKED。** 本区段覆盖FR-FACT-01–06，不继承本文旧范围的IMPLEMENT GATE OPEN，不另开重复规划、Ownership或实施线。

### B04-P1 冻结输入与工程事实

- 审阅输入Head：`5f921700834bb7b59ce9603b02a8277d06500797`；本地origin/main及已含Main基线：`d7ae2d18dfe057afba55e3f16a14035540fe7480`。本次不宣称重新查询远端或重新验证Main CI。
- 精确Spec Blob：`58d1490ceb0ef8151953ff14e67bb17b0319f5de`；Planning AI 1 Spec Freeze：<https://github.com/pyxm1618/xiaoshuyin/pull/339#issuecomment-7409359661>。本次spec.md零修改；唯一验收为Scenario38 B04-38-A–G，§12 API item 8及FE004段落引用同一矩阵。
- 四份Authority沿用冻结Spec中的精确Blobs：总产品`97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29`，总体架构`f2e1589e3f87d1970f5ce342887fc7d3bf95dee4`，V1产品`139cbe39153fcc5303b46a9d0f2b77e37a547030`，V1技术`f84ed89710bf040500f520e5b6e82362c2cd5a26`。产品§文档使用规则5–7、A1001:858–885、01002/01003:889–940及技术§7.2/§12.2–12.3/§27–28/§38为本增量依据。
- 按#341直接采用Owner咨询师Word原稿：`Docs/reference/沉迷手机_需求文档.docx` blob `bdddb923344b1ded34f846ab30333f53b34c580f`，word/document.xml段落66–108及镜像92–125；两题原稿出处沿Spec保留。已有题目不是素材缺口；原稿旧设备排除及总时长路由不能覆盖产品修订。无新增专业判断、评分、阈值、发布、法务或授权记录。
- 继承#164/#185/#290/#294/#307/#308的既有runtime、来源、路由、读策略及合同，不以规划重做它们。保留#332手机合约双槽/执行资格/旧接口及#333照护计划operations与组件；#299只作为其真实规划/归属成果，不称Context Builder交付。
- 已核实`digital-use-node-semantics.ts:87–147`私有schema与:319–401写入映射、`digital-use-assessment-schemas.ts:128–198/280–288`公开DTO、`digital-use-node-content.ts:316–336/413–465`静态resolver、`digital-use-assessment.ts:877–928/1002–1100`读投影。事实读不必新增服务分支或DTO字段。

### B04-P2 最小内容注册与可执行来源负例

1. 只在既有`packages/scenes/digital-use/digital-use-node-content.ts`登记A1001产品事实，采用独立`contentVersion = digital-use-a1001-product-facts-v1`；不得重指向全局`DIGITAL_USE_PRODUCT_AUTHORITY`或升级其它内容版本。
2. provenance固定为`Docs/V1产品需求.md`、`v3.9`、`139cbe39153fcc5303b46a9d0f2b77e37a547030`、`sectionHeading = 原始需求正文镜像 / A1001`（精确定位该表行858–885）、与定义一致的独立contentVersion。正文逐字采用冻结Spec FR-FACT-01家长说明，`question = null`、无interview/quiz/form元数据；AVAILABLE返回`missing = []`，A1001 `targetCatalog = null`。
3. 注册绑定与内容定义分开为同文件的有限常量；在现有resolver的A1001分支实际执行小型纯TS校验，验证绑定存在、结构及精确document/version/blob/section/contentVersion，并验证定义与绑定contentVersion一致。Scene包未依赖Zod；不为该校验新增依赖、注册框架、远程加载器、数据库或通用资产平台。校验只接受已登记的产品事实用途，不接受客户端专业批准/替换正文。
4. 可验证入口：现有`resolveDigitalUseNodeContent(nodeCode)`保持旧调用兼容；可增加仅供服务端模块调用的可选A1001注册绑定参数（`unknown`，默认同文件注册常量，显式null表示缺失，不能用null合并恢复默认）。HTTP不暴露该参数。所有A1001调用，包括测试传入的坏绑定，都走同一校验分支；其它节点不受参数影响。
5. 失败使用现有UNAVAILABLE形状，不抛造成功：body/question/authority/provenance均null。缺失/结构错误/来源不匹配采用现有`NODE_CONTENT_NOT_REGISTERED`；版本缺失/不匹配采用现有`APPROVED_CONTENT_VERSION`，reason明确是“A1001产品事实内容版本”，不是专业批准。两类同时出现时按注册、版本顺序列出实际缺项；只有版本错时不捏造来源缺项。测试逐项比对完整missing对象，不只断言length或truthy。该映射是Scenario38 B的工程细化，不新增验收。
6. 先写RED：缺绑定、畸形对象、错document/version/blob/section、空/错contentVersion、定义/绑定版本不同；正例检查精确body及来源。后续实库HTTP负例可按现有Vitest模块spy/mock模式将注册绑定参数送入**实际resolver**，不mock成预造AVAILABLE/UNAVAILABLE、不替换授权/数据库/响应投影。集成测试证明其真实read投影为UNAVAILABLE/null来源且零业务写；无绑定注入公共路由，不依赖改冻结常量来假测拒绝。
7. 01002/01003/01000及未注册节点完整原missing投影、旧可用性和版本保持；不能把A1001失败继续归因为咨询师作者/资质缺失。专业扩展请求在原严格输入校验被拒，不给专业维度、评分或建议新增产品许可。

### B04-P3 A1001请求输入单源与生成投影

- 在既有`packages/contracts/src/digital-use-assessment-schemas.ts`导出`A1001Response`及`A1001ResponseInput = z.input<typeof A1001Response>`；必要的Duration/Impact/Unresolved依赖同文件复用。`packages/contracts/src/index.ts`已有export-star，不需改入口。服务只import同一A1001Response，保留原safeParse、devices transform和年龄/band superRefine。若搬移共享依赖，原01002/01003/A2003等消费者必须继续使用等义schema，禁止顺便改语义。
- 单源的字段、标签、单位及支持状态逐项遵从冻结Spec“真实字段限制”表；不新增请求source、impact certainty、设备未知state、历史band控件、总和约束或最低年龄门禁。请求输入与parsed output分别核验：重复设备输入合法且输出去重；来源仍由recordTargetStatement产生，未采集/拒答不补值，reportedAge不覆盖Profile。
- `apps/server/api/src/openapi-spec.ts`登记唯一`components.schemas.A1001Response`。原helper默认`io=output`继续用于旧组件；仅该组件调用同一Zod转换器时用`io: input`、`unrepresentable: throw`，去除`$schema`，保留strict/additionalProperties、联合、枚举和数值边界。不要全局改输出IO，不手写JSON schema，不用any掩盖transform。superRefine不能靠JSON/TS表达的年龄-band关联在原服务端schema继续执行，测试必须证明。
- 正式原入口`scripts/openapi-generate.mjs`生成`packages/generated/openapi.json`及`openapi.d.ts`，后续前端消费`components['schemas']['A1001Response']`；保留CompleteDigitalUseNodeRequest的generic response外层、所有paths/operations/status、旧客户端合法调用，不把专用组件伪称新的公共路由。
- 同步既有`specs/012-digital-use-assessment-runtime/contracts/digital-use-assessment-api.openapi.yaml`：只新增同源生成的A1001Response组件（可用JSON-as-YAML序列化，不手写另一套约束），其余组件/operations不改。现有checker的冻结并集要求此投影；不得编辑checker、扩大豁免或删除比较。该合同目前blob `e8800a2073df838e084461b162c9bd6a1ac4a58b`，本次只读，不直接修改。父阶段记录将其列为未来授权的有限合同增量；实施中改变其余冻结合同时退回规划。
- 在已有domain测试验证生成JSON组件与同源`z.toJSONSchema(...io=input...)`结构一致、非空object/非any；已有类型检查配合测试文件的编译正/反例（`@ts-expect-error`）验证生成组件输入可用，运行schema反例验证缺certainty、非法source/score/diagnosis/professionalApproved及cross-field限制。类型检查不能替代服务校验或实库来源验证。

### B04-P4 有限路径与单writer

Ownership只读快照blob `76a75edcfc986e1da1525fd6f47f00afa30a5dfd`；最长匹配已在Main授予012如下路径，采用README Mode A，同一PR #339继续规划后等待Owner授权。不改注册表自授权。

| 未来实现路径（全部既有文件） | 精确registry rule / 责任 |
|---|---|
| packages/contracts/src/digital-use-assessment-schemas.ts | digital-use-assessment-contract / FEATURE 012 |
| apps/server/api/src/services/digital-use-node-semantics.ts | digital-use-node-semantics / FEATURE 012 |
| packages/scenes/digital-use/digital-use-node-content.ts | digital-use-scene-package / SHARED，含012 |
| apps/server/api/src/openapi-spec.ts | shared-openapi-composition / SHARED，含012 |
| packages/generated/openapi.json | shared-generated-openapi-json / SHARED，含012 |
| packages/generated/openapi.d.ts | shared-generated-openapi-types / SHARED，含012 |

未来非生产增量有限为上述012合同YAML、既有`tests/domain/digital-use-assessment-evidence-semantics.test.ts`、`tests/scenes/digital-use/digital-use-node-content.test.ts`、`tests/integration/digital-use-content-contract.test.ts`、`tests/integration/digital-use-runtime-hardening.test.ts`及`tests/integration/openapi-runtime-drift.test.ts`中的B04验证。triage两文件只跑回归，默认不改；不得为让旧实现过关删除断言。现有read service、routes、index、manifest/routing、migrations、依赖、Docs、registry、checker及workflow均不在预计写集。新路径需求须停下回交，不扩本表。

Owner授权后，在共享生成窗口由一个指定writer基于届时真实Main和该分支源再生两件产物，同时同步该单组件YAML。记录writer、生成输入Head/Tree及差异，验证所有现存operations/schema/ref和#332/#333产物；不得拷贝历史实验生成件。注册归属不等于写锁；无窗口时只阻断共享写入，不另开重复PR。必要Main同步遵从README changed dependency/conflict/final merge window规则，不作行政性反复同步。

### B04-P5 任务顺序、验证命令与证据边界

顺序：T1231（冻结输入/范围复核，无实施声明）→ T1232（原schema拒绝/normalization先测，单源搬移）→ T1233（内容来源/版本先测，有限注册）→ T1234（真实PG/HTTP读写与门禁）→ T1235（共享writer与正式生成合同、R07同步）→ T1236（精确候选收敛/新独立Audit2交接）。生成组件检查所需的T1232验证在T1235再生后闭合；T1232不可提前勾完成。所有任务保持未勾。

| 未来验证命令 / 入口 | 必须观察的输出 |
|---|---|
| `bun run vitest run tests/domain/digital-use-assessment-evidence-semantics.test.ts tests/scenes/digital-use/digital-use-node-content.test.ts` | B04-38-A–E/G新增正反例、schema等义/去重/来源映射，无模型 |
| `bun run vitest run tests/scenes/digital-use/integrated-triage.test.ts tests/scenes/digital-use/integrated-triage-recovery.test.ts` | 原44+4用例及当前新增回归实际全跑；01002 A+F/双F/不足/冲突/无default不变 |
| `bun run vitest run tests/integration/digital-use-content-contract.test.ts tests/integration/digital-use-runtime-hardening.test.ts tests/integration/openapi-runtime-drift.test.ts` | PostgreSQL18真实应用角色/RLS + Fastify HTTP；正常start/read/submit，来源持久化、零业务写read、拒绝零部分副作用、重放/竞争及旧status一致 |
| `bun run openapi:generate`，`bun run openapi:check` | 同源输入具名组件、冻结YAML并集等价；check会再生文件，只能授权后在writer窗口执行 |
| `bun run typecheck`，`bun run guard:static` | 类型正反例、原架构边界；生成schema和TS不能替代superRefine |
| `node .specify/scripts/validate-governance.mjs`及正式Spec Governance workflow | 有限归属/绑定、Authority/历史task provenance及治理自测按原门禁 |
| `node scripts/verify-all.mjs`及六项exact-candidate CI | Static Checks / Unit Tests / DB Migration / Integration Tests / Contract / Spec Governance均核实真实输出与候选身份 |

实库用现有DB bootstrap/迁移及测试setup，不新增迁移或测试平台。区分业务零写与已有命令拒绝幂等receipt：拒绝不能产生assertions/Scene状态/Case变更/成功audit/result，既有拒绝receipt按原规则允许。read比较实际业务表前后快照，不以只检查返回值代替。集成正例必须经当前合法Case/问题陈述/Assessment入口取得A1001，不只用旧GOALS种子夹具冒充真实流程；保留旧夹具用于其原范围。跨Family/nonmember/撤权/错target/跨Case、旧Case/node/package期望、Safety/Consent/Compliance、并发与回放按现有锁序测试；不把mutation-only门禁加到GET。原稿题面存在与发布状态分别记录。

本次Planning AI 2新鲜只读测试：在输入Head运行上述domain+content+triage+recovery四文件，Vitest3.2.7实际`4 files / 66 tests PASS`（11+7+44+4）；这是**未实施B04的现有行为基线**，包括原A1001整节点UNAVAILABLE断言通过，不是B04验收完成。当前Node `v26.7.0` / Bun `1.4.2`不等于冻结Node26.13.0/Bun1.4.4；正式runtime/CI必须使用冻结版本。此次未跑PG/HTTP、OpenAPI生成/check、全量verify-all或远端CI，均NOT VERIFIED。历史隔离13项、19/20及checker红绿、patch哈希保持在上文历史段落，不伪称本次新跑或正式发布。

本次另作只读工程预检：从当前私有schema原文提取recipe并求值，`z.toJSONSchema(io=input,target=draft-2020-12,unrepresentable=throw)`成功返回strict object、必需devices/purposeDurations/functionalImpact、设备枚举/非空数组及Duration/Impact联合；未写源码、生成件或合同YAML。首次从仓库根执行因根包不声明zod而失败，改在既有contracts包上下文解析其已安装依赖后成功，无新增依赖。这证明当前转换器可表达输入结构，不等于正式生成链或生成类型验收。本次`node .specify/scripts/validate-governance.mjs`实际PASS；`git diff --check`通过，历史tasks前缀字节一致SHA256 `f0bf5ccc86402f824d37896f0cafd95ce6a0a03659c115d50ee0c9470ee16ab2`，四份Authority与Spec工作树Blob等于冻结输入。该本地结构治理检查不替代正式Ownership/provenance/保护规则及六项CI。

### B04-P6 Analyze覆盖与Audit 1

| 冻结需求 / Scenario38 | Plan工程覆盖 | Checklist / Task | 判定（规划覆盖，不是运行交付） |
|---|---|---|---|
| FR-FACT-01 / A、B、G | P2精确正文/独立版本/来源校验/专业隔离 | B04-CHK02–05 / T1231,T1233 | COVERED |
| FR-FACT-02 / C、D、E | P3原schema单源、input投影、服务校验、generic兼容 | B04-CHK06–08 / T1232,T1235 | COVERED |
| FR-FACT-03 / A、C、D、E | P3与冻结字段表逐项映射、真实Evidence、设备未知不提交 | B04-CHK07–09 / T1232,T1234 | COVERED |
| FR-FACT-04 / G | P1/P2保留两题用途/原选项/priority及原稿来源 | B04-CHK10 / T1233,T1234 | COVERED |
| FR-FACT-05 / B、F、G | P2坏绑定实际分支、P5原读策略/业务零写与命令重验 | B04-CHK09,11 / T1233,T1234 | COVERED |
| FR-FACT-06 / A–G | P1唯一冻结矩阵、P4有限writer、P5旧证据分列 | B04-CHK01,12–16 / T1231,T1235,T1236 | COVERED |

Analyze：6/6需求、7/7矩阵行有具体实现入口和验证证据合同；无孤儿需求/任务、无额外题面/专业审批、无spec实质冲突、无产品/架构未决；JSON不能表达的refinement有服务端及反例覆盖，checker并集不会靠放宽实现。Audit 1由Planning AI 2按四角色流程进行，是本窄规划审阅，不是Audit 2或GitHub人工APPROVED。

**Audit 1：PASS（仅B04规划质量）。Planning Freeze：成立，父阶段记录须绑定本次实际Spec/Plan/Checklist/Tasks及上述只读合同Blob，不能用本文自引用哈希替代。** 开发准入尚未成立：必须取得Owner针对这些精确Blobs、六项任务及有限合同投影的明确开发授权，并在实际开工时确认依赖未实质变化、适用路径归属和单writer安排；授权/窗口不足如实BLOCKED，不能据旧标题开工。若改变冻结正文/字段合法性/验收/其它合同或出现技术不可表达，停在最小安全点回交Planning AI 1/受影响规划门禁。实施后需新独立AI对精确merge candidate执行Audit 2、自动CI/Governance及Owner merge决定；技术交付、任务登记、生产批准独立记录，微信/生产当前NOT VERIFIED。

### B04-AM1 Planning Amendment — T1235验证名单收敛（2026-12-04）

本增量只扩展B04-P4的必要验证文件：`tests/integration/openapi.test.ts`。归属原FR-FACT-02/06、Scenario38 C的具名同源输入组件及F的既有合同/门禁不变回归、T1235，不增加产品行为、组件、任务或验收，不改Spec。审阅输入Head `a000370cc0b4b74472afb011b789a448cb7dccfe`；Spec仍为`58d1490ceb0ef8151953ff14e67bb17b0319f5de`。原Planning Freeze记录及其Plan `ebfab1c901ca1998bfe611237728fdc1b27e1ba2`、Checklist `9b614f6755aa47c0bc1e5835b4bbeecce88f5974`、Tasks `0af15f2448b2fdcef4bf353063605c36eaff3539`保留，不追写为已审本增量。

根因证据：`/private/var/folders/fl/3drhw1k154zct4qrgjlqbn_r0000gn/T/opencode/b04-hosted-failed.log:606–657`记录hosted canonical [26]为8项中1失败，:180精确名单比较仅多出A1001Response；:594记录组件checker PASS，:760–761记录G1全量FAIL。本次只读源码确认该文件:30–157仍为125项硬编码FROZEN_SCHEMAS，生成JSON为126项，差集严格为extra=[A1001Response]、missing=[]；该组件由openapi-spec.ts同源input登记，现有YAML组件与生成JSON只读结构比较一致。此为验证清单漏同步，不是错误实现通过改预期掩盖，也不撤销已冻产品验收。

**有限修订合同：Owner对新增测试路径授权后，只在上述既有文件FROZEN_SCHEMAS数组加入唯一字符串`A1001Response`，不得删除/替换其余125项；:180的sorted全量toEqual及:181起逐组件存在/结构检查、全部其它用例保持。** 不改成subset/包含判断，不从实际生成JSON动态导出预期，不skip测试，不改checker、schema、YAML、生产、Docs或registry。此路径为非生产验证文件，不改变原六个生产路径归属。若实库或后续diff显示其它缺失/多余组件，应停下另作实际根因审阅，不在本修订中追加名单。

验证合同追加到T1235：修订diff只多该名单项；执行`bunx vitest run tests/integration/openapi.test.ts`（当前8项全部实际运行）、原`bun run openapi:check`、`node scripts/verify-all.mjs`的canonical [26]与G1及exact-candidate六项CI，保留既有38C输入结构/生成类型与38F命令门禁证据。本次没有改测试、没有重跑这些运行检查，修复/CI状态仍NOT VERIFIED；原失败不得重记PASS。

Analyze增量：FR-FACT-02/06 → Scenario38 C/F → T1235 → 唯一新增验证路径及精确名单比较，COVERED；其它6/6需求、7/7矩阵覆盖保留，无Spec/Authority冲突。**Audit 1增量：PASS（仅该必要验证修订的规划质量）；Amended Planning Freeze待父PR阶段记录绑定本次新Plan/Checklist/Tasks Blobs与不变Spec。新增test-path执行准入仍BLOCKED，须Owner明确授权，Planning AI 2不替Owner授权、不承担Audit 2。**

本地origin/main现为`ed63077ca7ba8853f6fdcd914ce0a81577ce45c3`；相对原d7ae2d18只读changed-path检查为独立018 technical Gold合同/验证/规划及其change-binding，不含本B04冻结输入或四份Authority。父会话报告合成治理eventBase导致2 manifests的阻断，由父会话作必要Main同步并重验实际治理，不在本AM1改manifest/registry、扩大测试豁免或宣称治理通过。同步后仍须将精确候选交新的Independent Audit AI审计。
