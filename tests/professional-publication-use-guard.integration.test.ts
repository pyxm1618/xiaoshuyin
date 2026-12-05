import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createStaffAuthorityCommands } from '../apps/server/api/src/staff-authority/commands.js';
import { buildApp } from '../apps/server/api/src/app.js';
import { withProfessionalKnowledgeAdminTransaction, withRlsTransaction } from '../apps/server/api/src/db/tx.js';
import {
  createKnowledgeCandidate,
  editKnowledgeCandidate,
  createKnowledgeSuccessor,
  propagateKnowledgeDependencyImpact,
  retireKnowledgeVersion,
  recordKnowledgeReview,
  releaseKnowledgeVersion,
  withInternalPublicationUse,
} from '../apps/server/api/src/services/professional-knowledge.js';
import { insertAuditEvent } from '../packages/domain/src/repository.js';
import { getProfessionalKnowledgeVersion } from '../packages/domain/src/professional-knowledge-repository.js';
import {
  hashProfessionalKnowledgeApprovalBinding,
  matchesCurrentProfessionalApprovalProof,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  type ProfessionalApprovalProof,
} from '../packages/domain/src/professional-knowledge.js';
import { createAdminPool } from './setup/db.js';
import { createSafetyFixture } from './setup/safety.js';

const admin = createAdminPool();
let app: Awaited<ReturnType<typeof buildApp>>;
let fixture: ReturnType<typeof createSafetyFixture>;
let family: { accountId: string; personId: string; familyId: string };
let caseId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  fixture = createSafetyFixture({ app, admin, prefix: 'S17IPU_' + crypto.randomUUID(), displayLabel: 'S17IPU' });
  const owner = await fixture.login('owner');
  family = { accountId: owner.accountId, personId: owner.personId, familyId: await fixture.createFamily(owner, 'family') };
  caseId = (await fixture.createCase(owner, 'case')).id;
});

afterAll(async () => {
  await fixture?.close();
  await app?.close();
  await admin.end();
});

async function staff(label: string) {
  const actor = await fixture.login(label + crypto.randomUUID());
  const { accountId, personId } = actor;
  const { rows: [assignment] } = await admin.query<{ id: string }>(
    `INSERT INTO staff_assignments (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
     VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp() - interval '1 minute') RETURNING id`,
    [accountId, personId],
  );
  return { ...actor, assignmentId: assignment!.id };
}

type Reviewer = Awaited<ReturnType<typeof staff>>;

async function preparePublication(options: {
  reviewer?: Reviewer;
  predecessor?: { versionId: string; revision: number; knowledgeId: string };
  editBeforeReview?: boolean;
  inspectCandidate?: (versionId: string, revision: number) => Promise<void>;
  approvalWindowMs?: number;
  bindContentPackage?: boolean;
} = {}) {
  const author = await staff('author');
  const reviewer = options.reviewer ?? await staff('reviewer');
  const content = { body: 'Isolated publication-use mechanism fixture' };
  const sources = [{
    sourceRef: 'fixture:' + crypto.randomUUID(), sourceVersion: '1', sourceHash: 'a'.repeat(64),
    locator: null, metadata: {},
  }];
  const scope = {
    product: 'V1' as const, sceneCode: 'DIGITAL_USE', scenePackageVersion: 'ipu-fixture',
    stages: ['ASSESSMENT' as const], ageBands: ['ADULT' as const], locale: 'zh-CN',
  };
  const professionalContentPackageRef = options.bindContentPackage
    ? { packageId: 'ipu-content', packageVersion: '1.0.0', contentHash: hashProfessionalKnowledgeContent(content) }
    : null;
  const candidate = {
    knowledgeKey: 'ipu-' + crypto.randomUUID(), semanticVersion: options.predecessor ? '2.0.0' : '1.0.0', content, sources,
    contentHash: hashProfessionalKnowledgeContent(content), sourceSetHash: hashProfessionalKnowledgeSourceSet(sources),
    scope: {
      ...scope, applicability: [], exclusions: [], riskLevels: ['LOW' as const], professionalContentPackageRef,
    },
  };
  const createInput = { pool: fixture.pool, ...author, idempotencyKey: crypto.randomUUID(), candidate };
  const predecessor = options.predecessor;
  const created = predecessor
    ? { ...await createKnowledgeSuccessor({
      ...createInput, knowledgeId: predecessor.knowledgeId, predecessorVersionId: predecessor.versionId,
      expectedPredecessorRevision: predecessor.revision,
    }), knowledgeId: predecessor.knowledgeId }
    : await createKnowledgeCandidate(createInput);
  await options.inspectCandidate?.(created.versionId, created.revision);
  const reviewTarget = options.editBeforeReview ? await editKnowledgeCandidate({
    pool: fixture.pool, ...author, idempotencyKey: crypto.randomUUID(),
    versionId: created.versionId, expectedRevision: created.revision, ...candidate,
  }) : created;
  if (options.editBeforeReview) await options.inspectCandidate?.(created.versionId, reviewTarget.revision);
  const now = Date.now();
  const qualification = {
    status: 'RESOLVED' as const, qualificationRef: 'ipu-fixture', reviewerIdentity: 'ipu-fixture-reviewer',
    reviewerAccountId: reviewer.accountId, reviewerPersonId: reviewer.personId, scope,
    validFrom: new Date(now - 60_000).toISOString(), validTo: new Date(now + 300_000).toISOString(),
  };
  const qualificationProvider = { async resolve() { return qualification; } };
  await recordKnowledgeReview({
    pool: fixture.pool, ...reviewer, idempotencyKey: crypto.randomUUID(), versionId: created.versionId,
    expectedRevision: reviewTarget.revision, outcome: 'REVIEWED', qualificationProvider,
    reviewerIdentity: qualification.reviewerIdentity, qualificationRef: qualification.qualificationRef,
  });
  const version = await withProfessionalKnowledgeAdminTransaction(fixture.pool, reviewer,
    (tx) => getProfessionalKnowledgeVersion(tx, created.versionId));
  expect(version).not.toBeNull();

  const proof: ProfessionalApprovalProof = {
    proofId: 'ipu-proof-' + crypto.randomUUID(), knowledgeId: created.knowledgeId,
    semanticVersion: candidate.semanticVersion, contentHash: candidate.contentHash, sourceSetHash: candidate.sourceSetHash,
    semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version!), sourceRefs: sources.map(({ sourceRef }) => sourceRef),
    scope, professionalContentPackageRef, reviewerIdentity: qualification.reviewerIdentity, reviewerAccountId: reviewer.accountId,
    reviewerPersonId: reviewer.personId, staffAssignmentRef: reviewer.assignmentId, staffCapability: 'PROFESSIONAL_REVIEW',
    qualificationRef: qualification.qualificationRef, qualificationScope: scope,
    approvalStatus: 'APPROVED', publicationStatus: 'EFFECTIVE',
    reviewedAt: new Date(now - 1000).toISOString(), effectiveFrom: new Date(now - 1000).toISOString(),
    effectiveTo: new Date(now + (options.approvalWindowMs ?? 300_000)).toISOString(),
  };
  expect(matchesCurrentProfessionalApprovalProof(version!, proof, new Date())).toBe(true);
  const releaseKey = crypto.randomUUID();
  const release = () => releaseKnowledgeVersion({
    pool: fixture.pool, ...reviewer, idempotencyKey: releaseKey, versionId: created.versionId,
    expectedRevision: version!.revision, approvalProofId: proof.proofId, qualificationProvider,
    approvalProvider: {
      async resolve() { return { status: 'RESOLVED', proof }; },
      async revalidate() { return { status: 'RESOLVED', proof }; },
    },
    sceneBindingResolver(scenePackageVersion) {
      return { status: 'RESOLVED', sceneCode: scope.sceneCode, scenePackageVersion, refs: [{
        knowledgeId: proof.knowledgeId, semanticVersion: proof.semanticVersion,
        contentHash: proof.contentHash, sourceSetHash: proof.sourceSetHash,
      }] };
    },
  });
  return { reviewer, release, proof, qualificationProvider, candidateVersionId: created.versionId, candidateRevision: version!.revision };
}

