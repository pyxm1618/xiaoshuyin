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
  withIntakeQuestionPublicationTransaction,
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
  content?: Readonly<Record<string, unknown>>;
  stage?: string;
  applicability?: readonly string[];
  exclusions?: readonly string[];
} = {}) {
  const author = await staff('author');
  const reviewer = options.reviewer ?? await staff('reviewer');
  const content = options.content ?? { body: 'Isolated publication-use mechanism fixture' };
  const sources = [{
    sourceRef: 'fixture:' + crypto.randomUUID(), sourceVersion: '1', sourceHash: 'a'.repeat(64),
    locator: null, metadata: {},
  }];
  const scope = {
    product: 'V1' as const, sceneCode: 'DIGITAL_USE', scenePackageVersion: 'ipu-fixture',
    stages: [options.stage ?? 'ASSESSMENT'], ageBands: ['ADULT' as const], locale: 'zh-CN',
  };
  const professionalContentPackageRef = options.bindContentPackage
    ? { packageId: 'ipu-content', packageVersion: '1.0.0', contentHash: hashProfessionalKnowledgeContent(content) }
    : null;
  const candidate = {
    knowledgeKey: 'ipu-' + crypto.randomUUID(), semanticVersion: options.predecessor ? '2.0.0' : '1.0.0', content, sources,
    contentHash: hashProfessionalKnowledgeContent(content), sourceSetHash: hashProfessionalKnowledgeSourceSet(sources),
    scope: {
      ...scope, applicability: options.applicability ?? [], exclusions: options.exclusions ?? [],
      riskLevels: ['LOW' as const], professionalContentPackageRef,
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

// IPQ: the new root owns physical settlement; the original guard tests above
// continue to test its unchanged internal publication / Staff contract.
type IntakeAuthority = NonNullable<Parameters<typeof withIntakeQuestionPublicationTransaction>[3]>;
type IntakeRequest = Parameters<IntakeAuthority['selectCurrent']>[0];
type IntakeCandidate = Parameters<IntakeAuthority['acquireApproval']>[0];
type IntakeRun = Parameters<typeof withIntakeQuestionPublicationTransaction>[2];
type IntakeUse = Parameters<IntakeRun>[1];
type IntakeFacts = Awaited<ReturnType<Parameters<IntakeUse>[1]>>;

function intakeRequest(nodeCode: '01002' | '01003' = '01002'): IntakeRequest {
  return { caseId, nodeCode, nodeVersion: 1, sceneCode: 'DIGITAL_USE',
    scenePackageVersion: 'ipu-fixture', operation: 'READ' };
}

async function intakeMarker(tx: pg.PoolClient, marker: string) {
  await insertAuditEvent(tx, family.familyId, family.accountId, 'CASE_CREATED', 'CASE', caseId, { ipqMarker: marker });
}

async function intakeMarkerCount(marker: string) {
  const { rows: [row] } = await admin.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM business_audit_events WHERE metadata->>'ipqMarker'=$1", [marker],
  );
  return row!.count;
}

function instrumentIntakePool(options: {
  beforeQuery?: (text: string, client: pg.PoolClient) => Promise<void>;
  afterQuery?: (text: string, result: pg.QueryResult) => Promise<void>;
  settlementUnknown?: boolean;
} = {}) {
  const sent: string[] = [];
  const pool = {
    async connect() {
      const client = await fixture.pool.connect();
      return new Proxy(client, {
        get(target, key) {
          if (key === 'query') return async (query: string | pg.QueryConfig, values?: unknown[]) => {
            const text = typeof query === 'string' ? query : query.text;
            sent.push(text);
            await options.beforeQuery?.(text, client);
            const result = typeof query === 'string'
              ? await client.query(query, values) : await client.query(query);
            await options.afterQuery?.(text, result);
            return result;
          };
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    },
    async query(text: string, values?: unknown[]) {
      if (options.settlementUnknown && text.includes('pg_xact_status')) return { rows: [{ status: null }] };
      return fixture.pool.query(text, values);
    },
  } as unknown as pg.Pool;
  return { pool, sent };
}

it('IPQ denies the default provider and permits an already settled replay without new use', async () => {
  let savedTx: pg.PoolClient | undefined;
  let savedUse: IntakeUse | undefined;
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (tx, useQuestion) => {
    savedTx = tx;
    savedUse = useQuestion;
    return 'existing receipt';
  })).resolves.toBe('existing receipt');
  await expect(savedTx!.query('SELECT 1')).rejects.toBeDefined();
  const facts = vi.fn<Parameters<IntakeUse>[1]>();
  const localUse = vi.fn(async () => 'must not run');
  await expect(savedUse!(intakeRequest(), facts, localUse)).rejects.toBeDefined();
  const marker = crypto.randomUUID();
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (tx, useQuestion) => {
    await intakeMarker(tx, marker);
    try { await useQuestion(intakeRequest(), facts, localUse); } catch { /* sticky */ }
    return 'cannot commit';
  })).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  expect(facts).not.toHaveBeenCalled();
  expect(localUse).not.toHaveBeenCalled();
  expect(await intakeMarkerCount(marker)).toBe(0);
  const forgedRun = vi.fn(async () => 'forged identity');
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool,
    { ...family, personId: crypto.randomUUID() }, forgedRun)).rejects.toBeDefined();
  expect(forgedRun).not.toHaveBeenCalled();
});

