# A4003 continuous usage tasks

- [ ] T001 [REQ:V1-C43;UMR-001;UMR-002] Implement deterministic accounting of already certified same-episode intervals and strict two-hour milestones. [VERIFY:bun run test --run tests/domain/a4003-continuous-usage.test.ts; overlap, reordering, retries, exact threshold, invalid inputs]
- [ ] T002 [REQ:V1-C40;V1-C43;UMR-003] Freeze authoritative observation and episode boundaries with the client owner and independently admit persistence and HTTP paths. [VERIFY:approved endpoint inventory and exact server-owned identity/state contract]
- [ ] T003 [REQ:V1-C43;UMR-001;UMR-002;UMR-003] Store usage and reminders atomically under Person and server episode with idempotent measurements. [VERIFY:real PostgreSQL relogin, cross-device overlap, RLS, rollback and repeat tests]
- [ ] T004 [REQ:V1-C43;UMR-004;UMR-005] Deliver and verify display using the real WeChat client, and prove REQUIRED release only when supported. [VERIFY:exact-head browser/device trace, server ledger & acknowledgement evidence, safety/compliance negatives]
