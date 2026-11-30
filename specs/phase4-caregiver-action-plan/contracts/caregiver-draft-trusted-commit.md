# Phase 4 caregiver draft trusted-commit supplement

**Status:** bounded planning/admission candidate; no runtime or production-readiness claim.

**Owners:** Phase 4 Common Core caregiver command; existing Authorization, Identity, Evidence, Consent/Compliance, Scene and Professional owners retain their decisions.

**Applies to:** T004/T005, FR-001/FR-002/FR-006; V1 Product §§2.2, 2.6–2.8, 18, Case E; V1 Technical §§7.0–7.3, 8.5–8.6, 9–9.1, 12.8.

**Decision:** authenticate two existing server-composed INSERT commands with a purpose-isolated HMAC and a PostgreSQL verifier. Keep the existing current-authority checks and shared idempotency owner.

## 1. Inspected baseline and the exact missing boundary

| Input | Immutable identity / observation |
|---|---|
| Planning main | `d9c8e083c0bd4443af1297a48911551756b359f6`; refreshed after #219 and #160. Initial main was `35a411bebaface122768e2ff86ccf9ebe6aae963` (#249); these Registry-only changes admit Goal migration 049, already inventoried Evidence migration 041, and Family Alliance ownership/downstream topology. Main has Phase 4 planning and path admissions, but not #247's caregiver runtime/migrations. |
| #247 at intake | `19c1fc9fae7d1a8d5a60287b00df89e055f07139`. |
| #247 after live refresh | `81d0947f57cbb8ab3f06335720bcd238fe7ca789`; actual delta re-read. 056 adds sourced 14–17 responsibility checks and tests; 048 and caregiver service/domain are unchanged. |
| 048 gateway | `db/migrations/048_phase4_caregiver_draft_gateway.sql`, blob `63080a100be823ee587429d7d8654504003066b6` on both inspected #247 heads. `app.write_caregiver_draft(jsonb)` is executable by `xiaoshuyin_app`; its Eligibility/Release JSON checks establish consistency, not provenance. |
| Existing service | `executeCaregiverDraft` / `prepareCaregiverDraftIntent` already authorize the caller and run the current Eligibility owner. The strict HTTP request does not accept an approval or eligibility object. The missing boundary concerns direct app-role SQL, not an asserted HTTP `allowed=true` field. |
| Main reference | `051_professional_knowledge_trusted_commit.sql`, blob `14f9322ac732ae8f0f805a1dcf56772120a41c2b`, plus its service/repository and `db/operations/provision-professional-knowledge-commit-key.mjs`. Reuse the private key ring, explicit verifier, transaction binding and offline provisioning pattern. |

The new proof attests that the trusted caregiver service completed the named owners' checks for **this entire command**. It does not create Professional Approval, Consent, task consent or a new Authorization decision. A valid MAC is necessary, never sufficient, for writing.

A dedicated low-privilege database verifier is preferred to moving the external Professional/Compliance owners into SQL. A general-purpose token/signature service, a new approval platform, and borrowing Professional Knowledge release privileges are outside this supplement.

## 2. Trust and credential custody

1. `prepareCaregiverDraftIntent` and the existing Eligibility/Release owners produce the current result. The caregiver service signs only after `requireFamilyAction`, exact current-basis checks, and the final current Owner validation succeed. No route accepts a precomputed result, payload, MAC, key ID or signer callback from a caller.
2. Keep the signer a **private function in `apps/server/api/src/services/caregiver-action-plan.ts`**. It reads only `CAREGIVER_DRAFT_COMMIT_KEY_ID` and `CAREGIVER_DRAFT_COMMIT_KEY`. The key is an independent 32-byte random value, encoded as 64 lowercase hex characters; key IDs match `[a-zA-Z0-9_-]{1,64}`. Missing, malformed or mismatched configuration fails closed. There is no fallback key or test switch in production.
3. The deployment/secret operator injects that key into the trusted API process and provisions the same value through the offline operation in §7. The normal database role has neither the provisioning connection nor access to the key ring. API clients, workers, Professional Knowledge consumers and database app-role callers do not receive the key.
4. PostgreSQL verifies in `app.commit_caregiver_draft(text,text,bytea)`, using only `app.caregiver_draft_commit_keys`. The application process and privileged database/secret operators are trusted, as in 051. This mechanism protects against app-role SQL misuse and caller-supplied authority; it is not a claim to withstand compromise of the trusted process or database owner.
5. Keys are independent per environment/database and from session, identity-binding and Professional Knowledge keys. The cryptographic primitive may use the existing protected `pgcrypto` extension; its schema must not be creatable by the runtime role. This shares no key, key-table grant, Professional Review assignment or publication capability.