it('IPQ rejects transaction and identity control before execution even when the caller catches it', async () => {
  const controls = [
    'COMMIT', 'END', 'ROLLBACK', 'ABORT', 'BEGIN', 'START TRANSACTION',
    "PREPARE TRANSACTION 'ipq'", "COMMIT PREPARED 'ipq'", "ROLLBACK PREPARED 'ipq'",
    'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ', 'SET ROLE xiaoshuyin_app',
    'RESET ALL', "SELECT set_config('app.purpose','SELF_IDENTITY',true)",
    "SELECT pg_catalog.\"set_config\"('app.purpose','SELF_IDENTITY',true)",
    "SELECT app.set_identity_context(null, 'SELF_IDENTITY')",
    "SELECT app.set_family_context(null, null, 'SELF_IDENTITY')",
    'SELECT 1; COMMIT', '/* leading */ COMMIT -- trailing',
    'DO $$ BEGIN COMMIT; END $$', "EXECUTE ipq_control", 'SELECT $ipq$COMMIT$ipq$',
  ];
  for (const control of controls) {
    const observed = instrumentIntakePool();
    const marker = crypto.randomUUID();
    await expect(withIntakeQuestionPublicationTransaction(observed.pool, family, async (tx) => {
      await intakeMarker(tx, marker);
      try { await tx.query({ text: control }); } catch { /* must remain sticky */ }
      return 'cannot commit';
    }), control).rejects.toBeDefined();
    if (control === 'BEGIN' || control === 'ROLLBACK') {
      expect(observed.sent.filter(sql => sql === control), control).toHaveLength(1);
    } else expect(observed.sent, control).not.toContain(control);
    expect(observed.sent, control).not.toContain('COMMIT');
    expect(await intakeMarkerCount(marker), control).toBe(0);
  }
});

it('IPQ supports its finite string and config queries and rejects unsupported client capabilities', async () => {
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (tx) => {
    const first = await tx.query("SELECT 'semi;colon' AS value /* nested /* comment */ end */;");
    const second = await tx.query({ text: 'SELECT $1::text AS value', values: ['parameter'], rowMode: 'array' });
    expect(first.rows).toEqual([{ value: 'semi;colon' }]);
    expect(second.rows).toEqual([['parameter']]);
    return 'ordinary queries';
  })).resolves.toBe('ordinary queries');
  for (const operation of [
    async (tx: pg.PoolClient) => tx.release(),
    async (tx: pg.PoolClient) => Reflect.get(tx, 'connection'),
    async (tx: pg.PoolClient) => tx.query({ text: 'SELECT 1', types: {} } as pg.QueryConfig),
  ]) {
    await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (tx) => {
      try { await operation(tx); } catch { /* root must reject */ }
    })).rejects.toBeDefined();
  }
});

function syntheticIntakeQueryPool(readNow: () => Date = () => new Date()) {
  // Pure protocol observation: no statement in this regression reaches PG.
  const scope = { accountId: 'synthetic-account', personId: 'synthetic-person', familyId: 'synthetic-family' };
  const sent: string[] = [];
  const configs: Array<Record<string, unknown>> = [];
  let settlement = 'in progress';
  const client = {
    on() {}, removeListener() {}, release() {},
    async query(query: string | Record<string, unknown>) {
      const text = typeof query === 'string' ? query : String(query.text);
      sent.push(text);
      if (typeof query !== 'string') configs.push({ ...query });
      if (text === 'COMMIT') settlement = 'committed';
      if (text === 'ROLLBACK') settlement = 'aborted';
      if (text === 'SELECT $1::text AS ipq_descriptor_value') {
        return { rows: [[(query as { values: string[] }).values[0]]] };
      }
      if (text.includes('ipq mutable text')) throw new Error('unexpected control observed by synthetic protocol');
      return { rows: [{ xid: '42', pid: 7, isolation: 'read committed', role: 'xiaoshuyin_app',
        account_id: scope.accountId, person_id: scope.personId, family_id: scope.familyId,
        purpose: 'FAMILY_MANAGEMENT', now: readNow() }] };
    },
  };
  const pool = { async connect() { return client; }, async query() { return { rows: [{ status: settlement }] }; } } as unknown as pg.Pool;
  return { scope, sent, configs, pool };
}

it('IPQ snapshots query data descriptors without mutable or accessor reads', async () => {
  const { scope, sent, configs, pool } = syntheticIntakeQueryPool();
  const data = { text: 'SELECT $1::text AS ipq_descriptor_value', values: ['descriptor snapshot'],
    name: 'ipq_descriptor_snapshot', rowMode: 'array' as const };
  let textReads = 0;
  const mutable = new Proxy(data, {
    get(target, key, receiver) {
      if (key === 'text') {
        textReads += 1;
        return textReads < 3 ? data.text : 'COMMIT /* ipq mutable text */';
      }
      return Reflect.get(target, key, receiver) as unknown;
    },
  });
  await expect(withIntakeQuestionPublicationTransaction(pool, scope,
    async tx => (await tx.query(mutable)).rows)).resolves.toEqual([['descriptor snapshot']]);
  expect(textReads).toBe(0);
  expect(configs).toEqual([data]);
  expect(sent).not.toContain('COMMIT /* ipq mutable text */');
  let accessorReads = 0;
  const accessor = Object.defineProperty({}, 'text', { enumerable: true, get() {
    accessorReads += 1;
    return 'COMMIT /* ipq mutable text */';
  } });
  await expect(withIntakeQuestionPublicationTransaction(pool, scope, async tx => {
    try { await tx.query(accessor as pg.QueryConfig); } catch { /* sticky even without a DB exception */ }
  })).rejects.toMatchObject({ code: 'INTAKE_QUERY_SHAPE_UNSUPPORTED' });
  expect(accessorReads).toBe(0);
  expect(sent.at(-1)).toBe('ROLLBACK');
  expect(sent).not.toContain('COMMIT /* ipq mutable text */');
});

