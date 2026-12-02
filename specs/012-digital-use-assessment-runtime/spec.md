# Feature Specification: Digital Use Assessment Runtime（A1001–A2010）

**Feature Directory**: specs/012-digital-use-assessment-runtime  
**Created**: 2026-11-11  
**Status**: FROZEN SPEC — NARROW AUTHORITY RECONCILED  
**V1 Phase**: Phase 2 — Digital Use Scene 忠实实现（Docs/V1技术设计.md §38）  
**Stage**: Original Selection / Specify / Clarify remain frozen; this final closeout is limited to PR #34 Integrated Triage Authority + PR #35 approved 01004 Disclosure Authority + current dependency truth. No capability reselection or scope expansion.  
**Previous Frozen Spec**: 5e397fee86eb29da1acc1a5a1d176e0c73aa8849 / e0ed342dc144fedf5b516b5295a23cbcc31722bc  
**Final closeout Authority baseline**: origin/main = ac3e6212c06781a8597af5928a08c62a24623889; CI #429 SUCCESS

> 本 Spec 是四份正式 Docs 与已冻结上游 Slice 的下游投影。它不修改产品语义，不重新设计 Digital Use，不把尚未 merge 的 runtime 当作当前 production truth。
>
> 产品语义最终事实源仍为 Docs/V1产品需求.md；V1 技术实现边界与阶段顺序仍由 Docs/V1技术设计.md 决定。
>
> 本 Slice 的目标不是“做完整 Digital Use”，而是把 Phase 2 中紧随 Node Manifest / deterministic routing foundation 之后的 Assessment 主链，定义成可以由后续 Plan AI 2 直接规划的真实 runtime 合同。

---

## 1. Selection Gate


### 1.1 Authority / repository truth

Narrow reconciliation revalidated the repository without reopening Selection Gate:

- Repository: pyxm1618/xiaoshuyin.
- origin/main: ac3e6212c06781a8597af5928a08c62a24623889.
- PR #34 Digital Use Integrated Triage Authority Remediation: MERGED / CLOSED at this main.
- Docs/总产品需求.md blob: 67724000cb9bb81c40489c04db28d899bd1df74c.
- Docs/V1产品需求.md blob: 43457f881ead7b991267266bf01db1fdb2af54e4.
- Docs/总体技术架构.md blob: 9b08371edc976fa281469dfee8dc19962452e3b0.
- Docs/V1技术设计.md blob: 88db9d938a409a30addb4b86aec783301940049b.
- Previous Frozen Spec input remains traceable to commit 5e397fee86eb29da1acc1a5a1d176e0c73aa8849 / blob e0ed342dc144fedf5b516b5295a23cbcc31722bc.
- Previous Planning input remains traceable to head 496f8d33c7147fcb77848fa1acc8e990d75c2ab0.
- Slice 8 Problem Formulation runtime is merged via PR #26; its caller-owned same-transaction StartAssessment / PresentProblemFormulation seam is merged via PR #32.
- Slice 9 Safety Hold runtime is merged via PR #28, with its post-merge test-context remediation merged via PR #29.
- Slice 10 Compliance Feature Policy runtime is merged via PR #30.
- Slice 11 Digital Use Node Manifest / deterministic routing foundation is merged via PR #31 and remains the sole topology/routing owner.
- Slice 1 Consent owner remediation for 01004 is merged via PR #33 and exposes one caller-owned purpose-scoped decision seam.
- PR #35 is merged on current main and provides the approved 01004 supplemental-assessment Disclosure Authority. The Consent owner still defaults fail-closed unless a caller explicitly supplies an approved authority. The previous Slice 12 development-start blocker is CLOSED.

The original Slice 12 capability selection remains unchanged. No Selection Gate, node topology, A1001–A2010 identity, or downstream capability decision is reopened.

### 1.2 Formal phase order

Docs/V1技术设计.md §38 orders Phase 2 as:

1. Scene Package / single node-manifest.ts / deterministic routing.ts;
2. canonical snapshot + completeness/routing CI;
3. A1001–A2010;
4. FAMILY_ALLIANCE;
5. PHONE_USE_CONTRACT;
6. remaining Digital Use target / contract / review flow.

Slice 11 owns items 1–2.

The next explicit Phase 2 capability is therefore the Assessment / triage / preparation subgraph represented by A1001–A2010 and its reachable A1000 / 010xx branches.

### 1.3 Selection candidates

| Candidate | Why it may fit | Why not now / dependency | Decision |
|---|---|---|---|
| Digital Use Assessment Runtime | It is the next explicit §38 Phase 2 item; U05 requires Digital Use Assessment; Slice 11 already freezes the single routing authority it must consume. | Future implementation depends on Slice 8–11 runtime gates. | **SELECTED** |
| Scene Node Persistence Foundation only | scene_node_states / scene_artifacts are required by Phase 2 runtime. | Splitting persistence into an empty shell would create infrastructure with no independent user/business capability; persistence belongs inside the first real Scene runtime consumer. | REJECT AS SLICE 12 |
| FAMILY_ALLIANCE A3000–A3113 | Required by V1 and already frozen in the Manifest topology. | It is explicitly ordered after A1001–A2010 and depends on Assessment / formulation handoff. | DEFER |
| Goal Core / Plan Execution | Required by V1 Common Core. | Goal / Plan / Task / Checkin / Review execution loop is Phase 4; pulling it forward would violate §38. | DEFER |
| WAITING / Follow-up / Notifications | Needed later for active return and reminders. | Requires Plan/follow-up schedule and real notification capability; not the next Phase 2 block. | DEFER |

### 1.4 Final Selection

**Slice 12 = Digital Use Assessment Runtime（A1001–A2010 canonical subgraph）.**

One-sentence definition:

> 建立 Digital Use Scene 的第一个真实业务 runtime：在唯一 Manifest / deterministic routing 合同下，持久化并推进 A1001、01002、01003、A2001/A2002 及其 010xx 分支、A2003–A2010，形成可追溯 Evidence、Scene Node State 与用户可查看 Artifact，并在满足 Common Core 门禁时把 Assessment 正确交给 Problem Formulation，而不提前实现 A3000+、AI、Goal、Plan 或通知执行。

Why now:

- it directly follows Slice 11 in the approved Phase 2 order;
- it closes U05’s first real Scene runtime gap;
- it has a stable upstream canonical flow;
- it can consume, rather than duplicate, Slice 11 routing;
- it is independently testable without a real model.

Why not later candidates:

- Family Alliance / Contract are downstream of this flow;
- Goal / Plan are Phase 4;
- notification/follow-up execution depends on later Plan/Schedule runtime;
- a persistence-only slice would be an empty technical shell rather than a bounded business capability.

Selection Gate: **PASS**.

---

## 2. Problem / Purpose

Current main has no Digital Use Scene runtime and no scene_node_states / scene_artifacts runtime.

The approved V1 product, however, requires the family user to:

- describe the Digital Use problem;
- complete the Digital Use Assessment;
- preserve broad device scope, purpose-separated duration, functional impact, emotion and family-conflict evidence;
- route severe emotion/conflict and uncertain/other-needs branches truthfully;
- capture parent expectations, prior attempts and difficulties;
- preserve the willingness / motivation / alliance explanation branches;
- create the A2007 timeline and A2010 solution summary;
- never jump from raw questions directly to Goal without the formal Problem Formulation gate.

Without this Slice, Slice 11’s Manifest is only a static topology contract and U05 has no business runtime.

The purpose of Slice 12 is therefore:

> **turn the frozen Digital Use Assessment topology into a version-aware, authorized, auditable and deterministic business runtime, while preserving Evidence as the factual truth and keeping all downstream solution/AI/Plan capabilities outside this Slice.**

---

## 3. Goals

This Slice SHALL define the runtime contract for:

1. starting / resuming the Digital Use Assessment for an authorized current primary Case;
2. binding the Case to one published Scene Package / Manifest version for deterministic evaluation;
3. persisting current node progress in scene_node_states;
4. recording substantive Assessment facts through existing Evidence truth rather than inventing a second fact store;
5. recording node inputs / outputs by references and preserving Unknown / Conflict / Declined semantics;
6. executing only the canonical A1001–A2010 subgraph and its approved reachable branches;
7. using Slice 11 deterministic routing as the only node-topology decision authority;
8. persisting user-viewable A2007 and A2010 artifacts and the 01000 supplemental-assessment artifact boundary;
9. handing sufficient Assessment evidence to the Problem Formulation command without bypassing the formal PROBLEM_FORMULATION phase;
10. providing the approved Scene / node API surface;
11. guaranteeing authorization, Safety, Compliance, idempotency, optimistic concurrency, atomicity and truthful failure;
12. remaining fully testable without LLM, RAG, network-based decision logic or a second V1 Scene.

