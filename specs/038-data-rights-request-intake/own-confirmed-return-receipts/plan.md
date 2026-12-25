# Implementation plan · U18 original export receipts

## Upstream traceability
Private working base `5db7257d95705cf98a1e50a97847feb2f7253abe`. Product V1 §17.1 / U18 / V1-C31; Technical V1 §§28.9 and 34.1. The previous [export spec](../own-confirmed-return-export/spec.md) supports retrieving an already-known original ID, not discovering it after a cold login. This supplement adds discovery only, not a new export, approval, download capability or retention promise.

## Planning record
The independent private Plan/Audit 1 decision (2026-12-25 22:26 +08:00, base above) confirmed first-issuance provenance, exact subject, no default-selector or staff change, RLS, zero unsound historical backfill and exact attachment/source revalidation. This file records that scope after the fact: its blob was not reviewed at 22:26. A final authentic Planning Freeze on the actual integration candidate, independent implementation audit, exact-head CI and merge acceptance remain separate. No editor self-certifies any of those gates.

## Summary and boundaries
1. The existing 096 transaction already settles a unique READY event, attachment and first 201. Migration 116 binds its original Person without any additional private source contents. Never infer that a previously swept file belonged to today's Person.
2. An existing authenticated adult's no-family SELF_READ context reaches only that original event, resolved family, and original Person. A scoped list exposes only id/type/scopeKind/submittedAt, paged by original (time,id) descending; opaque cursors cannot be exchanged with the deletion view.
3. A specific history detail additionally calls the current 088/self file authority. An exact, still-authorized live file alone returns READY and original deadline. Losing access does not erase previously provable ownership; stale authority, changed source, expiry and a swept file have no downloadable contents. Session or database failures remain errors. Actual downloading performs the original independent authorization.
4. Owned by 038. Shared contracts and generated files remain private until one composer reconciles the current integration baseline. Migration 116 requires its separate exact ownership admission; no registry modification, live data, deployment or formal PR from this workspace.

## Verification and rollback
Exercise actual HTTP, ordinary NOBYPASSRLS PostgreSQL 18.6, pgvector 0.8.7 with synthetic records; keep the existing delete/Staff and 096 issuing paths. Do not roll back migration history, drop business data, modify previous frozen specs or reissue customer files to obtain success.