async function publish(reviewer?: Reviewer) {
  const prepared = await preparePublication(reviewer ? { reviewer } : {});
  const release = await prepared.release();
  expect(release.lifecycleStatus).toBe('PUBLISHED');
  return { ...prepared, release };
}

it('protects a normal trusted publication in an authenticated family RC transaction', async () => {
  const { release, proof } = await publish();
  await withRlsTransaction(fixture.pool, { ...family, purpose: 'FAMILY_MANAGEMENT' }, async (tx) => {
    const query = vi.spyOn(tx, 'query');
    try {
      const result = await withInternalPublicationUse(tx, {
        ...family, caseId, purpose: 'FAMILY_MANAGEMENT',
        versionId: release.versionId, revision: release.revision, proof,
      }, async (protectedTx) => {
        expect(protectedTx).toBe(tx);
        const { rows } = await protectedTx.query('SELECT current_user AS role');
        return rows[0].role;
      });
      expect(result).toBe('xiaoshuyin_app');
      const calls = query.mock.calls.map(([sql]) => String(sql));
      const lock = calls.findIndex((sql) => sql.includes('app.lock_professional_publication_use'));
      const validate = calls.findIndex((sql) => sql.includes('app.validate_professional_publication_use'));
      expect(lock).toBeGreaterThanOrEqual(0);
      expect(validate).toBe(lock + 1);
    } finally {
      query.mockRestore();
    }
  });
});

function witness(
  { release, proof }: Awaited<ReturnType<typeof publish>>,
  purpose: 'FAMILY_MANAGEMENT' | 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION' = 'FAMILY_MANAGEMENT',
  scope = { ...family, caseId },
) {
  return { ...scope, purpose, versionId: release.versionId, revision: release.revision, proof };
}

type Witness = ReturnType<typeof witness>;

function use<T>(binding: Witness, callback: (tx: pg.PoolClient) => Promise<T>, rr = false) {
  return withRlsTransaction(fixture.pool, {
    ...binding, ...(rr ? { isolationLevel: 'REPEATABLE READ' as const } : {}),
  }, (tx) => withInternalPublicationUse(tx, binding, callback));
}

async function observeBlockedBy(pid: number, expected: 'advisory' | 'transactionid') {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const { rows: [status] } = await admin.query<{ waiting: boolean }>(
      `SELECT EXISTS (
        SELECT 1 FROM pg_locks
        WHERE NOT granted AND locktype = $2 AND $1 = ANY(pg_blocking_pids(pid))
      ) AS waiting`, [pid, expected],
    );
    if (status?.waiting) return;
    await delay(10);
  }
  throw new Error(`Did not observe ${expected} wait on protected PID ${pid}`);
}