---

## 4. Scope

### 4.1 In Scope — canonical node runtime

The Slice owns runtime behavior for the following canonical subgraph defined by the current product flow and Slice 11:

**Assessment / triage / preparation nodes**

- A1001
- 01002
- 01003
- A2001
- A1000
- A2002
- 01005
- 01006
- 01004
- 01000
- A2003
- A2004
- A2005
- A2006
- A2007
- A2008
- A2009
- A2010

**A200401 is explicitly NOT a node.**

A200401 is a record marker created from A2003 content and consumed by later A2006 / A2008 semantics. It may appear in record/output metadata or references but MUST NOT become a navigable scene node.

### 4.2 In Scope — runtime objects

- scene_node_states as the current Scene progression projection;
- scene_artifacts only for product-required Scene outputs that are not core facts;
- existing assertions / observations / dialogue_messages as the truth-bearing Evidence layer;
- the current Case phase/status/primary/version contract;
- existing Consent / Authorization / RLS / Compliance / Safety gates;
- current business audit / case event / idempotency contracts;
- approved Scene APIs in Docs/V1技术设计.md §28.3;
- deterministic structured input / response validation against the published Manifest.

### 4.3 Out of Scope

This Slice MUST NOT implement:

- node-manifest.ts or routing.ts ownership already assigned to Slice 11;
- A3000–A3113 FAMILY_ALLIANCE runtime;
- A4001–A4012 PHONE_USE_CONTRACT runtime;
- A5001 / A5002 Review runtime;
- Goal / InterventionInstance / PlanVersion / Task / Checkin / Review / Outcome;
- real follow-up schedules, pg-boss jobs, notification dispatch or delivery claims;
- AI / RAG / prompt orchestration / model-based classification / model-generated routing;
- professional content management platform or Phase 3 Knowledge / Policy publication system;
- a second V1 Scene;
- concrete psychometric instrument design or scoring rules not frozen in the four authoritative Docs;
- participant permission expansion, new family roles or a second RBAC system;
- data-right deletion/export UI, Memory, Referral operations or Phase 5 operations;
- WeChat UI implementation;
- any V2–V5 capability.

---

## 5. Upstream Traceability

Primary product requirements:

- U05 — describe problem and complete Digital Use Assessment;
- V1-C02 / C03 — evidence type, provenance, unknown/conflict fidelity;
- V1-C04 — Assessment must lead through Problem Formulation before Goal;
- V1-C20 / C21 — identity/family/participant/access boundaries;
- V1-C24 — AI cannot independently confirm business truth;
- V1-C25 — Safety can interrupt ordinary flow;
- V1-C27 / C28 — truthful failures, retry/concurrency must not duplicate outcomes;
- V1-C29 — key blocked/empty/error states must be usable;
- V1-C30 — Scene-specific logic must not be rewritten into Common Core;
- V1-D00–D07 — Digital Use Assessment / triage / preparation fidelity;
- V1-D30–D34 — timeline/entry/help/record fidelity and current canonical authority;
- V1-D43 — full machine-verifiable node manifest authority.

Primary technical requirements:

- §5 domain invariants;
- §6.6 / §6.7 Case Status / Phase and normal phase transitions;
- §7.2 scene_node_states / scene_artifacts / Evidence;
- §8.5 idempotency;
- §8.6 optimistic concurrency/versioning;
- §9 / §9.1 Authorization + RLS;
- §10 Consent / child-participation boundaries;
- §12.2 / §12.3 Manifest + deterministic routing;
- §12.4 Problem Formulation handoff;
- §12.5 Digital Use mapping;
- §23 Domain Commands;
- §27 API/business error principles;
- §28.3 Case / Scene API;
- §32.2 Digital Use regression;
- §37 reliability;
- §38 implementation order;
- §40 release gates.

---

## 6. Ownership / Source of Truth

### 6.1 Product truth

Docs/V1产品需求.md remains the semantic authority for:

- which nodes exist;
- what each node means;
- approved branches;
- user inputs / decisions;
- outputs / records;
- parallel / re-entry / terminal semantics.

### 6.2 Code-side topology truth

After Slice 11 runtime is merged:

- node-manifest.ts is the single production node-definition truth;
- routing.ts is the single deterministic topology decision layer;
- canonical snapshot remains test/review-only.

Slice 12 MUST NOT define a second route table, second node registry or duplicated allowedNext map.

### 6.3 Current runtime state truth

scene_node_states owns the **current Scene progression projection** for a Case + published Scene Package.

It is not the source of truth for the substantive family facts contained in Assessment answers.

### 6.4 Business Evidence truth

Substantive facts / statements / observations collected by A1001, 01002, 01003, A2003 and relevant later nodes remain in the existing Evidence domain with provenance.

Examples:

- device usage;
- purpose-separated duration;
- functional impact;
- emotional-state answer;
- family-relationship/conflict answer;
- parent expectation;
- prior methods / result / difficulty.

Scene state references those records through input_refs / output_refs; it MUST NOT copy them into a parallel authoritative Assessment JSON blob and then treat that blob as the fact source.

### 6.5 Artifact truth

scene_artifacts owns user-visible/returnable outputs that are not themselves core factual truth, including at minimum:

- A2007 timeline artifact;
- A2010 solution-summary artifact;
- 01000 supplemental-assessment artifact / handoff record when that branch is used.

Artifact history does not replace Evidence history.

---

## 7. Scene Node State Contract

Each Scene Node state must preserve the current technical design semantics:

- case_id;
- scene_package_version;
- node_code;
- source_node_code;
- status: LOCKED / AVAILABLE / IN_PROGRESS / COMPLETED / SKIPPED / BLOCKED;
- branch_reason_codes[];
- input_refs[];
- output_refs[];
- entered_at;
- completed_at?;
- revision.

Rules:

1. source_node_code must remain traceable to the approved product identifier.
2. 01002 / 01003 leading zero semantics must never be lost.
3. A200401 must never appear as a node state.
4. revision is a concurrency/version token for current state; it is not permission to erase Evidence history.
5. one Case / package / node may not have two conflicting current states.
6. node availability is derived from the published Manifest, deterministic routing, current business gates and current node state; the client cannot mark a node AVAILABLE or COMPLETED by assertion.
7. no numeric adjacency inference is allowed.
8. a UI page may combine several nodes, but server-side node state and routing semantics remain distinct.

---

## 8. Canonical Runtime Semantics

### 8.1 Assessment entry

POST /api/v1/cases/:id/assessments represents the public Assessment entry surface already approved by §28.3.

It MUST NOT create a separate assessments source-of-truth table merely because the endpoint is named assessments.

On first legal entry, the runtime must:

- resolve the real Case and Family scope;
- require current primary Case;
- require the approved authorization / consent / compliance / safety gates;
- invoke the authoritative StartAssessment phase bridge when the Case is in INTAKE;
- bind the Scene run to the approved Digital Use Scene Package version;
- initialize / expose the legal A1001 entry state;
- create no duplicate Assessment business object.

If the Case is already in a legal ASSESSMENT state for the same current run, retry/resume returns the current projection rather than manufacturing a second Assessment.

A Case in a later phase MUST NOT be silently reset to ASSESSMENT by this endpoint. Reassessment must use the approved Common Core reassessment path.

### 8.2 A1001

A1001 MUST preserve:

- broad device scope: phone, tablet, computer, game console/game device and other approved related digital-device use;
- usage-purpose separation:
  - learning/research/homework;
  - necessary contact;
  - entertainment/gaming/video/social and other non-learning use;
- average daily duration over the recent two-week period per purpose;
- optional total duration as Evidence only;
- functional impact at least:
  - sleep;
  - study / necessary affairs;
  - real-world activity displacement;
- source certainty / estimate state when the user is uncertain;
- historical duration bands for 6–11 and 12–18 only as auxiliary Evidence.

Hard prohibitions:

- no universal under-6 Scene rejection;
- no invented under-6 duration band;
- no total-duration-only decision;
- no A/B/C/D-band-only decision;
- no device scope regression to phone/tablet only.

### 8.3 01002

01002 records the approved recent emotional-state selection:

- A–F product semantics remain authoritative;
- maximum two selections;
- the original answer is Evidence;
- 01002F preserves the severe-emotion priority route to 01005.

Selecting F is a routing signal under the approved product flow; it is not permission to invent a diagnosis.

### 8.4 01003

01003 records exactly one approved family relationship/conflict state A–F.

01003F preserves the severe-conflict priority route to 01006.

