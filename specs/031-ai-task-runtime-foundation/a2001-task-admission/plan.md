# 031 · A2001 single Run admission

## Upstream Traceability

Inherit [Spec](spec.md), 031 T3109–T3111, V1-C20/C21/C25/C27/C28/C39/C41 and technical §§7.8,14A,15–20,32,37.2. #337 comment 7674679617 and the 15 isolated checks establish feasibility only. Keep the 030 public refusal, 071/074 transitions, 080 slot, 097 recovery and 099 stopped-source owner intact.

## Summary and Technical Baseline

PostgreSQL 18, existing node-postgres transaction client and pg-boss. No second queue system, outbox, run model, claim ledger, schema generator or provider. Only A2001 non-initial answers qualify. This is a mechanism inside an existing protected transaction. No alternate HTTP route, general command, issuer callback or dispatch endpoint.

## Constitution Check

Use FORCE RLS under narrowly scoped roles. No administrative harness grants, session impersonation, raw credentials, prompt, message text, model output or synthetic issuer in production. No working issuer means no permit. Never infer authorization from metadata, an old receipt, queue possession or a family role. No deployment or model activation.

## Project Structure

Request only three additional EXACT paths owned by 031-ai-task-runtime-foundation.

- db/migrations/102_a2001_task_admission.sql
- apps/server/api/src/db/a2001-task-queue.ts
- apps/server/api/src/worker/a2001-task.ts

Tests use tests/integration/ai-task-runtime-host.test.ts and the existing integration, migration, architecture and G1 inventories as applicable. Include the actual changed-path binding. No changes to historical migrations, 030 routes, public schemas, application startup or another owner's files. Existing route ownership does not authorize switching on 202. A separate T3110 positive admission review must cover any host, schema, OpenAPI and generated changes.

## Design

### FR-1 · Durable source permission

Apply 102 only after actual 097 through 101 in order. Verify the deployed 097 expiry filters and 099 source lock, stop version and access rules first. Fail planning back to the owners if no common lockable source or authorized decision interface exists. Do not fabricate an owner table for a missing decision. Maintain a purpose-specific expiring, revocable permit keyed to independent issuer evidence and the exact unconsumed 080 slot. Require immutable provenance, subject account and person, family, Case and version, node, current visit, scene package and question version, task, route, policy, prompt and authority versions. A prebinding cannot read, dispatch or release. Deny direct application issuance. Require an exact, unexpired current issuer decision under the issuing owner's lock, with no unverified client claims. Separate application, issuer, worker and 097 sweeper privileges. Use fixed search paths, revoke PUBLIC, reject elevated or unprovisioned service sessions and test under real restricted identities.

### FR-2 · Bind and enqueue

Join the caller's 030 command transaction and original lock order. Recheck the current authorized case, slot, fresh identity and all applicable owner decisions. Lock the same source version as 099 and serialize stop-use, withdrawal and binding. PENDING or Staff claim alone is not a stop. Reject stale snapshots. Use the original exact answer, never a carrier message. Atomically consume the one available binding, pin the 080 link and message, insert one 071 Run and send a Run-only pointer via the existing pg-boss transaction adapter on that same client. A dedicated partition, strict pointer shape, immutable message uniqueness, single-job identity and zero implicit retries prevent duplication. No alternative database connection or partial commit. Check actual send result. A conflict or an unavailable dependency after mutation must abort the transaction. Revalidate finite authorizations at final settlement. Never issue an old 201 failure alongside a queued run. Before positive admission, 030 remains unchanged and does not call this mechanism. Preserve legacy GET and exact idempotency behavior.

### FR-3 · Claim and recovery

Restrict the worker to its own queue and exact fixed operations. A single transaction locks the job and matches identity, retry generation, pointer, current permit, source and Run before acquiring the existing 074 CLAIM. No separate lease. No second CLAIM through the current execute entry. Until the execution owner can consume the same fence, positive use is blocked. Recheck role, participation, Consent, Compliance, Safety, authorized purpose, 099 current source and versions under their original owners before source, dispatch, return and final release. No permission for direct body reads or outbound calls. 032 alone authorizes delivery.

Rollback before claim commit permits fresh eligibility checks. After commit, recover against the same Run. Preserve UNKNOWN for ambiguous reservation, never retry an unproved send. Settle revoked work with the existing fenced transition and cancel the precise queue job. Preserve the 097 worker's aggregate-only expiry contract. It cannot finish pg-boss jobs. The 102 worker must reconcile its exact expired or terminal jobs on startup and bounded subsequent passes, without GET, without altering settled Runs or double delivery. Validate queue terminalization independently. Require zero output after effective withdrawal. A service error must surface, not masquerade as success.

## Verification Plan

See tasks.md. Keep restricted-role mechanism evidence distinct from full protected HTTP admission. Controlled test-only decisions cannot grant public processing. Check exact migration upgrade, clean rebuild, rollback and no-op reapply, database privileges, process restart and concurrent writer ordering. Do not certify public readiness until all original gates and independent checks pass.