async function readerFirst(
  binding: Witness, mutation: () => Promise<unknown>, lock: 'advisory' | 'transactionid',
) {
  const ready = Promise.withResolvers<number>();
  const finish = Promise.withResolvers<void>();
  const reader = use(binding, async (tx) => {
    const { rows: [backend] } = await tx.query('SELECT pg_backend_pid() AS pid');
    ready.resolve(backend.pid);
    await finish.promise;
  });
  const outcome = reader.catch((error: unknown) => { ready.reject(error); throw error; });
  void outcome.catch(() => {});
  let writer: Promise<unknown> | undefined;
  try {
    const pid = await ready.promise;
    writer = mutation();
    void writer.catch(() => {});
    await Promise.race([
      observeBlockedBy(pid, lock),
      writer.then(() => { throw new Error('Mutation completed before the protected transaction ended'); }),
    ]);
  } finally {
    finish.resolve();
    await Promise.all([outcome, writer]);
  }
}

it('fails closed for RR and mismatched exact proof, scope, actor, Case, and version', async () => {
  const publication = await publish();
  const binding = witness(publication);
  const callback = vi.fn(async () => 'used');
  const { proof } = binding;
  await expect(use(binding, callback, true)).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
  for (const mismatch of [
    { ...binding, caseId: crypto.randomUUID() },
    { ...binding, revision: binding.revision + 1 },
    { ...binding, versionId: crypto.randomUUID() },
    { ...binding, proof: { ...proof, proofId: 'wrong-proof' } },
    { ...binding, proof: { ...proof, effectiveTo: null } },
    { ...binding, proof: { ...proof, contentHash: 'b'.repeat(64) } },
    { ...binding, proof: { ...proof, sourceSetHash: 'b'.repeat(64) } },
    { ...binding, proof: { ...proof, semanticBindingHash: 'b'.repeat(64) } },
    { ...binding, proof: { ...proof, reviewerAccountId: family.accountId } },
    { ...binding, proof: { ...proof, staffAssignmentRef: crypto.randomUUID() } },
    { ...binding, proof: { ...proof, scope: { ...proof.scope, scenePackageVersion: 'other' } } },
  ]) {
    await expect(use(mismatch, callback)).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
  }
  await expect(withRlsTransaction(fixture.pool, binding, (tx) => withInternalPublicationUse(tx, {
    ...binding, accountId: publication.reviewer.accountId,
  }, callback))).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
  expect(callback).not.toHaveBeenCalled();
  await expect(use(witness(publication, 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION'), callback))
    .resolves.toBe('used');
});

it.each(['retirement', 'dependency withdrawal', 'dependency correction', 'successor reservation', 'successor release'] as const)(
  'serializes %s at the publication row and denies the original witness after commit',
  async (kind) => {
    const publication = await publish();
    const { release, proof } = publication;
    const operator = await staff('different-writer');
    const command = {
      pool: fixture.pool, ...operator, idempotencyKey: crypto.randomUUID(),
      versionId: release.versionId, expectedRevision: release.revision,
    };
    let mutation: () => Promise<unknown>;
    let binding = witness(publication);
    if (kind === 'retirement') {
      mutation = () => retireKnowledgeVersion(command);
    } else if (kind === 'dependency withdrawal' || kind === 'dependency correction') {
      mutation = () => propagateKnowledgeDependencyImpact({
        ...command, impact: kind === 'dependency withdrawal' ? 'SOURCE_WITHDRAWAL' : 'SOURCE_CORRECTION',
        exactDependent: true,
      });
    } else if (kind === 'successor reservation') {
      mutation = () => preparePublication({ predecessor: { ...release, knowledgeId: proof.knowledgeId } });
    } else {
      const successor = await preparePublication({ predecessor: { ...release, knowledgeId: proof.knowledgeId } });
      const { rows: [predecessor] } = await admin.query<{ revision: number }>(
        'SELECT revision FROM professional_knowledge_versions WHERE id=$1', [release.versionId],
      );
      binding = { ...binding, revision: predecessor!.revision };
      mutation = successor.release;
    }
    await readerFirst(binding, mutation, 'transactionid');
    if (kind !== 'successor reservation') {
      const beforeReplay = await observePublication(release.versionId);
      await mutation();
      expect(await observePublication(release.versionId)).toEqual(beforeReplay);
    }
    const callback = vi.fn(async () => {});
    await expect(use(binding, callback)).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
    expect(callback).not.toHaveBeenCalled();
  },
);

it.each(['direct reviewer revoke', 'Staff control revoke', 'reviewer disable', 'actor disable'] as const)(
  'serializes %s on the real AUTH_ACCOUNT lock',
  async (kind) => {
    const publication = await publish();
    const { reviewer } = publication;
    const owner = await fixture.login('owner-for-' + kind);
    const scope = {
      accountId: owner.accountId, personId: owner.personId,
      familyId: await fixture.createFamily(owner, 'family'),
      caseId: (await fixture.createCase(owner, 'case')).id,
    };
    const binding = witness(publication, 'FAMILY_MANAGEMENT', scope);
    const operator = await fixture.login('staff-control-operator-' + crypto.randomUUID());
    await admin.query(`INSERT INTO staff_assignments
      (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
      VALUES ($1,$2,'SERVICE_CONTROL','GLOBAL',$1,clock_timestamp() - interval '1 minute')`,
      [operator.accountId, operator.personId]);
    const commands = createStaffAuthorityCommands(fixture.pool, process.env['SESSION_SECRET']!);
    if (kind === 'Staff control revoke') {
      const revoke = () => commands.revoke(operator.token, 'g1-revoke-' + reviewer.assignmentId, {
        assignmentId: reviewer.assignmentId,
      });
      await readerFirst(binding, revoke, 'advisory');
      expect((await admin.query(`SELECT count(*)::int AS count FROM business_audit_events
        WHERE resource_id=$1 AND event_type='STAFF_AUTHORITY_REVOKED'`, [reviewer.assignmentId])).rows)
        .toEqual([{ count: 1 }]);
      await expect(use(binding, async () => { throw new Error('callback ran'); }))
        .rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
      return;
    }
    const mutation = () => kind === 'direct reviewer revoke'
      ? admin.query('UPDATE staff_assignments SET revoked_at=clock_timestamp(), revoked_by_account_id=$2 WHERE id=$1',
        [reviewer.assignmentId, reviewer.accountId])
      : admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1",
        [kind === 'actor disable' ? owner.accountId : reviewer.accountId]);
    await readerFirst(binding, mutation, 'advisory');
    const callback = vi.fn(async () => {});
    await expect(use(binding, callback)).rejects.toBeDefined();
    expect(callback).not.toHaveBeenCalled();
  },
);

it('rejects with 55P03 for the actor, version and reviewer conflicts without waiting', async () => {
  const publication = await publish();
  const binding = witness(publication);
  const callback = vi.fn(async () => {});
  const blocker = await admin.connect();
  try {
    for (const resource of ['actor', 'version', 'reviewer']) {
      await blocker.query('BEGIN');
      try {
        if (resource === 'version') {
          await blocker.query('SELECT id FROM professional_knowledge_versions WHERE id=$1 FOR UPDATE', [binding.versionId]);
        } else {
          await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
            'AUTH_ACCOUNT:' + (resource === 'actor' ? binding.accountId : publication.reviewer.accountId),
          ]);
        }
        await expect(withRlsTransaction(fixture.pool, binding, async (tx) => {
          await tx.query("SET LOCAL statement_timeout = '10s'");
          await tx.query("SET LOCAL lock_timeout = '750ms'");
          return withInternalPublicationUse(tx, binding, callback);
        })).rejects.toMatchObject({
          code: '55P03',
          message: resource === 'version'
            ? 'could not obtain lock on row in relation "professional_knowledge_versions"'
            : `Professional publication ${resource} lock unavailable`,
        });
      } finally {
        await blocker.query('ROLLBACK');
      }
    }
    expect(callback).not.toHaveBeenCalled();
    await expect(use(binding, callback)).resolves.toBeUndefined();
    expect(callback).toHaveBeenCalledTimes(1);
  } finally {
    blocker.release();
  }
});

