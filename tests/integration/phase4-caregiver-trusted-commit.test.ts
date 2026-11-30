import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonicalJson, hashPayload } from '../../packages/domain/src/idempotency.js';

describe('Caregiver trusted commit database boundary', () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });

  beforeAll(async () => { await client.connect(); });
  afterAll(async () => { await client.end(); });

  it('allows only the authenticated verifier and no direct draft or key-ring access', async () => {
    const { rows: [acl] } = await client.query(`
      SELECT session_user AS role,
             has_function_privilege('app.write_caregiver_draft(jsonb)', 'EXECUTE') AS bare_writer,
             has_function_privilege(to_regprocedure('app.commit_caregiver_draft(text,text,bytea)'), 'EXECUTE') AS verifier,
             pg_has_role(session_user, 'xiaoshuyin_migrator', 'MEMBER') AS migrator,
             (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = session_user) AS rls_bypass,
             (SELECT bool_and(relrowsecurity AND relforcerowsecurity AND relowner <> session_user::regrole)
                FROM pg_class WHERE oid IN ('public.plan_versions'::regclass,
                  'public.intervention_instances'::regclass, 'public.plan_version_interventions'::regclass))
                AS protected_relations,
             has_table_privilege('public.intervention_instances', 'INSERT,UPDATE,DELETE') AS selection_dml,
             has_table_privilege('public.plan_versions', 'INSERT,UPDATE,DELETE') AS plan_dml,
             has_table_privilege('public.plan_version_interventions', 'INSERT,UPDATE,DELETE') AS association_dml,
             has_table_privilege(to_regclass('app.caregiver_draft_commit_keys'),
               'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS key_access
    `);
    expect(acl).toEqual({
      role: 'xiaoshuyin_app', bare_writer: false, verifier: true, migrator: false,
      rls_bypass: false, protected_relations: true,
      selection_dml: false, plan_dml: false, association_dml: false, key_access: false,
    });
    const { rows } = await client.query(`
      SELECT proname, pg_get_function_identity_arguments(oid) AS args
      FROM pg_proc
      WHERE pronamespace = 'app'::regnamespace
        AND proname IN ('write_caregiver_draft', 'commit_caregiver_draft')
        AND has_function_privilege(oid, 'EXECUTE')
    `);
    expect(rows).toEqual([{ proname: 'commit_caregiver_draft', args: 'p_key_id text, p_payload text, p_mac bytea' }]);
  });

  it('hashes the original canonical eligibility bytes, including non-ASCII content', async () => {
    const eligibility = {
      allowed: true,
      approvalProvenance: { sourceRefs: ['资格:来源'], effectiveTo: null, effectiveFrom: '2026-11-28T00:00:00Z' },
      blockers: [],
    };
    const payload = canonicalJson({ intent: { eligibilityResult: eligibility } });
    const { rows: [row] } = await client.query(`
      SELECT encode(sha256(convert_to((($1::json)->'intent'->'eligibilityResult')::text, 'UTF8')), 'hex') AS digest
    `, [payload]);
    expect(row.digest).toBe(hashPayload(eligibility));
  });

  it('rejects missing proof without returning any credential details', async () => {
    await expect(client.query('SELECT app.commit_caregiver_draft($1,$2,$3)', [null, null, null]))
      .rejects.toMatchObject({ code: '42501', message: 'CAREGIVER_DRAFT_TRUSTED_COMMIT_REQUIRED' });
  });

  it('rejects expired, altered, cross-domain and cross-transaction proofs without creating draft records', async () => {
    const adminUrl = process.env.TEST_ADMIN_DATABASE_URL!;
    const admin = new pg.Client({ connectionString: adminUrl });
    const keyId = 'caregiver-boundary-' + randomUUID();
    const key = randomBytes(32);
    const protocol = 'xiaoshuyin.phase4.caregiver-draft.commit.v1';

    // Provision an independent credential only in this test database, using
    // the same offline operation and secret isolation as the normal verifier.
    execFileSync(process.execPath, ['db/operations/provision-caregiver-draft-commit-key.mjs', 'install'], {
      env: {
        ...process.env,
        CAREGIVER_DRAFT_COMMIT_PROVISIONING_DATABASE_URL: adminUrl,
        CAREGIVER_DRAFT_COMMIT_KEY_ID: keyId,
        CAREGIVER_DRAFT_COMMIT_KEY: key.toString('hex'),
      },
      stdio: 'ignore',
    });

    await admin.connect();
    try {
      const { rows: [account] } = await admin.query(
        "INSERT INTO accounts (wechat_openid) VALUES ('cg-credential-boundary-' || uuidv7()) RETURNING id,session_epoch",
      );
      const { rows: [person] } = await admin.query(
        'INSERT INTO persons (account_id,created_by_account_id) VALUES ($1,$1) RETURNING id', [account.id],
      );
      const { rows: [family] } = await admin.query(
        'INSERT INTO families (created_by_person_id) VALUES ($1) RETURNING id', [person.id],
      );
      await admin.query('INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)', [family.id, person.id]);
      await admin.query(
        "INSERT INTO person_compliance_profiles (person_id,age_band,minor_mode,verified_source) VALUES ($1,'ADULT',false,'SELF_STATEMENT')",
        [person.id],
      );

      // A legitimate caregiver has a primary Case but the local phase is
      // deliberately earlier than PLANNING. A valid cryptographic control
      // must reach that existing domain denial before any draft can be made.
      const { rows: [kase] } = await admin.query(
        `INSERT INTO cases (family_id,created_by_person_id,status,phase,is_primary,version)
         VALUES ($1,$2,'OPEN','GOALS',true,1) RETURNING id,version`, [family.id, person.id],
      );
      const release = { id: randomUUID(), version: 1, contentHash: '1'.repeat(64) };
      const goal = { id: randomUUID(), version: 1 };
      const command = {
        action: 'CASE_SELECT_INTERVENTION', code: 'fixture-caregiver-step',
        body: { goal, release: { definitionId: release.id, definitionVersion: release.version, contentHash: release.contentHash } },
      };
      const scope = { familyId: family.id, caseId: kase.id, scenePackageVersion: 'v1' };
      const request = { familyId: family.id, caseId: kase.id, expectedCaseVersion: kase.version, command };
      const approvalProvenance = {
        approvalProofRef: 'fixture:approval', artifactIdentity: 'fixture:artifact',
        reviewerIdentityRef: 'fixture:reviewer', staffAssignmentRef: 'fixture:assignment',
        staffAuthorityScopeRef: 'fixture:staff-scope', qualificationRef: 'fixture:qualification',
        qualificationScopeRef: 'fixture:qualification-scope', sourceRefs: ['fixture:来源'],
        approvalScope: 'fixture:approval-scope', reviewedAt: '2025-01-01T00:00:00Z',
        effectiveFrom: '2025-01-01T00:00:00Z', effectiveTo: null,
        publicationStatus: 'PUBLISHED', publishedAt: '2025-01-01T00:00:00Z',
      };
      const eligibilityResult = {
        allowed: true, definitionId: release.id, definitionVersion: release.version,
        definitionContentHash: release.contentHash, sceneId: 'DIGITAL_USE', scenePackageVersion: 'v1',
        approvalProofRef: approvalProvenance.approvalProofRef, approvalArtifactIdentity: approvalProvenance.artifactIdentity,
        approvalProvenance, approvalStatus: 'VALID', professionalAuthorityBlockers: [],
        missingFormulationDependencies: [], missingEvidenceRequirements: [], ageScopeResult: 'MATCH',
        applicableConditionResult: 'MATCH', exclusionHits: [], participationRequirements: [], consentResult: 'ALLOW',
        complianceResult: 'ALLOW', combinationConflicts: [], safetyResult: 'ALLOW', reasonCodes: [], blockers: [],
        evidenceRefs: [], caseRevision: kase.version, formulationVersion: 1, dependencyRevisionRefs: [],
        definitionRef: { ...release, sceneId: 'DIGITAL_USE', interventionCode: command.code },
      };
      const verifier = 'SELECT app.commit_caregiver_draft($1,$2,$3)';
      const invalid = { code: '42501', message: 'CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID' };

      async function withinScope<T>(run: () => Promise<T>): Promise<T> {
        await client.query('BEGIN');
        try {
          await client.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [account.id]);
          await client.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')", [family.id, person.id]);
          return await run();
        } finally {
          await client.query('ROLLBACK');
        }
      }

      async function credential(
        variant: 'current' | 'expired' | 'wrong-domain' | 'wait-expiry' = 'current',
      ): Promise<[string, string, Buffer]> {
        const { rows: [stamp] } = await client.query<{ transaction_id: string; now_at: Date; result_id: string }>(
          'SELECT pg_current_xact_id()::text AS transaction_id, clock_timestamp() AS now_at, uuidv7() AS result_id',
        );
        const now = stamp!.now_at.getTime();
        const lifetime = variant === 'expired' ? -1000 : variant === 'wait-expiry' ? 2000 : 20_000;
        const payload = canonicalJson({
          protocol, operation: command.action, transactionId: stamp!.transaction_id,
          accountId: account.id, personId: person.id, sessionEpoch: account.session_epoch,
          sessionExpiresAt: new Date(now + 60_000).toISOString(),
          familyId: family.id, caseId: kase.id, purpose: 'FAMILY_MANAGEMENT',
          requestCanonical: canonicalJson(request), requestHash: hashPayload(request),
          idempotencyKeyHash: hashPayload('isolated-caregiver-boundary'),
          issuedAt: new Date(now - (variant === 'expired' ? 2000 : 0)).toISOString(),
          expiresAt: new Date(now + lifetime).toISOString(),
          releaseSetBasis: { scope, definitions: [release], eligibilityDigest: hashPayload(eligibilityResult) },
          intent: {
            ...scope, kind: 'SELECT_INTERVENTION', resultId: stamp!.result_id, caseVersion: kase.version,
            goalId: goal.id, goalVersion: goal.version, formulationId: randomUUID(), formulationVersion: 1,
            definitionId: release.id, definitionVersion: release.version, definitionHash: release.contentHash,
            interventionCode: command.code, rationale: 'Isolated caregiver fixture', eligibilityResult, dependencyRefs: [],
          },
        });
        const mac = createHmac('sha256', key)
          .update(variant === 'wrong-domain' ? keyId + ':' + payload : protocol + ':' + keyId + ':' + payload)
          .digest();
        return [keyId, payload, mac];
      }

      await withinScope(async () => {
        await expect(client.query(verifier, await credential('expired'))).rejects.toMatchObject(invalid);
      });
      await withinScope(async () => {
        await expect(client.query(verifier, await credential('wrong-domain'))).rejects.toMatchObject(invalid);
      });
      const changedClaims = [
        ['request scope', (proof: Record<string, any>) => { proof.caseId = randomUUID(); }],
        ['release reference', (proof: Record<string, any>) => { proof.releaseSetBasis.definitions[0].contentHash = '2'.repeat(64); }],
        ['decision provenance', (proof: Record<string, any>) => { proof.intent.eligibilityResult.approvalProvenance.sourceRefs = ['fixture:replacement']; }],
        ['stored result', (proof: Record<string, any>) => { proof.intent.rationale = 'Different caregiver action'; }],
      ] as const;
      for (const [claim, change] of changedClaims) {
        await withinScope(async () => {
          const [id, payload, mac] = await credential();
          const modified = JSON.parse(payload);
          change(modified);
          await expect(client.query(verifier, [id, canonicalJson(modified), mac]), claim)
            .rejects.toMatchObject(invalid);
        });
      }

      const professionalKeyId = 'professional-boundary-' + randomUUID();
      const professionalKey = randomBytes(32);
      execFileSync(process.execPath, ['db/operations/provision-professional-knowledge-commit-key.mjs', 'install'], {
        env: {
          ...process.env,
          PROFESSIONAL_KNOWLEDGE_COMMIT_PROVISIONING_DATABASE_URL: adminUrl,
          PROFESSIONAL_KNOWLEDGE_COMMIT_KEY_ID: professionalKeyId,
          PROFESSIONAL_KNOWLEDGE_COMMIT_KEY: professionalKey.toString('hex'),
        },
        stdio: 'ignore',
      });

      await withinScope(async () => {
        const [, payload] = await credential();
        const mac = createHmac('sha256', professionalKey)
          .update(protocol + ':' + professionalKeyId + ':' + payload).digest();
        await expect(client.query(verifier, [professionalKeyId, payload, mac])).rejects.toMatchObject({
          code: '42501', message: 'CAREGIVER_DRAFT_TRUSTED_COMMIT_REQUIRED',
        });
      });

      const { rows: [assignment] } = await admin.query(
        `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
         VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()-interval '1 minute') RETURNING id`,
        [account.id, person.id],
      );
      const professionalVerifier = 'SELECT app.commit_professional_knowledge($1,$2,$3) AS revision';
      await client.query('BEGIN');
      try {
        await client.query("SELECT app.set_identity_context($1,'PROFESSIONAL_KNOWLEDGE_ADMIN')", [account.id]);
        await client.query('SELECT app.set_professional_review_context($1)', [assignment.id]);
        const { rows: [stamp] } = await client.query(
          'SELECT pg_current_xact_id()::text AS transaction_id, clock_timestamp() AS issued_at',
        );
        const payload = canonicalJson({
          protocol: 'xiaoshuyin.professional-knowledge.commit.v1', operation: 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD',
          transactionId: stamp.transaction_id, issuedAt: new Date(stamp.issued_at).toISOString(),
          accountId: account.id, personId: person.id, assignmentId: assignment.id,
          requestHash: hashPayload('isolated-professional-request'),
          idempotencyKeyHash: hashPayload('isolated-professional-idempotency'),
          authorityClockOffsetMs: 0, target: { versionId: randomUUID(), revision: 1 },
        });
        const sign = (id: string, bytes: Buffer) =>
          createHmac('sha256', bytes).update(id + ':' + payload).digest();
        // A valid professional key reaches the ordinary missing-target outcome.
        await expect(client.query(professionalVerifier, [professionalKeyId, payload, sign(professionalKeyId, professionalKey)]))
          .resolves.toMatchObject({ rows: [{ revision: null }] });
        await expect(client.query(professionalVerifier, [keyId, payload, sign(keyId, key)])).rejects.toMatchObject({
          code: '42501', message: 'PROFESSIONAL_KNOWLEDGE_TRUSTED_COMMIT_REQUIRED',
        });
      } finally {
        await client.query('ROLLBACK');
      }

      const valid = await withinScope(async () => {
        const proof = await credential();
        await expect(client.query(verifier, proof))
          .rejects.toMatchObject({ code: '23514', message: 'CAREGIVER_DRAFT_CASE_NOT_CURRENT' });
        return proof;
      });
      await withinScope(async () => {
        await expect(client.query(verifier, valid)).rejects.toMatchObject(invalid);
      });
      await withinScope(async () => {
        const { rows: [session] } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await admin.query('BEGIN');
        try {
          // Hold the same account row needed by the verifier's current-session read.
          await admin.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [account.id]);
          const proof = await credential('wait-expiry');
          const expiresAt = JSON.parse(proof[1]).expiresAt;
          const outcome = client.query(verifier, proof).then(
            () => ({ accepted: true }),
            (error: unknown) => ({ accepted: false, error }),
          );

          const observationDeadline = performance.now() + 1500;
          let waitingWhileValid = false;
          do {
            const { rows: [status] } = await admin.query<{ blocked: boolean; before_expiry: boolean }>(
              `SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked,
                      clock_timestamp() < $2::timestamptz AS before_expiry`,
              [session!.pid, expiresAt],
            );
            waitingWhileValid = status!.blocked && status!.before_expiry;
            if (!waitingWhileValid) await new Promise(resolve => setTimeout(resolve, 20));
          } while (!waitingWhileValid && performance.now() < observationDeadline);

          expect(waitingWhileValid).toBe(true);
          await admin.query(
            `SELECT pg_sleep(greatest(0, extract(epoch FROM ($1::timestamptz - clock_timestamp()))) + 0.05)`,
            [expiresAt],
          );
          await admin.query('COMMIT');
          expect(await outcome).toMatchObject({ accepted: false, error: invalid });
        } finally {
          await admin.query('ROLLBACK');
        }
      });

      const { rows } = await admin.query(
        `SELECT (SELECT count(*)::int FROM intervention_instances WHERE case_id=$1) AS selections,
                (SELECT count(*)::int FROM plan_versions WHERE case_id=$1) AS plans,
                (SELECT count(*)::int FROM plan_version_interventions WHERE case_id=$1) AS associations,
                (SELECT count(*)::int FROM business_audit_events WHERE actor_account_id=$2) AS audits,
                (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2) AS receipts`,
        [kase.id, account.id],
      );
      expect(rows).toEqual([{ selections: 0, plans: 0, associations: 0, audits: 0, receipts: 0 }]);
    } finally {
      await admin.end();
    }
  });
});
