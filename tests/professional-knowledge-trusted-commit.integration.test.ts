import { createHmac } from 'node:crypto';
import pg from 'pg';
import { afterAll, expect, it, vi } from 'vitest';
import { withProfessionalKnowledgeAdminTransaction } from '../apps/server/api/src/db/tx.js';
import { createAdminPool } from './setup/db.js';
import { recordKnowledgeReview } from '../apps/server/api/src/services/professional-knowledge.js';
import { hashProfessionalKnowledgeApprovalBinding } from '../packages/domain/src/professional-knowledge.js';

const runtime = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });

const admin = createAdminPool();
const commitSql = 'SELECT app.commit_professional_knowledge($1,$2,$3) AS revision';

afterAll(async () => {
  await runtime.end();
  await admin.end();
});

it('admits only the verified professional submission entry point for the runtime', async () => {
  const { rows } = await runtime.query(`
    SELECT
      has_function_privilege('app.commit_professional_knowledge(text,text,bytea)', 'EXECUTE') AS trusted,
      has_function_privilege(
        'app.commit_professional_knowledge_review(uuid,integer,text,text,text,text,timestamptz,text,text)',
        'EXECUTE'
      ) AS review_direct,
      has_function_privilege(
        'app.commit_professional_knowledge_release(uuid,integer,timestamptz,jsonb)',
        'EXECUTE'
      ) AS release_direct,
      has_table_privilege('app.professional_knowledge_commit_keys', 'SELECT') AS read_key,
      has_table_privilege('app.professional_knowledge_commit_keys', 'INSERT') AS write_key,
      has_schema_privilege('professional_knowledge_crypto', 'USAGE') AS crypto_schema_usage
  `);
  expect(rows).toEqual([{
    trusted: true, review_direct: false, release_direct: false, read_key: false, write_key: false,
    crypto_schema_usage: false,
  }]);
});

it('rejects a submission with no verified authority credential', async () => {
  await expect(runtime.query(
    'SELECT app.commit_professional_knowledge($1,$2,$3)',
    ['unknown-key', '{}', Buffer.alloc(32)]
  )).rejects.toMatchObject({ code: '42501' });
});

it('binds an authenticated submission to its actor, time, and physical transaction', async () => {
  const actor = await createProfessionalCommitTestActor();
  let earlierSubmission: [string, string, Buffer] | undefined;
  const targetId = crypto.randomUUID();
  const version = await createProfessionalCommitTestVersion();

  await withProfessionalKnowledgeAdminTransaction(runtime, actor, async (tx) => {
    const { rows: [transaction] } = await tx.query(
      'SELECT pg_current_xact_id()::text AS id, clock_timestamp() AS issued_at'
    );
    const payload = {
      protocol: 'xiaoshuyin.professional-knowledge.commit.v1',
      operation: 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD',
      transactionId: transaction.id,
      issuedAt: transaction.issued_at,
      accountId: actor.accountId,
      personId: actor.personId,
      assignmentId: actor.assignmentId,
      idempotencyKeyHash: 'a'.repeat(64),
      requestHash: 'b'.repeat(64),
      authorityClockOffsetMs: 0,
      qualificationValidFrom: '2025-01-01T00:00:00Z',
      qualificationValidTo: null,
      target: { versionId: targetId, revision: 1 },
    };
    earlierSubmission = signTestSubmission(payload);
    // An authenticated request for a missing version is a revision conflict.
    const { rows } = await tx.query(commitSql, earlierSubmission);
    expect(rows).toEqual([{ revision: null }]);

    for (const submission of [
      signTestSubmission({ ...payload, personId: crypto.randomUUID() }),
      signTestSubmission({
        ...payload,
        target: {
          ...version,
          scope: { ...version.scope, applicability: ['different-semantics'] },
        },
      }),
      signTestSubmission({
        ...payload,
        issuedAt: new Date(transaction.issued_at.getTime() - 31_000),
      }),
      signTestSubmission({
        ...payload,
        qualificationValidTo: transaction.issued_at,
        target: version,
      }),
      [earlierSubmission[0], JSON.stringify({ ...payload, requestHash: 'c'.repeat(64) }), earlierSubmission[2]],
    ]) {
      await tx.query('SAVEPOINT rejected_submission');
      await expect(tx.query(commitSql, submission)).rejects.toMatchObject({ code: '42501' });
      await tx.query('ROLLBACK TO SAVEPOINT rejected_submission');
      await tx.query('RELEASE SAVEPOINT rejected_submission');
    }
  });

  await expect(withProfessionalKnowledgeAdminTransaction(runtime, actor, (tx) =>
    tx.query(commitSql, earlierSubmission!)
  )).rejects.toMatchObject({ code: '42501' });
  const { rows } = await admin.query(
    'SELECT count(*)::integer AS events FROM business_audit_events WHERE resource_id = ANY($1::uuid[])',
    [[targetId, version.versionId]]
  );
  expect(rows).toEqual([{ events: 0 }]);
});