The response remains user/parent-reported Evidence; it is not promoted to an independently verified Fact by routing.


### 8.5 A2001

A2001 / TRIAGE_NO_INTERVENTION_INTEGRATED is a **positive deterministic conclusion**, never a fallback.

It is legal only when all of the following are mechanically proven from the authoritative current Evidence snapshot:

- both priority-F checks have been validly resolved false;
- DIRECT_DIGITAL_USE_IMPACT_NEGATIVE = true;
- 01002 is exactly A;
- 01003 is A;
- OTHER_NEEDS_POSITIVE = false;
- CLEAN_NON_DIGITAL_USE_STATE = true;
- no material unresolved Evidence remains that can change the triage result.

A2001 MUST NOT be inferred from absence of A2002/A2003, total duration, historical duration band, missing Evidence, model judgment, RAG content or a hidden/default branch.

The initial A2001 read explains the integrated basis and invites the parent to request advice. The command accepts a separate explicit intent to continue the concern or return to other content. The table reserves the three clarification options for an intent that is still unclear after one repeat. The read identifies the unavailable clarification state while no such repeat is recorded.

The conversational requirement starts only within the current A2001 visit of the authorized caregiver. A successfully evaluated first unclear answer results in exactly one repeat of the advice question. Its release must be attributable to the validated decision for that answer. A distinct subsequent answer to the released repeat must separately be evaluated as unclear before the three choices become available, in the order fixed by A2001: other content, continue the phone concern, advice. A resolved intent uses its existing route without requiring a repeat or fallback. This is downstream of the integrated triage conclusion, per V1-D02.

The server must distinguish an unclear intent from a missing decision, rejected candidate, Safety hold, invalidated version, failed invocation or blocked/unreleased repeat. Read access and raw message persistence provide no evidence of an evaluated intent or actual release. A saved repeat can be offered again through the authorized resume path as the same response; it does not count as a further question. The repeat and fallback are scoped to the current visit and caregiver and do not affect eligibility, Evidence truth, or another caregiver's dialogue. See V1 Technical Design §§15, 18 and Phase 2 / Phase 3.

Approved downstream outcomes remain:

- general Digital Use advice → A1000;
- user later elects to continue the current Digital Use problem → A2003;
- user elects other content → explicit terminal/main return.

The later user choice to continue to A2003 is a downstream user-decision route. It is not initial Integrated Triage Evidence and MUST NOT be back-written as initial A2003 professional truth.

A1000 presents approved general advice as content. That content MUST NOT be reinterpreted as an Assessment eligibility/routing threshold.

### 8.6 A2002

A2002 / TRIAGE_FURTHER_ASSESSMENT_INTEGRATED is also a positive deterministic conclusion. It is legal only after both F-priority checks are validly false and DIRECT_DIGITAL_USE_IMPACT_NEGATIVE has been positively proven, plus exactly one of:

- OTHER_NEEDS_POSITIVE = true; or
- OTHER_NEEDS_MATERIAL_UNRESOLVED = true.

A2002 MUST NOT absorb general missing data, required priority/direct-impact UNKNOWN without usable current value, NOT_COLLECTED, DECLINED, or a direct-impact Conflict. Those states remain INSUFFICIENT or BLOCKED under §8.7.

Approved downstream outcomes remain:

- further assessment → 01004;
- user later elects to continue the current Digital Use problem → A2003;
- other content → explicit terminal/main return.

Again, total duration or historical duration band alone cannot trigger or exclude this node.

### 8.7 Integrated Triage priority / 01005 / 01006 / A2003 initial semantics

Integrated Triage consumes only approved authoritative current Evidence and computes pure deterministic predicates. LLM, RAG, network classifier output, duration-only data, or client-supplied route conditions never own triage truth.

Required predicates are:

- EMOTION_F;
- FAMILY_CONFLICT_F;
- DIRECT_DIGITAL_USE_IMPACT_POSITIVE;
- DIRECT_DIGITAL_USE_IMPACT_NEGATIVE;
- OTHER_NEEDS_POSITIVE;
- CLEAN_NON_DIGITAL_USE_STATE;
- MATERIAL_UNRESOLVED;
- OTHER_NEEDS_MATERIAL_UNRESOLVED.

Evidence-state classification is mechanical:

- **Missing Family → INSUFFICIENT**: missing / no record / NOT_COLLECTED / DECLINED / required Evidence absent with no approved substitute; UNKNOWN without a usable current route-driving value is also insufficient for that judgment.
- **Conflict Family → BLOCKED**: route-driving Evidence exists but is CONFLICTING, contradictory, mutually incompatible, invalid/incompatible, or cannot be safely parsed into one authoritative current fact.
- Missing != Conflict; NOT_COLLECTED != Conflict; DECLINED != Conflict. A missing state may never be upgraded to Conflict merely because the route is indeterminate.

Priority order is fixed:

1. classify 01002;
   - Missing Family → INSUFFICIENT;
   - Conflict Family → BLOCKED;
   - valid current 01002 contains F → 01005;
   - valid current 01002 non-F → continue.
2. only after 01002F=false, classify 01003;
   - Missing Family → INSUFFICIENT;
   - Conflict Family → BLOCKED;
   - valid current 01003 = F → 01006;
   - valid current 01003 non-F → ordinary Integrated Triage.
3. if both current valid F Evidence already exist, 01005 wins; 01003F remains preserved as Evidence and no second ordinary outcome is emitted.
4. required direct-impact Missing Family → INSUFFICIENT.
5. existing route-driving direct-impact Conflict that prevents a safe positive/negative conclusion → BLOCKED.
6. DIRECT_DIGITAL_USE_IMPACT_POSITIVE = true, or other approved current Evidence explicitly supports continuing the current Digital Use problem → A2003.
7. DIRECT_DIGITAL_USE_IMPACT_NEGATIVE + OTHER_NEEDS_POSITIVE → A2002.
8. DIRECT_DIGITAL_USE_IMPACT_NEGATIVE + OTHER_NEEDS_MATERIAL_UNRESOLVED → A2002.
9. CLEAN_NON_DIGITAL_USE_STATE with no material unresolved → A2001.
10. no provable normal predicate → INSUFFICIENT.

A2003 / TRIAGE_CONTINUE_DIGITAL_USE_INTEGRATED therefore requires positive current Digital Use impact/support. Duration-only, default fallthrough, LLM judgment, or “not A2001/A2002” cannot produce it. When positive direct Digital Use impact coexists with non-severe other-needs Evidence, initial triage remains A2003 and preserves the other-needs Evidence for Problem Formulation/reassessment.

01005 and 01006 remain truthful priority branch nodes. They may explain the approved concern and route toward main/external-other-problem handling, but this Slice MUST NOT fabricate a second Scene, Referral status, or successful external handoff.

The legal evaluator result set is exactly: 01005, 01006, A2001, A2002, A2003, INSUFFICIENT, BLOCKED. A2001/A2002/A2003 are mutually exclusive. Multiple normal predicates, invalid ambiguity, or conflicting route-driving truth fail closed; no hidden default is legal.

### 8.8 01004 / 01000

Current dependency truth: PR #33 remains the authoritative purpose-scoped Consent owner seam, and PR #35 now provides the approved 01004 disclosure authority on current main. The owner seam still fails closed by default; Slice 12 MUST explicitly pass the approved authority and MUST NOT author, self-approve, or persist substitute disclosure content.

01004 preserves:

- explanation of purpose / method / use / estimated burden / disclaimer;
- explicit user acceptance or refusal before proceeding;
- refusal → return/terminal;
- acceptance → 01000.

The 01004 decision is a scoped supplemental-assessment consent fact. It MUST NOT be confused with:

- guardian relationship;
- guardian consent required for under-14 processing;
- identity-binding confirmation;
- blanket future-purpose consent.

01000 preserves the currently approved product categories:

- 情绪测评;
- 亲子互动模式测评.

The authoritative Docs do not freeze a concrete psychometric instrument item bank, scoring algorithm or clinical cut-off for those categories.

Therefore Slice 12 MUST NOT invent one.

Slice 12 owns:

- legal entry into 01000;
- category selection;
- structured supplemental-assessment artifact boundary;
- truthful result/feedback/handoff projection if an approved versioned assessment asset exists;
- return / external scene recommendation semantics.

Concrete unapproved scale questions, scoring and diagnostic interpretation are OUT OF SCOPE. Their absence must be exposed truthfully rather than replaced by a fake questionnaire or model guess.

### 8.9 A2003 / A200401

A2003 collects:

- parent expected device-use duration;
- reason;
- previously tried methods;
- observed effect;
- difficulties.

