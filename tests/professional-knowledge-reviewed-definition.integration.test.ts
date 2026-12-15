import { afterAll, expect, it, vi } from 'vitest';
import { actor, admin, closePools, creation, pool, successor } from './support/reviewed-definition.js';
import crypto from 'node:crypto';
import type pg from 'pg';
import {
  createKnowledgeCandidate,
  retireKnowledgeVersion,
  resolveCurrentInterventionDefinition,
  recordKnowledgeReview,
  releaseKnowledgeVersion,
} from '../apps/server/api/src/services/professional-knowledge.js';
import { withProfessionalKnowledgeAdminTransaction } from '../apps/server/api/src/db/tx.js';
import { getProfessionalKnowledgeVersion } from '../packages/domain/src/professional-knowledge-repository.js';
import {
  evaluateProfessionalKnowledgeLocalEligibility,
  hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  type ProfessionalApprovalProof,
} from '../packages/domain/src/professional-knowledge.js';

afterAll(closePools);
async function reviewed(mode = 'normal') {
  const { submit, author: compiler } = await creation();
  const first = await submit(mode !== 'ordinary');
  const row = mode === 'successor' ? await successor(first, compiler) : first;
  const input = {
    semantic: row.semantic,
    definition: { definitionId: row.id, definitionVersion: row.version, contentHash: row.contentHash },
  };
  const scenePackageVersion = 'v1';
  const sceneCode = 'DIGITAL_USE';
  const scope = {
    product: 'V1' as const,
    sceneCode,
    scenePackageVersion,
    stages: [...['ASSESSMENT', 'GOALS', 'PLANNING', 'EXECUTION']],
    ageBands: ['ADULT' as const],
    locale: 'zh-CN',
  };
  const sourceRefs = [...input.semantic.professional_source_refs];
  if (sourceRefs.length === 0) {
    throw new Error('PROTECTED_PUBLICATION_FIXTURE_REQUIRES_SOURCE_REFS');
  }
  const sources = sourceRefs.map((sourceRef, index) => ({
    sourceRef,
    sourceVersion: String(index + 1),
    sourceHash: String(index + 1).padStart(64, '0'),
    locator: null,
    metadata: {},
  }));
  if (mode === 'wrong-source') sources[0]!.sourceRef = 'OTHER';
  const content = {
    interventionDefinition:
      mode === 'wrong-body' ? { ...input.semantic, rationale: 'OTHER' } : input.semantic,
  };
  const candidate = {
    knowledgeKey: 'protected-' + crypto.randomUUID(),
    semanticVersion: '1.0.0',
    content,
    sources,
    contentHash: hashProfessionalKnowledgeContent(content),
    sourceSetHash: hashProfessionalKnowledgeSourceSet(sources),
    scope: {
      ...scope,
      applicability: [],
      exclusions: [],
      riskLevels: ['LOW' as const],
      professionalContentPackageRef: null,
      interventionDefinitionRef: input.definition,
    },
  };

  const author = await actor();
  const reviewer = mode === 'self-review' ? compiler : await actor();
  const publisher = await actor();
  const created = await createKnowledgeCandidate({
    pool,
    ...author,
    idempotencyKey: crypto.randomUUID(),
    candidate,
  });
  const now = Date.now();
  const qualificationResult = {
    status: 'RESOLVED' as const,
    qualificationRef: 'protected-qualification-' + crypto.randomUUID(),
    reviewerIdentity: 'protected-reviewer-' + crypto.randomUUID(),
    reviewerAccountId: reviewer.accountId,
    reviewerPersonId: reviewer.personId,
    scope,
    validFrom: new Date(now - 60_000).toISOString(),
    validTo: null,
  };
  const qualificationProvider = {
    async resolve() {
      return qualificationResult;
    },
  };
  await recordKnowledgeReview({
    pool: pool,
    ...reviewer,
    idempotencyKey: crypto.randomUUID(),
    versionId: created.versionId,
    expectedRevision: created.revision,
    outcome: mode === 'non-substantive' ? 'NO_MATERIAL_IMPACT' : 'REVIEWED',
    qualificationProvider,
    reviewerIdentity: qualificationResult.reviewerIdentity,
    qualificationRef: qualificationResult.qualificationRef,
  });
  const reviewed = await withProfessionalKnowledgeAdminTransaction(pool, reviewer, (tx) =>
    getProfessionalKnowledgeVersion(tx, created.versionId)
  );
  if (reviewed === null) throw new Error('PROTECTED_PUBLICATION_FIXTURE_REVIEW_MISSING');
  const proof: ProfessionalApprovalProof = {
    proofId: 'protected-proof-' + crypto.randomUUID(),
    knowledgeId: created.knowledgeId,
    semanticVersion: candidate.semanticVersion,
    contentHash: candidate.contentHash,
    sourceSetHash: candidate.sourceSetHash,
    semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(reviewed),
    sourceRefs,
    scope,
    professionalContentPackageRef: null,
    reviewerIdentity: qualificationResult.reviewerIdentity,
    reviewerAccountId: reviewer.accountId,
    reviewerPersonId: reviewer.personId,
    staffAssignmentRef: reviewer.assignmentId,
    staffCapability: 'PROFESSIONAL_REVIEW',
    qualificationRef: qualificationResult.qualificationRef,
    qualificationScope: scope,
    approvalStatus: 'APPROVED',
    publicationStatus: 'EFFECTIVE',
    reviewedAt: new Date(now - 1000).toISOString(),
    effectiveFrom: new Date(now - 1000).toISOString(),
    effectiveTo: null,
  };
  const release = vi.fn(async () => {});
  const command: Parameters<typeof releaseKnowledgeVersion>[0] = {
    definitionProtection: {
      async acquire() {
        return { status: 'ACQUIRED', release };
      },
    },
    pool,
    ...publisher,
    idempotencyKey: crypto.randomUUID(),
    versionId: created.versionId,
    expectedRevision: reviewed.revision,
    approvalProofId: proof.proofId,
    qualificationProvider,
    approvalProvider: {
      async resolve() {
        return { status: 'RESOLVED', proof };
      },
      async revalidate() {
        return { status: 'RESOLVED', proof };
      },
    },
    sceneBindingResolver() {
      return {
        status: 'RESOLVED',
        sceneCode,
        scenePackageVersion,
        refs: [
          {
            knowledgeId: proof.knowledgeId,
            semanticVersion: proof.semanticVersion,
            contentHash: proof.contentHash,
            sourceSetHash: proof.sourceSetHash,
          },
        ],
      };
    },
  };
  return { row, command, release, proof, compiler, author, reviewer, qualificationResult };
}
async function state(id: string) {
  return (
    await admin.query('SELECT definition_state,revision FROM intervention_definitions WHERE id=$1', [id])
  ).rows[0];
}
it('converts exactly once, replays and refuses a different payload', async () => {
  const { row, command, release } = await reviewed();
  const [a, b] = await Promise.all([releaseKnowledgeVersion(command), releaseKnowledgeVersion(command)]);
  expect(a).toEqual(b);
  expect(release).toHaveBeenCalledTimes(1);
  expect(await state(row.id)).toEqual({ definition_state: 'CURRENT', revision: row.revision + 1 });
  await expect(
    releaseKnowledgeVersion({ ...command, approvalProofId: crypto.randomUUID() })
  ).rejects.toThrow();
});
it('refuses an unprotected decision and ignores caller replacement of the default resolver', async () => {
  const { row, command } = await reviewed();
  delete command.definitionProtection;
  await expect(
    releaseKnowledgeVersion({
      ...command,
      interventionResolver: async (_, ref) => ({ status: 'RESOLVED', ref }),
    })
  ).rejects.toThrow();
  expect(await state(row.id)).toEqual({ definition_state: 'CANDIDATE', revision: row.revision });
});

