# Tasks: Slice 27 — Professional Retrieval Evaluation

**Input**: [Spec](./spec.md), [Plan](./plan.md), [Checklist](./checklists/requirements.md); all tasks are UNEXECUTED. No grant of development permission. A = independent mechanics; B = actual owner integration; C = formal professional evaluation. Stable machine-readable task lines with REQ and VERIFY; verification anchors are exact paths, not claims that files already exist. All development checkboxes deliberately unchecked.

## Group A — Independently useful mechanisms

- [ ] T2701 [REQ:V1-X14; FR-001, FR-012] Verify group admission, exact main and allowed scope (read-only) [VERIFY:tests/evidence/professional-retrieval-evaluation-mechanics.json]
  - Prerequisite: planning accepted, actual Owner development authorization, current Main CI, exact planning blobs/Audit 1 and governance; verify no conflict against current diff and open PRs. Read-only before first write, evidence captured prospectively and archived with actual implementation. No production entitlement. Only seven exact Group A paths in Plan; tests/ is a fixed exemption from production ownership, no dummy binding or registry change; no permission to edit other files. Record actual prospective path/admission and the separate task-completion provenance limitation in Plan; scoped development evidence can be delivered without checking task boxes. Admission state WAIT_OWNER / VERIFY_CURRENT. Completion: signed/attributable actual admission and exact paths; if missing stop this group. V01.

- [ ] T2702 [REQ:V1-C27, V1-C28; V1技术设计 §13, §32.6; FR-003, FR-005, FR-006, FR-012] Implement minimal deterministic projection, ranking metrics and fixed-case aggregation with independent oracle [VERIFY:tests/ai-eval/professional-retrieval/metrics.test.ts]
  - Prerequisite T2701; WAIT_OWNER. Paths: tests/helpers/professional-retrieval-evaluation/metrics.ts; tests/ai-eval/professional-retrieval/metrics.test.ts, oracle.ts, synthetic-fixtures.ts only. RED then GREEN; use explicit synthetic rank/grade/corpus bindings, no Gold types or candidate interfaces. Independent expected lists and formula calculations; test multiple chunks/version confusion, short window/caps, ties, primary/supporting/absent judgments, expected-empty/UNKNOWN, zero-denominator, per-dimension overlapping cases, macro and equal-K delta. Run V02 exactly; retain RED, GREEN, hand example, oracle independent code, actual output and exact diff. Complete only zero skips and required negatives pass without weakened inputs.

- [ ] T2703 [REQ:V1-C20, V1-C21, V1-C22, V1-C25, V1-C27, V1-C28, V1-C39, V1-C41, V1-X01; FR-002, FR-003, FR-004, FR-005, FR-006, FR-008, FR-009, FR-010, FR-011, FR-013] Validate synthetic observations, comparability, provenance and truthful failure/eligibility states [VERIFY:tests/ai-eval/professional-retrieval/observations.test.ts]
  - Prerequisite T2701, coordinate with T2702 fixture contract; WAIT_OWNER. Paths: tests/helpers/professional-retrieval-evaluation/observations.ts and tests/ai-eval/professional-retrieval/observations.test.ts; read T2702 files, no shared edits without same-group coordination. No upstream schema, policy engine or authority mock credited as real. Inject stale/cross-attempt, missing cells, unsupported cap, duplicate identity, wrong version, forbidden pre-rank/egress despite clean final list, invalid rerank mapping, verified empty vs blocked, unresolved label and A actual-fail vs not-attempted vs missing C, invalid rubric and current-evidence drift. V03 zero skips; record actual RED/GREEN, fixture IDs/digests, negative evidence; require non-compensation and no invalid formal claim. Test-only validation cannot establish actual external authority.

- [ ] T2704 [REQ:V1-C27, V1-X14; FR-005, FR-011, FR-012] Recompute mechanics independently and hand off bounded synthetic evidence [VERIFY:tests/evidence/professional-retrieval-evaluation-mechanics.json tests/ai-eval/professional-retrieval/metrics.test.ts tests/ai-eval/professional-retrieval/observations.test.ts]
  - Prerequisite T2702/03; WAIT_OWNER. Only mechanics evidence path and existing admitted Group A tests if needed for RED/GREEN fix. Run both Vitest files explicitly, compare independent oracle and hand calculations, negative coverage, deterministic output across repetitions, inspect exact diff and no I/O. Evidence contains actual subject, commands, exit statuses, test counts, digests and scope SYNTHETIC_MECHANICS, no formal approval. Complete only positive verified evidence; generic CI alone insufficient.

## Group B — Actual contracts and candidate integration