If the user is unwilling / impatient, the runtime does not force completion beyond product requirements; missing fields remain real missing/declined state rather than fabricated values.

A200401 is only the record marker for this captured content.

It MUST NOT be created as a node, route target or separate parallel truth.

### 8.10 A2004

A2004 asks whether the parent is willing to determine device-use duration together with the child.

Canonical branch semantics must remain intact:

- YES → A2005;
- NO-like outcomes → A2006;
- “tried before but did not work” remains the approved NO branch;
- an unresolved free-text intent that the product flow directs to the NO branch may use that routing reason.

Important fidelity rule:

> routing an unresolved intent through the approved NO branch does not rewrite the underlying Evidence into a factual “the user is unwilling”.

The original response/uncertainty remains traceable, and branch_reason records why that path was chosen.

### 8.11 A2005 / A2006 / A2008 / A2009

The approved willingness / motivation / family-alliance explanation / potential relationship branch semantics remain distinct.

These nodes MAY present existing approved content and collect the approved user decision.

They MUST NOT:

- create an InterventionInstance;
- activate FAMILY_ALLIANCE;
- activate PHONE_USE_CONTRACT;
- create a Goal or Plan;
- infer user agreement from silence.

Any product-defined “unable to determine → unwilling/no branch” is a routing rule only; it must preserve the original uncertain response provenance.

### 8.12 A2007

A2007 records the user’s chosen timeline and creates a user-visible timeline artifact.

The timeline is preparation data for later execution.

This Slice MAY produce a **follow-up draft / reminder basis** as required by §12.5, but MUST NOT:

- create an active Plan;
- create the Phase 4 case_followup_schedules business truth;
- enqueue pg-boss jobs;
- claim a reminder is scheduled or delivered.

The current product text includes suggested durations and explicitly notes that concrete product timing still requires later product design. Therefore those suggestions MUST NOT be hardened into mandatory scheduling defaults by Slice 12.

User-entered dates/durations remain the authoritative timeline input for this Slice.

### 8.13 A2010

A2010 creates a user-viewable solution-summary artifact derived from the approved timeline / preparation records.

It does not activate the solution.

The canonical route target after A2010 is A3000, but A3000 runtime belongs to a later Slice.

Until that runtime exists:

- Slice 12 may expose the deterministic route intent to A3000;
- it MUST NOT create/complete A3000 business work;
- it MUST NOT mark downstream Intervention/Plan execution as active;
- it MUST truthfully preserve the downstream-unavailable boundary.

---

## 9. Problem Formulation Handoff

V1-C04 and Docs/V1技术设计.md §12.4 require:

Assessment
→ candidate Problem Formulation
→ user-visible/correctable Problem Formulation
→ only then GOALS.

Slice 12 does not own Problem Formulation state or confirmation.

Once the frozen Slice 8 runtime is merged, Slice 12 must use its authoritative internal PresentProblemFormulation contract rather than:

- direct SQL;
- a second formulation table;
- embedding a formulation JSON into scene_node_states;
- jumping directly from A/010xx nodes to GOALS.

The exact handoff point is determined by the approved Assessment sufficiency contract, current Manifest phase metadata and current Evidence, not by numeric node adjacency.

The handoff must preserve:

- Evidence references;
- Unknown;
- Conflict;
- alternative/exit/reassessment information required by the Problem Formulation contract.

If the candidate cannot be formed without inventing facts, the runtime remains in a truthful Assessment state / blocked path; it does not fabricate a formulation.

---

## 10. Authorization / Privacy / Person Boundaries

### 10.1 Authorization

Every Scene read/write operation must use existing server-side authorization and RLS.

The client-supplied:

- family_id;
- case_id;
- person_id;
- nodeCode;
- source refs

are always untrusted parameters.

This Slice does not create a new role system.

### 10.2 Primary Case

Ordinary Assessment progression requires the current primary open Case, consistent with the existing Case contract and StartAssessment gate.

A stale client cannot continue ordinary progression after primary ownership changed.

### 10.3 Participant rights

Slice 12 does not grant children or other Case Participants new Assessment-write/read permissions merely because Participant runtime exists.

Any participant access must already be authorized by an approved purpose/visibility contract. Otherwise default deny.

### 10.4 Cross-family / cross-case / cross-person

The runtime must reject:

- references to Evidence belonging to another Case;
- references outside the authorized Family;
- cross-person fact reuse without the existing purpose/visibility authorization;
- client-controlled subject substitution.

No Scene state can weaken Evidence visibility.

---

## 11. Safety / Compliance / Consent

Safety, Compliance and Authorization are independent gates.

A routing result is never sufficient authority to perform a business transition.

### 11.1 Safety

When the current Case is SAFETY_HOLD or the authoritative Safety guard blocks ordinary progression:

- no ordinary node response may advance the Scene;
- no A2010/A3000 downstream transition may activate;
- retries remain blocked until the authoritative Safety release contract permits continuation.

Slice 12 does not implement EnterSafetyHold / ResolveRisk.

### 11.2 Compliance

When the authoritative Compliance feature policy says a required condition is unresolved/blocked:

- relevant Assessment interaction fails closed;
- node state must not be falsely completed;
- a model/UI cannot override the result.

Slice 12 does not create a second compliance decision system.

### 11.3 Consent

Consent is purpose-specific.

01004 supplemental-assessment consent cannot stand in for:

- under-14 guardian consent;
- model-processing consent if separately required;
- cross-member sharing consent;
- notification/contact consent.

Revocation of an applicable upstream Consent blocks future affected processing according to the existing Consent contract; it does not erase historical Evidence or Scene audit history by itself.

---

## 12. API Contract Surface

This Slice may implement only the already approved Scene / Assessment surface from Docs/V1技术设计.md §28.3:

~~~text
POST /api/v1/cases/:id/assessments

GET  /api/v1/cases/:id/scene
GET  /api/v1/cases/:id/scene/nodes/:nodeCode
POST /api/v1/cases/:id/scene/nodes/:nodeCode/responses
~~~

Rules:

1. POST assessments starts/resumes the approved Digital Use Assessment projection; it does not create a second assessment truth.
2. GET scene returns authorized current Scene projection only.
3. GET node returns only an authorized, manifest-known node projection and current legal state.
4. POST node response validates:
   - nodeCode exists in the published Manifest;
   - current package/version;
   - current reachability;
   - input/decision schema;
   - actor authorization;
   - Safety;
   - Compliance;
   - Consent;
   - primary Case;
   - expected node revision / concurrency contract.
5. Client-provided nextNode is never authoritative.
6. No extra public route is added merely to simplify tests.
7. A200401 is never addressable as a node endpoint.
8. (R07, final bounded remediation) GET node additively returns `content` and `targetCatalog`; no new public route is added.
   - **Current R07 runtime baseline (not changed by this planning Draft):** `content` is the backend-owned content projection for the requested node. It is `AVAILABLE` only for content that already exists in the frozen product Authority (the initial A2001 explanation and invitation in §8.5, the A2002 explanation and three choices in §8.6, the five A2003 family interview fields in §8.9, the A3002 target-selection question, the A3000/A30x3 help content, and the A30x0 target pages). Professional questionnaire content without an approved version (A1001 / 01002 / 01003) and unregistered nodes return `UNAVAILABLE` with the exact `missing` list; the runtime never fabricates questions, options, dimensions or provenance.
   - **Proposed A1001-only acceptance target, to be reviewed and defined before Spec/Planning Freeze:** an authorized read of a valid product-source/version-bound A1001 definition may expose only the existing device, three-purpose, recent-two-week average daily duration and three functional-impact facts with a readable parent explanation. The explanation and input mapping preserve reported/estimated/unknown states; no score, threshold, diagnosis or professional approval is implied. A1001 unavailable content remains unavailable with its actual `missing` projection and no client-fabricated fallback; malformed, absent or mismatched product provenance/version is not a positive content result. Existing authorization/read errors remain errors. 01002/01003 retain their respective current review and gates; 01000, unapproved professional content and unregistered nodes retain fail-closed behavior. This target changes neither write eligibility nor Case/target/node/package versions, Safety, Consent, Compliance, sources or routing. Freeze records this acceptance contract only; runtime/test changes require subsequent separate implementation authorization.
   - `targetCatalog` is non-null only for A3002 and lists the ten canonical target codes with display names, mandatory basis, the Case-specific mandatory judgment, current selection state, target revisions, `catalogVersion`, Authority provenance and structured `MANDATORY_TARGETS_UNSELECTED` guidance. When the 01002 / 01003 integrated triage evidence is unavailable the catalog reports `mandatoryStatus: UNAVAILABLE` with an `INTEGRATED_TRIAGE_EVIDENCE` missing item; a normal empty selection is never treated as a defect.
   - The mandatory judgment reuses the same rule that enforces target submission; an unselected mandatory target still fails A3002 with `TARGET_SELECTION_INVALID`.

