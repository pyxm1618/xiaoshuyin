# Tasks

- [ ] T50101 [REQ:C1-01,C1-02] Load the release artifact and call the existing publication function for new versions. [VERIFY:CLI integration proves first publish, exact replay, stale CAS and conflicting version rejection]
- [ ] T50102 [REQ:C1-03,C1-04] Verify read-back in the write transaction and prove runtime consumption under the app role. [VERIFY:clean DB CLI integration proves lookup, supersession, runtime write denial and read-back rollback]