it.each(['before issuance', 'after issuance'] as const)(
  'rejects a qualification that expires %s before a review commits',
  async (phase) => {
    const reviewer = await createProfessionalCommitTestActor();
    const version = await createProfessionalCommitTestVersion();
    await expect(withProfessionalKnowledgeAdminTransaction(runtime, reviewer, async (tx) => {
      const { rows: [clock] } = await tx.query<{ id: string; issued_at: Date }>(
        'SELECT pg_current_xact_id()::text AS id, clock_timestamp() AS issued_at'
      );
      const issuedAt = clock!.issued_at;
      const expiry = phase === 'before issuance' ? issuedAt : new Date(issuedAt.getTime() + 40);
      const command = {
        protocol: 'xiaoshuyin.professional-knowledge.commit.v1',
        operation: 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD',
        transactionId: clock!.id, issuedAt, ...reviewer,
        idempotencyKeyHash: 'a'.repeat(64), requestHash: 'b'.repeat(64),
        authorityTime: new Date(issuedAt.getTime() - 1_000),
        authorityClockOffsetMs: 0,
        qualificationValidFrom: '2025-01-01T00:00:00Z',
        qualificationValidTo: expiry,
        target: version,
        evidence: {
          reviewerIdentity: 'test-reviewer', qualificationRef: 'test-qualification',
          reviewOutcome: 'REVIEWED', reviewedAt: new Date(issuedAt.getTime() - 1_000),
          nextReviewState: 'CURRENT', nextValidityState: 'VALID',
        },
      };
      if (phase === 'after issuance') await tx.query('SELECT pg_sleep_until($1)', [expiry]);
      await tx.query(commitSql, signTestSubmission(command));
    })).rejects.toMatchObject({
      code: '42501', message: 'PROFESSIONAL_KNOWLEDGE_COMMIT_QUALIFICATION_INVALID',
    });
    const { rows } = await admin.query(
      `SELECT revision, review_state,
         (SELECT count(*)::integer FROM business_audit_events WHERE resource_id = $1) AS audit_events,
         (SELECT count(*)::integer FROM professional_knowledge_review_evidence WHERE knowledge_version_id = $1) AS evidence
       FROM professional_knowledge_versions WHERE id = $1`, [version.versionId]
    );
    expect(rows).toEqual([{ revision: 1, review_state: 'PENDING', audit_events: 0, evidence: 0 }]);
  }
);

