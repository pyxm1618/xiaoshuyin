# A4003 reminder implementation plan

**Goal** Preserve verified usage through authentication changes and deliver each V1-C43 reminder observably when REQUIRED applies.

**Architecture** Keep milestone computation deterministic in Compliance. After separately admitting persistence/API paths, use the existing PostgreSQL migration, identity scoping and transaction mechanisms. Bind reminder delivery to the actual WeChat runtime and keep it separate from eligibility and policy evaluation.

**Stack** TypeScript, Vitest, PostgreSQL, existing OpenAPI generation and WeChat client. No dependency change.

**Spec** specs/a4003-continuous-usage/spec.md

## Upstream Traceability

Each task references UMR-001–005 in the feature spec, itself bound to V1-C40, V1-C43 and Technical §§18.3, 27B.1/3 and 32.5A.

## Constitution Check

Current Consent, authorization, Safety and Compliance owners remain authoritative. This admission changes the registry independently of production code and uses existing stack and contract generation.

## Tasks in dependency order

1. Admit only the exact Compliance milestone path in this candidate. Implement and run the deterministic suite on a separate stacked branch. Cross-check against UMR-001 and UMR-002.
2. Agree with the client owner on the authoritative observation and episode termination contract in UMR-003. Freeze exact operation and DTOs using the existing OpenAPI approval path. Admit the precise migration, runtime, and artifact paths in a separate governance change.
3. Test-first implement identity-bound PostgreSQL persistence and unique reminder advancement, including late and overlapping observations. Confirm authenticated relogin on the same Person resumes the same episode and pending reminders. Test duplicate requests, concurrent devices, isolation and rollback.
4. Connect approved display and rendering acknowledgement through the corresponding WeChat Slice. Verify device evidence of the visible two-hour reminder and re-entry after relogin. Release the REQUIRED path only after exact-head backend and client verification with current external approvals.

## Verification Plan

Run the focused unit suite, governance and typecheck for admission and accounting. For storage, run migrations into a fresh and an upgraded PostgreSQL database, replay, and verify concurrency and RLS. For display, retain real WeChat session-switch and reminder rendering traces. Use the exact final PR head and independent review for every delivered scope.
