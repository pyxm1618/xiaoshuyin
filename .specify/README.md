# Xiaoshuyin Spec Kit Governance

## Pinned baseline

This repository adopts **GitHub Spec Kit Core v1.2.1** as the process baseline for V1 implementation governance.

When using a shell-enabled coding environment, install the pinned official CLI from the official GitHub release. Do not float to latest during an active feature without an explicit governance update.

Community extensions are intentionally **not** part of the initial baseline. The project already has detailed product, architecture, testing, safety, and release contracts; adding multiple governance extensions now would create overlapping authorities.

## How Spec Kit is used here

Spec Kit is a process harness, not the source of product or architecture truth.

For each implementation slice use the production path:

`constitution → specify → clarify → plan → checklist → tasks → analyze → implement → converge`

Project-specific templates in `.specify/templates/` add mandatory upstream traceability, scope boundaries, and verification evidence.

## Slice delivery workflow

Use the same sequence in either PR mode.

Specify → Clarify → Spec Freeze → Plan → Checklist → Tasks → Analyze → Audit 1 → Owner development authorization → Implement → Verify and converge → Audit 2 → Owner merge → Post-merge verification

| AI role | Responsibility |
| --- | --- |
| Planning AI 1 | Complete Specify, Clarify, and Spec Freeze. Bind the requirement scope and acceptance criteria to the exact Spec Blob. |
| Planning AI 2 | Lead Plan against the frozen Spec, then Checklist, Tasks, Analyze, Audit 1, and Planning Freeze. Record the exact planning Blobs reviewed at Audit 1. |
| Development AI | Implement, test, and converge the authorized scope against the frozen planning artifacts after Audit 1 and Owner authorization. Keep frozen scope and acceptance criteria intact and return material changes to the affected planning and audit gates. |
| Independent Audit AI | Join the slice as a new auditor at Audit 2 only. Review the exact implementation candidate and real verification evidence before merge. |

- **Mode A, one PR.** Use one branch and PR when protected Main already grants the feature every production path needed. Complete the planning stages and record Audit 1, Planning Freeze, and Owner development authorization before implementation on that PR.
- **Mode B, two PRs.** Put planning, the finite Ownership admission, and Audit 1 in PR 1. The Owner must merge PR 1 through formal CI, and the authorization must be effective before PR 2 consumes those paths. PR 2 carries implementation, tests, evidence, and Audit 2. Slices with individually completed Audit 1 and clear dependencies may share one admission PR when each path is concrete, finite, and conflict-free.
- **Exceptions.** Give a concrete engineering reason for any additional PR, such as an Authority revision with a required prior grant, an actual dependency, an independent deliverable, a defect or necessary evidence repair, or a machine gate that requires distinct changes.

### Stage records and transition

Use comments or reviews on the corresponding PR to record Specify and Clarify, Spec Freeze, Plan, Checklist, Tasks, Analyze, Audit 1, Planning Freeze, Owner authorization and handoff, Audit 2, and post-merge verification and delivery. Record reviewed scope, the relevant file Blobs and Head, evidence links, open issues, and authorization status. Planning Freeze identifies the exact Git Blobs of Spec, Plan, Checklist, Tasks, and any frozen acceptance contracts reviewed in Audit 1. A stage may reference a verified historical candidate with its identity. Stage records need no administrative commit, new PR, fresh CI, or Main synchronization. Machine gates still evaluate repository state and actual evidence.

Existing lines may continue authorized implementation, testing, repairs, independent audits, and technical delivery in their existing PRs. Carry forward frozen artifacts, approvals, and evidence for their recorded scope. The Owner's transition supersedes administrative splits and repeated synchronization without material impact. No migration of existing PRs or frozen files is required. New Slice delivery uses this workflow after this change and the required Main verification pass.

### Main drift and merge coordination

Synchronize for a changed dependency, Authority or protected contract, an actual conflict, a development blocker, or the final merge window. Retain the original audit record. An independent auditor may carry forward its unaffected scope after comparing the frozen Blobs, code delta, relevant Authority, contracts, dependencies, and affected environment. Record the comparison, residual risk, any targeted re-verification, and the exact candidate covered by the final audit. Re-audit the affected scope when any of those inputs changes materially.

Strict required checks still govern actual merge. The Owner's designated merge coordinator schedules the sole merge window and coordinates any final Main synchronization. Request a window after substantive changes, internal review, and local verification. During the window, parallel development and testing can continue while non-urgent merges wait. Release the window when substantive repair is needed. The Owner alone decides to merge, and the corresponding Main checks must be verified afterward.