## 3. Exact private protocol

The only verifier signature is:

```sql
app.commit_caregiver_draft(p_key_id text, p_payload text, p_mac bytea) RETURNS uuid
```

`p_payload` is one UTF-8 JSON string serialized once in the service/domain path. The MAC is HMAC-SHA256 over the **unchanged bytes** of:

```text
xiaoshuyin.phase4.caregiver-draft.commit.v1:<keyId>:<payload>
```

The database verifies these bytes before using the parsed payload. It must not reconstruct the signed text from `jsonb::text`. Require a 32-byte MAC, exact field types, required fields, finite times, positive integer versions and the finite operations below. Reject unknown envelope/command fields; apply the existing typed Eligibility result contract to its nested result. Bound the internal payload to 1,048,576 UTF-8 bytes and reject oversize before signing/verification without truncating or dropping signed fields. This is an internal resource limit, not a new public request field.

The existing domain `writeCaregiverDraft` changes to `writeCaregiverDraft(tx, commit: { keyId: string; payload: string; mac: Buffer }): Promise<string>`; it has no raw-intent fallback. Keep private `signCaregiverDraftCommit(payload)` in the service, returning that key ID/MAC pair. The service/domain construct the exact finite envelope below on the same client; no shared signer package is needed. Missing/invalid credentials produce internal `CAREGIVER_DRAFT_TRUSTED_COMMIT_REQUIRED` / `CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID` with SQLSTATE `42501`; normalize parser/type failures to the latter without echoing input. Those internal configuration/integrity failures map to the existing generic HTTP 500 `INTERNAL_ERROR`, without proof details. Genuine current Owner denials keep existing 401/404/409 behavior and never get translated into success. Duplicate result IDs remain a failed transaction, not a receipt replay.

| Envelope field | Required source / comparison |
|---|---|
| `protocol` | Exactly `xiaoshuyin.phase4.caregiver-draft.commit.v1`. |
| `operation` | `CASE_SELECT_INTERVENTION` or `CASE_PROPOSE_PLAN`, exactly mapped to intent kind `SELECT_INTERVENTION` or `PROPOSE_PLAN`. No activation/review/arbitrary operation. |
| `transactionId` | `pg_current_xact_id()::text` read through the same physical client after BEGIN; verifier compares to its own transaction ID. Never a request ID substituted for a transaction ID. |
| `accountId`, `personId`, `sessionEpoch`, `sessionExpiresAt` | Verified existing session authority, not body input. Compare Account↔Person, ACTIVE status, current `accounts.session_epoch`, and expiry under the account lock. Compare account/person to transaction context. |
| `familyId`, `caseId`, `purpose` | Server-resolved current authorized Family, exact Case; purpose exactly `FAMILY_MANAGEMENT`. Compare both context and intent. |
| `requestCanonical`, `requestHash` | `canonicalJson({ familyId, caseId, expectedCaseVersion, command })` after the existing UUID normalization, and its existing `hashPayload` result. Database hashes the UTF-8 bytes of `requestCanonical`, checks equality and parses its operation/scope/expected-version/Goal/release-or-selection against intent. It does not invent a second JSON canonicalizer. |
| `idempotencyKeyHash` | `hashPayload(input.idempotencyKey)` of the exact same untrimmed string passed to the shared idempotency owner. It is authenticated request binding, not a substitute for that owner's lock/receipt. Never add session/transaction/issuedAt to the persisted canonical request hash. |
| `issuedAt`, `expiresAt` | Database wall-clock sample after the final asynchronous Owner checks. `issuedAt <= db_now < expiresAt`; maximum interval exactly 30 seconds. Cap expiry at session expiry and every known finite approval/Owner decision expiry. A null external approval end does not extend the 30-second credential. |
| `releaseSetBasis` | Exact scope `{familyId, caseId, scenePackageVersion}`, a one-element list of the selected definition ID/version/hash, and `eligibilityDigest = hashPayload(intent.eligibilityResult)`. Sign only after the existing Release Owner verifies that exact standalone member at the current decision boundary. A catalog-wide proof is not silently reduced to a selected member. |
| `intent` | The complete discriminated server-produced write intent described below, including `resultId`. This is the verifier's **only** source of mutation parameters; no unsigned parallel intent parameter. |

