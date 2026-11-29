# Feature Specification: FE-002 upstream integration readiness

**Feature Directory**: `specs/fe002-upstream-integration-readiness`  
**Created**: 2026-11-29  
**Status**: Bounded backend implementation merged; T001–T006 complete with merged-PR provenance; T007 NOT VERIFIED and T008 BLOCKED
**V1 Phase**: Phase 1 foundation completion, with Phase 5/6 platform verification dependencies

## Upstream Traceability

| Source | Projection |
|---|---|
| Product U01, U02, U03, V1-C29, V1-X02; Technical §28.11 | Truthful first entry, identity, necessary authorization and recovery |
| Product §1.2/§1.5, V1-C20/V1-C44; Technical §7.1/§9/§28.1 | Existing Account/Person cardinality and separate ordinary/invitation login |
| Product V1-C38, §1.3/§19A.4 | Product scope and AI disclosure |
| Product §19A.2 D4/D5, V1-C39/V1-C41; Technical §9/§10/§12.3B.8 | Current consent authority; no invented processing scope or legal approval |
| Technical §4.1/§4.3/§40 | Frozen runtime, secret boundaries, genuine platform evidence |

This bounded workline coordinates existing owners 001/006/010. It does not renumber, pause or change Slices 21–24 and does not change any Authority Doc. Backend reference main is `2c07764a30e0ed428ee8fd3d8c88a1c825c95cd9`; frontend reference main is `f206009406c634804cdf563709ea55d895ca3c90`. Both were independently read on 2026-11-29. FE-002 itself is not present in frontend main.

## Scope

### In Scope

- G01: real, bounded server-side WeChat `code2session` adapter; production composition uses it, while existing test/development fake behavior remains explicit.
- G02: a minimal public, read-only, versioned service-entry projection. Because current repository evidence does not establish approved opening scope or general entry-authorization scope, its availability and necessary-authorization state are **UNAVAILABLE**. This is a truthful blocking response, not a production opening control plane.
- G03: deliver the existing immutable guardian notice body and separately hashed acceptance/revocation statements through the existing notices contract.
- G04: add a **consent-administration-only** recovery projection to the existing consent-list response. It is not a family roster and never returns child profile values.
- Explicit downstream handoff for contract sync, unresolved authority decisions and real-platform checks.

### Out of Scope / Non-Goals

- No frontend repository writes, FE-002 pages, new mini-program or new authentication architecture.
- No new consent purpose, blanket privacy grant, legal approval, KYC, generic member permissions, new schema/migration, admin console, service-open workflow or onboarding state machine.
- No restoration of under-14 basic profile under the existing v1 notice: `MEMBER_PROFILE` is currently blocked by the Consent owner.
- No manager-only 14–17 profile listing: Slice 001 Clarifications Q4 explicitly defers non-guardian read visibility, and management authority does not settle it.
- No claim that U02, complete child-profile recovery, real WeChat verification or production readiness is complete.

## Requirements

- **FR-001** [UPSTREAM: U01, V1-X02, Technical §28.1] Use built-in fetch against only `https://api.weixin.qq.com/sns/jscode2session`, with app credentials and fresh code supplied server-side. Return only validated `openid` to the existing provider port. Never return/persist/log raw code, secret, session_key, unionid, upstream body, error text or request URL. No automatic retry of a possibly consumed code. Bound request/response duration and response bytes; reject redirects and malformed/non-success replies.
- **FR-002** [UPSTREAM: V1-C20, V1-C44, Technical §28.1] Preserve ordinary login `{code}`, Account/Person cardinality, disabled-account/session checks, and invitation bootstrap isolation. Invalid/rejected code maps to existing `401 WECHAT_AUTH_FAILED`; network, configuration/upstream and malformed response failures map to redacted `503 DEPENDENCY_UNAVAILABLE`. Unexpected internal failures remain `500 INTERNAL_ERROR`. All actual statuses must be declared in the frozen/generated contract.
- **FR-003** [UPSTREAM: U01, U02, V1-C38, Technical §28.11] `GET /api/v1/service-entry` returns versioned product scope/AI disclosure and server-owned `UNAVAILABLE` facts for opening and general necessary-authorization scope. There is no OPEN branch, caller-provided approval or health-based inference. The response is not cached. It contains no user data and does not authorize any business action.
- **FR-004** [UPSTREAM: U02, V1-C39] Existing `GET /api/v1/compliance/notices` delivers `body`, `acceptanceText`, `acceptanceHash`, `revocationText`, `revocationHash` in addition to its existing fields. `hash` stays SHA-256 of the exact notice body; statement hashes stay the hashes already used by Consent evidence. Missing statement/catalog identity is an internal failure, never substituted text. Historical v1 text/hash/effectiveAt/purpose are unchanged.
- **FR-005** [UPSTREAM: U02, V1-C39, Technical §9] Only exact GET service-entry/notices paths are public; consent history and recovery remain authenticated. General privacy choices or separate downstream consent remain unavailable until their exact scope and authority exist.
- **FR-006** [UPSTREAM: U02, U03, V1-C29/V1-C39, Technical §9] `GET /api/v1/consents` preserves `items` history and adds `consentAdministrationRecovery`. Its `scope` is `GUARDIAN_CONSENT_ADMINISTRATION`, `completeness` is `NOT_A_FAMILY_ROSTER`, and `subjects` contains only IDs derived from existing bound guardian-consent records and independently confirmed as same-family UNDER_14 subjects whose **current** profile guardian equals the actor. It never infers current guardianship from historical consent alone.
- **FR-007** [UPSTREAM: V1-C39, Technical §9] Each recovery subject exposes only `personId`, nullable current `consentId`/`consentVersion`, and `status` (`CURRENT_VALID`, `REVOKED`, `UNAVAILABLE`). CURRENT_VALID requires the existing Consent owner's complete gate for GUARDIAN_CONSENT_ADMINISTRATION, including current pointer, chain head, purpose, evidence, notice and policy. REVOKED requires the corresponding current authenticated authority; every other uncertainty is UNAVAILABLE. No name, profile/values, account binding, case data or general processing permission is returned.
- **FR-008** [UPSTREAM: U03, V1-C29, V1-X06] Recovery uses one current-family/authorization/RLS transaction and performs no business writes. No family yields empty items and empty scoped subjects; ambiguous current family remains 409; authentication/infrastructure failures never become successful empty results. Empty subjects do not establish absence of children. A retry/restart must not invent another Person. Full member recovery remains explicitly blocked until the decisions below are supplied.
- **FR-009** [UPSTREAM: Technical §40, V1-X02] Separate automated implementation evidence, real WeChat/device evidence, legal/operational approval, and whole-product readiness. Never reuse frontend FE-001's development fake probe as real WeChat proof.