For final evidence record the PR Head, Base SHA, Git merge base, actual tested commit and Tree, workflow run ID and attempt, and final merge commit once available. Use the PR record, Git parents and Tree, and the run's checkout or verification artifact. GitHub may run PR checks against a synthetic merge commit.

## Feature lifecycle and what the gate enforces

Spec Kit delivers a feature in stages, and the governance gate accepts those stages:

| Stage | Artifacts present | Gate behaviour |
| --- | --- | --- |
| 1 — specified | `spec.md` | spec sections and an upstream identifier are required; `plan.md` / `tasks.md` may be absent |
| 2 — planned | `spec.md` + `plan.md` | plan sections are required; a plan without a spec fails |
| 3 — tasked | `spec.md` + `plan.md` + `tasks.md` | every task needs `[REQ:...]` and `[VERIFY:...]`; tasks without a plan or spec fail |

A feature directory without `spec.md` is always invalid. Stages only remove the
requirement to have *later* artifacts; nothing about traceability is relaxed.

`specs/` directories starting with `.` or `_` are reserved and not treated as features.

## Machine-verifiable change provenance

Production implementation ownership is repository-controlled by
`.specify/implementation-ownership.json`. A change-binding manifest may select only a
feature that the registry already authorizes for each production path. Shared ownership is
finite and explicit, longest-match resolution is deterministic, and an unknown production
path fails closed. Ownership-registry changes are governance-sensitive and must not be
combined with product implementation/change-binding changes.

Authority convergence is repository-controlled by
`.specify/authority-unit-registry.json`. The registry defines stable Authority Unit
identities and, where an Authority unit is allowed to affect an existing feature, the exact
feature/spec, downstream requirement selector, and required artifact set. A PR cannot
create these bindings while changing the Authority text. `NO_DOWNSTREAM_IMPACT` is
available only for a registry-declared non-normative unit and a finite allowed exemption
kind; substantive units fail closed until their downstream convergence binding exists.

Completed task evidence uses feature-bound provenance: task feature identity → merged
implementation PR/head → actual PR changed-file set → concrete implementation and
verification artifacts. Evidence artifacts must be present in the referenced PR delta, and
the checked task `[VERIFY:...]` contracts are digest-bound. A successful unrelated PR or
generic successful CI run cannot be reused as universal task evidence.

### Delivery, task registration, and release

Record each status independently on the original delivery PR.

| Status | What it establishes |
| --- | --- |
| TECHNICAL DELIVERY | Required implementation, task acceptance coverage, applicable tests and environments, and independent audit are verified. Report BLOCKED, FAIL, or NOT VERIFIED when the corresponding substantive condition is unmet. |
| TASK PROVENANCE REGISTRATION | Repository task checkboxes are supported by the existing machine evidence contract. A verified delivery can carry DEFERRED / NOT REGISTERED while this administrative work waits. |
| PRODUCTION APPROVAL | Record the applicable production, business, professional, compliance, and real-platform approvals and evidence. Keep absent approvals or evidence explicit. |

Use verified technical delivery for downstream work whose real dependencies are satisfied. Deferred task registration alone does not block that work. Where a downstream gate requires machine-registered completion, that condition still applies. Batch necessary registrations across delivered slices when practical. If a v4 grant is required, batch eligible grants on the trusted baseline first and consume them in a later batch. Preserve historical registrations and the immutable legacy baseline.

The machine formats still have these limits. v3 FEATURE_IMPLEMENTATION requires both the feature Spec and Tasks in the actual implementation PR delta. v4 POST_MERGE_CLOSEOUT requires separate merged planning, governance, and implementation sources and a prior trusted registry grant. Keep frozen artifacts intact. Record the delivery and defer registration when the actual source graph cannot satisfy the existing format.

## Required CI

Both workflows run for PRs to Main on opened, synchronize and reopened, and for pushes to Main. Draft/Ready status changes alone neither start nor cancel CI. New candidate runs for the same PR supersede its older runs. Main pushes always get full verification. Strict up-to-date protection requires verification against the latest Main before merge; refresh the PR from Main during the existing coordinated merge process.

A Draft can receive **Draft feedback** for edits confined to the non-binding working note (.specify/working-notes.md) or to the standard Specify, Plan, Checklist and Tasks artifacts of one new feature. It can also receive targeted feedback for at most five domain test files, together with G1 inventory updates confined to those changed tests. Changes to production code and existing feature planning artifacts use the formal route. The workflow compares the complete Git delta against the exact protected target event base and runs the classifier from that base. Authority, executable verification plans, contracts, governance, shared dependencies, policy changes, and anything unclassified take the formal route. If the base does not yet have the policy, full verification runs. Working notes must remain outside the inputs to tests, builds, governance and policy. Move durable decisions to the existing governed artifacts.