Exact request/response DTO field names beyond the upstream-required semantics are Plan-level.

---

## 13. Idempotency

All public mutation commands in this Slice must reuse the existing V1 idempotency contract.

At minimum:

- scope remains actor + command_type + idempotency_key;
- same key + same canonical payload returns the original business result;
- same key + different canonical payload is a conflict;
- replay does not create duplicate Evidence, artifacts, node completions, events or phase transitions;
- idempotency completion is atomic with the business result.

No second idempotency table/store may be created.

---

## 14. Concurrency

Scene runtime must use optimistic concurrency consistent with V1’s version/revision architecture.

Required behavior:

- node response is evaluated against the current Case version / current node revision as applicable;
- if another valid write wins first, the stale write cannot overwrite it;
- two concurrent responses cannot produce two conflicting current routes;
- duplicate A2007/A2010 submissions cannot create duplicate current artifacts;
- primary-switch, Safety transition, Consent change or package/version drift that wins concurrently must be revalidated before commit.

A stale conflict returns a stable conflict result; it must not be “last write wins”.

---

## 15. Atomicity

For each successful node mutation, all business effects that define that result must commit atomically.

Depending on the node, this may include:

- Scene Node state/revision;
- Evidence write(s);
- scene artifact;
- Case event;
- business audit event;
- idempotency result;
- approved Common Core phase transition if this command is the legitimate caller.

If any required component fails, the transaction rolls back.

The runtime must never return success while leaving:

- Evidence saved but node state unchanged;
- node completed but artifact missing;
- route advanced without the required consent;
- Problem Formulation phase advanced without the formulation write;
- audit/idempotency claiming success for a rolled-back result.

---

## 16. Failure Semantics

The Slice must distinguish at least these classes:

### 16.1 Not found / unauthorized scope

Use the repository’s existing anti-enumeration behavior. Cross-family or unauthorized access must not reveal hidden resource existence.

### 16.2 Invalid / unknown node

Unknown, fabricated or A200401-as-node identifiers fail before business mutation.

### 16.3 Unreachable / wrong-phase node

A manifest-known node that is not currently reachable cannot be completed by direct API call.

### 16.4 Invalid response

Schema-invalid, over-selection, missing-required or impossible response shapes fail without partial Evidence/state writes.

### 16.5 Safety / Compliance / Consent blocked

Return the truthful blocking state from the authoritative gate. Do not remap it to success, skipped or a fabricated route.

### 16.6 Stale / concurrent conflict

Stale Case/node/package expectations fail as conflict and require client refresh/re-evaluation.

### 16.7 Infrastructure failure

Database / downstream infrastructure failure returns a true failure and rolls back the business mutation.

### 16.8 Downstream capability unavailable

When a canonical route points to a future capability that is not actually implemented, the runtime records/exposes the real boundary and MUST NOT claim the downstream work has begun.

---

## 17. Correction / Reassessment / Delete Semantics

### 17.1 Correction

This Slice does not authorize destructive in-place rewriting of historical Evidence.

Where an approved node is revisited through reassessment/re-entry:

- new Evidence supersedes/qualifies earlier Evidence using the existing Evidence contract;
- the old source remains traceable;
- node revision / current projection advances;
- downstream derived results must not continue treating known-corrected information as current truth.

### 17.2 Reassessment

Reassessment is not “POST assessments again and reset everything”.

It requires the approved Common Core reassessment transition and then reopens only the Scene work permitted by the current Manifest / policy.

Existing history remains.

### 17.3 Delete

Slice 12 introduces no Scene-specific delete command.

Data-right deletion remains governed by the V1 rights/deletion contract and later implementation slices. Lack of a Slice 12 delete endpoint does not weaken the global deletion obligation.

### 17.4 Expiry

Assessment answers do not silently expire merely because time passed.

Validity/age of Evidence remains represented by the existing Evidence semantics. Any later policy that requires refresh must explicitly re-evaluate; it cannot silently rewrite history.

---

## 18. Observability / Audit

Every successful business mutation must be attributable to:

- Case;
- Family scope;
- authenticated actor;
- scene_package_version;
- node_code / source_node_code;
- prior/current node revision;
- branch reason;
- referenced Evidence / artifact IDs;
- command/idempotency identity;
- timestamp;
- resulting route/state.

Privacy rules:

- audit metadata must not duplicate raw sensitive narrative unless the approved audit contract requires it;
- raw answer content remains in the proper Evidence/artifact store with normal authorization;
- logs/metrics must not become a shadow family-data store.

Topology/package version must be observable so later regressions can prove which flow version generated a route.

---

## 19. Determinism / AI Boundary

Slice 12 must be fully executable in deterministic tests without a real model.

Allowed:

- structured buttons/options;
- numeric/estimated inputs;
- user text recorded as raw user input / Evidence;
- deterministic validation/routing;
- deterministic template summary from recorded data;
- later model output only as non-authoritative candidate input after an approved AI slice exists.

Forbidden in Slice 12:

- LLM deciding next node;
- LLM changing an Evidence kind into Fact;
- RAG deciding eligibility;
- model output marking a node completed without deterministic validation;
- hidden “best effort” fallback route;
- AI creating the formal Problem Formulation and confirming it on behalf of the user.

---

## 20. Non-Goals / Anti-Expansion Rules

The following are explicit non-goals:

- no full Scene Engine framework;
- no XState;
- no one-service-per-node architecture;
- no one-table-per-node schema;
- no duplicated node registry;
- no duplicated Assessment JSON truth;
- no “fixing” product node numbers;
- no inferred numeric next-node rules;
- no second professional Scene;
- no generic rules DSL;
- no dynamic workflow builder;
- no Phase 3 model platform;
- no Phase 4 plan/follow-up scheduler;
- no UI design in this Spec;
- no modification of Docs or Slice 1–11 frozen semantics.

---

## 21. Functional Requirements

### FR-001 — Single Scene runtime truth

The current Digital Use Scene progression for a Case is represented through scene_node_states bound to a published Scene Package version, not through client state or a second workflow database.

### FR-002 — Manifest-only topology

All node identity, allowed-next, branch reason, parallel/re-entry metadata and input/output schema references are consumed from the Slice 11 Manifest/routing foundation.

### FR-003 — Evidence fidelity

Substantive Assessment answers are persisted through the existing Evidence model with provenance; node state stores references, not a competing fact truth.

### FR-004 — Assessment entry

The approved Assessment endpoint may enter/resume only the legal current primary Case flow and must use StartAssessment rather than bypassing the Case phase contract.

### FR-005 — A1001 fidelity

Broad device scope, purpose-separated duration, functional impact, source uncertainty and auxiliary-only historical bands are preserved.

### FR-006 — 01002 / 01003 fidelity

Emotional and relationship/conflict answers retain exact approved cardinality and priority-branch semantics without diagnostic inflation.


### FR-007 — Integrated triage

Initial Integrated Triage SHALL deterministically classify 01002, then 01003, then ordinary A2001/A2002/A2003 predicates from approved current Evidence. Missing Family SHALL produce INSUFFICIENT; route-driving Conflict Family SHALL produce BLOCKED; both-F SHALL select 01005 while preserving 01003F. A2001, A2002 and A2003 SHALL each require their positive approved predicate and SHALL be mutually exclusive. No default fallthrough, duration-only route, LLM/RAG/classifier truth, or client route condition is permitted.

### FR-008 — Severe branches / priority precedence

01005/01006 preserve the approved priority route and truthful external/terminal behavior. 01002 is always classified before 01003. Valid 01002F routes to 01005; only valid 01002 non-F permits 01003 evaluation; valid 01003F then routes to 01006. If both valid F Evidence already exist, 01005 wins and 01003F remains Evidence without a second outcome.

### FR-009 — Supplemental assessment boundary

01004 consent and 01000 category/handoff/artifact semantics are real, but no unapproved instrument/scoring system is invented.

### FR-010 — A2003 record fidelity

A2003 records expectation/reason/prior method/effect/difficulty and preserves A200401 only as a record marker.

### FR-011 — Decision-branch fidelity

A2004–A2009 preserve the approved YES/NO/willing/unwilling/agree/disagree route semantics and original uncertain response provenance.

### FR-012 — Timeline artifact

A2007 persists the user’s timeline as a user-visible Scene artifact without claiming an active reminder schedule.

### FR-013 — Summary artifact

A2010 creates a user-visible solution summary without activating A3000 or any Intervention/Plan.

