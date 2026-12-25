# 038 U18 · private work package

The four items describe the accepted private scope. Checkboxes are reserved for the repository’s formal completion evidence, not local test results.

- [ ] T3860 [REQ:U18] [REQ:V1-C31] Bind the original Person in the existing issuance transaction and restrict the receipt reader to the exact authenticated self. [VERIFY:tests/db/own-confirmed-return-export.test.ts]
- [ ] T3861 [REQ:U18] [REQ:V1-C31] Find the original receipt after logout without knowing the old ID, with bounded and stable paging. [VERIFY:tests/integration/own-confirmed-return-export.test.ts]
- [ ] T3862 [REQ:U18] [REQ:V1-C31] Distinguish live original bytes from unavailable and unprovable history without extending expiry or changing deletion and staff defaults. [VERIFY:tests/integration/own-confirmed-return-export.test.ts]
- [ ] T3863 [REQ:U18] [REQ:V1-C31] Keep the prior projections intact and add only the opt-in history contract. [VERIFY:scripts/openapi-check.mjs]
