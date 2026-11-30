# Professional Knowledge trusted commit configuration

Migration 051 needs PostgreSQL 18 with the bundled pgcrypto extension.
The Migrator installs it in a private schema if absent. The verifier accepts an existing
installation in a schema where the ordinary Runtime role cannot create
objects. Check availability in the target environment before rollout.

Generate 32 random bytes through the deployment Secret manager and store
their lowercase hex encoding as `PROFESSIONAL_KNOWLEDGE_COMMIT_KEY`.
Use a unique, non-secret `PROFESSIONAL_KNOWLEDGE_COMMIT_KEY_ID` matching
`[a-zA-Z0-9_-]{1,64}`. Inject both into the existing application service.
Provision the same secret via the offline operation below. Keep it independent
of Session Secret, other features' keys, and other databases' keys. Never inject the privileged
provisioning connection into the application.

From a protected operations environment, inject the two key variables and
`PROFESSIONAL_KNOWLEDGE_COMMIT_PROVISIONING_DATABASE_URL` as environment
secrets. The connection principal must be permitted to set the PostgreSQL
parameter logging controls when not already disabled and switch locally to
`xiaoshuyin_migrator`.
Use an encrypted connection. Verify any database, audit, or proxy telemetry
also suppresses bind values for provisioning and commit commands. Run:

```sh
node db/operations/provision-professional-knowledge-commit-key.mjs install
```

Roll out migration and application in a coordinated window. Between replacing
the database entry points and configuring the application, professional writes
fail closed. A missing or mismatched key cannot authorize a new submission.
Keep databases, replicas and backups containing the restricted key ring
protected. Routine app sessions have no ACL to read or modify it.

To rotate, install a fresh key with a new ID before switching the service.
After all processes have switched, inject the previous key ID and an explicit
UTC timestamp in `PROFESSIONAL_KNOWLEDGE_COMMIT_ACCEPT_UNTIL`, then run the
same command with `retire` instead of `install`. Allow existing transactions
to complete inside the 30-second credential window. Retirement can be moved
earlier but cannot be extended. Provisioning never overwrites a key ID.
Emergency retirement uses an immediate or past cutoff.

The credential authenticates the existing validation workflow within one
physical transaction. The application process and privileged database operators
are trusted. Professional Approval and Qualification still come from their
existing Providers.
