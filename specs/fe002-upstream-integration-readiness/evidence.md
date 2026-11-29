# FE002 backend cooperation: delivery and frontend handoff

Date: 2026-11-29. Scope: the bounded feature in `spec.md`; no Authority changes, migrations, frontend edits or deployment.

## Delivery state

Planning/ownership PR #176 is merged at `ecb1069a5b73dbaebed29bfe4e4512a40ddab2bf`, after independent exact-head review and all required checks. The implementation candidate now contains the real server adapter, unavailable service-entry projection, exact notice content and consent-administration-only recovery. Implementation merge/CI/Audit2 are not claimed until the exact candidate is published and verified. See `tests/evidence/fe002-verification.md` for observed command results and test-first evidence.

| Dependency | Implemented capability | Remaining acceptance boundary |
|---|---|---|
| G01 | Bounded real code2session and production provider selection; existing identity/session/invitation behavior preserved | Live existing-mini-program/device validation is NOT VERIFIED |
| G02 | Public versioned product scope, AI disclosure, and two truthful UNAVAILABLE facts | Service opening and general entry authorization have no approved enabling scope/source in the current Authority |
| G03 | Exact existing notice body and acceptance/revocation statements with their original distinct hashes | No new legal text, privacy choice or broader consent purpose is introduced |
| G04 | Current-guardian consent-administration subject IDs and current valid/revoked/unavailable facts | Full child-profile/roster recovery remains BLOCKED by current scope and deferred visibility decisions |

## Contract handoff

Use the merged backend commit's `packages/generated/openapi.json` and `packages/generated/openapi.d.ts` together. The frozen source is `specs/001-family-identity-core/contracts/identity-family-api.openapi.yaml`, annotated with this bounded feature. The frontend repository was not modified; its reference main when work began was `f206009406c634804cdf563709ea55d895ca3c90`.

### First entry

Anonymous `GET /api/v1/service-entry` returns 200 with `Cache-Control: no-store`:

```json
{
  "contentVersion": "fe002-entry-v1",
  "serviceScope": "围绕家庭当前的数字使用问题，提供信息整理、目标制定和行动支持。",
  "aiDisclosure": "你正在与 AI 服务互动；AI 生成或实质改写的内容会显示相应标识。",
  "availability": {"status": "UNAVAILABLE", "reason": "SERVICE_OPENING_NOT_VERIFIED"},
  "necessaryAuthorization": {"status": "UNAVAILABLE", "reason": "ENTRY_AUTHORIZATION_SCOPE_NOT_APPROVED"}
}
```

There is no OPEN branch or user-supplied override. Liveness remains `/healthz`; it cannot establish service opening, privacy acceptance or processing authority. A 200 response transports unavailable facts and must not be interpreted as an enabled onboarding flow.

### Ordinary WeChat login

`POST /api/v1/auth/wechat` retains the `{code}` request and existing session/account/person response. The server default production provider exchanges the fresh code once with WeChat. Its 401 includes `WECHAT_AUTH_FAILED`; temporary upstream/network/configuration/malformed-response failure is 503 `DEPENDENCY_UNAVAILABLE`; unexpected internal failure is 500 `INTERNAL_ERROR`. These statuses are declared in the generated contract. The frontend must not retry the same possibly consumed code automatically. Invitation bootstrap continues through its existing separate boundary and error mapping.

Default timeout is 5 seconds across headers and body, maximum response body 16,384 bytes, with redirects rejected and no automatic retry. `session_key`, `unionid`, credentials, code, upstream text/body and URL are not returned or retained in application errors. Fake identity remains limited to test/development composition. These automated guarantees do not substitute for a real-platform report.

### Guardian notice

Anonymous `GET /api/v1/compliance/notices` retains `version/hash/title/purpose/effectiveAt` and adds `body/acceptanceText/acceptanceHash/revocationText/revocationHash`. Display the supplied text for the relevant version. `hash` binds the body; the separate statement hashes bind explicit acceptance or revocation evidence. Historical v1 contents and purpose `UNDER_14_GUARDIAN_CONSENT` remain unchanged. Missing statement/catalog content fails with 500, never replacement wording.

### Consent-administration recovery

Authenticated `GET /api/v1/consents` retains its existing `items` history and adds:

```json
{
  "scope": "GUARDIAN_CONSENT_ADMINISTRATION",
  "completeness": "NOT_A_FAMILY_ROSTER",
  "subjects": [{
    "personId": "<existing-subject-uuid>",
    "consentId": "<verified-current-consent-uuid-or-null>",
    "consentVersion": 1,
    "status": "CURRENT_VALID"
  }]
}
```

The object is the value of `consentAdministrationRecovery`. Each subject has exactly the four shown fields; `consentVersion` is nullable. CURRENT_VALID requires the existing full consent-administration gate. REVOKED requires a verified current revoked record. Other uncertainty for an independently established current guardian returns UNAVAILABLE with null consent metadata. Missing current guardian identity excludes the subject from this explicitly incomplete projection.

Do not use `items` history to reconstruct a current permission. Do not use an empty `subjects` array to conclude there are no children or automatically create another Person. Do not treat any status as MEMBER_PROFILE permission. Names, profile values, account binding and 14–17/manager-only rosters are absent. Current family ambiguity is still 409; authentication/infrastructure failure must remain an error, never a successful empty family result. Subsequent commands independently recheck current authority.

## Remaining external decisions and evidence

1. T007: securely configure the **existing** mini-program's actual app credentials, obtain a fresh wx.login code in the approved environment, and record observed exchange/ordinary/invited identity behavior with backend commit and device/tool identity. Do not include secrets in evidence. This task has not been executed.
2. T008/G02: an actual approved current opening scope/source and general entry-authorization purpose/scope/version/choice contract are absent. A technical endpoint or credential cannot invent them.
3. T008/G04: Product §19A.2 bounds existing under-14 consent to administration; the current gate blocks MEMBER_PROFILE. Slice 001 Clarifications Q4 leaves non-guardian read visibility unresolved. Full recovery needs explicit upstream scope and visibility decisions before a further implementation. Family management is not guardianship or a settled read permission.

This handoff makes the safe backend integration concrete while preserving those named unresolved acceptance items. It is not approval for a real-family pilot or a whole-product production-readiness claim.
