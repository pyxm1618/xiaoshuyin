import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../apps/server/api/src/app.js';
import {
  consumeProfessionalKnowledge,
  withVerifiedProfessionalKnowledgeConsumption,
  type ProfessionalKnowledgeConsumptionDependencies,
} from '../apps/server/api/src/services/professional-knowledge-consumption.js';
import { createAdminPool } from './setup/db.js';
import { createSafetyFixture, type SafetyFixture } from './setup/safety.js';
import { createConsentRequest, createMember, grantConsent, revokeConsent } from './setup/api.js';
import { authorize } from '../packages/authorization/src/authorize.js';
import { withProfessionalKnowledgeAdminTransaction, withRlsTransaction } from '../apps/server/api/src/db/tx.js';
import { releaseKnowledgeVersion } from '../apps/server/api/src/services/professional-knowledge.js';
import {
  getProfessionalKnowledgeVersion,
  readProfessionalKnowledgeAdminStaffWindow,
  retireProfessionalKnowledgeVersion,
  verifyProfessionalKnowledgeConsumption,
} from '../packages/domain/src/professional-knowledge-repository.js';
import {
  hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  type ProfessionalApprovalProof,
} from '../packages/domain/src/professional-knowledge.js';

function decision(overrides: Record<string, unknown> = {}) {
  return authorize({
    actor: { accountId: 'a1', personId: 'p1' },
    product: 'V1',
    family: { familyId: 'f1' },
    case: { caseId: 'c1' },
    resource: { type: 'CASE', familyId: 'f1', caseId: 'c1' },
    action: 'CASE_READ_PROFESSIONAL_KNOWLEDGE',
    purpose: 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION',
    facts: {
      membership: true,
      familyCreatedByPersonId: 'p1',
      actorAgeBand: 'ADULT',
      guardianPersonId: null,
      targetIsFamilyMember: false,
      familyId: 'f1',
    },
    ...overrides,
  } as any);
}

describe('family Professional Knowledge consumption authorization', () => {
  it('allows only exact Family/Case manager consumption context', () => {
    expect(decision().decision).toBe('ALLOW');
  });

  it.each([
    ['wrong purpose', { purpose: 'FAMILY_MANAGEMENT' }],
    ['wrong family', { resource: { type: 'CASE', familyId: 'f2', caseId: 'c1' } }],
    ['wrong case', { resource: { type: 'CASE', familyId: 'f1', caseId: 'c2' } }],
    ['missing case', { case: null }],
  ])('fails closed for %s', (_label, patch) => {
    expect(decision(patch).decision).toBe('DENY');
  });

  it('does not grant any Professional Knowledge administration action', () => {
    expect(
      authorize({
        actor: { accountId: 'a1', personId: 'p1' },
        product: 'V1',
        family: { familyId: 'f1' },
        case: null,
        resource: { type: 'FAMILY', familyId: 'f1' },
        action: 'MEMBER_UPDATE',
        purpose: 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION',
        facts: {
          membership: true,
          familyCreatedByPersonId: 'p1',
          actorAgeBand: 'ADULT',
          guardianPersonId: null,
          targetIsFamilyMember: true,
          familyId: 'f1',
        },
      }).decision
    ).toBe('DENY');
  });
});