async function assertUnchanged({ row, command }: Awaited<ReturnType<typeof reviewed>>) {
  expect(await state(row.id)).toEqual({ definition_state: 'CANDIDATE', revision: row.revision });
  const counts = await admin.query(
    `SELECT
   (SELECT count(*) FROM app.definition_publication WHERE definition_id=$1) AS prepared,
   (SELECT count(*) FROM app.definition_transition WHERE definition_id=$1) AS transitions,
   (SELECT count(*) FROM professional_knowledge_approval_evidence WHERE knowledge_version_id=$2) AS approvals,
   (SELECT count(*) FROM business_audit_events WHERE resource_id=$2 AND event_type='PROFESSIONAL_KNOWLEDGE_RELEASED') AS released,
   (SELECT count(*) FROM idempotency_keys WHERE actor_account_id=$3 AND idempotency_key=$4) AS receipts,
   (SELECT lifecycle_status FROM professional_knowledge_versions WHERE id=$2) AS lifecycle`,
    [row.id, command.versionId, command.accountId, command.idempotencyKey]
  );
  expect(counts.rows[0]).toEqual({
    prepared: '0',
    transitions: '0',
    approvals: '0',
    released: '0',
    receipts: '0',
    lifecycle: 'CANDIDATE',
  });
}

it('publishes the exact successor under a separate Staff account', async () => {
  const { command, row, proof } = await reviewed('successor');
  expect(row.version).toBe(2);
  await releaseKnowledgeVersion(command);
  expect(
    (
      await admin.query(
        `SELECT d.version,d.content_hash,a.proof_ref,a.actor_account
    FROM app.definition_transition a JOIN intervention_definitions d ON d.id=a.definition_id
    WHERE a.definition_id=$1 AND a.version_id=$2`,
        [row.id, command.versionId]
      )
    ).rows
  ).toEqual([
    {
      version: 2,
      content_hash: row.contentHash,
      proof_ref: proof.proofId,
      actor_account: command.accountId,
    },
  ]);
});
it('rejects the definition author at the review step', async () => {
  await expect(reviewed('self-review')).rejects.toThrow('SELF_REVIEW_FORBIDDEN');
});
it.each([
  'wrong-body',
  'wrong-source',
  'ordinary',
  'non-substantive',
  'stale',
  'wrong-proof',
  'wrong-package',
  'qualification',
  'approval',
  'scope',
  'assignment',
  'compiler',
  'author',
  'expired',
  'scene',
  'duplicate-source',
  'unavailable',
])('rejects %s without success artifacts', async (mode) => {
  const ctx = await reviewed(mode);
  const { command, proof } = ctx;
  if (mode === 'stale') command.expectedRevision--;
  if (mode === 'wrong-proof')
    command.approvalProvider!.revalidate = async () => ({
      status: 'RESOLVED',
      proof: { ...proof, proofId: 'different' },
    });
  if (mode === 'wrong-package')
    Object.assign(proof, { professionalContentPackageRef: { packageId: 'other', version: 'other' } });
  if (mode === 'qualification')
    command.qualificationProvider!.resolve = async () => ({
      status: 'UNAVAILABLE',
      reason: 'PROVIDER_UNAVAILABLE',
    });
  if (mode === 'approval') Object.assign(proof, { approvalStatus: 'REVOKED' });
  if (mode === 'scope') Object.assign(proof, { scope: { ...proof.scope, locale: 'other' } });
  if (mode === 'assignment') Object.assign(proof, { staffAssignmentRef: ctx.author.assignmentId });
  if (mode === 'compiler' || mode === 'author')
    Object.assign(proof, {
      reviewerPersonId: ctx[mode].personId,
      reviewerAccountId: ctx[mode].accountId,
      staffAssignmentRef: ctx[mode].assignmentId,
    });
  if (mode === 'expired') Object.assign(proof, { effectiveTo: new Date(0).toISOString() });
  if (mode === 'scene') delete command.sceneBindingResolver;
  if (mode === 'duplicate-source')
    Object.assign(proof, { sourceRefs: [...proof.sourceRefs, ...proof.sourceRefs] });
  if (mode === 'unavailable') delete command.definitionProtection;
  await expect(releaseKnowledgeVersion(command)).rejects.toThrow();
  await assertUnchanged(ctx);
});