- [ ] T2705 [REQ:V1-C20, V1-C21, V1-C22, V1-C37, V1-X01, V1-X14; V1技术设计 §13, §32.13; FR-001, FR-002, FR-003, FR-006, FR-007, FR-009, FR-010, FR-012] Resolve real dependency and exact execution seam per route (read-only) [VERIFY:tests/evidence/professional-retrieval-evaluation-integration-admission.json]
  - Prerequisite T2701 for applicable read-only admission; discovery may run independently of formal approvals. Current C public entries present, no proven same-attempt complete trace contract; B/A incomplete; 018 absent on Main. Read actual merged owner implementations and audit/evidence lineage; actual Gold reader/validator, exact scope/corpus/hash and labels, same-attempt trace of prefilter/rank/rerank/release, actual candidate cap/config, permission and resource measurement capability, Promptfoo version and safe local invocation. Verify current 019–023 environment and actual owner gates, not historical reports alone. Record positive/blocked per route, actual A failure disposition if evidenced, no guessed fields. Exact path/command and any needed owner change / separate ownership admission must be reviewed and frozen before affected code. Anchor evidence archived only in authorized implementation; no writes during discovery. Complete only with exact supported seam for applicable route(s), or report BLOCKED, not full PASS. V05.

- [ ] T2706 [REQ:V1-C20, V1-C21, V1-C22, V1-C25, V1-C27, V1-C28, V1-C37, V1-C39, V1-C41, V1-X01, V1-X14; FR-001, FR-002, FR-003, FR-004, FR-006, FR-009, FR-010, FR-011, FR-012] Bind actual admitted candidate and Gold consumer to controlled evaluation/trace and Promptfoo local deterministic assertions [VERIFY:tests/ai-eval/professional-retrieval/integration.test.ts tests/evidence/professional-retrieval-evaluation-technical.json]
  - Prerequisite T2704 and per-route T2705 positive, exact reviewed follow-up integration paths/commands, Owner authorization, real relevant 018/owner seams and permissions. Current BLOCKED for integration; no need to wait for all candidates to implement a genuinely admitted individual consumer. Only exact paths subsequently admitted under Plan, no upstream changes. Execute V06 on isolated actual PG18 with ordinary role and real existing owner gates, authorized nonpersonal technical fixture; independent oracle compares cohort/closer denied, actual ranking and rerank bijection, final prefix, empty/incomplete, actual query and egress call counts, current approval/permission and stale in-flight. Inject actual owner reader/validator mismatched release/corpus/case/context and invalid current approval before dispatch, and affected/unrelated lineage on reuse; no genuine Gold approval needed for a properly isolated contract fixture, but actual merged reader/seam is required. Use actual §32.10 fields/references, never invent scene nodes or reviewer identities. Actual provider use requires explicit run permission; deterministic substitute only contract test, not actual Stage A. Promptfoo uses the same deterministic evidence, local assertions and no remote judge. Retain actual test subject, environment/commands/raw sanitized evidence, precise failure status and cleanup. Complete applicable scope only with proven exact trace and actual negative tests, not Gold quality.

## Group C — Formal professional evaluation

- [ ] T2707 [REQ:V1-C20, V1-C21, V1-C22, V1-C27, V1-C37, V1-C39, V1-C41, V1-X01, V1-X14; 总体技术架构 §11.1; V1技术设计 §32.10, §32.13, §33, §40; FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011, FR-013] Execute and independently recompute actual formal Gold comparison and resource evidence [VERIFY:tests/ai-eval/professional-retrieval/formal.test.ts tests/evidence/professional-retrieval-evaluation-formal.json]
  - Prerequisite T2705/06 applicable real integration and actual technical evidence, current released 018 with all required coverage/reviewer, genuine approved pre-run rubric/threshold and decision constraints, run-specific source/purpose/egress and budget, comparable actual environment. Current BLOCKED_EXTERNAL plus B/A upstream. Missing evidence not failed A; genuine applicable §40 A FAIL preserves B/C comparison with explicit A no-score and no complete three-way claim. C mandatory. No fabricated rubric, no production selection. Only separately admitted exact test/eval runner/evidence paths. Execute predeclared schedule and actual candidate paths; preserve all case/route/attempt IDs, approved input manifests, real pre/post/egress evidence, measurements/cost UNKNOWN, raw metric and independent oracle, per-dimension denominators, failure/blocked/missing and affected drift. Apply zero-tolerance deterministic gates and actual approved policy independently. Use exact T2705 frozen Vitest/Promptfoo commands, capture real output, role/version/config, cleanup and SHA-256. Complete only actual authorized B/C formal execution and actual A execution or independently verified applicable §40 A feasibility FAIL; A failure alone cannot close T2707, missing B/C blocks full closure. Diagnostic measurements without pre-run approved decision policy remain diagnostic. Retain all warm-up/measured attempts and gate violations, §32.10 provenance and affected-current revalidation. Blocked tasks remain unchecked, no release claim. V07.

## Verification and convergence

