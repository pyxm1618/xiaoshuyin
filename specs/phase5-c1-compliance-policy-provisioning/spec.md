# Phase 5 / C1 Compliance Policy Provisioning

## Upstream Traceability

This deployment change extends the existing Compliance Feature Policy foundation. It projects V1 Product §19A and V1-C28, V1 Technical §§7.7A and 27B, and Slice 10 FR-008–010 / T1008–T1009.

## Scope

- **C1-01** Publish a reviewed release artifact for one exact feature and contract revision through the existing migrator-only function. Record immutable rules, review evidence and artifact provenance.
- **C1-02** Require the previous open version for a new publication, permit exact replay of immutable versions, and reject version/content conflicts.
- **C1-03** Verify the authoritative row and supersession links inside the write transaction. A failed read-back rolls back publication and preserves policy history.
- **C1-04** Verify the existing runtime reader under the application role after provisioning on a clean migrated database.

## Acceptance Scenarios

A valid reviewed bundle publishes once. Exact replay returns the original policy ID. Conflicting content at the same version and a stale expected previous version fail closed. A later monotonic version supersedes the previous version, and runtime sees the exact applicable version.

## Acceptance Evidence

The C1 integration suite invokes the command and existing runtime reader against an isolated PostgreSQL database, including failure injection between publication and read-back.