The existing release-set verifier returns a boolean, not a new approval artifact. `releaseSetBasis` binds the exact scope and decision whose Owner check succeeded; it does not pretend that boolean is an independently signed professional approval. Actual `approvalProofRef`, `approvalArtifactIdentity` and full `approvalProvenance` remain inside the signed Eligibility result. An unavailable verifier cannot produce a successful basis.

### Complete write intent

Both kinds include: `kind`, `resultId`, `familyId`, `caseId`, `caseVersion`, `goalId`, `goalVersion`, `formulationId`, `formulationVersion`, `definitionId`, `definitionVersion`, `definitionHash`, `interventionCode`, `scenePackageVersion`, `rationale`, **the complete `eligibilityResult`**, and **the complete ordered `dependencyRefs`**. Pin the existing caregiver command's scene `DIGITAL_USE` and stream `FAMILY_ALLIANCE`; neither is caller-selectable.

`PROPOSE_PLAN` additionally includes `interventionInstanceId`, new Plan `version`, `predecessorPlanVersionId` (including explicit null), all ordered `tasks` with every action/owner/collaborator/trigger/observation/barrier field, `reviewAt`, `reviewConditions`, `adjustConditions`, `pauseConditions` and `safetyConditions`. Preserve ACTION_PLAN and empty collaborator lists; derive every task owner from the authenticated caregiver. The existing immutable Plan hash is still computed/checked by storage and is not replaced by the MAC.

`eligibilityResult` retains exact definition/package/Case/Formulation identities, evidence refs, dependency revisions, all gate outcomes/blockers and actual approval provenance (artifact/proof, source refs, reviewer, assignment, qualification, scope and effective/publication times). Do not reduce it to `allowed`, invent missing Owner revisions, or substitute a fixture artifact for a production dependency. Current Goal/source disclosure checks remain independent of this serialized snapshot.

Allocate `resultId` with the repository's existing PostgreSQL 18 `SELECT uuidv7()` pattern on the current connection before signing. The new migration replaces the inner writer so that it explicitly inserts this ID into `intervention_instances.id` or `plan_versions.id`. Existing primary keys then prevent a second successful INSERT with the same proof in the same transaction. Do not add a second nonce, signature or idempotency ledger. Do not convert a duplicate-PK error into an unauthenticated success receipt.

### Current session without broadening the authentication subsystem

The existing authentication hook validates the session but currently forwards only account/person. For these two commands, pass the existing session verifier to the caregiver route registration from `apps/server/api/src/app.ts` (using the existing runtime session secret). The route uses the existing `verifyToken` helper and passes its verified `epoch`/`exp` to the private service input. It must match the authenticated account. The service compares that epoch to the account row locked in its transaction before both new execution and replay. Do not replace the original token epoch with the database's newer epoch: an old authenticated request must not be upgraded after logout/disable/re-enable. No token bytes enter the proof, receipt, logs or public DTO. The verifier/domain also checks expiry using database time.

## 4. Transaction, freshness and revocation rules

Use the existing `withDrizzleIdentityTransaction` client and READ COMMITTED. Keep the established account → Family/authorization → Case → shared idempotency lock order, then the existing Formulation/Goal/Scene/definition and applicable Consent/Evidence/Participation locks. Obtain all potentially waiting local locks before final external revalidation where possible; do not create a competing lock order in a new helper.

For a new execution:

