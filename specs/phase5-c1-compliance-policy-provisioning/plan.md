# Implementation plan

## Upstream Traceability

Implements C1-01–04 under V1-C28, V1 Technical §§7.7A and 27B, and Slice 10 T1008–T1009.

## Constitution Check

Reuse migration 011, its exact-feature advisory lock, publication CAS and immutable policy history. Require a strict, named policy artifact from the trusted release checkout. Store its path and canonical SHA-256 in the existing source reference. Use the existing policy row, approval timestamp and supersession chain as publication evidence, following Slice 10 plan §12.1.

## Verification Plan

Verify under the migrator role before committing. Exercise the existing reader with the application connection in integration tests. Migration 011 owns the lifecycle, including scheduled effective dates and the distinction between open and currently effective versions.