### FR-014 — Problem Formulation gate

Assessment may only hand off through the authoritative Problem Formulation command; no direct Assessment→GOALS path is legal.

### FR-015 — Authorization / RLS

All Scene reads/writes are server-authorized and RLS-protected; no client ID can grant scope.

### FR-016 — Safety / Compliance / Consent precedence

A legal route does not bypass independent gates.

### FR-017 — Idempotency

Retries do not duplicate business outcomes.

### FR-018 — Concurrency

Stale node/Case/package state cannot overwrite newer truth.

### FR-019 — Atomicity

Node/Evidence/artifact/event/audit/idempotency results commit as one business result where applicable.

### FR-020 — Truthful downstream unavailability

Future A3000+ or second-scene capabilities are never represented as active before they actually exist.

### FR-021 — Deterministic execution

The complete Slice 12 acceptance suite can run without an LLM/network decision service.

### FR-022 — No upstream mutation

No Docs, frozen Slice 1–11 spec, or historical migration is modified to make this Slice fit.

### FR-023 — Backend-owned node content and mandatory target delivery

The node read delivers `content` for the requested node and `targetCatalog` for A3002, both derived from registered Scene Package sources with version and provenance. Content that does not exist in the frozen product Authority fails closed with an exact `missing` list instead of being reconstructed. The reached A4001 read also presents the frozen preparation section and alerts the parent to the upcoming five-question test, then projects the ordered question IDs and statements from the versioned Phone Contract quiz with its two Boolean choices (V1 product §E). Correct answers and explanations stay in the existing scoring path; the existing attempt artifact carries feedback. The Case-specific mandatory target judgment is computed only by the backend; the frontend renders it and never re-derives or invents it.

---

## 22. Acceptance Scenarios

1. **A1001 broad device scope**: computer/game-device use is accepted and stored; the runtime does not reject it as “not phone”.
2. **Under-six fidelity**: an otherwise authorized under-six child is not rejected by an invented universal Scene eligibility gate.
3. **Purpose separation**: identical total duration with different learning/necessary-contact/non-learning distributions remains distinguishable Evidence.
4. **Duration-only negative test**: changing only historical A/B/C/D duration band cannot by itself force A2001/A2002/A2003.
5. **01002 cardinality**: more than two emotional selections are rejected atomically.
6. **01002F priority**: severe-emotion answer yields the approved 01005 route before ordinary triage.
7. **01003 cardinality**: more than one family-relationship option is rejected atomically.
8. **01003F priority**: severe-conflict answer yields 01006 before ordinary triage.
9. **A2001 advice path**: approved no-intervention integrated evidence can route to A1000 without converting the advice content into a gate.
10. **A2001 continue path**: the user may continue the current Digital Use concern to A2003.
11. **A2002 further-assessment path**: accepted further assessment reaches 01004, not a fabricated questionnaire.
12. **01004 decline**: refusal returns/terminates without creating 01000 completion.
13. **01004 consent isolation**: its consent cannot satisfy guardian consent or unrelated data purposes.
14. **01000 no invention**: only approved assessment categories are exposed; absent approved instrument/scoring content does not trigger model-generated questions.
15. **A200401 negative node test**: GET/POST against A200401 as node fails; A2003 can still record the marker.
16. **A2004 route fidelity**: YES→A2005 and approved NO-like outcomes→A2006 with explicit reason semantics.
17. **Unknown provenance fidelity**: a product-defined fallback branch never rewrites an uncertain user response into a false factual assertion.
18. **A2005/A2006/A2008/A2009 fidelity**: every approved branch is reachable and no hidden default branch is introduced.
19. **A2007 timeline artifact**: user-entered timeline is persisted and visible; no active follow-up schedule/job is created.
20. **A2010 summary artifact**: summary is generated from approved recorded data; A3000 remains downstream/unavailable until its owner runtime exists.
21. **Unknown node**: a fabricated node code cannot be written.
22. **Unreachable node**: a real node cannot be completed by directly calling its endpoint before prerequisites.
23. **Client next-node attack**: a client-supplied next node cannot override deterministic routing.
24. **Cross-family**: an actor cannot read/write another Family’s scene/evidence.
25. **Cross-case evidence**: one Case cannot reference another Case’s Evidence to satisfy a node.
26. **Participant escalation**: an invited/active participant does not gain assessment authority absent an approved visibility/purpose grant.
27. **Safety hold**: ordinary node progression is blocked by authoritative Safety state.
28. **Compliance block**: unresolved/blocked authoritative feature policy fails closed.
29. **Idempotent replay**: same key/same payload returns original result without duplicate Evidence/artifact/event.
30. **Idempotency mismatch**: same key/different payload conflicts.
31. **Concurrent node response**: two writes on the same expected revision cannot create two current branch outcomes.
32. **Primary switch race**: if primary status changes before commit, stale Assessment progression fails.
33. **Atomic failure**: injected failure after Evidence insert but before node completion leaves neither partial business result nor completed idempotency result.
34. **Problem Formulation handoff**: when sufficient approved Evidence exists, the runtime uses the authoritative PresentProblemFormulation seam and does not jump directly to GOALS.
35. **No-model regression**: the full canonical Assessment fixture reaches all intended Slice 12 branches without model/network routing.
36. **Scope negative**: changed-file review proves no A3000+, Goal/Plan, AI/RAG, notification runtime, second Scene, second manifest or second idempotency store was added.
37. **R07 content delivery**: the A3002 node read returns the frozen ten-option target-selection question and a catalog whose mandatory set matches the 01002/01003 rule; an unselected mandatory target is rejected on submission while a normal empty selection is not an error.
38. **R07 fail-closed content and proposed A1001 facts:** the current runtime baseline remains A1001 / 01002 / 01003 and unregistered structured nodes returning `UNAVAILABLE` with the exact `missing` list, without fabricated professional content. The A1001-only acceptance target to settle before Spec/Planning Freeze is: (a) authorized, correctly versioned and product-provenance-bound facts yield the readable four-category A1001 fact projection defined in §12.8, preserving device enums, three independent purposes, recent-two-week average daily durations, three impacts and source/estimate/unknown semantics; (b) actual A1001 `UNAVAILABLE`, absent/mismatched legitimate content source or version never yields invented body/question/provenance or automatic progression; (c) authorization, cross-Case, stale Case/target/node/package, Safety/Consent/Compliance and invalid input retain their existing rejection/atomicity behavior, and content availability alone grants no write; (d) 01002/01003 retain their own current review/gates, 01000/unregistered/unapproved professional content stays fail closed, and all existing triage precedence and no-default rules remain. These are the single proposed acceptance criteria for this increment, not an assertion of current runtime delivery or permission to change tests before implementation authorization.

> Scenarios 37–38 were added by the final bounded remediation R07 and are additive to Scenarios 1–36.

### 22.1 Integrated Triage Authority Acceptance Matrix — additive to Scenarios 1–36

The following 22 cases are required in addition to the original 36 Slice 12 acceptance scenarios. Together they form 58 mandatory mechanical acceptance cases.

1. **01002F only** → 01005.
2. **01003F only** with valid 01002 non-F → 01006.
3. **Both F** → 01005; preserve 01003F; no second normal outcome.
4. **01002 missing** → INSUFFICIENT.
5. **01002 NOT_COLLECTED** → INSUFFICIENT.
6. **01002 DECLINED** → INSUFFICIENT.
7. **01002 conflicting / CONFLICTING / incompatible current Evidence** → BLOCKED.
8. **01003 missing after valid 01002 non-F** → INSUFFICIENT.
9. **01003 NOT_COLLECTED after valid 01002 non-F** → INSUFFICIENT.
10. **01003 DECLINED after valid 01002 non-F** → INSUFFICIENT.
11. **01003 conflicting / CONFLICTING / incompatible current Evidence after valid 01002 non-F** → BLOCKED.
12. **Duration-only** → INSUFFICIENT.
13. **Clean low-impact** with complete approved Evidence → A2001.
14. **Other-needs positive + negative direct impact** → A2002.
15. **Other-needs material unresolved + negative direct impact** → A2002.
16. **Positive direct Digital Use impact** → A2003.
17. **Positive direct Digital Use impact + non-severe other-needs Evidence** → A2003 and preserve other-needs Evidence.
18. **Required direct-impact Evidence missing / no record / NOT_COLLECTED / DECLINED / UNKNOWN without usable current value** → INSUFFICIENT.
19. **Existing route-driving direct-impact Evidence conflicting / incompatible** → BLOCKED.
20. **No normal predicate can be positively proven** → INSUFFICIENT.
21. **No default fallthrough**: absence of A2002/A2003 proof cannot produce A2001; absence of A2001/A2002 cannot produce A2003.
22. **Determinism**: repeat the identical authoritative Evidence fixture without model/network dependency → identical outcome and zero LLM/RAG/network-classifier truth calls.

