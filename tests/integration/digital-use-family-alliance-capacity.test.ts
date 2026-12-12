import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import {
  canonicalJson,
  getFamilyAllianceSceneEvidenceText,
  getSceneEvidenceText,
  insertDigitalUseAssessmentTarget,
  insertDigitalUseNodeCompletedEvent,
  listCurrentSceneEvidenceStatements,
  recordStatement,
} from '@xiaoshuyin/domain';
import {
  DigitalUseSceneResponse,
  FamilyAllianceProgressResponse,
  type DigitalUseSceneResponseType,
} from '@xiaoshuyin/contracts';
import { resolveDigitalUseRuntimeNode } from '@xiaoshuyin/scenes/digital-use';
import { createAdminPool } from '../setup/db.js';
import {
  auth,
  commandHeaders,
  createFamily,
  createMember,
  loginWithLabel,
  type LoginResult,
} from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { registerFamilyAllianceCapacityTransportTests } from '../support/family-alliance-capacity-transport.js';

interface Fixture {
  manager: LoginResult;
  familyId: string;
  caseId: string;
  caseVersion: number;
  targetPersonId: string;
}

describe('Slice 13 FAMILY_ALLIANCE evidence capacity', () => {
  let app: FastifyInstance;
  let origin: string;
  let admin: pg.Pool;
  let appDb: pg.Pool;
  let migrator: pg.Client;
  const policyIds: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
    admin = createAdminPool();
    appDb = new pg.Pool({ connectionString: process.env['DATABASE_URL']! });
    migrator = new pg.Client({
      connectionString: process.env['MIGRATION_DATABASE_URL'],
    });
    await migrator.connect();
    await migrator.query("SET lock_timeout = '210s'");
    for (const feature of ['DIGITAL_USE_ASSESSMENT_RUNTIME', 'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME']) {
      // Match the policy leases used by the other Digital Use TCP fixtures.
      await migrator.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [`test:compliance-policy:${feature}:v1`]);
      const { rows: [current] } = await migrator.query<{ policy_version: number; compatible: boolean }>(
        `SELECT policy_version, (effective_from <= now()
                AND anthropomorphic_applicability = 'NOT_APPLICABLE'
                AND minor_access_rule = 'BASELINE' AND ai_disclosure_rule = 'BASELINE'
                AND generated_content_label_rule = 'BASELINE' AND usage_reminder_rule = 'BASELINE') AS compatible
           FROM compliance_feature_policies
          WHERE feature_code = $1 AND feature_contract_revision = 'v1' AND effective_until IS NULL`,
        [feature],
      );
      if (current) {
        if (!current.compatible) {
          throw new Error(`Capacity fixture requires an effective baseline policy for ${feature} v1 (existing version ${current.policy_version})`);
        }
        continue;
      }

      const published = await migrator.query<{ id: string }>(
        `SELECT app.publish_compliance_feature_policy(
           $1,'v1',NULL,(SELECT coalesce(max(policy_version),0)+1
               FROM compliance_feature_policies WHERE feature_code = $1 AND feature_contract_revision = 'v1'),
           'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
           'Slice 13 capacity integration','evidence://slice13/capacity-integration',
           now() - interval '1 minute','migration:slice13-capacity-integration'
         ) AS id`,
        [feature],
      );
      const policy = published.rows[0];
      if (!policy) throw new Error(`No policy returned when preparing ${feature}`);
      policyIds.push(policy.id);
    }
  }, 450_000); // Includes the bounded waits for both shared policy leases.

  afterAll(async () => {
    try {
      if (policyIds.length > 0) {
        await admin.query('DELETE FROM compliance_feature_policies WHERE id = ANY($1::uuid[])', [policyIds]);
      }
    } finally {
      await Promise.all([appDb?.end(), migrator?.end(), admin?.end(), app?.close()]);
    }
  });

  async function seedAssessmentEvidence(
    f: Fixture,
    emotion: readonly string[] = ['A'],
    family = 'A'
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

  async function fixture(label: string): Promise<Fixture> {
    const manager = await loginWithLabel(app, `fa-${label}`);
    const family = await createFamily(app, manager.token, `fa-${label}`);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id as string;
    const child = await createMember(app, manager.token, familyId, `r3-target-${label}`, {
      ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(child.statusCode, child.body).toBe(201);
    const targetPersonId = child.json().personId as string;

    const kase = await createCase(app, manager.token, `fa-${label}`);
    expect(kase.statusCode, kase.body).toBe(201);
    const caseId = kase.json().id as string;
    const caseVersion = kase.json().version as number;
    await withRlsTransaction(appDb, {
      familyId, accountId: manager.accountId, personId: manager.personId, purpose: 'FAMILY_MANAGEMENT',
    }, tx => insertDigitalUseAssessmentTarget(tx, caseId, familyId, targetPersonId, manager.personId));

    const message = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(manager.token, `fa-msg-${label}`),
      payload: { content: 'Digital use is causing a current family problem.' },
    });
    expect(message.statusCode, message.body).toBe(201);
    const messageId = message.json().id as string;

    const a1001 = resolveDigitalUseRuntimeNode('A1001');
    const a2010 = resolveDigitalUseRuntimeNode('A2010');
    const seedClient = await admin.connect();
    try {
      await seedClient.query('BEGIN');
      await seedClient.query(
        `UPDATE cases SET phase='GOALS' WHERE id=$1`,
        [caseId]
      );
      await seedClient.query(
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
      for (const node of [a1001, a2010]) {
        await seedClient.query(
          `INSERT INTO scene_node_states
             (family_id,case_id,scene_package_version,node_code,source_node_code,
              status,branch_reason_codes,input_refs,output_refs,revision,completed_at)
           VALUES ($1,$2,'v1',$3,$4,'COMPLETED',ARRAY['SLICE13_FIXTURE'],
                   '[]'::jsonb,'[]'::jsonb,1,now())`,
          [familyId, caseId, node.nodeCode, node.sourceNodeCode]
        );
      }
      await seedClient.query('COMMIT');
    } catch (error) {
      await seedClient.query('ROLLBACK');
      throw error;
    } finally {
      seedClient.release();
    }

    const f = { manager, familyId, caseId, caseVersion, targetPersonId };
    await seedAssessmentEvidence(f);
    return f;
  }

  async function getScene(f: Fixture) {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene`,
      headers: auth(f.manager.token),
    });
    expect(response.statusCode, response.body).toBe(200);
    return DigitalUseSceneResponse.parse(response.json());
  }

  async function respond(
    f: Fixture,
    nodeCode: string,
    response: Record<string, unknown>,
    extra: Record<string, unknown> = {},
    key = `fa-${nodeCode.toLowerCase()}-${crypto.randomUUID()}`
  ) {
    const scene = await getScene(f);
    const node = scene.nodes.find(item => item.nodeCode === nodeCode);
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

  function sleepFeasibility(concreteTargetText: string) {
    return {
      kind: 'FEASIBILITY',
      feasibility: {
        problemBehavior: {
          concreteBehavior: { state: 'KNOWN', text: 'Current sleep-related phone behaviour' },
          need: { state: 'KNOWN', text: 'Immediate entertainment need' },
          motivationBenefit: { state: 'KNOWN', text: 'Immediate enjoyment' },
          abilityConditions: { state: 'KNOWN', text: 'Phone remains available' },
          challengeResistance: { state: 'UNKNOWN' },
        },
        replacementBehavior: {
          concreteQuantified: { state: 'KNOWN', concreteTargetText },
          need: { state: 'KNOWN', rating: 8 },
          motivationBenefit: { state: 'KNOWN', rating: 7 },
          abilityPossibility: { state: 'KNOWN', rating: 6 },
          challengeResistance: { state: 'UNKNOWN' },
        },
      },
    };
  }

  function sleepProgress(note: string) {
    return {
      kind: 'PROGRESS',
      progress: {
        kind: 'GENERAL_MATRIX',
        taskPlan: { state: 'KNOWN', text: 'SLEEP execution plan.' },
        communication: {
          needMatch: { state: 'KNOWN', text: 'Need discussed.' },
          motivationMatch: { state: 'KNOWN', text: 'Motivation discussed.' },
          abilityMatch: { state: 'KNOWN', text: 'Ability discussed.' },
          challengeResistance: { state: 'KNOWN', text: 'Barrier discussed.' },
        },
        childFeedback: {
          needMatch: { state: 'KNOWN', text: 'Need feedback.' },
          motivationMatch: { state: 'KNOWN', text: 'Motivation feedback.' },
          abilityMatch: { state: 'KNOWN', text: 'Ability feedback.' },
          challengeResistance: { state: 'KNOWN', text: 'Barrier feedback.' },
        },
        userObservation: {
          needMatch: { state: 'KNOWN', text: 'Observed need.' },
          motivationMatch: { state: 'KNOWN', text: 'Observed motivation.' },
          abilityMatch: { state: 'KNOWN', text: 'Observed ability.' },
          challengeResistance: { state: 'KNOWN', text: 'Observed barrier.' },
        },
        otherFamilyFeedback: {
          needMatch: { state: 'NOT_COLLECTED' },
          motivationMatch: { state: 'NOT_COLLECTED' },
          abilityMatch: { state: 'NOT_COLLECTED' },
          challengeResistance: { state: 'NOT_COLLECTED' },
        },
        modifyTarget: 'NO',
      },
      note,
    };
  }

  async function snapshot(f: Fixture, key: string) {
    return (await admin.query(
      "SELECT " +
      "(SELECT jsonb_agg(to_jsonb(b) ORDER BY b.assertion_id) FROM app.assertion_structured_bodies b JOIN assertions a ON a.id=b.assertion_id WHERE a.case_id=$1) AS bodies, " +
      "(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM assertions e WHERE e.case_id=$1) AS assertions, " +
      "(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.revision) FROM digital_use_target_items t WHERE t.case_id=$1) AS targets, " +
      "(SELECT jsonb_agg(to_jsonb(n) ORDER BY n.node_code) FROM scene_node_states n WHERE n.case_id=$1) AS nodes, " +
      "(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM case_events c WHERE c.case_id=$1) AS events, " +
      "(SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM business_audit_events a WHERE a.resource_id=$1) AS audits, " +
      "(SELECT count(*) FROM idempotency_keys WHERE actor_account_id=$2 AND idempotency_key=$3) AS idempotency",
      [f.caseId, f.manager.accountId, key]
    )).rows[0];
  }

  function targetVersions(scene: DigitalUseSceneResponseType, targetCode: string) {
    const target = scene.targets.find(row => row.targetCode === targetCode);
    if (!target) throw new Error(`No selected target ${targetCode} in capacity fixture`);
    return {
      expectedSelectionRevision: target.selectionRevision,
      expectedTargetRevision: target.revision,
    };
  }

  async function prepareLogFixture(label: string): Promise<Fixture> {
    const f = await fixture(label);
    const targetCode = 'EMOTION_REGULATION_2';
    const self = await respond(f, 'A3000', selfAssessment());
    expect(self.statusCode, self.body).toBe(200);
    const selection = await respond(
      f, 'A3002', { kind: 'TARGET_SELECTION', confirmed: true, selectedTargets: [targetCode] },
      { expectedSelectionRevision: 0 },
    );
    expect(selection.statusCode, selection.body).toBe(200);
    const definition = await respond(
      f, 'A3110', { kind: 'TARGET_DEFINITION', concreteTargetText: 'Make room to listen' },
      targetVersions(selection.json(), targetCode),
    );
    expect(definition.statusCode, definition.body).toBe(200);
    const feasibility = await respond(
      f, 'A3111', sleepFeasibility('Make room to listen at dinner'), targetVersions(definition.json(), targetCode),
    );
    expect(feasibility.statusCode, feasibility.body).toBe(200);
    return f;
  }

  registerFamilyAllianceCapacityTransportTests(async () => {
    const f = await prepareLogFixture(crypto.randomUUID());
    const scene = await getScene(f);
    const node = scene.nodes.find(item => item.nodeCode === 'A3112');
    if (!node) throw new Error('Fixture did not reach A3112 after feasibility');
    return {
      origin,
      caseId: f.caseId,
      token: f.manager.token,
      targetPersonId: f.targetPersonId,
      expectedCaseVersion: f.caseVersion,
      expectedNodeRevision: node.revision,
      ...targetVersions(scene, 'EMOTION_REGULATION_2'),
      getProgress: async () => {
        const currentScene = await getScene(f);
        return currentScene.targets.find(target => target.targetCode === 'EMOTION_REGULATION_2')?.progress;
      },
      snapshot: key => snapshot(f, key),
    };
  });

  async function postLog(
    f: Fixture,
    response: Record<string, unknown>,
    key: string,
    scene?: DigitalUseSceneResponseType,
    overrides?: Partial<Record<'expectedCaseVersion' | 'expectedSelectionRevision' | 'expectedTargetRevision', number>>,
  ) {
    const prior = scene ?? await getScene(f);
    const payload = JSON.stringify({
      targetPersonId: f.targetPersonId,
      expectedCaseVersion: f.caseVersion,
      expectedNodeRevision: prior.nodes.find(node => node.nodeCode === 'A3112')?.revision,
      expectedScenePackageVersion: 'v1',
      response,
      ...targetVersions(prior, 'EMOTION_REGULATION_2'),
      ...overrides,
    });
    const res = await fetch(origin + '/api/v1/cases/' + f.caseId + '/scene/nodes/A3112/responses', {
      method: 'POST',
      headers: { ...auth(f.manager.token), 'idempotency-key': key, 'content-type': 'application/json' },
      body: payload,
    });
    return { status: res.status, body: await res.json(), bytes: Buffer.byteLength(payload) };
  }

  it('keeps ordinary prefix lookalikes current and corrects only a proven legacy Scene source', async () => {
    const f = await prepareLogFixture('capacity-source-proof');
    const sourceKey = 'A3112.progress';
    const targetCode = 'EMOTION_REGULATION_2';
    const progress = {
      kind: 'EMOTION_REGULATION_2_LOG',
      entries: [{
        time: 'Today',
        childEmotion: { state: 'KNOWN', text: 'Worried' },
        emotionFeedback: { state: 'KNOWN', text: 'Listened first' },
        childStress: { state: 'UNKNOWN' },
        selfGrowth: { state: 'NOT_COLLECTED' },
      }],
      modifyTarget: 'NO',
    };
    const sourceText = `DUFA:v1:${sourceKey}:` + canonicalJson({ targetCode, progress });
    const scope = {
      familyId: f.familyId, accountId: f.manager.accountId,
      personId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT' as const,
    };
    const evidenceContext = {
      familyId: f.familyId, caseId: f.caseId, purpose: scope.purpose,
      actorAccountId: scope.accountId, actorPersonId: scope.personId,
    };
    const draft = {
      subjectPersonId: scope.personId, sourceKind: 'SELF_STATEMENT' as const,
      sourcePersonId: scope.personId, occurredTimeState: 'UNKNOWN' as const,
      confirmationStatus: 'UNCONFIRMED' as const, content: sourceText,
    };
    const ordinary = await withRlsTransaction(appDb, scope, tx => recordStatement(tx, evidenceContext, draft));
    const first = await postLog(f, { kind: 'PROGRESS', progress }, 'capacity-ordinary-prefix');
    expect(first.status, first.body?.code).toBe(200);
    const firstId = DigitalUseSceneResponse.parse(first.body).targets
      .find(row => row.targetCode === targetCode)?.progressEvidenceRefs[0]?.id;
    expect(firstId).toBeDefined();

    // Seed a legacy inline row with the exact event reference that predates the source key.
    // A separate case keeps its legacy stream independent of the first controlled submission.
    const legacy = await prepareLogFixture('capacity-legacy-source');
    const legacyScope = {
      familyId: legacy.familyId, accountId: legacy.manager.accountId,
      personId: legacy.manager.personId, purpose: scope.purpose,
    };
    const legacyId = await withRlsTransaction(appDb, legacyScope, async (tx) => {
      const row = await recordStatement(tx, {
        familyId: legacy.familyId, caseId: legacy.caseId, purpose: legacyScope.purpose,
        actorAccountId: legacyScope.accountId, actorPersonId: legacyScope.personId,
      }, { ...draft, subjectPersonId: legacyScope.personId, sourcePersonId: legacyScope.personId });
      await insertDigitalUseNodeCompletedEvent(tx, {
        familyId: legacy.familyId,
        caseId: legacy.caseId,
        actorAccountId: legacyScope.accountId,
        scenePackageVersion: 'v1',
        nodeCode: 'A3112',
        nodeRevision: 1,
        routeReasonCode: 'SLICE13_LEGACY_FIXTURE',
        inputRefs: [],
        outputRefs: [{ type: 'ASSERTION', id: row.id }],
        nextNodeCode: 'A3113',
        terminalCode: null,
      });
      return row.id;
    });
    const revised = await postLog(legacy, {
      kind: 'PROGRESS', progress: { ...progress, modifyTarget: 'YES' },
    }, 'capacity-legacy-source');
    expect(revised.status, revised.body?.code).toBe(200);
    const revisedId = DigitalUseSceneResponse.parse(revised.body).targets
      .find(row => row.targetCode === targetCode)?.progressEvidenceRefs[0]?.id;
    expect(revisedId).toBeDefined();

    const lineage = await admin.query<{ id: string; supersedes_id: string | null }>(
      'SELECT id, supersedes_id FROM assertions WHERE id = ANY($1::uuid[])',
      [[firstId, revisedId]],
    );
    expect(lineage.rows).toEqual(expect.arrayContaining([
      { id: firstId, supersedes_id: null }, { id: revisedId, supersedes_id: legacyId },
    ]));
    await withRlsTransaction(appDb, scope, async (tx) => {
      expect(await getSceneEvidenceText(tx, {
        caseId: f.caseId, ref: { type: 'ASSERTION', id: ordinary.id },
      })).toBe(sourceText);
      expect(await getFamilyAllianceSceneEvidenceText(tx, {
        ...evidenceContext, sourceKey, assertionId: ordinary.id,
      })).toBeNull();
    });
    await withRlsTransaction(appDb, legacyScope, async (tx) => {
      expect(await getFamilyAllianceSceneEvidenceText(tx, {
        familyId: legacy.familyId, caseId: legacy.caseId, sourceKey, assertionId: legacyId,
        actorAccountId: legacyScope.accountId, actorPersonId: legacyScope.personId,
      })).toBe(sourceText);
    });
  });

  it('round trips capacity boundaries, corrections and public validation over real TCP and PostgreSQL', async () => {
    const f = await prepareLogFixture('capacity-limit');
    const targetCode = 'EMOTION_REGULATION_2';
    function getTarget(body: DigitalUseSceneResponseType) {
      const target = body.targets.find(row => row.targetCode === targetCode);
      if (!target) throw new Error(`No selected target ${targetCode} in capacity response`);
      return target;
    }
    const basis = (body: DigitalUseSceneResponseType) => targetVersions(body, targetCode);

    const known = (text: string) => ({ state: 'KNOWN', text });
    const entry = (emotion: string, feedback: string, time = 'day 1') => ({
      time,
      childEmotion: known(emotion),
      emotionFeedback: known(feedback),
      childStress: { state: 'UNKNOWN' },
      selfGrowth: { state: 'NOT_COLLECTED' },
    });
    const responseFor = (entries: ReturnType<typeof entry>[]) => ({
      kind: 'PROGRESS', progress: { kind: 'EMOTION_REGULATION_2_LOG', entries, modifyTarget: 'NO' },
    });
    type Progress = ReturnType<typeof responseFor>;
    const serializeStatement = (response: Progress) =>
      'DUFA:v1:A3112.progress:' + canonicalJson({ targetCode, progress: response.progress });
    const short = responseFor([entry('Anxious', 'Listened first')]);
    const baseLength = serializeStatement(responseFor([entry('a', 'b')])).length - 2;
    const firstLength = 4000;
    const secondLength = 8000 - baseLength - firstLength;
    const atLimit = responseFor([entry('a'.repeat(firstLength), 'b'.repeat(secondLength))]);
    const justAbove = responseFor([entry('a'.repeat(firstLength), 'b'.repeat(secondLength + 1))]);
    const twoMax = responseFor([entry('a'.repeat(4000), 'b'.repeat(4000))]);
    const largeRow = (number: number) => ({
      ...entry('树'.repeat(4000), '荫'.repeat(4000), '时'.repeat(199) + (number % 10)),
      childStress: known('光'.repeat(4000)),
      selfGrowth: known('声'.repeat(4000)),
    });
    const full = responseFor(Array.from({ length: 64 }, (_, i) => largeRow(i)));
    const oneLine = entry('x'.repeat(2080), 'y'.repeat(2030));
    const twoLines = responseFor([oneLine, entry('a'.repeat(2080), 'b'.repeat(2030), 'day 2')]);

    const post = (response: Progress, key: string, scene?: DigitalUseSceneResponseType,
      overrides?: Parameters<typeof postLog>[4]) => postLog(f, response, key, scene, overrides);

    const ok = await post(short, 'capacity-first-submit');
    expect(ok.status, typeof ok.body?.code === 'string' ? ok.body.code : 'short').toBe(200);
    const atLimitPrior = await getScene(f);
    const accepted = await post(atLimit, 'capacity-at-8000', atLimitPrior);
    expect(accepted.status, typeof accepted.body?.code === 'string' ? accepted.body.code : 'at 8000').toBe(200);
    expect(getTarget(accepted.body).progress).toEqual(atLimit.progress);
    const exactReplay = await post(atLimit, 'capacity-at-8000', atLimitPrior);
    expect(exactReplay.status).toBe(200);
    expect(exactReplay.body).toEqual(accepted.body);
    expect(serializeStatement(atLimit)).toHaveLength(8000);
    expect(serializeStatement(justAbove)).toHaveLength(8001);
    expect(serializeStatement(responseFor([oneLine])).length).toBeLessThan(8000);
    expect(serializeStatement(twoLines).length).toBeGreaterThan(8000);

    const originals: { id: string; text: string }[] = [];
    for (const [key, response] of [
      ['capacity-at-8001', justAbove],
      ['capacity-two-max-fields', twoMax],
      ['capacity-two-log-entries', twoLines],
      ['capacity-full-chinese', full],
      ['capacity-return-to-inline', responseFor([entry('情绪😀', '回应："听见了"\\\n下一行')])],
    ] as const) {
      expect(FamilyAllianceProgressResponse.safeParse(response).success, key).toBe(true);
      const submitted = await post(response, key);
      expect(submitted.status, key).toBe(200);
      expect(getTarget(submitted.body).progress, key).toEqual(response.progress);
      expect(getTarget(await getScene(f)).progress, key).toEqual(response.progress);

      const original = serializeStatement(response);
      const ref = getTarget(submitted.body).progressEvidenceRefs[0];
      if (ref?.type !== 'ASSERTION') throw new Error(`Missing A3112 Evidence reference for ${key}`);
      const { rows } = await admin.query<{ content: string; body: string | null }>(
        `SELECT a.content, b.body
           FROM assertions a
           LEFT JOIN app.assertion_structured_bodies b ON b.assertion_id = a.id
          WHERE a.case_id = $1 AND a.source_person_id = $2 AND a.id = $3
            AND NOT EXISTS (SELECT 1 FROM assertions next WHERE next.supersedes_id = a.id)`,
        [f.caseId, f.manager.personId, ref.id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.body ?? rows[0]?.content, key).toEqual(original);
      expect(rows[0]?.body !== null, key).toBe(original.length > 8000);

      originals.push({ id: ref.id, text: original });
      const extension = original.length > 8000;
      await withRlsTransaction(appDb, {
        familyId: f.familyId, accountId: f.manager.accountId,
        personId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT',
      }, async (tx) => {
        const input = {
          familyId: f.familyId, caseId: f.caseId, assertionId: ref.id,
          actorAccountId: f.manager.accountId, actorPersonId: f.manager.personId,
          sourceKey: 'A3112.progress',
        };
        expect(await getFamilyAllianceSceneEvidenceText(tx, input), key).toEqual(original);
        expect(await getFamilyAllianceSceneEvidenceText(tx, {
          ...input, sourceKey: 'A3112.progress_note',
        }), key).toBeNull();
        expect(await getSceneEvidenceText(tx, { caseId: f.caseId, ref }), key)
          .toEqual(extension ? null : original);
        const genericRows = await listCurrentSceneEvidenceStatements(tx, f.caseId, 'DUFA:');
        expect(genericRows.some(row => row.id === ref.id), key).toBe(!extension);
      });
    }

    await withRlsTransaction(appDb, {
      familyId: f.familyId, accountId: f.manager.accountId,
      personId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT',
    }, async (tx) => {
      for (const historical of originals.slice(0, -1)) {
        expect(await getFamilyAllianceSceneEvidenceText(tx, {
          familyId: f.familyId, caseId: f.caseId, assertionId: historical.id,
          actorAccountId: f.manager.accountId, actorPersonId: f.manager.personId,
          sourceKey: 'A3112.progress',
        })).toEqual(historical.text);
      }
    });

    const current = await getScene(f);
    for (const [code, overrides] of [
      ['STALE_CASE_VERSION', { expectedCaseVersion: f.caseVersion + 1 }],
      ['STALE_SELECTION_REVISION', { expectedSelectionRevision: 0 }],
      ['STALE_TARGET_REVISION', { expectedTargetRevision: basis(current).expectedTargetRevision + 1 }],
    ] as const) {
      const key = `capacity-${code.toLowerCase()}`;
      const before = await snapshot(f, key);
      const rejected = await post(short, key, current, overrides);
      expect([rejected.status, rejected.body?.code], key).toEqual([409, code]);
      expect(await snapshot(f, key), key).toEqual(before);
    }

    const stale = await post(short, 'capacity-stale', atLimitPrior);
    expect(stale.status).toBe(409);
    const mismatch = await post(justAbove, 'capacity-at-8000', atLimitPrior);
    expect([mismatch.status, mismatch.body?.code]).toEqual([409, 'IDEMPOTENCY_PAYLOAD_MISMATCH']);

    for (const [key, rejected, invalidCharacter] of [
      ['capacity-65-entries', responseFor(Array.from({ length: 65 }, () => oneLine)), false],
      ['capacity-field-outside-limit', responseFor([entry('a'.repeat(4001), 'b')]), false],
      ['capacity-nul', responseFor([entry('a', 'b', 'day\u0000')]), true],
      ['capacity-lone-high', responseFor([entry('a\ud800', 'b')]), true],
      ['capacity-lone-low', responseFor([entry('a', 'b\udc00')]), true],
    ] as const) {
      const before = await snapshot(f, key);
      const actual = await post(rejected, key);
      expect([actual.status, actual.body?.code], key).toEqual([422, 'SCENE_RESPONSE_INVALID']);
      if (invalidCharacter) {
        expect(actual.body.message, key).toBe('The response contains an invalid character. Edit the text and try again.');
      }
      expect((await snapshot(f, key)), key).toEqual(before);
      expect(before.idempotency).toBe('0');
      expect(getTarget(await getScene(f)).progress).toEqual(getTarget(current).progress);
    }
    // Both triggers are scoped to this fixture. The first fails after Evidence
    // storage at target insertion, the second only when committing the whole request.
    for (const fault of ['target-insert', 'commit'] as const) {
      const key = `capacity-fault-${fault}`;
      const before = await snapshot(f, key);
      await admin.query(`
        CREATE FUNCTION slice13_capacity_abort() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'SLICE13_CAPACITY_FAULT';
        END $$`);
      const table = fault === 'commit' ? 'case_events' : 'digital_use_target_items';
      try {
        const timing = fault === 'commit'
          ? 'CREATE CONSTRAINT TRIGGER slice13_capacity_abort AFTER INSERT ON case_events DEFERRABLE INITIALLY DEFERRED'
          : 'CREATE TRIGGER slice13_capacity_abort BEFORE INSERT ON digital_use_target_items';
        await admin.query(`
          ${timing}
          FOR EACH ROW WHEN (NEW.case_id = '${f.caseId}'::uuid)
          EXECUTE FUNCTION slice13_capacity_abort()`);
        const failed = await post(justAbove, key);
        expect([failed.status, failed.body?.code], fault).toEqual([500, 'INTERNAL_ERROR']);
        expect(await snapshot(f, key), fault).toEqual(before);
        expect(getTarget(await getScene(f)).progress).toEqual(getTarget(current).progress);
      } finally {
        await admin.query(`DROP TRIGGER IF EXISTS slice13_capacity_abort ON ${table}`);
        await admin.query('DROP FUNCTION slice13_capacity_abort()');
      }
    }

    const concurrentBasis = await getScene(f);
    const concurrent = await Promise.all([
      post(justAbove, 'capacity-concurrent-one', concurrentBasis),
      post(justAbove, 'capacity-concurrent-two', concurrentBasis),
    ]);
    expect(concurrent.map(result => result.status).sort()).toEqual([200, 409]);
    expect(getTarget(await getScene(f)).progress).toEqual(justAbove.progress);

    const corrected = await post(short, 'capacity-nul');
    expect(corrected.status).toBe(200);
    expect(getTarget(corrected.body).progress).toEqual(short.progress);
  }, 90_000);
  it('preserves long feasibility, progress and help originals with separate note references', async () => {
    const f = await fixture('capacity-shared-sources');
    const self = await respond(f, 'A3000', selfAssessment());
    expect(self.statusCode, self.body).toBe(200);
    const selected = await respond(f, 'A3002', {
      kind: 'TARGET_SELECTION', confirmed: true, selectedTargets: ['SLEEP', 'EMOTION_REGULATION_1'],
    }, { expectedSelectionRevision: 0 });
    expect(selected.statusCode, selected.body).toBe(200);

    async function submitTarget(
      nodeCode: string, targetCode: string, response: Record<string, unknown>,
    ) {
      const scene = await getScene(f);
      const result = await respond(f, nodeCode, response, targetVersions(scene, targetCode));
      expect(result.statusCode, nodeCode).toBe(200);
      const target = DigitalUseSceneResponse.parse(result.json()).targets.find(item => item.targetCode === targetCode);
      if (!target) throw new Error(`No selected target ${targetCode} returned from ${nodeCode}`);
      return target;
    }

    await submitTarget('A3010', 'SLEEP', { kind: 'TARGET_DEFINITION', concreteTargetText: 'Earlier sleep' });
    const feasibility = sleepFeasibility('Earlier sleep');
    feasibility.feasibility.problemBehavior.concreteBehavior.text = '树'.repeat(4000);
    feasibility.feasibility.problemBehavior.need.text = '荫'.repeat(4000);
    const ready = await submitTarget('A3011', 'SLEEP', feasibility);
    expect(ready.feasibility).toEqual(feasibility.feasibility);

    const note = '\\'.repeat(4000);
    const matrix = sleepProgress(note);
    matrix.progress.taskPlan.text = '夜'.repeat(4000);
    matrix.progress.communication.needMatch.text = '安'.repeat(4000);
    const progress = await submitTarget('A3012', 'SLEEP', matrix);
    expect(progress.progress).toEqual(matrix.progress);
    expect(progress.progressEvidenceRefs).toHaveLength(2);

    const helped = await submitTarget('A3013', 'SLEEP', { kind: 'HELP', action: 'VIEWED', note });
    expect(helped.helpHistoryRefs.at(-1)?.evidenceRefs).toHaveLength(1);

    await submitTarget('A3080', 'EMOTION_REGULATION_1', {
      kind: 'TARGET_DEFINITION', concreteTargetText: 'Listen before responding',
    });
    expect((await getScene(f)).nodes.map((node: { nodeCode: string }) => node.nodeCode))
      .not.toContain('A3081');
    const er1Progress = {
      kind: 'EMOTION_REGULATION_1',
      listening: { state: 'KNOWN', count: 2 },
      affirmation: { state: 'UNKNOWN' },
      reducedEvaluation: { state: 'DECLINED' },
      selfRegulationJournal: { state: 'KNOWN', text: '声'.repeat(8000) },
      selfCare: { state: 'CONFLICT' },
      effectEvaluation: {
        intrinsicMotivation: { state: 'UNKNOWN' },
        selfEsteemConfidence: { state: 'DECLINED' },
        abilityPotential: { state: 'CONFLICT' },
      },
      modifyTarget: 'NOT_DECIDED',
    };
    const er1 = await submitTarget('A3082', 'EMOTION_REGULATION_1', {
      kind: 'PROGRESS', progress: er1Progress,
    });
    expect(er1.feasibility).toBeNull();
    expect(er1.progress).toEqual(er1Progress);

    const { rows } = await admin.query<{ id: string; body: string }>(
      `SELECT a.id, b.body FROM app.assertion_structured_bodies b
          JOIN assertions a ON a.id = b.assertion_id WHERE a.case_id = $1`,
      [f.caseId],
    );
    expect(rows.map(row => row.body)).toEqual(expect.arrayContaining([
      'DUFA:v1:A3011.feasibility:' + canonicalJson({ targetCode: 'SLEEP', feasibility: feasibility.feasibility }),
      'DUFA:v1:A3012.progress:' + canonicalJson({ targetCode: 'SLEEP', progress: matrix.progress }),
      'DUFA:v1:A3012.progress_note:' + canonicalJson({ note }),
      'DUFA:v1:A3013.help_note:' + canonicalJson({ note }),
      'DUFA:v1:A3082.progress:' + canonicalJson({ targetCode: 'EMOTION_REGULATION_1', progress: er1Progress }),
    ]));
    expect(rows.find(row => row.body.startsWith('DUFA:v1:A3012.progress_note:'))?.id)
      .toBe(progress.progressEvidenceRefs[1].id);
    expect(rows.find(row => row.body.startsWith('DUFA:v1:A3013.help_note:'))?.id)
      .toBe(helped.helpHistoryRefs.at(-1).evidenceRefs[0].id);
  }, 90_000);

});