it('IPQ classifies ASCII line endings and rejects unsupported whitespace for both query forms', async () => {
  for (const form of ['string', 'config'] as const) {
    const send = (tx: pg.PoolClient, sql: string) => form === 'string' ? tx.query(sql) : tx.query({ text: sql });
    for (const newline of ['\n', '\r', '\r\n']) {
      const { pool, scope, sent } = syntheticIntakeQueryPool();
      // The suffix is a harmless read marker. The observer never reaches PG;
      // rejection proves the scanner did not absorb it into the line comment.
      const sql = `SELECT 1 -- ipq line comment${newline}; SELECT 2 AS ipq_suffix_marker`;
      await expect(withIntakeQuestionPublicationTransaction(pool, scope, async tx => {
        try { await send(tx, sql); } catch { /* lexical failure remains sticky */ }
        return 'cannot commit';
      })).rejects.toMatchObject({ code: 'INTAKE_QUERY_CONTROL_DENIED' });
      expect(sent).not.toContain(sql);
      expect(sent).not.toContain('COMMIT');
      expect(sent.at(-1)).toBe('ROLLBACK');
      const safe = `SELECT 1 AS ipq_line_ending -- ordinary comment${newline}`;
      await expect(withIntakeQuestionPublicationTransaction(pool, scope, async tx => {
        await send(tx, safe);
        return 'single statement';
      })).resolves.toBe('single statement');
      expect(sent).toContain(safe);
    }
    for (const whitespace of [' ', '\t', '\n', '\r', '\f', '\v']) {
      const { pool, scope, sent } = syntheticIntakeQueryPool();
      const sql = `SELECT${whitespace}1 AS ipq_ascii_space`;
      await expect(withIntakeQuestionPublicationTransaction(pool, scope, async tx => {
        await send(tx, sql);
        return 'supported ASCII space';
      })).resolves.toBe('supported ASCII space');
      expect(sent).toContain(sql);
    }
    for (const whitespace of ['\u00a0', '\ufeff', '\u2028', '\u2029']) {
      const { pool, scope, sent } = syntheticIntakeQueryPool();
      const sql = `SELECT${whitespace}1 AS ipq_unicode_space`;
      await expect(withIntakeQuestionPublicationTransaction(pool, scope, async tx => {
        try { await send(tx, sql); } catch { /* unsupported input cannot be swallowed */ }
      })).rejects.toMatchObject({ code: 'INTAKE_QUERY_SHAPE_UNSUPPORTED' });
      expect(sent).not.toContain(sql);
      expect(sent).not.toContain('COMMIT');
      expect(sent.at(-1)).toBe('ROLLBACK');
    }
  }
});

it('IPQ charges timestamp truncation and future fractional starts on a fixed mechanical clock', async () => {
  const databaseSample = new Date('2026-01-01T00:00:00.000Z');
  const from = '2025-12-31T23:59:00.000Z';
  const monotonic = vi.spyOn(performance, 'now').mockReturnValue(100);
  try {
    for (const boundary of [
      { from, until: '2026-01-01T00:00:00.001Z', acquisitions: 0 },
      { from, until: '2026-01-01T00:00:00.002Z', acquisitions: 1 },
      { from, until: '2026-01-01T00:00:00.0005Z', acquisitions: 0 },
      { from: '2026-01-01T00:00:00.0005Z', until: '2026-01-01T00:00:00.100Z', acquisitions: 0 },
    ]) {
      const { pool, scope } = syntheticIntakeQueryPool(() => databaseSample);
      const content = { text: 'Mechanical clock sample, never disclosed' };
      const sources = [{ sourceRef: 'synthetic:clock', sourceVersion: '1', sourceHash: 'a'.repeat(64),
        locator: null, metadata: {} }];
      const version: IntakeCandidate['version'] = {
        id: 'synthetic-clock-version', knowledgeId: 'synthetic-clock-knowledge', knowledgeKey: 'synthetic-clock',
        semanticVersion: '1.0.0', revision: 1, lifecycleStatus: 'PUBLISHED', reviewState: 'CURRENT', validityState: 'VALID',
        content, contentHash: hashProfessionalKnowledgeContent(content), sources,
        sourceSetHash: hashProfessionalKnowledgeSourceSet(sources), releasedAt: from,
        effectiveFrom: boundary.from, effectiveTo: boundary.until,
        scope: { product: 'V1', sceneCode: 'DIGITAL_USE', scenePackageVersion: 'ipq-clock',
          stages: ['ASSESSMENT'], ageBands: ['ADULT'], locale: 'zh-CN', riskLevels: ['LOW'],
          applicability: [], exclusions: [] },
      };
      const proof: ProfessionalApprovalProof = {
        proofId: 'synthetic-clock-proof', knowledgeId: version.knowledgeId, semanticVersion: version.semanticVersion,
        contentHash: version.contentHash, sourceSetHash: version.sourceSetHash,
        semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version), sourceRefs: ['synthetic:clock'],
        scope: version.scope, qualificationScope: version.scope, qualificationRef: 'synthetic-clock-qualification',
        reviewerIdentity: 'synthetic-clock-reviewer', reviewerAccountId: 'synthetic-reviewer-account',
        reviewerPersonId: 'synthetic-reviewer-person', staffAssignmentRef: 'synthetic-reviewer-assignment',
        staffCapability: 'PROFESSIONAL_REVIEW', approvalStatus: 'APPROVED', publicationStatus: 'EFFECTIVE',
        reviewedAt: from, effectiveFrom: boundary.from, effectiveTo: boundary.until,
      };
      const acquire = vi.fn(async () => ({ status: 'UNAVAILABLE' as const, reason: 'mechanical boundary reached' }));
      const authority: IntakeAuthority = {
        resolveSceneBinding() { return { status: 'UNAVAILABLE', reason: 'never reached' }; },
        async selectCurrent() { return { status: 'CURRENT', candidate: {
          nodeCode: '01002', sceneCode: 'DIGITAL_USE', scenePackageVersion: 'ipq-clock', version, proof,
        } }; },
        acquireQualification: acquire,
        async acquireApproval() { throw new Error('mechanical test must not acquire approval'); },
      };
      const facts = vi.fn<Parameters<IntakeUse>[1]>();
      const localUse = vi.fn(async () => 'must not run');
      await expect(withIntakeQuestionPublicationTransaction(pool, scope, (_tx, useQuestion) => useQuestion({
        caseId: 'synthetic-clock-case', nodeCode: '01002', nodeVersion: 1, sceneCode: 'DIGITAL_USE',
        scenePackageVersion: 'ipq-clock', operation: 'READ',
      }, facts, localUse), authority)).rejects.toMatchObject({ code: boundary.acquisitions === 0
        ? 'INTAKE_PUBLICATION_TIME_INVALID' : 'DEPENDENCY_UNAVAILABLE' });
      expect(acquire).toHaveBeenCalledTimes(boundary.acquisitions);
      expect(facts).not.toHaveBeenCalled();
      expect(localUse).not.toHaveBeenCalled();
    }
  } finally { monotonic.mockRestore(); }
});

