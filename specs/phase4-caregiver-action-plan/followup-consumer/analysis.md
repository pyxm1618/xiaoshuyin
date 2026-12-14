# T007 follow-up consumer · Cross-artifact analysis

## Candidate for limited Audit 1

Spec Freeze commit `1a24c9b8298b09bd7e941577ef1c8a669e1e2a41`. The proposed admission is limited to `db/migrations/100_caregiver_followup_dispatch.sql` and `apps/server/api/src/worker/caregiver-followup.ts`, both Phase 4 EXACT.

| Artifact | Reviewed candidate Blob |
| --- | --- |
| spec.md | `01f06516b0127765b32ba086b8663b0c3e70c197` |
| plan.md | `a1671a0118ebe32b4d755fcb4d2eae6ed1fe0381` |
| checklist.md | `d59fa84c6e6683a8cd0d80e817e4fbedafc049c6` |
| tasks.md | `122cd28f767fd939186049ce42441c0c60293f8c` |

| Requirements | Source and planned proof | Tasks |
| --- | --- | --- |
| FR-1, AS-1 | 052 provisions the exact dedicated queue and permits the ordinary app to enqueue without claiming. Its job is a pointer to the exact schedule ID and revision. Real activation, due clock, precision and wrong-pointer tests qualify the new bounded claimant. | FD-01–02 |
| FR-2, AS-1/2 | 081 locks schedules then exact jobs under the existing Case change. A short independent queue claim avoids a queue-to-Case reversal. V1 Technical §26.1 requires the final current Dispatch Gate. Real revocation and locked-row races qualify currentness and exact cancellation. | FD-02–03 |
| FR-3, AS-2 | V1 Technical §26.2 gives stable intent/attempt IDs and an explicit OUTCOME_UNKNOWN state. The bounded transaction and crash tests prove no duplicate local action. | FD-02–03 |
| FR-4, AS-1/2 | Useful technical evidence ends at a committed local observation and protected refusal. Live permission, channels and provider evidence remain outside this admission. | FD-03–04 |

The isolated probe used real HTTP activation, the 052 producer and the 081 primary switch. Its final PG18 run showed one committed local sink for the allowed case and zero for permission revocation, disabled account, expired authority and primary switch. The first three refusals left the business schedule intact and terminated the claimed job. The switch used the original 081 schedule and job cancellation. The probe used an admin test connection and a controlled due clock. Those mechanisms are excluded from implementation, and the future worker must reproduce the behaviors using its actual restricted role and PostgreSQL clock.

Planning writer also implemented the earlier isolation probe. The author records scope and artifact comparisons here and leaves independent Audit 1 and Planning Freeze unsigned for a separate reviewer. Registry admission, formal implementation and operational approval remain separate.

## Independent limited Audit 1 — PASS / Planning Freeze

Reviewed on base `a0f59372ebeef2f253662607297eb49b5385cbfc`, planning checkout `b335ffeac7a3fc6bd9f29f41365328b8f483ce94`. Independently rehashed the four frozen artifacts against the table above and checked the Spec at `1a24c9b8298b09bd7e941577ef1c8a669e1e2a41`. Freeze binds those four exact Blobs and the pre-signature analysis `cf2f81e69a83d02767a85fcec657ee1b181197aa`. No other artifacts are admitted.

052:530–552 constrains the pointer, exclusive queue and producer grants. 081:17–52 locks the schedule before the exact job and cancels created/retry/active. The separate short claim followed by an ordered, fenced disposition preserves that path. FD-01–04 cover FR-1–4/AS-1–2 within the two proposed EXACT paths. Under §§26.1–2 the final decision must distinguish cancellation for withdrawal, closure or feedback from BLOCKED for missing capability/permission and from a lawful deferral. No blind retry after possible exposure. A local observation proves neither provider acceptance nor delivery. These constraints apply to the frozen tests and implementation.

This approval covers planning only. Require effective Mode B admission, actual predecessor through 099, authorized restricted-role provisioning, real clock and role verification, and independent candidate Audit 2. No live sender, credentials, real data or operational approval.
