# Dialogue run ingress implementation plan

## Upstream Traceability

V1 Technical Design §§15.1, 16, 18.1, 18.4, 27.1 and 28.7 govern the host. V1 Product A2001 / V1-D02 govern its first consumer.

**Phase 3** — PostgreSQL, existing Fastify/RLS API, Zod-generated contracts and shared idempotency.

## Constitution Check

Keep the existing 003 raw evidence and initial-statement flows. The explicit conversational operation uses the same normal message POST route prescribed by Technical §§18.1/18.4. Those sections define the conversational receipt, while the existing 003 request body and receipt are already strict contracts. Scene state and current Case identity come from server-owned records.

## Verification Plan

1. Register production ownership before implementation. Coordinate existing messages route, API registration, contract generation paths and a unique migration number with the Owner's active workstreams.
2. Add a versioned run admission table with immutable message/actor/Case provenance and a scoped status read. Match source ownership through database-enforced keys or the same transaction's trusted insertion path. Do not duplicate text or assign synthetic execution versions.
3. Add an explicit conversational branch to the existing message command. Resolve the current Case inside the write transaction and commit the message, run and replay receipt together. Keep the initial statement receipt schema independent of the conversational response. Recover status by run ID through a fresh identity, Family and Case authorization check plus exact actor binding. Expose only persisted status metadata.
4. Use PostgreSQL-backed public endpoint tests for transaction rollback, duplicate requests, stale or revoked access and legacy contract compatibility. Run generated contract validation and repository governance checks after final paths are registered.

Production execution depends on approved D6 Safety input and a message-bound handoff into the existing Safety authority. The current provider defaults to unavailable and takes only a Case snapshot. Validated intent execution also depends on the admitted model route and context version sources. Release and Scene integration are outside this ingress increment.

### Bounded execution and recovery

Use Technical Design §37.2's AI ordinary-request status vocabulary (`PROCESSING`, `SUCCESS`, `FAILED`, `STALE`, `INTERRUPTED`). The ingress-only migration and transaction must persist completion time and the real unavailable reason; there is no scheduler or background timer in this slice. The ingress-only 201 reports resource creation and the terminal execution outcome and is retained with its Location for authorized idempotent replay. The 201 response schema distinguishes the two existing strict 003 receipts from the conversational failure receipt. Scope 202 to a future accepted run with real bounded execution. The current GET is authoritative after that point. Without a production runtime, the persisted run is terminal before the 201 is sent. Never infer production readiness from the presence of a provider interface, process flag, test double or configuration name.

Actual execution requires a current D6-approved rule identity, an evaluator that consumes the exact persisted message as risk-bearing Evidence, and a bounded durable execution mechanism. Only after this boundary is in place may an implementation expose a pending GET state, with a durable lease/deadline and a verified terminal recovery path for worker loss and timeout. Only actual evaluated unavailability may emit the D6-specific failure reason. Neither failure path may classify intent, render a question, apply a Scene transition or consume approved-knowledge proof.
