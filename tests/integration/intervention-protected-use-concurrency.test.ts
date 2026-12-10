import { updateHistoricalClosedCase } from '../setup/db.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import {
  createInterventionDefinitionCandidate,
} from '../../apps/server/api/src/services/intervention-definitions.js';
import {
  evaluateCurrentInterventionEligibility,
  type InterventionEligibilityOwnerAdapters,
} from '../../apps/server/api/src/services/intervention-eligibility.js';
import {
  propagateKnowledgeDependencyImpact,
  retireKnowledgeVersion,
} from '../../apps/server/api/src/services/professional-knowledge.js';
import {
  composeInterventionProtectedUseLedger,
  runProtectedInterventionUse,
  withCaregiverProtectedUseTransaction,
  type CaregiverProtectedUseScope,
} from '../../apps/server/api/src/services/intervention-professional-authority.js';
import type { DigitalUseInterventionInclusionProvider } from '../../packages/scenes/digital-use/index.js';
import {
  type InterventionDefinitionSemanticPayload,
} from '../../packages/domain/src/index.js';
import { createAdminPool } from '../setup/db.js';
import { createFamily, commandHeaders, loginWithLabel, type LoginResult } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import {
  TEST_ONLY_QUALIFICATION_PROVIDER,
  interventionSemantic,
} from '../support/intervention.js';
import {
  publishProtectedIntervention,
  type ProtectedPublication,
} from '../support/protected-publication.js';

interface Fixture {
  manager: LoginResult;
  familyId: string;
  caseId: string;
  definitionId: string;
  version: number;
  contentHash: string;
  semantic: InterventionDefinitionSemanticPayload;
  publication: ProtectedPublication;
}

const passAdapters: InterventionEligibilityOwnerAdapters = {
  async resolveAgeDevelopment() { return { ageYears: 25, developmentStages: [], locale: 'zh-CN' }; },
  async resolveProtectedFacts() { return {}; },
  async resolveFactReadWindow() { return { validUntil: null }; },
  async resolveParticipation() { return {}; },
  async resolveConsent() { return {}; },
  async evaluateCompliance() { return 'PASS'; },
};