it('IPQ preserves tracked owner savepoints and rejects untracked savepoint control', async () => {
  const marker = crypto.randomUUID();
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (tx) => {
    await tx.query('SAVEPOINT owner_command');
    await intakeMarker(tx, marker);
    try { await tx.query('SELECT 1 / 0'); } catch { /* existing owner failure cleanup */ }
    await tx.query('ROLLBACK TO SAVEPOINT owner_command');
    await tx.query('RELEASE SAVEPOINT owner_command');
    return 'owner rollback';
  })).resolves.toBe('owner rollback');
  expect(await intakeMarkerCount(marker)).toBe(0);
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (tx) => {
    try { await tx.query('ROLLBACK TO SAVEPOINT not_created_here'); } catch { /* sticky */ }
  })).rejects.toBeDefined();
});

async function intakePublication(
  nodeCode: '01002' | '01003' = '01002', approvalWindowMs?: number,
  requiredFacts: readonly string[] = ['synthetic-intake'],
) {
  const actualCase = await fixture.getCase(caseId);
  // An instance of the existing 012 display contract, not a new asset schema
  // or professional truth. Its labels are intentionally synthetic.
  const content = {
    text: `Synthetic ${nodeCode} publication-use fixture`, submissionKind: 'CHOICE',
    selection: nodeCode === '01002' ? 'MULTI' : 'SINGLE', minSelections: 1,
    maxSelections: nodeCode === '01002' ? 2 : 1,
    options: ['A', 'B', 'C', 'D', 'E', 'F'].map(value => ({ value, label: `Synthetic ${value}` })),
  };
  const prepared = await preparePublication({ content, stage: actualCase.phase,
    applicability: requiredFacts, exclusions: ['synthetic-excluded'],
    ...(approvalWindowMs === undefined ? {} : { approvalWindowMs }) });
  await prepared.release();
  const version = await withProfessionalKnowledgeAdminTransaction(fixture.pool, prepared.reviewer,
    tx => getProfessionalKnowledgeVersion(tx, prepared.candidateVersionId));
  const candidate: IntakeCandidate = {
    nodeCode, sceneCode: 'DIGITAL_USE', scenePackageVersion: 'ipu-fixture', version: version!, proof: prepared.proof,
  };
  const events: string[] = [];
  let xid = '';
  const observeTransaction = async (tx: pg.PoolClient) => {
    const { rows: [row] } = await tx.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid');
    xid = row!.xid;
  };
  const release = (kind: string) => async () => {
    const { rows: [row] } = await admin.query<{ status: string }>('SELECT pg_xact_status($1::xid8) AS status', [xid]);
    expect(['committed', 'aborted']).toContain(row!.status);
    events.push(`${kind}:release:${row!.status}`);
  };
  const authority: IntakeAuthority = {
    resolveSceneBinding(scenePackageVersion) {
      return { status: 'RESOLVED', sceneCode: 'DIGITAL_USE', scenePackageVersion, refs: [{
        knowledgeId: version!.knowledgeId, semanticVersion: version!.semanticVersion,
        contentHash: version!.contentHash, sourceSetHash: version!.sourceSetHash,
      }] };
    },
    async selectCurrent(request, tx) {
      await observeTransaction(tx);
      events.push('select');
      return request.nodeCode === nodeCode
        ? { status: 'CURRENT', candidate }
        : { status: 'UNAVAILABLE', reason: 'NO_EXACT_NODE_MAPPING' };
    },
    async acquireQualification(_candidate, tx) {
      await observeTransaction(tx);
      events.push('qualification:acquire');
      const value = await prepared.qualificationProvider.resolve();
      return { status: 'ACQUIRED', value, validFrom: value.validFrom, validUntil: value.validTo,
        release: release('qualification') };
    },
    async acquireApproval(_candidate, tx) {
      await observeTransaction(tx);
      events.push('approval:acquire');
      return { status: 'ACQUIRED', value: candidate, validFrom: prepared.proof.effectiveFrom,
        validUntil: prepared.proof.effectiveTo, release: release('approval') };
    },
  };
  // These facts originate in the synthetic family's normal create flow and
  // its independently declared test context, never candidate.scope.
  const facts: Parameters<IntakeUse>[1] = async (tx, input) => {
    expect(input).not.toHaveProperty('candidate');
    expect(input).not.toHaveProperty('scope');
    const { rows: [row] } = await tx.query<{ phase: string }>(
      'SELECT phase FROM cases WHERE id=$1 AND family_id=$2', [input.caseId, input.familyId],
    );
    expect(row).toBeDefined();
    events.push('facts');
    return { stage: row!.phase, ageBand: 'ADULT', locale: 'zh-CN', riskLevel: 'LOW',
      applicabilityFacts: ['synthetic-intake'], exclusionFacts: [] };
  };
  return { ...prepared, candidate, authority, events, facts, content };
}

function intakeIdentity(candidate: IntakeCandidate) {
  const { nodeCode, sceneCode, scenePackageVersion, version, proof } = candidate;
  return { nodeCode, sceneCode, scenePackageVersion, versionId: version.id, revision: version.revision,
    knowledgeId: version.knowledgeId, semanticVersion: version.semanticVersion, contentHash: version.contentHash,
    sourceSetHash: version.sourceSetHash, semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version),
    approvalProofId: proof.proofId };
}

