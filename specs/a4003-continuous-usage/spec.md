# A4003 continuous usage and reminders

**V1 phase** Phase 3, A4003 Compliance Gate. **Authority** V1-C40, V1-C43, V1 Technical Design §§18.3, 27B.1, 27B.3 and 32.5A, Overall Technical Architecture §13A.1 and Overall Product Requirements §21A.

## Upstream Traceability

V1-C43 and Technical §27B.3 own continuous usage, clock identity across refresh and the reminder threshold. V1-C40 and Technical §27B.1 retain the A4003 audience restrictions. Technical §§18.3 and 32.5A own release checks and positive platform verification.

## Requirements

- UMR-001. Within a single server-established continuous-use episode, count the union of server-observed active intervals. Reordered, retried, or overlapping observations cannot multiply elapsed time. Authentication tokens, Case IDs, tabs, and devices do not define separate episode identities.
- UMR-002. Determine each milestone strictly exceeded at multiples of two hours. An exact multiple has not yet been exceeded. Use integer milliseconds. Store a single durable reminder per Person, feature policy applicability context, server episode, and milestone. Make the advancement and reminder record atomic.
- UMR-003. Source the observation time and episode identity from the server. Establish the authenticated Person before reading or writing usage state. Preserve episodes and pending reminders across refresh, device changes, and relogin. Current policy and adult-only authorization apply to new and saved simulation content.
- UMR-004. Record reminder creation, delivery to a client, and confirmation that it rendered as separate facts. An HTTP response alone cannot prove display. The production gate requires a supported client and real-platform evidence for a visible reminder and continuity across authentication/device changes.
- UMR-005. Keep REQUIRED unavailable while any required capability cannot be proven. Existing consent, privacy, simulation labeling, authorization and safety gates precede release.

## Scope for admission

The first engineering slice computes elapsed time and milestone ordinal for already verified intervals in the same episode. It does not grant a new data-processing purpose. Production collection, durability, and delivery require the later tasks below.

The authoritative documents do not specify how a client background event, lost connection, or inactivity proves an episode ended. Product and frontend owners must settle the approved observation and end-of-episode contract before connecting collection. Absence of a pulse alone cannot prove a user ended a session. A renewal or login cannot end an episode. The backend must not credit arbitrary client-provided durations or elapsed offline time.

## Acceptance Scenarios

1. An approved server observer reports overlapping intervals from different devices within the same verified episode. Their union contributes only once.
2. At exactly two hours there is no exceeded threshold. One millisecond later there is one. Duplicate measurements do not advance the highest exceeded ordinal.
3. An adult relogs after the capability is enabled. The backend resumes the same episode and any pending reminder. Actual device evidence shows the reminder.
4. Required observation or delivery evidence is unavailable. The current REQUIRED release gate withholds simulation content.

## Acceptance Evidence

Use Vitest for deterministic arithmetic, PostgreSQL for durable account and episode facts, authenticated HTTP for reminder transport, and an actual WeChat device for visible delivery. Cite each separately.

## 14 / T002 + T004 — bounded observer, episode and display supplement (proposed)

Authority remains V1-C40/C43/C27/C28/X02, Technical §§18.3,27B.1,27B.3,28.6,32.5A; no change to REQUIRED/NOT_APPLICABLE classification. Main already contains deterministic union accounting and 046 persistence (#204); do not reimplement them. This supplement is a planning candidate, not product approval or release.

- UMR-006: Server owns one current episode per Person and stable feature-applicability context. It establishes authenticated official training observations via server-received foreground activity pulses, not client clocks, duration, device/Case/session ID or a token-refresh reset. Reuse 046 union accounting; count only bounded intervals between consecutive accepted observations on a verified current lease generation, with chained nonce acknowledgment before certification, merge concurrent-device overlap. No credit for background, detected offline loss or cross-generation gaps. Undetectable sub-pulse interruption cannot be proven absent from HTTP alone; bounded interpolation and conservative confirmation lag are an explicit Owner/Legal/FE-011 decision, not a default assumption. A pulse is an authenticated observation, not proof of human attention; actual official-client behavior must be proven.
- UMR-007: Distinguish suspension of observed activity from intentional end of continuous-use episode. Refresh/relogin/device change, background, connection loss, a missed pulse and policy/provider temporary HOLD must not alone close it. Current adult/guardian-only, Safety, authorization and feature gates apply before observations or release. Episode termination rule is the bounded product decision in the proposed contract; never invent a legal idle threshold. Exact session-bound active lease proof is required for every REQUIRED content request and replay. END retires every old generation, so another device's fresh ENTER cannot authorize a stale command.
- UMR-008: For each durable strictly exceeded two-hour milestone, maintain separate creation, server transmission attempt, client receipt report and client rendering report. Retries/duplicates do not generate another milestone, ACK cannot acknowledge another Person or an undelivered reminder, no HTTP response is treated as proof of display. Preserve undelivered/unrendered reminders across recovery, episode end and relogin; no deletion by client. Real WeChat evidence is required.
- UMR-009: Only current supported, released official client and actual observer/transport contract can satisfy the REQUIRED capability gate; do not release A4003 simulations on a test adapter, absent policy, missing legal approval, unverified frontend or client flag. Separate recoverable capability hold from permanent denial, preserve #179 guard and no A4004 unlock from timer commands. The current gate may continue to block all real training while pre-release control-plane tests exercise metadata only.

Acceptance: positive/negative matrix and strict operations in [observer-delivery-contract.md](contracts/observer-delivery-contract.md). No push notification system, new AI provider, general activity tracking, or data collection outside the existing A4003 path.
