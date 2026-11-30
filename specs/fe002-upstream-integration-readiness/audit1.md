# FE-002 independent Plan / Audit1

## Verdict

**READY FOR IMPLEMENTATION within the explicitly bounded partial scope.**

No blocking finding was identified in this planning and ownership prerequisite change. This verdict does **not** establish production readiness, completion of U02, a complete family roster or child-profile recovery, legal approval, or real-platform WeChat verification. Implementation must consume the separately merged ownership registration and retain the repository's exact-head CI, independent implementation audit and Owner merge controls.

- Reviewed remote candidate: `c34a88b252d8153fa97d0c282fbc1f984bfc1790`
- Base: `2c07764a30e0ed428ee8fd3d8c88a1c825c95cd9`
- Candidate tree: `aa6d07dd2960d8e20882bfbdf54e0e487fa42910`
- Initial local review commit: `aa3dfdecec067f815a852480ae40e83ccf7afd67`
- Independent local verification established that the initial local commit and final remote candidate have the **same complete tree**; `git diff --exit-code aa3dfde... c34a88...` returned 0. The final candidate has the specified base as its direct parent.

## Scope and independence

This is a read-only review of the actual candidate contents, conducted independently from the planning / implementation execution. The reviewer did not modify repository files, implement code, post an external comment or review, or change a pull request. This temporary report is outside the repository.

Reviewed material includes:

- Repository `AGENTS.md`.
- All four Authority documents' applicable product scope, identity, consent, authorization, runtime, API, Phase and release sections.
- All four FE-002 planning artifacts and the entire implementation-ownership delta.
- Existing WeChat provider, runtime configuration, application composition, ordinary-login and invitation-provider error boundaries.
- Existing authentication hook, notice and statement catalogs, consent-read route, consent repository, complete consent gate, family authorization / transaction helpers and relevant RLS policies.
- Existing frozen YAML, generated-contract composition references, notices / consent / runtime regression tests and Slice 001's deferred non-guardian visibility clarification.

The actual candidate changes five files: the ownership registry and four planning artifacts. It changes **zero production implementation paths and zero Authority documents**.

## Findings

### Blocking findings

**None.**

### Nonblocking implementation note N1 — keep both production-composition tests deterministic

**Severity:** implementation watchpoint; does not block the plan.

**Evidence:** FE-002 `plan.md:79–82,109` explicitly calls out the runtime environment test and uses a placeholder `identity-binding-http-boundary.test.ts` name. There is also an existing production-composition caller at `tests/integration/production-readiness-e-startup.test.ts:24–27,40–53`. It currently invokes ordinary login without mocking fetch and asserts the old unavailable stub's `500 INTERNAL_ERROR`. Replacing that stub as planned will make this test call the real adapter unless its outbound request is intercepted. The actual invitation-boundary regression files include `tests/integration/identity-binding-bootstrap-route.test.ts` and `tests/integration/identity-binding-error-envelope.test.ts`.

**Implementation action:** update both production-mode tests to intercept the adapter's network call, deliberately produce a classified provider failure (for example a network failure returning redacted `503 DEPENDENCY_UNAVAILABLE`), and retain assertions that no account/session is created. Use the existing invitation regression filenames in the recorded test commands.

**Why nonblocking:** the design already requires no live credentials for automated tests, relevant regressions, actual command-output inspection and full required CI. This is a concrete test convergence point inside that authorized work, not a missing product decision or a reason to widen the production allowlist.

## Substantive assessment

### Traceability and ownership

The feature remains a Phase 1 completion slice with separately identified Phase 5/6 evidence dependencies. FR-001–009 map to U01/U02/U03, V1-C20/C29/C38/C39/C41/C44, V1-X02/X06 and the relevant Technical sections. Tasks keep requirement references and verification contracts; no task is falsely marked complete.

The ownership delta registers **exactly eleven** production paths, matching the plan with no missing or additional paths. Every new FE-002 binding is `EXACT`; it does not broaden the existing `packages/compliance/` prefix or authorize a generic backend rewrite. The explicit notices matcher preserves the three existing feature owners and adds FE-002. Existing shared matchers preserve their owners. The runtime-env matcher changes FEATURE to SHARED consistently with its now-two owners.

The prerequisite contains no production implementation or change binding, so it satisfies the prohibition on self-authorizing registry changes in a product implementation PR. The future implementation is required to supply its own change binding after that registration has landed.

### G01 — genuine provider semantics without changing identity authority

The planned adapter fits the existing `WechatAuthProvider.code2session` seam and returns only the validated openid. Ordinary login already calls the provider before opening its identity-write transaction (`apps/server/api/src/routes/auth.ts:34–39`), so an adapter failure can preserve the required zero-identity-write boundary.

The plan specifies a fixed HTTPS endpoint, no redirects, no automatic reuse retry, an end-to-end duration bound, a response-byte cap, strict response validation and redacted errors. It preserves the existing explicit DI seam, ordinary `{code}` contract, disabled-account rules, Account/Person cardinality and separate invitation bootstrap. The application-level error vocabulary already contains `WECHAT_AUTH_FAILED` and `DEPENDENCY_UNAVAILABLE`; the central handler has a narrow redacted operational-503 path (`plugins/error-handler.ts:85,114,168–172,218–235`). No error-handler ownership extension is necessary for the proposed behavior.