it('breaks the three-session actor, version, reviewer wait chain at SHARE NOWAIT', async () => {
  const publication = await publish();
  const binding = witness(publication);
  const writer = await admin.connect();
  const third = await admin.connect();
  const callback = vi.fn(async () => {});
  const actorLock = 'AUTH_ACCOUNT:' + binding.accountId;
  const reviewerLock = 'AUTH_ACCOUNT:' + publication.reviewer.accountId;
  const lock = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';
  let writerWaiting: Promise<unknown> | undefined;
  let thirdWaiting: Promise<unknown> | undefined;
  try {
    await third.query('BEGIN');
    const { rows: [thirdBackend] } = await third.query('SELECT pg_backend_pid() AS pid');
    await third.query(lock, [reviewerLock]);
    await writer.query('BEGIN');
    await writer.query('SELECT id FROM professional_knowledge_versions WHERE id=$1 FOR UPDATE', [binding.versionId]);
    writerWaiting = writer.query(lock, [reviewerLock]);
    void writerWaiting.catch(() => {});
    await observeBlockedBy(thirdBackend.pid, 'advisory');

    await expect(withRlsTransaction(fixture.pool, binding, async (tx) => {
      const { rows: [readerBackend] } = await tx.query('SELECT pg_backend_pid() AS pid');
      // Model an already established actor owner lock at helper entry.
      await tx.query(lock, [actorLock]);
      thirdWaiting = third.query(lock, [actorLock]);
      void thirdWaiting.catch(() => {});
      await observeBlockedBy(readerBackend.pid, 'advisory');

      await tx.query("SET LOCAL statement_timeout = '10s'");
      await tx.query("SET LOCAL lock_timeout = '750ms'");
      return withInternalPublicationUse(tx, binding, callback);
    })).rejects.toMatchObject({
      code: '55P03', message: 'could not obtain lock on row in relation "professional_knowledge_versions"',
    });
    expect(callback).not.toHaveBeenCalled();
    await thirdWaiting;
  } finally {
    await third.query('ROLLBACK');
    await writerWaiting;
    await writer.query('ROLLBACK');
    third.release();
    writer.release();
  }
  await expect(use(binding, callback)).resolves.toBeUndefined();
});

