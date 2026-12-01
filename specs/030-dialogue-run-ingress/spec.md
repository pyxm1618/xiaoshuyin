# Dialogue run ingress and authorized status recovery

## Upstream Traceability

Phase 3. Authority: V1 Technical Design §§15.1, 15.2, 16, 18.1, 18.2, 18.3 and 27.1. First consumer: V1 Product Requirements A2001 / V1-D02.

## Scope

- FR-01. An authorized conversational submission atomically commits one ordinary Case message and one server-owned run tied to that exact message, actor and current Case revision. The text stays in the existing message record.
- FR-02. An identical retry recovers the original identifiers after fresh Case and actor authorization. A client may recover persisted status after leaving the original request. Recovery may return status metadata only.
- FR-03. Admission and execution are distinct. The stored state before execution represents an admitted input pending current Safety and execution authority. It confers no intent, question-release, completed-run, or knowledge-approval evidence. Existing raw message and initial statement clients retain their receipt semantics.
- FR-04. Real A2001 progression requires downstream intent and release decisions. Admission with no current approved Safety rule asset, no routing authority or failed execution supplies no intent evidence. The host increment contains no A2001 Scene transition.

## Acceptance Scenarios

Acceptance includes one committed message and run across retries and concurrent requests, atomic rollback on run insertion failure, actor/Case isolation, recoverable status after restart, and zero release through either public endpoint.

## Acceptance Evidence

Require PostgreSQL-backed authenticated POST and GET assertions, receipt compatibility, and generated API verification. The A2001 client must call the conversational variant on its real composer path when its downstream continuation is integrated.