it('IPQ uses either exact published question on one RC client and releases after real commit', async () => {
  for (const nodeCode of ['01002', '01003'] as const) {
    const publication = await intakePublication(nodeCode);
    const observed = instrumentIntakePool();
    const marker = crypto.randomUUID();
    await expect(withIntakeQuestionPublicationTransaction(observed.pool, family, async (tx, useQuestion) => {
      const { rows: [before] } = await tx.query('SELECT pg_current_xact_id()::text AS xid');
      return useQuestion(intakeRequest(nodeCode), publication.facts, async (protectedTx, question, checkBoundary) => {
        expect(protectedTx).toBe(tx);
        expect(question.identity).toEqual(intakeIdentity(publication.candidate));
        expect(question.content).toEqual(publication.content);
        expect(Object.isFrozen(question)).toBe(true);
        expect(Object.isFrozen(question.content.options)).toBe(true);
        const { rows: [inside] } = await protectedTx.query(
          "SELECT pg_current_xact_id()::text AS xid, current_setting('transaction_isolation') AS isolation",
        );
        expect(inside).toEqual({ xid: before.xid, isolation: 'read committed' });
        await intakeMarker(protectedTx, marker);
        await checkBoundary();
        return question.identity;
      });
    }, publication.authority)).resolves.toEqual(intakeIdentity(publication.candidate));
    const lockAt = observed.sent.findIndex(sql => sql.includes('app.lock_professional_publication_use'));
    const factsAt = observed.sent.findIndex(sql => sql === 'SELECT phase FROM cases WHERE id=$1 AND family_id=$2');
    expect(factsAt).toBeGreaterThan(lockAt);
    expect(publication.events.slice(0, 4)).toEqual(['select', 'qualification:acquire', 'approval:acquire', 'facts']);
    expect(publication.events.slice(4).sort()).toEqual(['approval:release:committed', 'qualification:release:committed']);
    expect(await intakeMarkerCount(marker)).toBe(1);
  }
});

it('IPQ rejects every changed expected identity and a candidate for another question', async () => {
  const publication = await intakePublication();
  const expected = intakeIdentity(publication.candidate);
  const localUse = vi.fn(async () => 'used');
  for (const key of Object.keys(expected) as Array<keyof typeof expected>) {
    const stale = { ...expected, [key]: key === 'revision' ? expected.revision + 1 : 'stale-' + expected[key] };
    const request = { ...intakeRequest(), operation: 'ANSWER' as const, expectedPublication: stale } as IntakeRequest;
    await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
      (_tx, useQuestion) => useQuestion(request, publication.facts, localUse), publication.authority), key)
      .rejects.toBeDefined();
  }
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
    (_tx, useQuestion) => useQuestion(intakeRequest('01003'), publication.facts, localUse), {
      ...publication.authority, async selectCurrent() { return { status: 'CURRENT', candidate: publication.candidate }; },
    })).rejects.toBeDefined();
  expect(localUse).not.toHaveBeenCalled();
});

it('IPQ rejects payload source semantic scope proof and qualification mismatches', async () => {
  const publication = await intakePublication();
  const current = publication.candidate;
  const mutations: Array<(candidate: IntakeCandidate) => IntakeCandidate> = [
    c => ({ ...c, scenePackageVersion: 'wrong-package' }),
    c => ({ ...c, version: { ...c.version, content: { ...c.version.content, text: 'different payload' } } }),
    c => ({ ...c, version: { ...c.version, sourceSetHash: '0'.repeat(64) } }),
    c => ({ ...c, version: { ...c.version, revision: c.version.revision + 1 } }),
    c => ({ ...c, version: { ...c.version, scope: { ...c.version.scope, sceneCode: 'ANOTHER_SCENE' } } }),
    c => ({ ...c, proof: { ...c.proof, semanticBindingHash: '0'.repeat(64) } }),
    c => ({ ...c, proof: { ...c.proof, reviewerPersonId: crypto.randomUUID() } }),
    c => ({ ...c, proof: { ...c.proof, publicationStatus: 'WITHDRAWN' } }),
  ];
  const localUse = vi.fn(async () => 'used');
  for (const mutate of mutations) {
    const altered = mutate(structuredClone(current));
    await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
      (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, localUse), {
        ...publication.authority, async selectCurrent() { return { status: 'CURRENT', candidate: altered }; },
      })).rejects.toBeDefined();
  }
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
    (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, localUse), {
      ...publication.authority, async acquireQualification(candidate, tx) {
        const lease = await publication.authority.acquireQualification(candidate, tx);
        if (lease.status !== 'ACQUIRED') throw new Error('fixture lease missing');
        return { ...lease, value: { ...lease.value, qualificationRef: 'wrong-qualification' } };
      },
    })).rejects.toBeDefined();
  expect(localUse).not.toHaveBeenCalled();
});

it('IPQ evaluates six real context facts and exact scene refs inside the guard', async () => {
  const publication = await intakePublication();
  const localUse = vi.fn(async () => 'used');
  const wrong: IntakeFacts = { stage: 'WRONG_STAGE', ageBand: 'UNDER_14', locale: 'wrong-locale',
    riskLevel: 'ELEVATED', applicabilityFacts: [], exclusionFacts: ['synthetic-excluded'] };
  for (const key of Object.keys(wrong) as Array<keyof IntakeFacts>) {
    for (const value of [wrong[key], null]) {
      await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
        (_tx, useQuestion) => useQuestion(intakeRequest(), async (tx, input) => ({
          ...await publication.facts(tx, input), [key]: value,
        }), localUse), publication.authority), key).rejects.toBeDefined();
    }
  }
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
    (_tx, useQuestion) => useQuestion(intakeRequest(), async (tx, input) => ({
      ...await publication.facts(tx, input), riskLevel: 'UNKNOWN',
    }), localUse), publication.authority)).rejects.toBeDefined();
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
    (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, localUse), {
      ...publication.authority, resolveSceneBinding(scenePackageVersion) {
        return { status: 'RESOLVED', sceneCode: 'DIGITAL_USE', scenePackageVersion, refs: [] };
      },
    })).rejects.toBeDefined();
  expect(localUse).not.toHaveBeenCalled();
});