it('observes a committed revoke at the lock statement boundary before running the callback', async () => {
  const publication = await publish();
  const binding = witness(publication);
  const callback = vi.fn(async () => {});
  await expect(withRlsTransaction(fixture.pool, binding, async (tx) => {
    const original = tx.query.bind(tx);
    const query = vi.spyOn(tx, 'query').mockImplementation((async (sql: string, values: unknown[]) => {
      if (sql.includes('app.lock_professional_publication_use')) {
        await admin.query('UPDATE staff_assignments SET revoked_at=clock_timestamp(), revoked_by_account_id=$2 WHERE id=$1',
          [publication.reviewer.assignmentId, publication.reviewer.accountId]);
      }
      return original(sql, values);
    }) as typeof tx.query);
    try {
      return await withInternalPublicationUse(tx, binding, callback);
    } finally {
      query.mockRestore();
    }
  })).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
  expect(callback).not.toHaveBeenCalled();
});

it.each(['expiry', 'callback error', 'SQL error', 'backend termination'] as const)(
  'rolls back prior same-transaction writes on %s',
  async (failure) => {
    const publication = await publish();
    const binding = witness(publication);
    const observeCase = async () => (await admin.query(
      `SELECT updated_at, (SELECT count(*)::int FROM business_audit_events
         WHERE resource_id=$1 AND metadata->>'fixture'=$2) AS audits FROM cases WHERE id=$1`,
      [caseId, publication.proof.proofId],
    )).rows;
    const before = await observeCase();
    let expiry: Date | undefined;
    if (failure === 'expiry') {
      const { rows: [assignment] } = await admin.query<{ valid_until: Date }>(
        "UPDATE staff_assignments SET valid_until=clock_timestamp()+interval '3 seconds' WHERE id=$1 RETURNING valid_until",
        [publication.reviewer.assignmentId],
      );
      expiry = assignment!.valid_until;
    }
    let auditInserted = false;
    const callback = vi.fn(async (tx: pg.PoolClient) => {
      const update = await tx.query("UPDATE cases SET updated_at=clock_timestamp() + interval '1 day' WHERE id=$1", [caseId]);
      expect(update.rowCount).toBe(1);
      await insertAuditEvent(tx, family.familyId, family.accountId, 'CASE_CREATED', 'CASE', caseId, {
        fixture: publication.proof.proofId,
      });
      auditInserted = true;
      if (failure === 'expiry') await tx.query('SELECT pg_sleep_until($1::timestamptz)', [expiry]);
      if (failure === 'callback error') throw new Error('Injected local failure');
      if (failure === 'SQL error') await tx.query('SELECT 1/0');
      if (failure === 'backend termination') {
        const { rows: [backend] } = await tx.query('SELECT pg_backend_pid() AS pid');
        await admin.query('SELECT pg_terminate_backend($1, 1000)', [backend.pid]);
        await tx.query('SELECT 1');
      }
      return 'must not escape';
    });
    const result = withRlsTransaction(fixture.pool, binding, async (tx) => {
      await tx.query('SELECT id FROM cases WHERE id=$1 FOR UPDATE', [caseId]);
      return withInternalPublicationUse(tx, binding, callback);
    });
    if (failure === 'expiry') await expect(result).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_EXPIRED');
    else await expect(result).rejects.toBeDefined();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(auditInserted).toBe(true);
    expect(await observeCase()).toEqual(before);
    if (failure === 'expiry') {
      const reuse = vi.fn(async () => 'replayed');
      await expect(use(binding, reuse)).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
      expect(reuse).not.toHaveBeenCalled();
    } else {
      await expect(use(binding, async () => 'new attempt')).resolves.toBe('new attempt');
    }
  },
);

it('keeps FORCE RLS, guard-only execution, and family write and Staff boundaries', async () => {
  const publication = await publish();
  const binding = witness(publication);
  const { rows: [permissions] } = await admin.query(`
    SELECT
      (SELECT bool_and(c.relrowsecurity AND c.relforcerowsecurity)
       FROM pg_class c WHERE c.oid IN ('professional_knowledge_versions'::regclass,
         'professional_knowledge_approval_evidence'::regclass, 'staff_assignments'::regclass)) AS force_rls,
      NOT has_table_privilege('xiaoshuyin_app', 'professional_knowledge_versions', 'UPDATE') AS no_table_update,
      (SELECT array_agg(attname::text ORDER BY attname::text) FROM pg_attribute
       WHERE attrelid='professional_knowledge_versions'::regclass AND attnum>0 AND NOT attisdropped
         AND has_column_privilege('xiaoshuyin_app', attrelid, attnum, 'UPDATE')) AS update_columns,
      NOT pg_has_role('xiaoshuyin_app', 'xiaoshuyin_migrator', 'MEMBER') AS no_membership,
      NOT has_function_privilege('xiaoshuyin_app', 'app.read_exact_professional_publication_use(jsonb)', 'EXECUTE') AS private_witness,
      (SELECT bool_and(prosecdef AND provolatile='v' AND proconfig=ARRAY['search_path=pg_catalog, pg_temp']
        AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) WHERE grantee=0))
       FROM pg_proc WHERE oid IN ('app.lock_professional_publication_use(jsonb)'::regprocedure,
         'app.validate_professional_publication_use(jsonb)'::regprocedure)) AS narrow_definers
  `);
  expect(permissions).toEqual({
    force_rls: true, no_table_update: true, no_membership: true, private_witness: true, narrow_definers: true,
    update_columns: ['content', 'content_hash', 'lifecycle_status', 'locale', 'review_state', 'revision',
      'scope_metadata', 'source_set_hash', 'validity_state'],
  });
  await use(binding, async (tx) => {
    const { rows } = await tx.query('SELECT id FROM staff_assignments WHERE id=$1', [publication.reviewer.assignmentId]);
    expect(rows).toEqual([]);
  });
  await expect(use(binding, async (tx) => (await tx.query(
    "UPDATE professional_knowledge_versions SET validity_state='INVALID' WHERE id=$1", [binding.versionId],
  )).rowCount)).resolves.toBe(0);
});

