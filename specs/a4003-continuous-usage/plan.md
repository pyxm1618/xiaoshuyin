# A4003 reminder implementation plan

**Goal** Preserve verified usage through authentication changes and deliver each V1-C43 reminder observably when REQUIRED applies.

**Architecture** Keep milestone computation deterministic in Compliance. After separately admitting persistence/API paths, use the existing PostgreSQL migration, identity scoping and transaction mechanisms. Bind reminder delivery to the actual WeChat runtime and keep it separate from eligibility and policy evaluation.

**Stack** TypeScript, Vitest, PostgreSQL, existing OpenAPI generation and WeChat client. No dependency change.

**Spec** specs/a4003-continuous-usage/spec.md

## Upstream Traceability

Each task references UMR-001–005 in the feature spec, itself bound to V1-C40, V1-C43 and Technical §§18.3, 27B.1/3 and 32.5A.

## Constitution Check

Current Consent, authorization, Safety and Compliance owners remain authoritative. This admission changes the registry independently of production code and uses existing stack and contract generation.

## Tasks in dependency order

1. Admit only the exact Compliance milestone path in this candidate. Implement and run the deterministic suite on a separate stacked branch. Cross-check against UMR-001 and UMR-002.
2. Agree with the client owner on the authoritative observation and episode termination contract in UMR-003. Freeze exact operation and DTOs using the existing OpenAPI approval path. Admit the precise migration, runtime, and artifact paths in a separate governance change.
3. Test-first implement identity-bound PostgreSQL persistence and unique reminder advancement, including late and overlapping observations. Confirm authenticated relogin on the same Person resumes the same episode and pending reminders. Test duplicate requests, concurrent devices, isolation and rollback.
4. Connect approved display and rendering acknowledgement through the corresponding WeChat Slice. Verify device evidence of the visible two-hour reminder and re-entry after relogin. Release the REQUIRED path only after exact-head backend and client verification with current external approvals.

## Verification Plan

Run the focused unit suite, governance and typecheck for admission and accounting. For storage, run migrations into a fresh and an upgraded PostgreSQL database, replay, and verify concurrency and RLS. For display, retain real WeChat session-switch and reminder rendering traces. Use the exact final PR head and independent review for every delivered scope.

## 14 / T002–T004 delivery candidate

**Base:** `a38256b8f849c7926e48fc48da86b4c934e5c300`. Reuse UMR-001–005, 046 and #204. Current `apps/server/api/src/services/a4003-usage-storage.ts` trusts an already server-certified observation, checks identity and READ COMMITTED, locks (person, context, episode), then atomically computes union and creates milestones. It does not own episode existence or certify endpoints. Existing `digital-use-roleplay.ts` takes family/Case/scene and feature basis locks and keeps REQUIRED unsupported in its supported obligation set. Keep these as the single owners. Add minimal observer and delivery to the existing storage/service, not a second accounting algorithm.

### Implementation sequence after actual admission
1. Apply the approved explicit-end and verified-continuity product rules in the contract. Owner must separately and explicitly confirm A1 or A2. Obtain applicable Legal/Compliance approval and FE-011 evidence of actual observation and reminder display. No interpolation assumption is silently approved. Independent Audit 1 reviews source, lock sequence, strict DTO, release and actual path inventory. Exact migration/registry prerequisite separately merged; no runtime coding before this.
2. Forward-only candidate migration (number pending exact registry admission) adds finite Person-scoped episode and foreground lease authority plus immutable transmission/ack facts, backed by existing observations/reminders. One open episode per Person/context (DB uniqueness), server clock, exact session-bound lease generation, single-use nonce chain and one provisional interval until successor acknowledgment, no client duration. Keep original 046 bytes and existing data, allow migration upgrade/replay. Store minimal metadata only. Validate actual policy identity/version on each command; semantic REQUIRED context stable across refresh and equivalent policy revisions, not reset on reauth or client identity change. Any real applicability-context transition requires recorded owner decision; preserve prior reminders.
3. Integrate within same current adult authenticated Case/scene context and compliance locks. Before any new or replayed content release, check current policy, genuine observer and exact current actor/session/episode/lease/generation proof, including before cached content release and after provider await. Existing request hashes remain business-idempotency truth; lease is current release authority. Usage metadata control path may initialize safely before training capability availability (no content, no progress, no self-approval); release only with verified capability and real-platform proof. Revocation/age/Safety/policy changes prevent observation, display release and content as required; no fake success.
4. Strict two usage operations and one optional exact usageLease object on the four existing roleplay request schemas; regenerate actual OpenAPI once coordinated. Reuse canonical idempotency owner with finite command namespace, auth before receipts. Under current account/session + family/Case/feature locks, lock Person/context episode before the existing episode-storage lock, then lease and delivery facts in deterministic order; do not acquire the same earlier lock after storage. Verify actual create/turn/rate/select/replay, logout and overlapping devices; any additional lock/path issue requires independent review before coding.
5. FE-011 implements foreground and explicit end signals only within its normal admitted work; client ACK is reported evidence, not proof of actual rendering. Real two-hour crossing via real server-controlled test clock or actual duration and actual device UI trace; record current policy/context, episode, delivery/receipt/render IDs and cross-device/relogin evidence. Do not change policy merely to release the feature.