## Acceptance Scenarios

1. A valid upstream response yields only openid; login reuses existing identity and invitation bootstrap continues through its own gates.
2. Expired/rejected code, network timeout, redirection, oversized body, malformed JSON, missing identity/session fields or nonzero errors yield no business identity writes and no secrets in HTTP/log output.
3. Anonymous first entry reads truthful unavailable facts; `/healthz` remains the original liveness response.
4. Anonymous notices return exact existing text and hashes. Consent evidence still binds the displayed notice and acceptance statement separately.
5. A current guardian can recover their current bound consent-administration subject after a fresh session. Revocation becomes REVOKED; superseded history cannot revive a grant.
6. Another family/member, former guardian, a missing/mismatched current pointer or invalid evidence cannot receive a valid subject grant. Names and child profile values are absent in every recovery result.
7. No-family, multi-family ambiguity and database faults retain distinct existing behavior. Repeated reads leave business rows and audit/idempotency records unchanged.

## Edge, Failure, and Unknown States

Provider timeout/unknown error is temporary unavailability, not invalid user identity; no retry reuses its code. A non-guardian manager is not a guardian. Missing profile cannot prove current guardianship. A revoked/invalid grant is never silently omitted as though no child exists: where current guardian identity is provable, expose the bounded status, otherwise the response remains explicitly incomplete. An empty incomplete list cannot trigger automatic creation.

## Key Entities

Existing Account, Person, Family membership, current compliance profile, ConsentRecord/version chain and versioned notice catalog only. Service-entry content is a repository-versioned projection, not persisted business truth or a release approval.

## Success Criteria

The implemented bounded projection is independently testable without opening deferred processing scope.

## Acceptance Evidence

Automated adapter, route, consent boundary, runtime and contract tests pass; frozen/generated contracts agree; static and governance gates pass; independent review binds the exact candidate head. Real-platform tests remain NOT VERIFIED unless actually performed. See `tasks.md` and the final `evidence.md`.

### Implemented projection and prerequisite

Planning/ownership PR #176 merged as `ecb1069a5b73dbaebed29bfe4e4512a40ddab2bf` after independent review of `c34a88b252d8153fa97d0c282fbc1f984bfc1790` and all six required checks. The implementation consumes that unchanged registry and the existing authorization/consent gates. Its recovery output proves current family, guardian, profile pointer/version and current consent facts before exposing current metadata. A REVOKED gate result alone is insufficient: the implementation also checks subject, guardian, notice and policy facts skipped by the gate's early revocation return. No business writes or profile values are introduced.

Implementation [PR #180](https://github.com/pyxm1618/xiaoshuyin/pull/180) merged on 2026-11-29 as `3609b66d1c91e9ad677d098c43f6d14fe715191a`, from reviewed Head `438d2ac02770a4858d852aac7f1225f865a06f28`. All six required checks passed on that Head; canonical full regression reported 412 files passed / 3 skipped and 3513 tests passed / 18 skipped, with `verify-all: PASS`. The initial full implementation audit and final four-file correction recheck together bind the final Head with no code blockers.

Exact execution results and downstream contract instructions are recorded in `evidence.md` and `tests/evidence/fe002-verification.md`. The post-merge `.specify/task-evidence/fe002-upstream-integration-readiness.json` binds T001–T006 to this actual implementation PR, Head, merge, changed artifacts and successful PR-triggered workflows. T007/T008 remain unchecked; bounded backend completion does not establish full G01–G04 product readiness.

## Assumptions and Open Questions

- **BLOCKED G02 opening**: approved current service-open scope and its authoritative operational source are absent. No application OPEN state is implemented.
- **BLOCKED G02 authorization**: no general entry purpose/scope/version or approved privacy-choice contract exists. Do not extend the two approved purpose values.
- **BLOCKED G04 full recovery**: under-14 MEMBER_PROFILE scope approval and explicit basic-profile read visibility for 14–17/non-guardian managers are absent. These need upstream/Legal decisions, not a local permission inference.
- **EXTERNAL G01 verification**: existing mini-program's securely injected credentials, fresh wx.login code and developer-tool/device evidence are required. No new mini-program is needed.

These blockers constrain the named subcapabilities; they do not prevent G01/G03 or the explicitly unavailable/scoped projections above.