1. Validate session and current family/command authorization; lock and check exact Case/If-Match. Acquire the existing idempotency lock and distinguish EXECUTE/REPLAY/MISMATCH.
2. Run the existing `prepareCaregiverDraftIntent` and `evaluateCurrentInterventionEligibilityInTransaction`, B3 current source/purpose/disclosure checks, and complete proposal content checks. Revalidate the selected exact release and standalone release-set basis after other asynchronous Owner calls. No proof is minted on BLOCK/UNKNOWN, missing production Owner or altered approval identity.
3. Obtain transaction ID, database clock and result ID; build the complete immutable payload and sign it. Only this trusted service sequence can invoke the private signer.
4. The domain calls the verifier on that same client. The verifier checks protocol/MAC, current credential, identity/session/scope/request/operation/basis and TTL, then calls the inaccessible inner writer with the signed intent.
5. Preserve the writer's local current checks and all 045/047/056 triggers, RLS, foreign keys, current Goal/Formulation/Case and definition/package checks. Check time and known external validity again after lock waits and after the inner write, so expiry rolls back its rows. A valid MAC cannot make an invalid current basis usable.
6. Revalidate current Eligibility, selected release/standalone basis and readable receipt in the service before returning a success from the transaction callback; a change during write/receipt work throws and rolls back the business write, Eligibility audit and idempotency row. Use the existing preview/no-duplicate-decision-audit path for repeated checking. Check credential/session/release expiry again at this final boundary. Preserve the existing error envelopes.
7. Commit once. Return success only after the existing transaction wrapper commits. Any exception rolls back the **whole** transaction. Retry uses a new physical transaction, fresh Owner results, a new result ID and new credential; no retained payload/MAC retry queue and no savepoint recovery inside this command.

For a normal HTTP retry, retain current authorization, Eligibility, exact original release and receipt disclosure checks, then return the original matching receipt without executing the signed INSERT again. Same key plus a different canonical request remains 409. A new session for the same still-authorized account/person can retrieve that receipt because session identity is absent from the business request hash. Old SQL credentials cannot be replayed in the new transaction.

**Revocation ordering is explicit.** Local revocation committed before the final conflicting lock/read must be observed under READ COMMITTED and deny the command; if the command owns that lock first, the revocation waits and is ordered afterward. Test both orders. Key retirement has the same rule: the verifier locks the matching key row, honors its finite cutoff after waits, and rejects a retirement committed first. This does not claim emergency cancellation of a transaction already serialized ahead of retirement.

An external `resolve/revalidate` result plus a short TTL does **not** prove atomic ordering with an independent external revocation. The current Professional provider has no common database fence or documented lease/revocation epoch. The real Release Owner must supply a concrete current-validity/revocation contract and evidence that the selected decision remains valid at the protected write boundary (for example its existing synchronized owner lock/fence). If that guarantee cannot be supplied, the production command remains unavailable; the Phase 4 signer must not substitute a 30-second permission cache. Do not build an external coordination platform in this task. Post-write revalidation is necessary defense, not a claim that it alone solves external distributed atomicity.

The result-ID fence prevents duplicate committed effects; it is not a non-transactional, permanently consumed token. A rollback to a savepoint would undo the row while retaining the top-level transaction ID. The trusted service therefore does not recover this command through savepoints, and never exposes credentials to SQL callers. Current local checks still apply on every verifier call. These two INSERT commands do not automatically authorize future UPDATE/activation operations.

## 5. Database objects and closure of old entry points

The new forward migration owns exactly these trust-related changes:

| Object | Allowed change / privileges |
|---|---|
| `app.caregiver_draft_commit_keys` | New private key ring: `key_id text PRIMARY KEY`, `secret bytea` exactly 32 bytes, nullable `accept_until timestamptz`. Owned by migrator. No PUBLIC/app SELECT, DML, REFERENCES or TRIGGER privileges; no read/sign oracle. It is configuration, not Family business storage. |
| `app.commit_caregiver_draft(text,text,bytea)` | New finite SECURITY DEFINER verifier; `search_path = pg_catalog, pg_temp`, schema-qualified objects, no caller-generated dynamic identifiers. PUBLIC execute revoked; only `xiaoshuyin_app` gets the required wrapper execution. Check `session_user`, never trust `current_user` of a definer as the caller. |
| `app.write_caregiver_draft(jsonb)` | Revoke app and PUBLIC EXECUTE in the same atomic migration, keep callable only from the verifier's owner context; replace body only as needed for signed result ID and preserved live checks. Do not leave an overload/alias with the old authority. |
| Existing draft tables/triggers | Keep no direct app DML; retain forced RLS, owner/read policies, exact FKs, hash/version/selection/participant gates. No new runtime grant for common Plan snapshots, Task, Checkin, activation or queue. |

