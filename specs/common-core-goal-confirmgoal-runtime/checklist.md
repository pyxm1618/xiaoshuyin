# Common Core Goal / ConfirmGoal Runtime — Pre-Development Checklist

## Authority / Scope

- [x] Current main Authority re-read: Goal Contract, §6.7, §7.3, §12.3B.6, §28.3 and Phase 4.
- [x] Authority Phase identified as `Phase 4 — Execution Closure / 执行闭环`.
- [x] Early prerequisite is limited to enabling the current Phase 3 T1 canonical deterministic E2E to use the real `GOALS -> ConfirmGoal -> PLANNING` path; it does not start full Phase 4.
- [x] `ConfirmGoal` is the only formal GOALS -> PLANNING command.
- [x] A2010 solution-stage prerequisite must be COMPLETED before `ConfirmGoal`.
- [x] A2010 is eligibility only and not a phase writer.
- [x] `ConfirmGoal` must re-check current primary / advancement authority even when Goal creation previously passed primary.
- [x] Scene runtime is not a phase writer.
- [x] Plan / Intervention / Review runtime is out of scope.
- [x] Authority Docs remain unchanged.

## Governance

- [x] `.specify/implementation-ownership.json` currently has no Goal runtime owner on main.
- [x] Change-governance validator forbids ownership-registry + product implementation in the same PR.
- [x] Therefore production coding is blocked until this prerequisite lands.
- [x] `packages/authorization/src/authorize.ts` is registered as SHARED composition with a finite feature allowlist.
- [x] `packages/domain/src/index.ts` is registered as SHARED composition with a finite feature allowlist.
- [x] `packages/generated/openapi.json` and `packages/generated/openapi.d.ts` are registered as SHARED generated outputs consistent with the OpenAPI composition allowlist.
- [x] No error-handler/contracts ownership is pre-authorized; runtime must reuse existing public error contracts or stop for a separate minimal prerequisite if they prove insufficient.
- [ ] After this prerequisite merges, re-read latest main and open any required Authority Unit topology prerequisite separately; Authority Unit registry changes cannot coexist with a feature spec or production implementation.
- [ ] Only then create the runtime branch from the new latest main.

## Planned Runtime Evidence

- [ ] Goal persistence integrity / RLS / family isolation.
- [ ] Goal contract validation.
- [ ] current confirmed Problem Formulation binding.
- [ ] A2010 COMPLETED prerequisite.
- [ ] A2010 incomplete rejection with Case remaining GOALS.
- [ ] primary/advancement eligibility re-check at ConfirmGoal and changed-primary rejection.
- [ ] Authorization gate.
- [ ] Consent gate.
- [ ] Safety gate.
- [ ] Compliance gate.
- [ ] stale formulation rejection.
- [ ] wrong phase rejection.
- [ ] duplicate ConfirmGoal convergence.
- [ ] concurrent ConfirmGoal convergence.
- [ ] atomic confirmation + GOALS -> PLANNING.
- [ ] static proof that A2010 cannot directly write PLANNING.
- [ ] integration path through A2003-A2010 without administrator SQL phase write.
- [ ] generated OpenAPI artifacts synchronized with the source projection.
- [ ] Contract / Static / Migration / Unit / Integration / Spec Governance / verify-all PASS.

## 08 / O1 supplemental requirements-quality checklist (candidate)
- [x] Traceable to V1 product §1.2/§2.6 and V1-C05/C20/C21; no arbitrary private source or new Consent purpose.
- [x] 044 producer/consumer mismatch and 056 exact downstream predicate identified; no child manager capability, no alternative phase writer.
- [x] Defined exact predecessor and one successor version; parent-only Goal remains legal.
- [x] Separate explicit action confirmation/retraction from ordinary reply; source history and dependency review kept separate.
- [x] Exact finite path candidate, current open PR overlap recorded (not full reservation certification); no implementation diff, no old task completion changes.
- [ ] Independent Audit 1 confirms complete concrete proof boundary (actual RLS/ACL, transaction identity, exact proof access, locks and actual migration reservations), DTO and downstream compatibility; any required additional exact path is separately admitted. 
- [ ] Candidate main/Head CI all six required checks and Owner merge of admitted registry/plan.
- [ ] AI 2 acknowledges shared writer sequencing with #247 and exact merged planning input before implementation.
- [ ] Live backend acceptance and independent Audit 2; frontend actual platform separate.

- [ ] Review of revision 2: independent 08 signer/provisioner, exact protected reader/trigger, legacy RLS preservation and Family fence/withdrawal protocol; independent audit of complete reservations and AI 2 acknowledgement remain pending.

- [x] Revision 3 planning selects exact protected lineage-existence access, including pre-first-SAVE retraction; no raw successor exposure.
- [ ] Independently verify RLS predicate permits exact successor existence but no unrelated marked row; real PostgreSQL/HTTP pre-first-SAVE retraction negative remains unrun.

- [x] Bounded exact remote reservation evidence submitted: every listed branch tip classified, outstanding comparisons and planning/registry scan retained; 059/060 no conflict found at snapshot.
- [ ] Independent reviewer verifies inventory, current ref drift and AI 2 shared-writer handback; no full Audit 1 PASS or effective reservation yet.

## O1 protected retraction clarification

- [ ] Independently review the exact revision 5 planning Head. Verify the app never needs direct access to a marked origin. In the retained sole protected entry, retraction derives the exact origin and a same-key CONFIRM receipt re-checks the exact persisted source and lineage using the approved locks.
- [ ] During implementation, exercise ordinary protected retraction with no retained original receipt and verify the minimal returned facts match the actual successor. Keep the existing public request, authorization, withdrawal and privacy boundary.
- [ ] Exercise a CONFIRM retry before first manager SAVE, the same retry after retraction or a change of basis, and a protective RETRACT retry after a change of basis. Confirm the valid receipt is unchanged and there are no added business writes or direct app reads.
