# Compliance policy release bundles

Store one JSON file per reviewed policy publication in this directory. Use a new filename for each feature revision and policy version. The deployment operator runs the CLI from the trusted, reviewed release checkout after `bun run db:migrate`.

```sh
node scripts/provision-compliance-policy.mjs <bundle-name>
```

Pass the filename stem. Inject `MIGRATION_DATABASE_URL` through the deployment secret mechanism for the migrator role. The CLI resolves the bundle from the checkout's committed HEAD. Release review must confirm the decision basis, evidence reference and policy rules against the approved feature contract. The CLI validates their shape and binds the payload to the reviewed Git artifact. The deployment process is responsible for selecting the trusted release commit.

Use the field layout demonstrated in `tests/fixtures/compliance-policy/c1-fixture.json`. Set the source field to `git:scripts/compliance-policy-bundles/<bundle-name>.json`. The persisted source appends the SHA-256 of the canonical bundle. The fixture remains outside this release bundle directory. Add production policy values through the normal release review process with real evidence.

Set `expectedPreviousVersion` to the expected open policy version for this feature and contract revision, or `null` for the first open publication. Use a positive integer policy version and a UTC timestamp with milliseconds for `effectiveFrom`. A future start schedules the policy under the existing half-open effective intervals. Runtime switches at that time.

`PROVISIONED` reports a committed publication with verified values and lifecycle links. `ALREADY_PROVISIONED` reports an exact replay with the original policy ID and approval time, including for a subsequently superseded version. A nonzero exit blocks the deployment step. Keep the success output with release evidence. The authoritative publication history remains in `compliance_feature_policies`.