Missing/Conflict fixtures MUST remain mechanically distinguishable, and the three normal triage outcomes MUST remain mutually exclusive.

---


## 23. Dependencies

### 23.1 Current main runtime dependencies — reconciled

Available and authoritative on origin/main ac3e6212c06781a8597af5928a08c62a24623889:

- Identity / Family baseline, Case Core, Evidence Core, Case Participant Core, Identity Binding, Case Primary Switch, Authorization / RLS / idempotency / audit foundations.
- Slice 8 Problem Formulation Core: PR #26 MERGED; StartAssessment / PresentProblemFormulation ownership remains Slice 8.
- Slice 8 caller-owned same-transaction integration seam: PR #32 MERGED; Slice 12 may compose through the owner seam and MUST NOT create a second transaction implementation.
- Slice 9 Safety Hold Control Foundation: PR #28 MERGED; post-merge test-context remediation PR #29 MERGED.
- Slice 10 Compliance Feature Policy Foundation: PR #30 MERGED.
- Slice 11 Digital Use Node Manifest / Deterministic Routing Foundation: PR #31 MERGED and remains the only code-side Digital Use topology/routing owner.
- Slice 1 Consent owner 01004 purpose-scoped decision capability: PR #33 MERGED; recordPurposeScopedConsentDecision is the single owner seam and Scene/Evidence cannot own Consent truth.

### 23.2 Closed integration dependency

**Approved 01004 supplemental-assessment disclosure authority is PRESENT / PASS on current main via PR #35.**

The merged Consent owner deliberately remains fail-closed by default, while PR #35 supplies a separate server-owned approved authority with purpose DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT, reference digital-use-01004-supplemental-assessment-disclosure, version v1 and an exact approved hash. Slice 12 MUST explicitly inject that authority; the guardian notice catalog cannot be reused and no second Consent authority may be created.

This upstream integration prerequisite is now satisfied; no new Slice 12 product decision was introduced.

### 23.3 Not implementation dependencies

Slice 12 does NOT require before its own implementation:

- Phase 3 AI/RAG;
- FAMILY_ALLIANCE runtime;
- PHONE_USE_CONTRACT runtime;
- Goal/Plan/Task/Review runtime;
- notification delivery.

Those remain downstream.


## 24. Development-Start Implement Gate

### Design / Authority Gate

**PASS.**

The PR #34 Integrated Triage Authority is reconciled into this Spec without reopening capability selection, topology, or downstream scope.

### Current Implement Gate

**OPEN.**

Current main revalidation:

1. Slice 8 Problem Formulation runtime merged: PASS.
2. Slice 8 caller-owned same-transaction StartAssessment / PresentProblemFormulation seam merged: PASS.
3. Slice 9 Safety Hold runtime / Data Access foundation merged: PASS.
4. Slice 10 Compliance Feature Policy runtime merged: PASS.
5. Slice 11 Node Manifest / deterministic routing foundation merged and sole owner: PASS.
6. 01004 purpose-scoped Consent owner seam merged: PASS.
7. latest main / migration order / shared contracts / exports re-read at ac3e6212c06781a8597af5928a08c62a24623889: PASS.
8. Integrated Triage authority drift reconciled against the four current Docs: PASS.
9. approved 01004 supplemental-assessment disclosure authority exists and can be consumed without inventing content: **PASS**.

Previous blocker closure:

> PR #35 supplies the approved 01004 disclosure artifact/authority required by the existing Consent owner seam. The owner remains fail-closed by default and Slice 12 must explicitly inject APPROVED_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE_AUTHORITY when recording the purpose-scoped 01004 decision.

PR #35 blocker: **CLOSED**. Previous Audit 1: **PRESERVED**. Final Development-Start Gate: **PASS**. This closeout authorizes Slice 12 development under the frozen tasks but performs no runtime implementation.

## 25. Clarifications

### C-01 — Is Slice 12 a persistence-only foundation?

**CLOSED — NO.**

scene_node_states / scene_artifacts are introduced only as the data projection required by the first real Digital Use runtime. A persistence-only shell is not a separate product Slice.

### C-02 — Is Slice 12 allowed to define its own node list / route table?

**CLOSED — NO.**

It consumes Slice 11. Any duplicate production route/node registry is forbidden.

### C-03 — Is there a separate Assessment business truth/table?

**CLOSED — NO.**

The approved architecture names Scene Node State + Evidence + artifacts. POST /assessments is an API/action surface, not permission to create a second Assessment source of truth.

### C-04 — Does A200401 become a node?

**CLOSED — NO.**

It remains a record marker.

### C-05 — May total duration or historical band decide the problem?

**CLOSED — NO.**

Integrated Evidence is required.

### C-06 — Is under six rejected from Digital Use Scene?

**CLOSED — NO.**

No universal minimum-age Scene gate exists.

### C-07 — What if 01000 needs a concrete scale?

**CLOSED BY SCOPE.**

Current authoritative Docs approve the categories and node semantics but do not freeze a concrete item bank/scoring algorithm. Slice 12 implements the consent/category/artifact/handoff boundary only and MUST NOT invent professional instrument content. A future approved content/instrument contract may plug into that boundary without changing this Slice’s runtime ownership.

### C-08 — Does 01004 consent replace other Consent?

**CLOSED — NO.**

It is purpose-scoped supplemental-assessment consent only.

### C-09 — Does A2007 schedule reminders?

**CLOSED — NO.**

It records the user timeline and follow-up draft/basis. Active follow-up schedule / jobs / notification delivery are downstream Phase 4 capabilities.

### C-10 — Does A2010 activate A3000?

**CLOSED — NO.**

It completes the summary and exposes the canonical downstream route. A3000 remains owned by the later FAMILY_ALLIANCE runtime.

### C-11 — Where is the Assessment → Problem Formulation handoff?

**CLOSED.**

The handoff occurs only when the approved Assessment sufficiency contract and current Manifest/phase metadata permit it. Slice 12 invokes the authoritative Slice 8 internal command; it does not infer the transition from numeric adjacency and never bypasses PROBLEM_FORMULATION.

### C-12 — Can model output choose routes?

**CLOSED — NO.**

Deterministic routing remains authoritative.

### C-13 — Can unresolved user intent be stored as a false YES/NO fact because the product has a fallback branch?

**CLOSED — NO.**

The branch follows the canonical fallback, while original uncertainty/provenance remains intact.

### C-14 — Can completed Assessment history be destructively reset on reassessment?

**CLOSED — NO.**

Reassessment preserves historical Evidence/artifacts and advances through explicit revisions/superseding records.

### C-15 — Does this Slice grant child/participant access?

**CLOSED — NO.**

No new participant visibility or mutation authority is created.

### C-16 — Are there any unresolved product decisions required for Plan AI 2?

**CLOSED — NO.**

Open Product Decisions = **0**.

---

## 26. Narrow Reconciliation Status

- Selection Gate: **PASS / NOT REOPENED**
- Selected capability: **Digital Use Assessment Runtime（A1001–A2010 canonical subgraph）**
- V1 Phase: **Phase 2**
- Specify / Clarify: **COMPLETE / NOT REOPENED**
- Integrated Triage Authority: **RECONCILED**
- Current dependency truth: **FINAL-CLOSEOUT VERIFIED TO main ac3e6212c06781a8597af5928a08c62a24623889 / CI #429 SUCCESS**
- Open Product Decisions: **0**
- Scope Expansion: **NO**
- Docs Modified by reconciliation: **NO**
- Production Code Modified by reconciliation: **NO**
- Plan / Checklist / Tasks: **RECONCILED ON COMPANION PLANNING ARTIFACTS**
- Audit 1: **RE-EXECUTED BY NARROW RECONCILIATION**
- Design / Authority Gate: **PASS**
- Implement Gate: **OPEN — READY FOR SLICE 12 DEVELOPMENT**

The Spec is authority-consistent for Slice 12. The remaining blocker is an upstream integration prerequisite, not an unresolved Slice 12 product/planning decision.

---

## 27. Narrow Reconciliation Stop Boundary

The original Plan AI 1 Selection / Specify / Clarify work is not reopened. This reconciliation stops before production implementation.

Permitted next action is Slice 12 production development beginning from the frozen task sequence after T1201. This closeout does not itself implement production runtime, migrations, tests, A3000+ runtime, or downstream Slice capabilities.

## Phone Use Contract release follow-up