// Intercept only this pool checkout. Every actual statement, deferred check
// and competing reader still runs against PostgreSQL under the original role.
function observeTransaction(hook: (tx: pg.PoolClient, point: string) => Promise<void>) {
  return new Proxy(pool, {
    get(target, prop) {
      if (prop !== 'connect') {
        const member = Reflect.get(target, prop);
        return typeof member === 'function' ? member.bind(target) : member;
      }
      return async () => {
        const tx = await target.connect();
        return new Proxy(tx, {
          get(client, field) {
            if (field !== 'query') {
              const member = Reflect.get(client, field);
              return typeof member === 'function' ? member.bind(client) : member;
            }
            return async (sql: string, values?: unknown[]) => {
              const operation = sql.includes('app.commit_professional_knowledge(')
                ? JSON.parse(String(values?.[1])).operation
                : null;
              if (sql === 'COMMIT') await hook(client, 'before-commit');
              const result = await client.query(sql, values);
              if (operation) await hook(client, operation);
              if (sql.includes('INSERT INTO idempotency_keys')) await hook(client, 'receipt');
              if (sql === 'COMMIT') await hook(client, 'after-commit');
              return result;
            };
          },
        });
      };
    },
  });
}

it.each([
  'DEFINITION_PREPARE',
  'DEFINITION_COMPLETE',
  'receipt',
  'before-commit',
  'constraints',
  'orphan',
  'expired',
])('rolls back the entire release at %s', async (point) => {
  const ctx = await reviewed();
  let observed = false;
  const intercepted = observeTransaction(async (tx, current) => {
    if (current === 'DEFINITION_PREPARE') {
      expect((await state(ctx.row.id)).definition_state).toBe('CANDIDATE');
      expect(
        (await tx.query('SELECT definition_state FROM intervention_definitions WHERE id=$1', [ctx.row.id]))
          .rows[0].definition_state
      ).toBe('CURRENT');
      if (point === 'constraints' || point === 'orphan') {
        observed = true;
        await tx.query(point === 'constraints' ? 'SET CONSTRAINTS ALL IMMEDIATE' : 'COMMIT');
      }
    }
    if (point === 'expired' && current === 'receipt') {
      observed = true;
      await tx.query(
        'SELECT pg_sleep(greatest(0,extract(epoch from $1::timestamptz-clock_timestamp()))+0.05)',
        [ctx.proof.effectiveTo]
      );
    }
    if (current === point) {
      observed = true;
      throw new Error('TEST_ONLY_ABORT');
    }
  });
  if (point === 'expired')
    Object.assign(ctx.proof, { effectiveTo: new Date(Date.now() + 4000).toISOString() });
  await expect(releaseKnowledgeVersion({ ...ctx.command, pool: intercepted })).rejects.toThrow();
  expect(observed).toBe(true);
  expect(ctx.release).toHaveBeenCalledTimes(1);
  await assertUnchanged(ctx);
});

