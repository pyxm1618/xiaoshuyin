# 031 T3110 · Worker expiry implementation plan

## Upstream Traceability

Frozen [spec](spec.md) at `35bf57e02c314786c68c4fcdbe782f109335a2e1`, blob `b5c1d54324f5ddac520bdfd637f8ddbeb4b33e8c`. FR-1–3 and AS-1–3 inherit 031 FR-005/006/009/010 and AS-07, V1-C27/C28 and V1 Technical §§15.1–2, 18.1–3 and 37.2. Mode B admits only the two new production paths. Existing 031 re-entry and 030 receipt rules remain in force.

## Summary and Technical Baseline

Use PostgreSQL 18, the existing pg client and the existing 074 EXPIRE operation. The recovery process consumes no queue message. Its only database operation is an aggregate expiry sweep. The runtime starts explicitly in an admitted internal environment. No app startup hook, automatic deployment or public API is part of this work.

## Constitution Check

- Preserve the exact message, Run, attempts, accounting and send evidence.
- Keep FORCE RLS and all existing application and migrator grants and ordinary session policy behavior.
- Provision the service identity separately through the existing administrator mechanism. Migration 097 must apply on a fresh database without that identity and must not need CREATEROLE.
- Distinguish real local process and database evidence from future live deployment acceptance.

## Design

### PostgreSQL expiry boundary

Add one migration-owned, fixed-search-path SECURITY DEFINER batch function in a dedicated private schema with a validated small batch size. Revoke PUBLIC access to the schema. Keep the worker outside the app schema and call app's 074 function only within the definer. The only output is aggregate counts for timeout and abandoned outcomes. Deny PUBLIC and app EXECUTE. The configured dedicated worker login is checked by `session_user`, not `current_user` or settings. Fail closed when the identity has an elevated role flag or memberships. The worker role starts without inherited privileges or access to V1 tables, prior transition functions, source content, queues or control operations. An administrator grants that role only USAGE on the new schema and EXECUTE on this single signature after installation. Never give the worker migrator membership or run migration as the worker. Production binds the named identity only after separate authorized operations setup.

FORCE RLS applies to the migration-owned definer and its nested 074 call. Add narrowly qualified policies for the migrator definer only when `session_user` is the dedicated non-elevated worker. The worker session remains subject to ordinary ACLs outside the function. Under that identity SELECT/lock must admit only eligible 071 PROCESSING rows. If needed for PostgreSQL UPDATE RETURNING, admit only the two exact recovery post-image shapes written during the current transaction, using database transaction time and 074 completion timestamps. This post-image allowance supplies no candidate to the batch scanner and no generic read to the service login. UPDATE USING is restricted to eligible 071 PROCESSING rows. WITH CHECK allows only the two recovery post-image shapes with no live claim and no RESERVED attempt. Do not add a general migrator policy, change old policies or grant direct table privileges. Test policy behavior with FORCE RLS active, including return of the updated row through 074 and rejection when actual session identity differs.

Select due candidates in deterministic order by the earlier eligible deadline or RESERVED claim expiry, then Run ID. Use a bounded selection and `FOR UPDATE SKIP LOCKED`. Keep the row locks and call the original 074 evidence transition with operation EXPIRE and only the selected row's exact Run, message and Case identity. The function never chooses an actor or sets a Family, account, person or purpose context. Reuse 074 to sample the time after acquiring the row lock and apply its precedence and evidence semantics. A skipped or newly due row can be picked up on the next pass. The eligibility query is a bounded prefilter. It does not replace 074 as the final authority. Aggregate counts describe only successfully committed state transitions. An unexpected SQL error aborts the whole batch. No local success log before COMMIT. Use a statement deadline and confirm the query plan against representative expired and live rows. An index belongs in 097 only if this verification shows the bounded query needs it.

### Worker process

Use a dedicated pool with one in-flight sweep, a small fixed maximum batch size, a bounded database statement timeout and a fixed bounded recurring interval. Run a pass on startup. Schedule the next pass only after the preceding pass settles. Signal handling cancels the wait, prevents new passes, and lets an in-flight pass settle within the database and connection limits. Surface errors as real failures without row identities or secrets. A later scheduled pass or process restart resumes safely. A peer process uses PostgreSQL row locking with no central scheduler, claim table or queue writes.

### Contract and Recovery

The public route and generated contracts do not change. The worker neither reads input nor emits output. Stopping further sweeps for an application rollback leaves already settled rows in their 074 terminal state. Revoke the worker's EXECUTE and stop the process to disable future work. Do not reverse settled history or remove evidence.

## Project Structure

Approve the following two new production EXACT paths for `031-ai-task-runtime-foundation`.

- `db/migrations/097_ai_task_worker_expiry.sql`
- `apps/server/api/src/worker/ai-task-expiry.ts`

Test additions may use a focused integration test and existing migration verification, G1 inventory and feature binding. No initializer, old migration, global role grant, prior expiry function, package dependency, schema projection or runtime environment file is admitted by this freeze. Registry registration, protected Main confirmation and Owner development authorization precede implementation.

## Verification Plan

Follow [tasks](tasks.md). Use actual local PG18 and separate ordinary service connections and processes. Verify 096 to 097 upgrade, empty reconstruction, rollback on error, and ledger no-op. Inspect raw reports and require independent Audit 2 plus formal CI pinned to the actual candidate before requesting the single merge window.