Verify all ACLs and role memberships, including no inherited/SET ROLE route to migrator/key-ring access. Fully qualify `pgcrypto` from its protected installed extension schema and reject an app-writable schema; do not install attacker-selected functions. Compare all MAC bytes and do not return a key, MAC, payload or rejected field to the caller.

Old binaries calling the bare 048 function must fail after this migration. Do not preserve compatibility by accepting a missing proof, a GUC flag, a self-asserted `allowed`, or a professional key. Schema/function changes and grants commit together. Historical migration bytes remain unchanged.

## 6. Development and acceptance matrix

These are **required future executable conditions**, not evidence supplied by this planning PR. Use PostgreSQL 18 and a real `xiaoshuyin_app` connection; assert `session_user`, non-superuser/NOBYPASSRLS, non-owner and no SET ROLE escape. Test admin/migrator credentials may create isolated fixtures/provision keys, never execute the alleged app-role command or final assertion as a substitute.

| ID | Exercise | Required observable result |
|---|---|---|
| TC01 | Ordinary authenticated select and propose, isolated approved Owner fixtures, independent caregiver key, same production service/domain/verifier path | 201 with exact existing schemas; one scoped selection and one draft, correct original hash/receipt/dependencies, no child agreement, Task, activation, schedule or job. Fixtures are not production approval. |
| TC02 | Call old 048 entry with the existing forged `fixture:approval` JSON; direct INSERT/UPDATE; old overload/alias; attempt key read/write and SET ROLE | Denied as real app role. No new selection/Plan/association, success audit or idempotency receipt. Preserve a before/after row snapshot, not just an expected error. |
| TC03 | New verifier with missing/unknown/retired key, malformed MAC, wrong bytes, missing proof, future issue time, expired credential, malformed/oversize payload | Fail closed; no persisted mutation or sensitive error detail. Legitimate owner fixture must still succeed with a distinct installed test key. |
| TC04 | Tamper each class of field: operation, actor/session, Family/Case/purpose, If-Match, Goal/Formulation, definition/hash/package, rationale/Eligibility/provenance/dependencies, selection, Plan predecessor/version, task/conditions/review time or result ID | Existing MAC fails. With a valid test-signed but semantically inconsistent envelope, database current/context/shape constraints still deny. Do not call a raw test signer positive proof of Owner validation. |
| TC05 | Professional Knowledge credential/key to caregiver verifier and caregiver credential/key to professional verifier; wrong protocol or command-purpose pair | Both directions deny; no Staff/Professional Review privilege introduced. Re-run existing professional trusted-commit suite. |
| TC06 | Change account/person/Family/Case context; logout epoch, hard-disable/re-enable, membership loss, adult-authority loss | Current checks deny. Old token cannot be upgraded to new epoch; same-person legitimate new login still replays authorized historical receipt. |
| TC07 | Capture test-only credential; submit on another connection/new transaction, or twice successfully within one transaction | Cross-transaction proof denied. Same result ID cannot create a second object; duplicate errors are not mapped to success. Entire failing command transaction rolls back. |
| TC08 | HTTP same key/request, uppercase UUID normalization, changed request under key, concurrent identical calls | Same authorized receipt, changed payload 409, exactly one command effect. Replay after revoked authority/release/source disclosure denied; no re-use of old MAC. |
| TC09 | Revoke/change local Case/Safety, Goal/Formulation, definition, participant, applicable Consent/source and key before final lock; then test reverse lock order | Earlier committed revoke wins and leaves zero writes. Command-first ordering is serialized and documented; subsequent commands/replays recheck and deny. Do not claim external race safety from only a local boolean mock. |
| TC10 | Deliberate lock/constraint wait crossing credential/session/release/credential-cutoff expiry | The write fails even with a correct MAC; no partial effect after transaction rollback. Test the post-write expiration path too. |
| TC11 | Inject failure after selection/draft insert, after Eligibility audit, and at idempotency receipt persistence | No new business rows, v2 associations, success audit or idempotency row; existing v1/v2 rows remain byte-identical. Check after failed response with a fresh authorized observer. |
| TC12 | Empty database, upgrade from actual reconciled main plus exact #247 predecessors, and migration replay | Existing migration checksums unchanged; fresh/upgrade pass; second migration run applies zero. Old draft/history/receipt hashes and B1 constraints preserved; old app binary denied. |
| TC13 | Missing real Professional/Release/age/facts/Compliance Owner or CASE scope | Production-default denial remains. A fabricated provider result, test key, admin-seeded assertion or v1 guardian grant cannot establish production availability. |