it('settles lost commit acknowledgement before releasing and replays once', async () => {
  const ctx = await reviewed();
  const intercepted = observeTransaction(async (_, point) => {
    if (point === 'after-commit') {
      expect(ctx.release).not.toHaveBeenCalled();
      throw new Error('TEST_ONLY_LOST_ACK');
    }
  });
  await expect(releaseKnowledgeVersion({ ...ctx.command, pool: intercepted })).rejects.toThrow(
    'ACKNOWLEDGEMENT_LOST'
  );
  expect(ctx.release).toHaveBeenCalledTimes(1);
  expect((await releaseKnowledgeVersion(ctx.command)).lifecycleStatus).toBe('PUBLISHED');
  expect(ctx.release).toHaveBeenCalledTimes(1);
});

it('serializes a different key while another reader still sees the candidate', async () => {
  const { row, command } = await reviewed();
  let other: Promise<unknown> | undefined;
  const observed = observeTransaction(async (_, point) => {
    if (point !== 'DEFINITION_PREPARE') return;
    other = releaseKnowledgeVersion({ ...command, idempotencyKey: crypto.randomUUID() });
    expect(await state(row.id)).toEqual({ definition_state: 'CANDIDATE', revision: row.revision });
  });
  await releaseKnowledgeVersion({ ...command, pool: observed });
  await expect(other).rejects.toThrow('STALE_REVISION');
  expect(
    (await admin.query('SELECT * FROM app.definition_transition WHERE definition_id=$1', [row.id])).rowCount
  ).toBe(1);
});