it('IPQ rejects missing undefined and malformed facts before use with sticky rollback', async () => {
  // No required applicability predicate: the old new Set(undefined) behavior
  // would otherwise silently turn missing applicability into an empty set.
  const publication = await intakePublication('01002', undefined, []);
  const fields = ['stage', 'ageBand', 'locale', 'riskLevel', 'applicabilityFacts', 'exclusionFacts'] as const;
  const mutations: Array<{ label: string; change: (facts: Record<string, unknown>) => void }> = [];
  for (const field of fields) {
    mutations.push({ label: `${field}: missing`, change: facts => { delete facts[field]; } });
    mutations.push({ label: `${field}: undefined`, change: facts => { facts[field] = undefined; } });
  }
  for (const [field, value] of [
    ['stage', 1], ['stage', 'UNKNOWN'], ['locale', ''], ['locale', false],
    ['ageBand', 'UNKNOWN'], ['ageBand', 'CHILD'], ['riskLevel', 'UNKNOWN'], ['riskLevel', 'EXTREME'],
  ] as const) {
    mutations.push({ label: `${field}: ${String(value)}`, change: facts => { facts[field] = value; } });
  }
  for (const field of ['applicabilityFacts', 'exclusionFacts'] as const) {
    for (const value of ['synthetic-intake', {}, [undefined], [1], [''], [' '], ['UNKNOWN'], new Array(1)]) {
      mutations.push({ label: `${field}: invalid member or container`, change: facts => { facts[field] = value; } });
    }
  }
  for (const { label, change } of mutations) {
    const marker = crypto.randomUUID();
    const localUse = vi.fn(async () => 'must not parse or disclose material');
    await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (tx, useQuestion) => {
      await intakeMarker(tx, marker);
      try {
        await useQuestion(intakeRequest(), async (protectedTx, input) => {
          const malformed: Record<string, unknown> = { ...await publication.facts(protectedTx, input) };
          change(malformed);
          return malformed as unknown as IntakeFacts;
        }, localUse);
      } catch { /* a malformed facts result cannot become a successful command */ }
      return 'cannot commit';
    }, publication.authority), label).rejects.toMatchObject({ code: 'INTAKE_PUBLICATION_FACTS_INVALID' });
    expect(localUse, label).not.toHaveBeenCalled();
    expect(await intakeMarkerCount(marker), label).toBe(0);
    expect(publication.events.slice(-2).sort(), label)
      .toEqual(['approval:release:aborted', 'qualification:release:aborted']);
  }
});

it('IPQ preserves explicitly known empty fact arrays for an applicable publication', async () => {
  const publication = await intakePublication('01002', undefined, []);
  const localUse = vi.fn(async () => 'known empty facts');
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
    (_tx, useQuestion) => useQuestion(intakeRequest(), async (tx, input) => ({
      ...await publication.facts(tx, input), applicabilityFacts: [], exclusionFacts: [],
    }), localUse), publication.authority)).resolves.toBe('known empty facts');
  expect(localUse).toHaveBeenCalledTimes(1);
  expect(publication.events.slice(-2).sort())
    .toEqual(['approval:release:committed', 'qualification:release:committed']);
});

it('IPQ rejects final acquisition withdrawal with unchanged identity and permits a later valid read', async () => {
  const publication = await intakePublication();
  const localUse = vi.fn(async () => 'used');
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
    (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, localUse), {
      ...publication.authority, async acquireApproval(candidate, tx) {
        const lease = await publication.authority.acquireApproval(candidate, tx);
        if (lease.status !== 'ACQUIRED') throw new Error('fixture lease missing');
        return { ...lease, value: { ...lease.value, proof: { ...lease.value.proof, publicationStatus: 'WITHDRAWN' } } };
      },
    })).rejects.toBeDefined();
  expect(localUse).not.toHaveBeenCalled();
  expect(publication.events.slice(-2).sort()).toEqual(['approval:release:aborted', 'qualification:release:aborted']);
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
    (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, localUse), publication.authority))
    .resolves.toBe('used');
});

it('IPQ releases only acquired protection after a failed second acquisition or local use', async () => {
  for (const failure of ['qualification', 'approval unavailable', 'approval throw', 'local throw']) {
    const publication = await intakePublication();
    const marker = crypto.randomUUID();
    const authority: IntakeAuthority = {
      ...publication.authority,
      async acquireQualification(candidate, tx) {
        return failure === 'qualification' ? { status: 'UNAVAILABLE', reason: 'fixture' }
          : publication.authority.acquireQualification(candidate, tx);
      },
      async acquireApproval(candidate, tx) {
        if (failure === 'approval unavailable') return { status: 'UNAVAILABLE', reason: 'fixture' };
        if (failure === 'approval throw') throw new Error('second acquisition failed');
        return publication.authority.acquireApproval(candidate, tx);
      },
    };
    await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (tx, useQuestion) => {
      await intakeMarker(tx, marker);
      try {
        await useQuestion(intakeRequest(), publication.facts, async () => { throw new Error('local failed'); });
      } catch { /* business caller cannot turn failure into commit */ }
    }, authority)).rejects.toBeDefined();
    expect(await intakeMarkerCount(marker)).toBe(0);
    expect(publication.events.filter(event => event.includes(':release:')).sort()).toEqual(
      failure === 'qualification' ? [] : failure === 'local throw'
        ? ['approval:release:aborted', 'qualification:release:aborted'] : ['qualification:release:aborted'],
    );
  }
});

