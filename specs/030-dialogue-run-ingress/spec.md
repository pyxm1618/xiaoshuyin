# Dialogue run ingress and authorized status recovery

## Upstream Traceability

Phase 3. Authority: V1 Technical Design §§15.1, 15.2, 16, 18.1, 18.2, 18.3 and 27.1. First consumer: V1 Product Requirements A2001 / V1-D02.

## Scope

- FR-01. An authorized conversational submission atomically commits one ordinary Case message and one server-owned run tied to that exact message, actor and current Case revision. The text stays in the existing message record.
- FR-02. An identical retry recovers the original identifiers after fresh Case and actor authorization. A client may recover persisted status after leaving the original request. Recovery may return status metadata only.
- FR-03. Admission and execution are distinct. The run records the admitted input and its actual processing status. Missing execution authority is a recoverable operational failure. It confers no intent, question-release, completed-run, or knowledge-approval evidence. Existing raw message and initial statement clients retain their receipt semantics.
- FR-04. Real A2001 progression requires downstream intent and release decisions. Admission with no current approved Safety rule asset, no routing authority or failed execution supplies no intent evidence. The host increment contains no A2001 Scene transition.

## Acceptance Scenarios

Acceptance includes one committed message and run across retries and concurrent requests, atomic rollback on run insertion failure, actor/Case isolation, recoverable status after restart, and zero release through either public endpoint.

## Acceptance Evidence

Require PostgreSQL-backed authenticated POST and GET assertions, receipt compatibility, and generated API verification. The A2001 client must call the conversational variant on its real composer path when its downstream continuation is integrated.

### Public message and run contract

- The existing `POST /api/v1/cases/:id/messages` selects conversational admission only for the strict body `{ mode: "DIALOGUE", content }`. The ordinary raw body and explicit initial-statement body retain their existing strict schemas and 201 receipts. The A2001 composer must use the conversational body on this same public POST. Slice 003 continues to own the ordinary raw record and initial-statement receipt. The participation response operation remains separate, with its existing authority and scoped receipt. It cannot admit a dialogue run or recover one merely by holding participation authority.
- Conversational admission returns HTTP 201 when it creates the message and run with an already-known terminal outcome. Include `{ message_id, run_id, persisted: true, state: "FAILED", error_code }` and a `Location` pointing to `/api/v1/ai-runs/:id`. The 201 records creation of the two resources. The body reports the actual execution failure under §37.2. Reserve HTTP 202 and the §18.1 `PROCESSING` receipt for a genuine bounded execution that has been accepted and is still pending. Idempotent replay returns the original admission receipt. The authorized GET provides the current state. A revoked session or lost Case or actor authority cannot retrieve the run or replay its receipt.
- The strict authorized GET returns `{ message_id, run_id, persisted: true, state }`. A `FAILED` result includes exactly one additional field, `error_code`. Initial unavailable codes are `DIALOGUE_RUNTIME_UNAVAILABLE` when the execution path is absent and `SAFETY_AUTHORITY_UNAVAILABLE` when the installed execution path establishes that current D6 authority is absent or unavailable. Pending GET state is permitted only while a real durable worker claim or bounded retry deadline remains active.
- In the ingress-only increment, no execution path is installed. The same transaction that persists input, run and 201 replay receipt also persists the terminal `FAILED/DIALOGUE_RUNTIME_UNAVAILABLE` run, and the 201 receipt reports the same terminal state. Its first authorized GET therefore returns a terminal result, including across a process restart. No second message or synthetic result is produced. A future execution path with no usable D6 authority must persist `FAILED/SAFETY_AUTHORITY_UNAVAILABLE` within its bounded attempt. No failure qualifies as a Safety allow, intent decision or release.

### Shared message idempotency and initial-statement recovery

Raw, initial-statement and dialogue submissions share the existing actor-scoped Case message key namespace. Using a committed key with a different variant returns the existing `409 IDEMPOTENCY_PAYLOAD_MISMATCH`; it does not return another variant's receipt. An otherwise authorized initial-statement GET with a key used solely for a raw message or dialogue returns `200 { "receipt": null }`. Recovery with a matching current initial-statement key keeps the existing strict legacy receipt. Dialogue recovery uses the separate run GET and fresh Case, actor and session authority.
