# T007 · 052 follow-up consumer and dispatch settlement

## Specify and clarify

V1-C09/C20/C25/C28, V1-X11, U13/U15 and V1 technical §§25,26.1–2. Continue the original Phase 4 producer and 081 cancellation. The five isolated PG18 results cover a controlled local sink, permission loss, disabled account, expiry and primary switch. Do not ship the administrator probe, fake clock, synthetic approvals, or a test channel as a production provider.

## Requirements

- FR-1. Consume only due exact 052 jobs using the dedicated worker role. Bind recipient, purpose, Plan, Case, family, schedule ID and revision from trusted stored records. Keep queue data pointer-only. No caller-supplied eligibility. A schedule is not delivery permission.
- FR-2. Persist one intent identity per schedule revision and stable attempt identity. Recheck current authority, account, consent, Safety, lifecycle, feedback, channel, timezone, quiet hours, frequency and in-flight or unknown attempts at final dispatch. No channel fallback or invented settings. Missing policy or capability blocks. Only authoritative rescheduling may defer. Existing 081 cancellation wins. A blocked job disposition cannot silently cancel or rewrite an otherwise valid business schedule.
- FR-3. Serialize competing workers. Settle exactly the claimed job and attempt under the original transaction fences. After possible external exposure require OUTCOME_UNKNOWN absent a confirmed result. No automatic retry on ambiguity. No raw case content or contact details in payloads or logs. Retain unknown costs as unknown.
- FR-4. This increment covers intake, protected refusal and settlement, and the boundary for a separately admitted sender. No live channel, credential, new scheduler or production positive until real authorization exists. A local receipt is only a test observation.

## Acceptance

AS-1 PG18 real activation and schedule via HTTP, unchanged 052 producer and original 081 primary-switch path. Verify all five inherited cases after replacing the probe with the dedicated consumer, including repeated claims, wrong version and due time. Verify ordinary account cannot run the consumer.
AS-2 Two workers, revoke-before-settlement, startup after ambiguous attempt, rollback, stale retry and re-fetch cannot double send. Explicitly distinguish unavailable and revoked from customer feedback, accepted, delivered and read. Use real current grants where available and synthetic non-personal scope only for controlled positive evidence.