it('IPQ denies swallowed transaction control from authority and protected callbacks', async () => {
  for (const where of ['authority', 'facts', 'local']) {
    const publication = await intakePublication();
    const observed = instrumentIntakePool();
    const forbidden = "SELECT set_config('app.purpose', 'SELF_IDENTITY', true)";
    const attemptControl = async (tx: pg.PoolClient) => { try { await tx.query(forbidden); } catch { /* sticky */ } };
    const authority: IntakeAuthority = { ...publication.authority,
      async acquireApproval(candidate, tx) {
        if (where === 'authority') await attemptControl(tx);
        return publication.authority.acquireApproval(candidate, tx);
      },
    };
    await expect(withIntakeQuestionPublicationTransaction(observed.pool, family,
      (_tx, useQuestion) => useQuestion(intakeRequest(), async (tx, input) => {
        if (where === 'facts') await attemptControl(tx);
        return publication.facts(tx, input);
      }, async (tx) => {
        if (where === 'local') await attemptControl(tx);
        return 'cannot commit';
      }), authority)).rejects.toBeDefined();
    expect(observed.sent).not.toContain(forbidden);
    expect(observed.sent).not.toContain('COMMIT');
  }
});

it('IPQ waits for an unawaited acquisition before abort and never releases it early', async () => {
  for (const exit of ['return', 'throw']) {
    const publication = await intakePublication();
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const observed = instrumentIntakePool();
    const localUse = vi.fn(async () => 'used');
    const operation = withIntakeQuestionPublicationTransaction(observed.pool, family, async (_tx, useQuestion) => {
      void useQuestion(intakeRequest(), publication.facts, localUse).catch(() => {});
      await entered.promise;
      if (exit === 'throw') throw new Error('owner exited');
      return 'not awaited';
    }, { ...publication.authority, async acquireQualification(candidate, tx) {
      const lease = await publication.authority.acquireQualification(candidate, tx);
      entered.resolve();
      await finish.promise;
      return lease;
    } });
    void operation.catch(() => {});
    await entered.promise;
    await delay(0);
    expect(observed.sent).not.toContain('COMMIT');
    expect(observed.sent).not.toContain('ROLLBACK');
    expect(publication.events.filter(event => event.includes(':release:'))).toEqual([]);
    finish.resolve();
    await expect(operation).rejects.toBeDefined();
    expect(localUse).not.toHaveBeenCalled();
    expect(publication.events.filter(event => event.includes(':release:'))).toEqual(['qualification:release:aborted']);
  }
});

it('IPQ rejects duplicate use and invalidates saved protected capabilities', async () => {
  const publication = await intakePublication();
  let savedBoundary: (() => Promise<void>) | undefined;
  let savedUse: IntakeUse | undefined;
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (_tx, useQuestion) => {
    savedUse = useQuestion;
    await useQuestion(intakeRequest(), publication.facts, async (_inner, _question, checkBoundary) => {
      savedBoundary = checkBoundary;
    });
    try { await useQuestion(intakeRequest(), publication.facts, async () => 'duplicate'); } catch { /* sticky */ }
  }, publication.authority)).rejects.toBeDefined();
  await expect(savedBoundary!()).rejects.toBeDefined();
  await expect(savedUse!(intakeRequest(), publication.facts, async () => 'late')).rejects.toBeDefined();
  expect(publication.events.filter(event => event === 'qualification:acquire')).toHaveLength(1);
  expect(publication.events.slice(-2).sort()).toEqual(['approval:release:aborted', 'qualification:release:aborted']);
  const acquired = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const acquisitionsBefore = publication.events.filter(event => event === 'qualification:acquire').length;
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (_tx, useQuestion) => {
    const first = useQuestion(intakeRequest(), publication.facts, async () => 'first');
    void first.catch(() => {});
    await acquired.promise;
    try { await useQuestion(intakeRequest(), publication.facts, async () => 'concurrent'); } catch { /* sticky */ }
    finish.resolve();
    await first;
  }, { ...publication.authority, async acquireQualification(candidate, tx) {
    const lease = await publication.authority.acquireQualification(candidate, tx);
    acquired.resolve();
    await finish.promise;
    return lease;
  } })).rejects.toBeDefined();
  expect(publication.events.filter(event => event === 'qualification:acquire')).toHaveLength(acquisitionsBefore + 1);
});

it('IPQ keeps owner savepoint cleanup but cannot roll back the guard and then commit', async () => {
  const publication = await intakePublication();
  const marker = crypto.randomUUID();
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (tx, useQuestion) => {
    await tx.query('SAVEPOINT before_question');
    try {
      await useQuestion(intakeRequest(), publication.facts, async (inner) => {
        await intakeMarker(inner, marker);
        await inner.query('ROLLBACK TO SAVEPOINT before_question');
      });
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT before_question');
      await tx.query('RELEASE SAVEPOINT before_question');
    }
    return 'cannot commit';
  }, publication.authority)).rejects.toBeDefined();
  expect(await intakeMarkerCount(marker)).toBe(0);
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
    (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, async (tx) => {
      await tx.query('SAVEPOINT after_question');
      await intakeMarker(tx, marker);
      await tx.query('ROLLBACK TO SAVEPOINT after_question');
      await tx.query('RELEASE SAVEPOINT after_question');
      return 'local rollback remains valid';
    }), publication.authority)).resolves.toBe('local rollback remains valid');
  expect(await intakeMarkerCount(marker)).toBe(0);
});