it('denies ordinary role transition and reads of private decisions', async () => {
  const ctx = await reviewed();
  await expect(
    withProfessionalKnowledgeAdminTransaction(pool, ctx.command, async (tx) => {
      await tx.query(
        "UPDATE intervention_definitions SET definition_state='CURRENT',revision=revision+1 WHERE id=$1",
        [ctx.row.id]
      );
    })
  ).rejects.toThrow('INVALID_TRANSITION');
  await expect(pool.query('SELECT * FROM app.definition_publication')).rejects.toMatchObject({
    code: '42501',
  });
  await assertUnchanged(ctx);
});

it('retains both local and external authority until physical settlement', async () => {
  const { command, reviewer, release } = await reviewed();
  let disabled: Promise<pg.QueryResult> | undefined;
  const intercepted = observeTransaction(async (tx, point) => {
    if (point !== 'DEFINITION_PREPARE') return;
    const editor = await admin.connect();
    const {
      rows: [{ pid }],
    } = await editor.query('SELECT pg_backend_pid() AS pid');
    disabled = editor
      .query("UPDATE accounts SET status='DISABLED' WHERE id=$1", [reviewer.accountId])
      .finally(() => editor.release());
    for (let i = 0; i < 100; i++) {
      const result = await tx.query('SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS blocked', [pid]);
      if (result.rows[0].blocked) {
        expect(release).not.toHaveBeenCalled();
        return;
      }
      await tx.query('SELECT pg_sleep(0.01)');
    }
    throw new Error('Expected a serialized reviewer deactivation');
  });
  await releaseKnowledgeVersion({ ...command, pool: intercepted });
  expect((await disabled)?.rowCount).toBe(1);
  expect(release).toHaveBeenCalledTimes(1);
});