it('does not add a waiting edge when two family actors are each the other publication reviewer', async () => {
  const actorA = await staff('cross-a');
  const actorB = await staff('cross-b');
  const forActorA = await publish(actorB);
  const forActorB = await publish(actorA);
  const bindingA = witness(forActorA, 'FAMILY_MANAGEMENT', {
    accountId: actorA.accountId, personId: actorA.personId, familyId: await fixture.createFamily(actorA, 'cross-a'),
    caseId: (await fixture.createCase(actorA, 'cross-a')).id,
  });
  const bindingB = witness(forActorB, 'FAMILY_MANAGEMENT', {
    accountId: actorB.accountId, personId: actorB.personId, familyId: await fixture.createFamily(actorB, 'cross-b'),
    caseId: (await fixture.createCase(actorB, 'cross-b')).id,
  });
  for (const [first, second] of [[bindingA, bindingB], [bindingB, bindingA]] as const) {
    const blocked = vi.fn(async () => {});
    await use(first, async () => {
      await expect(withRlsTransaction(fixture.pool, second, async (tx) => {
        await tx.query("SET LOCAL statement_timeout = '10s'");
        await tx.query("SET LOCAL lock_timeout = '750ms'");
        return withInternalPublicationUse(tx, second, blocked);
      })).rejects.toMatchObject({ code: '55P03', message: 'Professional publication actor lock unavailable' });
    });
    expect(blocked).not.toHaveBeenCalled();
    await expect(use(second, blocked)).resolves.toBeUndefined();
  }

  const arrived = Promise.withResolvers<void>();
  let count = 0;
  const cross = (binding: Witness) => withRlsTransaction(fixture.pool, binding, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['AUTH_ACCOUNT:' + binding.accountId]);
    if (++count === 2) arrived.resolve();
    await arrived.promise;
    // One side can win after the opposing transaction rolls back. Bound lock
    // waits independently of query execution on that winner's validation.
    await tx.query("SET LOCAL statement_timeout = '10s'");
    await tx.query("SET LOCAL lock_timeout = '750ms'");
    return withInternalPublicationUse(tx, binding, async () => 'used');
  });
  const crossed = await Promise.allSettled([cross(bindingA), cross(bindingB)]);
  const rejected = crossed.filter((outcome) => outcome.status === 'rejected');
  expect(rejected.length).toBeGreaterThan(0);
  for (const rejection of rejected) expect(rejection.reason).toMatchObject({
    code: '55P03', message: 'Professional publication reviewer lock unavailable',
  });
});

it('denies a publication with ambiguous internal approval evidence', async () => {
  const publication = await publish();
  const binding = witness(publication);
  // Model ambiguous historical evidence without replacing the normal release fixture.
  await admin.query(`
    INSERT INTO professional_knowledge_approval_evidence (
      knowledge_version_id, approval_proof_ref, content_hash, source_set_hash,
      approval_scope, reviewer_identity, reviewer_account_id, reviewer_person_id,
      staff_assignment_ref, qualification_ref, qualification_scope, reviewed_at,
      effective_from, effective_to, professional_content_package_ref, scene_binding_ref,
      semantic_binding_hash
    )
    SELECT knowledge_version_id, $2, content_hash, source_set_hash,
      approval_scope, reviewer_identity, reviewer_account_id, reviewer_person_id,
      staff_assignment_ref, qualification_ref, qualification_scope, reviewed_at,
      effective_from, effective_to, professional_content_package_ref, scene_binding_ref,
      semantic_binding_hash
    FROM professional_knowledge_approval_evidence WHERE knowledge_version_id=$1
  `, [binding.versionId, 'duplicate-ipu-' + crypto.randomUUID()]);
  const callback = vi.fn(async () => {});
  await expect(use(binding, callback)).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
  expect(callback).not.toHaveBeenCalled();
});