The review confirms design compatibility, **not** a successful WeChat exchange. Direct official-document retrieval was unavailable during the review, so no current-platform verification claim is derived from third-party search results. Fresh wx.login / actual mini-program / device evidence stays in T007 and is not needed to safely implement the bounded adapter with deterministic tests.

### G02 — unavailable facts remain unavailable

The proposed first-entry response has no OPEN alternative and no source of inferred legal or operational approval. Both opening and general necessary-authorization scope are explicitly UNAVAILABLE, with fixed reasons; the response contains no user facts, is uncached and does not grant business access.

This is a valid partial projection of U01/U02's failure/unavailable states. It does not pretend to complete the product's opening or privacy-choice capabilities. No liveness response, credential presence, developer fixture or static content version is promoted into an opening decision.

The proposed product-scope and AI-disclosure strings remain within the approved V1 digital-use direction and V1-C38. They are not new guardian-consent or legal text.

### G03 — immutable disclosure and evidence identities

The plan extends the existing catalog response with the exact body and separately hashed acceptance/revocation statements. It leaves the existing v1 body, title, purpose, effective timestamp and body hash intact.

The underlying notice source explicitly separates the notice body's hash from the evidence acceptance/revocation statement hashes (`packages/compliance/src/notices.ts:18–27,57–66,73–110`). Requiring missing catalog or statement identity to fail internally prevents silent substitution. Public access is limited to exact GET routes; neither consent history nor mutation routes are opened. This also resolves the current mismatch between the notices operation's frozen public contract and the global authentication hook.

### G04 — current-guardian consent administration, explicitly incomplete

The plan does not infer guardian authority from Family management, Family membership or historical consent. It derives candidates from actor-owned bound guardian-consent history, then independently checks same-family membership and the current UNDER_14 profile guardian.

The planned shape is restricted to subject ID and verified nullable current consent identity/version/status. It does not expose names, `person_profile_values`, general profile payloads, account bindings or Case data. Therefore it stays outside the specifically deferred non-guardian basic-profile visibility decision in `specs/001-family-identity-core/spec.md:66` and does not use the v1 consent to authorize MEMBER_PROFILE.

The existing consent-owner gate can only ALLOW the `GUARDIAN_CONSENT_ADMINISTRATION` processing category for the current v1 scope (`packages/compliance/src/age-gate.ts:234–239`). Reusing its full current-pointer/version/purpose/evidence/chain/notice/policy checks for CURRENT_VALID is appropriate. The plan separately requires positive current subject/guardian/chain/evidence facts for REVOKED; implementation must not label a record REVOKED merely because the gate short-circuited at its decision check before all later identity checks.

The existing read route already establishes current-family resolution, unified FAMILY_READ authorization and family context inside one transaction (`routes/consents.ts:222–245`). The existing repositories and RLS policies support the required reads without a schema or privilege change. No write, audit event, idempotency record or new Person is needed.

The incomplete wrapper is always explicit. Subjects with unprovable current guardianship are omitted without implying that no child exists; positively authorized but unverifiable consent state is UNAVAILABLE. No-family, ambiguous-family, unauthenticated and infrastructure-error cases remain distinct. A frontend must not use the empty scoped projection as permission to create another child.

### Contracts, verification and remaining boundaries

The plan correctly treats Zod, the existing Slice 001 frozen YAML, generator composition, JSON and TypeScript outputs as one contract convergence task. It explicitly requires all actual error statuses to be declared, which matters for the downstream frontend transport.

The verification strategy covers adapter boundaries, immutable hashes, exact anonymous paths, authenticated recovery, same-family/current-guardian checks, stale/revoked/invalid consent, no-write behavior and real app-role database integration. Full G02 / child-profile recovery and real-platform evidence remain unchecked T007/T008. The evidence handoff is required to distinguish code-level verification from production release authority.

## Verification performed by this reviewer

| Check | Observed result |
|---|---|
| Candidate commit / parent / tree identity | Exact final candidate and base confirmed; complete tree equals the initial reviewed commit |
| Ownership-to-plan equality | 11 registered paths = 11 planned paths; no extras or omissions; all EXACT |
| `node .specify/scripts/validate-governance.mjs` | PASS |
| `node .specify/scripts/validate-change-governance.mjs --base 2c07764a30e0ed428ee8fd3d8c88a1c825c95cd9 --head c34a88b252d8153fa97d0c282fbc1f984bfc1790` | PASS; 5 changed files, 0 product paths, 0 Authority documents |
| `git diff --check` on initial identical-tree candidate | Reported trailing spaces on six Markdown metadata lines using two-space hard breaks; nonblocking formatting only |
| Repository working tree | Clean at verification time |

These standalone governance scripts were executed with the audit environment's PATH Node **v24.22.3**. This is accurately reported as static governance review; it is **not** evidence that implementation or runtime tests ran under the frozen Node 26.13.0 / Bun 1.4.4 / PostgreSQL 18 baseline. No application tests, database tests, live WeChat call or required GitHub CI run was performed or claimed by this reviewer.

## Decision boundary for the next stage

Proceed with the bounded implementation after the separately reviewed ownership prerequisite lands. Preserve the exact scope and require a new independent audit against the actual implementation candidate head. Any subsequent content-changing fix to this planning candidate needs review against its new exact head; commit-only metadata changes with a locally verified identical tree do not change the substantive findings.

The unresolved full G02, MEMBER_PROFILE / non-guardian visibility and real-platform / release items remain genuine external or upstream blockers for those named capabilities. They do not require stopping the independently safe G01/G03 and unavailable / scoped projections reviewed here.