it('serializes the pending terminal transition on the original definition', async () => {
  const { row, command, compiler } = await reviewed();
  const { retireInterventionDefinition } = await import(
    '../apps/server/api/src/services/intervention-definitions.js'
  );
  const { TEST_ONLY_QUALIFICATION_PROVIDER } = await import('./support/intervention.js');
  let retire: Promise<unknown> | undefined;
  const intercepted = observeTransaction(async (tx, point) => {
    if (point !== 'DEFINITION_PREPARE') return;
    retire = retireInterventionDefinition(
      pool,
      {
        actor: compiler,
        definition: {
          id: row.id,
          version: row.version,
          contentHash: row.contentHash,
          expectedRevision: row.revision,
        },
        approvalScope: row.sceneId,
        idempotencyKey: crypto.randomUUID(),
      },
      TEST_ONLY_QUALIFICATION_PROVIDER
    );
    for (let i = 0; i < 100; i++) {
      const waiters = await admin.query(
        `SELECT pid FROM pg_stat_activity
        WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,
        [(await tx.query('SELECT pg_backend_pid() AS pid')).rows[0].pid]
      );
      if (waiters.rowCount) return;
      await tx.query('SELECT pg_sleep(0.01)');
    }
    throw new Error('Expected a serialized retirement');
  });
  await releaseKnowledgeVersion({ ...command, pool: intercepted });
  await expect(retire).rejects.toThrow('STALE_REVISION');
  expect((await state(row.id)).definition_state).toBe('CURRENT');
});

it.each([
  'professional_knowledge_approval_evidence',
  'professional_knowledge_versions',
  'business_audit_events',
  'definition_transition',
  'idempotency_keys',
])('rolls back when a %s write fails', async (table) => {
  const ctx = await reviewed();
  const id = crypto.randomUUID().replaceAll('-', '');
  const event = table === 'professional_knowledge_versions' ? 'UPDATE' : 'INSERT';
  const relation = table === 'definition_transition' ? 'app.definition_transition' : 'public.' + table;
  const selector =
    table === 'professional_knowledge_versions'
      ? 'id'
      : table === 'business_audit_events'
        ? 'resource_id'
        : table === 'idempotency_keys'
          ? 'idempotency_key'
          : table === 'definition_transition'
            ? 'version_id'
            : 'knowledge_version_id';
  const filter = selector === 'idempotency_key' ? ctx.command.idempotencyKey : ctx.command.versionId;
  if (!/^[0-9a-f-]{36}$/.test(filter)) throw new Error('Invalid fixture identity');
  await admin.query(`CREATE FUNCTION app.rd_abort_${id}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'RD_ABORT_WRITE'; END $$;
    CREATE TRIGGER rd_abort_${id} BEFORE ${event} ON ${relation}
    FOR EACH ROW WHEN (NEW.${selector}='${filter}') EXECUTE FUNCTION app.rd_abort_${id}()`);
  try {
    await expect(releaseKnowledgeVersion(ctx.command)).rejects.toThrow('RD_ABORT_WRITE');
    await assertUnchanged(ctx);
  } finally {
    await admin.query(`DROP TRIGGER rd_abort_${id} ON ${relation}; DROP FUNCTION app.rd_abort_${id}()`);
  }
});

it('future-effective, then retired knowledge cannot be newly used despite CURRENT', async () => {
  const { command, row } = await reviewed();
  const published = await releaseKnowledgeVersion({
    ...command,
    effectiveFrom: new Date(Date.now() + 3600_000),
  });
  const check = async (reason: string) => {
    const facts = await withProfessionalKnowledgeAdminTransaction(pool, command, async (tx) => {
      const version = (await getProfessionalKnowledgeVersion(tx, command.versionId))!;
      const intervention = await resolveCurrentInterventionDefinition(
        tx,
        version.scope.interventionDefinitionRef!
      );
      return { version, intervention };
    });
    expect(facts.intervention.status).toBe('RESOLVED');
    expect(facts.version.scope.interventionDefinitionRef!.definitionId).toBe(row.id);
    expect(
      evaluateProfessionalKnowledgeLocalEligibility({
        ...facts,
        stage: 'PLANNING',
        ageBand: 'ADULT',
        locale: 'zh-CN',
        applicabilityFacts: [],
        exclusionFacts: [],
        riskLevel: 'LOW',
        sceneBinding: command.sceneBindingResolver!('v1'),
      })
    ).toEqual({ status: 'INELIGIBLE', reason });
  };
  await check('EFFECTIVE_WINDOW_FUTURE');
  await retireKnowledgeVersion({
    ...command,
    idempotencyKey: crypto.randomUUID(),
    expectedRevision: published.revision,
  });
  await check('NOT_PUBLISHED');
});

async function fivePersonReview() {
  const context = await reviewed();
  const { command, proof, qualificationResult, reviewer } = context;
  const approver = await actor();
  const approverQualification = {
    ...qualificationResult,
    qualificationRef: crypto.randomUUID(),
    reviewerIdentity: crypto.randomUUID(),
    reviewerAccountId: approver.accountId,
    reviewerPersonId: approver.personId,
  };
  Object.assign(proof, {
    staffAssignmentRef: approver.assignmentId,
    reviewerAccountId: approver.accountId,
    reviewerPersonId: approver.personId,
    qualificationRef: approverQualification.qualificationRef,
    reviewerIdentity: approverQualification.reviewerIdentity,
  });
  command.qualificationProvider = {
    resolve: async (req) =>
      req.reviewerPersonId === reviewer.personId ? qualificationResult : approverQualification,
  };
  return { ...context, approverQualification };
}

it('independent substantive reviewer, approver, publisher, definition author and knowledge author', async () => {
  const { command } = await fivePersonReview();
  expect((await releaseKnowledgeVersion(command)).lifecycleStatus).toBe('PUBLISHED');
});

it.each(['approval revalidation', 'after prepare'])(
  'audits only one denial when the substantive reviewer qualification expires during %s',
  async (phase) => {
    const context = await fivePersonReview();
    const { command, reviewer, qualificationResult, approverQualification, proof } = context;
    let cutoff: Date;
    let boundaries = 0;
    command.qualificationProvider = {
      async resolve(request) {
        if (request.reviewerPersonId !== reviewer.personId) return approverQualification;
        const { rows: [clock] } = await admin.query<{ deadline: Date }>(
          "SELECT clock_timestamp() + interval '2 seconds' AS deadline"
        );
        cutoff = clock!.deadline;
        return { ...qualificationResult, validTo: cutoff.toISOString() };
      },
    };
    const waitForExpiry = async (client: pg.Pool | pg.PoolClient) => {
      await client.query('SELECT pg_sleep_until($1::timestamptz)', [cutoff]);
      boundaries++;
    };
    if (phase === 'approval revalidation') {
      command.approvalProvider!.revalidate = async () => {
        await waitForExpiry(admin);
        return { status: 'RESOLVED', proof };
      };
    } else {
      command.pool = observeTransaction(async (tx, point) => {
        if (point === 'DEFINITION_PREPARE') await waitForExpiry(tx);
      });
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      await expect(releaseKnowledgeVersion(command)).rejects.toMatchObject({
        code: '42501',
        message: 'PROFESSIONAL_KNOWLEDGE_COMMIT_QUALIFICATION_INVALID',
      });
      expect(boundaries).toBe(attempt);
      expect(context.release).toHaveBeenCalledTimes(attempt);
      await assertUnchanged(context);
      const { rows } = await admin.query(
        `SELECT actor_account_id, metadata FROM business_audit_events
          WHERE resource_id=$1 AND event_type='PROFESSIONAL_KNOWLEDGE_AUTHORITY_DENIED'`,
        [command.versionId]
      );
      expect(rows).toEqual([{
        actor_account_id: command.accountId,
        metadata: {
          denialFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
          decisionCategory: 'INVALID',
          reasonCode: 'PROFESSIONAL_QUALIFICATION_INVALID',
          dependencyCategory: 'PROFESSIONAL_QUALIFICATION',
        },
      }]);
    }
  }
);

it.each([
  'disabled-reviewer',
  'disabled-publisher',
  'unknown-protection',
  'throw-protection',
  'unbound-after-lock',
  'changed-ref',
  'qualification-expired',
  'no-proof',
  'identity-change',
  'zero-read',
  'second-raw',
])('deny %s and verify all transaction deltas', async (mode) => {
  const ctx = await reviewed();
  const { command, reviewer, proof } = ctx;
  if (mode.startsWith('disabled-'))
    await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1", [
      mode === 'disabled-reviewer' ? reviewer.accountId : command.accountId,
    ]);
  if (mode === 'unknown-protection')
    command.definitionProtection = {
      async acquire() {
        return { status: 'UNAVAILABLE' };
      },
    };
  if (mode === 'throw-protection')
    command.definitionProtection = {
      async acquire() {
        throw new Error('TEST DEPENDENCY');
      },
    };
  if (mode === 'no-proof') delete command.approvalProvider;
  if (mode === 'changed-ref') Object.assign(proof, { sourceRefs: ['OTHER'] });
  if (mode === 'qualification-expired')
    Object.assign(ctx.qualificationResult, { validTo: new Date(0).toISOString() });
  if (mode === 'unbound-after-lock') {
    const first = command.sceneBindingResolver!;
    let calls = 0;
    command.sceneBindingResolver = (v) => (++calls === 1 ? first(v) : { ...first(v), refs: [] });
  }
  if (['identity-change', 'zero-read', 'second-raw'].includes(mode)) {
    const another = await (await creation()).submit();
    let crossed = false;
    command.pool = observeTransaction(async (tx, point) => {
      if (point !== 'DEFINITION_PREPARE') return;
      crossed = true;
      if (mode === 'identity-change')
        await tx.query("SELECT set_config('app.account_id',$1,true)", [reviewer.accountId]);
      if (mode === 'second-raw')
        await tx.query(
          "UPDATE intervention_definitions SET definition_state='CURRENT',revision=revision+1 WHERE id=$1",
          [another.id]
        );
      if (mode === 'zero-read')
        await tx.query(
          "UPDATE intervention_definitions SET definition_state='RETIRED',retired_at=clock_timestamp(),revision=revision+1 WHERE id=$1",
          [ctx.row.id]
        );
    });
    await expect(releaseKnowledgeVersion(command)).rejects.toThrow();
    expect(crossed).toBe(true);
    expect((await state(another.id)).definition_state).toBe('CANDIDATE');
  } else await expect(releaseKnowledgeVersion(command)).rejects.toThrow();
  await assertUnchanged(ctx);
});