it('preserves the existing RR verifier and reproduces its lack of a protected Staff interval', async () => {
  const publication = await publish();
  const { proof, reviewer } = publication;
  const binding = witness(publication, 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION');
  await withRlsTransaction(fixture.pool, { ...binding, isolationLevel: 'REPEATABLE READ' }, async (tx) => {
    const { rows } = await tx.query(
      `SELECT valid FROM app.verify_professional_knowledge_publication_binding(
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
      )`, [
        caseId, binding.versionId, binding.revision, proof.proofId, proof.semanticBindingHash,
        proof.reviewerAccountId, proof.reviewerPersonId, proof.reviewerIdentity, proof.staffAssignmentRef,
        proof.qualificationRef, proof.qualificationScope, proof.scope,
      ],
    );
    expect(rows).toEqual([{ valid: true }]);
    const writer = await admin.connect();
    try {
      await writer.query('BEGIN');
      await writer.query("SET LOCAL lock_timeout = '750ms'");
      await writer.query('UPDATE staff_assignments SET revoked_at=clock_timestamp(), revoked_by_account_id=$2 WHERE id=$1',
        [reviewer.assignmentId, reviewer.accountId]);
      await writer.query('COMMIT');
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
  });
  await expect(use(binding, async () => { throw new Error('callback ran'); }))
    .rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
});

it('denies before the callback if a successful validation response arrives after the deadline', async () => {
  const publication = await publish();
  const binding = witness(publication);
  const { rows: [staffWindow] } = await admin.query<{ valid_until: Date }>(
    "UPDATE staff_assignments SET valid_until=clock_timestamp()+interval '3 seconds' WHERE id=$1 RETURNING valid_until",
    [publication.reviewer.assignmentId],
  );
  const callback = vi.fn(async () => {});
  let sampledValid = false;
  await expect(withRlsTransaction(fixture.pool, binding, async (tx) => {
    const original = tx.query.bind(tx);
    const query = vi.spyOn(tx, 'query').mockImplementation((async (sql: string, values: unknown[]) => {
      const response = await original(sql, values);
      if (sql.includes('app.validate_professional_publication_use')) {
        sampledValid = response.rows[0]?.valid === true;
        await admin.query("SELECT pg_sleep_until($1::timestamptz + interval '10 milliseconds')", [staffWindow!.valid_until]);
      }
      return response;
    }) as typeof tx.query);
    try {
      return await withInternalPublicationUse(tx, binding, callback);
    } finally {
      query.mockRestore();
    }
  })).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_EXPIRED');
  expect(sampledValid).toBe(true);
  expect(callback.mock.calls.length).toBe(0);
});

async function observePublication(versionId: string) {
  return (await admin.query(`
    SELECT revision, lifecycle_status, review_state, validity_state,
      (SELECT count(*)::int FROM professional_knowledge_approval_evidence WHERE knowledge_version_id=$1) AS proofs,
      (SELECT count(*)::int FROM business_audit_events WHERE resource_id=$1) AS audits
    FROM professional_knowledge_versions WHERE id=$1
  `, [versionId])).rows;
}

it('admits neither candidate editing nor review as publication and serializes trusted release at its target', async () => {
  const reviewedCandidate = await preparePublication({ editBeforeReview: true, inspectCandidate: async (id, revision) => {
    const { rows: [candidate] } = await admin.query(
      'SELECT revision, lifecycle_status FROM professional_knowledge_versions WHERE id=$1', [id],
    );
    expect(candidate).toEqual({ revision, lifecycle_status: 'CANDIDATE' });
  } });
  const { candidateVersionId: versionId, candidateRevision: revision, proof } = reviewedCandidate;
  const binding = { ...family, caseId, purpose: 'FAMILY_MANAGEMENT' as const, versionId, revision, proof };
  const callback = vi.fn(async () => 'used');
  const blocker = await admin.connect();
  let release: ReturnType<typeof reviewedCandidate.release> | undefined;
  const before = await observePublication(versionId);
  expect(before).toMatchObject([{ lifecycle_status: 'CANDIDATE', review_state: 'CURRENT', proofs: 0 }]);
  try {
    await blocker.query('BEGIN');
    const { rows: [backend] } = await blocker.query('SELECT pg_backend_pid() AS pid');
    await blocker.query('SELECT id FROM professional_knowledge_versions WHERE id=$1 FOR UPDATE', [versionId]);
    release = reviewedCandidate.release();
    void release.catch(() => {});
    await observeBlockedBy(backend.pid, 'transactionid');
    expect(await observePublication(versionId)).toEqual(before);
    await expect(use(binding, callback)).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
    expect(callback).not.toHaveBeenCalled();
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
  }
  const result = await release!;
  const after = await observePublication(versionId);
  expect(after).toMatchObject([{ lifecycle_status: 'PUBLISHED', revision: revision + 1, proofs: 1 }]);
  expect(await reviewedCandidate.release()).toEqual(result);
  expect(await observePublication(versionId)).toEqual(after);
  await expect(use({ ...binding, revision: result.revision }, callback)).resolves.toBe('used');
});

it('preserves the current publication and its audit count on a nonmaterial dependency change', async () => {
  const publication = await publish();
  const binding = witness(publication);
  const operator = await staff('dependency-operator');
  const before = await observePublication(binding.versionId);
  const input = {
    pool: fixture.pool, ...operator, idempotencyKey: crypto.randomUUID(),
    versionId: binding.versionId, expectedRevision: binding.revision,
    impact: 'SOURCE_CORRECTION' as const, exactDependent: true, materialImpact: false,
  };
  const change = () => propagateKnowledgeDependencyImpact(input);
  await readerFirst(binding, async () => {
    expect(await change()).toMatchObject({ changed: false, revision: binding.revision });
  }, 'transactionid');
  expect(await change()).toMatchObject({ changed: false, revision: binding.revision });
  expect(await observePublication(binding.versionId)).toEqual(before);
  await expect(use(binding, async () => 'used')).resolves.toBe('used');
});

it('serializes direct Staff INSERT and DELETE and preserves the exact assignment binding', async () => {
  const publication = await publish();
  const { reviewer } = publication;
  const binding = witness(publication);
  let otherAssignmentId: string | undefined;
  await readerFirst(binding, async () => {
    const { rows: [assignment] } = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments
        (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
        VALUES ($1,$2,'SAFETY_REVIEW','GLOBAL',$1,clock_timestamp()) RETURNING id`,
      [reviewer.accountId, reviewer.personId],
    );
    otherAssignmentId = assignment!.id;
  }, 'advisory');
  expect(otherAssignmentId).toBeDefined();
  await readerFirst(binding, async () => {
    expect((await admin.query('DELETE FROM staff_assignments WHERE id=$1', [otherAssignmentId])).rowCount).toBe(1);
  }, 'advisory');
  await expect(use(binding, async () => 'used')).resolves.toBe('used');
});

it('serializes Staff control when the family actor is the operator and separately when the reviewer is the actor', async () => {
  const actor = await staff('same-actor');
  const scope = {
    accountId: actor.accountId, personId: actor.personId,
    familyId: await fixture.createFamily(actor, 'same-actor'),
    caseId: (await fixture.createCase(actor, 'same-actor')).id,
  };
  await admin.query(`INSERT INTO staff_assignments
    (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
    VALUES ($1,$2,'SERVICE_CONTROL','GLOBAL',$1,clock_timestamp() - interval '1 second')`,
    [actor.accountId, actor.personId]);
  const other = await publish();
  const operatorBinding = witness(other, 'FAMILY_MANAGEMENT', scope);
  const commands = createStaffAuthorityCommands(fixture.pool, process.env['SESSION_SECRET']!);
  await readerFirst(operatorBinding, () => commands.grant(actor.token, crypto.randomUUID(), {
    accountId: other.reviewer.accountId,
    personId: other.reviewer.personId,
    scope: 'GLOBAL',
    capability: 'SAFETY_REVIEW',
    validFrom: new Date(Date.now() - 60_000).toISOString(),
    validUntil: null,
  }), 'advisory');

  const own = await publish(actor);
  const ownBinding = witness(own, 'FAMILY_MANAGEMENT', scope);
  await readerFirst(ownBinding, () => admin.query("UPDATE accounts SET status='ACTIVE' WHERE id=$1",
    [actor.accountId]), 'advisory');
  await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1", [actor.accountId]);
  const callback = vi.fn(async () => 'used');
  await expect(use(ownBinding, callback)).rejects.toBeDefined();
  expect(callback).not.toHaveBeenCalled();
  await admin.query("UPDATE accounts SET status='ACTIVE' WHERE id=$1", [actor.accountId]);
  await expect(use(ownBinding, callback)).resolves.toBe('used');
});

it('checks a previously successful witness again in a new transaction after committed revocation', async () => {
  const publication = await publish();
  const binding = witness(publication);
  const callback = vi.fn(async () => 'used in first transaction');
  await expect(use(binding, callback)).resolves.toBe('used in first transaction');
  await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1", [publication.reviewer.accountId]);
  await expect(use(binding, callback)).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
  expect(callback).toHaveBeenCalledTimes(1);
});

it('enforces the approval deadline even though the Staff assignment remains live', async () => {
  const publication = await preparePublication({ approvalWindowMs: 3500 });
  const release = await publication.release();
  const binding = witness({ ...publication, release });
  const callback = vi.fn(async (tx: pg.PoolClient) => {
    await tx.query("SELECT pg_sleep_until($1::timestamptz + interval '10 milliseconds')", [publication.proof.effectiveTo]);
  });
  await expect(use(binding, callback)).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_EXPIRED');
  expect(callback.mock.calls.length).toBe(1);
});

it.each(['formal review invalidation', 'lifecycle EXPIRED'] as const)(
  'blocks %s at the same locked publication and rejects the result',
  async (kind) => {
    const publication = await publish();
    const binding = witness(publication);
    const reviewer = await staff('follow-up-reviewer');
    const followUpQualification = {
      ...await publication.qualificationProvider.resolve(),
      reviewerIdentity: 'ipu-follow-up-reviewer', qualificationRef: 'ipu-follow-up-qualification',
      reviewerAccountId: reviewer.accountId, reviewerPersonId: reviewer.personId,
    };
    const mutation = kind === 'formal review invalidation'
      ? () => recordKnowledgeReview({
        pool: fixture.pool, ...reviewer, idempotencyKey: crypto.randomUUID(),
        versionId: binding.versionId, expectedRevision: binding.revision,
        reviewerIdentity: followUpQualification.reviewerIdentity,
        qualificationRef: followUpQualification.qualificationRef,
        qualificationProvider: { async resolve() { return followUpQualification; } }, outcome: 'NEEDS_REVIEW',
      })
      : () => admin.query(
        "UPDATE professional_knowledge_versions SET lifecycle_status='EXPIRED', revision=revision+1 WHERE id=$1",
        [binding.versionId],
      );
    await readerFirst(binding, mutation, 'transactionid');
    expect(await observePublication(binding.versionId)).toMatchObject([
      kind === 'formal review invalidation'
        ? { review_state: 'NEEDS_REVIEW', validity_state: 'UNKNOWN' }
        : { lifecycle_status: 'EXPIRED' },
    ]);
    const callback = vi.fn(async () => {});
    await expect(use({ ...binding, revision: binding.revision + 1 }, callback))
      .rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
    expect(callback).not.toHaveBeenCalled();
  },
);

it('resolves an exact materialized content package and rejects a changed package witness', async () => {
  const publication = await preparePublication({ bindContentPackage: true });
  const binding = witness({ ...publication, release: await publication.release() });
  const ref = binding.proof.professionalContentPackageRef!;
  const callback = vi.fn(async () => 'used');
  await expect(use(binding, callback)).resolves.toBe('used');
  await expect(use({
    ...binding,
    proof: { ...binding.proof, professionalContentPackageRef: { ...ref, packageVersion: '2.0.0' } },
  }, callback)).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
  expect(callback.mock.calls.length).toBe(1);
});
