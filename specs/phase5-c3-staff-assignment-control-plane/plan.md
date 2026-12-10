# Phase 5 / C3 — Implementation Plan

## Upstream Traceability

Project V1-C34, V1 Technical Design §28.10 D8 and P2-AUTH-010 through C3-01 to C3-09 in [spec.md](spec.md). Preserve migration 021 authority graph, exact-case RLS and serialization, and the existing Slice 16 and 17 professional boundaries.

## Constitution Check

The internal application namespace is `apps/server/api/src/staff-authority/`. Keep the commands together in that namespace. Safety, Intervention and Professional Knowledge retain their consumer responsibilities. No separate domain namespace is reserved.

Reserve `db/migrations/029_staff_assignment_control_plane.sql` as the next forward-only migration after 028. Recheck main before implementation. Use narrowly executable grant and revoke primitives and controlled read support as needed. Reuse the existing mutation and account-status triggers, authority checks and Business Audit storage. Extend audit vocabulary or integrity checks only as required. Apply least-privilege execution and retain the runtime's existing restrictions on direct table writes.

Compose bounded Grant, Revoke and Read commands using verified server-owned identity and current SERVICE_CONTROL. Reuse command idempotency with exact-payload checks. Establish mutation, read-back and audit behavior within the existing transaction contract. Keep deployment bootstrap, generic public admin APIs, UI, credential management and D6 outside the implementation.

### Requirements Quality and Artifact Review

The spec identifies the operator, target facts, permitted operations and observable fail-closed outcomes. Each requirement has a verification task. The application namespace and exact migration path are the only paths reserved by this plan. Consumer regression tasks exercise existing entry points and preserve their independent gates.

## Verification Plan

Verify authorization and lifecycle transitions in the internal command and DB suites. Exercise rollback, exact replay, mismatch, audit cardinality and concurrent Safety and professional consumer decisions. Run Staff foundation, Safety resolver, Intervention and Professional Knowledge authority regressions, followed by Contract, Static Checks, DB Migration, Unit Tests, Integration Tests, Verify-All and Spec Governance. Bind results to the implementation candidate head and apply repository provenance rules to task completion.

## R-01 — Session validity when Grant and Revoke commit

Phase 5, Mode A. [Frozen R-01](spec.md#r-01-session-validity-when-grant-and-revoke-commit) and the [Owner decision](https://github.com/pyxm1618/xiaoshuyin/issues/394#issuecomment-7584536055) govern T011. Main planning baseline is `c210afce1efd1d33575cff7f97f4ec705c111371`. The original C3 plan above records the earlier delivery scope.

### Transaction boundary and ownership

- Use the existing private `withStaffControl<T>` in `apps/server/api/src/staff-authority/commands.ts`. Keep the existing session check after resolving current `SERVICE_CONTROL`. Await the command result and run the same expiry check for mutations immediately before returning that result to `withIdentityTransaction`. Reuse `Date.now() / 1000 > exp` and the existing `STAFF_AUTHORITY_SESSION_EXPIRED` error with code `UNAUTHENTICATED`. Equality remains valid.
- The final check follows the awaited command and idempotency work, including receipt creation or existing receipt lookup and response parsing. It either throws for the existing transaction wrapper to roll back or lets the wrapper commit. This point applies to Grant, Revoke and successful replay. Established mismatch and other error paths still propagate through their own mappings. The existing 401 mapper handles expiry. Once the last check passes, delivery latency carries no new session check.
- The only production path is the C3-owned `apps/server/api/src/staff-authority/commands.ts`. Keep the account and Staff authorization, lock order, transaction wrapper, idempotency helper, and [frozen HTTP contract](contracts/staff-authority-api.openapi.yaml) as the dependencies of this change. The implementation must add the exact-path `FEATURE_IMPLEMENTATION` manifest `.specify/change-bindings/phase5-c3-r01-staff-session-expiry.json` for that one path under the existing C3 feature. The existing C3 binding remains historical.

### Verification

- Extend `tests/integration/staff-authority-routes.test.ts` for both commands using its normal HTTP and isolated PostgreSQL fixtures. Control expiry only within the test and observe the transaction boundary after normal acceptance. Assert the request reached that boundary so an early 401 cannot satisfy the expiry case. Synchronize the fixture explicitly and restore its test clock or wait control on cleanup.
- A session current at the last check returns 200 and commits the assignment change, one corresponding Business Audit event, and one success receipt. When the session expires during the transaction, expect 401 `UNAUTHENTICATED`. Read committed state before retry. Grant leaves no new assignment, Revoke leaves the original assignment active with its revocation fields intact, and both leave audit and receipt state as it was before the operation.
- For each command, renew the same operator's valid session and retry the original key and payload. Check one completed mutation and matching audit/receipt. Replay with a fresh valid session and confirm the same receipt and row counts. Check that changing the payload under the committed key returns 409 `IDEMPOTENCY_PAYLOAD_MISMATCH`. A replay that expires before the final check returns 401 and preserves the existing committed receipt.
- Run the route, control-plane and Staff foundation suites with `bunx vitest run --allowOnly=false --retry=0 tests/integration/staff-authority-routes.test.ts tests/integration/staff-authority-control-plane.test.ts tests/db/staff-authority-foundation.test.ts`. Refresh the changed test entry in `scripts/g1-case-inventory.json` with `node scripts/update-g1-case-inventory.mjs`. Run `bun run openapi:check` and the repository's formal exact-candidate CI and governance checks. Record results for independent Audit 2.