it('preserves the candidate and audit ledger when the application secret is missing', async () => {
  const actor = await createProfessionalCommitTestActor();
  const version = await createProfessionalCommitTestVersion();
  vi.stubEnv('PROFESSIONAL_KNOWLEDGE_COMMIT_KEY', '');
  try {
    await expect(recordKnowledgeReview({
      ...actor, pool: runtime, idempotencyKey: crypto.randomUUID(),
      versionId: version.versionId, expectedRevision: version.revision,
      reviewerIdentity: 'test-reviewer', qualificationRef: 'test-qualification',
      outcome: 'REVIEWED',
      qualificationProvider: {
        async resolve(input) {
          return { ...input, status: 'RESOLVED', validFrom: '2025-01-01T00:00:00Z', validTo: null };
        },
      },
    })).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  } finally {
    vi.unstubAllEnvs();
  }
  const { rows } = await admin.query(
    `SELECT revision, review_state,
       (SELECT count(*)::integer FROM business_audit_events WHERE resource_id = $1) AS events,
       (SELECT count(*)::integer FROM professional_knowledge_review_evidence WHERE knowledge_version_id = $1) AS evidence
     FROM professional_knowledge_versions WHERE id = $1`,
    [version.versionId]
  );
  expect(rows).toEqual([{ revision: version.revision, review_state: 'PENDING', events: 0, evidence: 0 }]);
});

async function createProfessionalCommitTestVersion() {
  const author = await createProfessionalCommitTestActor();
  const knowledgeKey = `trusted-commit-${crypto.randomUUID()}`;
  const { rows: [{ id: knowledgeId }] } = await admin.query(
    'INSERT INTO professional_knowledge_items (knowledge_key, created_by_account_id, created_by_person_id) VALUES ($1,$2,$3) RETURNING id',
    [knowledgeKey, author.accountId, author.personId]
  );
  const snapshot = {
    knowledgeId, knowledgeKey, semanticVersion: '1.0.0',
    contentHash: 'a'.repeat(64), sourceSetHash: 'b'.repeat(64),
    scope: {
      product: 'V1', sceneCode: 'DIGITAL_USE', scenePackageVersion: 'test-scene',
      stages: ['ASSESSMENT'], ageBands: ['MINOR_14_17'],
      applicability: [], exclusions: [], riskLevels: ['LOW'], locale: 'zh-CN',
    } as const,
  };
  const { rows: [{ id: versionId, revision }] } = await admin.query(
    `INSERT INTO professional_knowledge_versions
       (knowledge_id, semantic_version, lifecycle_status, review_state, validity_state,
        content, content_hash, source_set_hash, scope_metadata, locale, created_by_account_id, created_by_person_id)
     VALUES ($1,$2,'CANDIDATE','PENDING','UNKNOWN','{}',$3,$4,$5,'zh-CN',$6,$7) RETURNING id, revision`,
    [knowledgeId, snapshot.semanticVersion, snapshot.contentHash, snapshot.sourceSetHash,
      snapshot.scope, author.accountId, author.personId]
  );
  return { ...snapshot, versionId, revision, semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(snapshot) };
}

async function createProfessionalCommitTestActor() {
  const { rows: [{ id: accountId }] } = await admin.query(
    'INSERT INTO accounts (wechat_openid) VALUES ($1) RETURNING id',
    [`s17-trusted-${crypto.randomUUID()}`]
  );
  const { rows: [{ id: personId }] } = await admin.query(
    'INSERT INTO persons (account_id, created_by_account_id) VALUES ($1, $1) RETURNING id',
    [accountId]
  );
  const { rows: [{ id: assignmentId }] } = await admin.query(
    `INSERT INTO staff_assignments (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
     VALUES ($1, $2, 'PROFESSIONAL_REVIEW', 'GLOBAL', $1, clock_timestamp() - interval '1 minute') RETURNING id`,
    [accountId, personId]
  );
  return { accountId, personId, assignmentId };
}

function signTestSubmission(command: object): [string, string, Buffer] {
  const payload = JSON.stringify(command);
  const keyId = process.env['PROFESSIONAL_KNOWLEDGE_COMMIT_KEY_ID']!;
  const secret = Buffer.from(process.env['PROFESSIONAL_KNOWLEDGE_COMMIT_KEY']!, 'hex');
  return [keyId, payload, createHmac('sha256', secret).update(`${keyId}:${payload}`).digest()];
}