For ordinary local development, run `bunx vitest run --allowOnly=false path/to/focused.test.ts` and the relevant project verification commands before pushing. The hosted targeted check verifies the selected reports against the current inventory and checks it against the reviewed baseline using the first-batch gate. If changing test identities or the source digest for a formal candidate, refresh the first-batch inventory using its existing updater.

A successful Draft feedback check carries no merge eligibility. The five formal CI checks report failure on feedback-only candidates, and Spec Governance runs separately. Ready candidates and both protected branches must have all six required checks with exact run evidence. A status-only transition preserves the existing full run, including a run still in progress; do not re-run it merely to mark Ready. If the current exact candidate has received only Draft feedback, explicitly select Re-run all jobs on its original CI run (or use `gh run rerun RUN_ID`) to request the required formal verification. Verify the PR Head, latest protected target base and tested checkout still match before requesting the re-run; if they have changed, use the normal synchronization flow instead. Every CI re-run that executes the route job selects Full regardless of the original Draft event payload. Do not use Re-run failed jobs or individual-job re-runs to promote Draft feedback. A Ready PR's subsequent new commits still receive Full automatically. The merge gate remains closed until the actual five formal jobs and separate Spec Governance have passed. This procedure applies to runs using this updated workflow; older runs retain their original workflow and require normal synchronization to the new baseline. A failed, skipped or cancelled formal job cannot satisfy its required check. The privileged governance read token is selected only for protected Main pushes. Both workflows accept only `main` and `integration/dot-v1`: each requires its own matching protected ref, six strict GitHub Actions checks and verified event identity. Integration push comparisons use the real before/after commits. New integration evidence is not Main evidence. Existing Main records inherited at the common ancestor remain valid. GitHub [omits the bypass list for callers without ruleset write access](https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset). A read-only result with that field missing does not certify an empty list; verify it through the existing independent merge-window review, without adding a privileged token to PR jobs. For local auxiliary verification set `GOVERNANCE_TARGET=integration/dot-v1`; the default remains Main, and local results are never Actions evidence.

## Docs/** change control

`Docs/**` contains the approved product and technical sources. The old
`approved-docs-change` label is retained only as historical repository metadata; it has
**zero authority** in the governance gate and cannot authorize an Authority change.

For any revision to one of the four Authority Docs, Spec Governance requires:
- the refreshed machine-derived `.specify/authority-inputs.json`;
- exactly one changed `.specify/authority-impacts/*.json` contract binding previous/new
  Authority blob identities;
- an explicit impact classification;
- exact affected authoritative specs and required downstream artifacts when impact exists;
- proof that every declared downstream item exists and changed in the same convergence PR;
- a finite controlled exemption contract for legitimate metadata-only/no-downstream-impact
  corrections.

The repository uses a **Single Owner + AI Development + Independent AI Audit + Automated
CI / Governance Gates** model. GitHub human approval is not a repository gate:
`required_approving_review_count = 0` and `require_last_push_approval = false` are valid.
The Ruleset must still protect the default branch, require review-thread resolution, require
exactly the six approved status checks, forbid unauthorized bypass actors, and retain
deletion / non-fast-forward protections. Independent AI audit remains required as
development-process verification evidence against the exact candidate Head; it is not a
GitHub `APPROVED` review and must not be encoded as one.

## Verifying this layer

```bash
specify version                                        # must report 1.2.1
specify integration status                             # active integration + managed files
node .specify/scripts/validate-governance.mjs          # repository governance gate
node .specify/scripts/tests/run-governance-tests.mjs   # lifecycle + Docs gate self-test
```

Do not run `specify integration upgrade --force`: the four Xiaoshuyin templates and the
constitution are intentional local customization and would be overwritten.

## Existing Xiaoshuyin roadmap

Do not create a new roadmap. Use `Docs/V1技术设计.md` Phase 1–6:

1. Common Core foundation
2. Digital Use Scene faithful implementation
3. Professional knowledge and AI
4. Execution loop
5. Long-term memory, safety operations, and data rights
6. Real small-scale validation

Each Spec Kit feature is a small slice inside one of these phases.

## ChatGPT / Superpowers

Superpowers may be used as the task-execution discipline for TDD, systematic debugging, plan execution, review, and verification-before-completion.

It does not replace Spec Kit artifacts or Xiaoshuyin's approved documents.