### Exact proposed path admission inventory (NOT effective)
The previous 060 A4003 migration candidate is withdrawn from allocation competition with #273. #265 retains the candidate 059; #273 has an independently reviewed exact 060 professional-knowledge Registry candidate. If those reservations are Owner-merged in that sequence and 061 remains free at actual admission, propose `db/migrations/061_a4003_usage_episode_delivery.sql`, owned by a4003-continuous-usage; otherwise select the next free number at the sole-writer Registry admission. No effective 061 reservation or permission to code is established here. Never rename applied migrations, reuse a number, or allocate before the actual merged baseline is known. Candidate additions to existing shared exact owners only as needed:
- `apps/server/api/src/services/a4003-usage-storage.ts` already owned by a4003-continuous-usage; keep `packages/compliance/src/continuous-usage.ts` arithmetic unchanged.
- `apps/server/api/src/services/a4003-usage-observer.ts` new exact owner a4003-continuous-usage.
- `apps/server/api/src/services/digital-use-roleplay.ts`, `apps/server/api/src/routes/digital-use-phone-contract.ts`, `packages/contracts/src/digital-use-phone-use-contract-schemas.ts` existing 012 owner; integrate only A4003 feature and new operation.
- `apps/server/api/src/openapi-spec.ts`, `packages/generated/openapi.json`, `packages/generated/openapi.d.ts` existing 012 shared owner. Existing routes registration may receive the existing sessionSecret in apps/server/api/src/app.ts (012 shared composition) to re-verify Bearer and derive exact token digest/epoch/expiry. No auth plugin/issuer or other route change. If command registry needs a4003 owner, use exact shared entries for `packages/domain/src/idempotency.ts`, `apps/server/api/src/idempotency.ts` through separate registry PR, not new global prefix. No unrelated owner change or D6 adapter rewrite.
- Test paths `tests/domain/a4003-continuous-usage.test.ts`, `tests/db/a4003-usage-storage.test.ts`, new `tests/db/a4003-usage-episode-delivery.test.ts`, `tests/integration/a4003-usage-transport.test.ts`, existing actual roleplay and OpenAPI regression suites. Tests must extend actual behavior without weakening previous assertions; actual migration inventory updates only if required by exact gate.
- Freeze precise inventory in independent registry PR after #265 registry workline is resolved; only one registry writer, no parallel generated files with #247/#265/other roleplay owners. Until actual merged admission, this list is candidate, not permission. No production code in this PR.

### Decision gate
Use the approved explicit training end and interruption continuity rules in the contract. FE-011 still validates the shared episode behavior. Cadence 15s / maximum candidate gap 30s, chained acknowledgment and bounded interpolation must be approved explicitly (A1), or retain HOLD until a directly verifiable continuous observer exists (A2). Review actual foreground, short offline, delayed in-flight and two-device END evidence. Not a statutory definition of use. Existing §27B.3 threshold is not negotiable. Independent review and six checks on exact candidate, then separate registry merge and handoff to AI 2. T001/T003 historical task truth unchanged; do not claim T002/T004 completed.

### Revision 2 verification focus
- Exact session-bound proof: actual bearer verification, no raw token storage, one active lease generation per issued capability, proof before any new or replayed content, after asynchronous provider execution, and END race with other-device re-entry. Real HTTP test all four roleplay routes without changing semantic hashes.
- Continuity: nonce-chained provisional interval committed once only after next valid response acknowledgment; retire and discard on any known discontinuity/transport failure/expiry; no stale generation credit. Test short loss (<30s) with delayed pre-loss requests and reconnect. Owner must explicitly confirm A1 or A2 with applicable Legal/Compliance approval and actual FE-011 evidence; keep REQUIRED HOLD until real supported observer/display proof. Latest main 8f65ac7bc2b05d90bc6682af7353fae70d3cba95; no production/registry changes in this candidate.
