# Tasks

- [ ] T3001 Register the bounded host paths and coordinate the database migration and API contract surfaces. [REQ:Technical §15.1,Technical §18.1] [VERIFY:change governance verifies exact paths and valid ownership]
- [ ] T3002 Commit and recover a run admission through the normal authenticated message entry. [REQ:A2001,Technical §15.1,Technical §18.1,Technical §27.1] [VERIFY:PostgreSQL-backed normal POST and GET, idempotent retry, concurrent duplicate, rollback, unrelated actor, revoked access, and unchanged existing receipts]
- [ ] T3003 Validate the generated API and verify that admission carries no release or classification evidence. [REQ:Technical §18.3,Technical §27.1] [VERIFY:generated API check, no release body or intent outcome in admission and recovery fixtures, independent review of exact implementation head]
