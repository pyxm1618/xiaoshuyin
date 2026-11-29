# Implementation Plan: FE-002 upstream integration readiness

**Feature**: `specs/fe002-upstream-integration-readiness/spec.md`  
**Date**: 2026-11-29  
**V1 Phase**: Phase 1 completion; external Phase 5/6 validation

## Upstream Traceability

The spec FR-001–009 projects U01/U02/U03, V1-C20/C29/C38/C39/C41/C44, V1-X02/X06 and Technical §4/§7/§9/§10/§28.1/§28.11/§40. No Authority document changes.

## Summary

Reuse the existing provider port and consent catalog/read route. Add one public service-entry read. Keep all child profile/body reads blocked where current authority is absent. Use one bounded feature, an independently reviewed ownership prerequisite PR, then an implementation PR. No frontend edits or database migration.

## Technical Baseline

Node.js **26.13.0**, Bun tooling **1.4.4**, existing frozen lockfile, TypeScript ESM, Fastify/Zod/pg and PostgreSQL 18. No dependency changes. Local PostgreSQL verification must identify its true execution form; local extracted binaries are not claimed as Docker or GitHub CI. Runtime secrets are never committed.

## Constitution Check

- [x] No new product semantics or consent purpose; blocked scope stays blocked.
- [x] No V2–V5 scope or canonical A/010xx changes.
- [x] Existing stack and deterministic rules retained.
- [x] Authorization/Consent/RLS/Safety/Compliance boundaries retained.
- [x] Versioned notice and historical consent evidence retained.
- [x] Failure, ambiguity, retry and currentness are explicit.
- [x] Verification exists for every implemented acceptance item; external gaps are explicitly NOT VERIFIED.

## Design

### Existing Contracts Reused

`WechatAuthProvider.code2session(code): Promise<{openid}>`; `createWechatProvider(RuntimeConfig)`; current auth/session/identity-binding composition; existing Consent catalog/hashes; `getConsentsByFamily`, `getComplianceProfile`, `getConsentRecordForGate`, `isFamilyMember`, `assertMinorProcessingAllowed`; unified authorization and transaction helpers.

### Data and Migration Impact

None. Recovery is derived inside the existing read transaction; there is no additional store, write, lock, audit event or onboarding lifecycle. Current command endpoints recheck authority independently after every read.

### Authorization / Safety / Compliance Impact

The new public GET contains no private facts and has no enabling effect. Exact GET notices is made publicly readable as its frozen OpenAPI already declares. Recovery requires current same-family guardian facts and evaluates only GUARDIAN_CONSENT_ADMINISTRATION. No MemberResponse is returned and no authorization action/RLS policy changes.

### API / Contract Impact

- `GET /api/v1/service-entry`, operation `getServiceEntry`: `{contentVersion, serviceScope, aiDisclosure, availability:{status:'UNAVAILABLE',reason:'SERVICE_OPENING_NOT_VERIFIED'}, necessaryAuthorization:{status:'UNAVAILABLE',reason:'ENTRY_AUTHORIZATION_SCOPE_NOT_APPROVED'}}`; no user/context query input; `Cache-Control: no-store`; 200/500.
- Existing notices fields plus exact `body`, `acceptanceText`, `acceptanceHash`, `revocationText`, `revocationHash`; no content mutation.
- Existing consent items plus `{scope:'GUARDIAN_CONSENT_ADMINISTRATION',completeness:'NOT_A_FAMILY_ROSTER',subjects:[{personId,consentId,consentVersion,status}]}`. Status enum is CURRENT_VALID/REVOKED/UNAVAILABLE. Current pointer metadata is nullable where it cannot be verified. Existing identity/family error codes remain; declare 500 for actual infrastructure failure.
- Ordinary login declares 401 WECHAT_AUTH_FAILED and 503 DEPENDENCY_UNAVAILABLE in addition to existing outcomes; no raw upstream codes/messages. Invitation bootstrap retains its existing anti-enumeration/error mapping.
- Update the existing Slice 001 frozen YAML with the additive projection and explicitly cite this bounded spec; regenerate JSON and TypeScript. Do not weaken `openapi-check`.

### AI / RAG / Eval Impact

None. Static product disclosure does not authorize or simulate model behavior.

### Async / Notification / Side-Effect Impact

No notification or background work. One upstream credential exchange per call; no redirect or automatic retry. Fixed HTTPS origin, 5,000 ms default timeout and 16,384 byte response cap; injectable fetch/timeout only as server/test composition, never request parameters.

## Project Structure

Production allowlist (exact paths, registered separately before implementation merge):

- `apps/server/api/src/auth/wechat-provider.ts`
- `apps/server/api/src/runtime-env.ts`
- `apps/server/api/src/app.ts`
- `apps/server/api/src/plugins/auth.ts`
- `apps/server/api/src/routes/service-entry.ts`
- `apps/server/api/src/routes/consents.ts`
- `apps/server/api/src/openapi-spec.ts`
- `packages/compliance/src/notices.ts`
- `packages/contracts/src/schemas.ts`
- `packages/generated/openapi.json`
- `packages/generated/openapi.d.ts`