Use the existing `tests/db/phase4-caregiver-draft-persistence.test.ts` for storage/ACL/upgrade changes, and existing `tests/integration/digital-use-canonical-no-model.test.ts` and `tests/integration/phase4-caregiver-command-authorization.test.ts` for genuine service/HTTP success/replay/identity. Add `tests/integration/phase4-caregiver-trusted-commit.test.ts` for the finite cryptographic, role, expiry and rollback matrix; do not multiply suites by field. Extend `tests/setup/phase4-migration-inventory.ts` only with the finally admitted migration. Retain `tests/db/phase4-caregiver-plan-execution.test.ts` and `tests/domain/phase4-caregiver-action-plan.test.ts` B1 regressions without implementing T006/T007.

For implementation, record RED on the prior real app-role bypass and GREEN after closing it; record exact candidate Head, base, role identities, actual test names/counts, migration inventory and checked-out CI SHA. Six passing GitHub checks alone do not close T004/T005 or production Owner dependencies.

## 7. Credential operations and rollout contract

The only new operations entry is `db/operations/provision-caregiver-draft-commit-key.mjs install|retire`, owned by this feature. Configuration is documented here and consumed by the existing caregiver service; no new global config framework or root environment-template change is needed.

| Variable | Holder / purpose |
|---|---|
| `CAREGIVER_DRAFT_COMMIT_KEY_ID` | Trusted API service and offline operator; unique ID, never overwrite an existing ID. |
| `CAREGIVER_DRAFT_COMMIT_KEY` | Trusted API service and offline install only; random 32-byte lowercase hex secret, unique per environment/database. |
| `CAREGIVER_DRAFT_COMMIT_PROVISIONING_DATABASE_URL` | Offline operator only; authenticated encrypted connection capable of protected provisioning. Never API/worker environment. |
| `CAREGIVER_DRAFT_COMMIT_ACCEPT_UNTIL` | Offline retire operation only; explicit finite UTC cutoff, may only tighten an existing cutoff. |

The provisioner follows 051's safe parameterized install/retire approach, local logging controls, row-count assertion and `SET LOCAL ROLE xiaoshuyin_migrator`. Verify telemetry/proxies/audit logging do not capture secret bind values; errors and normal output contain no credentials. Install inserts once; retire cannot resurrect/extend an expired key. Emergency retirement is immediate/past cutoff and uses the ordering in §4. Database backups/replicas containing the key table retain protected access.

Rollout sequence for the later implementation: deploy the atomic forward migration in the reviewed change window, provision a new key through this operation, inject it into the updated trusted service, then verify the two commands. Missing keys or old binaries fail closed during the window. Rotation installs a new ID, switches the service, then tightens the old acceptance cutoff after bounded in-flight transactions drain. The task does not authorize production provisioning, deployment or secret generation now.

For CI, the later implementation may add one isolated caregiver key setup step in `.github/workflows/ci.yml`, analogous to the existing professional step but with separate generated bytes and environment names. Never reuse the professional test key. Canonical tests must also cover absent/retired configuration. A test-process key must not be confused with a real release-set Owner.

## 8. Existing Owner dependencies, corrected to the latest inspected #247

### O1 — Source of a legitimate minor's task responsibility