describe('family Professional Knowledge consumption full gate composition', () => {
  const featureCode = 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION';
  let app: Awaited<ReturnType<typeof buildApp>>;
  let admin: pg.Pool;
  let fixture: SafetyFixture;
  let migrator: pg.Client;
  let owner: Awaited<ReturnType<SafetyFixture['login']>>;
  let outsider: Awaited<ReturnType<SafetyFixture['login']>>;
  let familyId = '';
  let caseId = '';
  let targetPersonId = '';
  let consentId = '';
  let under14PersonId = '';
  let knowledgeId = '';
  let versionId = '';
  let contentHash = '';
  let sourceSetHash = '';
  let policyVersion = 0;

  async function publishPolicy(applicability: 'NOT_APPLICABLE' | 'UNKNOWN') {
    const expected = policyVersion === 0 ? null : policyVersion;
    policyVersion += 1;
    await migrator.query(
      'SELECT app.publish_compliance_feature_policy($1,\'v1\',$2,$3,$4,\'BASELINE\',\'BASELINE\',\'BASELINE\',\'BASELINE\',$5,$6,now() - interval \'1 second\',\'migration:slice17-consumption-test\')',
      [
        featureCode,
        expected,
        policyVersion,
        applicability,
        applicability === 'UNKNOWN' ? null : 'Slice 17 reviewed test basis',
        applicability === 'UNKNOWN' ? null : 'evidence://slice17/consumption',
      ]
    );
  }

  function deps(
    overrides: Partial<ProfessionalKnowledgeConsumptionDependencies> = {}
  ): ProfessionalKnowledgeConsumptionDependencies {
    return {
      async resolveApproval() {
        return { status: 'VALID', proof: {} as never };
      },
      async resolveEligibilityFacts() {
        return {
          stage: 'ASSESSMENT',
          ageBand: 'MINOR_14_17',
          locale: 'zh-CN',
          applicabilityFacts: ['sleep-impact'],
          exclusionFacts: [],
          riskLevel: 'LOW',
        };
      },
      resolveSceneBinding(scenePackageVersion) {
        return {
          status: 'RESOLVED',
          sceneCode: 'DIGITAL_USE',
          scenePackageVersion,
          refs: [{
            knowledgeId,
            semanticVersion: '1.0.0',
            contentHash,
            sourceSetHash,
          }],
        };
      },
      ...overrides,
    };
  }

  async function createKnowledge(input: {
    lifecycle?: 'CANDIDATE' | 'PUBLISHED' | 'RETIRED';
    reviewState?: 'PENDING' | 'CURRENT' | 'NEEDS_REVIEW';
    validityState?: 'UNKNOWN' | 'VALID' | 'INVALID';
    scenePackageVersion?: string;
    multipleScopeValues?: boolean;
  } = {}) {
    const key = 'consume-' + crypto.randomUUID();
    const item = await admin.query<{ id: string }>(
      'INSERT INTO professional_knowledge_items (knowledge_key, created_by_account_id, created_by_person_id) VALUES ($1,$2,$3) RETURNING id',
      [key, owner.accountId, owner.personId]
    );
    const lifecycle = input.lifecycle ?? 'PUBLISHED';
    const releasedAt = lifecycle === 'CANDIDATE' ? null : new Date('2026-11-01T00:00:00Z');
    const content = { body: 'bounded professional knowledge' };
    const source = {
      sourceRef: 'source:' + key,
      sourceVersion: '1',
      sourceHash: 'c'.repeat(64),
      locator: null,
      metadata: {},
    };
    const ch = hashProfessionalKnowledgeContent(content);
    const sh = hashProfessionalKnowledgeSourceSet([source]);
    const scope = {
      product: 'V1',
      sceneCode: 'DIGITAL_USE',
      scenePackageVersion: input.scenePackageVersion ?? 'v-test',
      stages: input.multipleScopeValues ? ['ASSESSMENT', 'REVIEW'] : ['ASSESSMENT'],
      ageBands: input.multipleScopeValues ? ['MINOR_14_17', 'ADULT'] : ['MINOR_14_17'],
      applicability: ['sleep-impact'],
      exclusions: ['acute-risk'],
      riskLevels: ['LOW'],
      locale: 'zh-CN',
    };
    const version = await admin.query<{ id: string }>(
      'INSERT INTO professional_knowledge_versions (knowledge_id, semantic_version, lifecycle_status, review_state, validity_state, content, content_hash, source_set_hash, scope_metadata, locale, released_at, effective_from, created_by_account_id, created_by_person_id) VALUES ($1,\'1.0.0\',$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,\'zh-CN\',$9,$9,$10,$11) RETURNING id',
      [
        item.rows[0]!.id,
        lifecycle,
        input.reviewState ?? 'CURRENT',
        input.validityState ?? 'VALID',
        JSON.stringify(content),
        ch,
        sh,
        JSON.stringify(scope),
        releasedAt,
        owner.accountId,
        owner.personId,
      ]
    );
    await admin.query(
      'INSERT INTO professional_knowledge_sources (knowledge_version_id, knowledge_revision, ordinal, source_ref, source_version, source_hash, snapshot_metadata) VALUES ($1,1,1,$2,\'1\',$3,\'{}\'::jsonb)',
      [version.rows[0]!.id, source.sourceRef, source.sourceHash]
    );
    return {
      knowledgeId: item.rows[0]!.id,
      versionId: version.rows[0]!.id,
      contentHash: ch,
      sourceSetHash: sh,
    };
  }

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    admin = createAdminPool();
    fixture = createSafetyFixture({
      app,
      admin,
      prefix: 'S17CON_' + Date.now() + '_',
      displayLabel: 'S17CON',
    });
    migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
    await migrator.connect();

    owner = await fixture.login('owner');
    outsider = await fixture.login('outsider');
    familyId = await fixture.createFamily(owner, 'main');
    await fixture.createFamily(outsider, 'other');
    caseId = (await fixture.createCase(owner, 'case')).id;

    const request = await createConsentRequest(app, owner.token, 's17-consume');
    expect(request.statusCode).toBe(201);
    const grant = await grantConsent(app, owner.token, 's17-consume', request.json().requestId);
    expect(grant.statusCode).toBe(201);
    consentId = grant.json().id as string;

    const member = await createMember(app, owner.token, familyId, 's17-child', {
      ageBand: 'UNDER_14',
      ageBandSource: 'GUARDIAN_RELAY',
      guardianConsentId: consentId,
    });
    expect(member.statusCode).toBe(201);
    under14PersonId = member.json().personId as string;

    const teen = await createMember(app, owner.token, familyId, 's17-teen', {
      ageBand: 'MINOR_14_17',
      ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(teen.statusCode, teen.body).toBe(201);
    targetPersonId = teen.json().personId as string;

    await publishPolicy('NOT_APPLICABLE');

    const knowledge = await createKnowledge();
    knowledgeId = knowledge.knowledgeId;
    versionId = knowledge.versionId;
    contentHash = knowledge.contentHash;
    sourceSetHash = knowledge.sourceSetHash;
  }, 120_000);

  afterAll(async () => {
    await admin?.query('DELETE FROM professional_knowledge_approval_evidence WHERE knowledge_version_id IN (SELECT id FROM professional_knowledge_versions WHERE created_by_account_id=$1)', [owner?.accountId]).catch(() => undefined);
    await admin?.query('DELETE FROM professional_knowledge_review_evidence WHERE knowledge_version_id IN (SELECT id FROM professional_knowledge_versions WHERE created_by_account_id=$1)', [owner?.accountId]).catch(() => undefined);
    await admin?.query('DELETE FROM professional_knowledge_sources WHERE knowledge_version_id IN (SELECT id FROM professional_knowledge_versions WHERE created_by_account_id=$1)', [owner?.accountId]).catch(() => undefined);
    await admin?.query('DELETE FROM professional_knowledge_versions WHERE created_by_account_id=$1', [owner?.accountId]).catch(() => undefined);
    await admin?.query('DELETE FROM professional_knowledge_items WHERE created_by_account_id=$1', [owner?.accountId]).catch(() => undefined);
    await admin?.query('UPDATE compliance_feature_policies SET superseded_by_policy_id=NULL WHERE feature_code=$1', [featureCode]).catch(() => undefined);
    await admin?.query('DELETE FROM compliance_feature_policies WHERE feature_code=$1', [featureCode]).catch(() => undefined);
    await migrator?.end().catch(() => undefined);
    await fixture?.cleanup();
    await fixture?.close();
    await admin?.end().catch(() => undefined);
    await app?.close();
  }, 120_000);

  it('delivers only an authorized exact eligible version with Consent Compliance and Safety passing', async () => {
    const result = await consumeProfessionalKnowledge({
      pool: fixture.pool,
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId,
      targetPersonId,
      versionId,
      dependencies: deps(),
    });
    expect(result).toEqual({
      versionId,
      semanticVersion: '1.0.0',
      content: { body: 'bounded professional knowledge' },
    });
  });

  async function publishConsumptionControl() {
    const reviewer = await fixture.login(`consumption-reviewer-${crypto.randomUUID()}`);
    const { rows: [assignment] } = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
       VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp() - interval '1 minute')
       RETURNING id`,
      [reviewer.accountId, reviewer.personId],
    );
    const candidate = await createKnowledge({ lifecycle: 'CANDIDATE', multipleScopeValues: true });
    const reviewerActor = { accountId: reviewer.accountId, assignmentId: assignment!.id };
    const version = await withProfessionalKnowledgeAdminTransaction(fixture.pool, reviewerActor,
      (tx) => getProfessionalKnowledgeVersion(tx, candidate.versionId));
    expect(version).not.toBeNull();

    const scope = {
      product: version!.scope.product, sceneCode: version!.scope.sceneCode,
      scenePackageVersion: version!.scope.scenePackageVersion, stages: version!.scope.stages,
      ageBands: version!.scope.ageBands, locale: version!.scope.locale,
    };
    const now = Date.now();
    const qualification = {
      status: 'RESOLVED' as const,
      qualificationRef: 'synthetic-consumption-qualification',
      reviewerIdentity: 'synthetic-consumption-reviewer',
      reviewerAccountId: reviewer.accountId,
      reviewerPersonId: reviewer.personId,
      scope,
      validFrom: new Date(now - 120_000).toISOString(),
      validTo: new Date(now + 300_000).toISOString(),
    };
    const proof: ProfessionalApprovalProof = {
      proofId: `consumption-proof-${crypto.randomUUID()}`,
      knowledgeId: candidate.knowledgeId,
      semanticVersion: version!.semanticVersion,
      contentHash: candidate.contentHash,
      sourceSetHash: candidate.sourceSetHash,
      semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version!),
      sourceRefs: version!.sources.map(({ sourceRef }) => sourceRef),
      scope,
      reviewerIdentity: qualification.reviewerIdentity,
      reviewerAccountId: reviewer.accountId,
      reviewerPersonId: reviewer.personId,
      staffAssignmentRef: assignment!.id,
      staffCapability: 'PROFESSIONAL_REVIEW',
      qualificationRef: qualification.qualificationRef,
      qualificationScope: qualification.scope,
      approvalStatus: 'APPROVED',
      publicationStatus: 'EFFECTIVE',
      reviewedAt: new Date(now - 60_000).toISOString(),
      effectiveFrom: new Date(now - 30_000).toISOString(),
      effectiveTo: new Date(now + 600_000).toISOString(),
    };
    const release = await releaseKnowledgeVersion({
      pool: fixture.pool,
      accountId: reviewer.accountId,
      personId: reviewer.personId,
      assignmentId: assignment!.id,
      idempotencyKey: `release-${proof.proofId}`,
      versionId: candidate.versionId,
      expectedRevision: version!.revision,
      approvalProofId: proof.proofId,
      approvalProvider: {
        async resolve() { return { status: 'RESOLVED', proof }; },
        async revalidate() { return { status: 'RESOLVED', proof }; },
      },
      qualificationProvider: { async resolve() { return qualification; } },
      sceneBindingResolver(scenePackageVersion) {
        return {
          status: 'RESOLVED',
          sceneCode: scope.sceneCode,
          scenePackageVersion,
          refs: [{
            knowledgeId: candidate.knowledgeId, semanticVersion: proof.semanticVersion,
            contentHash: proof.contentHash, sourceSetHash: proof.sourceSetHash,
          }],
        };
      },
    });
    expect(release.lifecycleStatus).toBe('PUBLISHED');

    return { reviewer, assignment: assignment!, candidate, qualification, proof, release, scope, now };
  }

  it('binds the current Case and consumed publication proof to live Reviewer authority', async () => {
    const { reviewer, assignment, candidate, qualification, proof, release, scope, now } =
      await publishConsumptionControl();
    const familyContext = {
      accountId: owner.accountId, personId: owner.personId, familyId,
      purpose: 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION',
      isolationLevel: 'REPEATABLE READ' as const,
    };
    const bind = (args: unknown[], context = familyContext) => withRlsTransaction(fixture.pool, context,
      async (tx) => {
        const readContext = async () => (await tx.query(
          'SELECT current_user, app_account_id(), app_person_id(), app_family_id(), app_current_purpose()',
        )).rows;
        const before = await readContext();
        expect(before[0].current_user).toBe('xiaoshuyin_app');
        const { rows } = await tx.query(
          'SELECT valid, valid_until FROM app.verify_professional_knowledge_consumption($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
          args,
        );
        expect(await readContext()).toEqual(before);
        return rows[0];
      });
    const args = [
      caseId, candidate.versionId, release.revision, proof.proofId, proof.semanticBindingHash,
      proof.reviewerAccountId, proof.reviewerPersonId, proof.reviewerIdentity, proof.staffAssignmentRef,
      proof.qualificationRef, proof.qualificationScope, proof.scope, qualification.validFrom, qualification.validTo,
    ];
    await expect(bind(args)).resolves.toEqual({ valid: true, valid_until: new Date(qualification.validTo) });
    const equivalentScope = {
      ...scope,
      stages: ['REVIEW', 'ASSESSMENT', 'ASSESSMENT'],
      ageBands: ['ADULT', 'MINOR_14_17'],
    };
    const equivalentArgs = [...args];
    equivalentArgs[10] = equivalentScope;
    equivalentArgs[11] = equivalentScope;
    await expect(bind(equivalentArgs)).resolves.toEqual({ valid: true, valid_until: new Date(qualification.validTo) });
    await withRlsTransaction(fixture.pool, familyContext, async (tx) => {
      const published = await getProfessionalKnowledgeVersion(tx, candidate.versionId);
      expect(published?.revision).toBe(release.revision);
      await expect(verifyProfessionalKnowledgeConsumption(tx, {
        caseId, version: published!, proof, qualification,
      })).resolves.toEqual({ valid: true, validUntil: new Date(qualification.validTo) });
      const { rows } = await tx.query('SELECT id FROM staff_assignments WHERE id=$1', [assignment!.id]);
      expect(rows).toEqual([]);
      const evidence = await tx.query(
        'SELECT id FROM professional_knowledge_approval_evidence WHERE approval_proof_ref=$1',
        [proof.proofId],
      );
      expect(evidence.rows).toEqual([]);
      const command = await tx.query(`
        SELECT owner.rolname, owner.rolsuper, owner.rolbypassrls, command.prosecdef,
               NOT EXISTS (
                 SELECT 1 FROM aclexplode(COALESCE(command.proacl, acldefault('f', command.proowner)))
                 WHERE grantee=0 AND privilege_type='EXECUTE'
               ) AS private_execute
        FROM pg_proc command
        JOIN pg_namespace namespace ON namespace.oid=command.pronamespace
        JOIN pg_roles owner ON owner.oid=command.proowner
        WHERE namespace.nspname='app' AND command.proname='verify_professional_knowledge_consumption'
      `);
      expect(command.rows).toEqual([{
        rolname: 'xiaoshuyin_migrator', rolsuper: false, rolbypassrls: false, prosecdef: true, private_execute: true,
      }]);
    });
    const denied = { valid: false, valid_until: null };
    for (const [index, value] of [
      [0, crypto.randomUUID()], [1, crypto.randomUUID()], [2, release.revision + 1],
      [3, 'wrong-proof'], [4, 'd'.repeat(64)], [5, crypto.randomUUID()], [6, crypto.randomUUID()],
      [7, 'wrong-reviewer'], [8, crypto.randomUUID()], [9, 'wrong-qualification'],
      [10, { ...scope, scenePackageVersion: 'wrong' }],
      [11, { ...scope, scenePackageVersion: 'wrong' }],
      [12, new Date(now + 60_000).toISOString()], [13, new Date(now - 1_000).toISOString()],
    ] as const) {
      const mismatch = [...args];
      mismatch[index] = value;
      await expect(bind(mismatch)).resolves.toEqual(denied);
    }
    await expect(bind(args, { ...familyContext, purpose: 'FAMILY_MANAGEMENT' })).resolves.toEqual(denied);
    await admin.query('INSERT INTO family_members (family_id, person_id) VALUES ($1,$2)', [familyId, outsider.personId]);
    await expect(bind(args, { ...familyContext, accountId: outsider.accountId, personId: outsider.personId }))
      .resolves.toEqual(denied);
    await admin.query(`UPDATE accounts SET status='DISABLED' WHERE id=$1`, [reviewer.accountId]);
    await expect(bind(args)).resolves.toEqual(denied);
    await admin.query(`UPDATE accounts SET status='ACTIVE' WHERE id=$1`, [reviewer.accountId]);
    await admin.query(
      'UPDATE staff_assignments SET revoked_at=clock_timestamp(), revoked_by_account_id=$2 WHERE id=$1',
      [assignment!.id, reviewer.accountId],
    );
    await expect(bind(args)).resolves.toEqual(denied);
  });

  it('bounds the ADMIN decision by the writer and exact published reviewer Staff windows', async () => {
    const { reviewer, assignment, candidate, proof, release } = await publishConsumptionControl();
    const writer = await fixture.login(`consumption-writer-${crypto.randomUUID()}`);
    const { rows: [writerAssignment] } = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments (account_id, person_id, capability, scope_type, granted_by_account_id)
       VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1) RETURNING id`,
      [writer.accountId, writer.personId],
    );
    const context = { accountId: writer.accountId, assignmentId: writerAssignment.id };
    const commands = await admin.query(`
      SELECT command.proname, command.prosecdef, owner.rolname, owner.rolbypassrls,
             array_agg(grantee.rolname::text ORDER BY grantee.rolname) AS execute_roles
        FROM pg_proc command
        JOIN pg_namespace namespace ON namespace.oid=command.pronamespace
        JOIN pg_roles owner ON owner.oid=command.proowner
        CROSS JOIN LATERAL aclexplode(command.proacl) grant_row
        LEFT JOIN pg_roles grantee ON grantee.oid=grant_row.grantee
       WHERE namespace.nspname='app' AND command.proname IN (
         'read_professional_knowledge_admin_staff_window',
         'verify_professional_knowledge_publication_binding'
       ) AND grant_row.privilege_type='EXECUTE'
       GROUP BY command.proname, command.prosecdef, owner.rolname, owner.rolbypassrls
       ORDER BY command.proname
    `);
    expect(commands.rows).toEqual([
      {
        proname: 'read_professional_knowledge_admin_staff_window', prosecdef: false,
        rolname: 'xiaoshuyin_migrator', rolbypassrls: false, execute_roles: ['xiaoshuyin_app', 'xiaoshuyin_migrator'],
      },
      {
        proname: 'verify_professional_knowledge_publication_binding', prosecdef: true,
        rolname: 'xiaoshuyin_migrator', rolbypassrls: false, execute_roles: ['xiaoshuyin_app', 'xiaoshuyin_migrator'],
      },
    ]);
    const proofArgs = [
      candidate.versionId, release.revision, proof.proofId, proof.semanticBindingHash,
      proof.reviewerAccountId, proof.reviewerPersonId, proof.reviewerIdentity, proof.staffAssignmentRef,
      proof.qualificationRef, proof.qualificationScope, proof.scope,
    ];
    const decide = async (tx: pg.PoolClient, args = proofArgs) => {
      const readContext = async () => (await tx.query(`
        SELECT session_user, app_account_id(), app_person_id(), app_current_purpose(),
               current_setting('app.professional_review_assignment_id', true) AS writer,
               current_setting('app.professional_review_target_assignment_id', true) AS reviewer
      `)).rows;
      const before = await readContext();
      const { rows } = await tx.query(
        'SELECT valid, checked_at, valid_until FROM app.read_professional_knowledge_admin_staff_window($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        args,
      );
      expect(await readContext()).toEqual(before);
      expect(rows).toHaveLength(1);
      return rows[0];
    };
    const read = (args = proofArgs) =>
      withProfessionalKnowledgeAdminTransaction(fixture.pool, context, (tx) => decide(tx, args));
    const soon = new Date(Date.now() + 60_000);
    const later = new Date(Date.now() + 120_000);
    const setWindows = async (writerEnd: Date | null, reviewerEnd: Date | null) => {
      await admin.query('UPDATE staff_assignments SET valid_until=$2 WHERE id=$1', [writerAssignment.id, writerEnd]);
      await admin.query('UPDATE staff_assignments SET valid_until=$2 WHERE id=$1', [assignment.id, reviewerEnd]);
    };
    for (const [writerEnd, reviewerEnd, expectedEnd] of [
      [null, null, null],
      [soon, later, soon],
      [later, soon, soon],
      [null, later, later],
      [soon, null, soon],
    ] as const) {
      await setWindows(writerEnd, reviewerEnd);
      const clock = await admin.query('SELECT clock_timestamp() AS now');
      const result = await read();
      expect(result).toEqual({ valid: true, checked_at: expect.any(Date), valid_until: expectedEnd });
      expect(result.checked_at.getTime()).toBeGreaterThanOrEqual(clock.rows[0].now.getTime());
    }
    await withProfessionalKnowledgeAdminTransaction(fixture.pool, context, async (tx) => {
      const version = await getProfessionalKnowledgeVersion(tx, candidate.versionId);
      expect(version).not.toBeNull();
      await expect(readProfessionalKnowledgeAdminStaffWindow(tx, { version: version!, proof }))
        .resolves.toEqual({ status: 'RESOLVED', checkedAt: expect.any(Date), validUntil: soon });
      const keys = [
        `AUTH_ACCOUNT:${writer.accountId}`, `AUTH_ROW:${writerAssignment.id}`,
        `AUTH_ACCOUNT:${reviewer.accountId}`, `AUTH_ROW:${assignment.id}`,
      ];
      for (const key of keys) {
        const { rows } = await admin.query(
          'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', [key],
        );
        expect(rows).toEqual([{ acquired: false }]);
      }
      await expect(readProfessionalKnowledgeAdminStaffWindow(tx, {
        version: version!, proof: { ...proof, proofId: 'different-proof' },
      })).resolves.toEqual({ status: 'INVALID' });
      await tx.query('SAVEPOINT authority_dependency');
      await expect(tx.query('SELECT 1 / 0')).rejects.toMatchObject({ code: '22012' });
      await expect(readProfessionalKnowledgeAdminStaffWindow(tx, { version: version!, proof }))
        .resolves.toEqual({ status: 'UNAVAILABLE' });
      await tx.query('ROLLBACK TO SAVEPOINT authority_dependency');
    });

    const denied = { valid: false, checked_at: null, valid_until: null };
    for (const [index, mismatch] of [[1, release.revision - 1], [2, 'different-proof'], [7, writerAssignment.id]] as const) {
      const args = [...proofArgs];
      args[index] = mismatch;
      await expect(read(args)).resolves.toEqual(denied);
    }

    await withRlsTransaction(fixture.pool, {
      accountId: owner.accountId, personId: owner.personId, familyId,
      purpose: 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION', isolationLevel: 'REPEATABLE READ',
    }, async (tx) => {
      await expect(decide(tx)).resolves.toEqual(denied);
    });

    const whileWaitingForReviewer = async (
      reviewerAccountId: string, args: typeof proofArgs, changeAuthority: (tx: pg.PoolClient) => Promise<unknown>,
    ) => {
      const blocker = await admin.connect();
      return withProfessionalKnowledgeAdminTransaction(fixture.pool, context, async (tx) => {
        await blocker.query('BEGIN');
        await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended('AUTH_ACCOUNT:' || $1, 0))", [
          reviewerAccountId,
        ]);
        const waitingDecision = decide(tx, args);
        try {
          await blocker.query(`DO $wait$
            BEGIN
              FOR attempt IN 1..200 LOOP
                EXIT WHEN EXISTS (
                  SELECT 1 FROM pg_stat_activity
                  WHERE usename = 'xiaoshuyin_app' AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
                );
                IF attempt = 200 THEN RAISE EXCEPTION 'expected reviewer authority lock wait'; END IF;
                PERFORM pg_stat_clear_snapshot();
                PERFORM pg_sleep(0.005);
              END LOOP;
            END
          $wait$`);
          await changeAuthority(blocker);
        } finally {
          await blocker.query('COMMIT');
        }
        return waitingDecision;
      }).finally(() => blocker.release());
    };

    const delayedReviewer = new Date(Date.now() + 600);
    await setWindows(null, delayedReviewer);
    await expect(whileWaitingForReviewer(reviewer.accountId, proofArgs, (blocker) =>
      blocker.query('SELECT pg_sleep_until($1)', [delayedReviewer]),
    )).resolves.toEqual(denied);
    await setWindows(null, null);

    const retired = await publishConsumptionControl();
    const retiredProof = retired.proof;
    const retiredProofArgs = [
      retired.candidate.versionId, retired.release.revision, retiredProof.proofId, retiredProof.semanticBindingHash,
      retiredProof.reviewerAccountId, retiredProof.reviewerPersonId, retiredProof.reviewerIdentity,
      retiredProof.staffAssignmentRef, retiredProof.qualificationRef, retiredProof.qualificationScope, retiredProof.scope,
    ];
    await expect(whileWaitingForReviewer(retired.reviewer.accountId, retiredProofArgs, (blocker) =>
      retireProfessionalKnowledgeVersion(blocker, {
        versionId: retired.candidate.versionId, expectedRevision: retired.release.revision,
      }),
    )).resolves.toEqual(denied);

    await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1", [reviewer.accountId]);
    await expect(read()).resolves.toEqual(denied);
    await admin.query("UPDATE accounts SET status='ACTIVE' WHERE id=$1", [reviewer.accountId]);
    await admin.query(
      'UPDATE staff_assignments SET revoked_at=clock_timestamp(), revoked_by_account_id=$2 WHERE id=$1',
      [assignment.id, reviewer.accountId],
    );
    await expect(read()).resolves.toEqual(denied);
  });

  it('rebinds the whole cohort after releasing the DB transaction for Approval and Qualification', async () => {
    const first = await publishConsumptionControl();
    const second = await publishConsumptionControl();
    const controls = [first, second];
    const shortProofEnd = new Date(Date.now() + 120_000).toISOString();
    let firstProofEnd = shortProofEnd;
    let secondProofEnd = second.proof.effectiveTo!;
    const proofEndFor = (control: typeof first) =>
      control === first ? firstProofEnd : secondProofEnd;
    const pool = new pg.Pool({
      connectionString: process.env['DATABASE_URL'],
      max: 1,
      connectionTimeoutMillis: 1_000,
    });
    let calls = 0;
    let unavailable = false;
    const invalidApprovalFor = new Set<string>();
    let qualificationUnavailable = false;
    let approvalTransportFailureFor: string | undefined;
    const invalidQualificationFor = new Set<string>();
    let proofRefOverride: { versionId: string; proofId: string } | undefined;
    let qualificationWindow: Partial<{ validFrom: string; validTo: string | null }> = {};
    let secondStage = 'ASSESSMENT';
    let dropCandidate = false;
    let driftScene = false;
    let onApproval: (() => Promise<void>) | undefined;
    let onQualification: (() => Promise<void>) | undefined;
    const input = {
      pool,
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId,
      targetPersonId,
      async loadCandidates() {
        return {
          targetPersonId,
          sceneCode: first.scope.sceneCode,
          scenePackageVersion: driftScene ? 'different-scene-package' : first.scope.scenePackageVersion,
          versionIds: (dropCandidate && calls > 0 ? [first] : controls).map(({ candidate }) => candidate.versionId),
        };
      },
      dependencies: {
        ...deps(),
        async resolveEligibilityFacts(tx: pg.PoolClient, request: Parameters<
          ProfessionalKnowledgeConsumptionDependencies['resolveEligibilityFacts']
        >[1]) {
          const facts = await deps().resolveEligibilityFacts(tx, request);
          return request.version.id === second.candidate.versionId ? { ...facts, stage: secondStage } : facts;
        },
        resolveSceneBinding(scenePackageVersion: string) {
          return {
            status: 'RESOLVED' as const, sceneCode: first.scope.sceneCode, scenePackageVersion,
            refs: controls.map(({ proof }) => ({
              knowledgeId: proof.knowledgeId, semanticVersion: proof.semanticVersion,
              contentHash: proof.contentHash, sourceSetHash: proof.sourceSetHash,
            })),
          };
        },
        approvalProvider: {
          async resolve(request: { knowledgeId: string }) {
            await pool.query('SELECT 1');
            calls += 1;
            await onApproval?.();
            if (unavailable) return { status: 'UNAVAILABLE' as const, reason: 'TEST_TRANSPORT' };
            const control = controls.find(({ proof }) => proof.knowledgeId === request.knowledgeId)!;
            if (approvalTransportFailureFor === control.candidate.versionId) {
              throw new Error('synthetic Approval transport failure');
            }
            if (invalidApprovalFor.has(control.candidate.versionId)) {
              return { status: 'INVALID' as const, reason: 'TEST_APPROVAL_INVALID' };
            }
            return {
              status: 'RESOLVED' as const,
              proof: { ...control.proof, proofId: proofRefOverride?.versionId === control.candidate.versionId
                ? proofRefOverride.proofId : control.proof.proofId, effectiveTo: proofEndFor(control) },
            };
          },
          async revalidate() { throw new Error('This fixture begins with an unresolved proof reference'); },
        },
        qualificationProvider: {
          async resolve(request: { reviewerAccountId: string }) {
            await pool.query('SELECT 1');
            await onQualification?.();
            if (qualificationUnavailable) {
              return { status: 'UNAVAILABLE' as const, reason: 'TEST_QUALIFICATION' };
            }
            const control = controls.find(({ reviewer }) => reviewer.accountId === request.reviewerAccountId)!;
            if (invalidQualificationFor.has(control.reviewer.accountId)) {
              return { status: 'INVALID' as const, reason: 'TEST_QUALIFICATION_INVALID' };
            }
            return { ...control.qualification, ...qualificationWindow };
          },
        },
      },
    };

    try {
      const consume = () => withVerifiedProfessionalKnowledgeConsumption(input, async (tx, admission) => {
        const { rows: [row] } = await tx.query("SELECT current_setting('transaction_isolation') AS isolation");
        expect(row.isolation).toBe('repeatable read');
        return admission;
      });
      await expect(withVerifiedProfessionalKnowledgeConsumption(
        { ...input, caseId: crypto.randomUUID() }, async () => null,
      )).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      expect(calls).toBe(0);
      const admitted = await consume();
      expect(admitted.versions.map(({ id }) => id).sort())
        .toEqual(controls.map(({ candidate }) => candidate.versionId).sort());
      expect(admitted.validUntil).toEqual(new Date(shortProofEnd));
      expect(calls).toBe(2);

      invalidApprovalFor.add(second.candidate.versionId);
      const mixedApproval = await consume();
      expect(mixedApproval.versions.map(({ id }) => id)).toEqual([first.candidate.versionId]);
      expect(mixedApproval.authorityFingerprint).toMatch(/^[a-f0-9]{64}$/);
      await expect(consume()).resolves.toMatchObject({ authorityFingerprint: mixedApproval.authorityFingerprint });
      expect(mixedApproval.authorityFingerprint).not.toBe(admitted.authorityFingerprint);
      secondStage = 'PLAN';
      const locallyRejected = await consume();
      expect(locallyRejected.versions.map(({ id }) => id)).toEqual([first.candidate.versionId]);
      expect(locallyRejected.authorityFingerprint).not.toBe(mixedApproval.authorityFingerprint);
      secondStage = 'ASSESSMENT';
      invalidApprovalFor.add(first.candidate.versionId);
      await expect(consume()).resolves.toMatchObject({ versions: [] });
      invalidApprovalFor.clear();

      invalidQualificationFor.add(second.reviewer.accountId);
      secondProofEnd = new Date(Date.now() + 60_000).toISOString();
      await expect(consume()).resolves.toMatchObject({
        versions: [{ id: first.candidate.versionId }],
        validUntil: new Date(secondProofEnd),
      });
      secondProofEnd = second.proof.effectiveTo!;
      proofRefOverride = { versionId: second.candidate.versionId, proofId: 'different-publication-proof' };
      await expect(consume()).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      proofRefOverride = undefined;
      invalidQualificationFor.add(first.reviewer.accountId);
      await expect(consume()).resolves.toMatchObject({ versions: [] });
      invalidQualificationFor.clear();

      invalidApprovalFor.add(second.candidate.versionId);
      approvalTransportFailureFor = first.candidate.versionId;
      await expect(consume()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      approvalTransportFailureFor = undefined;

      proofRefOverride = { versionId: first.candidate.versionId, proofId: 'different-publication-proof' };
      await expect(consume()).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      proofRefOverride = undefined;

      calls = 0;
      dropCandidate = true;
      await expect(consume()).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      dropCandidate = false;
      invalidApprovalFor.clear();

      for (const [label, window] of [
        ['malformed start', { validFrom: 'invalid-timestamp' }],
        ['malformed end', { validTo: 'invalid-timestamp' }],
        ['PostgreSQL-incompatible year', { validFrom: '0000-01-01T00:00:00Z' }],
        ['PostgreSQL-incompatible offset', { validTo: '2099-01-01T00:00:00+16:00' }],
      ] as const) {
        qualificationWindow = window;
        await expect.soft(consume(), label).rejects.toMatchObject({ statusCode: 404, code: 'RESOURCE_NOT_FOUND' });
      }
      qualificationWindow = { validTo: null };
      await expect(consume()).resolves.toMatchObject({ validUntil: new Date(shortProofEnd) });
      qualificationWindow = {};

      let callbackStarted = false;
      onApproval = async () => {
        onApproval = undefined;
        firstProofEnd = new Date(Date.now() + 500).toISOString();
      };
      await expect(withVerifiedProfessionalKnowledgeConsumption(input, async (tx) => {
        callbackStarted = true;
        await tx.query('SELECT pg_sleep(0.6)');
        return 'result after authority expiry';
      })).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      expect(callbackStarted).toBe(true);
      firstProofEnd = shortProofEnd;

      secondStage = 'PLAN';
      calls = 0;
      const matchingOnly = await consume();
      expect(matchingOnly.versions.map(({ id }) => id)).toEqual([first.candidate.versionId]);
      expect(matchingOnly.validUntil).toEqual(new Date(shortProofEnd));
      expect(calls).toBe(1);
      calls = 0;
      dropCandidate = true;
      await expect(consume()).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      expect(calls).toBe(1);
      dropCandidate = false;

      secondStage = 'UNKNOWN';
      calls = 0;
      await expect(consume()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      expect(calls).toBe(0);
      secondStage = 'ASSESSMENT';
      calls = 2;

      unavailable = true;
      await expect(consume()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      expect(calls).toBe(3);
      unavailable = false;
      qualificationUnavailable = true;
      await expect(consume()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      qualificationUnavailable = false;
      calls = 0;
      dropCandidate = true;
      await expect(consume()).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      expect(calls).toBe(2);
      dropCandidate = false;

      onApproval = async () => {
        onApproval = undefined;
        driftScene = true;
      };
      await expect(consume()).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      driftScene = false;

      onApproval = async () => {
        onApproval = undefined;
        await publishPolicy('NOT_APPLICABLE');
      };
      await expect(consume()).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });

      onApproval = async () => {
        onApproval = undefined;
        await fixture.setCaseStatus(caseId, 'SAFETY_HOLD');
      };
      await expect(consume()).rejects.toMatchObject({ code: 'SAFETY_HOLD_BLOCKED' });
      await fixture.setCaseStatus(caseId, 'OPEN');

      onApproval = async () => {
        onApproval = undefined;
        firstProofEnd = new Date(Date.now() + 75).toISOString();
      };
      onQualification = async () => {
        onQualification = undefined;
        await admin.query('SELECT pg_sleep(0.13)');
      };
      await expect(consume()).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      firstProofEnd = shortProofEnd;

      invalidQualificationFor.add(second.reviewer.accountId);
      onApproval = async () => {
        onApproval = undefined;
        await admin.query(
          'UPDATE staff_assignments SET revoked_at=clock_timestamp(), revoked_by_account_id=$2 WHERE id=$1',
          [second.assignment.id, second.reviewer.accountId],
        );
      };
      let revokedCallbackStarted = false;
      await expect(withVerifiedProfessionalKnowledgeConsumption(input, async () => {
        revokedCallbackStarted = true;
      })).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      expect(revokedCallbackStarted).toBe(false);
      invalidQualificationFor.clear();
      await expect(consume()).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    } finally {
      await pool.end();
    }
  });

  it('collapses wrong Family Case and protected asset state into one non-enumerating denial', async () => {
    const candidate = await createKnowledge({
      lifecycle: 'CANDIDATE',
      reviewState: 'PENDING',
      validityState: 'UNKNOWN',
    });
    const needsReview = await createKnowledge({
      lifecycle: 'PUBLISHED',
      reviewState: 'NEEDS_REVIEW',
      validityState: 'VALID',
    });
    const retired = await createKnowledge({ lifecycle: 'RETIRED' });

    for (const protectedVersionId of [
      crypto.randomUUID(),
      candidate.versionId,
      needsReview.versionId,
      retired.versionId,
    ]) {
      await expect(
        consumeProfessionalKnowledge({
          pool: fixture.pool,
          actor: { accountId: outsider.accountId, personId: outsider.personId },
          familyId,
          caseId,
          targetPersonId,
          versionId: protectedVersionId,
          dependencies: deps(),
        })
      ).rejects.toMatchObject({ statusCode: 404, code: 'RESOURCE_NOT_FOUND' });
    }

    await expect(
      consumeProfessionalKnowledge({
        pool: fixture.pool,
        actor: { accountId: owner.accountId, personId: owner.personId },
        familyId,
        caseId: crypto.randomUUID(),
        targetPersonId,
        versionId,
        dependencies: deps(),
      })
    ).rejects.toMatchObject({ statusCode: 404, code: 'RESOURCE_NOT_FOUND' });
  });

  it('Compliance restriction blocks delivery even when Knowledge metadata claims an age match', async () => {
    await publishPolicy('UNKNOWN');
    await expect(
      consumeProfessionalKnowledge({
        pool: fixture.pool,
        actor: { accountId: owner.accountId, personId: owner.personId },
        familyId,
        caseId,
        targetPersonId,
        versionId,
        dependencies: deps(),
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'COMPLIANCE_BLOCKED' });
    await publishPolicy('NOT_APPLICABLE');
  });

  it('Safety Hold blocks delivery without Knowledge changing Safety truth', async () => {
    await fixture.setCaseStatus(caseId, 'SAFETY_HOLD');
    await expect(
      consumeProfessionalKnowledge({
        pool: fixture.pool,
        actor: { accountId: owner.accountId, personId: owner.personId },
        familyId,
        caseId,
        targetPersonId,
        versionId,
        dependencies: deps(),
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'SAFETY_HOLD_BLOCKED' });
    expect((await fixture.getCase(caseId)).status).toBe('SAFETY_HOLD');
    await fixture.setCaseStatus(caseId, 'OPEN');
  });

  it('Consent withdrawal blocks downstream processing without mutating generic Knowledge history', async () => {
    const before = await admin.query(
      'SELECT lifecycle_status, content_hash, source_set_hash FROM professional_knowledge_versions WHERE id=$1',
      [versionId]
    );
    const revoke = await revokeConsent(app, owner.token, 's17-consume', consentId);
    expect(revoke.statusCode).toBe(200);

    await expect(
      consumeProfessionalKnowledge({
        pool: fixture.pool,
        actor: { accountId: owner.accountId, personId: owner.personId },
        familyId,
        caseId,
        targetPersonId: under14PersonId,
        versionId,
        dependencies: deps(),
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'COMPLIANCE_BLOCKED' });

    const after = await admin.query(
      'SELECT lifecycle_status, content_hash, source_set_hash FROM professional_knowledge_versions WHERE id=$1',
      [versionId]
    );
    expect(after.rows).toEqual(before.rows);
  });

  it('keeps dependency failure truthful rather than collapsing infrastructure into 404', async () => {
    await expect(
      consumeProfessionalKnowledge({
        pool: fixture.pool,
        actor: { accountId: owner.accountId, personId: owner.personId },
        familyId,
        caseId,
        targetPersonId: owner.personId,
        versionId,
        dependencies: deps({
          async resolveApproval() {
            return { status: 'UNAVAILABLE', dependency: 'PROVIDER_TIMEOUT' };
          },
        }),
      })
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
      dependency: 'PROVIDER_TIMEOUT',
    });
  });

  it('propagates a wrapped connection failure that merely mentions FAMILY_MEMBERSHIP_REQUIRED (Finding #22)', async () => {
    const connectionFailure = Object.assign(
      new Error('FAMILY_MEMBERSHIP_REQUIRED in a wrapped transport error'),
      { code: '08006' }
    );
    let observed: unknown;
    try {
      await consumeProfessionalKnowledge({
        pool: fixture.pool,
        actor: { accountId: owner.accountId, personId: owner.personId },
        familyId,
        caseId,
        // Actor == target keeps this case independent of the consent state
        // mutated by earlier cases in this file.
        targetPersonId: owner.personId,
        versionId,
        dependencies: deps({
          async resolveApproval() {
            throw new Error('query failed', { cause: connectionFailure });
          },
        }),
      });
    } catch (error) {
      observed = error;
    }

    // Not translated into the non-enumerating 404 business denial.
    expect(observed).toBeInstanceOf(Error);
    expect((observed as { statusCode?: unknown }).statusCode).toBeUndefined();
    expect((observed as { code?: unknown }).code).toBeUndefined();
  });

  it('still maps a genuine SQLSTATE 42501 RLS denial to the business denial (Finding #22)', async () => {
    await expect(
      consumeProfessionalKnowledge({
        pool: fixture.pool,
        actor: { accountId: owner.accountId, personId: owner.personId },
        familyId,
        caseId,
        targetPersonId: owner.personId,
        versionId,
        dependencies: deps({
          async resolveApproval() {
            throw Object.assign(new Error('FAMILY_MEMBERSHIP_REQUIRED'), {
              code: '42501',
            });
          },
        }),
      })
    ).rejects.toMatchObject({ statusCode: 404, code: 'RESOURCE_NOT_FOUND' });
  });

  // CE-3: RLS visibility is necessary but NOT sufficient. Under production
  // defaults the approval dependency resolves UNAVAILABLE, so even a
  // PUBLISHED/CURRENT/VALID row fails the formal consumption gate closed.
  it('CE-3: production-default consumption fails closed for a published row', async () => {
    await expect(
      consumeProfessionalKnowledge({
        pool: fixture.pool,
        actor: { accountId: owner.accountId, personId: owner.personId },
        familyId,
        caseId,
        targetPersonId: owner.personId,
        versionId,
      })
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
      dependency: 'APPROVED PROFESSIONAL REVIEWER — UNASSIGNED',
    });
  });
});