Tests: `tests/domain/wechat-provider.test.ts`, `tests/domain/notices.test.ts`, `tests/integration/fe002-entry-and-recovery.test.ts`, `tests/integration/runtime-env.test.ts`, affected contract tests. Existing `specs/001-family-identity-core/contracts/identity-family-api.openapi.yaml` stays the frozen API checker input.

## Task 1: Real WeChat adapter

1. Write adapter failure/success tests and observe failure before implementation.
2. Add `RealWechatProvider` in the existing provider file, with injectable fetch and timeout, fixed endpoint, bounded response, sanitized errors and only-openid output. Code rejection uses 40029/40163/40226 -> WECHAT_AUTH_FAILED; other upstream failures -> DEPENDENCY_UNAVAILABLE. Require nonempty openid/session_key and errcode absent or integer zero for success.
3. Select real provider in production via `createWechatProvider`; `buildApp` uses it while preserving the existing explicit server DI seam. Remove the unavailable production stub.
4. Update both runtime-env and production-readiness-e-startup boundary tests to intercept fetch rather than contact WeChat; prove no fake identity/session is produced on upstream failure. No live secret required for automated tests. This resolves the independent Plan/Audit1 implementation note.

## Task 2: First-entry and exact notice delivery

1. Write anonymous service-entry/notices and immutable hash tests, observe failures.
2. Register the one service-entry GET with version `fe002-entry-v1`, scope `围绕家庭当前的数字使用问题，提供信息整理、目标制定和行动支持。`, AI disclosure `你正在与 AI 服务互动；AI 生成或实质改写的内容会显示相应标识。`, and the two unavailable facts. These texts are product projections, not legal content.
3. Allow only the two exact public GETs in the auth hook; do not open consent history or other methods.
4. Extend `getCatalog()` from the existing catalogs. Throw on any missing body/statement/hash; preserve all v1 texts and original body hash.

## Task 3: Bounded consent-administration recovery

1. Test fresh-session recovery, revoked/current/superseded/invalid pointer, foreign/current-former guardian, cross-family, no family and ambiguity; prove no child values and no writes.
2. Within the existing consent-list transaction, derive distinct bound subject IDs from actor-owned guardian-consent records; independently read same-family membership and current UNDER_14 profile guardian. Skip candidates whose current guardian authority cannot be established.
3. Read the profile's current consent pointer and full gate facts. CURRENT_VALID requires the unmodified consent-administration gate ALLOW. REVOKED requires current matching subject/guardian/purpose/version/chain/evidence and a revoked current decision. All other positively authorized subjects are UNAVAILABLE, with no unverified current consent metadata. Return the explicit incomplete scope wrapper even when empty.
4. Never catch infrastructure errors as empty subjects; no persisted changes, profile body, account binding or 14–17 listing.

## Task 4: Contracts, evidence and handoff

1. Add Zod schemas, frozen YAML operations/response changes and generator references; regenerate normally, no generated hand edits.
2. Run relevant deterministic and PostgreSQL integration tests, typecheck, static guard, contract check and governance; then required exact-head CI.
3. Independent reviewer inspects exact candidate head; resolve concrete findings only. Write evidence with actual environment/results and the unresolved release/authority items.
4. Open the reviewed implementation PR. Merge only with the repository-required checks and independent exact-head audit. No bypass, human-approved-review invention, or production deployment.

## Verification Plan

| Requirement | Evidence / command | Expected |
|---|---|---|
| FR-001/002 | `bunx vitest run tests/domain/wechat-provider.test.ts tests/integration/runtime-env.test.ts tests/integration/production-readiness-e-startup.test.ts tests/integration/auth.test.ts tests/integration/identity-binding-bootstrap-route.test.ts tests/integration/identity-binding-error-envelope.test.ts` | Adapter failures redacted; session/binding invariants preserved |
| FR-003/004/005 | `bunx vitest run tests/domain/notices.test.ts tests/integration/fe002-entry-and-recovery.test.ts` | Exact text/hash; anonymous public reads; unavailable remains unavailable |
| FR-006/007/008 | Same FE002 integration plus existing consent-read/current-family/consent lifecycle tests on local app-role PostgreSQL | Current guardian-only bounded recovery; no writes/leaks/false empty |
| Contracts | `bun run openapi:generate && bun run openapi:check`; `bunx vitest run tests/integration/openapi.test.ts` | Frozen/generated equivalence; generated changes committed; exact schema/operation/endpoint inventories include only the approved FE002 additions |
| All | `bun run typecheck`, `bun run guard:static`, `.specify/scripts/validate-governance.mjs`, change-governance, required six CI checks | Actual outputs inspected |
| FR-009 | Fresh wx.login + real existing mini-program and device report | NOT VERIFIED until actually executed |

## Review Focus

Secret leakage via fetch errors/redirects; stream body stalls beyond timeout; former-guardian and stale-chain leaks; failed reads masquerading as no children; static unavailable facts mistaken for legal approval or complete U02; undeclared HTTP statuses rejected by frontend transport.

## Rollback / Recovery

Revert the bounded implementation if required. No data migration or grant expansion needs reversal. Never restore fake production login. Release opening remains unavailable.

## Complexity Exceptions

None. External blockers are preserved, not bypassed with new systems.
