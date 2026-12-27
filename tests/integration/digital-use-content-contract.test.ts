import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { components } from '../../packages/generated/openapi.js';

const { registrationOverride } = vi.hoisted(() => ({
  registrationOverride: { enabled: false, value: null as unknown },
}));
vi.mock('@xiaoshuyin/scenes/digital-use', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xiaoshuyin/scenes/digital-use')>();
  return {
    ...actual,
    resolveDigitalUseNodeContent: (code: string) => registrationOverride.enabled && code === 'A1001'
      ? actual.resolveDigitalUseNodeContent(code, registrationOverride.value)
      : actual.resolveDigitalUseNodeContent(code),
  };
});
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import {
  FAMILY_ALLIANCE_TARGET_CODES,
  insertDigitalUseAssessmentTarget,
  recordStatement,
} from '@xiaoshuyin/domain';
import { resolveDigitalUseRuntimeNode } from '@xiaoshuyin/scenes/digital-use';
import { createAdminPool } from '../setup/db.js';
import {
  auth,
  commandHeaders,
  createFamily,
  createMember,
  login,
  loginWithLabel,
  type LoginResult,
} from '../setup/api.js';
import { createCase } from '../setup/participation.js';

interface Fixture {
  manager: LoginResult;
  familyId: string;
  caseId: string;
  caseVersion: number;
  targetPersonId: string;
}