Latest 056 already admits a non-owner `MINOR_14_17` with current membership/participation and calls `app.require_sourced_plan_task_responsibility` for common snapshot creation and task materialization. It binds exact confirmed/current Goal responsibility/action to an exact, currently valid, non-conflicting, non-superseded **self-sourced `SELF_STATEMENT` Assertion whose `confirmation_status` is `SOURCE_CONFIRMED`**. Do not report the old adult-only behavior as the current defect.

The missing producer is concrete: `/api/v1/participations/:id/responses` writes `DIALOGUE_MESSAGE`, while `recordStatement` uses the existing manager-only `CASE_READ` / `FAMILY_MANAGEMENT` authorization. `validateEvidenceConfirmationAuthority` also requires the transaction person to equal the source person for SOURCE_CONFIRMED. A child cannot enter that manager writer; a parent cannot confirm as the child. The two current production Statement callers create the manager's UNCONFIRMED statement. The latest 056 test seeds the child's confirmed Assertion with an administrator, then uses the real Goal confirmation transition. That proves a consumer shape, not a live child confirmation path.

**Required from Evidence / Authorization / Participant Owner:** provide or connect a finite, authenticated self-confirmation producer for that exact existing Evidence contract, including current participation, permitted processing and revocation semantics; Goal Owner binds its actual responsibility/evidence reference. Deliver a genuine 14–17 self-confirmation → Goal confirmation → common snapshot acceptance case plus wrong person/action/version, relay/message-only, conflict/supersession/expiry and withdrawal races. Do not create a responsibility ledger or infer task acceptance from Case accept. If the Owner chooses a different already lawful source, explicitly converge the consumer contract rather than lowering this predicate in Phase 4. The caregiver commands remain self-only with no collaborators. T006/T007 execution coverage remains separate.

### O2 — CASE processing coverage and the actual Consent entry

`CASE` is a `MinorProcessingCategory`, **not** a third Consent purpose. Technical §9 currently permits `UNDER_14_GUARDIAN_CONSENT` and `DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT`. Main and #247 have guardian request/grant/re-consent, guardian record reads/revoke, and the separate 01004 supplemental owner. These are real operations, but none grants new CASE processing coverage.

`packages/compliance/src/age-gate.ts` allows the current under-14 v1 grant only for `GUARDIAN_CONSENT_ADMINISTRATION`; other categories return `CONSENT_SCOPE_NOT_COVERED`. Existing `notices.ts`, fixed v1 grant policy and route schemas do not offer a new scope. Re-consenting to v1 does not enlarge it. The caregiver `mayUseGuardianBaseline` and Participant processing checks correctly request CASE and must keep this denial. MINOR_14_17 passing its age gate is not consent to any task or disclosure.

**Required from Legal/Compliance Owner:** versioned approved coverage for the actual CASE processing, final notice/acceptance identity, scope/policy versions and validity/renewal conditions. **Required from Consent Owner:** a real authorized grant/necessary re-consent entry and current-read/revoke behavior in the existing consent record/version chain, bound to exact subject, decision actor/guardian, purpose, notice hash/version, scope/policy, evidence and validity. Old v1 grants cannot inherit new coverage. Any Authority revision belongs to that separately governed owner work, not this PR. Consumer owners then prove the **same authorized source/request** succeeds before withdrawal and is denied after withdrawal on mutation, receipt replay and exact history. An initially forbidden under-14 request followed by revoke is not that positive-to-negative proof.

### O3 — Actual professional and operational inputs

The Professional/Scene Owner must supply the actual released definition ID/version/hash, approved reviewer/qualification/assignment/source references, current package inclusion and independently applicable release-set verifier, with effective period and the revocation/write-boundary guarantee in §4. Existing `productionInterventionOwnerAdapters` still has unknown age/facts/Compliance where no real owner input is assigned; each used positive input needs its actual existing owner, not a permissive adapter. The deployment Owner must supply secret custody, provisioning-role/telemetry evidence and environment configuration for a later rollout. Until then, isolated fixtures can close mechanism tests while production remains unavailable. O1/O2 are not reasons to weaken the narrow caregiver command or to stop preparing this finite trust boundary.