V1-D42 and V1 Technical Design §12.6 and §40 require current exact Professional Content approval for professional examples and FAQ guidance. A4002 examples and A4011 FAQ require proof bound to the specific asset, Scene and content version, source blob and content hash. The independently attested qualification must cover the asset and Scene package and be valid at review and release. The reviewer must have held the exact Staff assignment at review and must retain it at release. The asset remains unavailable when this proof cannot be established.

After resolving external approval, the server protects the current Case and locks the exact Staff assignment in the final release transaction. It resolves the same publication again under those locks and withholds the asset if the authority withdraws or changes the proof before the release decision. Current validity uses the database clock at the release decision. FAQ also requires the same active Contract version as the first authorized read. A4002's product-frozen template remains governed by its existing route and content rules.

V1-C43 and V1 Technical Design §18.3 and §27B.3 require current Compliance evaluation before A4003 simulation responses are released, including responses saved by settled commands. The adult-only audience in V1-C40 applies to live training and any saved simulation text even if the current feature policy uses baseline minor access. Missing or unresolved applicability blocks release of saved simulation text. The server retains the settled result without running the command again. When a policy requires a usage reminder, the feature remains blocked until reminder enforcement exists.

## FE-012 current phone-use agreement versions

Phase 2, PHONE_USE_CONTRACT. A4010, A4011 and A4012 (V1-C07, V1-D24, V1-D26 and V1-D41; Technical Design §§12.6, 28.6, 29.3).

- The authorized current read must distinguish the family's ACTIVE agreement from the independent open DRAFT or PENDING_CONFIRMATION in the same Case. Each visible version retains its identifier, version, draft revision and review state. One signature does not replace the ACTIVE agreement. The second valid signature atomically replaces it and closes the open revision.
- Stored ACTIVE status alone does not establish current execution eligibility. The read must distinguish a valid execution basis from ACTIVE status under review, Safety Hold, loss of applicable Case or Scene eligibility, invalid upstream dependencies, or loss of child participation or applicable consent. Current read authorization still governs disclosure to each viewer. Previously confirmed versions and confirmation provenance remain historical facts.
- Preserve the existing single-version current response for clients using that contract. This read changes no command, release decision, eligibility rule, execution period interpretation, professional content or historical artifact.


## FE004 product fact collection — PROPOSED（2026-12-02）

本节为原Scope012/Phase2的正式规划Draft候选，未Spec/Planning Freeze、未Audit1或新增实施准入。承接Base为正式Main 25d7c753933861bf37f06c15ace2fea7d3a43aee（#332/#333/#299均已合入；复用已审f7ba183eb80b70a5d378c0ada8ed3a4bbf41643a三文件候选）。上游为U05、V1-C02/C03/C21、V1-D01及当前产品A1001/01002/01003、文档使用规则5–7，技术§12.2/§12.3、§27/§28.11、§38；四份Authority方向/技术边界不变，不改Docs或创造专业批准。

2026-12-03，Owner已同意仅按现有Docs的设备、用途、时长和实际影响事实采集范围推进正式规划，由总负责人复核后提交Draft；不记录Spec/Planning Freeze、题面发布或实施授权。原T1210的Evidence语义及历史验收保留，当前只规划事实呈现、来源/未知保真与单源技术合同。

### 用途判定和当前可直行证据

A1001现行产品正文明确要求采集设备、三类用途、最近两周分用途时长、睡眠/学习必要事务/现实活动影响及用户来源/估计；现有FR-005、§8.2和私有A1001Response已实现这些记录语义。因此按这些已批准事实规划简明说明与真实字段控制，不需把事实记录伪称新量表/专业审核。但现行R07展示范围与Scenario38仍明确将整个A1001置UNAVAILABLE，必须先将这一过度按节点分类的下游规划收敛并获独审，不能直接改测试求绿。本节仅提出该窄差异。

01002/01003分别有原题/原A–F选项及用户报告、选择数、分流的产品来源；准确转录不自动批准任何专业用途。两节点保持各自现行受审范围和门禁，本A1001增量不另作用途裁决、改变可用性或发布题面。真正专业问卷/维度、评分、cutoff、临床/诊断解释、干预建议或Safety专业规则仍受使用规则5真实批准版本门禁，不能以PRODUCT_FROZEN一概放开。01000与其它专业包保持原门禁。

- FR-FACT-01 [UPSTREAM:U05,V1-D01;A1001;原FR-005] A1001只给家长简明事实说明和真实字段映射；正文不照搬“记录/至少/向用户说明”等开发指令，也不出现Evidence、专业阈值、schema/字段路径等内部字样。保留真实产品来源与产品内容版本，question可为null；不得赋予虚构专业provenance、approved或诊断含义。
- FR-FACT-02 [UPSTREAM:V1-C02/C03;A1001;原FR-003/005] 既有私有A1001Response需沿现有contracts schema单源发布，服务改为消费同一schema；导出的类型和正式生成组件服务前端专用事实控制。保持当前合法payload、dedup/校验和持久来源语义。保留generic response外层旧用法，不新增路由或通用表单框架，不复用A2003 interview。不能用手写前端字段类型或untyped any替代单源强类型。
- FR-FACT-03 [UPSTREAM:A1001;原FR-005] 设备、三用途、分用途时长、三项影响的真实state与certainty映射必须逐字段一致；不以总时长/历史band给出判断。不知道/未采集/拒绝/不适用不补值；用户报告年龄不覆盖合规年龄。设备未知不能伪造OTHER；首批不新增历史band控件，旧band仅按既有适用年龄校验继续接受，不创造6岁以下band或统一最低年龄。
- FR-FACT-04 [UPSTREAM:01002/01003;原FR-006/007/008] 仅保留两节点各自现行受审范围、原文/原选项及其既有使用后果，引用其正式审定来源；本增量不另行审定或放开题面。保留原始用户选择和未知/拒答等真实状态。01002最多两项、A不排他且可与F并选、含F既有01005优先；01003单项、其F在01002非F后保持01006路由；双F仍01005优先且不丢01003来源。不得把F视为临床确诊、重写标签或新增评分/阈值/专业解释。
- FR-FACT-05 [UPSTREAM:使用规则5–7,V1-C21;原FR-015/016/019] 事实内容可见性不改变actor/Family/Case/target/当前版本、node可达性、Safety/Consent/Compliance、幂等及原子门禁；GET无写，提交在既有入口重验。PRODUCT_FROZEN不是专业资格；01002/01003保持各自当前门禁，未获批准的内容及真实专业内容保持UNAVAILABLE，不制造正规批准或全局跳过专业门禁。
- FR-FACT-06 [UPSTREAM:U05;原Scenario38/R07] 正式验收替换必须在冻结范围内将“整节点全不可用”拆成明确可用的A1001产品事实与仍不可用的专业用途，并新增更强反例，不删掉保护。§12.8与Scenario38现已并列标明当前运行保护和Freeze前待审的唯一窄目标；原R07-REG-04/R07-CONTENT-03运行测试当前仍有效，本Proposed未使旧失败消失，既有13项隔离schema检查不是官方PG/HTTP/CI或正式前端验收。

### Proposed acceptance traceability（非第二验收源，未生效）

唯一待冻结验收为§12.8/Scenario38的当前/目标断言；下表仅作对应说明。

| 现行范围 | 冻结本增量后的窄候选 | 保留/新增防护 |
|---|---|---|
| §12 API内容范围第8项/R07-REG-04/Scenario38将A1001、01002、01003整体列专业不可用 | 仅明确采纳A1001非专业事实说明；01002/01003在用途裁决前不改 | 真实产品来源、家长可读说明、无诊断/虚构批准；01000及未批准专业内容仍精确缺项 |
| R07-CONTENT-03当前断言A1001 body/null、UNAVAILABLE | 改为授权实库读得A1001事实内容并与版本/来源绑定 | 增设01002/01003/01000不可用实测，非成员/跨案/漂移/安全阻断、拒绝零副作用不弱化 |
| A1001Response私有、public responses.response泛型 | 单源共享schema与可生成的强类型组件，不改变旧合法提交 | 严格额外字段拒绝，UNKNOWN/DECLINED/ESTIMATE、去重、band细化及actual Evidence记录保持 |

仅当相关用途/文案、单源组件和这一验收变化经独立规划审核并明确冻结，才可执行相应生产改动。01002与01003继续各自现行受审范围，不能用A1001许可代替其各自审定；两节点独立交付不作为本事实采集范围的新增审定任务。实现任务见规范[tasks.md 的 FE004 A1001 product fact collection 区段](tasks.md#fe004-a1001-product-fact-collection)；该文件旧任务前缀及历史完成证据逐字保留，六项新增任务仍未勾选。