describe('R07 Digital Use node content & mandatory target delivery', () => {
  let app: FastifyInstance;
  let admin: pg.Pool;
  let appDb: pg.Pool;
  let migrator: pg.Client;
  let baseUrl: string;

  async function ensurePolicy(featureCode: string, reviewEvidenceRef: string): Promise<void> {
    // Suites share one test database and several publish the same feature codes.
    // Only publish when no current v1 policy exists, under an advisory lock.
    await migrator.query(
      `SELECT pg_advisory_lock(hashtextextended($1,0))`,
      ['r07-content-contract-policy']
    );
    try {
      const current = await migrator.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM compliance_feature_policies
          WHERE feature_code=$1
            AND feature_contract_revision='v1'
            AND superseded_by_policy_id IS NULL`,
        [featureCode]
      );
      if ((current.rows[0]?.n ?? 0) === 0) {
        await migrator.query(
          `SELECT app.publish_compliance_feature_policy(
             $1,'v1',NULL,1,
             'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
             'R07 content contract integration basis',$2,
             now() - interval '1 minute','migration:r07-content-contract'
           )`,
          [featureCode, reviewEvidenceRef]
        );
      }
    } finally {
      await migrator.query(
        `SELECT pg_advisory_unlock(hashtextextended($1,0))`,
        ['r07-content-contract-policy']
      );
    }
  }

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    admin = createAdminPool();
    appDb = new pg.Pool({ connectionString: process.env['DATABASE_URL']! });
    migrator = new pg.Client({
      connectionString: process.env['MIGRATION_DATABASE_URL'],
    });
    await migrator.connect();
    await ensurePolicy(
      'DIGITAL_USE_ASSESSMENT_RUNTIME',
      'evidence://r07/assessment-target'
    );
    await ensurePolicy(
      'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME',
      'evidence://r07/integration'
    );
  });

  afterAll(async () => {
    // Remove only rows this suite published; other suites own their policies.
    await admin.query(
      `DELETE FROM compliance_feature_policies
        WHERE review_evidence_ref IN
              ('evidence://r07/assessment-target','evidence://r07/integration')`
    ).catch(() => undefined);
    await appDb.end().catch(() => undefined);
    await migrator.end().catch(() => undefined);
    await admin.end().catch(() => undefined);
    await app.close();
  });

  async function seedAssessmentEvidence(
    f: Fixture,
    emotion: readonly string[],
    family: string
  ): Promise<void> {
    await withRlsTransaction(
      appDb,
      {
        familyId: f.familyId,
        accountId: f.manager.accountId,
        personId: f.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (tx) => {
        const context = {
          familyId: f.familyId,
          caseId: f.caseId,
          actorAccountId: f.manager.accountId,
          actorPersonId: f.manager.personId,
          purpose: 'FAMILY_MANAGEMENT' as const,
        };
        await recordStatement(tx, context, {
          subjectPersonId: f.targetPersonId,
          sourceKind: 'OTHER_MEMBER_RELAY',
          sourcePersonId: f.manager.personId,
          occurredTimeState: 'UNKNOWN',
          confirmationStatus: 'UNCONFIRMED',
          content: `DUA:v1:01002.emotion:${JSON.stringify({
            state: 'KNOWN',
            selections: emotion,
          })}`,
        });
        await recordStatement(tx, context, {
          subjectPersonId: f.targetPersonId,
          sourceKind: 'OTHER_MEMBER_RELAY',
          sourcePersonId: f.manager.personId,
          occurredTimeState: 'UNKNOWN',
          confirmationStatus: 'UNCONFIRMED',
          content: `DUA:v1:01003.family_relationship:${JSON.stringify({
            state: 'KNOWN',
            selection: family,
          })}`,
        });
      }
    );
  }

  async function fixture(
    label: string,
    options: {
      emotion?: readonly string[];
      family?: string;
      withEvidence?: boolean;
      seedNodes?: readonly string[];
      knownManager?: LoginResult;
    } = {}
  ): Promise<Fixture> {
    const manager = options.knownManager ?? await loginWithLabel(app, `r07-${label}`);
    const family = await createFamily(app, manager.token, `r07-${label}`);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id as string;
    const child = await createMember(app, manager.token, familyId, `r7-target-${label}`, {
      ageBand: 'MINOR_14_17',
      ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(child.statusCode, child.body).toBe(201);
    const targetPersonId = child.json().personId as string;

    const kase = await createCase(app, manager.token, `r07-${label}`);
    expect(kase.statusCode, kase.body).toBe(201);
    const caseId = kase.json().id as string;
    const caseVersion = kase.json().version as number;
    await withRlsTransaction(
      appDb,
      {
        familyId,
        accountId: manager.accountId,
        personId: manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      (tx) => insertDigitalUseAssessmentTarget(tx, caseId, familyId, targetPersonId, manager.personId)
    );

    const message = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(manager.token, `r07-msg-${label}`),
      payload: { content: 'Digital use is causing a current family problem.' },
    });
    expect(message.statusCode, message.body).toBe(201);
    const messageId = message.json().id as string;

    const a1001 = resolveDigitalUseRuntimeNode('A1001');
    const a2010 = resolveDigitalUseRuntimeNode('A2010');
    await admin.query('BEGIN');
    try {
      await admin.query(`UPDATE cases SET phase='GOALS' WHERE id=$1`, [caseId]);
      await admin.query(
        `INSERT INTO problem_formulations
           (family_id,case_id,version,status,primary_problem,key_factors,
            evidence_refs,unknowns,conflicts,scene_fit,alternative_explanations,
            reassessment_conditions,exit_conditions,user_response,
            confirmed_by_person_id,confirmed_at,dependency_refs,supersedes_version)
         VALUES
           ($1,$2,1,'CONFIRMED',$3::jsonb,'[]'::jsonb,$4::jsonb,
            '[]'::jsonb,'[]'::jsonb,'DIGITAL_USE','[]'::jsonb,'[]'::jsonb,
            '[]'::jsonb,$5::jsonb,$6,now(),'[]'::jsonb,NULL)`,
        [
          familyId,
          caseId,
          JSON.stringify({ text: 'Current digital-use family problem' }),
          JSON.stringify([{ type: 'DIALOGUE_MESSAGE', id: messageId }]),
          JSON.stringify({
            kind: 'CONFIRM',
            actorPersonId: manager.personId,
            respondedAt: new Date().toISOString(),
          }),
          manager.personId,
        ]
      );
      const seededCodes = [
        a1001.nodeCode,
        a2010.nodeCode,
        ...(options.seedNodes ?? []),
      ];
      for (const nodeCode of seededCodes) {
        const node = resolveDigitalUseRuntimeNode(nodeCode);
        await admin.query(
          `INSERT INTO scene_node_states
             (family_id,case_id,scene_package_version,node_code,source_node_code,
              status,branch_reason_codes,input_refs,output_refs,revision,completed_at)
           VALUES ($1,$2,'v1',$3,$4,'COMPLETED',ARRAY['R07_FIXTURE'],
                   '[]'::jsonb,'[]'::jsonb,1,now())`,
          [familyId, caseId, node.nodeCode, node.sourceNodeCode]
        );
      }
      await admin.query('COMMIT');
    } catch (error) {
      await admin.query('ROLLBACK');
      throw error;
    }

    const f = { manager, familyId, caseId, caseVersion, targetPersonId };
    if (options.withEvidence !== false) {
      await seedAssessmentEvidence(f, options.emotion ?? ['A'], options.family ?? 'A');
    }
    return f;
  }

  async function getScene(f: Fixture) {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene`,
      headers: auth(f.manager.token),
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  }

  async function respond(
    f: Fixture,
    nodeCode: string,
    response: Record<string, unknown>,
    extra: Record<string, unknown> = {},
    key = `r07-${nodeCode.toLowerCase()}-${crypto.randomUUID()}`
  ) {
    const scene = await getScene(f);
    const node = scene.nodes.find((item: any) => item.nodeCode === nodeCode);
    const expectedNodeRevision = node?.revision ?? 0;
    return app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}/responses`,
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': key,
      },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: f.caseVersion,
        expectedNodeRevision,
        expectedScenePackageVersion: 'v1',
        response,
        ...extra,
      },
    });
  }

  async function getNode(f: Fixture, nodeCode: string, token = f.manager.token) {
    return app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}`,
      headers: auth(token),
    });
  }

  async function catalogOf(f: Fixture, token = f.manager.token) {
    const response = await getNode(f, 'A3002', token);
    expect(response.statusCode, response.body).toBe(200);
    return response.json().targetCatalog;
  }

  async function contentOf(f: Fixture, nodeCode: string, token = f.manager.token) {
    const response = await getNode(f, nodeCode, token);
    expect(response.statusCode, `${nodeCode}: ${response.body}`).toBe(200);
    return response.json().content;
  }

  function selfAssessment(answer: 'YES' | 'NO' = 'YES') {
    return {
      kind: 'SELF_ASSESSMENT',
      answers: {
        emotionAttention: answer,
        negotiatedAgreement: answer,
        trustsAgreement: answer,
        familyCoordination: answer,
        parentEmotionFluctuation: answer,
        keepsPromises: answer,
      },
    };
  }

  async function completeA3000(f: Fixture) {
    const a3000 = await respond(f, 'A3000', selfAssessment('YES'));
    expect(a3000.statusCode, a3000.body).toBe(200);
  }

  it('R07-CAT-01 delivers the ten canonical targets with a Case-specific mandatory judgment', async () => {
    const f = await fixture('cat-resolved', { emotion: ['B'], family: 'D' });
    await completeA3000(f);
    const catalog = await catalogOf(f);

    expect(catalog.mandatoryStatus).toBe('RESOLVED');
    expect(catalog.guidance).toMatchObject({
      code: 'MANDATORY_TARGETS_UNSELECTED',
      missingMandatoryTargets: [
        'EMOTION_REGULATION_1',
        'TIME_MANAGEMENT',
        'FAMILY_RELATIONSHIP',
      ],
      requiredSelection: 'MULTI',
    });
    expect(catalog.missing).toEqual([]);
    expect(catalog.targets.map((target: any) => target.code)).toEqual([
      'SLEEP',
      'EXERCISE',
      'HOBBIES',
      'CHORES',
      'FAMILY_GATHERING',
      'OUTDOOR_ACTIVITY',
      'EMOTION_REGULATION_1',
      'TIME_MANAGEMENT',
      'FAMILY_RELATIONSHIP',
      'EMOTION_REGULATION_2',
    ]);

    const mandatory = catalog.targets
      .filter((target: any) => target.mandatory)
      .map((target: any) => target.code)
      .sort();
    expect(mandatory).toEqual([
      'EMOTION_REGULATION_1',
      'FAMILY_RELATIONSHIP',
      'TIME_MANAGEMENT',
    ]);
    for (const target of catalog.targets) {
      expect(target.selected, target.code).toBe(false);
      expect(target.targetRevision, target.code).toBeNull();
    }

    expect(catalog.authority.authorityDocument).toBe('Docs/V1产品需求.md');
    expect(catalog.authority.sourceBlob).toBe(
      '379cb8cfb377924cd21ccfe55baa5aecdf207f5e'
    );
    expect(catalog.catalogVersion).toBe('family-alliance-target-catalog-v1');
  });

  it('R07-CAT-02 guides unselected mandatory targets and clears guidance after a legal selection', async () => {
    const f = await fixture('cat-guidance', { emotion: ['B'], family: 'A' });
    await completeA3000(f);

    const initial = await catalogOf(f);
    expect(initial.guidance).toMatchObject({
      code: 'MANDATORY_TARGETS_UNSELECTED',
      missingMandatoryTargets: ['EMOTION_REGULATION_1'],
      requiredSelection: 'MULTI',
    });

    const blocked = await respond(
      f,
      'A3002',
      { kind: 'TARGET_SELECTION', confirmed: true, selectedTargets: ['SLEEP'] },
      { expectedSelectionRevision: 0 }
    );
    expect(blocked.statusCode, blocked.body).toBe(422);
    expect(blocked.json().code).toBe('TARGET_SELECTION_INVALID');

    const accepted = await respond(
      f,
      'A3002',
      {
        kind: 'TARGET_SELECTION',
        confirmed: true,
        selectedTargets: ['SLEEP', 'EMOTION_REGULATION_1'],
      },
      { expectedSelectionRevision: 0 }
    );
    expect(accepted.statusCode, accepted.body).toBe(200);

    const catalog = await catalogOf(f);
    expect(catalog.guidance).toBeNull();
    expect(catalog.selectionRevision).toBeGreaterThan(0);
    const er1 = catalog.targets.find((target: any) => target.code === 'EMOTION_REGULATION_1');
    const sleep = catalog.targets.find((target: any) => target.code === 'SLEEP');
    expect(er1).toMatchObject({ mandatory: true, selected: true });
    expect(er1.targetRevision).toEqual(expect.any(Number));
    expect(sleep).toMatchObject({ mandatory: false, selected: true });
  });

  it('R07-CAT-03 reports UNAVAILABLE rather than failing when triage evidence is absent', async () => {
    const f = await fixture('cat-unavailable', { withEvidence: false });
    await completeA3000(f);
    const catalog = await catalogOf(f);

    expect(catalog.mandatoryStatus).toBe('UNAVAILABLE');
    expect(catalog.guidance).toBeNull();
    expect(catalog.targets).toHaveLength(10);
    for (const target of catalog.targets) {
      expect(target.mandatory, target.code).toBeNull();
      expect(target.selected, target.code).toBe(false);
    }
    expect(catalog.missing).toHaveLength(1);
    expect(catalog.missing[0].contentKind).toBe('INTEGRATED_TRIAGE_EVIDENCE');
  });

  it('R07-CAT-04 keeps targetCatalog off non-A3002 node reads', async () => {
    const f = await fixture('cat-scope');
    const a1001 = await getNode(f, 'A1001');
    expect(a1001.statusCode, a1001.body).toBe(200);
    expect(a1001.json().targetCatalog).toBeNull();
    expect(a1001.json().content.nodeCode).toBe('A1001');
  });

  it('R07-CAT-05 treats an empty selection as normal when no target is mandatory', async () => {
    const f = await fixture('cat-none', { emotion: ['A'], family: 'A' });
    await completeA3000(f);
    const catalog = await catalogOf(f);

    expect(catalog.mandatoryStatus).toBe('RESOLVED');
    expect(catalog.guidance).toBeNull();
    expect(catalog.missing).toEqual([]);
    expect(catalog.selectionRevision).toBe(0);
    for (const target of catalog.targets) {
      expect(target.mandatory, target.code).toBe(false);
      expect(target.selected, target.code).toBe(false);
    }
  });

  it('R07-CONTENT-01 delivers the frozen A3002 target-selection question with legal values', async () => {
    const f = await fixture('content-a3002');
    await completeA3000(f);
    const content = await contentOf(f, 'A3002');

    expect(content).toMatchObject({
      nodeCode: 'A3002',
      availability: 'AVAILABLE',
      authorityKind: 'PRODUCT_FROZEN',
      contentVersion: 'digital-use-a3002-content-v2',
      provenance: {
        contentVersion: 'digital-use-a3002-content-v2',
        authorityDocument: 'Docs/V1产品需求.md',
        authorityDocumentVersion: 'v3.9',
        sectionHeading: '## 目标清单',
      },
    });
    expect(Buffer.byteLength(content.body)).toBe(287);
    expect(createHash('sha256').update(content.body).digest('hex'))
      .toBe('7dc853d006b7e15650c20410d57d198d4e9086ac10eb3ec9deb985ba6f8700b7');
    expect(Buffer.byteLength(content.question.text)).toBe(180);
    expect(createHash('sha256').update(content.question.text).digest('hex'))
      .toBe('64420c0b2ba49e64cc981213e092194b93f8d786c89903b021179e25b3ce331e');
    expect(content.provenance.sourceBlob).toBe(
      '379cb8cfb377924cd21ccfe55baa5aecdf207f5e'
    );
    expect(content.question).toMatchObject({
      selection: 'MULTI',
      submissionKind: 'TARGET_SELECTION',
      minSelections: 0,
      maxSelections: 10,
    });
    expect(content.question.text).toContain('目标清单');
    expect(content.question.options.map((option: any) => option.value)).toEqual([
      'SLEEP',
      'EXERCISE',
      'HOBBIES',
      'CHORES',
      'FAMILY_GATHERING',
      'OUTDOOR_ACTIVITY',
      'EMOTION_REGULATION_1',
      'TIME_MANAGEMENT',
      'FAMILY_RELATIONSHIP',
      'EMOTION_REGULATION_2',
    ]);
    expect(content.missing).toEqual([]);
  });

  it('R07 A3002 purpose reads are authorized, stable on cold login and never choose targets', async () => {
    const loginCode = `t_r07_purpose_${crypto.randomUUID()}`;
    const manager = await login(app, loginCode);
    const f = await fixture('purpose-tcp', { emotion: ['B'], family: 'D', knownManager: manager });
    const url = `${baseUrl}/api/v1/cases/${f.caseId}/scene/nodes/A3002`;
    const read = async (token?: string) => fetch(url, { headers: token ? auth(token) : {} });
    const snapshot = async () => (await admin.query(`SELECT
      (SELECT to_jsonb(c) FROM cases c WHERE c.id=$1) AS kase,
      (SELECT jsonb_agg(to_jsonb(n) ORDER BY n.id) FROM scene_node_states n WHERE n.case_id=$1) AS nodes,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM digital_use_target_items t WHERE t.case_id=$1) AS targets,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM assertions a WHERE a.case_id=$1) AS assertions,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM scene_artifacts a WHERE a.case_id=$1) AS artifacts,
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM case_events e WHERE e.case_id=$1) AS events,
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM business_audit_events e WHERE e.resource_id::text=$1::text) AS audits,
      (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM dialogue_messages m WHERE m.case_id=$1) AS messages,
      (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM idempotency_keys k WHERE k.actor_account_id=$2) AS receipts,
      (SELECT jsonb_agg(to_jsonb(cr) ORDER BY cr.id) FROM consent_records cr WHERE cr.family_id=$3) AS consents`,
      [f.caseId, manager.accountId, f.familyId])).rows[0];
    const denied = async (token: string | undefined, expected: number) => {
      const response = await read(token);
      expect(response.status).toBe(expected);
      const payload = await response.json();
      expect(payload).not.toHaveProperty('content');
      expect(JSON.stringify(payload)).not.toContain('目标清单的作用');
    };
    const beforeEntry = await snapshot();
    await denied(manager.token, 409);
    expect(await snapshot()).toEqual(beforeEntry);
    // Exercise the original non-blocking, real A3000 command. Do not inject an A3002 fixture row.
    await completeA3000(f);

    const before = await snapshot();
    const first = await read(manager.token);
    expect(first.status).toBe(200);
    const initial = await first.json() as any;
    const version = 'digital-use-a3002-content-v2';
    expect(initial.content).toMatchObject({ contentVersion: version, availability: 'AVAILABLE',
      authorityKind: 'PRODUCT_FROZEN', provenance: { contentVersion: version, sourceBlob: '379cb8cfb377924cd21ccfe55baa5aecdf207f5e',
        authorityDocument: 'Docs/V1产品需求.md', authorityDocumentVersion: 'v3.9', sectionHeading: '## 目标清单' },
      missing: [] });
    expect(createHash('sha256').update(initial.content.body).digest('hex'))
      .toBe('7dc853d006b7e15650c20410d57d198d4e9086ac10eb3ec9deb985ba6f8700b7');
    expect(createHash('sha256').update(initial.content.question.text).digest('hex'))
      .toBe('64420c0b2ba49e64cc981213e092194b93f8d786c89903b021179e25b3ce331e');
    expect(initial.targetCatalog.targets).toHaveLength(10);
    expect(initial.targetCatalog.mandatoryStatus).toBe('RESOLVED');
    expect(initial.targetCatalog.guidance.missingMandatoryTargets)
      .toEqual(['EMOTION_REGULATION_1', 'TIME_MANAGEMENT', 'FAMILY_RELATIONSHIP']);
    expect(initial.targetCatalog.selectionRevision).toBe(0);
    expect(initial.targetCatalog.targets.every((t: any) => !t.selected && t.targetRevision === null)).toBe(true);
    expect(await snapshot()).toEqual(before);

    expect((await fetch(baseUrl + '/api/v1/auth/logout', { method: 'POST', headers: auth(manager.token) })).status)
      .toBe(204);
    await denied(manager.token, 401);
    const relogin = await fetch(baseUrl + '/api/v1/auth/wechat', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: loginCode }),
    });
    expect(relogin.status).toBe(200);
    const actor = await relogin.json() as { accountId: string; person: { id: string }; sessionToken: string };
    expect(actor.accountId).toBe(manager.accountId);
    expect(actor.person.id).toBe(manager.personId);
    expect(actor.sessionToken).not.toBe(manager.token);
    const newToken = actor.sessionToken;
    const outsider = await loginWithLabel(app, 'a3002-purpose-outsider');
    expect((await createFamily(app, outsider.token, 'a3002-purpose-outsider')).statusCode).toBe(201);

    const coldBefore = await snapshot();
    const cold = await read(newToken);
    expect(cold.status).toBe(200);
    const restored = await cold.json() as any;
    expect(restored.content).toEqual(initial.content);
    expect(restored.targetCatalog).toEqual(initial.targetCatalog);
    await denied(outsider.token, 404);
    await denied(undefined, 401);
    expect(await snapshot()).toEqual(coldBefore);

    // A read grants no additional ability to write. Exercise the existing live command and original mandatory rule.
    const resumed = { ...f, manager: { ...manager, token: newToken } };
    const blocked = await respond(resumed, 'A3002',
      { kind: 'TARGET_SELECTION', confirmed: true, selectedTargets: ['SLEEP'] }, { expectedSelectionRevision: 0 });
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().code).toBe('TARGET_SELECTION_INVALID');
    expect(await snapshot()).toEqual(coldBefore);
    const saved = await respond(resumed, 'A3002', { kind: 'TARGET_SELECTION', confirmed: true,
      selectedTargets: ['SLEEP', 'EMOTION_REGULATION_1', 'TIME_MANAGEMENT', 'FAMILY_RELATIONSHIP'] },
      { expectedSelectionRevision: 0 });
    expect(saved.statusCode).toBe(200);
    const postWrite = await snapshot();
    const afterSave = await read(newToken);
    expect(afterSave.status).toBe(200);
    const chosen = await afterSave.json() as any;
    expect(chosen.content).toEqual(initial.content);
    expect(chosen.targetCatalog.guidance).toBeNull();
    expect(chosen.targetCatalog.selectionRevision).toBeGreaterThan(0);
    expect(chosen.targetCatalog.targets.filter((t: any) => t.selected).map((t:any) => t.code))
      .toEqual(['SLEEP', 'EMOTION_REGULATION_1', 'TIME_MANAGEMENT', 'FAMILY_RELATIONSHIP']);
    expect(await snapshot()).toEqual(postWrite);
    // Isolated test fixture removes this actor's actual present manager authorization.
    // This is not an API or a new transfer/permission feature; a different adult is created only for the fixture.
    const other = await createMember(app, newToken, f.familyId, 'a3002-fixture-adult',
      { ageBand: 'ADULT', ageBandSource: 'OTHER_MEMBER_RELAY' });
    expect(other.statusCode).toBe(201);
    expect((await admin.query('UPDATE families SET created_by_person_id=$3 WHERE id=$1 AND created_by_person_id=$2',
      [f.familyId, manager.personId, other.json().personId])).rowCount).toBe(1);
    const withdrawn = await snapshot();
    await denied(newToken, 404);
    expect(await snapshot()).toEqual(withdrawn);
  });

  it('R07-CONTENT-02 delivers the ten target pages from frozen product text', async () => {
    const targetPages = [
      'A3010',
      'A3020',
      'A3040',
      'A3050',
      'A3060',
      'A3070',
      'A3080',
      'A3090',
      'A3100',
      'A3110',
    ];
    const f = await fixture('content-pages', { seedNodes: targetPages });

    const sleep = await contentOf(f, 'A3010');
    expect(sleep.availability).toBe('AVAILABLE');
    expect(sleep.body).toContain('改善睡眠包括睡眠卫生教育和睡眠习惯养成两个部分');
    expect(sleep.provenance.sectionHeading).toBe('### 改善睡眠。');

    const er1 = await contentOf(f, 'A3080');
    expect(er1.body).toContain('适合家长和孩子之间偶尔有冲突');

    const timeManagement = await contentOf(f, 'A3090');
    expect(timeManagement).toMatchObject({
      availability: 'AVAILABLE',
      body: null,
      question: null,
    });
    expect(timeManagement.provenance.sectionHeading).toBe('**时间管理。**');

    for (const nodeCode of targetPages) {
      const content = await contentOf(f, nodeCode);
      expect(content.availability, nodeCode).toBe('AVAILABLE');
      expect(content.authorityKind, nodeCode).toBe('PRODUCT_FROZEN');
    }
  });

  it('R07-CONTENT-03 retains the exact professional missing list outside A1001 facts (B04-38-G)', async () => {
    const f = await fixture('content-professional', { seedNodes: ['01002', '01003', '01000'] });
    for (const node of ['01002', '01003', '01000']) {
      const content = await contentOf(f, node);
      expect(content.availability).toBe('UNAVAILABLE');
      expect(content.authorityKind).toBeNull();
      expect(content.provenance).toBeNull();
      expect(content.body).toBeNull();
      expect(content.question).toBeNull();
      expect(content.missing.map((item: any) => item.contentKind)).toEqual([
        'PROFESSIONAL_APPROVED_CONTENT',
        'APPROVED_CONTENT_VERSION',
      ]);
    }
  });

  async function factsFixture(label: string): Promise<Fixture> {
    const manager = await loginWithLabel(app, `b04-${label}`);
    const family = await createFamily(app, manager.token, `b04-${label}`);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id;
    const child = await createMember(app, manager.token, familyId, label, {
      ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(child.statusCode, child.body).toBe(201);
    const startHeaders = commandHeaders(manager.token, `b04-w1-${label}`);
    const created = await app.inject({
      method: 'POST', url: '/api/v1/cases', headers: startHeaders, payload: { mode: 'START_PRIMARY' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const caseId = created.json().id;
    const statement = await app.inject({
      method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(manager.token, `b04-w2-${label}`),
      payload: {
        mode: 'INITIAL_PROBLEM_STATEMENT', content: '想了解孩子的电脑和游戏设备使用情况。',
        expectedCaseVersion: created.json().version, source: 'RELAYED_BY_SUBMITTER',
        submission: { kind: 'W1_CREATED', startIdempotencyKey: startHeaders['idempotency-key'] },
      },
    });
    expect(statement.statusCode, statement.body).toBe(201);
    const targetPersonId = child.json().personId;
    const start = await app.inject({
      method: 'POST', url: `/api/v1/cases/${caseId}/assessments`,
      headers: commandHeaders(manager.token, `b04-w3-${label}`),
      payload: {
        mode: 'INITIAL_PROBLEM_STATEMENT', initialStatementId: statement.json().id,
        expectedCaseVersion: created.json().version, targetPersonId,
      },
    });
    expect(start.statusCode, start.body).toBe(200);
    expect(start.json().currentNode.nodeCode).toBe('A1001');
    return { manager, familyId, caseId, targetPersonId, caseVersion: start.json().caseVersion };
  }

  const factInput: components['schemas']['A1001Response'] = {
    reportedAgeYears: 5,
    devices: ['COMPUTER', 'COMPUTER', 'GAME_CONSOLE_OR_DEVICE'],
    purposeDurations: {
      learningResearchHomework: { state: 'KNOWN', minutesPerDay: 75, certainty: 'ESTIMATE' },
      necessaryContact: { state: 'UNKNOWN' },
      entertainmentGamingVideoSocialNonLearning: { state: 'DECLINED' },
    },
    functionalImpact: {
      sleep: { state: 'KNOWN', impacted: false },
      studyOrNecessaryAffairs: { state: 'NOT_COLLECTED' },
      realWorldActivityDisplacement: { state: 'NOT_APPLICABLE' },
    },
  };

  // Compile-time contract checks accompany the runtime strict-union checks.
  type DurationInput = components['schemas']['A1001Response']['purposeDurations']['necessaryContact'];
  // @ts-expect-error A known duration needs certainty.
  const incompleteKnown: DurationInput = { state: 'KNOWN', minutesPerDay: 1 };
  // @ts-expect-error Unknown is not an invented known-zero payload.
  const filledUnknown: DurationInput = { state: 'UNKNOWN', minutesPerDay: 0 };
  void incompleteKnown;
  void filledUnknown;

  async function businessSnapshot(f: Fixture) {
    return (await admin.query(
      `SELECT
        (SELECT to_jsonb(c) FROM cases c WHERE id=$1) AS case_row,
        (SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM scene_node_states n WHERE case_id=$1) AS nodes,
        (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM assertions a WHERE case_id=$1) AS assertions,
        (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM scene_artifacts a WHERE case_id=$1) AS artifacts,
        (SELECT count(*) FROM case_events WHERE case_id=$1) AS events,
        (SELECT count(*) FROM business_audit_events WHERE resource_id=$1) AS audits`, [f.caseId],
    )).rows[0];
  }

  it('B04-38-A/D/F reads and submits generated A1001 facts over real TCP, retaining source and replay', async () => {
    const f = await factsFixture('tcp-facts');
    const before = await businessSnapshot(f);
    const read = await fetch(`${baseUrl}/api/v1/cases/${f.caseId}/scene/nodes/A1001`, {
      headers: auth(f.manager.token),
    });
    expect(read.status).toBe(200);
    const node = await read.json() as any;
    expect(node.content).toMatchObject({
      availability: 'AVAILABLE', authorityKind: 'PRODUCT_FROZEN', question: null, missing: [],
      contentVersion: 'digital-use-a1001-product-facts-v1',
      provenance: { sourceBlob: '139cbe39153fcc5303b46a9d0f2b77e37a547030', sectionHeading: '原始需求正文镜像 / A1001' },
    });
    expect(node.content.body).toContain('最近两周平均每天');
    expect(node.targetCatalog).toBeNull();
    expect(await businessSnapshot(f)).toEqual(before);
    const headers = { ...commandHeaders(f.manager.token, 'b04-facts'), 'content-type': 'application/json' };
    const body = JSON.stringify({
      targetPersonId: f.targetPersonId, expectedCaseVersion: node.caseVersion,
      expectedNodeRevision: node.node.revision, expectedScenePackageVersion: node.scenePackageVersion,
      response: factInput,
    });
    const submit = () => fetch(`${baseUrl}/api/v1/cases/${f.caseId}/scene/nodes/A1001/responses`, {
      method: 'POST', headers, body,
    });
    const response = await submit();
    expect(response.status).toBe(200);
    const result = await response.json();
    const saved = await businessSnapshot(f);
    const replay = await submit();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(result);
    expect(await businessSnapshot(f)).toEqual(saved);
    const rows = (await admin.query(
      `SELECT * FROM assertions WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%' ORDER BY content`, [f.caseId],
    )).rows;
    expect(rows).toHaveLength(8);
    for (const row of rows) expect(row).toMatchObject({
      subject_person_id: f.targetPersonId, source_person_id: f.manager.personId,
      source_kind: 'OTHER_MEMBER_RELAY', confirmation_status: 'UNCONFIRMED',
    });
    const values = Object.fromEntries(rows.map(row => {
      const split = row.content.indexOf(':', 'DUA:v1:'.length);
      return [row.content.slice('DUA:v1:'.length, split), JSON.parse(row.content.slice(split + 1))];
    }));
    expect(values['a1001.devices']).toEqual(['COMPUTER', 'GAME_CONSOLE_OR_DEVICE']);
    expect(values['a1001.duration.learning_research_homework']).toEqual(factInput.purposeDurations.learningResearchHomework);
    expect(values['a1001.duration.necessary_contact']).toEqual({ state: 'UNKNOWN' });
    expect(values['a1001.duration.entertainment_gaming_video_social_non_learning']).toEqual({ state: 'DECLINED' });
    expect(values['a1001.impact.sleep']).toEqual({ state: 'KNOWN', impacted: false });
    expect(values['a1001.impact.study_or_necessary_affairs']).toEqual({ state: 'NOT_COLLECTED' });
    expect(values['a1001.impact.real_world_activity_displacement']).toEqual({ state: 'NOT_APPLICABLE' });
    expect((result as any).currentNode.nodeCode).toBe('01002');
    expect((await admin.query('SELECT age_band FROM person_compliance_profiles WHERE person_id=$1', [f.targetPersonId])).rows[0].age_band).toBe('MINOR_14_17');
  });

  it('B04-38-F content availability does not bypass current Case, node, package or target mutation checks', async () => {
    const f = await factsFixture('stale-facts');
    const node = (await getNode(f, 'A1001')).json();
    const outsiderCase = await factsFixture('other-case');
    for (const [extra, code] of [
      [{ expectedCaseVersion: node.caseVersion + 1 }, 'STALE_CASE_VERSION'],
      [{ expectedNodeRevision: node.node.revision + 1 }, 'STALE_NODE_REVISION'],
      [{ expectedScenePackageVersion: 'bad' }, 'VALIDATION_ERROR'],
      [{ targetPersonId: outsiderCase.targetPersonId }, 'TARGET_SCOPE_INVALID'],
    ] as const) {
      const before = await businessSnapshot(f);
      const denied = await respond(f, 'A1001', factInput, extra);
      expect(denied.json().code, denied.body).toBe(code);
      expect(denied.statusCode).not.toBe(200);
      expect(await businessSnapshot(f)).toEqual(before);
    }
  });

  it('B04-38-E/F rejects invented professional answers and unknown devices without partial writes', async () => {
    const f = await factsFixture('invalid-facts');
    for (const response of [
      ...['source', 'diagnosis', 'score', 'professionalApproved'].map(key => ({ ...factInput, [key]: true })),
      { ...factInput, devices: [] }, { ...factInput, devices: ['UNKNOWN'] },
      { ...factInput, historicalDurationBand: 'A' },
    ]) {
      const before = await businessSnapshot(f);
      const rejected = await respond(f, 'A1001', response);
      expect(rejected.statusCode, rejected.body).toBe(422);
      expect(rejected.json().code).toBe('SCENE_RESPONSE_INVALID');
      expect(await businessSnapshot(f)).toEqual(before);
    }
    const other = await loginWithLabel(app, 'b04-outsider');
    const before = await businessSnapshot(f);
    expect((await getNode(f, 'A1001', other.token)).statusCode).toBe(404);
    expect(await businessSnapshot(f)).toEqual(before);
  });

  it.each([null, {}, {
    authorityDocument: 'Docs/V1产品需求.md', authorityDocumentVersion: 'v3.9',
    sourceBlob: '139cbe39153fcc5303b46a9d0f2b77e37a547030',
    sectionHeading: '原始需求正文镜像 / A1001', contentVersion: 'mismatch',
  }])('B04-38-B actual resolver rejects registration %j through the PG-backed HTTP read', async binding => {
    const f = await factsFixture('bad-binding');
    const before = await businessSnapshot(f);
    registrationOverride.enabled = true;
    registrationOverride.value = binding;
    try {
      const content = await contentOf(f, 'A1001');
      expect(content).toMatchObject({ availability: 'UNAVAILABLE', authorityKind: null, provenance: null, body: null, question: null });
      expect(content.missing.map((entry: any) => entry.contentKind)).toEqual(binding && 'contentVersion' in binding
        ? ['APPROVED_CONTENT_VERSION'] : ['NODE_CONTENT_NOT_REGISTERED', 'APPROVED_CONTENT_VERSION']);
      expect(await businessSnapshot(f)).toEqual(before);
    } finally {
      registrationOverride.enabled = false;
      registrationOverride.value = null;
    }
  });

  it('R07-CONTENT-04 fails closed for unregistered structured nodes and rejects unknown nodes', async () => {
    const f = await fixture('content-unregistered', { seedNodes: ['A3011', 'A3012'] });
    for (const nodeCode of ['A2010', 'A3011', 'A3012']) {
      const content = await contentOf(f, nodeCode);
      expect(content.availability, nodeCode).toBe('UNAVAILABLE');
      expect(content.missing.map((item: any) => item.contentKind), nodeCode).toEqual([
        'NODE_CONTENT_NOT_REGISTERED',
      ]);
    }

    const unknown = await getNode(f, 'A200401');
    expect(unknown.statusCode, unknown.body).toBe(404);
    expect(unknown.json().code).toBe('SCENE_NODE_NOT_FOUND');
  });

  async function setReadFixtureNode(
    f: Fixture,
    nodeCode: string,
    status: 'AVAILABLE' | 'IN_PROGRESS',
    reasons: string[],
    inputRefs: object[] = []
  ) {
    await admin.query(
      `UPDATE scene_node_states
          SET status=$3, completed_at=NULL, revision=revision+1,
              branch_reason_codes=$4, input_refs=$5
        WHERE case_id=$1 AND node_code=$2`,
      [f.caseId, nodeCode, status, reasons, JSON.stringify(inputRefs)]
    );
  }

  it('reads the legacy A3082 projection without materializing a node row', async () => {
    // This represents a pre-upgrade ER1 case waiting on feasibility.
    const f = await fixture('legacy-er1-projection', { seedNodes: ['A3080', 'A3081'] });
    await setReadFixtureNode(f, 'A3081', 'AVAILABLE', ['TARGET_SELECTED']);
    await admin.query(
      `INSERT INTO digital_use_target_items
         (family_id, case_id, scene_package_version, target_code, selection_revision,
          revision, selected, concrete_target_text, created_by_person_id)
       SELECT $1, $2, 'v1', code, 1, 1, code='EMOTION_REGULATION_1',
              CASE WHEN code='EMOTION_REGULATION_1' THEN $3 END, $4
         FROM unnest($5::text[]) AS codes(code)`,
      [f.familyId, f.caseId, 'Pause before replying about digital use.', f.manager.personId,
        FAMILY_ALLIANCE_TARGET_CODES]
    );
    expect((await getScene(f)).activeNodes).toContainEqual(
      expect.objectContaining({ nodeCode: 'A3082', status: 'AVAILABLE', revision: 1 })
    );

    const response = await getNode(f, 'A3082');
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      node: { nodeCode: 'A3082', status: 'AVAILABLE', revision: 1 },
      content: { nodeCode: 'A3082', availability: 'UNAVAILABLE' },
    });
    const stored = await admin.query(
      `SELECT 1 FROM scene_node_states WHERE case_id=$1 AND node_code='A3082'`,
      [f.caseId]
    );
    expect(stored.rows).toEqual([]);
  });

  it('shows preparation advice and a caregiver-readable timeline prompt', async () => {
    const f = await fixture('family-guidance', { seedNodes: ['A2004', 'A2005', 'A2007'] });
    await setReadFixtureNode(f, 'A2004', 'IN_PROGRESS', ['A2004_DISCUSS_WITH_CHILD']);
    await setReadFixtureNode(f, 'A2005', 'IN_PROGRESS', ['A2005_LEARN_DURING_PRACTICE']);
    await setReadFixtureNode(f, 'A2007', 'IN_PROGRESS', ['A2007_TIMELINE_REQUIRED']);

    const collaborative = await contentOf(f, 'A2004');
    expect(collaborative.availability).toBe('AVAILABLE');
    expect(collaborative.body).toContain('先问问孩子希望怎么安排');
    const solution = await contentOf(f, 'A2005');
    expect(solution.availability).toBe('AVAILABLE');
    expect(solution.body).toContain('过程中再了解');
    const timeline = await contentOf(f, 'A2007');
    expect(timeline.availability).toBe('AVAILABLE');
    expect(timeline.body).toContain('与家庭成员沟通');
    expect(timeline.body).toContain('6 天');
    expect(timeline.body).toContain('回顾进展');
    expect(timeline.body).toContain('合约准备需要几天');
    expect(timeline.body).not.toMatch(/allianceCommunicationDays|reviewDate|contractPreparationDays/);
    expect(timeline.body).toContain('尚未安排提醒');
  });

  it.each(['A2006', 'A2008'] as const)('personalizes %s only from the viewer’s current A200401 evidence', async (nodeCode) => {
    const f = await fixture(`own-marker-${nodeCode.toLowerCase()}`, { seedNodes: [nodeCode] });
    const { staleId, ownId, relayId, disputedId } = await withRlsTransaction(
      appDb,
      {
        familyId: f.familyId,
        accountId: f.manager.accountId,
        personId: f.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      },
      async (tx) => {
        const context = {
          familyId: f.familyId,
          caseId: f.caseId,
          actorAccountId: f.manager.accountId,
          actorPersonId: f.manager.personId,
          purpose: 'FAMILY_MANAGEMENT' as const,
        };
        const answer = {
          sourceKind: 'SELF_STATEMENT' as const,
          sourcePersonId: f.manager.personId,
          subjectPersonId: f.manager.personId,
          occurredTimeState: 'UNKNOWN' as const,
          confirmationStatus: 'UNCONFIRMED' as const,
        };
        const old = await recordStatement(tx, context, {
          ...answer,
          content: 'DUA:v1:a2003.reason:{"state":"KNOWN","text":"OLD_MARKER_REASON"}',
        });
        await recordStatement(tx, context, {
          ...answer,
          content: 'DUA:v1:a2003.reason:{"state":"KNOWN","text":"CURRENT_BUT_NOT_MARKER"}',
          supersedesId: old.id,
        });
        const difficulty = await recordStatement(tx, context, {
          ...answer,
          content: 'DUA:v1:a2003.difficulties:{"state":"KNOWN","text":"吃晚饭前孩子很难停下来"}',
        });
        const childRelay = await recordStatement(tx, context, {
          ...answer,
          sourceKind: 'OTHER_MEMBER_RELAY',
          subjectPersonId: f.targetPersonId,
          content: 'DUA:v1:a2003.difficulties:{"state":"KNOWN","text":"OTHER_SUBJECT_REASON"}',
        });
        const disputed = await recordStatement(tx, context, {
          ...answer,
          confirmationStatus: 'DISPUTED',
          content: 'DUA:v1:a2003.reason:{"state":"KNOWN","text":"DISPUTED_REASON"}',
        });
        return { staleId: old.id, ownId: difficulty.id, relayId: childRelay.id, disputedId: disputed.id };
      }
    );
    const setMarkerRefs = (ids: string[]) => setReadFixtureNode(f, nodeCode, 'AVAILABLE', [], [
      {
        type: 'RECORD_MARKER',
        markerCode: 'A200401',
        evidenceRefs: ids.map((id) => ({ type: 'ASSERTION', id })),
      },
    ]);
    await setMarkerRefs([staleId, ownId, relayId]);

    const content = await contentOf(f, nodeCode);
    expect(content.availability).toBe('AVAILABLE');
    expect(content.body).toContain('吃晚饭前孩子很难停下来');
    expect(content.body).toContain(nodeCode === 'A2006' ? '让孩子参与' : '谁能提供支持');
    expect(content.body).not.toMatch(/OLD_MARKER_REASON|CURRENT_BUT_NOT_MARKER|OTHER_SUBJECT_REASON/);

    await setMarkerRefs([staleId, relayId, disputedId]);
    const generic = await contentOf(f, nodeCode);
    expect(generic.availability).toBe('AVAILABLE');
    expect(generic.body).not.toMatch(/你之前提到|OLD_MARKER_REASON|CURRENT_BUT_NOT_MARKER|OTHER_SUBJECT_REASON|DISPUTED_REASON/);
  });

  it('directs an unsigned contract to an existing family-alliance task without changing either stream', async () => {
    const f = await fixture('alliance-before-signing', { seedNodes: ['A4010', 'A3001'] });
    await setReadFixtureNode(f, 'A4010', 'AVAILABLE', ['PHONE_USE_CONTRACT_TOOL_CATALOG_COMPLETE']);

    const closedLane = await contentOf(f, 'A4010');
    expect(closedLane.availability).toBe('AVAILABLE');
    expect(closedLane.body).toContain('孩子不愿签约');
    expect(closedLane.navigation).toBeUndefined();

    await setReadFixtureNode(f, 'A3001', 'AVAILABLE', ['FAMILY_ALLIANCE_SELF_ASSESSMENT_COMPLETE']);
    const before = await getScene(f);
    const response = await getNode(f, 'A4010');
    expect(response.statusCode, response.body).toBe(200);
    const content = response.json().content;
    expect(content.navigation).toEqual({ nodeCode: 'A3001', label: '继续家庭使用手机联盟' });
    expect(response.json().reachableNodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ nodeCode: content.navigation.nodeCode }),
    ]));
    const destination = await getNode(f, content.navigation.nodeCode);
    expect(destination.statusCode, destination.body).toBe(200);
    expect(destination.json().content).toMatchObject({
      availability: 'AVAILABLE',
      body: expect.stringContaining('家长可以先说一件自己愿意做的事'),
    });
    expect((await getScene(f)).nodes).toEqual(before.nodes);
  });

  it('lets a parent who reports a signing refusal continue from the first contract screen', async () => {
    const f = await fixture('parent-before-contract', { seedNodes: ['A4001', 'A3000'] });
    await setReadFixtureNode(f, 'A4001', 'AVAILABLE', ['PHONE_USE_CONTRACT_PARALLEL_STREAM_AVAILABLE']);
    await setReadFixtureNode(f, 'A3000', 'AVAILABLE', ['FAMILY_ALLIANCE_PARALLEL_STREAM_AVAILABLE']);

    const note = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/messages`,
      headers: commandHeaders(f.manager.token, 'r07-parent-reports-refusal'),
      payload: { content: '孩子跟我说暂时不想签手机合约。我想先从家里共同能做的事开始。' },
    });
    expect(note.statusCode, note.body).toBe(201);
    const { navigation } = await contentOf(f, 'A4001');
    expect(navigation?.nodeCode).toBe('A3000');
    expect(navigation.label).toContain('家庭使用手机联盟');
    await completeA3000(f);
    const stored = await admin.query(
      `SELECT source_person_id,
              (SELECT count(*)::int FROM digital_use_contract_versions WHERE case_id=$1) AS contracts
       FROM dialogue_messages WHERE case_id=$1 AND id=$2`,
      [f.caseId, note.json().id]
    );
    expect(stored.rows).toEqual([{ source_person_id: f.manager.personId, contracts: 0 }]);
  });

  it('R07-AUTH-01 denies the enriched node read to a non-member', async () => {
    const f = await fixture('content-auth');
    const outsider = await loginWithLabel(app, 'r07-outsider');
    const otherFamily = await createFamily(app, outsider.token, 'r07-outsider');
    expect(otherFamily.statusCode, otherFamily.body).toBe(201);

    const response = await getNode(f, 'A3002', outsider.token);
    expect(response.statusCode, response.body).toBe(404);
    expect(response.json().code).toBe('CASE_NOT_FOUND');
  });
});