const exactPackage: DigitalUseInterventionInclusionProvider = {
  async resolve(input) {
    return { status: 'INCLUDED', inclusion: input };
  },
};

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe('Slice 16 AS03 protected-use writer/reader concurrency', () => {
  let app: FastifyInstance;
  let admin: pg.Pool;
  let appDb: pg.Pool;
  const writerPools: pg.Pool[] = [];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    admin = createAdminPool();
    appDb = new pg.Pool({ connectionString: process.env['DATABASE_URL']!, max: 5 });
  });

  afterAll(async () => {
    for (const pool of writerPools) await pool.end().catch(() => undefined);
    await appDb.end().catch(() => undefined);
    await admin.end().catch(() => undefined);
    await app.close().catch(() => undefined);
  });

  function writerPool(applicationName: string): pg.Pool {
    const pool = new pg.Pool({
      connectionString: process.env['DATABASE_URL']!,
      max: 1,
      application_name: applicationName,
    });
    writerPools.push(pool);
    return pool;
  }

  function adminWriterPool(applicationName: string): pg.Pool {
    const pool = new pg.Pool({
      connectionString: process.env['TEST_ADMIN_DATABASE_URL']!,
      max: 1,
      application_name: applicationName,
    });
    writerPools.push(pool);
    return pool;
  }

  async function fixture(label: string): Promise<Fixture> {
    const manager = await loginWithLabel(app, 's16-as03-' + label);
    const family = await createFamily(app, manager.token, 's16-as03-' + label.slice(0, 20));
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id as string;

    const kase = await createCase(app, manager.token, 's16-as03-' + label);
    expect(kase.statusCode, kase.body).toBe(201);
    const caseId = kase.json().id as string;

    const message = await app.inject({
      method: 'POST',
      url: '/api/v1/cases/' + caseId + '/messages',
      headers: commandHeaders(manager.token, 's16-as03-message-' + crypto.randomUUID()),
      payload: { content: 'Slice 16 AS03 concurrency fixture.' },
    });
    expect(message.statusCode, message.body).toBe(201);
    const messageId = message.json().id as string;

    const evidenceId = (await admin.query<{ id: string }>(
      "INSERT INTO assertions " +
        "(family_id,case_id,subject_person_id,source_kind,source_person_id," +
        "source_message_id,occurred_time_state,confirmation_status,kind,content) " +
        "VALUES ($1,$2,$3,'SELF_STATEMENT',$3,$4,'UNKNOWN','UNCONFIRMED','STATEMENT',$5) " +
        'RETURNING id',
      [familyId, caseId, manager.personId, messageId, 'AS03 evidence.']
    )).rows[0]!.id;

    await admin.query("UPDATE cases SET phase='GOALS' WHERE id=$1", [caseId]);
    await admin.query(
      "INSERT INTO problem_formulations " +
        "(family_id,case_id,version,status,primary_problem,key_factors,evidence_refs," +
        "unknowns,conflicts,scene_fit,alternative_explanations,reassessment_conditions," +
        "exit_conditions,user_response,confirmed_by_person_id,confirmed_at,dependency_refs," +
        "supersedes_version) VALUES " +
        "($1,$2,1,'CONFIRMED',$3::jsonb,'[]'::jsonb,$4::jsonb,'[]'::jsonb," +
        "'[]'::jsonb,'DIGITAL_USE','[]'::jsonb,'[]'::jsonb,'[]'::jsonb,$5::jsonb," +
        "$6,now(),$7::jsonb,NULL)",
      [
        familyId,
        caseId,
        JSON.stringify({ text: 'AS03 formulation.' }),
        JSON.stringify([{ type: 'ASSERTION', id: evidenceId }]),
        JSON.stringify({
          kind: 'CONFIRM',
          actorPersonId: manager.personId,
          respondedAt: new Date().toISOString(),
        }),
        manager.personId,
        JSON.stringify([{ type: 'EVIDENCE', evidence: { type: 'ASSERTION', id: evidenceId } }]),
      ]
    );
    await admin.query(
      "INSERT INTO scene_node_states " +
        "(family_id,case_id,scene_package_version,node_code,source_node_code,status," +
        "branch_reason_codes,input_refs,output_refs,revision) VALUES " +
        "($1,$2,'v1','A1001','A1001','AVAILABLE',ARRAY[]::text[]," +
        "'[]'::jsonb,'[]'::jsonb,1)",
      [familyId, caseId]
    );

    const semantic = interventionSemantic({
      formulation_dependencies: [],
      supporting_evidence_requirements: ['ASSERTION:' + evidenceId.toLowerCase()],
      applicable_conditions: [{ fact_ref: 'test.source', operator: 'EXISTS' }],
      exclusion_or_contraindication_conditions: [],
      age_and_development_scope: {
        min_age_years: null,
        max_age_years: null,
        development_stages: [],
      },
      participation_and_consent_requirements: {
        required_participation_refs: [],
        required_consent_purposes: [],
      },
    });
    await admin.query(
      "INSERT INTO staff_assignments " +
        "(account_id,person_id,capability,scope_type,granted_by_account_id) " +
        "VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)",
      [manager.accountId, manager.personId]
    );
    const created = await createInterventionDefinitionCandidate(
      appDb,
      {
        actor: { accountId: manager.accountId, personId: manager.personId },
        sceneId: 'DIGITAL_USE',
        interventionCode:
          'TEST_AS03_' +
          crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase(),
        semantic,
        approvalScope: 'DIGITAL_USE',
        idempotencyKey: 's16-as03-definition-' + crypto.randomUUID(),
      },
      TEST_ONLY_QUALIFICATION_PROVIDER
    );
    // Real publications bind retained CURRENT definitions; the ordinary app
    // role cannot mint that state, so the retained head is modelled under the
    // test admin role exactly as in the snapshot suite.
    const definitionId = (await admin.query<{ id: string }>(
      `INSERT INTO intervention_definitions
       SELECT (jsonb_populate_record(NULL::intervention_definitions,
         to_jsonb(candidate) || jsonb_build_object(
           'id', uuidv7(), 'intervention_code', candidate.intervention_code || '_CURRENT',
           'definition_state', 'CURRENT'
         ))).*
       FROM intervention_definitions candidate WHERE candidate.id = $1
       RETURNING id`,
      [created.id]
    )).rows[0]!.id;
    const publication = await publishProtectedIntervention(
      { admin, pool: appDb, login: (label) => loginWithLabel(app, label) },
      {
        definition: {
          definitionId,
          definitionVersion: created.version,
          contentHash: created.contentHash,
        },
        semantic,
      }
    );
    return {
      manager,
      familyId,
      caseId,
      definitionId,
      version: created.version,
      contentHash: created.contentHash,
      semantic,
      publication,
    };
  }

  function eligibilityInput(f: Fixture) {
    return {
      actor: { accountId: f.manager.accountId, personId: f.manager.personId },
      familyId: f.familyId,
      caseId: f.caseId,
      definition: {
        id: f.definitionId,
        version: f.version,
        contentHash: f.contentHash,
      },
    };
  }

  async function positiveAuditCount(f: Fixture): Promise<string> {
    const positiveAudit = await admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM business_audit_events " +
        "WHERE family_id=$1 AND resource_type='INTERVENTION_DEFINITION' " +
        "AND resource_id=$2 AND metadata->>'allowed'='true'",
      [f.familyId, f.definitionId]
    );
    return positiveAudit.rows[0]!.count;
  }

  async function expectNoProtectedReadsAndDeny(
    f: Fixture,
    denial: string
  ): Promise<void> {
    const positivesBefore = await positiveAuditCount(f);
    const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
      async () => ({})
    );
    await expect(
      evaluateCurrentInterventionEligibility(
        appDb,
        eligibilityInput(f),
        { ...passAdapters, resolveProtectedFacts },
        f.publication.createLedger(),
        exactPackage
      )
    ).rejects.toThrow(denial);
    expect(resolveProtectedFacts).not.toHaveBeenCalled();
    // A denial never adds a positive audit; an earlier legitimate positive in
    // the same fixture is preserved rather than rewritten.
    expect(await positiveAuditCount(f)).toBe(positivesBefore);
  }

  async function waitForBlockedBy(
    applicationName: string,
    blockerPid: number,
    timeoutMilliseconds = 5_000
  ): Promise<{ pid: number; blockers: number[] }> {
    const deadline = Date.now() + timeoutMilliseconds;
    while (Date.now() < deadline) {
      const { rows } = await admin.query<{ pid: number; blockers: number[] }>(
        "SELECT pid, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity " +
          "WHERE application_name = $1 AND state = 'active'",
        [applicationName]
      );
      const blocked = rows.find((row) => row.blockers.includes(blockerPid));
      if (blocked) return blocked;
      await sleep(10);
    }
    throw new Error('AS03_WRITER_NOT_BLOCKED_BY_READER:' + applicationName);
  }

  async function readerFirst(
    f: Fixture,
    applicationName: string,
    writer: (pool: pg.Pool) => Promise<unknown>,
    role: 'app' | 'admin' = 'app'
  ): Promise<{
    reader: Awaited<ReturnType<typeof evaluateCurrentInterventionEligibility>>;
    writerResult: unknown;
    evidence: { writerPid: number; readerPid: number; blockers: number[] };
    resolveProtectedFacts: ReturnType<typeof vi.fn>;
  }> {
    let entered!: () => void;
    const enteredRead = new Promise<void>((resolve) => { entered = resolve; });
    let releaseRead!: () => void;
    const holdRead = new Promise<void>((resolve) => { releaseRead = resolve; });
    let readerPid = 0;
    const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
      async (tx) => {
        const { rows } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        readerPid = rows[0]!.pid;
        entered();
        await holdRead;
        return { 'test.source': true };
      }
    );

    const readerPromise = evaluateCurrentInterventionEligibility(
      appDb,
      eligibilityInput(f),
      { ...passAdapters, resolveProtectedFacts },
      f.publication.createLedger(),
      exactPackage
    );
    readerPromise.catch(() => undefined);
    await Promise.race([
      enteredRead,
      readerPromise.then(
        (result) => {
          throw new Error(
            'AS03_READER_SETTLED_BEFORE_FACTS:' +
              JSON.stringify({
                allowed: result.allowed,
                reasonCodes: result.reasonCodes,
              })
          );
        },
        (error) => { throw error; }
      ),
    ]);

    const pool = role === 'admin'
      ? adminWriterPool(applicationName)
      : writerPool(applicationName);
    let writerSettled = false;
    let writerFailure: string | null = null;
    const writerPromise = writer(pool).finally(() => { writerSettled = true; });
    writerPromise.catch((error) => { writerFailure = String(error?.message ?? error); });
    let blocked: { pid: number; blockers: number[] };
    try {
      blocked = await waitForBlockedBy(applicationName, readerPid);
      expect(writerSettled).toBe(false);
    } catch (error) {
      const state = await admin.query(
        'SELECT pid, state, wait_event_type, wait_event, left(query, 60) AS query ' +
          'FROM pg_stat_activity WHERE application_name = $1',
        [applicationName]
      ).catch(() => ({ rows: [] }));
      await admin.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity ' +
          'WHERE application_name = $1',
        [applicationName]
      ).catch(() => undefined);
      throw new Error(
        String(error) +
          ' SETTLED=' + writerSettled +
          ' FAILURE=' + writerFailure +
          ' STATE=' + JSON.stringify(state.rows)
      );
    } finally {
      releaseRead();
    }

    try {
      const [reader, writerResult] = await Promise.all([
        readerPromise,
        Promise.race([
          writerPromise,
          sleep(15_000).then(() => {
            throw new Error('AS03_WRITER_DID_NOT_SETTLE:' + applicationName);
          }),
        ]),
      ]);
      return {
        reader,
        writerResult,
        evidence: {
          writerPid: blocked.pid,
          readerPid,
          blockers: blocked.blockers,
        },
        resolveProtectedFacts,
      };
    } catch (error) {
      await admin.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity ' +
          'WHERE application_name = $1',
        [applicationName]
      ).catch(() => undefined);
      throw error;
    }
  }

  async function insertMarker(
    tx: pg.PoolClient,
    f: Fixture,
    marker: string
  ): Promise<string> {
    const { rows: [inserted] } = await tx.query<{ id: string }>(
      "INSERT INTO assertions " +
        "(family_id,case_id,subject_person_id,source_kind,source_person_id," +
        "source_message_id,occurred_time_state,confirmation_status,kind,content) " +
        "VALUES ($1,$2,$3,'SELF_STATEMENT',$3,NULL,'UNKNOWN','UNCONFIRMED','STATEMENT',$4) " +
        'RETURNING id',
      [f.familyId, f.caseId, f.manager.personId, marker]
    );
    return inserted!.id;
  }

  async function markerCount(f: Fixture, marker: string): Promise<string> {
    const result = await admin.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM assertions WHERE case_id = $1 AND content = $2',
      [f.caseId, marker]
    );
    return result.rows[0]!.count;
  }

  async function currentCaseVersion(f: Fixture): Promise<number> {
    const { rows: [row] } = await admin.query<{ version: number }>(
      'SELECT version FROM cases WHERE id = $1',
      [f.caseId]
    );
    return row!.version;
  }

  function errorCode(error: unknown): string | undefined {
    let current: unknown = error;
    for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
      const code = (current as { code?: unknown }).code;
      if (typeof code === 'string') return code;
      current = (current as { cause?: unknown }).cause;
    }
    return undefined;
  }

  /** Proxy the seeded app pool to simulate a commit acknowledgement failure. */
  function commitProxyPool(mode: 'fail' | 'ambiguous'): pg.Pool {
    return {
      query: appDb.query.bind(appDb),
      async connect() {
        const client = await appDb.connect();
        return new Proxy(client, {
          get(target, property) {
            if (property === 'query') {
              return async (...args: unknown[]) => {
                const query = args[0];
                const text = typeof query === 'string'
                  ? query
                  : (query as { text?: string } | undefined)?.text;
                if (typeof text === 'string' && text.trim().toLowerCase() === 'commit') {
                  if (mode === 'ambiguous') {
                    await target.query('COMMIT');
                    throw Object.assign(new Error('AMBIGUOUS_COMMIT_ACK'), {
                      code: 'AMBIGUOUS_COMMIT_ACK',
                    });
                  }
                  throw Object.assign(new Error('COMMIT_FAILED'), {
                    code: 'COMMIT_FAILED',
                  });
                }
                return Reflect.apply(target.query, target, args);
              };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      },
    } as unknown as pg.Pool;
  }

  it(
    'writer-first publication retirement commits before use: zero protected facts and no positive audit',
    async () => {
      const f = await fixture('retire-first-' + crypto.randomUUID());
      await retireKnowledgeVersion({
        pool: writerPool('as03-retire-first'),
        accountId: f.publication.reviewer.accountId,
        personId: f.publication.reviewer.personId,
        assignmentId: f.publication.reviewer.assignmentId,
        idempotencyKey: 'as03-retire-first-' + crypto.randomUUID(),
        versionId: f.publication.versionId,
        expectedRevision: f.publication.snapshot.revision,
      });
      await expectNoProtectedReadsAndDeny(f, 'PROFESSIONAL_PUBLICATION_USE_DENIED');
    },
    30_000
  );

  it(
    'writer-first dependency invalidation commits before use: zero protected facts and no positive audit',
    async () => {
      const f = await fixture('dependency-first-' + crypto.randomUUID());
      const result = await propagateKnowledgeDependencyImpact({
        pool: writerPool('as03-dependency-first'),
        accountId: f.publication.reviewer.accountId,
        personId: f.publication.reviewer.personId,
        assignmentId: f.publication.reviewer.assignmentId,
        idempotencyKey: 'as03-dependency-first-' + crypto.randomUUID(),
        versionId: f.publication.versionId,
        expectedRevision: f.publication.snapshot.revision,
        impact: 'SOURCE_WITHDRAWAL',
        exactDependent: true,
      });
      expect(result.changed).toBe(true);
      const { rows } = await admin.query(
        'SELECT review_state, validity_state FROM professional_knowledge_versions WHERE id=$1',
        [f.publication.versionId]
      );
      expect(rows).toEqual([{ review_state: 'NEEDS_REVIEW', validity_state: 'INVALID' }]);
      await expectNoProtectedReadsAndDeny(f, 'PROFESSIONAL_PUBLICATION_USE_DENIED');
    },
    30_000
  );

  it(
    'writer-first publication supersession by a real released successor blocks every later use',
    async () => {
      const f = await fixture('supersede-first-' + crypto.randomUUID());
      const successor = await publishProtectedIntervention(
        { admin, pool: appDb, login: (label) => loginWithLabel(app, label) },
        {
          definition: {
            definitionId: f.definitionId,
            definitionVersion: f.version,
            contentHash: f.contentHash,
          },
          semantic: f.semantic,
          predecessor: {
            versionId: f.publication.versionId,
            expectedRevision: f.publication.snapshot.revision,
          },
        }
      );
      expect(successor.versionId).not.toBe(f.publication.versionId);
      const { rows } = await admin.query(
        'SELECT lifecycle_status FROM professional_knowledge_versions WHERE id=$1',
        [f.publication.versionId]
      );
      expect(rows).toEqual([{ lifecycle_status: 'SUPERSEDED' }]);
      await expectNoProtectedReadsAndDeny(f, 'PROFESSIONAL_PUBLICATION_USE_DENIED');
    },
    60_000
  );

  it(
    'writer-first Staff revocation commits before use: zero protected facts and no positive audit',
    async () => {
      const f = await fixture('staff-first-' + crypto.randomUUID());
      await admin.query(
        'UPDATE staff_assignments SET revoked_at = clock_timestamp(), ' +
          'revoked_by_account_id = $2 WHERE id = $1',
        [f.publication.reviewer.assignmentId, f.publication.reviewer.accountId]
      );
      await expectNoProtectedReadsAndDeny(f, 'PROFESSIONAL_PUBLICATION_USE_DENIED');
    },
    30_000
  );

  it(
    'writer-first Account disable commits before use: zero protected facts and no positive audit',
    async () => {
      const f = await fixture('account-first-' + crypto.randomUUID());
      await admin.query("UPDATE accounts SET status='DISABLED' WHERE id=$1", [
        f.manager.accountId,
      ]);
      await expectNoProtectedReadsAndDeny(f, 'PROFESSIONAL_PUBLICATION_USE_DENIED');
    },
    30_000
  );

  it(
    'writer-first independent Qualification and Approval revocation deny before any protected read',
    async () => {
      const f = await fixture('source-first-' + crypto.randomUUID());
      await f.publication.revokeQualification();
      try {
        await expect(
          evaluateCurrentInterventionEligibility(
            appDb,
            eligibilityInput(f),
            { ...passAdapters, resolveProtectedFacts: vi.fn(async () => ({})) },
            f.publication.createLedger(),
            exactPackage
          )
        ).rejects.toMatchObject({
          code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
          reason: 'PROTECTED_USE_QUALIFICATION_UNAVAILABLE',
        });
      } finally {
        f.publication.restoreQualification();
      }
      await f.publication.revokeApproval();
      try {
        await expect(
          evaluateCurrentInterventionEligibility(
            appDb,
            eligibilityInput(f),
            { ...passAdapters, resolveProtectedFacts: vi.fn(async () => ({})) },
            f.publication.createLedger(),
            exactPackage
          )
        ).rejects.toMatchObject({
          code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
          reason: 'PROTECTED_USE_APPROVAL_UNAVAILABLE',
        });
      } finally {
        f.publication.restoreApproval();
      }
    },
    30_000
  );

  it(
    'reader-first protected use makes a real retirement wait for root settlement with pg_blocking_pids evidence',
    async () => {
      const f = await fixture('retire-reader-' + crypto.randomUUID());
      const { reader, writerResult, evidence, resolveProtectedFacts } = await readerFirst(
        f,
        'as03-retire-reader',
        (pool) => retireKnowledgeVersion({
          pool,
          accountId: f.publication.reviewer.accountId,
          personId: f.publication.reviewer.personId,
          assignmentId: f.publication.reviewer.assignmentId,
          idempotencyKey: 'as03-retire-reader-' + crypto.randomUUID(),
          versionId: f.publication.versionId,
          expectedRevision: f.publication.snapshot.revision,
        })
      );
      expect(resolveProtectedFacts).toHaveBeenCalledTimes(1);
      expect(reader.allowed).toBe(true);
      expect(evidence.blockers).toContain(evidence.readerPid);
      expect(evidence.writerPid).toBeGreaterThan(0);
      expect(writerResult).toMatchObject({ lifecycleStatus: 'RETIRED' });
      await expectNoProtectedReadsAndDeny(f, 'PROFESSIONAL_PUBLICATION_USE_DENIED');
    },
    30_000
  );

  it(
    'reader-first protected use makes real dependency invalidation wait for root settlement with pg_blocking_pids evidence',
    async () => {
      const f = await fixture('dependency-reader-' + crypto.randomUUID());
      const { reader, writerResult, evidence } = await readerFirst(
        f,
        'as03-dependency-reader',
        (pool) => propagateKnowledgeDependencyImpact({
          pool,
          accountId: f.publication.reviewer.accountId,
          personId: f.publication.reviewer.personId,
          assignmentId: f.publication.reviewer.assignmentId,
          idempotencyKey: 'as03-dependency-reader-' + crypto.randomUUID(),
          versionId: f.publication.versionId,
          expectedRevision: f.publication.snapshot.revision,
          impact: 'SOURCE_WITHDRAWAL',
          exactDependent: true,
        })
      );
      expect(reader.allowed).toBe(true);
      expect(evidence.blockers).toContain(evidence.readerPid);
      expect(writerResult).toMatchObject({ changed: true });
      await expectNoProtectedReadsAndDeny(f, 'PROFESSIONAL_PUBLICATION_USE_DENIED');
    },
    30_000
  );

  it(
    'reader-first protected use makes a real Staff revocation wait for root settlement with pg_blocking_pids evidence',
    async () => {
      const f = await fixture('staff-reader-' + crypto.randomUUID());
      const { reader, evidence } = await readerFirst(
        f,
        'as03-staff-reader',
        async (pool) => {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            await client.query(
              'UPDATE staff_assignments SET revoked_at = clock_timestamp(), ' +
                'revoked_by_account_id = $2 WHERE id = $1',
              [f.publication.reviewer.assignmentId, f.publication.reviewer.accountId]
            );
            await client.query('COMMIT');
          } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
          } finally {
            client.release();
          }
        },
        'admin'
      );
      expect(reader.allowed).toBe(true);
      expect(evidence.blockers).toContain(evidence.readerPid);
      await expectNoProtectedReadsAndDeny(f, 'PROFESSIONAL_PUBLICATION_USE_DENIED');
    },
    30_000
  );

  it(
    'reader-first protected use makes a real Account disable wait for root settlement with pg_blocking_pids evidence',
    async () => {
      const f = await fixture('account-reader-' + crypto.randomUUID());
      const { reader, evidence } = await readerFirst(
        f,
        'as03-account-reader',
        async (pool) => {
          await pool.query("UPDATE accounts SET status='DISABLED' WHERE id=$1", [
            f.manager.accountId,
          ]);
        },
        'admin'
      );
      expect(reader.allowed).toBe(true);
      expect(evidence.blockers).toContain(evidence.readerPid);
      await expectNoProtectedReadsAndDeny(f, 'PROFESSIONAL_PUBLICATION_USE_DENIED');
    },
    30_000
  );

  it(
    'reader-first controlled Qualification and Approval revocation provably waits for the active lease',
    async () => {
      const f = await fixture('lease-reader-' + crypto.randomUUID());
      let enteredRead!: () => void;
      const entered = new Promise<void>((resolve) => { enteredRead = resolve; });
      let releaseRead!: () => void;
      const holdRead = new Promise<void>((resolve) => { releaseRead = resolve; });
      const readerPromise = evaluateCurrentInterventionEligibility(
        appDb,
        eligibilityInput(f),
        {
          ...passAdapters,
          resolveProtectedFacts: async () => {
            enteredRead();
            await holdRead;
            return { 'test.source': true };
          },
        },
        f.publication.createLedger(),
        exactPackage
      );
      await entered;

      let revokeSettled = false;
      const revokePromise = Promise.all([
        f.publication.revokeQualification(),
        f.publication.revokeApproval(),
      ]).finally(() => { revokeSettled = true; });
      await sleep(100);
      expect(revokeSettled).toBe(false);
      expect(f.publication.activeLeases()).toBeGreaterThan(0);

      releaseRead();
      const [reader] = await Promise.all([readerPromise, revokePromise]);
      expect(reader.allowed).toBe(true);
      expect(f.publication.activeLeases()).toBe(0);
      f.publication.restoreQualification();
      f.publication.restoreApproval();
    },
    30_000
  );

  it(
    'AS01 the protected scope is transaction-owned, single-use and not publicly constructible',
    async () => {
      const f = await fixture('as01-attempt-' + crypto.randomUUID());
      const caseVersion = await currentCaseVersion(f);
      const request = f.publication.request(
        { accountId: f.manager.accountId, personId: f.manager.personId },
        f.familyId,
        f.caseId,
        caseVersion
      );

      const authority = await import(
        '../../apps/server/api/src/services/intervention-professional-authority.js'
      );
      expect('createProtectedInterventionUseAttempt' in authority).toBe(false);
      expect('withProtectedInterventionUse' in authority).toBe(false);

      const exact = {
        actor: request.actor,
        familyId: request.familyId,
        caseId: request.caseId,
        definition: {
          id: request.definition.definitionId,
          version: request.definition.definitionVersion,
          contentHash: request.definition.contentHash,
        },
      };
      let captured: CaregiverProtectedUseScope | null = null;
      const marker = 'as01-caught-rejection-' + crypto.randomUUID();
      await expect(withCaregiverProtectedUseTransaction(
        appDb,
        { accountId: f.manager.accountId, personId: f.manager.personId },
        async (_tx, client, scope) => {
          await client.query('SELECT app.set_family_context($1,$2,$3)', [
            f.familyId,
            f.manager.personId,
            'FAMILY_MANAGEMENT',
          ]);
          captured = scope;
          await scope.protect(request, async (tx, _witness, acquired) => {
            await expect(authority.requireScopedInterventionAuthority(tx, acquired, exact)).resolves.toBeUndefined();
            await expect(authority.requireScopedInterventionAuthority(tx, acquired, {
              ...exact, caseId: crypto.randomUUID(),
            })).rejects.toMatchObject({ code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE' });
            await insertMarker(tx, f, marker);
          });
        },
        f.publication.createLedger()
      )).rejects.toMatchObject({ code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE' });
      expect(await markerCount(f, marker)).toBe('0');

      await expect(withCaregiverProtectedUseTransaction(
        appDb,
        request.actor,
        async (_tx, client, scope) => {
          await client.query('SELECT app.set_family_context($1,$2,$3)', [
            f.familyId, f.manager.personId, 'FAMILY_MANAGEMENT',
          ]);
          const scoped = await scope.protect(request, async (_tx, _witness, acquired) => acquired);
          await expect(authority.requireScopedInterventionAuthority(client, scoped, exact))
            .rejects.toMatchObject({ code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE' });
          const secondCallback = vi.fn(async () => 'second');
          await expect(scope.protect(request, secondCallback)).rejects.toMatchObject({
            code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
            reason: 'PROTECTED_USE_MAPPING_MISSING',
          });
          expect(secondCallback).not.toHaveBeenCalled();
        },
        f.publication.createLedger()
      )).rejects.toMatchObject({ code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE' });

      const lateCallback = vi.fn(async () => 'late');
      await expect(captured!.protect(request, lateCallback)).rejects.toMatchObject({
        code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
        reason: 'PROTECTED_USE_MAPPING_MISSING',
      });
      expect(lateCallback).not.toHaveBeenCalled();
    },
    30_000
  );

  it(
    'AS08 REPEATABLE READ cannot satisfy the protected scope and never reaches the callback',
    async () => {
      const f = await fixture('as08-rr-' + crypto.randomUUID());
      const caseVersion = await currentCaseVersion(f);
      const request = f.publication.request(
        { accountId: f.manager.accountId, personId: f.manager.personId },
        f.familyId,
        f.caseId,
        caseVersion
      );
      const rrPool = new pg.Pool({
        connectionString: process.env['DATABASE_URL']!,
        max: 1,
        options: '-c default_transaction_isolation=repeatable\\ read',
      });
      writerPools.push(rrPool);
      const probe = await rrPool.connect();
      try {
        const { rows } = await probe.query<{ iso: string }>(
          "SELECT current_setting('transaction_isolation') AS iso"
        );
        expect(rows[0]!.iso).toBe('repeatable read');
      } finally {
        probe.release();
      }

      const callback = vi.fn(async () => 'positive');
      const error = await withCaregiverProtectedUseTransaction(
        rrPool,
        { accountId: f.manager.accountId, personId: f.manager.personId },
        async (_tx, client, scope) => {
          await client.query('SELECT app.set_family_context($1,$2,$3)', [
            f.familyId,
            f.manager.personId,
            'FAMILY_MANAGEMENT',
          ]);
          return scope.protect(request, callback);
        },
        f.publication.createLedger()
      ).catch((caught: unknown) => caught);
      // The root proves the physical transaction is ordinary READ COMMITTED
      // before any owner read; a REPEATABLE READ session is denied up front.
      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({
        code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
        reason: 'PROTECTED_USE_MAPPING_MISSING',
      });
      expect(callback).not.toHaveBeenCalled();
      expect(await positiveAuditCount(f)).toBe('0');
    },
    30_000
  );

  it(
    'AS04 actor, membership and Case-state changes fail closed before protected reads',
    async () => {
      // An authenticated outsider with no membership in the target family.
      const outsiderFamily = await fixture('as04-outsider-' + crypto.randomUUID());
      const outsider = await loginWithLabel(app, 'as04-outsider-actor-' + crypto.randomUUID());
      const outsiderFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
        async () => ({ 'test.source': true })
      );
      await expect(
        evaluateCurrentInterventionEligibility(
          appDb,
          {
            actor: { accountId: outsider.accountId, personId: outsider.personId },
            familyId: outsiderFamily.familyId,
            caseId: outsiderFamily.caseId,
            definition: {
              id: outsiderFamily.definitionId,
              version: outsiderFamily.version,
              contentHash: outsiderFamily.contentHash,
            },
          },
          { ...passAdapters, resolveProtectedFacts: outsiderFacts },
          outsiderFamily.publication.createLedger(),
          exactPackage
        )
      ).rejects.toThrow();
      expect(outsiderFacts).not.toHaveBeenCalled();
      expect(await positiveAuditCount(outsiderFamily)).toBe('0');

      // Committed membership removal: a fresh member with no dependent rows is
      // added and then removed, so the deletion is a real committed change.
      const removedFamily = await fixture('as04-membership-' + crypto.randomUUID());
      const departed = await loginWithLabel(app, 'as04-departed-' + crypto.randomUUID());
      await admin.query(
        'INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)',
        [removedFamily.familyId, departed.personId]
      );
      await admin.query(
        'DELETE FROM family_members WHERE family_id = $1 AND person_id = $2',
        [removedFamily.familyId, departed.personId]
      );
      const removedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
        async () => ({ 'test.source': true })
      );
      await expect(
        evaluateCurrentInterventionEligibility(
          appDb,
          {
            ...eligibilityInput(removedFamily),
            actor: { accountId: departed.accountId, personId: departed.personId },
          },
          { ...passAdapters, resolveProtectedFacts: removedFacts },
          removedFamily.publication.createLedger(),
          exactPackage
        )
      ).rejects.toThrow();
      expect(removedFacts).not.toHaveBeenCalled();
      expect(await positiveAuditCount(removedFamily)).toBe('0');

      // Committed Case closure denies the ordinary progression while no
      // protected condition fact is read.
      const closedFamily = await fixture('as04-closed-' + crypto.randomUUID());
      await updateHistoricalClosedCase(admin, "UPDATE cases SET status='CLOSED' WHERE id=$1", [
        closedFamily.caseId,
      ]);
      const closedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
        async () => ({ 'test.source': true })
      );
      const closed = await evaluateCurrentInterventionEligibility(
        appDb,
        eligibilityInput(closedFamily),
        { ...passAdapters, resolveProtectedFacts: closedFacts },
        closedFamily.publication.createLedger(),
        exactPackage
      );
      expect(closed.allowed).toBe(false);
      expect(closed.reasonCodes).toContain('CASE_NOT_CURRENT');
      expect(closedFacts).not.toHaveBeenCalled();
      expect(await positiveAuditCount(closedFamily)).toBe('0');
    },
    30_000
  );

  it(
    'AS05 denies expired and not-yet-valid admission windows before any fact read',
    async () => {
      const f = await fixture('as05-window-' + crypto.randomUUID());
      const windows = [
        { ...f.publication.qualification, validTo: new Date(Date.now() - 1_000).toISOString() },
        { ...f.publication.qualification, validFrom: new Date(Date.now() + 60_000).toISOString() },
      ];
      for (const qualification of windows) {
        const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
          async () => ({ 'test.source': true })
        );
        await expect(
          evaluateCurrentInterventionEligibility(
            appDb,
            eligibilityInput(f),
            { ...passAdapters, resolveProtectedFacts },
            f.publication.createLedger({ qualification }),
            exactPackage
          )
        ).rejects.toMatchObject({
          code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
          reason: 'PROTECTED_USE_TIME_INVALID',
        });
        expect(resolveProtectedFacts).not.toHaveBeenCalled();
      }
      expect(await positiveAuditCount(f)).toBe('0');
    },
    30_000
  );

  it(
    'AS05 a Staff revocation committed during delayed dependency acquisition is caught by delayed G1 validation',
    async () => {
      const f = await fixture('as05-delayed-' + crypto.randomUUID());
      let enteredAcquire!: () => void;
      const entered = new Promise<void>((resolve) => { enteredAcquire = resolve; });
      let releaseAcquire!: () => void;
      const hold = new Promise<void>((resolve) => { releaseAcquire = resolve; });
      const ledger = composeInterventionProtectedUseLedger({
        version: f.publication.snapshot,
        proof: f.publication.proof,
        artifactIdentity: f.publication.artifactIdentity,
        qualification: {
          async acquire() {
            enteredAcquire();
            await hold;
            return {
              status: 'ACQUIRED' as const,
              value: f.publication.qualification,
              release: async () => undefined,
            };
          },
        },
        approval: {
          async acquire() {
            return {
              status: 'ACQUIRED' as const,
              value: f.publication.approval,
              release: async () => undefined,
            };
          },
        },
      });
      const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
        async () => ({ 'test.source': true })
      );
      const evaluation = evaluateCurrentInterventionEligibility(
        appDb,
        eligibilityInput(f),
        { ...passAdapters, resolveProtectedFacts },
        ledger,
        exactPackage
      );
      await entered;
      await admin.query(
        'UPDATE staff_assignments SET revoked_at = clock_timestamp(), ' +
          'revoked_by_account_id = $2 WHERE id = $1',
        [f.publication.reviewer.assignmentId, f.publication.reviewer.accountId]
      );
      releaseAcquire();
      await expect(evaluation).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
      expect(resolveProtectedFacts).not.toHaveBeenCalled();
      expect(await positiveAuditCount(f)).toBe('0');
    },
    30_000
  );

  it(
    'AS05 surfaces the real AUTH_ACCOUNT try-lock conflict without reading protected facts',
    async () => {
      const f = await fixture('as05-nowait-' + crypto.randomUUID());
      const blocker = await appDb.connect();
      try {
        await blocker.query('BEGIN');
        await blocker.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('AUTH_ACCOUNT:' || $1::text, 0))",
          [f.manager.accountId]
        );
        const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
          async () => ({ 'test.source': true })
        );
        const error = await evaluateCurrentInterventionEligibility(
          appDb,
          eligibilityInput(f),
          { ...passAdapters, resolveProtectedFacts },
          f.publication.createLedger(),
          exactPackage
        ).catch((caught: unknown) => caught);
        expect(errorCode(error)).toBe('55P03');
        expect(resolveProtectedFacts).not.toHaveBeenCalled();
        expect(await positiveAuditCount(f)).toBe('0');
      } finally {
        await blocker.query('ROLLBACK').catch(() => undefined);
        blocker.release();
      }
    },
    30_000
  );

  it(
    'AS05 terminates a protected backend without a positive trace and recovers on the next use',
    async () => {
      const f = await fixture('as05-terminate-' + crypto.randomUUID());
      const caseVersion = await currentCaseVersion(f);
      let enteredUse!: () => void;
      const entered = new Promise<void>((resolve) => { enteredUse = resolve; });
      let backendPid = 0;
      const terminated = runProtectedInterventionUse({
        pool: appDb,
        scope: {
          familyId: f.familyId,
          accountId: f.manager.accountId,
          personId: f.manager.personId,
        },
        prepare: async () =>
          f.publication.request(
            { accountId: f.manager.accountId, personId: f.manager.personId },
            f.familyId,
            f.caseId,
            caseVersion
          ),
        ledger: f.publication.createLedger(),
        localUse: async (tx) => {
          const { rows } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          backendPid = rows[0]!.pid;
          enteredUse();
          for (;;) {
            await sleep(100);
            await tx.query('SELECT 1');
          }
        },
      }).catch((error: unknown) => error);
      await entered;
      await admin.query('SELECT pg_terminate_backend($1)', [backendPid]);
      expect(await terminated).toBeInstanceOf(Error);
      expect(await positiveAuditCount(f)).toBe('0');

      const next = await evaluateCurrentInterventionEligibility(
        appDb,
        eligibilityInput(f),
        { ...passAdapters, resolveProtectedFacts: async () => ({ 'test.source': true }) },
        f.publication.createLedger(),
        exactPackage
      );
      expect(next.allowed).toBe(true);
    },
    30_000
  );

  it(
    'AS05 a SQL exception inside protected work rolls back every write and leaves no positive',
    async () => {
      const f = await fixture('as05-sql-error-' + crypto.randomUUID());
      const caseVersion = await currentCaseVersion(f);
      const marker = 'as05-sql-error-' + crypto.randomUUID();
      const error = await runProtectedInterventionUse({
        pool: appDb,
        scope: {
          familyId: f.familyId,
          accountId: f.manager.accountId,
          personId: f.manager.personId,
        },
        prepare: async () =>
          f.publication.request(
            { accountId: f.manager.accountId, personId: f.manager.personId },
            f.familyId,
            f.caseId,
            caseVersion
          ),
        ledger: f.publication.createLedger(),
        localUse: async (tx) => {
          await insertMarker(tx, f, marker);
          await tx.query('SELECT * FROM app.test_only_missing_protected_relation');
          return 'unreachable';
        },
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(await markerCount(f, marker)).toBe('0');
      expect(await positiveAuditCount(f)).toBe('0');

      const next = await evaluateCurrentInterventionEligibility(
        appDb,
        eligibilityInput(f),
        { ...passAdapters, resolveProtectedFacts: async () => ({ 'test.source': true }) },
        f.publication.createLedger(),
        exactPackage
      );
      expect(next.allowed).toBe(true);
    },
    30_000
  );

  it(
    'AS05 a finite window carries no rollback bypass: expiry during protected work discards every write',
    async () => {
      const f = await fixture('as05-rollback-write-' + crypto.randomUUID());
      const caseVersion = await currentCaseVersion(f);
      const marker = 'as05-rollback-' + crypto.randomUUID();
      const finiteLedger = () =>
        f.publication.createLedger({
          qualification: {
            ...f.publication.qualification,
            validTo: new Date(Date.now() + 3_000).toISOString(),
          },
        });

      await expect(
        runProtectedInterventionUse({
          pool: appDb,
          scope: {
            familyId: f.familyId,
            accountId: f.manager.accountId,
            personId: f.manager.personId,
          },
          prepare: async () =>
            f.publication.request(
              { accountId: f.manager.accountId, personId: f.manager.personId },
              f.familyId,
              f.caseId,
              caseVersion
            ),
          ledger: finiteLedger(),
          localUse: async (tx) => {
            await insertMarker(tx, f, marker);
            await sleep(5_000);
            return 'positive';
          },
        })
      ).rejects.toMatchObject({
        code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
        reason: 'PROTECTED_USE_TIME_INVALID',
      });
      expect(await markerCount(f, marker)).toBe('0');
      expect(await positiveAuditCount(f)).toBe('0');
    },
    30_000
  );

  it(
    'AS05 never treats a failed or ambiguous commit acknowledgement as a success',
    async () => {
      const f = await fixture('as05-commit-' + crypto.randomUUID());
      const caseVersion = await currentCaseVersion(f);
      const run = (pool: pg.Pool, marker: string) =>
        runProtectedInterventionUse({
          pool,
          scope: {
            familyId: f.familyId,
            accountId: f.manager.accountId,
            personId: f.manager.personId,
          },
          prepare: async () =>
            f.publication.request(
              { accountId: f.manager.accountId, personId: f.manager.personId },
              f.familyId,
              f.caseId,
              caseVersion
            ),
          ledger: f.publication.createLedger(),
          localUse: async (tx) => {
            await insertMarker(tx, f, marker);
            return 'committed';
          },
        });

      const failedMarker = 'as05-commit-fail-' + crypto.randomUUID();
      const failed = await run(commitProxyPool('fail'), failedMarker).catch(
        (error: unknown) => error
      );
      expect(errorCode(failed)).toBe('COMMIT_FAILED');
      expect(await markerCount(f, failedMarker)).toBe('0');

      const ambiguousMarker = 'as05-commit-ambiguous-' + crypto.randomUUID();
      const ambiguous = await run(commitProxyPool('ambiguous'), ambiguousMarker).catch(
        (error: unknown) => error
      );
      expect(errorCode(ambiguous)).toBe('AMBIGUOUS_COMMIT_ACK');
      // The server may have committed, but the caller still receives an error
      // and never a positive return value it could treat as success.
      expect(await markerCount(f, ambiguousMarker)).toBe('1');
    },
    30_000
  );
});