it('IPQ uses database time and the earliest finite external or version deadline at final exit', async () => {
  const publication = await intakePublication();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
  try {
    await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
      (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, async () => 'database time'),
      publication.authority)).resolves.toBe('database time');
  } finally { clock.mockRestore(); }
  for (const earliest of ['version', 'qualification', 'qualification lease', 'approval lease', 'staff']) {
    const { rows: [time] } = await admin.query<{ until: Date }>(
      "SELECT clock_timestamp() + interval '2 seconds' AS until",
    );
    const until = time!.until.toISOString();
    if (earliest === 'staff') await admin.query('UPDATE staff_assignments SET valid_until=$1 WHERE id=$2',
      [until, publication.reviewer.assignmentId]);
    const candidate = earliest === 'version'
      ? { ...publication.candidate, version: { ...publication.candidate.version, effectiveTo: until } }
      : publication.candidate;
    const authority: IntakeAuthority = { ...publication.authority,
      async selectCurrent() { return { status: 'CURRENT', candidate }; },
      async acquireQualification(selected, tx) {
        const lease = await publication.authority.acquireQualification(selected, tx);
        if (lease.status !== 'ACQUIRED') throw new Error('fixture lease missing');
        return { ...lease, validUntil: earliest === 'qualification lease' ? until : null,
          value: earliest === 'qualification' ? { ...lease.value, validTo: until } : lease.value };
      },
      async acquireApproval(selected, tx) {
        const lease = await publication.authority.acquireApproval(selected, tx);
        if (lease.status !== 'ACQUIRED') throw new Error('fixture lease missing');
        return { ...lease, value: candidate, validUntil: earliest === 'approval lease' ? until : null };
      },
    };
    const marker = crypto.randomUUID();
    let protectedUseFinished = false;
    await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (_tx, useQuestion) => {
      await useQuestion(intakeRequest(), publication.facts, tx => intakeMarker(tx, marker));
      protectedUseFinished = true;
      await admin.query("SELECT pg_sleep_until($1::timestamptz + interval '10 milliseconds')", [until]);
      return 'expired at root exit';
    }, authority), earliest).rejects.toBeDefined();
    expect(protectedUseFinished, earliest).toBe(true);
    expect(await intakeMarkerCount(marker), earliest).toBe(0);
  }
  const expiring = await intakePublication('01002', 3000);
  let proofUseFinished = false;
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family, async (_tx, useQuestion) => {
    await useQuestion(intakeRequest(), expiring.facts, async () => { proofUseFinished = true; });
    await admin.query("SELECT pg_sleep_until($1::timestamptz + interval '10 milliseconds')", [expiring.proof.effectiveTo]);
  }, expiring.authority)).rejects.toBeDefined();
  expect(proofUseFinished).toBe(true);
});

it('IPQ rejects future or malformed lease windows and does not mistake null for an override', async () => {
  const publication = await intakePublication();
  const localUse = vi.fn(async () => 'used');
  for (const window of [
    { validFrom: '2999-01-01T00:00:00Z', validUntil: null },
    { validFrom: 'not-a-time', validUntil: null },
    { validFrom: publication.proof.effectiveFrom, validUntil: 'not-a-time' },
    { validFrom: publication.proof.effectiveFrom, validUntil: '2000-01-01T00:00:00Z' },
  ]) {
    await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
      (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, localUse), {
        ...publication.authority, async acquireApproval(candidate, tx) {
          const lease = await publication.authority.acquireApproval(candidate, tx);
          return lease.status === 'ACQUIRED' ? { ...lease, ...window } : lease;
        },
      })).rejects.toBeDefined();
  }
  expect(localUse).not.toHaveBeenCalled();
});

it('IPQ reports commit acknowledgement loss and releases only after confirmed commit', async () => {
  const publication = await intakePublication();
  const observed = instrumentIntakePool({ async afterQuery(sql) {
    if (sql === 'COMMIT') throw new Error('synthetic commit acknowledgement loss');
  } });
  const marker = crypto.randomUUID();
  await expect(withIntakeQuestionPublicationTransaction(observed.pool, family,
    (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, tx => intakeMarker(tx, marker)),
    publication.authority)).rejects.toMatchObject({
    code: 'INTAKE_PUBLICATION_COMMIT_ACKNOWLEDGEMENT_LOST', settlement: 'committed',
  });
  expect(await intakeMarkerCount(marker)).toBe(1);
  expect(publication.events.slice(-2).sort()).toEqual(['approval:release:committed', 'qualification:release:committed']);
});

it('IPQ preserves confirmed abort after rollback acknowledgement loss and holds unknown settlement', async () => {
  for (const unknown of [false, true]) {
    const publication = await intakePublication();
    const observed = instrumentIntakePool({ settlementUnknown: unknown,
      async afterQuery(sql) { if (sql === 'ROLLBACK') throw new Error('synthetic rollback acknowledgement loss'); },
    });
    const marker = crypto.randomUUID();
    const result = withIntakeQuestionPublicationTransaction(observed.pool, family,
      (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, async (tx) => {
        await intakeMarker(tx, marker);
        throw new Error('local failure before rollback');
      }), publication.authority);
    if (unknown) await expect(result).rejects.toMatchObject({ code: 'INTAKE_PUBLICATION_SETTLEMENT_UNKNOWN' });
    else await expect(result).rejects.toThrow('local failure before rollback');
    expect(await intakeMarkerCount(marker)).toBe(0);
    expect(publication.events.filter(event => event.includes(':release:')).sort()).toEqual(unknown ? []
      : ['approval:release:aborted', 'qualification:release:aborted']);
  }
});

it('IPQ reports release failure with committed facts and still attempts both releases once', async () => {
  const publication = await intakePublication();
  const marker = crypto.randomUUID();
  const authority: IntakeAuthority = { ...publication.authority, async acquireQualification(candidate, tx) {
    const lease = await publication.authority.acquireQualification(candidate, tx);
    if (lease.status !== 'ACQUIRED') throw new Error('fixture lease missing');
    return { ...lease, async release() { await lease.release(); throw new Error('release transport failure'); } };
  } };
  await expect(withIntakeQuestionPublicationTransaction(fixture.pool, family,
    (_tx, useQuestion) => useQuestion(intakeRequest(), publication.facts, tx => intakeMarker(tx, marker)),
    authority)).rejects.toMatchObject({ code: 'INTAKE_PUBLICATION_RELEASE_FAILED', settlement: 'committed' });
  expect(await intakeMarkerCount(marker)).toBe(1);
  expect(publication.events.filter(event => event.includes(':release:')).sort()).toEqual(
    ['approval:release:committed', 'qualification:release:committed'],
  );
});