- [ ] T2708 [REQ:V1-C22, V1-C27, V1-C28, V1-X01, V1-X14; FR-001, FR-010, FR-012, FR-013] Converge exact scope and prepare independent Audit 2 handoff [VERIFY:tests/evidence/professional-retrieval-evaluation-closeout.json scripts/verify-all.mjs scripts/guard-static.mjs]
  - Prerequisite actual admitted group delivery, T2707 if full formal claim; WAIT_DEPENDENCIES for full closure. Only admitted sanitized closeout evidence path, not changes to validators or scripts. V08 actual commands, compare precise base/head, frozen blobs, actual diff and ownership, six required CI and applicable archived evidence. A scoped mechanics handoff is not full Slice 27 completion. Independent new AI Audit 2 after development, Owner merge separate. Keep unexecuted tasks unchecked; post-merge task evidence only under actual provenance rules. Complete only with real applicable evidence and no unapproved scope drift.

## Exact Requirement / Acceptance / Success Mapping

| Frozen Spec FR | Task IDs | AS | SC |
|---|---|---|---|
| FR-001 | T2701,T2705,T2706,T2707,T2708 | AS-01,AS-09,AS-13 | SC-001,SC-005 |
| FR-002 | T2703,T2705,T2706,T2707 | AS-01,AS-02 | SC-001,SC-004,SC-005 |
| FR-003 | T2702,T2703,T2705,T2706,T2707 | AS-01,AS-02,AS-08 | SC-001,SC-003 |
| FR-004 | T2703,T2706,T2707 | AS-04,AS-05,AS-11 | SC-002,SC-004 |
| FR-005 | T2702,T2703,T2704,T2707 | AS-03,AS-04,AS-06 | SC-002 |
| FR-006 | T2702,T2703,T2705,T2706,T2707 | AS-05,AS-07 | SC-002,SC-003 |
| FR-007 | T2705,T2707 | AS-08 | SC-003 |
| FR-008 | T2703,T2707 | AS-04,AS-08,AS-10 | SC-002,SC-004,SC-005 |
| FR-009 | T2703,T2705,T2706,T2707 | AS-05,AS-11 | SC-004 |
| FR-010 | T2703,T2705,T2706,T2707,T2708 | AS-02,AS-06,AS-07,AS-11,AS-12 | SC-004 |
| FR-011 | T2703,T2704,T2706,T2707 | AS-01,AS-06,AS-09 | SC-004,SC-005 |
| FR-012 | T2701,T2702,T2704,T2705,T2706,T2708 | AS-13 | SC-005 |
| FR-013 | T2703,T2707,T2708 | AS-10,AS-12,AS-13 | SC-005 |

| AS | Explicit verification |
|---|---|
| AS-01 | T2705/06/07 actual admitted A/B/C and mandatory C, same inventory |
| AS-02 | T2703/05/06/07 actual release/invalid approval/corpus drift |
| AS-03 | T2702/04 independent ranking/math oracle |
| AS-04 | T2702/03/06/07 per-dimension actual label and hard gate |
| AS-05 | T2703/06 actual pre-rank denied control, egress |
| AS-06 | T2702/03/06/07 actual/synthetic state separation |
| AS-07 | T2702/03/06/07 same-attempt submitted/returned/final and delta |
| AS-08 | T2705/07 actual workload, resource evidence and comparability |
| AS-09 | T2703/04/06/07 fixture vs real vs incomplete vs observed A failure |
| AS-10 | T2703/07 authentic policy, no release on missing/invalid gates |
| AS-11 | T2703/06/07 real pre-dispatch/in-flight authority and no leakage |
| AS-12 | T2703/05/06/07 current drift/replay; affected-only invalidation |
| AS-13 | T2701/08 exact scope, governance, no owner mutation |
| SC-001 | T2702/03/05/07, AS-01..03 |
| SC-002 | T2702/03/04/06/07, AS-03..07 |
| SC-003 | T2702/03/06/07, AS-07..09 |
| SC-004 | T2703/05/06/07, AS-02,05,06,09..12 |
| SC-005 | T2701/05/06/07/08, AS-09..13 |

## Governance Task Index and completion contract

Use the existing task-line parser, stable T2701–T2708 and literal [REQ:...] / [VERIFY:...] at line end; no shadow registry. All paths identified above must be checked with actual repository validator. Prospective admission precedes first write; preserve exact frozen planning source PR, separately approved ownership/governance source where applicable, actual merged implementation PR/head/merge and real changed verification path, current VERIFY contract digests. For test-only Group A, the current validator exempts tests/ from production paths and forbids a change binding without product/unclassified changes. Current remote FEATURE_IMPLEMENTATION requires spec.md and tasks.md in the actual merged implementation delta; POST_MERGE_CLOSEOUT requires separately registered actual ownership and an actual production implementation binding. Preserve real test-only evidence but keep tasks unchecked until valid provenance closure is available; no dummy production module/registry grant, no rewrite of frozen Spec or falsely checked tasks. Any later closure rule change requires separate Owner review. This is not a development-start dependency for properly authorized Group A. No task checked in this planning PR. No changes to .specify registry, authority inputs, task provenance, guard, workflow or code.
