import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import * as familyAuthorization from '../../apps/server/api/src/authz.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import type { PhoneUseStaticProfessionalContentAuthority } from '../../apps/server/api/src/services/digital-use-phone-contract.js';
import type { RoleplayAdapter } from '../../apps/server/api/src/services/digital-use-roleplay-adapter.js';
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
import { createCase, withdrawParticipation } from '../setup/participation.js';
import {
  hashPayload,
  insertSceneArtifact,
  lockFamilyForPrimaryDecision,
  lockSceneCase,
  recordStatement,
  resolveSceneArtifactRefCurrentness,
  validateSceneRefs,
} from '@xiaoshuyin/domain';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { PHONE_USE_CONTRACT_FAQ, resolveDigitalUseRuntimeNode } from '@xiaoshuyin/scenes/digital-use';
import {
  APPROVED_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE_AUTHORITY,
  CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE,
  DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT,
  getCurrentNoticeHash,
  recordPurposeScopedConsentDecision,
} from '@xiaoshuyin/compliance';

interface Fixture {
  manager: LoginResult;
  targetPersonId: string;
  familyId: string;
  caseId: string;
  caseVersion: number;
  nodeRevision: number;
  messageId: string;
}

function a1001(impact = false) {
  return {
    devices: ['PHONE'],
    purposeDurations: {
      learningResearchHomework: { state: 'KNOWN', minutesPerDay: 30, certainty: 'ESTIMATE' },
      necessaryContact: { state: 'KNOWN', minutesPerDay: 15, certainty: 'EXACT' },
      entertainmentGamingVideoSocialNonLearning: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
    },
    functionalImpact: {
      sleep: { state: 'KNOWN', impacted: impact },
      studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false },
      realWorldActivityDisplacement: { state: 'KNOWN', impacted: false },
    },
  };
}

function syntheticD42Asset(asset: 'EXAMPLES' | 'FAQ', contentVersion: string) {
  const payload = asset === 'EXAMPLES'
    ? Array.from({ length: 4 }, (_, index) => ({
        id: `EXAMPLE_${index + 1}`,
        title: `Synthetic ${index + 1}`,
        sourceText: `${contentVersion} fixture ${index + 1}`,
      }))
    : { topics: [...PHONE_USE_CONTRACT_FAQ.topics], sourceText: `${contentVersion} fixture` };
  return {
    reference: {
      asset,
      scenePackageVersion: 'v1',
      templateVersion: 'phone-use-contract-v1',
      contentVersion,
      sourceBlob: hashPayload(contentVersion).slice(0, 40),
      contentHash: hashPayload(payload),
    },
    payload,
  };
}

const historicalD42Assets = [
  syntheticD42Asset('EXAMPLES', 'phone-use-contract-v1'),
  syntheticD42Asset('FAQ', 'phone-use-contract-v1'),
];

function syntheticD42ContentSource(assets = historicalD42Assets) {
  return {
    async resolveCurrentAssetReferences(scope: { asset: string }) {
      return assets.filter(({ reference }) => reference.asset === scope.asset).map(({ reference }) => reference);
    },
    async loadAssets(requested: { asset: string; contentVersion: string }) {
      return assets.filter(({ reference }) =>
        reference.asset === requested.asset && reference.contentVersion === requested.contentVersion
      ).map(({ reference, payload }) => ({ ...reference, payload }));
    },
  };
}

// These fixtures never change their selection. Only the publication side
// varies, including when an authority lookup stalls.
function withFixedD42ReleaseSelection(
  provider: Omit<PhoneUseStaticProfessionalContentAuthority, 'resolveCurrentAssetRelease'>,
): PhoneUseStaticProfessionalContentAuthority {
  return {
    ...provider,
    async resolveCurrentAssetRelease(scope, signal) {
      const references = historicalD42Assets
        .filter(({ reference }) => reference.asset === scope.asset)
        .map(({ reference }) => reference);
      if (references.length !== 1) return null;
      const { templateVersion: _templateVersion, ...binding } = references[0]!;
      return { references, publication: await provider.resolveCurrentPublication(binding, signal) };
    },
  };
}

describe('T1218 Digital Use runtime hardening', () => {
  let app: FastifyInstance;
  let admin: pg.Pool;
  let appPool: pg.Pool;
  let migrator: pg.Client;

  beforeAll(async () => {
    app = await buildIntakeFixtureApp();
    await app.ready();
    admin = createAdminPool();
    appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
    await migrator.connect();

    // Exact server-owned Slice 12 feature policy. Production runtime correctly
    // fails closed without reviewed policy truth; this integration fixture
    // publishes one legal NOT_APPLICABLE policy through the Slice 10 owner.
    await migrator.query(
      `SELECT app.publish_compliance_feature_policy(
         'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,1,
         'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
         'Slice 12 integration reviewed basis','evidence://slice12/integration',
         now() - interval '1 minute','migration:slice12-integration'
       )`
    );
    await migrator.query(
      `SELECT app.publish_compliance_feature_policy(
         'DIGITAL_USE_ROLEPLAY_A4003','v1',NULL,1,
         'NOT_APPLICABLE','MINORS_BLOCKED','BASELINE','BASELINE','BASELINE',
         'Slice 14 roleplay integration reviewed basis','evidence://slice14/roleplay-integration',
         now() - interval '1 minute','migration:slice14-roleplay-integration'
       )`
    );
  });

  afterAll(async () => {
    await admin.query(
      `UPDATE compliance_feature_policies
          SET superseded_by_policy_id = NULL
        WHERE feature_code IN ('DIGITAL_USE_ASSESSMENT_RUNTIME','DIGITAL_USE_ROLEPLAY_A4003')
          AND feature_contract_revision='v1'`
    ).catch(() => undefined);
    await admin.query(
      `DELETE FROM compliance_feature_policies
        WHERE feature_code IN ('DIGITAL_USE_ASSESSMENT_RUNTIME','DIGITAL_USE_ROLEPLAY_A4003')
          AND feature_contract_revision='v1'`
    ).catch(() => undefined);
    await migrator.end().catch(() => undefined);
    await appPool.end().catch(() => undefined);
    await admin.end();
    await app.close();
  });

  async function assessmentIntake(
    label: string,
    targetApp: FastifyInstance,
    boundChild?: LoginResult,
    createPayload: Record<string, unknown> = {},
    managerSession?: LoginResult,
  ) {
    const manager = managerSession ?? await loginWithLabel(targetApp, `du-hard-${label}`);
    const family = await createFamily(targetApp, manager.token, `du-hard-${label}`);
    expect(family.statusCode).toBe(201);
    const familyId = family.json().id as string;
    let targetPersonId: string;
    if (boundChild) {
      targetPersonId = boundChild.personId;
      await admin.query(
        'INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)',
        [familyId, targetPersonId]
      );
      await admin.query(
        `INSERT INTO person_compliance_profiles (person_id,age_band,minor_mode,verified_source)
           VALUES ($1,'MINOR_14_17',true,'OTHER_MEMBER_RELAY')
           ON CONFLICT (person_id) DO UPDATE SET age_band='MINOR_14_17',minor_mode=true,
             verified_source='OTHER_MEMBER_RELAY'`,
        [targetPersonId]
      );
    } else {
      const target = await createMember(targetApp, manager.token, familyId, `du-hard-${label}`, {
        ageBand: 'MINOR_14_17', ageBandSource: 'GUARDIAN_RELAY',
      });
      expect(target.statusCode, target.body).toBe(201);
      targetPersonId = target.json().personId as string;
    }
    const createHeaders = commandHeaders(manager.token, `du-hard-${label}`);
    const kase = await targetApp.inject({
      method: 'POST', url: '/api/v1/cases', headers: createHeaders, payload: createPayload,
    });
    expect(kase.statusCode).toBe(201);
    const caseId = kase.json().id as string;
    const initialVersion = kase.json().version as number;
    return { manager, targetPersonId, familyId, caseId, initialVersion, createHeaders };
  }

  async function fixture(
    label: string, targetApp: FastifyInstance = app, boundChild?: LoginResult, managerSession?: LoginResult,
  ): Promise<Fixture> {
    const { manager, targetPersonId, familyId, caseId, initialVersion } =
      await assessmentIntake(label, targetApp, boundChild, {}, managerSession);
    const message = await targetApp.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(manager.token, `du-msg-${label}`),
      payload: { content: 'I am concerned about the current digital-use problem.' },
    });
    expect(message.statusCode).toBe(201);

    const start = await targetApp.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/assessments`,
      headers: commandHeaders(manager.token, `du-start-${label}`),
      payload: { expectedCaseVersion: initialVersion, targetPersonId },
    });
    expect(start.statusCode, start.body).toBe(200);
    const body = start.json();
    expect(body.currentNode?.nodeCode).toBe('A1001');
    expect(body.targetPersonId).toBe(targetPersonId);
    return {
      manager,
      targetPersonId,
      familyId,
      caseId,
      caseVersion: body.caseVersion,
      nodeRevision: body.currentNode.revision,
      messageId: message.json().id as string,
    };
  }

  function respondA1001(
    f: Fixture,
    key: string,
    response = a1001(false),
    extraBody: Record<string, unknown> = {}
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A1001/responses`,
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': key,
      },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: f.caseVersion,
        expectedNodeRevision: f.nodeRevision,
        response,
        ...extraBody,
      },
    });
  }

  it.each(['current W2', 'stale W2', 'other actor W2', 'no carrier', 'legacy dialogue', 'legacy assertion'] as const)(
    'W3 assessment entry keeps one authoritative source for %s',
    async (source) => {
      const label = 'w3-' + source.toLowerCase().replaceAll(' ', '-');
      const { manager, targetPersonId, familyId, caseId, initialVersion } = await assessmentIntake(label, app);
      let expectedVersion = initialVersion;
      let expectedRef: { type: 'DIALOGUE_MESSAGE' | 'ASSERTION'; id: string } | null = null;
      if (source.endsWith(' W2')) {
        const initial = await app.inject({
          method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
          headers: commandHeaders(manager.token, `${label}-w2`),
          payload: {
            mode: 'INITIAL_PROBLEM_STATEMENT', content: 'Initial description of the concern.',
            expectedCaseVersion: initialVersion, source: 'RELAYED_BY_SUBMITTER',
            submission: { kind: 'CASE_SCOPED' },
          },
        });
        expect(initial.statusCode, initial.body).toBe(201);
        if (source === 'current W2') {
          expectedRef = { type: 'DIALOGUE_MESSAGE', id: initial.json().id };
        } else if (source === 'stale W2') {
          const next = await admin.query(
            'UPDATE cases SET version = version + 1 WHERE id = $1 RETURNING version',
            [caseId],
          );
          expectedVersion = next.rows[0].version;
          const staleReceipt = await app.inject({
            method: 'POST', url: `/api/v1/cases/${caseId}/assessments`,
            headers: commandHeaders(manager.token, `${label}-start-receipt`),
            payload: {
              mode: 'INITIAL_PROBLEM_STATEMENT', expectedCaseVersion: expectedVersion,
              targetPersonId, initialStatementId: initial.json().id,
            },
          });
          expect(staleReceipt.statusCode, staleReceipt.body).toBe(422);
          expect(staleReceipt.json().code).toBe('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
        } else {
          const other = await loginWithLabel(app, `${label}-other`);
          await admin.query('INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)',
            [familyId, other.personId]);
          await admin.query(
            'UPDATE dialogue_messages SET actor_account_id = $1, source_person_id = $2 WHERE id = $3',
            [other.accountId, other.personId, initial.json().id],
          );
        }
      }

      if (source.endsWith(' W2') || source === 'legacy dialogue') {
        const ordinary = await app.inject({
          method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
          headers: commandHeaders(manager.token, `${label}-chat`),
          payload: { content: 'An ordinary follow-up message.' },
        });
        expect(ordinary.statusCode, ordinary.body).toBe(201);
        if (source === 'legacy dialogue') expectedRef = { type: 'DIALOGUE_MESSAGE', id: ordinary.json().id };
      }
      if (source === 'legacy assertion') {
        const assertion = await withRlsTransaction(appPool, {
          familyId, accountId: manager.accountId, personId: manager.personId, purpose: 'FAMILY_MANAGEMENT',
        }, (tx) => recordStatement(tx, {
          familyId, caseId, actorAccountId: manager.accountId,
          actorPersonId: manager.personId, purpose: 'FAMILY_MANAGEMENT',
        }, {
          subjectPersonId: manager.personId, sourcePersonId: manager.personId,
          sourceKind: 'SELF_STATEMENT', occurredTimeState: 'UNKNOWN',
          confirmationStatus: 'UNCONFIRMED', content: 'A traceable statement of the concern.',
        }));
        expectedRef = { type: 'ASSERTION', id: assertion.id };
      }

      const startHeaders = commandHeaders(manager.token, `${label}-start`);
      const start = () => app.inject({
        method: 'POST', url: `/api/v1/cases/${caseId}/assessments`,
        headers: startHeaders,
        payload: { expectedCaseVersion: expectedVersion, targetPersonId },
      });
      const first = await start();
      const replay = await start();
      expect(replay.statusCode, replay.body).toBe(first.statusCode);
      expect(replay.json()).toEqual(first.json());
      const [nodes, currentCase, targets, events] = await Promise.all([
        admin.query('SELECT input_refs FROM scene_node_states WHERE case_id = $1', [caseId]),
        admin.query('SELECT phase, version FROM cases WHERE id = $1', [caseId]),
        admin.query('SELECT target_person_id FROM digital_use_assessment_context WHERE case_id = $1', [caseId]),
        admin.query("SELECT id FROM case_events WHERE case_id = $1 AND event_type = 'CASE_ASSESSMENT_STARTED'", [caseId]),
      ]);
      if (expectedRef) {
        expect(first.statusCode, first.body).toBe(200);
        expect(first.json().currentNode).toMatchObject({ nodeCode: 'A1001', inputRefs: [expectedRef] });
        expect(nodes.rows).toEqual([{ input_refs: [expectedRef] }]);
        expect(currentCase.rows).toEqual([{ phase: 'ASSESSMENT', version: expectedVersion + 1 }]);
        expect(targets.rows).toEqual([{ target_person_id: targetPersonId }]);
        expect(events.rows).toHaveLength(1);
      } else {
        expect(first.statusCode, first.body).toBe(422);
        expect(first.json()).toMatchObject({ code: 'TRACEABLE_PROBLEM_STATEMENT_REQUIRED' });
        expect(nodes.rows).toEqual([]);
        expect(currentCase.rows).toEqual([{ phase: 'INTAKE', version: expectedVersion }]);
        expect(targets.rows).toEqual([]);
        expect(events.rows).toEqual([]);
      }
    },
  );

  it.each([false, true])('W1 creation origin protects W3 with historical creation = %s', async (historical) => {
    const createPayload = historical ? {} : { mode: 'START_PRIMARY' };
    const { manager, targetPersonId, familyId, caseId, initialVersion, createHeaders } =
      await assessmentIntake(`w1-origin-${historical}`, app, undefined, createPayload);
    const create = (headers: ReturnType<typeof commandHeaders>, payload: object) =>
      app.inject({ method: 'POST', url: '/api/v1/cases', headers, payload });
    const continued = await create(commandHeaders(manager.token), { mode: 'START_PRIMARY' });
    expect(continued.statusCode, continued.body).toBe(200);
    expect(continued.json().id).toBe(caseId);
    expect(continued.json()).not.toHaveProperty('creationMode');
    const creationReplay = await create(createHeaders, createPayload);
    expect(creationReplay.statusCode, creationReplay.body).toBe(201);
    expect(creationReplay.json().id).toBe(caseId);

    // Change the current manager on the synthetic Family to exercise a
    // different Account/Person with real manager authority on the same Case.
    const actor = historical ? manager : await loginWithLabel(app, 'w1-origin-transferred-manager');
    if (!historical) {
      await admin.query('INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)',
        [familyId, actor.personId]);
      await admin.query(
        `INSERT INTO person_compliance_profiles (person_id, age_band, minor_mode, verified_source)
         VALUES ($1, 'ADULT', false, 'SELF_STATEMENT')`, [actor.personId],
      );
      await admin.query('UPDATE families SET created_by_person_id = $1 WHERE id = $2',
        [actor.personId, familyId]);
    }
    const postMessage = (payload: object) => app.inject({
      method: 'POST', url: `/api/v1/cases/${caseId}/messages`, headers: commandHeaders(actor.token), payload,
    });
    const ordinary = await postMessage({ content: 'Ordinary message in the same version of the Case' });
    expect(ordinary.statusCode, ordinary.body).toBe(201);
    const start = (headers: ReturnType<typeof commandHeaders>, extra = {}, expectedCaseVersion = initialVersion) =>
      app.inject({
        method: 'POST', url: `/api/v1/cases/${caseId}/assessments`, headers,
        payload: { expectedCaseVersion, targetPersonId, ...extra },
      });
    const legacyHeaders = commandHeaders(actor.token, 'w1-origin-legacy-start');
    const legacy = await start(legacyHeaders);
    expect(legacy.statusCode, legacy.body).toBe(historical ? 200 : 422);
    const replay = await start(legacyHeaders);
    expect(replay.statusCode, replay.body).toBe(legacy.statusCode);
    expect(replay.json()).toEqual(legacy.json());
    const state = await admin.query(
      `SELECT c.phase, c.version, c.creation_mode,
              (SELECT count(*)::int FROM scene_node_states WHERE case_id = c.id) AS nodes,
              (SELECT count(*)::int FROM digital_use_assessment_context WHERE case_id = c.id) AS targets,
              (SELECT count(*)::int FROM case_events WHERE case_id = c.id AND event_type = 'CASE_ASSESSMENT_STARTED') AS events,
              (SELECT count(*)::int FROM business_audit_events WHERE resource_id = c.id AND event_type = 'CASE_ASSESSMENT_STARTED') AS audits,
              (SELECT array_agg(response_status) FROM idempotency_keys WHERE actor_account_id = $2
                AND command_type = 'CASE_START_ASSESSMENT') AS start_receipts
         FROM cases c WHERE c.id = $1`,
      [caseId, actor.accountId],
    );
    if (historical) {
      expect(state.rows).toEqual([{
        phase: 'ASSESSMENT', version: initialVersion + 1, creation_mode: null,
        nodes: 1, targets: 1, events: 1, audits: 1, start_receipts: [200],
      }]);
      expect(legacy.json().currentNode.inputRefs).toEqual([{ type: 'DIALOGUE_MESSAGE', id: ordinary.json().id }]);
      return;
    }

    expect(legacy.json().code).toBe('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
    expect(state.rows).toEqual([{
      phase: 'INTAKE', version: initialVersion, creation_mode: 'START_PRIMARY',
      nodes: 0, targets: 0, events: 0, audits: 0, start_receipts: [422],
    }]);
    const receipt = await postMessage({
      mode: 'INITIAL_PROBLEM_STATEMENT', content: 'The current manager’s initial statement',
      source: 'SELF_STATEMENT', expectedCaseVersion: initialVersion, submission: { kind: 'CASE_SCOPED' },
    });
    expect(receipt.statusCode, receipt.body).toBe(201);
    const creatorMode = { mode: 'INITIAL_PROBLEM_STATEMENT', initialStatementId: receipt.json().id };
    const legacyAfterW2 = await start(commandHeaders(actor.token));
    expect(legacyAfterW2.statusCode, legacyAfterW2.body).toBe(422);
    const strict = await start(commandHeaders(actor.token), creatorMode);
    expect(strict.statusCode, strict.body).toBe(200);
    expect(strict.json().currentNode.inputRefs).toEqual([{ type: 'DIALOGUE_MESSAGE', id: receipt.json().id }]);
    const resume = await start(commandHeaders(actor.token), {}, strict.json().caseVersion);
    expect(resume.statusCode, resume.body).toBe(200);
    expect(resume.json().currentNode.inputRefs).toEqual(strict.json().currentNode.inputRefs);
    const finalOrigin = await admin.query('SELECT creation_mode FROM cases WHERE id = $1', [caseId]);
    expect(finalOrigin.rows).toEqual([{ creation_mode: 'START_PRIMARY' }]);
    const privilege = await appPool.query(
      `SELECT has_column_privilege(current_user, 'cases', 'creation_mode', 'UPDATE') AS can_update`,
    );
    expect(privilege.rows).toEqual([{ can_update: false }]);
  });

  it('W3 initial-statement mode requires the current receipt and binds it to start idempotency', async () => {
    const { manager, targetPersonId, caseId, initialVersion } = await assessmentIntake('w3-receipt', app);
    const url = `/api/v1/cases/${caseId}/assessments`;
    const legacy = { expectedCaseVersion: initialVersion, targetPersonId };
    const current = { ...legacy, mode: 'INITIAL_PROBLEM_STATEMENT' };
    const invoke = (headers: ReturnType<typeof commandHeaders>, payload: object) =>
      app.inject({ method: 'POST', url, headers, payload });
    const postMessage = (payload: object) => app.inject({
      method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(manager.token, 'w3-dedicated-message'), payload,
    });

    for (const invalidPayload of [current, { ...legacy, initialStatementId: crypto.randomUUID() },
      { ...current, initialStatementId: 'not a UUID' }, { ...current, mode: 'OTHER' }]) {
      const invalid = await invoke(commandHeaders(manager.token), invalidPayload);
      expect(invalid.statusCode, invalid.body).toBe(422);
      expect(invalid.json().code).toBe('VALIDATION_ERROR');
    }

    const ordinary = await postMessage({ content: 'Ordinary follow-up text' });
    expect(ordinary.statusCode, ordinary.body).toBe(201);
    const ordinaryId = ordinary.json().id;
    const foreign = await assessmentIntake('w3-receipt-foreign', app);
    const foreignReceipt = await app.inject({
      method: 'POST', url: `/api/v1/cases/${foreign.caseId}/messages`,
      headers: commandHeaders(foreign.manager.token),
      payload: {
        mode: 'INITIAL_PROBLEM_STATEMENT', content: 'A different Case statement',
        source: 'SELF_STATEMENT', expectedCaseVersion: foreign.initialVersion,
        submission: { kind: 'CASE_SCOPED' },
      },
    });
    expect(foreignReceipt.statusCode, foreignReceipt.body).toBe(201);
    for (const deniedId of [ordinaryId, crypto.randomUUID(), foreignReceipt.json().id]) {
      const denied = await invoke(commandHeaders(manager.token), { ...current, initialStatementId: deniedId });
      expect(denied.statusCode, denied.body).toBe(422);
      expect(denied.json().code).toBe('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
    }

    const receipt = await postMessage({
      mode: 'INITIAL_PROBLEM_STATEMENT', content: 'Current initial statement',
      source: 'SELF_STATEMENT', expectedCaseVersion: initialVersion, submission: { kind: 'CASE_SCOPED' },
    });
    expect(receipt.statusCode, receipt.body).toBe(201);
    const initialStatementId = receipt.json().id;
    const payload = { ...current, initialStatementId };
    const startHeaders = commandHeaders(manager.token, 'w3-dedicated-success');
    const [started, replay] = await Promise.all([invoke(startHeaders, payload), invoke(startHeaders, payload)]);
    expect(started.statusCode, started.body).toBe(200);
    expect(started.json().currentNode.inputRefs).toEqual([{ type: 'DIALOGUE_MESSAGE', id: initialStatementId }]);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(started.json());

    const mismatch = await invoke(startHeaders, { ...payload, initialStatementId: ordinaryId });
    expect(mismatch.statusCode, mismatch.body).toBe(409);
    expect(mismatch.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
    const switchRoute = await invoke(startHeaders, legacy);
    expect(switchRoute.statusCode, switchRoute.body).toBe(409);
    expect(switchRoute.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const newKey = await invoke(commandHeaders(manager.token), { ...payload, expectedCaseVersion: started.json().caseVersion });
    expect(newKey.statusCode, newKey.body).toBe(409);
    expect(newKey.json().code).toBe('CASE_PHASE_CONFLICT');
    const scene = await app.inject({
      method: 'GET', url: `/api/v1/cases/${caseId}/scene`, headers: auth(manager.token),
    });
    expect(scene.statusCode, scene.body).toBe(200);
    expect(scene.json().currentNode.inputRefs).toEqual(started.json().currentNode.inputRefs);
  });

  it('W3 rolls back the owner slot and all Case effects if A1001 initialization fails', async () => {
    const { manager, targetPersonId, caseId, initialVersion } = await assessmentIntake('w3-fault', app);
    const assessmentUrl = `/api/v1/cases/${caseId}/assessments`;
    const receipt = await app.inject({
      method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(manager.token),
      payload: {
        mode: 'INITIAL_PROBLEM_STATEMENT', content: 'Initial statement before an injected Scene fault',
        source: 'SELF_STATEMENT', expectedCaseVersion: initialVersion, submission: { kind: 'CASE_SCOPED' },
      },
    });
    expect(receipt.statusCode, receipt.body).toBe(201);
    const headers = commandHeaders(manager.token, 'w3-fault-start');
    const start = () => app.inject({
      method: 'POST', url: assessmentUrl, headers,
      payload: {
        mode: 'INITIAL_PROBLEM_STATEMENT', initialStatementId: receipt.json().id,
        expectedCaseVersion: initialVersion, targetPersonId,
      },
    });
    // The constraint targets this fixture in the isolated test database.
    try {
      await admin.query(`ALTER TABLE scene_node_states ADD CONSTRAINT test_w3_a1001_fault
        CHECK (case_id <> '${caseId}' OR node_code <> 'A1001')`);
      const failed = await start();
      expect(failed.statusCode, failed.body).toBe(500);
      const state = await admin.query(
        `SELECT c.phase, c.version,
                EXISTS(SELECT FROM scene_node_states WHERE case_id = c.id) AS has_node,
                EXISTS(SELECT FROM digital_use_assessment_context WHERE case_id = c.id) AS has_target,
                EXISTS(SELECT FROM case_events WHERE case_id = c.id AND event_type = 'CASE_ASSESSMENT_STARTED') AS has_event,
                EXISTS(SELECT FROM business_audit_events WHERE resource_id = c.id AND event_type = 'CASE_ASSESSMENT_STARTED') AS has_audit,
                EXISTS(SELECT FROM idempotency_keys WHERE actor_account_id = $2 AND command_type = 'CASE_START_ASSESSMENT') AS has_slot
           FROM cases c WHERE c.id = $1`,
        [caseId, manager.accountId],
      );
      expect(state.rows).toEqual([{
        phase: 'INTAKE', version: initialVersion, has_node: false, has_target: false,
        has_event: false, has_audit: false, has_slot: false,
      }]);
    } finally {
      await admin.query('ALTER TABLE scene_node_states DROP CONSTRAINT IF EXISTS test_w3_a1001_fault');
    }
    const repeated = await start();
    expect(repeated.statusCode, repeated.body).toBe(200);
    expect(repeated.json().currentNode.inputRefs).toEqual([{ type: 'DIALOGUE_MESSAGE', id: receipt.json().id }]);
  });

  it.each(['OTHER_MEMBER_RELAY', 'GUARDIAN_RELAY'] as const)('R3 binds a minor and records %s provenance', async (sourceKind) => {
    const fixtureState = await fixture('r3-target');
    const { caseId, caseVersion, manager, familyId, targetPersonId } = fixtureState;
    const start = (key: string, candidate?: string) => app.inject({
      method: 'POST', url: `/api/v1/cases/${caseId}/assessments`,
      headers: commandHeaders(manager.token, key),
      payload: { expectedCaseVersion: caseVersion, targetPersonId: candidate },
    });
    expect((await start('r3-missing')).statusCode).toBe(422);
    const resumed = await start('r3-resume', targetPersonId);
    expect(resumed.statusCode, resumed.body).toBe(200);
    expect(resumed.json().targetPersonId).toBe(targetPersonId);
    const sibling = await createMember(app, manager.token, familyId, 'r3-sibling', {
      ageBand: 'MINOR_14_17', ageBandSource: 'GUARDIAN_RELAY',
    });
    expect(sibling.statusCode, sibling.body).toBe(201);
    const switched = await start('r3-switch', sibling.json().personId);
    expect(switched.json().code).toBe('TARGET_SCOPE_INVALID');
    const context = await admin.query(
      'SELECT target_person_id FROM digital_use_assessment_context WHERE case_id = $1', [caseId]
    );
    expect(context.rows).toEqual([{ target_person_id: targetPersonId }]);
    const node = await app.inject({
      method: 'GET', url: `/api/v1/cases/${caseId}/scene/nodes/A1001`, headers: auth(manager.token),
    });
    expect(node.statusCode, node.body).toBe(200);
    expect(node.json().targetPersonId).toBe(targetPersonId);
    expect((await respondA1001(fixtureState, 'r3-node-switch', a1001(), {
      targetPersonId: sibling.json().personId,
    })).json().code).toBe('TARGET_SCOPE_INVALID');
    if (sourceKind === 'GUARDIAN_RELAY') {
      await admin.query(
        'UPDATE person_compliance_profiles SET guardian_person_id = $1 WHERE person_id = $2',
        [manager.personId, targetPersonId]
      );
    }
    const siblingStatement = await withRlsTransaction(appPool, {
      familyId, accountId: manager.accountId, personId: manager.personId, purpose: 'FAMILY_MANAGEMENT',
    }, tx => recordStatement(tx, {
      familyId, caseId, actorAccountId: manager.accountId,
      actorPersonId: manager.personId, purpose: 'FAMILY_MANAGEMENT',
    }, {
      subjectPersonId: sibling.json().personId, sourcePersonId: manager.personId,
      sourceKind: 'OTHER_MEMBER_RELAY', occurredTimeState: 'UNKNOWN',
      confirmationStatus: 'UNCONFIRMED', content: 'DUA:v1:a1001.devices:["PHONE"]',
    }));
    const completed = await respondA1001(fixtureState, 'r3-node-complete');
    expect(completed.statusCode, completed.body).toBe(200);
    expect(completed.json().targetPersonId).toBe(targetPersonId);
    const statements = await admin.query(
      `SELECT subject_person_id, source_person_id, source_kind FROM assertions
         WHERE case_id = $1 AND subject_person_id = $2 AND content LIKE 'DUA:v1:a1001.devices:%'`,
      [caseId, targetPersonId]
    );
    expect(statements.rows).toEqual([{
      subject_person_id: targetPersonId, source_person_id: manager.personId, source_kind: sourceKind,
    }]);
    const siblingSuccessors = await admin.query(
      'SELECT id FROM assertions WHERE supersedes_id = $1', [siblingStatement.id]
    );
    expect(siblingSuccessors.rows).toEqual([]);
  });


  it('R3 enforces target scope, uniqueness, immutability, and Family RLS in PostgreSQL', async () => {
    const local = await fixture('r3-db-local');
    const foreign = await fixture('r3-db-foreign');
    const freshCase = await createCase(app, local.manager.token, 'r3-db-unbound');
    expect(freshCase.statusCode, freshCase.body).toBe(201);
    const freshCaseId = freshCase.json().id as string;
    const runScoped = <Result>(operation: (tx: pg.PoolClient) => Promise<Result>) =>
      withRlsTransaction(appPool, {
        familyId: local.familyId, accountId: local.manager.accountId,
        personId: local.manager.personId, purpose: 'FAMILY_MANAGEMENT',
      }, operation);
    const insert = (caseId: string, targetPersonId: string) => runScoped(tx => tx.query(
      `INSERT INTO digital_use_assessment_context
         (case_id, family_id, target_person_id, created_by_person_id) VALUES ($1,$2,$3,$4)`,
      [caseId, local.familyId, targetPersonId, local.manager.personId]
    ));
    await expect(insert(freshCaseId, foreign.targetPersonId)).rejects.toMatchObject({ code: '23503' });
    await expect(insert(local.caseId, local.targetPersonId)).rejects.toMatchObject({ code: '23505' });
    await expect(runScoped(tx => tx.query(
      'UPDATE digital_use_assessment_context SET target_person_id = $1 WHERE case_id = $2',
      [local.manager.personId, local.caseId]
    ))).rejects.toMatchObject({ code: '42501' });
    const hidden = await runScoped(tx => tx.query(
      'SELECT case_id FROM digital_use_assessment_context WHERE case_id = $1', [foreign.caseId]
    ));
    expect(hidden.rows).toEqual([]);
    const switched = await app.inject({
      method: 'POST', url: `/api/v1/cases/${freshCaseId}/switch-primary`,
      headers: commandHeaders(local.manager.token, 'r3-db-switch-primary'),
      payload: {
        reason: 'Exercise Start on a new primary Case',
        expectedPrimaryCaseId: local.caseId, expectedPrimaryVersion: local.caseVersion,
      },
    });
    expect(switched.statusCode, switched.body).toBe(200);
    const beforeStart = await admin.query('SELECT phase, version FROM cases WHERE id = $1', [freshCaseId]);
    const message = await app.inject({
      method: 'POST', url: `/api/v1/cases/${freshCaseId}/messages`,
      headers: commandHeaders(local.manager.token, 'r3-db-message'),
      payload: { content: 'Digital use is affecting daily routines.' },
    });
    expect(message.statusCode, message.body).toBe(201);
    const start = (targetPersonId: string, key: string) => app.inject({
      method: 'POST', url: `/api/v1/cases/${freshCaseId}/assessments`,
      headers: commandHeaders(local.manager.token, key),
      payload: { targetPersonId, expectedCaseVersion: beforeStart.rows[0].version },
    });
    const rejected = await start(foreign.targetPersonId, 'r3-db-foreign-start');
    expect(rejected.json().code).toBe('TARGET_SCOPE_INVALID');
    const removeFault = await installFaultTrigger({
      table: 'scene_node_states', timing: 'BEFORE', event: 'INSERT', label: 'r3_start',
      condition: `NEW.case_id = '${freshCaseId}' AND EXISTS (
        SELECT 1 FROM digital_use_assessment_context WHERE case_id = NEW.case_id
      )`,
    });
    try {
      const failed = await start(local.targetPersonId, 'r3-db-failed-start');
      expect(failed.statusCode, failed.body).toBe(500);
      const orphan = await admin.query(
        'SELECT case_id FROM digital_use_assessment_context WHERE case_id = $1', [freshCaseId]
      );
      expect(orphan.rows).toEqual([]);
      const caseAfterFailure = await admin.query('SELECT phase FROM cases WHERE id = $1', [freshCaseId]);
      expect(caseAfterFailure.rows[0].phase).toBe(beforeStart.rows[0].phase);
    } finally {
      await removeFault();
    }
    const unbound = await admin.query(
      "UPDATE cases SET phase = 'ASSESSMENT' WHERE id = $1 RETURNING version",
      [freshCaseId]
    );
    const missingBinding = await app.inject({
      method: 'POST', url: `/api/v1/cases/${freshCaseId}/scene/nodes/A1001/responses`,
      headers: commandHeaders(local.manager.token, 'r3-db-unbound-node'),
      payload: {
        targetPersonId: local.targetPersonId, expectedCaseVersion: unbound.rows[0].version,
        expectedNodeRevision: 1, response: a1001(),
      },
    });
    expect(missingBinding.json().code).toBe('TARGET_SCOPE_INVALID');
  });

  async function forceSceneNode(
    f: Fixture,
    nodeCode: string,
    inputRefs: readonly unknown[] = []
  ): Promise<void> {
    const node = resolveDigitalUseRuntimeNode(nodeCode);
    await admin.query(
      `UPDATE cases SET phase='GOALS' WHERE id=$1`,
      [f.caseId]
    );
    await admin.query(
      `INSERT INTO problem_formulations
         (family_id,case_id,version,status,primary_problem,key_factors,
          evidence_refs,unknowns,conflicts,scene_fit,alternative_explanations,
          reassessment_conditions,exit_conditions,user_response,
          confirmed_by_person_id,confirmed_at,dependency_refs,supersedes_version)
       SELECT
         $1,$2,1,'CONFIRMED',$3::jsonb,'[]'::jsonb,$4::jsonb,
         '[]'::jsonb,'[]'::jsonb,'DIGITAL_USE','[]'::jsonb,'[]'::jsonb,
         '[]'::jsonb,$5::jsonb,$6,now(),'[]'::jsonb,NULL
       WHERE NOT EXISTS (
         SELECT 1 FROM problem_formulations WHERE case_id=$2
       )`,
      [
        f.familyId,
        f.caseId,
        JSON.stringify({ text: 'Test-only confirmed Digital Use formulation' }),
        JSON.stringify([{ type: 'DIALOGUE_MESSAGE', id: f.messageId }]),
        JSON.stringify({
          kind: 'CONFIRM',
          actorPersonId: f.manager.personId,
          respondedAt: new Date().toISOString(),
        }),
        f.manager.personId,
      ]
    );
    await admin.query(
      `UPDATE scene_node_states
          SET status='COMPLETED',
              completed_at=COALESCE(completed_at, now()),
              revision=revision+1
        WHERE case_id=$1
          AND status IN ('AVAILABLE','IN_PROGRESS')`,
      [f.caseId]
    );
    await admin.query(
      `INSERT INTO scene_node_states
         (family_id, case_id, scene_package_version, node_code, source_node_code,
          status, branch_reason_codes, input_refs, output_refs, revision)
       VALUES ($1,$2,'v1',$3,$4,'AVAILABLE',ARRAY['T1218_FAULT_SETUP'],
               $5::jsonb,'[]'::jsonb,1)`,
      [
        f.familyId,
        f.caseId,
        node.nodeCode,
        node.sourceNodeCode,
        JSON.stringify(inputRefs),
      ]
    );
  }

  async function respondSceneNode(
    f: Fixture,
    nodeCode: string,
    nodeRevision: number,
    response: Record<string, unknown>,
    key: string,
    expectedCaseVersion = f.caseVersion
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}/responses`,
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': key,
      },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion,
        expectedNodeRevision: nodeRevision,
        response,
        ...await readIntakePublicationRef(app, f.manager.token, f.caseId, nodeCode),
      },
    });
  }

  async function installFaultTrigger(input: {
    table: string;
    timing: 'BEFORE' | 'AFTER';
    event: 'INSERT' | 'UPDATE';
    condition: string;
    label: string;
  }): Promise<() => Promise<void>> {
    const suffix = crypto.randomUUID().replaceAll('-', '');
    const fn = `du_fault_${input.label}_${suffix}`;
    const trigger = `du_fault_trigger_${input.label}_${suffix}`;
    await admin.query(
      `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF ${input.condition} THEN
           RAISE EXCEPTION 'SLICE12_INJECTED_${input.label.toUpperCase()}_FAILURE';
         END IF;
         RETURN NEW;
       END $$`
    );
    await admin.query(
      `CREATE TRIGGER ${trigger}
         ${input.timing} ${input.event} ON ${input.table}
         FOR EACH ROW EXECUTE FUNCTION ${fn}()`
    );
    return async () => {
      await admin.query(`DROP TRIGGER IF EXISTS ${trigger} ON ${input.table}`);
      await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`);
    };
  }

  async function makeUnder14Consent(
    f: Fixture,
    child: LoginResult
  ): Promise<{ consentId: string; noticeHash: string }> {
    const noticeHash=getCurrentNoticeHash();
    const request=await admin.query<{id:string}>(
      `INSERT INTO guardian_consent_requests
        (family_id,guardian_person_id,subject_person_id,declared_age_band,
         notice_version,notice_hash,status,expires_at,completed_at)
       VALUES ($1,$2,$3,'UNDER_14','v1',$4,'GRANTED',
               now()+interval '24 hours',now())
       RETURNING id`,
      [f.familyId,f.manager.personId,child.personId,noticeHash]
    );
    const evidence={
      channel:'TEST',
      accepted_text_hash:'a'.repeat(64),
      declared_age_band:'UNDER_14',
      client_ip_hash:'b'.repeat(64),
      user_agent_hash:'c'.repeat(64),
    };
    const consent=await admin.query<{id:string}>(
      `INSERT INTO consent_records
        (family_id,guardian_person_id,guardian_account_id,purpose,decision,version,
         onboarding_request_id,bound_person_id,bound_at,notice_version,notice_hash,
         policy_version,evidence)
       VALUES ($1,$2,$3,'UNDER_14_GUARDIAN_CONSENT','GRANTED',1,
               $4,$5,now(),'v1',$6,'v1',$7::jsonb)
       RETURNING id`,
      [
        f.familyId,f.manager.personId,f.manager.accountId,request.rows[0]!.id,
        child.personId,noticeHash,JSON.stringify(evidence),
      ]
    );
    await admin.query(
      `INSERT INTO person_compliance_profiles
         (person_id,age_band,minor_mode,guardian_person_id,
          guardian_consent_record_id,guardian_consent_version,verified_source)
       VALUES ($1,'UNDER_14',true,$2,$3,1,'GUARDIAN_RELAY')
       ON CONFLICT (person_id) DO UPDATE
         SET age_band='UNDER_14',
             minor_mode=true,
             guardian_person_id=EXCLUDED.guardian_person_id,
             guardian_consent_record_id=EXCLUDED.guardian_consent_record_id,
             guardian_consent_version=EXCLUDED.guardian_consent_version,
             verified_source='GUARDIAN_RELAY',
             updated_at=now()`,
      [child.personId,f.manager.personId,consent.rows[0]!.id]
    );
    return {consentId:consent.rows[0]!.id,noticeHash};
  }

  async function revokeUnder14Consent(
    f: Fixture,
    child: LoginResult,
    priorConsentId: string,
    noticeHash: string
  ): Promise<string> {
    const evidence={
      channel:'TEST',
      accepted_text_hash:'d'.repeat(64),
      declared_age_band:'UNDER_14',
      client_ip_hash:'e'.repeat(64),
      user_agent_hash:'f'.repeat(64),
    };
    const revoked=await admin.query<{id:string}>(
      `INSERT INTO consent_records
        (family_id,guardian_person_id,guardian_account_id,purpose,decision,version,
         onboarding_request_id,bound_person_id,bound_at,notice_version,notice_hash,
         policy_version,evidence,supersedes_id)
       VALUES ($1,$2,$3,'UNDER_14_GUARDIAN_CONSENT','REVOKED',2,
               NULL,$4,now(),'v1',$5,'v1',$6::jsonb,$7)
       RETURNING id`,
      [
        f.familyId,f.manager.personId,f.manager.accountId,child.personId,
        noticeHash,JSON.stringify(evidence),priorConsentId,
      ]
    );
    await admin.query(
      `UPDATE person_compliance_profiles
          SET guardian_consent_record_id=$2,
              guardian_consent_version=2,
              updated_at=now()
        WHERE person_id=$1`,
      [child.personId,revoked.rows[0]!.id]
    );
    return revoked.rows[0]!.id;
  }

  async function expectNodeUnchanged(
    f: Fixture,
    nodeCode: string,
    revision = 1
  ): Promise<void> {
    const node = await admin.query(
      `SELECT status, revision, output_refs
         FROM scene_node_states
        WHERE case_id=$1 AND node_code=$2`,
      [f.caseId, nodeCode]
    );
    expect(node.rows[0]).toMatchObject({
      status: 'AVAILABLE',
      revision,
      output_refs: [],
    });
  }

  async function expectNoNodeResponseIdempotency(f: Fixture): Promise<void> {
    const idem = await admin.query(
      `SELECT count(*)::int AS n
         FROM idempotency_keys
        WHERE command_type='DIGITAL_USE_NODE_RESPONSE'
          AND actor_account_id=$1`,
      [f.manager.accountId]
    );
    expect(idem.rows[0].n).toBe(0);
  }

  it('replays same key/result and rejects same key with a different canonical payload', async () => {
    const f = await fixture('idem');
    const key = `du-idem-${crypto.randomUUID()}`;
    const first = await respondA1001(f, key);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().currentNode?.nodeCode).toBe('01002');

    const replay = await respondA1001(f, key);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(first.json());

    const mismatch = await respondA1001(f, key, a1001(true));
    expect(mismatch.statusCode, mismatch.body).toBe(409);
    expect(mismatch.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const { rows } = await admin.query(
      `SELECT count(*)::int AS n
         FROM assertions
        WHERE case_id = $1
          AND content LIKE 'DUA:v1:a1001.%'`,
      [f.caseId]
    );
    expect(rows[0].n).toBe(7);
  });

  it('concurrent same-key responses serialize to one execution and replay the same result', async () => {
    const f = await fixture('same-key');
    const idem = `du-same-key-${crypto.randomUUID()}`;
    const [a, b] = await Promise.all([
      respondA1001(f, idem),
      respondA1001(f, idem),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 200]);
    expect(a.json()).toEqual(b.json());

    const { rows } = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM assertions
           WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%') AS evidence,
         (SELECT count(*)::int FROM case_events
           WHERE case_id=$1 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED'
             AND metadata->>'nodeCode'='A1001') AS events,
         (SELECT count(*)::int FROM idempotency_keys
           WHERE actor_account_id=$2 AND command_type='DIGITAL_USE_NODE_RESPONSE') AS idempotency`,
      [f.caseId, f.manager.accountId]
    );
    expect(rows[0]).toEqual({ evidence: 7, events: 1, idempotency: 1 });
  });

  it('allows only one winner for two concurrent responses at the same revision', async () => {
    const f = await fixture('race');
    const [a, b] = await Promise.all([
      respondA1001(f, `du-race-a-${crypto.randomUUID()}`),
      respondA1001(f, `du-race-b-${crypto.randomUUID()}`),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);

    const scene = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene`,
      headers: auth(f.manager.token),
    });
    expect(scene.statusCode).toBe(200);
    const body = scene.json();
    expect(body.currentNode?.nodeCode).toBe('01002');
    expect(body.nodes.filter((node: any) => node.nodeCode === '01002')).toHaveLength(1);

    const { rows } = await admin.query(
      `SELECT count(*)::int AS n
         FROM case_events
        WHERE case_id = $1
          AND event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
          AND metadata->>'nodeCode' = 'A1001'`,
      [f.caseId]
    );
    expect(rows[0].n).toBe(1);
  });

  it('serializes mutually-exclusive A2004 branch responses to exactly one legal next node', async () => {
    const f = await fixture('branch-race');
    await forceSceneNode(f, 'A2004');

    const [yes, no] = await Promise.all([
      respondSceneNode(
        f,
        'A2004',
        1,
        { decision: 'YES' },
        `du-branch-yes-${crypto.randomUUID()}`
      ),
      respondSceneNode(
        f,
        'A2004',
        1,
        { decision: 'NO' },
        `du-branch-no-${crypto.randomUUID()}`
      ),
    ]);

    expect([yes.statusCode, no.statusCode].sort()).toEqual([200, 409]);
    const projected = await admin.query<{ node_code: string }>(
      `SELECT node_code
         FROM scene_node_states
        WHERE case_id=$1 AND node_code IN ('A2005','A2006')
        ORDER BY node_code`,
      [f.caseId]
    );
    expect(projected.rows).toHaveLength(1);
    expect(['A2005', 'A2006']).toContain(projected.rows[0]!.node_code);

    const currentFacts = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM assertions a
        WHERE a.case_id=$1
          AND a.content LIKE 'DUA:v1:a2004.collaborative_duration:%'
          AND NOT EXISTS (
            SELECT 1 FROM assertions newer WHERE newer.supersedes_id=a.id
          )`,
      [f.caseId]
    );
    expect(currentFacts.rows[0]!.n).toBe(1);
  });

  it('revalidates a Safety transition that commits while the node writer waits on the Case lock', async () => {
    const f = await fixture('safety-race');
    const blocker = await admin.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        `UPDATE cases SET status='SAFETY_HOLD' WHERE id=$1`,
        [f.caseId]
      );

      const pending = respondA1001(
        f,
        `du-safety-race-${crypto.randomUUID()}`
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      await blocker.query('COMMIT');

      const response = await pending;
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().code).toBe('SAFETY_HOLD_BLOCKED');

      const evidence = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM assertions
          WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%'`,
        [f.caseId]
      );
      expect(evidence.rows[0]!.n).toBe(0);
      await expectNodeUnchanged(f, 'A1001', f.nodeRevision);
      await expectNoNodeResponseIdempotency(f);
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
    }
  });

  it('revalidates a concurrent Common Core phase/version transition before writing Scene truth', async () => {
    const f = await fixture('phase-race');
    const blocker = await admin.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        `UPDATE cases
            SET phase='PROBLEM_FORMULATION', version=version+1
          WHERE id=$1`,
        [f.caseId]
      );

      const pending = respondA1001(
        f,
        `du-phase-race-${crypto.randomUUID()}`
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      await blocker.query('COMMIT');

      const response = await pending;
      expect(response.statusCode, response.body).toBe(409);
      expect(['STALE_CASE_VERSION', 'CASE_PHASE_CONFLICT']).toContain(
        response.json().code
      );

      const evidence = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM assertions
          WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%'`,
        [f.caseId]
      );
      expect(evidence.rows[0]!.n).toBe(0);
      await expectNodeUnchanged(f, 'A1001', f.nodeRevision);
      await expectNoNodeResponseIdempotency(f);
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
    }
  });

  it('fault point 1/8: rolls back after Evidence write before Scene CAS', async () => {
    const f = await fixture('fault-evidence');
    const cleanup = await installFaultTrigger({
      table: 'scene_node_states',
      timing: 'BEFORE',
      event: 'UPDATE',
      condition: `NEW.case_id='${f.caseId}'::uuid AND NEW.node_code='A1001'`,
      label: 'evidence',
    });
    try {
      const failed = await respondA1001(f, `du-fault-evidence-${crypto.randomUUID()}`);
      expect(failed.statusCode).toBe(500);
      const evidence = await admin.query(
        `SELECT count(*)::int AS n FROM assertions
          WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%'`,
        [f.caseId]
      );
      expect(evidence.rows[0].n).toBe(0);
      await expectNodeUnchanged(f, 'A1001', f.nodeRevision);
      await expectNoNodeResponseIdempotency(f);
    } finally {
      await cleanup();
    }
  });

  it('fault point 2/8: rolls back after A200401 marker is written into the completed node projection', async () => {
    const f = await fixture('fault-marker');
    await forceSceneNode(f, 'A2003');
    const cleanup = await installFaultTrigger({
      table: 'scene_node_states',
      timing: 'BEFORE',
      event: 'INSERT',
      condition: `NEW.case_id='${f.caseId}'::uuid AND NEW.node_code='A2004'`,
      label: 'marker',
    });
    try {
      const failed = await respondSceneNode(
        f,
        'A2003',
        1,
        {
          expectedDuration: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
          reason: { state: 'KNOWN', text: 'Reduce disruption around daily routines.' },
          priorMethods: { state: 'UNKNOWN' },
          observedEffect: { state: 'UNKNOWN' },
          difficulties: { state: 'KNOWN', text: 'Transitions are difficult.' },
        },
        `du-fault-marker-${crypto.randomUUID()}`
      );
      expect(failed.statusCode).toBe(500);
      const evidence = await admin.query(
        `SELECT count(*)::int AS n FROM assertions
          WHERE case_id=$1 AND content LIKE 'DUA:v1:a2003.%'`,
        [f.caseId]
      );
      expect(evidence.rows[0].n).toBe(0);
      await expectNodeUnchanged(f, 'A2003');
      const next = await admin.query(
        `SELECT count(*)::int AS n FROM scene_node_states
          WHERE case_id=$1 AND node_code='A2004'`,
        [f.caseId]
      );
      expect(next.rows[0].n).toBe(0);
      await expectNoNodeResponseIdempotency(f);
    } finally {
      await cleanup();
    }
  });

  it('fault point 3/8: rolls back a failing Scene artifact insertion', async () => {
    const f = await fixture('fault-artifact');
    await forceSceneNode(f, 'A2007');
    const cleanup = await installFaultTrigger({
      table: 'scene_artifacts',
      timing: 'BEFORE',
      event: 'INSERT',
      condition: `NEW.case_id='${f.caseId}'::uuid AND NEW.artifact_type='TIMELINE'`,
      label: 'artifact',
    });
    try {
      const failed = await respondSceneNode(
        f,
        'A2007',
        1,
        { timeline: { reviewDate: '2026-12-01', cadence: 'weekly' } },
        `du-fault-artifact-${crypto.randomUUID()}`
      );
      expect(failed.statusCode).toBe(500);
      const artifacts = await admin.query(
        `SELECT count(*)::int AS n FROM scene_artifacts
          WHERE case_id=$1 AND artifact_type='TIMELINE'`,
        [f.caseId]
      );
      expect(artifacts.rows[0].n).toBe(0);
      await expectNodeUnchanged(f, 'A2007');
      await expectNoNodeResponseIdempotency(f);
    } finally {
      await cleanup();
    }
  });

  it('fault point 4/8: rolls back after Scene CAS when next-node projection fails', async () => {
    const f = await fixture('fault-next');
    const cleanup = await installFaultTrigger({
      table: 'scene_node_states',
      timing: 'BEFORE',
      event: 'INSERT',
      condition: `NEW.case_id='${f.caseId}'::uuid AND NEW.node_code='01002'`,
      label: 'next_projection',
    });
    try {
      const failed = await respondA1001(f, `du-fault-next-${crypto.randomUUID()}`);
      expect(failed.statusCode).toBe(500);
      const evidence = await admin.query(
        `SELECT count(*)::int AS n FROM assertions
          WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%'`,
        [f.caseId]
      );
      expect(evidence.rows[0].n).toBe(0);
      await expectNodeUnchanged(f, 'A1001', f.nodeRevision);
      const next = await admin.query(
        `SELECT count(*)::int AS n FROM scene_node_states
          WHERE case_id=$1 AND node_code='01002'`,
        [f.caseId]
      );
      expect(next.rows[0].n).toBe(0);
      await expectNoNodeResponseIdempotency(f);
    } finally {
      await cleanup();
    }
  });

  it('fault point 5/8: rolls back after router decision before audit/event', async () => {
    const f = await fixture('fault');
    const suffix = crypto.randomUUID().replaceAll('-', '');
    const fn = `du_fault_${suffix}`;
    const trigger = `du_fault_trigger_${suffix}`;
    await admin.query(
      `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.case_id = '${f.caseId}'::uuid
            AND NEW.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED' THEN
           RAISE EXCEPTION 'SLICE12_INJECTED_EVENT_FAILURE';
         END IF;
         RETURN NEW;
       END $$`
    );
    await admin.query(
      `CREATE TRIGGER ${trigger}
         BEFORE INSERT ON case_events
         FOR EACH ROW EXECUTE FUNCTION ${fn}()`
    );

    try {
      const failed = await respondA1001(
        f,
        `du-fault-${crypto.randomUUID()}`
      );
      expect(failed.statusCode).toBe(500);

      const evidence = await admin.query(
        `SELECT count(*)::int AS n
           FROM assertions
          WHERE case_id = $1 AND content LIKE 'DUA:v1:a1001.%'`,
        [f.caseId]
      );
      expect(evidence.rows[0].n).toBe(0);

      const node = await admin.query(
        `SELECT status, revision, output_refs
           FROM scene_node_states
          WHERE case_id = $1 AND node_code = 'A1001'`,
        [f.caseId]
      );
      expect(node.rows[0]).toMatchObject({
        status: 'AVAILABLE',
        revision: f.nodeRevision,
        output_refs: [],
      });

      const idem = await admin.query(
        `SELECT count(*)::int AS n
           FROM idempotency_keys
          WHERE command_type = 'DIGITAL_USE_NODE_RESPONSE'
            AND actor_account_id = $1`,
        [f.manager.accountId]
      );
      expect(idem.rows[0].n).toBe(0);
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${trigger} ON case_events`);
      await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`);
    }
  });

  it('fails after Evidence writes when the Scene CAS is fault-injected and rolls everything back', async () => {
    const f = await fixture('fault-cas');
    const suffix = crypto.randomUUID().replaceAll('-', '');
    const fn = `du_fault_cas_${suffix}`;
    const trigger = `du_fault_cas_trigger_${suffix}`;
    await admin.query(
      `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.case_id = '${f.caseId}'::uuid AND NEW.node_code='A1001' THEN
           RAISE EXCEPTION 'SLICE12_AFTER_EVIDENCE_FAULT';
         END IF;
         RETURN NEW;
       END $$`
    );
    await admin.query(
      `CREATE TRIGGER ${trigger}
         BEFORE UPDATE ON scene_node_states
         FOR EACH ROW EXECUTE FUNCTION ${fn}()`
    );
    try {
      const failed = await respondA1001(f, `du-fault-cas-${crypto.randomUUID()}`);
      expect(failed.statusCode).toBe(500);
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${trigger} ON scene_node_states`);
      await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`);
    }

    const facts = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM assertions
           WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%') AS evidence,
         (SELECT revision FROM scene_node_states
           WHERE case_id=$1 AND node_code='A1001') AS revision,
         (SELECT status::text FROM scene_node_states
           WHERE case_id=$1 AND node_code='A1001') AS status,
         (SELECT count(*)::int FROM idempotency_keys
           WHERE actor_account_id=$2 AND command_type='DIGITAL_USE_NODE_RESPONSE') AS idempotency`,
      [f.caseId, f.manager.accountId]
    );
    expect(facts.rows[0]).toEqual({
      evidence: 0,
      revision: f.nodeRevision,
      status: 'AVAILABLE',
      idempotency: 0,
    });
  });

  it('rolls back a completed CAS when the routed next-node projection insert fails', async () => {
    const f = await fixture('fault-next');
    const suffix = crypto.randomUUID().replaceAll('-', '');
    const fn = `du_fault_next_${suffix}`;
    const trigger = `du_fault_next_trigger_${suffix}`;
    await admin.query(
      `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.case_id = '${f.caseId}'::uuid AND NEW.node_code='01002' THEN
           RAISE EXCEPTION 'SLICE12_AFTER_CAS_FAULT';
         END IF;
         RETURN NEW;
       END $$`
    );
    await admin.query(
      `CREATE TRIGGER ${trigger}
         BEFORE INSERT ON scene_node_states
         FOR EACH ROW EXECUTE FUNCTION ${fn}()`
    );
    try {
      const failed = await respondA1001(f, `du-fault-next-${crypto.randomUUID()}`);
      expect(failed.statusCode).toBe(500);
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${trigger} ON scene_node_states`);
      await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`);
    }

    const facts = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM assertions
           WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%') AS evidence,
         (SELECT revision FROM scene_node_states
           WHERE case_id=$1 AND node_code='A1001') AS revision,
         (SELECT status::text FROM scene_node_states
           WHERE case_id=$1 AND node_code='A1001') AS status,
         (SELECT count(*)::int FROM scene_node_states
           WHERE case_id=$1 AND node_code='01002') AS next_nodes`,
      [f.caseId]
    );
    expect(facts.rows[0]).toEqual({
      evidence: 0,
      revision: f.nodeRevision,
      status: 'AVAILABLE',
      next_nodes: 0,
    });
  });

  it('rolls back after audit/event work but before idempotency completion', async () => {
    const f = await fixture('fault-after-audit');
    const suffix = crypto.randomUUID().replaceAll('-', '');
    const fn = `du_fault_audit_${suffix}`;
    const trigger = `du_fault_audit_trigger_${suffix}`;
    await admin.query(
      `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.resource_id = '${f.caseId}'::uuid
            AND NEW.event_type='DIGITAL_USE_NODE_COMPLETED' THEN
           RAISE EXCEPTION 'SLICE12_AFTER_AUDIT_FAULT';
         END IF;
         RETURN NEW;
       END $$`
    );
    await admin.query(
      `CREATE TRIGGER ${trigger}
         AFTER INSERT ON business_audit_events
         FOR EACH ROW EXECUTE FUNCTION ${fn}()`
    );
    try {
      const failed = await respondA1001(f, `du-fault-audit-${crypto.randomUUID()}`);
      expect(failed.statusCode).toBe(500);
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${trigger} ON business_audit_events`);
      await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`);
    }

    const facts = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM assertions
           WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%') AS evidence,
         (SELECT count(*)::int FROM case_events
           WHERE case_id=$1 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED') AS events,
         (SELECT count(*)::int FROM business_audit_events
           WHERE resource_id=$1 AND event_type='DIGITAL_USE_NODE_COMPLETED') AS audits,
         (SELECT count(*)::int FROM idempotency_keys
           WHERE actor_account_id=$2 AND command_type='DIGITAL_USE_NODE_RESPONSE') AS idempotency`,
      [f.caseId, f.manager.accountId]
    );
    expect(facts.rows[0]).toEqual({
      evidence: 0,
      events: 0,
      audits: 0,
      idempotency: 0,
    });
  });

  it('rolls back all business effects when idempotency completion itself fails', async () => {
    const f = await fixture('fault-idempotency');
    const suffix = crypto.randomUUID().replaceAll('-', '');
    const fn = `du_fault_idem_${suffix}`;
    const trigger = `du_fault_idem_trigger_${suffix}`;
    await admin.query(
      `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.actor_account_id = '${f.manager.accountId}'::uuid
            AND NEW.command_type='DIGITAL_USE_NODE_RESPONSE' THEN
           RAISE EXCEPTION 'SLICE12_IDEMPOTENCY_COMPLETION_FAULT';
         END IF;
         RETURN NEW;
       END $$`
    );
    await admin.query(
      `CREATE TRIGGER ${trigger}
         BEFORE INSERT ON idempotency_keys
         FOR EACH ROW EXECUTE FUNCTION ${fn}()`
    );
    try {
      const failed = await respondA1001(f, `du-fault-idem-${crypto.randomUUID()}`);
      expect(failed.statusCode).toBe(500);
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${trigger} ON idempotency_keys`);
      await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`);
    }

    const facts = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM assertions
           WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%') AS evidence,
         (SELECT revision FROM scene_node_states
           WHERE case_id=$1 AND node_code='A1001') AS revision,
         (SELECT count(*)::int FROM case_events
           WHERE case_id=$1 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED') AS events,
         (SELECT count(*)::int FROM business_audit_events
           WHERE resource_id=$1 AND event_type='DIGITAL_USE_NODE_COMPLETED') AS audits,
         (SELECT count(*)::int FROM idempotency_keys
           WHERE actor_account_id=$2 AND command_type='DIGITAL_USE_NODE_RESPONSE') AS idempotency`,
      [f.caseId, f.manager.accountId]
    );
    expect(facts.rows[0]).toEqual({
      evidence: 0,
      revision: f.nodeRevision,
      events: 0,
      audits: 0,
      idempotency: 0,
    });
  });

  it('R3 replays a version-advancing 01003 after lifecycle changes without repeating writes', async () => {
    const f = await fixture('r3-handoff-replay');
    const baseline = await respondA1001(f, 'r3-replay-a1001', a1001(true));
    expect(baseline.statusCode, baseline.body).toBe(200);
    const emotion = await respondSceneNode(
      f, '01002', baseline.json().currentNode.revision,
      { state: 'KNOWN', selections: ['A'] }, 'r3-replay-01002',
      baseline.json().caseVersion
    );
    expect(emotion.statusCode, emotion.body).toBe(200);
    const prepared = emotion.json();
    expect(prepared.currentNode.nodeCode).toBe('01003');
    const payload = {
      targetPersonId: f.targetPersonId,
      expectedCaseVersion: prepared.caseVersion,
      expectedNodeRevision: prepared.currentNode.revision,
      ...await readIntakePublicationRef(app, f.manager.token, f.caseId, '01003'),
      response: { state: 'KNOWN', selection: 'A' },
    };
    const submit = (body = payload, key = 'r3-replay-01003', token = f.manager.token) =>
      app.inject({
        method: 'POST', url: `/api/v1/cases/${f.caseId}/scene/nodes/01003/responses`,
        headers: { ...auth(token), 'idempotency-key': key }, payload: body,
      });
    const first = await submit();
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().caseVersion).toBeGreaterThan(payload.expectedCaseVersion);
    const snapshot = async () => (await admin.query(
      `SELECT
        (SELECT count(*) FROM assertions WHERE case_id = $1) AS evidence,
        (SELECT jsonb_agg(to_jsonb(node) ORDER BY node.node_code)
           FROM scene_node_states node WHERE case_id = $1) AS nodes,
        (SELECT count(*) FROM problem_formulations WHERE case_id = $1) AS formulations,
        (SELECT count(*) FROM case_events WHERE case_id = $1) AS events,
        (SELECT count(*) FROM business_audit_events WHERE resource_id::text = $1::text) AS audits`,
      [f.caseId]
    )).rows[0];
    const stored = await snapshot();
    const replay = await submit();
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(first.json());
    expect((await submit({ ...payload, targetPersonId: crypto.randomUUID() })).json().code)
      .toBe('TARGET_SCOPE_INVALID');
    expect((await submit({ ...payload, response: { state: 'KNOWN', selection: 'B' } })).json().code)
      .toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
    expect((await submit(payload, 'r3-replay-new-stale')).json().code).toBe('STALE_CASE_VERSION');
    const outsider = await fixture('r3-handoff-outsider');
    const denied = await submit(payload, 'r3-replay-01003', outsider.manager.token);
    expect(denied.statusCode, denied.body).toBe(404);
    expect(denied.json().code).toBe('CASE_NOT_FOUND');
    expect(await snapshot()).toEqual(stored);

    await admin.query("UPDATE cases SET status = 'SAFETY_HOLD' WHERE id = $1", [f.caseId]);
    const held = await snapshot();
    const heldReplay = await submit();
    expect(heldReplay.statusCode, heldReplay.body).toBe(200);
    expect(heldReplay.json()).toEqual(first.json());
    expect(await snapshot()).toEqual(held);
  });

  it('rolls back 01003 Evidence and Scene state when the Problem Formulation owner insert fails', async () => {
    const f = await fixture('fault-pf');
    const a1001Result = await respondA1001(
      f,
      `du-pf-a1001-${crypto.randomUUID()}`,
      a1001(true)
    );
    expect(a1001Result.statusCode, a1001Result.body).toBe(200);
    let scene = a1001Result.json();
    expect(scene.currentNode?.nodeCode).toBe('01002');

    const r01002 = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/01002/responses`,
      headers: {
        ...auth(f.manager.token),
        'idempotency-key': `du-pf-01002-${crypto.randomUUID()}`,
      },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: scene.currentNode.revision,
        ...await readIntakePublicationRef(app, f.manager.token, f.caseId, '01002'),
        response: { state: 'KNOWN', selections: ['A'] },
      },
    });
    expect(r01002.statusCode, r01002.body).toBe(200);
    scene = r01002.json();
    expect(scene.currentNode?.nodeCode).toBe('01003');

    const beforeCase = await admin.query<{ phase: string; version: number }>(
      `SELECT phase::text AS phase, version FROM cases WHERE id=$1`,
      [f.caseId]
    );
    const beforeNode = await admin.query<{ revision: number; status: string }>(
      `SELECT revision, status::text AS status
         FROM scene_node_states WHERE case_id=$1 AND node_code='01003'`,
      [f.caseId]
    );

    const suffix = crypto.randomUUID().replaceAll('-', '');
    const fn = `du_fault_pf_${suffix}`;
    const trigger = `du_fault_pf_trigger_${suffix}`;
    await admin.query(
      `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.case_id = '${f.caseId}'::uuid THEN
           RAISE EXCEPTION 'SLICE12_PROBLEM_FORMULATION_OWNER_FAULT';
         END IF;
         RETURN NEW;
       END $$`
    );
    await admin.query(
      `CREATE TRIGGER ${trigger}
         BEFORE INSERT ON problem_formulations
         FOR EACH ROW EXECUTE FUNCTION ${fn}()`
    );

    try {
      const failed = await app.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/scene/nodes/01003/responses`,
        headers: {
          ...auth(f.manager.token),
          'idempotency-key': `du-pf-01003-${crypto.randomUUID()}`,
        },
        payload: {
          targetPersonId: f.targetPersonId,
          expectedCaseVersion: scene.caseVersion,
          expectedNodeRevision: scene.currentNode.revision,
...await readIntakePublicationRef(app, f.manager.token, f.caseId, '01003'),
          response: { state: 'KNOWN', selection: 'A' },
        },
      });
      expect(failed.statusCode, failed.body).toBe(500);
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${trigger} ON problem_formulations`);
      await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`);
    }

    const afterCase = await admin.query<{ phase: string; version: number }>(
      `SELECT phase::text AS phase, version FROM cases WHERE id=$1`,
      [f.caseId]
    );
    expect(afterCase.rows[0]).toEqual(beforeCase.rows[0]);

    const afterNode = await admin.query<{ revision: number; status: string }>(
      `SELECT revision, status::text AS status
         FROM scene_node_states WHERE case_id=$1 AND node_code='01003'`,
      [f.caseId]
    );
    expect(afterNode.rows[0]).toEqual(beforeNode.rows[0]);

    const evidence = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM assertions
        WHERE case_id=$1 AND content LIKE 'DUA:v1:01003.family_relationship:%'`,
      [f.caseId]
    );
    expect(evidence.rows[0]!.n).toBe(0);

    const formulations = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM problem_formulations WHERE case_id=$1`,
      [f.caseId]
    );
    expect(formulations.rows[0]!.n).toBe(0);
  });

  it('rejects a manifest-valid but not-yet-reachable node read', async () => {
    const f = await fixture('unreachable');
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/01002`,
      headers: auth(f.manager.token),
    });
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().code).toBe('SCENE_NODE_UNREACHABLE');
  });

  it('Slice 14 rejects illegal direct A4002/A4010 entry without creating stream truth', async () => {
    const f = await fixture('s14-illegal-direct-entry');
    for (const [nodeCode,response] of [
      ['A4002',{contentVersion:'phone-use-contract-v1',action:'ACKNOWLEDGE_TEMPLATE'}],
      ['A4010',{}],
    ] as const) {
      const attempted=await app.inject({
        method:'POST',
        url:`/api/v1/cases/${f.caseId}/scene/nodes/${nodeCode}/responses`,
        headers:commandHeaders(f.manager.token,`s14-illegal-${nodeCode.toLowerCase()}`),
        payload:{targetPersonId:f.targetPersonId,expectedCaseVersion:f.caseVersion,expectedNodeRevision:1,response},
      });
      expect(attempted.statusCode,attempted.body).toBe(409);
      expect(attempted.json().code).toBe('CASE_PHASE_CONFLICT');
    }
    const residue=await admin.query(
      `SELECT
         (SELECT count(*)::int FROM scene_node_states WHERE case_id=$1 AND node_code IN ('A4002','A4010')) AS nodes,
         (SELECT count(*)::int FROM digital_use_contract_versions WHERE case_id=$1) AS contracts,
         (SELECT count(*)::int FROM scene_artifacts WHERE case_id=$1 AND artifact_type LIKE 'PHONE_USE_%') AS artifacts`,
      [f.caseId]
    );
    expect(residue.rows[0]).toEqual({nodes:0,contracts:0,artifacts:0});
  });

  it('rejects a fabricated node without creating any Scene state', async () => {
    const f = await fixture('fabricated');
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/FAKE_NODE`,
      headers: auth(f.manager.token),
    });
    expect(response.statusCode, response.body).toBe(404);
    expect(response.json().code).toBe('SCENE_NODE_NOT_FOUND');

    const { rows } = await admin.query(
      `SELECT count(*)::int AS n
         FROM scene_node_states
        WHERE case_id=$1 AND node_code='FAKE_NODE'`,
      [f.caseId]
    );
    expect(rows[0].n).toBe(0);
  });

  it('anti-enumerates cross-Family access and keeps A200401 non-addressable', async () => {
    const owner = await fixture('owner');
    const attacker = await loginWithLabel(app, 'du-hard-attacker');
    const family = await createFamily(app, attacker.token, 'du-hard-attacker');
    expect(family.statusCode).toBe(201);

    const cross = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${owner.caseId}/scene`,
      headers: auth(attacker.token),
    });
    expect(cross.statusCode).toBe(404);
    expect(cross.json().code).toBe('CASE_NOT_FOUND');
    expect(cross.body).not.toContain(owner.familyId);

    const marker = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${owner.caseId}/scene/nodes/A200401`,
      headers: auth(owner.manager.token),
    });
    expect(marker.statusCode).toBe(404);
    expect(marker.json().code).toBe('SCENE_NODE_NOT_FOUND');
  });

  it.each(['denial', 'database', 'transport', 'timeout'] as const)(
    'C4 visible Case respond authorization preserves %s semantics', async (failure) => {
      const f = await fixture(`c4-visible-${failure}`);
      const caller = failure === 'denial'
        ? await loginWithLabel(app, `c4-visible-member-${crypto.randomUUID()}`)
        : f.manager;
      if (failure === 'denial') {
        await admin.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)', [f.familyId,caller.personId]);
      }
      const originalRequire = familyAuthorization.requireFamilyAction;
      let reached = false;
      const requireAction = vi.spyOn(familyAuthorization, 'requireFamilyAction')
        .mockImplementation(async (tx, request) => {
          if (request.caseId !== f.caseId || request.action !== 'CASE_RESPOND_ASSESSMENT_SCENE') {
            return originalRequire(tx, request);
          }
          const visible = await tx.query('SELECT id FROM cases WHERE id=$1', [f.caseId]);
          expect(visible.rows).toHaveLength(1);
          reached = true;
          if (failure === 'denial') {
            // The authenticated caller is a real Family member, with a visible
            // Case under RLS, but lacks the manager-only action.
            expect(request.personId).toBe(caller.personId);
            return originalRequire(tx, request);
          }
          throw Object.assign(new Error(`targeted authorization ${failure}`), {
            code: failure === 'timeout' ? '57014' : failure === 'transport' ? 'ECONNRESET' : '08006',
          });
        });
      try {
        const response = await respondA1001({...f,manager:caller}, `c4-visible-${crypto.randomUUID()}`);
        expect(reached).toBe(true);
        expect(response.statusCode, response.body).toBe(failure === 'denial' ? 404 : 500);
        expect(response.json().code).toBe(failure === 'denial' ? 'CASE_NOT_FOUND' : 'INTERNAL_ERROR');
        for (const secret of [f.caseId, f.familyId, f.targetPersonId, 'targeted authorization', 'NOT_FAMILY_MANAGER']) {
          expect(response.body).not.toContain(secret);
        }
      } finally {
        requireAction.mockRestore();
      }
    }
  );

  it('C4 anti-enumerates cross-Family Assessment start authorization as CASE_NOT_FOUND', async () => {
    const owner = await fixture('assessment-start-owner');
    const attacker = await fixture('assessment-start-attacker');

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${owner.caseId}/assessments`,
      headers: commandHeaders(
        attacker.manager.token,
        `c4-assessment-${crypto.randomUUID()}`
      ),
      payload: {
        expectedCaseVersion: owner.caseVersion,
        targetPersonId: owner.targetPersonId,
      },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('CASE_NOT_FOUND');
    expect(response.body).not.toContain(owner.familyId);
    expect(response.body).not.toContain(owner.targetPersonId);
  });

  it('does not grant Assessment visibility to an ACTIVE Case Participant', async () => {
    const owner = await fixture('participant-owner');
    const participant = await loginWithLabel(app, 'du-hard-participant');
    await admin.query(
      `INSERT INTO person_compliance_profiles
         (person_id, age_band, minor_mode, verified_source)
       VALUES ($1, 'ADULT', false, 'SELF_STATEMENT')
       ON CONFLICT (person_id) DO UPDATE
         SET age_band='ADULT', minor_mode=false, verified_source='SELF_STATEMENT'`,
      [participant.personId]
    );
    await admin.query(
      `INSERT INTO family_members (family_id, person_id)
       VALUES ($1,$2) ON CONFLICT DO NOTHING`,
      [owner.familyId, participant.personId]
    );
    const inviteHash = crypto.randomUUID().replaceAll('-', '').repeat(2);
    await admin.query(
      `INSERT INTO case_participants
         (family_id, case_id, person_id, state, invite_token_hash,
          invite_expires_at, created_by_person_id, accepted_at)
       VALUES ($1,$2,$3,'ACTIVE',$4,now() + interval '1 day',$5,now())`,
      [
        owner.familyId,
        owner.caseId,
        participant.personId,
        inviteHash,
        owner.manager.personId,
      ]
    );

    const read = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${owner.caseId}/scene`,
      headers: auth(participant.token),
    });
    expect(read.statusCode).toBe(404);
    expect(read.json().code).toBe('CASE_NOT_FOUND');
  });

  it('Finding #27: roleplay endpoints fold authorization denials to 404 CASE_NOT_FOUND (anti-enumeration)', async () => {
    const owner = await fixture('roleplay-anti-enum-owner');
    const attacker = await fixture('roleplay-anti-enum-attacker');

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${owner.caseId}/digital-use/roleplays`,
      headers: commandHeaders(attacker.manager.token, 'roleplay-anti-enum'),
      payload: {
        expectedCaseVersion: owner.caseVersion,
        professionalContentVersion: 'requested-professional-roleplay-v1',
      },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('CASE_NOT_FOUND');
    expect(response.body).not.toContain(owner.familyId);
  });

  it('Safety Hold preempts an ordinary node response without leaving Evidence', async () => {
    const f = await fixture('safety');
    await admin.query(
      `UPDATE cases SET status='SAFETY_HOLD' WHERE id=$1`,
      [f.caseId]
    );
    const response = await respondA1001(
      f,
      `du-safety-${crypto.randomUUID()}`
    );
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().code).toBe('SAFETY_HOLD_BLOCKED');

    const evidence = await admin.query(
      `SELECT count(*)::int AS n FROM assertions
        WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%'`,
      [f.caseId]
    );
    expect(evidence.rows[0].n).toBe(0);
  });

  it('a primary switch makes the old Assessment Case lose write authority', async () => {
    const f = await fixture('primary');
    const second = await createCase(app, f.manager.token, 'du-hard-primary-second');
    expect(second.statusCode).toBe(201);
    const secondId = second.json().id as string;

    const switched = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${secondId}/switch-primary`,
      headers: commandHeaders(f.manager.token, 'du-hard-switch'),
      payload: {
        reason: 'Switch primary for Slice 12 race proof',
        expectedPrimaryCaseId: f.caseId,
        expectedPrimaryVersion: f.caseVersion,
      },
    });
    expect(switched.statusCode, switched.body).toBe(200);

    const stale = await respondA1001(
      f,
      `du-old-primary-${crypto.randomUUID()}`
    );
    expect(stale.statusCode, stale.body).toBe(409);
    expect(['CASE_NOT_PRIMARY', 'STALE_CASE_VERSION']).toContain(stale.json().code);
  });

  it('fails closed on package drift and never silently rebinds Scene package truth', async () => {
    const f = await fixture('package');
    const drift = await admin.connect();
    try {
      await drift.query('BEGIN');
      await drift.query("SET LOCAL session_replication_role = 'replica'");
      await drift.query(
        `UPDATE scene_node_states
            SET scene_package_version='v999'
          WHERE case_id=$1`,
        [f.caseId]
      );
      await drift.query('COMMIT');
    } catch (error) {
      await drift.query('ROLLBACK');
      throw error;
    } finally {
      drift.release();
    }
    const response = await respondA1001(
      f,
      `du-package-${crypto.randomUUID()}`
    );
    expect(response.statusCode, response.body).toBe(409);
    expect(['STALE_SCENE_PACKAGE', 'SCENE_PACKAGE_MISMATCH']).toContain(
      response.json().code
    );

    const { rows } = await admin.query(
      `SELECT DISTINCT scene_package_version FROM scene_node_states WHERE case_id=$1`,
      [f.caseId]
    );
    expect(rows.map((row) => row.scene_package_version)).toEqual(['v999']);
  });

  it('fails closed when the current Slice 10 Compliance policy becomes unresolved', async () => {
    const f = await fixture('compliance');

    // Test-only policy fault injection. Production judgment immutability remains
    // intact; triggers are bypassed on this admin connection only, then the
    // reviewed value is restored in finally.
    const fault = await admin.connect();
    try {
      await fault.query('BEGIN');
      await fault.query("SET LOCAL session_replication_role = 'replica'");
      await fault.query(
        `UPDATE compliance_feature_policies
            SET anthropomorphic_applicability='UNKNOWN'
          WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME'
            AND feature_contract_revision='v1'
            AND policy_version=1`
      );
      await fault.query('COMMIT');

      const response = await respondA1001(
        f,
        `du-compliance-${crypto.randomUUID()}`
      );
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().code).toBe('COMPLIANCE_BLOCKED');

      const evidence = await admin.query(
        `SELECT count(*)::int AS n FROM assertions
          WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%'`,
        [f.caseId]
      );
      expect(evidence.rows[0].n).toBe(0);
    } finally {
      await fault.query('BEGIN');
      await fault.query("SET LOCAL session_replication_role = 'replica'");
      await fault.query(
        `UPDATE compliance_feature_policies
            SET anthropomorphic_applicability='NOT_APPLICABLE'
          WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME'
            AND feature_contract_revision='v1'
            AND policy_version=1`
      );
      await fault.query('COMMIT');
      fault.release();
    }
  });

  it.each([
    ['TIMELINE', 'A2007'],
    ['SOLUTION_SUMMARY', 'A2010'],
  ] as const)(
    'serializes duplicate %s artifact revisions under concurrent inserts',
    async (artifactType, sourceNodeCode) => {
      const f = await fixture(`artifact-${artifactType.toLowerCase()}`);
      const runtimePool = new pg.Pool({
        connectionString: process.env['DATABASE_URL'],
        max: 2,
      });
      const first = await runtimePool.connect();
      const second = await runtimePool.connect();

      const enter = async (client: pg.PoolClient) => {
        await client.query('BEGIN');
        await client.query('SELECT app.set_identity_context($1,$2)', [
          f.manager.accountId,
          'FAMILY_MANAGEMENT',
        ]);
        await client.query('SELECT app.set_family_context($1,$2,$3)', [
          f.familyId,
          f.manager.personId,
          'FAMILY_MANAGEMENT',
        ]);
      };

      try {
        await enter(first);
        await enter(second);
        const input = {
          familyId: f.familyId,
          caseId: f.caseId,
          scenePackageVersion: 'v1',
          artifactType,
          schemaVersion: 'v1',
          sourceNodeCode,
          data: { concurrencyProof: true },
          ownerPersonId: f.manager.personId,
          sourceRefs: [] as const,
          revision: 1,
        };

        const inserted = await insertSceneArtifact(first, input);
        expect(inserted.revision).toBe(1);

        // The loser's rejection must be captured the moment it settles. Leaving
        // the promise unobserved across the setTimeout/COMMIT awaits makes Node
        // report an unhandled rejection (PromiseRejectionHandledWarning), which
        // fails the canonical verify-all gate even though the assertion passes.
        // The assertion itself is unchanged: exactly one 23505 loser.
        const secondAttempt = insertSceneArtifact(second, input).then(
          (value) => ({ settled: 'FULFILLED' as const, value }),
          (error: unknown) => ({ settled: 'REJECTED' as const, error })
        );
        await new Promise((resolve) => setTimeout(resolve, 30));
        await first.query('COMMIT');
        const secondOutcome = await secondAttempt;
        expect(secondOutcome.settled).toBe('REJECTED');
        expect(secondOutcome).toMatchObject({ error: { code: '23505' } });
        await second.query('ROLLBACK');

        const rows = await admin.query<{ n: number }>(
          `SELECT count(*)::int AS n
             FROM scene_artifacts
            WHERE case_id=$1 AND artifact_type=$2 AND source_node_code=$3
              AND revision=1`,
          [f.caseId, artifactType, sourceNodeCode]
        );
        expect(rows.rows[0]!.n).toBe(1);
      } finally {
        await first.query('ROLLBACK').catch(() => undefined);
        await second.query('ROLLBACK').catch(() => undefined);
        first.release();
        second.release();
        await runtimePool.end();
      }
    }
  );

  it('rejects same-Family cross-Case Evidence refs at the authoritative repository boundary', async () => {
    const f = await fixture('cross-case');
    const second = await createCase(app, f.manager.token, 'du-hard-cross-case-second');
    expect(second.statusCode).toBe(201);
    const secondCaseId = second.json().id as string;

    const inserted = await admin.query<{ id: string }>(
      `INSERT INTO dialogue_messages
         (family_id, case_id, actor_account_id, source_person_id, content)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id`,
      [
        f.familyId,
        secondCaseId,
        f.manager.accountId,
        f.manager.personId,
        'cross-case Evidence must never satisfy the first Case',
      ]
    );
    const foreignEvidenceId = inserted.rows[0]!.id;

    const runtimePool = new pg.Pool({
      connectionString: process.env['DATABASE_URL'],
      max: 1,
    });
    const client = await runtimePool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT app.set_identity_context($1,$2)', [
        f.manager.accountId,
        'FAMILY_MANAGEMENT',
      ]);
      await client.query('SELECT app.set_family_context($1,$2,$3)', [
        f.familyId,
        f.manager.personId,
        'FAMILY_MANAGEMENT',
      ]);
      await expect(
        validateSceneRefs(client, {
          familyId: f.familyId,
          caseId: f.caseId,
          refs: [{ type: 'DIALOGUE_MESSAGE', id: foreignEvidenceId }],
        })
      ).resolves.toBe(false);
      await client.query('ROLLBACK');
    } finally {
      client.release();
      await runtimePool.end();
    }
  });

  it('rechecks current Consent owner truth after 01004 grant and blocks 01000 after revocation', async () => {
    const f = await fixture('consent-revoke');

    const a1 = await respondA1001(f, `du-consent-a1001-${crypto.randomUUID()}`);
    expect(a1.statusCode, a1.body).toBe(200);
    let scene = a1.json();
    expect(scene.currentNode?.nodeCode).toBe('01002');

    const r01002 = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/01002/responses`,
      headers: { ...auth(f.manager.token), 'idempotency-key': `du-consent-01002-${crypto.randomUUID()}` },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: scene.currentNode.revision,
...await readIntakePublicationRef(app, f.manager.token, f.caseId, '01002'),
        response: { state: 'KNOWN', selections: ['A'] },
      },
    });
    expect(r01002.statusCode, r01002.body).toBe(200);
    scene = r01002.json();
    expect(scene.currentNode?.nodeCode).toBe('01003');

    const r01003 = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/01003/responses`,
      headers: { ...auth(f.manager.token), 'idempotency-key': `du-consent-01003-${crypto.randomUUID()}` },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: scene.currentNode.revision,
...await readIntakePublicationRef(app, f.manager.token, f.caseId, '01003'),
        response: { state: 'KNOWN', selection: 'B' },
      },
    });
    expect(r01003.statusCode, r01003.body).toBe(200);
    scene = r01003.json();
    expect(scene.currentNode?.nodeCode).toBe('A2002');

    const a2002 = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A2002/responses`,
      headers: { ...auth(f.manager.token), 'idempotency-key': `du-consent-a2002-${crypto.randomUUID()}` },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: scene.currentNode.revision,
        response: { choice: 'FURTHER_ASSESSMENT' },
      },
    });
    expect(a2002.statusCode, a2002.body).toBe(200);
    const parentChoice = await admin.query(
      `SELECT subject_person_id, source_person_id, source_kind FROM assertions
         WHERE case_id = $1 AND content LIKE 'DUA:v1:a2002.%'`,
      [f.caseId]
    );
    expect(parentChoice.rows).toEqual([{
      subject_person_id: f.manager.personId,
      source_person_id: f.manager.personId,
      source_kind: 'SELF_STATEMENT',
    }]);
    scene = a2002.json();
    expect(scene.currentNode?.nodeCode).toBe('01004');

    const granted = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/01004/responses`,
      headers: { ...auth(f.manager.token), 'idempotency-key': `du-consent-01004-${crypto.randomUUID()}` },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: scene.currentNode.revision,
        response: {
          decision: 'GRANTED',
          confirmationStatementHash: 'a'.repeat(64),
        },
      },
    });
    expect(granted.statusCode, granted.body).toBe(200);
    scene = granted.json();
    expect(scene.currentNode?.nodeCode).toBe('01000');

    const current = await admin.query(
      `SELECT id, version
         FROM consent_records
        WHERE family_id=$1 AND case_id=$2
          AND purpose='DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT'
          AND decision='GRANTED'
        ORDER BY version DESC LIMIT 1`,
      [f.familyId, f.caseId]
    );
    expect(current.rows).toHaveLength(1);

    const runtimePool = new pg.Pool({
      connectionString: process.env['DATABASE_URL'],
      max: 1,
    });
    try {
      await withRlsTransaction(
        runtimePool,
        {
          familyId: f.familyId,
          accountId: f.manager.accountId,
          personId: f.manager.personId,
          purpose: 'DIGITAL_USE_ASSESSMENT',
        },
        (tx) =>
          recordPurposeScopedConsentDecision(
            tx,
            {
              familyId: f.familyId,
              caseId: f.caseId,
              actor: {
                accountId: f.manager.accountId,
                personId: f.manager.personId,
              },
              purpose: DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT,
              decision: 'REVOKED',
              expectedVersion: current.rows[0].version,
              disclosure: {
                reference: CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE.reference,
                version: CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE.version,
                hash: CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE.hash,
              },
              confirmationStatementHash: 'b'.repeat(64),
              sceneAuthorization: { nodeCode: '01004', verified: true },
              evidence: {
                clientIp: '203.0.113.42',
                userAgent: 'slice12-hardening/1.0',
                pepper: process.env['EVIDENCE_HASH_PEPPER'] ?? 'test-evidence-hash-pepper-fixture',
              },
            },
            APPROVED_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE_AUTHORITY
          )
      );
    } finally {
      await runtimePool.end();
    }

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/01000/responses`,
      headers: { ...auth(f.manager.token), 'idempotency-key': `du-consent-01000-${crypto.randomUUID()}` },
      payload: {
        targetPersonId: f.targetPersonId,
        expectedCaseVersion: scene.caseVersion,
        expectedNodeRevision: scene.currentNode.revision,
        response: { category: 'EMOTION' },
      },
    });
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().code).toBe('SUPPLEMENTAL_ASSESSMENT_CONSENT_REQUIRED');

    const artifacts = await admin.query(
      `SELECT count(*)::int AS n
         FROM scene_artifacts
        WHERE case_id=$1 AND artifact_type='SUPPLEMENTAL_ASSESSMENT_BOUNDARY'`,
      [f.caseId]
    );
    expect(artifacts.rows[0].n).toBe(0);
  });

  it('fault point 6/8: rolls back during authoritative Problem Formulation handoff', async () => {
    const f = await fixture('fault-formulation');

    const first = await respondA1001(
      f,
      `du-fault-pf-a1001-${crypto.randomUUID()}`,
      a1001(true)
    );
    expect(first.statusCode, first.body).toBe(200);
    let scene = first.json();
    expect(scene.currentNode?.nodeCode).toBe('01002');

    const second = await respondSceneNode(
      f,
      '01002',
      scene.currentNode.revision,
      { state: 'KNOWN', selections: ['A'] },
      `du-fault-pf-01002-${crypto.randomUUID()}`,
      scene.caseVersion
    );
    expect(second.statusCode, second.body).toBe(200);
    scene = second.json();
    expect(scene.currentNode?.nodeCode).toBe('01003');

    const cleanup = await installFaultTrigger({
      table: 'problem_formulations',
      timing: 'BEFORE',
      event: 'INSERT',
      condition: `NEW.case_id='${f.caseId}'::uuid`,
      label: 'formulation',
    });
    try {
      const failed = await respondSceneNode(
        f,
        '01003',
        scene.currentNode.revision,
        { state: 'KNOWN', selection: 'A' },
        `du-fault-pf-01003-${crypto.randomUUID()}`,
        scene.caseVersion
      );
      expect(failed.statusCode).toBe(500);

      const kase = await admin.query(
        `SELECT phase FROM cases WHERE id=$1`,
        [f.caseId]
      );
      expect(kase.rows[0].phase).toBe('ASSESSMENT');

      const pf = await admin.query(
        `SELECT count(*)::int AS n FROM problem_formulations WHERE case_id=$1`,
        [f.caseId]
      );
      expect(pf.rows[0].n).toBe(0);

      const evidence = await admin.query(
        `SELECT count(*)::int AS n FROM assertions
          WHERE case_id=$1 AND content LIKE 'DUA:v1:01003.%'`,
        [f.caseId]
      );
      expect(evidence.rows[0].n).toBe(0);
      await expectNodeUnchanged(f, '01003');
    } finally {
      await cleanup();
    }
  });

  it('fault point 7/8: rolls back after audit/event and before idempotency completion', async () => {
    const f = await fixture('fault-idem-before');
    const cleanup = await installFaultTrigger({
      table: 'idempotency_keys',
      timing: 'BEFORE',
      event: 'INSERT',
      condition: `NEW.actor_account_id='${f.manager.accountId}'::uuid AND NEW.command_type='DIGITAL_USE_NODE_RESPONSE' AND NEW.response_status IS NOT NULL`,
      label: 'idem_before',
    });
    try {
      const failed = await respondA1001(
        f,
        `du-fault-idem-before-${crypto.randomUUID()}`
      );
      expect(failed.statusCode).toBe(500);

      const audit = await admin.query(
        `SELECT
           (SELECT count(*)::int FROM case_events
             WHERE case_id=$1 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED') AS events,
           (SELECT count(*)::int FROM business_audit_events
             WHERE resource_type='CASE' AND resource_id::text=$1::text
               AND event_type='DIGITAL_USE_NODE_COMPLETED') AS audits`,
        [f.caseId]
      );
      expect(audit.rows[0]).toEqual({ events: 0, audits: 0 });
      const evidence = await admin.query(
        `SELECT count(*)::int AS n FROM assertions
          WHERE case_id=$1 AND content LIKE 'DUA:v1:a1001.%'`,
        [f.caseId]
      );
      expect(evidence.rows[0].n).toBe(0);
      await expectNodeUnchanged(f, 'A1001', f.nodeRevision);
      await expectNoNodeResponseIdempotency(f);
    } finally {
      await cleanup();
    }
  });

  it('fault point 8/8: rolls back when idempotency completion fails after row insertion', async () => {
    const f = await fixture('fault-idem-after');
    const cleanup = await installFaultTrigger({
      table: 'idempotency_keys',
      timing: 'AFTER',
      event: 'INSERT',
      condition: `NEW.actor_account_id='${f.manager.accountId}'::uuid AND NEW.command_type='DIGITAL_USE_NODE_RESPONSE' AND NEW.response_status IS NOT NULL`,
      label: 'idem_after',
    });
    try {
      const failed = await respondA1001(
        f,
        `du-fault-idem-after-${crypto.randomUUID()}`
      );
      expect(failed.statusCode).toBe(500);

      const audit = await admin.query(
        `SELECT
           (SELECT count(*)::int FROM case_events
             WHERE case_id=$1 AND event_type='CASE_DIGITAL_USE_NODE_COMPLETED') AS events,
           (SELECT count(*)::int FROM business_audit_events
             WHERE resource_type='CASE' AND resource_id::text=$1::text
               AND event_type='DIGITAL_USE_NODE_COMPLETED') AS audits`,
        [f.caseId]
      );
      expect(audit.rows[0]).toEqual({ events: 0, audits: 0 });
      await expectNodeUnchanged(f, 'A1001', f.nodeRevision);
      await expectNoNodeResponseIdempotency(f);
    } finally {
      await cleanup();
    }
  });

  it('rejects client route/package authority fields before business execution', async () => {
    const f = await fixture('authority');
    const attacked = await respondA1001(
      f,
      `du-authority-${crypto.randomUUID()}`,
      a1001(false),
      {
        nextNode: 'A3000',
        familyId: '00000000-0000-7000-8000-000000000999',
        scenePackageVersion: 'client-v99',
        subjectPersonId: '00000000-0000-7000-8000-000000000998',
        visibility: 'PUBLIC',
        purpose: 'GUARDIAN_CONSENT',
      }
    );
    expect(attacked.statusCode).toBe(422);

    const node = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A1001`,
      headers: auth(f.manager.token),
    });
    expect(node.statusCode).toBe(200);
    expect(node.json().node.status).toBe('AVAILABLE');
    expect(node.json().node.revision).toBe(f.nodeRevision);
  });

  it('Slice 14 A4001 records wrong-answer attempts, explains them, and only routes on all-correct retry', async () => {
    const f = await fixture('s14-quiz');
    await forceSceneNode(f, 'A4001');

    const wrong = await respondSceneNode(
      f,
      'A4001',
      1,
      {
        contentVersion: 'phone-use-contract-v1',
        answers: [true, true, true, true, true],
      },
      `s14-quiz-wrong-${crypto.randomUUID()}`
    );
    expect(wrong.statusCode, wrong.body).toBe(200);
    expect(wrong.json().currentNode?.nodeCode).toBe('A4001');

    const wrongArtifacts = await admin.query<{
      revision: number;
      all_correct: string;
      results: unknown;
    }>(
      `SELECT revision, data->>'allCorrect' AS all_correct, data->'results' AS results
         FROM scene_artifacts
        WHERE case_id=$1 AND artifact_type='PHONE_USE_CONTRACT_QUIZ_ATTEMPT'
        ORDER BY revision`,
      [f.caseId]
    );
    expect(wrongArtifacts.rows).toHaveLength(1);
    expect(wrongArtifacts.rows[0]!.all_correct).toBe('false');
    expect(wrongArtifacts.rows[0]!.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ correct: false, explanation: expect.any(String) }),
      ])
    );

    const correct = await respondSceneNode(
      f,
      'A4001',
      wrong.json().currentNode.revision,
      {
        contentVersion: 'phone-use-contract-v1',
        answers: [true, false, false, false, false],
      },
      `s14-quiz-correct-${crypto.randomUUID()}`
    );
    expect(correct.statusCode, correct.body).toBe(200);
    expect(correct.json().currentNode?.nodeCode).toBe('A4002');

    const attempts = await admin.query(
      `SELECT revision, data->>'allCorrect' AS all_correct,
              data->>'actorPersonId' AS actor_person_id,
              data->>'actorAccountId' AS actor_account_id
         FROM scene_artifacts
        WHERE case_id=$1 AND artifact_type='PHONE_USE_CONTRACT_QUIZ_ATTEMPT'
        ORDER BY revision`,
      [f.caseId]
    );
    expect(attempts.rows.map((row) => row.all_correct)).toEqual(['false','true']);
    expect(attempts.rows[1]).toMatchObject({
      actor_person_id: f.manager.personId,
      actor_account_id: f.manager.accountId,
    });

    const acknowledged = await respondSceneNode(
      f,
      'A4002',
      correct.json().currentNode.revision,
      { contentVersion: 'phone-use-contract-v1', action: 'ACKNOWLEDGE_TEMPLATE' },
      `s14-template-${crypto.randomUUID()}`,
      correct.json().caseVersion
    );
    expect(acknowledged.statusCode, acknowledged.body).toBe(200);
    expect(acknowledged.json().currentNode?.nodeCode).toBe('A4003');

    const template = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/template`,
      headers: auth(f.manager.token),
    });
    expect(template.statusCode, template.body).toBe(200);
    expect(template.json().meta).toMatchObject({
      contentVersion: 'phone-use-contract-v1',
      sourceBlob: '97a8db200013746faff64230ab7cbf5f15b41615',
      approved: true,
    });

    const examples = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/digital-use/contract/examples`,
      headers: auth(f.manager.token),
    });
    expect(examples.statusCode, examples.body).toBe(409);
    expect(examples.json()).toMatchObject({
      code: 'PHONE_USE_CONTRACT_CONTENT_STALE',
    });
  });

  it('D42 serves explicitly selected examples and FAQ versions independently of the template over TCP', async () => {
    const reviewer = await loginWithLabel(app, 'd42-selection-reviewer');
    const { rows: [assignment] } = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments (
         account_id,person_id,capability,scope_type,granted_by_account_id,granted_at,valid_from
       ) VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,'2024-12-01','2024-12-01') RETURNING id`,
      [reviewer.accountId, reviewer.personId]
    );
    const examples = syntheticD42Asset('EXAMPLES', 'synthetic-example-release-v2');
    const faq = syntheticD42Asset('FAQ', 'synthetic-faq-release-v3');
    const selected = [examples, faq];
    const assets = [...selected, ...historicalD42Assets];
    const source = syntheticD42ContentSource(assets);
    const state = syntheticD42ContentSource(selected);
    type Asset = 'EXAMPLES' | 'FAQ';
    type Fault = (reference: typeof examples.reference) => unknown;
    let selectionFault: Partial<Record<Asset, Fault>> = {};
    let loadFault: Partial<Record<Asset, Fault>> = {};
    let proofFault: Partial<Record<Asset, (proof: Record<string, unknown>) => unknown>> = {};
    let selectionReads = 0;
    let changeOnFinalSelection: (() => void) | undefined;
    let changeOnReleaseSelection: (() => void) | undefined;
    let changeAfterFinalSelection: { stage: 'load' | 'proof'; run: () => void } | undefined;
    let beforeFirstProof: (() => Promise<void>) | undefined;
    function publicationFor(binding: Omit<typeof examples.reference, 'templateVersion'>) {
      if (!assets.some(({ reference: { templateVersion: _templateVersion, ...known } }) =>
        hashPayload(known) === hashPayload(binding))) return null;
      const proof = {
        ...binding,
        packageId: 'fixture-d42-release',
        approvalProofRef: 'fixture-proof:d42-release',
        reviewer: {
          accountId: reviewer.accountId,
          personId: reviewer.personId,
          assignmentId: assignment!.id,
          qualificationRef: 'fixture-qualification:d42',
          qualificationStatus: 'VALID',
          qualificationScope: { asset: binding.asset, scenePackageVersion: binding.scenePackageVersion },
          qualificationValidFrom: '2024-12-01T00:00:00.000Z',
          qualificationValidTo: null,
        },
        reviewStatus: 'APPROVED',
        publicationStatus: 'PUBLISHED',
        lifecycleStatus: 'CURRENT',
        reviewedAt: '2025-01-01T00:00:00.000Z',
        publishedAt: '2025-01-02T00:00:00.000Z',
        effectiveFrom: '2025-01-02T00:00:00.000Z',
        effectiveTo: null,
      };
      const fault = proofFault[binding.asset];
      return fault ? fault(proof) : proof;
    }
    const provider = {
      async resolveCurrentAssetReferences(scope: { asset: Asset }) {
        ++selectionReads;
        if (selectionReads === 2) changeOnFinalSelection?.();
        const [current] = await state.resolveCurrentAssetReferences(scope);
        const fault = selectionFault[scope.asset];
        return fault ? fault(current!) : [current];
      },
      async loadAssets(reference: typeof examples.reference) {
        const fault = loadFault[reference.asset];
        const loaded = await (fault ? fault(reference) : source.loadAssets(reference));
        if (selectionReads === 2 && changeAfterFinalSelection?.stage === 'load') changeAfterFinalSelection.run();
        return loaded;
      },
      async resolveCurrentPublication(binding: Omit<typeof examples.reference, 'templateVersion'>) {
        if (selectionReads === 1) await beforeFirstProof?.();
        return publicationFor(binding);
      },
      async resolveCurrentAssetRelease(scope: { asset: Asset }) {
        ++selectionReads;
        changeOnReleaseSelection?.();
        if (changeAfterFinalSelection?.stage === 'proof') changeAfterFinalSelection.run();
        const current = selected.find(({ reference }) => reference.asset === scope.asset)!.reference;
        const fault = selectionFault[scope.asset];
        const references = fault ? fault(current) : [current];
        if (!Array.isArray(references) || references.length !== 1) return { references, publication: null };
        const { templateVersion: _templateVersion, ...binding } = references[0];
        return { references, publication: publicationFor(binding) };
      },
    };
    const contentApp = await buildApp({ phoneUseContract: { staticProfessionalContent: provider } });
    const origin = await contentApp.listen({ host: '127.0.0.1', port: 0 });
    try {
      const prepared = await preparePhoneContractCase('d42-explicit-version-http');
      const { f } = prepared;
      await forceSceneNode(f, 'A4001');
      const quiz = await respondSceneNode(f, 'A4001', 1, {
        contentVersion: 'phone-use-contract-v1',
        answers: [true, false, false, false, false],
      }, `d42-quiz-${crypto.randomUUID()}`);
      expect(quiz.statusCode, quiz.body).toBe(200);
      const draft = await app.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
        headers: commandHeaders(f.manager.token),
        payload: prepared.draftPayload([]),
      });
      expect(draft.statusCode, draft.body).toBe(201);
      for (const party of [f.manager, prepared.child]) {
        const confirmation = await app.inject({
          method: 'POST',
          url: `/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
          headers: commandHeaders(party.token),
          payload: { expectedCaseVersion: f.caseVersion, expectedDraftRevision: 1 },
        });
        expect(confirmation.statusCode, confirmation.body).toBe(200);
      }
      async function snapshot() {
        return (await admin.query(`SELECT
          (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM digital_use_contract_versions c WHERE c.case_id=$1) AS contracts,
          (SELECT jsonb_agg(to_jsonb(n) ORDER BY n.node_code) FROM scene_node_states n WHERE n.case_id=$1) AS nodes,
          (SELECT count(*)::int FROM case_events WHERE case_id=$1) AS events,
          (SELECT count(*)::int FROM business_audit_events WHERE family_id=$2) AS audits,
          (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$3) AS receipts`,
          [f.caseId, f.familyId, f.manager.accountId])).rows[0];
      }
      const before = await snapshot();
      const active = before.contracts.find((contract: { status: string }) => contract.status === 'ACTIVE');
      expect(active.source_template_version).toBe('phone-use-contract-v1');
      const url = (path: string) => `${origin}/api/v1/cases/${f.caseId}/digital-use/contract/${path}`;
      async function read(path: string, headers: Record<string, string> = auth(f.manager.token)) {
        const response = await fetch(url(path), { headers });
        return { status: response.status, body: await response.json() };
      }
      async function expectAsset(current: typeof examples) {
        const asset = current.reference.asset;
        const result = await read(asset.toLowerCase());
        expect(result.status, JSON.stringify(result.status === 200 ? undefined : result.body)).toBe(200);
        expect(result.body.meta).toEqual({
          contentVersion: current.reference.contentVersion,
          sourceBlob: current.reference.sourceBlob,
          approved: true,
        });
        const emitted = asset === 'EXAMPLES'
          ? result.body.examples
          : { topics: result.body.topics, sourceText: result.body.sourceText };
        expect(emitted).toEqual(current.payload);
        expect(hashPayload(emitted)).toBe(current.reference.contentHash);
        if (asset === 'FAQ') expect(result.body.contract).toEqual({ id: active.id, version: 1, status: 'ACTIVE' });
      }
      async function expectStale(asset: Asset) {
        expect(await read(asset.toLowerCase())).toEqual({
          status: 409,
          body: { code: 'PHONE_USE_CONTRACT_CONTENT_STALE', message: 'Professional Content authority unavailable' },
        });
      }

      expect((await read('template')).body.meta.contentVersion).toBe('phone-use-contract-v1');
      expect((await read('examples', {})).status).toBe(401);
      expect(selectionReads).toBe(0);
      await expectAsset(examples);
      await expectAsset(faq);
      for (const [current, other, old] of [
        [examples, faq, historicalD42Assets[0]!],
        [faq, examples, historicalD42Assets[1]!],
      ]) {
        const asset = current.reference.asset;
        selectionFault[asset] = () => [old.reference];
        await expectAsset(old);
        for (const fail of [
          () => [],
          (ref: typeof examples.reference) => [ref, old.reference],
          (ref: typeof examples.reference) => [{ ...ref, asset: other.reference.asset }],
          (ref: typeof examples.reference) => [{ ...ref, scenePackageVersion: 'v2' }],
          (ref: typeof examples.reference) => [{ ...ref, templateVersion: 'other-template' }],
          (ref: typeof examples.reference) => [{ ...ref, contentVersion: 'not-loaded' }],
          (ref: typeof examples.reference) => [{ ...ref, sourceBlob: 'f'.repeat(40) }],
          (ref: typeof examples.reference) => [{ ...ref, contentHash: 'f'.repeat(64) }],
        ]) {
          selectionFault[asset] = fail;
          await expectStale(asset);
        }
        await expectAsset(other);
        selectionFault = {};
        for (const fail of [
          () => [],
          (ref: typeof examples.reference) => [
            { ...ref, payload: current.payload }, { ...ref, payload: current.payload },
          ],
          (ref: typeof examples.reference) => [{ ...ref, payload: old.payload }],
        ]) {
          loadFault[asset] = fail;
          await expectStale(asset);
        }
        loadFault = {};
        for (const invalid of [
          { contentHash: '0'.repeat(64) },
          { reviewStatus: 'REJECTED' },
          { publicationStatus: 'DRAFT' },
          { lifecycleStatus: 'RETIRED' },
          { effectiveTo: '2025-02-01T00:00:00.000Z' },
          { reviewer: undefined },
        ]) {
          proofFault[asset] = (proof) => ({ ...proof, ...invalid });
          await expectStale(asset);
        }
        proofFault = {};
        for (const change of [
          () => { selectionFault[asset] = () => []; },
          () => { selectionFault[asset] = ref => [ref, old.reference]; },
          () => { selectionFault[asset] = () => [old.reference]; },
          () => { loadFault[asset] = ref => [{ ...ref, payload: old.payload }]; },
          () => { proofFault[asset] = () => null; },
          () => { proofFault[asset] = proof => ({ ...proof, approvalProofRef: 'different-current-proof' }); },
        ]) {
          selectionReads = 0;
          changeOnFinalSelection = change;
          await expectStale(asset);
          changeOnFinalSelection = undefined;
          selectionFault = {};
          loadFault = {};
          proofFault = {};
          expect(selectionReads).toBeGreaterThanOrEqual(2);
          expect(selectionReads).toBeLessThanOrEqual(3);
          await expectAsset(current);
        }
        selectionReads = 0;
        changeOnReleaseSelection = () => { proofFault[asset] = () => null; };
        await expectStale(asset);
        expect(selectionReads).toBe(3);
        changeOnReleaseSelection = undefined;
        proofFault = {};
        await expectAsset(current);

        for (const stage of ['load', 'proof'] as const) {
          for (const selection of [[], [current.reference, old.reference], [old.reference]]) {
            selectionReads = 0;
            changeAfterFinalSelection = {
              stage,
              run: () => { selectionFault[asset] = () => selection; },
            };
            await expectStale(asset);
            changeAfterFinalSelection = undefined;
            expect(selectionReads).toBe(3);
            if (selection.length === 1) await expectAsset(old);
            else await expectStale(asset);
            await expectAsset(other);
            selectionFault = {};
            await expectAsset(current);
          }
        }
      }
      expect(await snapshot()).toEqual(before);

      selectionReads = 0;
      let switched: Awaited<ReturnType<typeof snapshot>>;
      beforeFirstProof = async () => {
        const successor = await app.inject({
          method: 'POST',
          url: `/api/v1/cases/${f.caseId}/digital-use/contract/1/revise`,
          headers: commandHeaders(f.manager.token),
          payload: {
            expectedCaseVersion: f.caseVersion, expectedActiveDraftRevision: 1,
            updateTrigger: 'NEW_PROBLEM', updateReason: 'Synthetic contract successor',
          },
        });
        expect(successor.statusCode, successor.body).toBe(201);
        for (const party of [f.manager, prepared.child]) {
          const confirmed = await app.inject({
            method: 'POST',
            url: `/api/v1/cases/${f.caseId}/digital-use/contract/2/confirm`,
            headers: commandHeaders(party.token),
            payload: { expectedCaseVersion: f.caseVersion, expectedDraftRevision: 1 },
          });
          expect(confirmed.statusCode, confirmed.body).toBe(200);
        }
        switched = await snapshot();
      };
      const staleContract = await read('faq');
      expect(staleContract.status).toBe(409);
      expect(staleContract.body).toMatchObject({ code: 'PHONE_USE_CONTRACT_STALE_REVISION' });
      expect(Object.hasOwn(staleContract.body, 'sourceText')).toBe(false);
      expect(selectionReads).toBe(1);
      beforeFirstProof = undefined;
      const successorFaq = await read('faq');
      expect(successorFaq.status).toBe(200);
      expect(successorFaq.body.contract).toEqual({
        id: switched.contracts.find((contract: { status: string }) => contract.status === 'ACTIVE').id,
        version: 2,
        status: 'ACTIVE',
      });
      expect(await snapshot()).toEqual(switched);
    } finally {
      await contentApp.close();
    }
  }, 30_000);

  it('rejects a versioned approval flag without verified professional authority for A4002 examples', async () => {
    const contentApp = await buildApp({
      phoneUseContract: {
        staticProfessionalContent: {
          status: 'APPROVED_PUBLISHED',
          version: 'phone-use-contract-v1',
          authorityRef: 'fictional-professional-approval',
        } as unknown as PhoneUseStaticProfessionalContentAuthority,
      },
    });
    await contentApp.ready();
    try {
      const f = await fixture('s14-examples-unverified-approval', contentApp);
      await forceSceneNode(f, 'A4002');
      const response = await contentApp.inject({
        method: 'GET',
        url: `/api/v1/cases/${f.caseId}/digital-use/contract/examples`,
        headers: auth(f.manager.token),
      });
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json()).toMatchObject({ code: 'PHONE_USE_CONTRACT_CONTENT_STALE' });
    } finally {
      await contentApp.close();
    }
  });

  it('binds A4002 example publication to exact loaded content and a current real reviewer assignment', async () => {
    const reviewer = await loginWithLabel(app, 's14-static-content-reviewer');
    const assignment = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments (
         account_id,person_id,capability,scope_type,granted_by_account_id,granted_at,valid_from
       ) VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,'2024-12-01','2024-12-01') RETURNING id`,
      [reviewer.accountId, reviewer.personId]
    );
    let substitute = (proof: Record<string, unknown>) => proof;
    let beforeProof: (() => Promise<void>) | undefined;
    const provider = withFixedD42ReleaseSelection({
      ...syntheticD42ContentSource(),
      async resolveCurrentPublication(binding) {
        await beforeProof?.();
        return substitute({
          ...binding,
          packageId: 'fixture-approved-phone-use-examples',
          approvalProofRef: 'fixture-proof:phone-use-examples',
          reviewer: {
            accountId: reviewer.accountId,
            personId: reviewer.personId,
            assignmentId: assignment.rows[0]!.id,
            qualificationRef: 'fixture-qualification:phone-use-content',
            qualificationStatus: 'VALID',
          },
          reviewStatus: 'APPROVED',
          publicationStatus: 'PUBLISHED',
          lifecycleStatus: 'CURRENT',
          reviewedAt: '2025-01-01T00:00:00.000Z',
          publishedAt: '2025-01-02T00:00:00.000Z',
          effectiveFrom: '2025-01-02T00:00:00.000Z',
          effectiveTo: null,
        });
      },
    });
    const contentApp = await buildApp({ phoneUseContract: { staticProfessionalContent: provider } });
    await contentApp.ready();
    try {
      const f = await fixture('s14-examples-current-reviewer', contentApp);
      await forceSceneNode(f, 'A4002');
      const readExamples = () => contentApp.inject({
        method: 'GET',
        url: `/api/v1/cases/${f.caseId}/digital-use/contract/examples`,
        headers: auth(f.manager.token),
      });
      const unscoped = await readExamples();
      expect(unscoped.statusCode, unscoped.body).toBe(409);
      expect(unscoped.json().code).toBe('PHONE_USE_CONTRACT_CONTENT_STALE');

      const qualified = (proof: Record<string, unknown>) => ({
        ...proof,
        reviewer: {
          ...proof.reviewer as object,
          qualificationScope: { asset: 'EXAMPLES', scenePackageVersion: 'v1' },
          qualificationValidFrom: '2024-11-01T00:00:00.000Z',
          qualificationValidTo: null,
        },
      });
      substitute = qualified;
      const approved = await readExamples();
      expect(approved.statusCode, approved.body).toBe(200);
      expect(approved.json().examples).toHaveLength(4);

      for (const wrongBinding of [
        { asset: 'FAQ' },
        { contentVersion: 'another-content-version' },
        { contentHash: '0'.repeat(64) },
        { effectiveTo: '2025-02-01T00:00:00.000Z' },
        { reviewedAt: '2024-11-29T00:00:00.000Z' },
      ]) {
        substitute = (proof) => ({ ...qualified(proof), ...wrongBinding });
        expect((await readExamples()).json().code).toBe('PHONE_USE_CONTRACT_CONTENT_STALE');
      }

      for (const wrongQualification of [
        { qualificationScope: undefined },
        { qualificationScope: { asset: 'FAQ', scenePackageVersion: 'v1' } },
        { qualificationScope: { asset: 'EXAMPLES', scenePackageVersion: 'historical' } },
        { qualificationValidFrom: '2025-01-01T00:00:01.000Z' },
        { qualificationValidTo: '2025-02-01T00:00:00.000Z' },
      ]) {
        substitute = (proof) => {
          const valid = qualified(proof);
          return { ...valid, reviewer: { ...valid.reviewer, ...wrongQualification } };
        };
        expect((await readExamples()).json().code).toBe('PHONE_USE_CONTRACT_CONTENT_STALE');
      }

      substitute = qualified;
      const held = await fixture('s14-examples-safety-during-approval', contentApp);
      await forceSceneNode(held, 'A4002');
      beforeProof = async () => {
        await admin.query("UPDATE cases SET status = 'SAFETY_HOLD' WHERE id = $1", [held.caseId]);
      };
      const deniedAfterHold = await contentApp.inject({
        method: 'GET',
        url: `/api/v1/cases/${held.caseId}/digital-use/contract/examples`,
        headers: auth(held.manager.token),
      });
      expect(deniedAfterHold.statusCode).toBe(409);
      expect(deniedAfterHold.json().code).toBe('SAFETY_HOLD_BLOCKED');

      beforeProof = undefined;
      await admin.query(
        'UPDATE staff_assignments SET revoked_at=clock_timestamp(),revoked_by_account_id=$2 WHERE id=$1',
        [assignment.rows[0]!.id, reviewer.accountId]
      );
      expect((await readExamples()).json().code).toBe('PHONE_USE_CONTRACT_CONTENT_STALE');
    } finally {
      await contentApp.close();
    }
  });

  it.each([
    ['examples', 'revocation'],
    ['examples', 'expiration'],
    ['examples', 'publication withdrawal'],
    ['examples', 'publication timeout'],
    ['faq', 'revocation'],
    ['faq', 'expiration'],
    ['faq', 'publication withdrawal'],
    ['faq', 'publication timeout'],
  ] as const)('D42 %s rejects %s during the final Case authority check', async (asset, invalidation) => {
    const reviewer = await loginWithLabel(app, `d42-${asset}-${invalidation}`);
    const { rows: [assignment] } = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments (
         account_id,person_id,capability,scope_type,granted_by_account_id,granted_at,valid_from
       ) VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,'2024-12-01','2024-12-01') RETURNING id`,
      [reviewer.accountId, reviewer.personId]
    );
    let expiresAt: string | null = null;
    let makeProofExpire = false;
    let publicationWithdrawn = false;
    let publicationStalled = false;
    let finishStalledPublication = () => {};
    let stalledSignal: AbortSignal | undefined;
    const contentApp = await buildApp({
      phoneUseContract: {
        staticProfessionalContent: withFixedD42ReleaseSelection({
          ...syntheticD42ContentSource(),
          async resolveCurrentPublication(binding, signal) {
            if (publicationWithdrawn) return null;
            if (publicationStalled) {
              stalledSignal = signal;
              await new Promise<void>((resolve) => { finishStalledPublication = resolve; });
            }
            if (makeProofExpire) expiresAt ??= new Date(Date.now() + 800).toISOString();
            return {
              ...binding,
              packageId: 'fixture-approved-phone-use-content',
              approvalProofRef: 'fixture-proof:phone-use-content',
              reviewer: {
                accountId: reviewer.accountId,
                personId: reviewer.personId,
                assignmentId: assignment!.id,
                qualificationRef: 'fixture-qualification:phone-use-content',
                qualificationStatus: 'VALID',
                qualificationScope: { asset: binding.asset, scenePackageVersion: binding.scenePackageVersion },
                qualificationValidFrom: '2024-12-01T00:00:00.000Z',
                qualificationValidTo: asset === 'faq' ? expiresAt : null,
              },
              reviewStatus: 'APPROVED',
              publicationStatus: 'PUBLISHED',
              lifecycleStatus: 'CURRENT',
              reviewedAt: '2025-01-01T00:00:00.000Z',
              publishedAt: '2025-01-02T00:00:00.000Z',
              effectiveFrom: '2025-01-02T00:00:00.000Z',
              effectiveTo: asset === 'examples' ? expiresAt : null,
            };
          },
        }),
      },
    });
    await contentApp.ready();
    try {
      const label = `d42-${asset}-${invalidation}`;
      let f: Fixture;
      if (asset === 'examples') {
        f = await fixture(label, contentApp);
        await forceSceneNode(f, 'A4002');
      } else {
        const prepared = await preparePhoneContractCase(label);
        f = prepared.f;
        const source = await insertTimelineArtifact(f, 1);
        const draft = await app.inject({
          method: 'POST',
          url: `/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
          headers: commandHeaders(f.manager.token, `${label}-draft`),
          payload: prepared.draftPayload([{ type: 'SCENE_ARTIFACT', id: source.id }]),
        });
        expect(draft.statusCode, draft.body).toBe(201);
        for (const participant of [f.manager, prepared.child]) {
          const confirmed = await app.inject({
            method: 'POST',
            url: `/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
            headers: commandHeaders(participant.token, `${label}-confirm-${participant.personId}`),
            payload: { expectedCaseVersion: f.caseVersion, expectedDraftRevision: 1 },
          });
          expect(confirmed.statusCode, confirmed.body).toBe(200);
        }
      }
      const readAsset = () => contentApp.inject({
        method: 'GET',
        url: `/api/v1/cases/${f.caseId}/digital-use/contract/${asset}`,
        headers: auth(f.manager.token),
      });
      expect((await readAsset()).statusCode).toBe(200);

      const authorize = familyAuthorization.requireFamilyAction;
      let reads = 0;
      makeProofExpire = invalidation === 'expiration';
      const gate = vi.spyOn(familyAuthorization, 'requireFamilyAction').mockImplementation(async (tx, input) => {
        const result = await authorize(tx, input);
        if (input.caseId === f.caseId && input.action === 'CASE_READ_ASSESSMENT_SCENE' && ++reads === 2) {
          if (invalidation === 'revocation') {
            await admin.query(
              'UPDATE staff_assignments SET revoked_at=clock_timestamp(),revoked_by_account_id=$2 WHERE id=$1',
              [assignment!.id, reviewer.accountId]
            );
          } else if (invalidation === 'publication withdrawal') {
            publicationWithdrawn = true;
          } else if (invalidation === 'publication timeout') {
            publicationStalled = true;
          } else {
            await admin.query(
              'SELECT pg_sleep(greatest(extract(epoch FROM $1::timestamptz - clock_timestamp()), 0) + 0.03)',
              [expiresAt]
            );
          }
        }
        return result;
      });
      try {
        const request = readAsset();
        const denied = invalidation === 'publication timeout'
          ? await Promise.race([
            request,
            new Promise<never>((_, reject) => {
              AbortSignal.timeout(2_500).addEventListener('abort', () => {
                reject(new Error('Publication refresh held the release transaction past the test deadline'));
              }, { once: true });
            }),
          ])
          : await request;
        expect(reads).toBe(2);
        expect(denied.statusCode).toBe(409);
        expect(denied.json().code).toBe('PHONE_USE_CONTRACT_CONTENT_STALE');
      } finally {
        gate.mockRestore();
        publicationStalled = false;
        finishStalledPublication();
      }
      if (invalidation === 'publication timeout') {
        expect(stalledSignal?.aborted).toBe(true);
        const recovered = await readAsset();
        expect(recovered.statusCode, recovered.body).toBe(200);
      }
    } finally {
      await contentApp.close();
    }
  });

  it('blocks A4003 when the current policy requires unsupported continuous usage reminders', async () => {
    const f = await fixture('s14-roleplay-required-usage-reminders');
    await forceSceneNode(f, 'A4003');
    const policy = await admin.connect();
    async function setApplicability(required: boolean) {
      await policy.query('BEGIN');
      await policy.query("SET LOCAL session_replication_role = 'replica'");
      await policy.query(
        `UPDATE compliance_feature_policies
            SET anthropomorphic_applicability=$1,
                ai_disclosure_rule=$2, usage_reminder_rule=$2
          WHERE feature_code='DIGITAL_USE_ROLEPLAY_A4003'
            AND feature_contract_revision='v1' AND policy_version=1`,
        [required ? 'REQUIRED' : 'NOT_APPLICABLE', required ? 'REQUIRED' : 'BASELINE']
      );
      await policy.query('COMMIT');
    }
    const create = (key: string) => app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
      headers: { ...auth(f.manager.token), 'idempotency-key': key },
      payload: {
        expectedCaseVersion: f.caseVersion,
        professionalContentVersion: 'requested-professional-roleplay-v1',
      },
    });
    try {
      const replayKey = 's14-roleplay-not-applicable-before-policy-change';
      const notApplicable = await create(replayKey);
      expect(notApplicable.json()).toMatchObject({
        kind: 'HOLD', reasonCode: 'PROFESSIONAL_CONTENT_UNAVAILABLE',
      });

      await setApplicability(true);
      for (const key of ['s14-required-usage-reminders', replayKey]) {
        const response = await create(key);
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toMatchObject({ code: 'COMPLIANCE_BLOCKED' });
      }
      const state = await admin.query(
        `SELECT
           (SELECT status::text FROM scene_node_states WHERE case_id=$1 AND node_code='A4003') AS a4003,
           (SELECT count(*)::int FROM scene_node_states WHERE case_id=$1 AND node_code='A4004') AS a4004,
           (SELECT count(*)::int FROM roleplay_sessions WHERE case_id=$1) AS sessions`,
        [f.caseId]
      );
      expect(state.rows[0]).toEqual({ a4003: 'IN_PROGRESS', a4004: 0, sessions: 0 });
    } finally {
      await setApplicability(false);
      policy.release();
    }
  });

  it('A4003 fails closed as recoverable HOLD when Professional Content authority is unassigned', async () => {
    const f = await fixture('s14-roleplay-professional-unassigned');
    await forceSceneNode(f, 'A4003');

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
      headers: commandHeaders(f.manager.token, 's14-roleplay-professional-unassigned'),
      payload: {
        expectedCaseVersion: f.caseVersion,
        professionalContentVersion: 'requested-professional-roleplay-v1',
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      kind: 'HOLD',
      nodeCode: 'A4003',
      status: 'IN_PROGRESS',
      reasonCode: 'PROFESSIONAL_CONTENT_UNAVAILABLE',
    });

    const rows = await admin.query(
      `SELECT count(*)::int AS n FROM roleplay_sessions WHERE case_id=$1`,
      [f.caseId]
    );
    expect(rows.rows[0].n).toBe(0);
    const scene = await admin.query(
      `SELECT status::text AS status,branch_reason_codes
         FROM scene_node_states WHERE case_id=$1 AND node_code='A4003'`,
      [f.caseId]
    );
    expect(scene.rows[0]).toMatchObject({
      status: 'IN_PROGRESS',
      branch_reason_codes: ['PROFESSIONAL_CONTENT_UNAVAILABLE'],
    });
  });

  it('A4003 approved test content plus unavailable production adapter remains recoverable HOLD', async () => {
    const unavailableApp = await buildApp({
      phoneUseContract: {
        roleplayProfessionalContent: {
          status: 'APPROVED_PUBLISHED',
          version: 'test-professional-roleplay-v1',
          authorityRef: 'test-authority:roleplay-v1',
        },
        roleplayModelPromptAuthority: async () => ({
          model: {
            status: 'CURRENT_APPROVED',
            modelRef: 'test-model:authority-current',
            authorityRef: 'test-authority:model-current',
          },
          prompt: {
            status: 'CURRENT_APPROVED',
            promptVersionRef: 'test-prompt:authority-current',
            authorityRef: 'test-authority:prompt-current',
          },
        }),
      },
    });
    await unavailableApp.ready();
    try {
      const f = await fixture('s14-roleplay-ai-unavailable', unavailableApp);
      await forceSceneNode(f, 'A4003');

      const response = await unavailableApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-ai-unavailable'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          professionalContentVersion: 'test-professional-roleplay-v1',
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        kind: 'HOLD',
        nodeCode: 'A4003',
        status: 'IN_PROGRESS',
        reasonCode: 'DOWNSTREAM_AI_UNAVAILABLE',
      });

      const rows = await admin.query(
        `SELECT count(*)::int AS n FROM roleplay_sessions WHERE case_id=$1`,
        [f.caseId]
      );
      expect(rows.rows[0].n).toBe(0);
      const a4004 = await admin.query(
        `SELECT count(*)::int AS n FROM scene_node_states
          WHERE case_id=$1 AND node_code='A4004'`,
        [f.caseId]
      );
      expect(a4004.rows[0].n).toBe(0);
    } finally {
      await unavailableApp.close();
    }
  });

  it('rejects new A4003 creation for a corrected minor even under a baseline minor-access policy', async () => {
    const f = await fixture('s14-roleplay-baseline-minor');
    await forceSceneNode(f, 'A4003');
    await admin.query(
      `UPDATE person_compliance_profiles
          SET age_band='MINOR_14_17', minor_mode=true, updated_at=now()
        WHERE person_id=$1`,
      [f.manager.personId],
    );
    const policy = await admin.connect();
    async function setMinorRule(rule: 'BASELINE' | 'MINORS_BLOCKED') {
      await policy.query('BEGIN');
      try {
        await policy.query("SET LOCAL session_replication_role = 'replica'");
        await policy.query(
          `UPDATE compliance_feature_policies SET minor_access_rule=$1
            WHERE feature_code='DIGITAL_USE_ROLEPLAY_A4003'
              AND feature_contract_revision='v1' AND policy_version=1`,
          [rule],
        );
        await policy.query('COMMIT');
      } catch (error) {
        await policy.query('ROLLBACK');
        throw error;
      }
    }
    try {
      await setMinorRule('BASELINE');
      const result = await app.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-baseline-minor-deny'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          professionalContentVersion: 'phone-use-contract-v1',
        },
      });
      expect(result.statusCode, result.body).toBe(403);
      expect(result.json()).toMatchObject({ code: 'FORBIDDEN', message: 'A4003_ADULT_ONLY' });
      const state = await admin.query(
        `SELECT
           (SELECT count(*)::int FROM roleplay_sessions WHERE case_id=$1) AS sessions,
           (SELECT status::text FROM scene_node_states WHERE case_id=$1 AND node_code='A4003') AS node`,
        [f.caseId],
      );
      expect(state.rows[0]).toEqual({ sessions: 0, node: 'AVAILABLE' });
    } finally {
      try {
        await setMinorRule('MINORS_BLOCKED');
      } finally {
        policy.release();
      }
    }
  });

  it('Slice 14 A4003 denies MINOR and UNKNOWN actors before adapter/session creation', async () => {
    for (const [label,ageBand,expectedCode] of [
      ['minor','MINOR_14_17','FORBIDDEN'],
      ['unknown','UNKNOWN','AGE_BAND_UNKNOWN'],
    ] as const) {
      const f = await fixture(`s14-roleplay-${label}`);
      await forceSceneNode(f,'A4003');
      await admin.query(
        `UPDATE person_compliance_profiles
            SET age_band=$2::age_band,
                minor_mode=CASE WHEN $2::text='MINOR_14_17' THEN true ELSE false END,
                guardian_person_id=NULL,
                guardian_consent_record_id=NULL,
                guardian_consent_version=NULL,
                verified_source='SELF_STATEMENT',
                updated_at=now()
          WHERE person_id=$1`,
        [f.manager.personId,ageBand]
      );

      const entry=await app.inject({method:'GET',url:'/api/v1/cases/'+f.caseId+'/digital-use/roleplays/entry',headers:auth(f.manager.token)});
      expect(entry.statusCode,entry.body).toBe(403);
      expect(entry.json().code).toBe(expectedCode);
      expect(entry.headers['cache-control']).toBe('private, no-store');
      const response = await app.inject({
        method:'POST',
        url:`/api/v1/cases/${f.caseId}/digital-use/roleplays`,
        headers:commandHeaders(f.manager.token,`s14-roleplay-${label}-deny`),
        payload:{
          expectedCaseVersion:f.caseVersion,
          professionalContentVersion:'phone-use-contract-v1',
        },
      });
      expect(response.statusCode,response.body).toBe(403);
      expect(response.json().code).toBe(expectedCode);

      const sessions=await admin.query(
        `SELECT count(*)::int AS n FROM roleplay_sessions WHERE case_id=$1`,
        [f.caseId]
      );
      expect(sessions.rows[0].n).toBe(0);
    }
  });

  it.each([
    ['model', null, 'test-prompt:current'],
    ['prompt', 'test-model:current', null],
  ] as const)(
    'A4003 keeps HOLD when current %s authority is unavailable',
    async (missingAuthority, modelRef, promptVersionRef) => {
      const adapter: RoleplayAdapter = {
        adapterRef: 'test:model-prompt-hold',
        async isAvailable() { return true; },
        async createTurn() {
          throw new Error('createTurn must not run without current Model / Prompt authority');
        },
      };
      const authorityApp = await buildApp({
        phoneUseContract: {
          roleplayAdapter: adapter,
          roleplayProfessionalContent: {
            status: 'APPROVED_PUBLISHED',
            version: 'test-professional-roleplay-v1',
            authorityRef: 'test-authority:roleplay-v1',
          },
          roleplayModelPromptAuthority: async () => ({
            model: modelRef === null ? null : {
              status: 'CURRENT_APPROVED',
              modelRef,
              authorityRef: 'test-authority:model-current',
            },
            prompt: promptVersionRef === null ? null : {
              status: 'CURRENT_APPROVED',
              promptVersionRef,
              authorityRef: 'test-authority:prompt-current',
            },
          }),
        },
      });
      await authorityApp.ready();
      try {
        const f = await fixture(`s14-roleplay-${missingAuthority}-authority-missing`, authorityApp);
        await forceSceneNode(f, 'A4003');

        const response = await authorityApp.inject({
          method: 'POST',
          url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
          headers: commandHeaders(
            f.manager.token,
            `s14-roleplay-${missingAuthority}-authority-missing`
          ),
          payload: {
            expectedCaseVersion: f.caseVersion,
            professionalContentVersion: 'test-professional-roleplay-v1',
          },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({
          kind: 'HOLD',
          nodeCode: 'A4003',
          status: 'IN_PROGRESS',
          reasonCode: 'DOWNSTREAM_AI_UNAVAILABLE',
        });

        const rows = await admin.query(
          `SELECT
             (SELECT count(*)::int FROM roleplay_sessions WHERE case_id=$1) AS sessions,
             (SELECT count(*)::int FROM roleplay_turns WHERE case_id=$1) AS turns,
             (SELECT count(*)::int FROM scene_node_states
               WHERE case_id=$1 AND node_code='A4004') AS a4004`,
          [f.caseId]
        );
        expect(rows.rows[0]).toEqual({ sessions: 0, turns: 0, a4004: 0 });
      } finally {
        await authorityApp.close();
      }
    }
  );

  it.each([
    ['model', 'test-model:wrong', 'test-prompt:current'],
    ['prompt', 'test-model:current', 'test-prompt:wrong'],
  ] as const)(
    'A4003 rejects adapter output with non-current %s provenance before persistence',
    async (wrongDimension, generatedModelRef, generatedPromptVersionRef) => {
      const adapter: RoleplayAdapter = {
        adapterRef: 'test:model-prompt-output-drift',
        async isAvailable() { return true; },
        async createTurn(input) {
          return {
            simulatedParentOutput: `simulated-parent:${input.simulatedChildInput}`,
            adapterRef: 'test:model-prompt-output-drift',
            modelRef: generatedModelRef,
            promptVersionRef: generatedPromptVersionRef,
          };
        },
      };
      const authorityApp = await buildApp({
        phoneUseContract: {
          roleplayAdapter: adapter,
          roleplayProfessionalContent: {
            status: 'APPROVED_PUBLISHED',
            version: 'test-professional-roleplay-v1',
            authorityRef: 'test-authority:roleplay-v1',
          },
          roleplayModelPromptAuthority: async () => ({
            model: {
              status: 'CURRENT_APPROVED',
              modelRef: 'test-model:current',
              authorityRef: 'test-authority:model-current',
            },
            prompt: {
              status: 'CURRENT_APPROVED',
              promptVersionRef: 'test-prompt:current',
              authorityRef: 'test-authority:prompt-current',
            },
          }),
        },
      });
      await authorityApp.ready();
      try {
        const f = await fixture(`s14-roleplay-${wrongDimension}-output-drift`, authorityApp);
        await forceSceneNode(f, 'A4003');

        const created = await authorityApp.inject({
          method: 'POST',
          url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
          headers: commandHeaders(f.manager.token, `s14-roleplay-${wrongDimension}-create`),
          payload: {
            expectedCaseVersion: f.caseVersion,
            professionalContentVersion: 'test-professional-roleplay-v1',
          },
        });
        expect(created.statusCode, created.body).toBe(201);

        const turn = await authorityApp.inject({
          method: 'POST',
          url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
          headers: commandHeaders(f.manager.token, `s14-roleplay-${wrongDimension}-turn`),
          payload: {
            expectedCaseVersion: f.caseVersion,
            expectedSessionRevision: created.json().revision,
            simulatedChildInput: 'Test current provenance enforcement.',
          },
        });
        expect(turn.statusCode, turn.body).toBe(409);
        expect(turn.json().code).toBe('PHONE_USE_CONTRACT_PACKAGE_DRIFT');

        const turns = await admin.query(
          `SELECT count(*)::int AS n FROM roleplay_turns WHERE case_id=$1`,
          [f.caseId]
        );
        expect(turns.rows[0].n).toBe(0);
      } finally {
        await authorityApp.close();
      }
    }
  );

  it('A4003 rejects a turn when Model / Prompt authority rotates during adapter generation', async () => {
    let currentModelRef = 'test-model:post-generation-v1';
    let currentPromptVersionRef = 'test-prompt:post-generation-v1';
    let rotateDuringGeneration = true;
    let generationReturned = false;
    let postGenerationAuthorityReadObserved = false;

    const adapter: RoleplayAdapter = {
      adapterRef: 'test:post-generation-authority-rotation',
      async isAvailable(context) {
        expect(context.expectedModelRef).toBe(currentModelRef);
        expect(context.expectedPromptVersionRef).toBe(currentPromptVersionRef);
        return true;
      },
      async createTurn(input) {
        const generatedModelRef = input.expectedModelRef;
        const generatedPromptVersionRef = input.expectedPromptVersionRef;

        if (rotateDuringGeneration) {
          expect(input.expectedModelRef).toBe('test-model:post-generation-v1');
          expect(input.expectedPromptVersionRef).toBe('test-prompt:post-generation-v1');

          rotateDuringGeneration = false;
          currentModelRef = 'test-model:post-generation-v2';
          currentPromptVersionRef = 'test-prompt:post-generation-v2';
        } else {
          expect(input.expectedModelRef).toBe('test-model:post-generation-v2');
          expect(input.expectedPromptVersionRef).toBe('test-prompt:post-generation-v2');
        }

        generationReturned = true;
        return {
          simulatedParentOutput: `simulated-parent:${input.simulatedChildInput}`,
          adapterRef: 'test:post-generation-authority-rotation',
          modelRef: generatedModelRef,
          promptVersionRef: generatedPromptVersionRef,
        };
      },
    };

    const authorityApp = await buildApp({
      phoneUseContract: {
        roleplayAdapter: adapter,
        roleplayProfessionalContent: {
          status: 'APPROVED_PUBLISHED',
          version: 'test-professional-roleplay-v1',
          authorityRef: 'test-authority:roleplay-v1',
        },
        roleplayModelPromptAuthority: async () => {
          if (generationReturned) {
            postGenerationAuthorityReadObserved = true;
          }
          return {
            model: {
              status: 'CURRENT_APPROVED',
              modelRef: currentModelRef,
              authorityRef: `test-authority:model:${currentModelRef}`,
            },
            prompt: {
              status: 'CURRENT_APPROVED',
              promptVersionRef: currentPromptVersionRef,
              authorityRef: `test-authority:prompt:${currentPromptVersionRef}`,
            },
          };
        },
      },
    });
    await authorityApp.ready();

    try {
      const f = await fixture('s14-roleplay-authority-rotation', authorityApp);
      await forceSceneNode(f, 'A4003');

      const created = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-post-generation-create'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          professionalContentVersion: 'test-professional-roleplay-v1',
        },
      });
      expect(created.statusCode, created.body).toBe(201);

      const staleTurn = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-post-generation-turn-v1'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          simulatedChildInput: 'Rotate authority while generation is executing.',
        },
      });
      expect(staleTurn.statusCode, staleTurn.body).toBe(409);
      expect(staleTurn.json().code).toBe('PHONE_USE_CONTRACT_PACKAGE_DRIFT');
      expect(postGenerationAuthorityReadObserved).toBe(true);
      expect(currentModelRef).toBe('test-model:post-generation-v2');
      expect(currentPromptVersionRef).toBe('test-prompt:post-generation-v2');

      const afterRejectedGeneration = await admin.query(
        `SELECT
           (SELECT count(*)::int FROM roleplay_turns
             WHERE session_id=$2) AS turns,
           (SELECT status::text FROM scene_node_states
             WHERE case_id=$1 AND node_code='A4003') AS a4003,
           (SELECT count(*)::int FROM scene_node_states
             WHERE case_id=$1 AND node_code='A4004') AS a4004,
           (SELECT status::text FROM roleplay_sessions
             WHERE id=$2) AS session_status,
           (SELECT selected_turn_id FROM roleplay_sessions
             WHERE id=$2) AS selected_turn_id`,
        [f.caseId, created.json().id]
      );
      expect(afterRejectedGeneration.rows[0]).toEqual({
        turns: 0,
        a4003: 'AVAILABLE',
        a4004: 0,
        session_status: 'OPEN',
        selected_turn_id: null,
      });

      generationReturned = false;
      const currentTurn = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-post-generation-turn-v2'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          simulatedChildInput: 'Generate again under the current v2 authority.',
        },
      });
      expect(currentTurn.statusCode, currentTurn.body).toBe(201);
      expect(currentTurn.json()).toMatchObject({
        modelRef: 'test-model:post-generation-v2',
        promptVersionRef: 'test-prompt:post-generation-v2',
      });

      const recovered = await admin.query(
        `SELECT id,model_ref,prompt_version_ref
           FROM roleplay_turns
          WHERE session_id=$1
          ORDER BY round_number`,
        [created.json().id]
      );
      expect(recovered.rows).toEqual([{
        id: currentTurn.json().id,
        model_ref: 'test-model:post-generation-v2',
        prompt_version_ref: 'test-prompt:post-generation-v2',
      }]);
    } finally {
      await authorityApp.close();
    }
  });

  it('A4003 idempotency only releases a saved turn under current Compliance and Model / Prompt authority', async () => {
    let currentModelRef='test-model:idempotency-v1';
    let currentPromptVersionRef='test-prompt:idempotency-v1';
    const authorityApp=await buildApp({
      phoneUseContract:{
        roleplayAdapter:{
          adapterRef:'test:model-prompt-idempotency',
          async isAvailable(){ return true; },
          async createTurn(input){
            return {
              simulatedParentOutput:`simulated-parent:${input.simulatedChildInput}`,
              adapterRef:'test:model-prompt-idempotency',
              modelRef:input.expectedModelRef,
              promptVersionRef:input.expectedPromptVersionRef,
            };
          },
        },
        roleplayProfessionalContent:{
          status:'APPROVED_PUBLISHED',
          version:'test-professional-roleplay-v1',
          authorityRef:'test-authority:roleplay-v1',
        },
        roleplayModelPromptAuthority:async()=>({
          model:{
            status:'CURRENT_APPROVED',
            modelRef:currentModelRef,
            authorityRef:`test-authority:model:${currentModelRef}`,
          },
          prompt:{
            status:'CURRENT_APPROVED',
            promptVersionRef:currentPromptVersionRef,
            authorityRef:`test-authority:prompt:${currentPromptVersionRef}`,
          },
        }),
      },
    });
    await authorityApp.ready();
    try{
      const f=await fixture('s14-roleplay-idempotency-authority-rotation',authorityApp);
      await forceSceneNode(f,'A4003');
      const created=await authorityApp.inject({
        method:'POST',
        url:`/api/v1/cases/${f.caseId}/digital-use/roleplays`,
        headers:commandHeaders(f.manager.token,'s14-roleplay-idempotency-create'),
        payload:{
          expectedCaseVersion:f.caseVersion,
          professionalContentVersion:'test-professional-roleplay-v1',
        },
      });
      expect(created.statusCode,created.body).toBe(201);

      const turnKey='s14-roleplay-idempotency-turn';
      const turnHeaders={
        ...auth(f.manager.token),
        'idempotency-key':turnKey,
      };
      const turnRequest=()=>authorityApp.inject({
        method:'POST',
        url:`/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
        headers:turnHeaders,
        payload:{
          expectedCaseVersion:f.caseVersion,
          expectedSessionRevision:created.json().revision,
          simulatedChildInput:'Idempotency must bind to current authority.',
        },
      });

      const v1=await turnRequest();
      expect(v1.statusCode,v1.body).toBe(201);
      expect(v1.json()).toMatchObject({
        modelRef:'test-model:idempotency-v1',
        promptVersionRef:'test-prompt:idempotency-v1',
      });

      const { rows: [currentPolicy] } = await admin.query<{ id: string; effective_from: string }>(
        `SELECT id, effective_from::text FROM compliance_feature_policies
          WHERE feature_code = 'DIGITAL_USE_ROLEPLAY_A4003'
            AND feature_contract_revision = 'v1' AND policy_version = 1`
      );
      if (!currentPolicy) throw new Error('A4003 replay fixture policy was not published');
      const { id: policyId, effective_from: effectiveFrom } = currentPolicy;
      const policy = await admin.connect();
      async function setReplayPolicy(
        applicability: 'REQUIRED' | 'UNKNOWN' | 'NOT_APPLICABLE',
        startsAt: string,
      ) {
        await policy.query('BEGIN');
        try {
          await policy.query("SET LOCAL session_replication_role = 'replica'");
          await policy.query(
            `UPDATE compliance_feature_policies
                SET anthropomorphic_applicability = $1,
                    ai_disclosure_rule = $2, usage_reminder_rule = $2,
                    effective_from = $3
              WHERE id = $4`,
            [applicability, applicability === 'REQUIRED' ? 'REQUIRED' : 'BASELINE',
              startsAt, policyId]
          );
          await policy.query('COMMIT');
        } catch (error) {
          await policy.query('ROLLBACK');
          throw error;
        }
      }
      try {
        await setReplayPolicy('REQUIRED', effectiveFrom);
        const required = await turnRequest();
        expect(required.statusCode).toBe(409);
        expect(required.json()).toMatchObject({
          code: 'COMPLIANCE_BLOCKED', message: 'COMPLIANCE_CAPABILITY_UNAVAILABLE',
        });

        await setReplayPolicy('UNKNOWN', effectiveFrom);
        const unknown = await turnRequest();
        expect(unknown.statusCode).toBe(409);
        expect(unknown.json()).toMatchObject({
          code: 'COMPLIANCE_BLOCKED', message: 'COMPLIANCE_APPLICABILITY_UNKNOWN',
        });

        await setReplayPolicy('NOT_APPLICABLE', new Date(Date.now() + 86_400_000).toISOString());
        const missing = await turnRequest();
        expect(missing.statusCode).toBe(409);
        expect(missing.json()).toMatchObject({
          code: 'COMPLIANCE_BLOCKED', message: 'COMPLIANCE_POLICY_MISSING',
        });
      } finally {
        try {
          await setReplayPolicy('NOT_APPLICABLE', effectiveFrom);
        } finally {
          policy.release();
        }
      }
      const recoveredReplay = await turnRequest();
      expect(recoveredReplay.statusCode).toBe(201);
      expect(recoveredReplay.json()).toEqual(v1.json());

      currentModelRef='test-model:idempotency-v2';
      currentPromptVersionRef='test-prompt:idempotency-v2';

      const replayAfterRotation=await turnRequest();
      expect(replayAfterRotation.statusCode,replayAfterRotation.body).toBe(409);
      expect(replayAfterRotation.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

      const turns=await admin.query(
        `SELECT id,model_ref,prompt_version_ref
           FROM roleplay_turns
          WHERE session_id=$1
          ORDER BY round_number`,
        [created.json().id]
      );
      expect(turns.rows).toEqual([{
        id:v1.json().id,
        model_ref:'test-model:idempotency-v1',
        prompt_version_ref:'test-prompt:idempotency-v1',
      }]);
    }finally{
      await authorityApp.close();
    }
  });

  it('A4003 keeps turn and select recoverable when current Model / Prompt authority disappears', async () => {
    let authorityAvailable = true;
    const currentAuthority = {
      model: {
        status: 'CURRENT_APPROVED' as const,
        modelRef: 'test-model:recoverable',
        authorityRef: 'test-authority:model-recoverable',
      },
      prompt: {
        status: 'CURRENT_APPROVED' as const,
        promptVersionRef: 'test-prompt:recoverable',
        authorityRef: 'test-authority:prompt-recoverable',
      },
    };
    const adapter: RoleplayAdapter = {
      adapterRef: 'test:model-prompt-recoverable',
      async isAvailable() { return true; },
      async createTurn(input) {
        return {
          simulatedParentOutput: `simulated-parent:${input.simulatedChildInput}`,
          adapterRef: 'test:model-prompt-recoverable',
          modelRef: input.expectedModelRef,
          promptVersionRef: input.expectedPromptVersionRef,
        };
      },
    };
    const authorityApp = await buildApp({
      phoneUseContract: {
        roleplayAdapter: adapter,
        roleplayProfessionalContent: {
          status: 'APPROVED_PUBLISHED',
          version: 'test-professional-roleplay-v1',
          authorityRef: 'test-authority:roleplay-v1',
        },
        roleplayModelPromptAuthority: async () =>
          authorityAvailable ? currentAuthority : null,
      },
    });
    await authorityApp.ready();
    try {
      const f = await fixture('s14-roleplay-authority-recovery', authorityApp);
      await forceSceneNode(f, 'A4003');

      const created = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-recovery-create'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          professionalContentVersion: 'test-professional-roleplay-v1',
        },
      });
      expect(created.statusCode, created.body).toBe(201);

      authorityAvailable = false;
      const heldTurn = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-recovery-turn-hold'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          simulatedChildInput: 'Authority is temporarily unavailable.',
        },
      });
      expect(heldTurn.statusCode, heldTurn.body).toBe(200);
      expect(heldTurn.json()).toMatchObject({
        kind: 'HOLD',
        nodeCode: 'A4003',
        status: 'IN_PROGRESS',
        reasonCode: 'DOWNSTREAM_AI_UNAVAILABLE',
      });

      authorityAvailable = true;
      const turn = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-recovery-turn-current'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          simulatedChildInput: 'Authority is current again.',
        },
      });
      expect(turn.statusCode, turn.body).toBe(201);
      expect(turn.json()).toMatchObject({
        modelRef: currentAuthority.model.modelRef,
        promptVersionRef: currentAuthority.prompt.promptVersionRef,
      });

      authorityAvailable = false;
      const heldSelect = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/select`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-recovery-select-hold'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          turnId: turn.json().id,
          expectedNodeRevision: heldTurn.json().nodeRevision,
        },
      });
      expect(heldSelect.statusCode, heldSelect.body).toBe(200);
      expect(heldSelect.json()).toMatchObject({
        kind: 'HOLD',
        nodeCode: 'A4003',
        status: 'IN_PROGRESS',
        reasonCode: 'DOWNSTREAM_AI_UNAVAILABLE',
      });

      const heldState = await admin.query(
        `SELECT
           (SELECT count(*)::int FROM scene_node_states
             WHERE case_id=$1 AND node_code='A4004') AS a4004,
           (SELECT selected_turn_id FROM roleplay_sessions
             WHERE id=$2) AS selected_turn_id`,
        [f.caseId, created.json().id]
      );
      expect(heldState.rows[0]).toEqual({
        a4004: 0,
        selected_turn_id: null,
      });

      authorityAvailable = true;
      const extraRound = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-recovery-second-round'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          simulatedChildInput: 'Continue the recovered practice.',
        },
      });
      expect(extraRound.statusCode, extraRound.body).toBe(201);
      const rating = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/rate`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-recovery-rating'),
        payload: { expectedCaseVersion: f.caseVersion, turnId: turn.json().id, rating: 4 },
      });
      expect(rating.statusCode, rating.body).toBe(200);
      const selected = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/select`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-recovery-select-current'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          turnId: turn.json().id,
          expectedNodeRevision: heldSelect.json().nodeRevision,
        },
      });
      expect(selected.statusCode, selected.body).toBe(200);
      expect(selected.json().selectedTurn.id).toBe(turn.json().id);

      const completed = await admin.query(
        `SELECT node_code,status::text AS status
           FROM scene_node_states
          WHERE case_id=$1 AND node_code IN ('A4003','A4004')
          ORDER BY node_code`,
        [f.caseId]
      );
      expect(completed.rows).toEqual([
        { node_code: 'A4003', status: 'COMPLETED' },
        { node_code: 'A4004', status: 'AVAILABLE' },
      ]);
    } finally {
      await authorityApp.close();
    }
  });

  it('A4003 revalidates current Model / Prompt authority between turn and select', async () => {
    let currentModelRef = 'test-model:v1';
    let currentPromptVersionRef = 'test-prompt:v1';
    const adapter: RoleplayAdapter = {
      adapterRef: 'test:model-prompt-rotation',
      async isAvailable(context) {
        expect(context.expectedModelRef).toBe(currentModelRef);
        expect(context.expectedPromptVersionRef).toBe(currentPromptVersionRef);
        return true;
      },
      async createTurn(input) {
        expect(input.expectedModelRef).toBe(currentModelRef);
        expect(input.expectedPromptVersionRef).toBe(currentPromptVersionRef);
        return {
          simulatedParentOutput: `simulated-parent:${input.simulatedChildInput}`,
          adapterRef: 'test:model-prompt-rotation',
          modelRef: input.expectedModelRef,
          promptVersionRef: input.expectedPromptVersionRef,
        };
      },
    };
    const authorityApp = await buildApp({
      phoneUseContract: {
        roleplayAdapter: adapter,
        roleplayProfessionalContent: {
          status: 'APPROVED_PUBLISHED',
          version: 'test-professional-roleplay-v1',
          authorityRef: 'test-authority:roleplay-v1',
        },
        roleplayModelPromptAuthority: async () => ({
          model: {
            status: 'CURRENT_APPROVED',
            modelRef: currentModelRef,
            authorityRef: `test-authority:model:${currentModelRef}`,
          },
          prompt: {
            status: 'CURRENT_APPROVED',
            promptVersionRef: currentPromptVersionRef,
            authorityRef: `test-authority:prompt:${currentPromptVersionRef}`,
          },
        }),
      },
    });
    await authorityApp.ready();
    try {
      const f = await fixture('s14-roleplay-authority-rotation', authorityApp);
      await forceSceneNode(f, 'A4003');

      const created = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-rotation-create'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          professionalContentVersion: 'test-professional-roleplay-v1',
        },
      });
      expect(created.statusCode, created.body).toBe(201);

      const turnV1 = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-rotation-turn-v1'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          simulatedChildInput: 'Generate under v1.',
        },
      });
      expect(turnV1.statusCode, turnV1.body).toBe(201);
      expect(turnV1.json()).toMatchObject({
        modelRef: 'test-model:v1',
        promptVersionRef: 'test-prompt:v1',
      });

      currentModelRef = 'test-model:v2';
      currentPromptVersionRef = 'test-prompt:v2';

      const staleSelect = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/select`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-rotation-select-stale'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          turnId: turnV1.json().id,
          expectedNodeRevision: 1,
        },
      });
      expect(staleSelect.statusCode, staleSelect.body).toBe(409);
      expect(staleSelect.json().code).toBe('PHONE_USE_CONTRACT_PACKAGE_DRIFT');

      const afterStale = await admin.query(
        `SELECT
           (SELECT status::text FROM scene_node_states
             WHERE case_id=$1 AND node_code='A4003') AS a4003,
           (SELECT count(*)::int FROM scene_node_states
             WHERE case_id=$1 AND node_code='A4004') AS a4004,
           (SELECT selected_turn_id FROM roleplay_sessions
             WHERE id=$2) AS selected_turn_id,
           (SELECT count(*)::int FROM roleplay_turns
             WHERE session_id=$2) AS turns`,
        [f.caseId, created.json().id]
      );
      expect(afterStale.rows[0]).toEqual({
        a4003: 'AVAILABLE',
        a4004: 0,
        selected_turn_id: null,
        turns: 1,
      });

      const turnV2 = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-rotation-turn-v2'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          simulatedChildInput: 'Generate under v2.',
        },
      });
      expect(turnV2.statusCode, turnV2.body).toBe(201);
      expect(turnV2.json()).toMatchObject({
        modelRef: 'test-model:v2',
        promptVersionRef: 'test-prompt:v2',
      });

      const rating = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/rate`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-rotation-rating'),
        payload: { expectedCaseVersion: f.caseVersion, turnId: turnV2.json().id, rating: 4 },
      });
      expect(rating.statusCode, rating.body).toBe(200);

      const currentSelect = await authorityApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/select`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-rotation-select-current'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          turnId: turnV2.json().id,
          expectedNodeRevision: 1,
        },
      });
      expect(currentSelect.statusCode, currentSelect.body).toBe(200);
      expect(currentSelect.json().selectedTurn.id).toBe(turnV2.json().id);

      const final = await admin.query(
        `SELECT
           (SELECT status::text FROM scene_node_states
             WHERE case_id=$1 AND node_code='A4003') AS a4003,
           (SELECT status::text FROM scene_node_states
             WHERE case_id=$1 AND node_code='A4004') AS a4004,
           (SELECT count(*)::int FROM roleplay_turns
             WHERE session_id=$2) AS turns,
           (SELECT count(*)::int FROM roleplay_turns
             WHERE session_id=$2
               AND id=$3
               AND model_ref='test-model:v1'
               AND prompt_version_ref='test-prompt:v1') AS historical_v1`,
        [f.caseId, created.json().id, turnV1.json().id]
      );
      expect(final.rows[0]).toEqual({
        a4003: 'COMPLETED',
        a4004: 'AVAILABLE',
        turns: 2,
        historical_v1: 1,
      });
    } finally {
      await authorityApp.close();
    }
  });

  it('Slice 14 test-only deterministic A4003 remains SIMULATION and routes through the official Manifest', async () => {
    const adapter: RoleplayAdapter = {
      adapterRef: 'test:deterministic-roleplay-v1',
      async isAvailable() { return true; },
      async createTurn(input) {
        return {
          simulatedParentOutput: `simulated-parent:${input.simulatedChildInput}`,
          adapterRef: 'test:deterministic-roleplay-v1',
          modelRef: 'test-model',
          promptVersionRef: 'test-prompt-v1',
        };
      },
    };
    const roleplayApp = await buildApp({
      phoneUseContract: {
        roleplayAdapter: adapter,
        roleplayProfessionalContent: {
          status: 'APPROVED_PUBLISHED',
          version: 'test-professional-roleplay-v1',
          authorityRef: 'test-authority:roleplay-v1',
        },
        roleplayModelPromptAuthority: async () => ({
          model: {
            status: 'CURRENT_APPROVED',
            modelRef: 'test-model',
            authorityRef: 'test-authority:model-v1',
          },
          prompt: {
            status: 'CURRENT_APPROVED',
            promptVersionRef: 'test-prompt-v1',
            authorityRef: 'test-authority:prompt-v1',
          },
        }),
      },
    });
    await roleplayApp.ready();
    try {
      const f = await fixture('s14-roleplay-positive', roleplayApp);
      await forceSceneNode(f, 'A4003');

      const created = await roleplayApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-create'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          professionalContentVersion: 'test-professional-roleplay-v1',
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      expect(created.json()).toMatchObject({
        simulationRole: 'ADULT_PLAYS_CHILD_AI_SIMULATES_PARENT',
        status: 'OPEN',
        adapterRef: 'test:deterministic-roleplay-v1',
      });

      const turn = await roleplayApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-turn'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          simulatedChildInput: 'I want to keep using the phone.',
        },
      });
      expect(turn.statusCode, turn.body).toBe(201);
      expect(turn.json()).toMatchObject({
        provenance: 'SIMULATION',
        modelRef: 'test-model',
        promptVersionRef: 'test-prompt-v1',
      });

      const turn2 = await roleplayApp.inject({
        method:'POST',
        url:`/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/turns`,
        headers:commandHeaders(f.manager.token,'s14-roleplay-turn-2'),
        payload:{
          expectedCaseVersion:f.caseVersion,
          expectedSessionRevision:created.json().revision,
          simulatedChildInput:'What if I disagree with the first option?',
        },
      });
      expect(turn2.statusCode,turn2.body).toBe(201);
      expect(turn2.json().roundNumber).toBe(2);

      const rated = await roleplayApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/rate`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-rate'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          turnId: turn.json().id,
          rating: 5,
        },
      });
      expect(rated.statusCode, rated.body).toBe(200);
      expect(rated.json().userRating).toBe(5);

      const secondRating = await roleplayApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/rate`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-rate-second'),
        payload: { expectedCaseVersion: f.caseVersion, turnId: turn2.json().id, rating: 3 },
      });
      expect(secondRating.statusCode, secondRating.body).toBe(200);

      const beforeAssertions = await admin.query(
        `SELECT count(*)::int AS n FROM assertions WHERE case_id=$1`,
        [f.caseId]
      );
      const selected = await roleplayApp.inject({
        method: 'POST',
        url: `/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/select`,
        headers: commandHeaders(f.manager.token, 's14-roleplay-select'),
        payload: {
          expectedCaseVersion: f.caseVersion,
          expectedSessionRevision: created.json().revision,
          turnId: turn.json().id,
          expectedNodeRevision: 1,
        },
      });
      expect(selected.statusCode, selected.body).toBe(200);
      expect(selected.json().selectedTurn.provenance).toBe('SIMULATION');

      const scene = await admin.query(
        `SELECT node_code,status FROM scene_node_states
          WHERE case_id=$1 AND node_code IN ('A4003','A4004')
          ORDER BY node_code`,
        [f.caseId]
      );
      expect(scene.rows).toEqual([
        { node_code: 'A4003', status: 'COMPLETED' },
        { node_code: 'A4004', status: 'AVAILABLE' },
      ]);
      const projection = await admin.query(
        `SELECT data FROM scene_artifacts
          WHERE case_id=$1 AND artifact_type='PHONE_USE_ROLEPLAY_SELECTION'`,
        [f.caseId]
      );
      expect(projection.rows).toHaveLength(1);
      expect(projection.rows[0].data).toMatchObject({
        roleplaySessionId: created.json().id,
        selectedTurnId: turn.json().id,
        provenance: 'SIMULATION',
      });
      const afterAssertions = await admin.query(
        `SELECT count(*)::int AS n FROM assertions WHERE case_id=$1`,
        [f.caseId]
      );
      expect(afterAssertions.rows[0].n).toBe(beforeAssertions.rows[0].n);
      const childTruth = await admin.query(
        `SELECT count(*)::int AS contracts
           FROM digital_use_contract_versions
          WHERE case_id=$1`,
        [f.caseId]
      );
      expect(childTruth.rows[0].contracts).toBe(0);

      const completedScene=await admin.query(
        `SELECT revision FROM scene_node_states WHERE case_id=$1 AND node_code='A4003'`,
        [f.caseId]
      );
      const correctionRequest=(key:string)=>roleplayApp.inject({
        method:'POST',
        url:`/api/v1/cases/${f.caseId}/digital-use/roleplays/${created.json().id}/select`,
        headers:commandHeaders(f.manager.token,key),
        payload:{
          expectedCaseVersion:f.caseVersion,
          expectedSessionRevision:selected.json().session.revision,
          turnId:turn2.json().id,
          expectedNodeRevision:completedScene.rows[0].revision,
        },
      });
      const [correctionA,correctionB]=await Promise.all([
        correctionRequest('s14-roleplay-select-correction-a'),
        correctionRequest('s14-roleplay-select-correction-b'),
      ]);
      expect([correctionA.statusCode,correctionB.statusCode].sort()).toEqual([200,409]);
      const correctedSelection=correctionA.statusCode===200?correctionA:correctionB;
      const correctionLoser=correctionA.statusCode===409?correctionA:correctionB;
      expect(correctedSelection.json().selectedTurn.id).toBe(turn2.json().id);
      expect(correctionLoser.json().code).toBe('STALE_NODE_REVISION');

      const selectionHistory=await admin.query(
        `SELECT id,revision,supersedes_id,data FROM scene_artifacts
          WHERE case_id=$1 AND artifact_type='PHONE_USE_ROLEPLAY_SELECTION'
          ORDER BY revision`,
        [f.caseId]
      );
      expect(selectionHistory.rows).toHaveLength(2);
      expect(selectionHistory.rows[1]).toMatchObject({
        revision:2,
        supersedes_id:selectionHistory.rows[0].id,
      });
      expect(selectionHistory.rows[1].data.selectedTurnId).toBe(turn2.json().id);
      const downstream=await admin.query(
        `SELECT count(*)::int AS n FROM scene_node_states
          WHERE case_id=$1 AND node_code='A4004'`,
        [f.caseId]
      );
      expect(downstream.rows[0].n).toBe(1);
    } finally {
      await roleplayApp.close();
    }
  });

  it('Slice 14 A4004–A4009 stay independently re-enterable, typed, sourced and correction-safe', async () => {
    const f = await fixture('s14-tools');
    await forceSceneNode(f, 'A4004');

    const catalog = await respondSceneNode(
      f, 'A4004', 1, { tool: 'DURATION' },
      `s14-tools-catalog-${crypto.randomUUID()}`
    );
    expect(catalog.statusCode, catalog.body).toBe(200);

    const duration = await respondSceneNode(
      f, 'A4005', 1,
      {
        duration: { state: 'VALUE', value: 'Weekdays 30 minutes after homework' },
        sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }],
        reportedPerspective: 'PARENT_REPORT_OF_CHILD_VIEW',
      },
      `s14-tools-duration-${crypto.randomUUID()}`
    );
    expect(duration.statusCode, duration.body).toBe(200);

    const noForcedA4006 = await admin.query(
      `SELECT count(*)::int AS n FROM scene_node_states
        WHERE case_id=$1 AND node_code='A4006'`,
      [f.caseId]
    );
    expect(noForcedA4006.rows[0].n).toBe(0);

    const firstDuration = await admin.query(
      `SELECT id,revision,supersedes_id,source_refs,data
         FROM scene_artifacts
        WHERE case_id=$1 AND artifact_type='PHONE_USE_DURATION_COMPONENT'
        ORDER BY revision`,
      [f.caseId]
    );
    expect(firstDuration.rows).toHaveLength(1);
    expect(firstDuration.rows[0]).toMatchObject({revision:1,supersedes_id:null});
    expect(firstDuration.rows[0].source_refs).toEqual(
      expect.arrayContaining([{ type:'DIALOGUE_MESSAGE', id:f.messageId }])
    );
    expect(firstDuration.rows[0].data).toMatchObject({
      reportedPerspective:'PARENT_REPORT_OF_CHILD_VIEW',
      sourceAttribution:'AUTHENTICATED_PARENT_ACTOR',
      actorPersonId:f.manager.personId,
      provenance:'AUTHENTICATED_ACTOR_INPUT',
      contentVersion:'phone-use-contract-v1',
    });

    const durationState = await admin.query(
      `SELECT revision FROM scene_node_states WHERE case_id=$1 AND node_code='A4005'`,
      [f.caseId]
    );
    const correctionPayload = {
      duration: { state: 'VALUE', value: 'Weekdays 20 minutes after homework' },
      sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }],
      reportedPerspective: 'JOINT_DISCUSSION_REPORTED_BY_PARENT',
    };
    const [correctedA, correctedB] = await Promise.all([
      respondSceneNode(
        f, 'A4005', durationState.rows[0].revision, correctionPayload,
        `s14-tools-duration-correct-a-${crypto.randomUUID()}`
      ),
      respondSceneNode(
        f, 'A4005', durationState.rows[0].revision, correctionPayload,
        `s14-tools-duration-correct-b-${crypto.randomUUID()}`
      ),
    ]);
    expect([correctedA.statusCode, correctedB.statusCode].sort()).toEqual([200,409]);
    const correctionLoser = correctedA.statusCode === 409 ? correctedA : correctedB;
    expect(correctionLoser.json().code).toBe('STALE_NODE_REVISION');

    const durationHistory = await admin.query(
      `SELECT id,revision,supersedes_id,data
         FROM scene_artifacts
        WHERE case_id=$1 AND artifact_type='PHONE_USE_DURATION_COMPONENT'
        ORDER BY revision`,
      [f.caseId]
    );
    expect(durationHistory.rows).toHaveLength(2);
    expect(durationHistory.rows[1]).toMatchObject({
      revision:2,
      supersedes_id:durationHistory.rows[0].id,
    });
    expect(durationHistory.rows[1].data.duration.value)
      .toBe('Weekdays 20 minutes after homework');

    // Scene reads must consume the same Manifest re-entry truth as the write
    // path: A4005 is completed but USER_INITIATED/help re-entry remains legal.
    const reentryProjection=await app.inject({
      method:'GET',
      url:`/api/v1/cases/${f.caseId}/scene`,
      headers:auth(f.manager.token),
    });
    expect(reentryProjection.statusCode,reentryProjection.body).toBe(200);
    expect(
      reentryProjection.json().reachableNodes.map((node:{nodeCode:string})=>node.nodeCode)
    ).toContain('A4005');

    const stale = await respondSceneNode(
      f, 'A4005', durationState.rows[0].revision,
      {
        duration: { state: 'VALUE', value: 'stale overwrite' },
        sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }],
        reportedPerspective: 'PARENT_INPUT',
      },
      `s14-tools-duration-stale-${crypto.randomUUID()}`
    );
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('STALE_NODE_REVISION');

    const independent = [
      ['A4006', {
        action:'CONFIGURE',
        measures:['Review screen-time together once per evening'],
        sourceRefs:[{type:'DIALOGUE_MESSAGE',id:f.messageId}],
      }, 'PHONE_USE_SUPERVISION_COMPONENT'],
      ['A4007', {
        incentive:{state:'VALUE',value:'Choose a weekend family activity'},
        sourceRefs:[{type:'DIALOGUE_MESSAGE',id:f.messageId}],
      }, 'PHONE_USE_INCENTIVE_COMPONENT'],
      ['A4008', {
        responsibility:{state:'VALUE',value:'Discuss the reason and adjust the plan'},
        sourceRefs:[{type:'DIALOGUE_MESSAGE',id:f.messageId}],
      }, 'PHONE_USE_BREACH_COMPONENT'],
      ['A4009', {
        commitments:['Parent puts own phone away during dinner'],
        methods:['Use a visible charging place outside the dining area'],
        sourceRefs:[{type:'DIALOGUE_MESSAGE',id:f.messageId}],
      }, 'PARENT_SELF_REGULATION_CHECKLIST'],
    ] as const;

    for (const [nodeCode,response,artifactType] of independent) {
      const saved = await respondSceneNode(
        f,nodeCode,1,response as unknown as Record<string,unknown>,
        `s14-tools-${nodeCode.toLowerCase()}-${crypto.randomUUID()}`
      );
      expect(saved.statusCode, `${nodeCode}: ${saved.body}`).toBe(200);
      const artifact = await admin.query(
        `SELECT data,source_refs FROM scene_artifacts
          WHERE case_id=$1 AND artifact_type=$2 ORDER BY revision DESC LIMIT 1`,
        [f.caseId,artifactType]
      );
      expect(artifact.rows).toHaveLength(1);
      expect(artifact.rows[0].data).toMatchObject({
        actorPersonId:f.manager.personId,
        provenance:'AUTHENTICATED_ACTOR_INPUT',
        contentVersion:'phone-use-contract-v1',
      });
      expect(artifact.rows[0].source_refs).toEqual(
        expect.arrayContaining([{type:'DIALOGUE_MESSAGE',id:f.messageId}])
      );
    }

    const supervisionLogState = await admin.query(
      `SELECT revision FROM scene_node_states WHERE case_id=$1 AND node_code='A4006'`,
      [f.caseId]
    );
    const logged = await respondSceneNode(
      f,'A4006',supervisionLogState.rows[0].revision,
      {
        action:'LOG',
        note:'Reviewed together; no Common Core Checkin was created.',
        sourceRefs:[{type:'DIALOGUE_MESSAGE',id:f.messageId}],
      },
      `s14-tools-supervision-log-${crypto.randomUUID()}`
    );
    expect(logged.statusCode, logged.body).toBe(200);
    const logArtifact = await admin.query(
      `SELECT data FROM scene_artifacts
        WHERE case_id=$1 AND artifact_type='PHONE_USE_SUPERVISION_LOG'`
      ,[f.caseId]
    );
    expect(logArtifact.rows).toHaveLength(1);

    const contractRows = await admin.query(
      `SELECT count(*)::int AS n FROM digital_use_contract_versions WHERE case_id=$1`,
      [f.caseId]
    );
    expect(contractRows.rows[0].n).toBe(0);
  });

  it('Finding #12 lets a parent reach PENDING_CONFIRMATION for an unregistered child without fabricating participation', async () => {
    const f = await fixture('f12-unregistered-child');
    const account = await admin.query('SELECT account_id FROM persons WHERE id=$1',[f.targetPersonId]);
    expect(account.rows[0].account_id).toBeNull();
    const participationBefore = await admin.query(
      'SELECT count(*)::int AS n FROM case_participants WHERE case_id=$1 AND person_id=$2',
      [f.caseId,f.targetPersonId]
    );
    expect(participationBefore.rows[0].n).toBe(0);

    await forceSceneNode(f, 'A4004');
    await admin.query(
      `UPDATE scene_node_states SET status='COMPLETED',completed_at=now(),revision=revision+1
        WHERE case_id=$1 AND node_code='A4004'`,
      [f.caseId]
    );
    const term = (value: string) => ({ state: 'VALUE', value });
    const terms = {
      purpose: term('共同减少无目的刷手机'),
      phoneUseRules: term('晚饭后使用 30 分钟'),
      executionPeriod: term('两周'),
      parentSupportMeasures: term('家长同步减少无目的使用'),
      supervisionMeasures: term('共同查看屏幕时间'),
      incentives: term('周末共同活动'),
      breachResponsibilities: term('复盘原因并调整'),
    };
    const draft = await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,`f12-unregistered-draft-${crypto.randomUUID()}`),
      payload:{
        expectedCaseVersion:f.caseVersion,
        adultPartyPersonId:f.manager.personId,
        childPartyPersonId:f.targetPersonId,
        sourceTemplateVersion:'phone-use-contract-v1',
        dependencyRefs:[],
        terms,
      },
    });
    expect(draft.statusCode,draft.body).toBe(201);
    expect(draft.json()).toMatchObject({
      status:'DRAFT',childPartyPersonId:f.targetPersonId,
      childParticipationId:null,childConfirmation:null,
    });

    const adult = await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,`f12-unregistered-parent-${crypto.randomUUID()}`),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(adult.statusCode,adult.body).toBe(200);
    expect(adult.json()).toMatchObject({
      status:'PENDING_CONFIRMATION',childParticipationId:null,childConfirmation:null,
    });
    const persisted = await admin.query(
      `SELECT status,child_participation_id,child_confirmation
         FROM digital_use_contract_versions WHERE case_id=$1 AND version=1`,
      [f.caseId]
    );
    expect(persisted.rows[0]).toEqual({
      status:'PENDING_CONFIRMATION',child_participation_id:null,child_confirmation:null,
    });
  });

  it('Slice 14 formal Contract requires independent party confirmations and activates atomically', async () => {
    const child = await loginWithLabel(app, `s14-contract-child-${crypto.randomUUID()}`);
    const f = await fixture('s14-contract', app, child);
    await admin.query(
      `INSERT INTO family_members(family_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [f.familyId,child.personId]
    );
    await forceSceneNode(f, 'A4004');
    await admin.query(
      `UPDATE scene_node_states SET status='COMPLETED',completed_at=now(),revision=revision+1
        WHERE case_id=$1 AND node_code='A4004'`,
      [f.caseId]
    );

    const term = (value: string) => ({ state: 'VALUE', value });
    const terms = {
      purpose: term('共同减少无目的刷手机'),
      phoneUseRules: term('晚饭后使用 30 分钟'),
      executionPeriod: term('两周'),
      parentSupportMeasures: term('家长同步减少无目的使用'),
      supervisionMeasures: term('共同查看屏幕时间'),
      incentives: term('周末共同活动'),
      breachResponsibilities: term('复盘原因并调整'),
    };
    const draft = await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-contract-draft'),
      payload:{
        expectedCaseVersion:f.caseVersion,
        adultPartyPersonId:f.manager.personId,
        childPartyPersonId:child.personId,
        sourceTemplateVersion:'phone-use-contract-v1',
        dependencyRefs:[],
        terms,
      },
    });
    expect(draft.statusCode,draft.body).toBe(201);
    expect(draft.json()).toMatchObject({
      version:1,draftRevision:1,status:'DRAFT',childParticipationId:null,
    });

    const adultKey=`s14-adult-confirm-${crypto.randomUUID()}`;
    const adult = await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:{...auth(f.manager.token),'idempotency-key':adultKey},
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(adult.statusCode,adult.body).toBe(200);
    expect(adult.json().status).toBe('PENDING_CONFIRMATION');
    expect(adult.json().parentConfirmation).toMatchObject({
      kind:'ADULT',
      personId:f.manager.personId,
      authorizationAction:'CASE_RESPOND_ASSESSMENT_SCENE',
    });
    expect(adult.json().childConfirmation).toBeNull();

    const adultDuplicate = await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,'s14-adult-confirm-duplicate'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(adultDuplicate.statusCode,adultDuplicate.body).toBe(200);
    expect(adultDuplicate.json().parentConfirmation.confirmedAt)
      .toBe(adult.json().parentConfirmation.confirmedAt);

    const beforeChild = await admin.query(
      `SELECT count(*)::int AS n FROM business_audit_events
        WHERE resource_id=$1 AND event_type='PHONE_USE_CONTRACT_CONFIRMED'
          AND metadata->>'party'='ADULT'`,
      [f.caseId]
    );
    expect(beforeChild.rows[0].n).toBe(1);

    const childBeforeParticipation = await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(child.token,`f12-child-before-participation-${crypto.randomUUID()}`),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(childBeforeParticipation.statusCode,childBeforeParticipation.body).toBe(422);
    expect(childBeforeParticipation.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');

    const participation = await admin.query<{ id: string }>(
      `INSERT INTO case_participants
         (family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$5,now())
       RETURNING id`,
      [f.familyId,f.caseId,child.personId,crypto.randomUUID().replaceAll('-','').repeat(2),f.manager.personId]
    );
    const wrongParticipation = await admin.query<{ id: string }>(
      `INSERT INTO case_participants
         (family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$3,now())
       RETURNING id`,
      [f.familyId,f.caseId,f.manager.personId,crypto.randomUUID().replaceAll('-','').repeat(2)]
    );
    const directChildBinding = (
      participationId:string,
      childConfirmation:Record<string,unknown>
    ) => withRlsTransaction(
      appPool,
      {
        familyId:f.familyId,
        accountId:child.accountId,
        personId:child.personId,
        purpose:'PHONE_USE_CONTRACT',
      },
      async (tx) => {
        await tx.query(
          `UPDATE digital_use_contract_versions
              SET child_participation_id=$2,
                  child_confirmation=$3::jsonb
            WHERE case_id=$1 AND version=1`,
          [f.caseId,participationId,JSON.stringify(childConfirmation)]
        );
      }
    );
    const validProvenance:Record<string,unknown> = {
      kind:'CHILD',
      personId:child.personId,
      participationId:participation.rows[0]!.id,
      authorizationAction:'PHONE_USE_CONTRACT_CONFIRM_SELF',
      draftRevision:1,
      confirmedAt:'2026-01-01T00:00:00.000Z',
    };
    for (const missing of ['kind','personId','participationId','authorizationAction'] as const) {
      const malformed={...validProvenance};
      delete malformed[missing];
      await expect(
        directChildBinding(participation.rows[0]!.id,malformed)
      ).rejects.toMatchObject({code:'23514'});
    }
    await expect(
      directChildBinding(wrongParticipation.rows[0]!.id,{
        ...validProvenance,
        participationId:wrongParticipation.rows[0]!.id,
      })
    ).rejects.toMatchObject({code:'23514'});
    const afterRejectedBindings = await admin.query(
      `SELECT child_participation_id,child_confirmation
         FROM digital_use_contract_versions
        WHERE case_id=$1 AND version=1`,
      [f.caseId]
    );
    expect(afterRejectedBindings.rows[0]).toEqual({
      child_participation_id:null,
      child_confirmation:null,
    });

    const childReadBeforeConfirm = await app.inject({
      method:'GET',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/current`,
      headers:auth(child.token),
    });
    expect(childReadBeforeConfirm.statusCode,childReadBeforeConfirm.body).toBe(200);
    expect(childReadBeforeConfirm.json()).toMatchObject({
      status:'PENDING_CONFIRMATION',childParticipationId:null,childConfirmation:null,
    });

    const childConfirm = await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(child.token,'s14-child-confirm'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(childConfirm.statusCode,childConfirm.body).toBe(200);
    expect(childConfirm.json().status).toBe('ACTIVE');
    expect(childConfirm.json().childParticipationId).toBe(participation.rows[0]!.id);
    expect(childConfirm.json().childConfirmation).toMatchObject({
      kind:'CHILD',
      personId:child.personId,
      participationId:participation.rows[0]!.id,
      authorizationAction:'PHONE_USE_CONTRACT_CONFIRM_SELF',
    });
    await expect(
      directChildBinding(wrongParticipation.rows[0]!.id,{
        ...validProvenance,
        participationId:wrongParticipation.rows[0]!.id,
      })
    ).rejects.toMatchObject({code:'23514'});
    const afterRejectedRebind = await admin.query(
      `SELECT child_participation_id,child_confirmation
         FROM digital_use_contract_versions
        WHERE case_id=$1 AND version=1`,
      [f.caseId]
    );
    expect(afterRejectedRebind.rows[0].child_participation_id)
      .toBe(participation.rows[0]!.id);
    expect(afterRejectedRebind.rows[0].child_confirmation).toMatchObject({
      kind:'CHILD',
      personId:child.personId,
      participationId:participation.rows[0]!.id,
      authorizationAction:'PHONE_USE_CONTRACT_CONFIRM_SELF',
    });

    const facts = await admin.query(
      `SELECT
        (SELECT count(*)::int FROM digital_use_contract_versions WHERE case_id=$1 AND status='ACTIVE') AS active,
        (SELECT count(*)::int FROM scene_artifacts WHERE case_id=$1 AND artifact_type='PHONE_USE_CONTRACT_DOCUMENT') AS documents,
        (SELECT status FROM scene_node_states WHERE case_id=$1 AND node_code='A4010') AS a4010,
        (SELECT status FROM scene_node_states WHERE case_id=$1 AND node_code='A4011') AS a4011`,
      [f.caseId]
    );
    expect(facts.rows[0]).toEqual({
      active:1,
      documents:1,
      a4010:'COMPLETED',
      a4011:'AVAILABLE',
    });

    const childRead = await app.inject({
      method:'GET',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/current`,
      headers:auth(child.token),
    });
    expect(childRead.statusCode,childRead.body).toBe(200);
    expect(childRead.json().id).toBe(childConfirm.json().id);

    const faq=await app.inject({
      method:'GET',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/faq`,
      headers:auth(f.manager.token),
    });
    expect(faq.statusCode,faq.body).toBe(409);
    expect(faq.json()).toMatchObject({
      code:'PHONE_USE_CONTRACT_CONTENT_STALE',
      message:'Professional Content authority unavailable',
    });

    const supportFaq=await respondSceneNode(
      f,'A4011',1,
      {
        action:'FAQ_VIEWED',
        topic:'CONTRACT_DURATION',
        contractVersionId:childConfirm.json().id,
        contractVersion:1,
      },
      `s14-support-faq-${crypto.randomUUID()}`
    );
    expect(supportFaq.statusCode,supportFaq.body).toBe(200);
    const supportState=await admin.query(
      `SELECT revision,status FROM scene_node_states
        WHERE case_id=$1 AND node_code='A4011'`,
      [f.caseId]
    );
    expect(supportState.rows[0]).toMatchObject({revision:2,status:'IN_PROGRESS'});

    const aiUnavailable=await respondSceneNode(
      f,'A4011',2,
      {
        action:'PERSONALIZED_AI_SUPPORT',
        prompt:'How should I discuss tonight?',
        contractVersionId:childConfirm.json().id,
        contractVersion:1,
      },
      `s14-support-ai-${crypto.randomUUID()}`
    );
    expect(aiUnavailable.statusCode,aiUnavailable.body).toBe(409);
    expect(aiUnavailable.json().code).toBe('DOWNSTREAM_AI_UNAVAILABLE');

    const reminderUnavailable=await respondSceneNode(
      f,'A4011',2,
      {
        action:'FOLLOWUP_REMINDER',
        contractVersionId:childConfirm.json().id,
        contractVersion:1,
      },
      `s14-support-reminder-${crypto.randomUUID()}`
    );
    expect(reminderUnavailable.statusCode,reminderUnavailable.body).toBe(409);
    expect(reminderUnavailable.json().code).toBe('PHONE_USE_FOLLOWUP_DOWNSTREAM_UNAVAILABLE');

    const beforeToolReentry=await admin.query(
      `SELECT status,draft_revision,phone_use_rules,parent_confirmation,child_confirmation
         FROM digital_use_contract_versions
        WHERE id=$1`,
      [childConfirm.json().id]
    );
    const catalogState=await admin.query(
      `SELECT revision,status FROM scene_node_states WHERE case_id=$1 AND node_code='A4004'`,
      [f.caseId]
    );
    expect(catalogState.rows[0].status).toBe('COMPLETED');

    const reenteredCatalog=await respondSceneNode(
      f,'A4004',catalogState.rows[0].revision,
      {tool:'INCENTIVE'},
      `s14-support-tool-reentry-${crypto.randomUUID()}`
    );
    expect(reenteredCatalog.statusCode,reenteredCatalog.body).toBe(200);
    const incentiveNode=await admin.query(
      `SELECT status FROM scene_node_states WHERE case_id=$1 AND node_code='A4007'`,
      [f.caseId]
    );
    expect(incentiveNode.rows[0].status).toBe('AVAILABLE');

    const afterToolReentry=await admin.query(
      `SELECT status,draft_revision,phone_use_rules,parent_confirmation,child_confirmation
         FROM digital_use_contract_versions
        WHERE id=$1`,
      [childConfirm.json().id]
    );
    expect(afterToolReentry.rows[0]).toEqual(beforeToolReentry.rows[0]);

    await admin.query(`UPDATE cases SET status='SAFETY_HOLD' WHERE id=$1`,[f.caseId]);
    const safetyBlocked=await respondSceneNode(
      f,'A4011',2,
      {
        action:'FAQ_VIEWED',
        topic:'CONTRACT_DURATION',
        contractVersionId:childConfirm.json().id,
        contractVersion:1,
      },
      `s14-support-safety-${crypto.randomUUID()}`
    );
    expect(safetyBlocked.statusCode,safetyBlocked.body).toBe(409);
    expect(safetyBlocked.json().code).toBe('SAFETY_HOLD_BLOCKED');

    const historical=await admin.query(
      `SELECT status,draft_revision,phone_use_rules,parent_confirmation,child_confirmation
         FROM digital_use_contract_versions WHERE id=$1`,
      [childConfirm.json().id]
    );
    expect(historical.rows[0]).toEqual(beforeToolReentry.rows[0]);
  });

  it('Slice 14 Contract idempotency, draft CAS and activation races converge without duplicate truth', async () => {
    const child=await loginWithLabel(app,`s14-races-child-${crypto.randomUUID()}`);
    const f = await fixture('s14-contract-races', app, child);
    await admin.query(
      `INSERT INTO family_members(family_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [f.familyId,child.personId]
    );
    const participation=await admin.query<{id:string}>(
      `INSERT INTO case_participants
         (family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$5,now())
       RETURNING id`,
      [f.familyId,f.caseId,child.personId,crypto.randomUUID().replaceAll('-','').repeat(2),f.manager.personId]
    );
    await forceSceneNode(f,'A4004');
    await admin.query(
      `UPDATE scene_node_states
          SET status='COMPLETED',completed_at=now(),revision=revision+1
        WHERE case_id=$1 AND node_code='A4004'`,
      [f.caseId]
    );
    const v=(value:string)=>({state:'VALUE' as const,value});
    const terms={
      purpose:v('p'),phoneUseRules:v('r'),executionPeriod:v('e'),
      parentSupportMeasures:v('s'),supervisionMeasures:v('m'),
      incentives:v('i'),breachResponsibilities:v('b'),
    };
    const draftPayload={
      expectedCaseVersion:f.caseVersion,
      adultPartyPersonId:f.manager.personId,
      childPartyPersonId:child.personId,
      childParticipationId:participation.rows[0]!.id,
      sourceTemplateVersion:'phone-use-contract-v1',
      dependencyRefs:[],
      terms,
    };
    const draftKey=`s14-races-draft-${crypto.randomUUID()}`;
    const first=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:{...auth(f.manager.token),'idempotency-key':draftKey},payload:draftPayload,
    });
    expect(first.statusCode,first.body).toBe(201);
    const replay=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:{...auth(f.manager.token),'idempotency-key':draftKey},payload:draftPayload,
    });
    expect(replay.statusCode,replay.body).toBe(201);
    expect(replay.json().id).toBe(first.json().id);

    const mismatch=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:{...auth(f.manager.token),'idempotency-key':draftKey},
      payload:{...draftPayload,terms:{...terms,phoneUseRules:v('different')}},
    });
    expect(mismatch.statusCode,mismatch.body).toBe(409);
    expect(mismatch.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    // A fresh, otherwise valid request with no material change is not a saved correction.
    // The independent full-case HTTP journey also covers v3 with an earlier version still active.
    const patchDraft = (key: string, revision: number, nextTerms: typeof terms) => app.inject({
      method: 'PATCH', url: `/api/v1/cases/${f.caseId}/digital-use/contract/drafts/1`,
      headers: commandHeaders(f.manager.token, key),
      payload: { expectedCaseVersion: f.caseVersion, expectedDraftRevision: revision, terms: nextTerms, dependencyRefs: [] },
    });
    const row = async () => (await admin.query(
      'SELECT to_jsonb(v) AS snapshot FROM digital_use_contract_versions v WHERE v.id=$1',
      [first.json().id],
    )).rows[0]!.snapshot;
    const orderedDifferently = { ...terms, purpose: { value: terms.purpose.value, state: terms.purpose.state } };
    const beforeUnchanged = await row();
    const unchangedKey = `s12-no-change-${crypto.randomUUID()}`;
    const unchanged = await patchDraft(unchangedKey, 1, orderedDifferently);
    expect(unchanged.statusCode, unchanged.body).toBe(422);
    expect(unchanged.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
    expect(await row()).toEqual(beforeUnchanged);
    const patchPayload={
      expectedCaseVersion:f.caseVersion,
      expectedDraftRevision:1,
      dependencyRefs:[],
      terms:{...terms,phoneUseRules:v('race winner')},
    };
    const [patchA,patchB]=await Promise.all([
      app.inject({
        method:'PATCH',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts/1`,
        headers:commandHeaders(f.manager.token,'s14-races-patch-a'),payload:patchPayload,
      }),
      app.inject({
        method:'PATCH',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts/1`,
        headers:commandHeaders(f.manager.token,'s14-races-patch-b'),payload:patchPayload,
      }),
    ]);
    expect([patchA.statusCode,patchB.statusCode].sort()).toEqual([200,409]);
    const patchLoser=patchA.statusCode===409?patchA:patchB;
    expect(patchLoser.json().code).toBe('PHONE_USE_CONTRACT_STALE_REVISION');

    const childKey=`s14-races-child-confirm-${crypto.randomUUID()}`;
    const childPending=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:{...auth(child.token),'idempotency-key':childKey},
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:2},
    });
    expect(childPending.statusCode,childPending.body).toBe(200);
    expect(childPending.json().status).toBe('PENDING_CONFIRMATION');
    expect(childPending.json().parentConfirmation).toBeNull();
    const singleSignature = await row();
    const noSignedChange = await patchDraft(crypto.randomUUID(), 2, patchPayload.terms);
    expect(noSignedChange.statusCode, noSignedChange.body).toBe(422);
    expect(noSignedChange.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
    expect(await row()).toEqual(singleSignature);
    const staleDespiteMatchingMaterials = await patchDraft(crypto.randomUUID(), 1, patchPayload.terms);
    expect(staleDespiteMatchingMaterials.statusCode, staleDespiteMatchingMaterials.body).toBe(409);
    expect(staleDespiteMatchingMaterials.json().code).toBe('PHONE_USE_CONTRACT_STALE_REVISION');


    const adultRequest=(key:string)=>app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,key),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:2},
    });
    const [adultA,adultB]=await Promise.all([
      adultRequest('s14-races-adult-a'),
      adultRequest('s14-races-adult-b'),
    ]);
    expect([adultA.statusCode,adultB.statusCode]).toEqual([200,200]);
    expect(adultA.json().status).toBe('ACTIVE');
    expect(adultB.json().status).toBe('ACTIVE');
    expect(adultA.json().id).toBe(adultB.json().id);

    const childReplay=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:{...auth(child.token),'idempotency-key':childKey},
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:2},
    });
    expect(childReplay.statusCode,childReplay.body).toBe(200);
    expect(childReplay.json()).toEqual(childPending.json());

    const childMismatch=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:{...auth(child.token),'idempotency-key':childKey},
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:3},
    });
    expect(childMismatch.statusCode,childMismatch.body).toBe(409);
    expect(childMismatch.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const truth=await admin.query(
      `SELECT
        (SELECT count(*)::int FROM digital_use_contract_versions WHERE case_id=$1 AND status='ACTIVE') AS active,
        (SELECT count(*)::int FROM scene_artifacts WHERE case_id=$1 AND artifact_type='PHONE_USE_CONTRACT_DOCUMENT') AS documents,
        (SELECT count(*)::int FROM business_audit_events WHERE resource_id=$1 AND event_type='PHONE_USE_CONTRACT_CONFIRMED' AND metadata->>'party'='ADULT') AS adult_confirms,
        (SELECT count(*)::int FROM business_audit_events WHERE resource_id=$1 AND event_type='PHONE_USE_CONTRACT_CONFIRMED' AND metadata->>'party'='CHILD') AS child_confirms`,
      [f.caseId]
    );
    expect(truth.rows[0]).toEqual({active:1,documents:1,adult_confirms:1,child_confirms:1});
  });

  it('R3 blocks UNDER_14 Contract processing even with onboarding guardian consent', async () => {
    const child=await loginWithLabel(app,`s14-consent-missing-child-${crypto.randomUUID()}`);
    const f = await fixture('s14-consent-missing', app, child);
    await admin.query(
      `INSERT INTO family_members(family_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [f.familyId,child.personId]
    );
    await makeUnder14Consent(f,child);
    const p=await admin.query<{id:string}>(
      `INSERT INTO case_participants
        (family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$5,now()) RETURNING id`,
      [f.familyId,f.caseId,child.personId,crypto.randomUUID().replaceAll('-','').repeat(2),f.manager.personId]
    );
    await forceSceneNode(f,'A4004');
    await admin.query(
      `UPDATE scene_node_states
          SET status='COMPLETED',completed_at=now(),revision=revision+1
        WHERE case_id=$1 AND node_code='A4004'`,
      [f.caseId]
    );
    const v=(value:string)=>({state:'VALUE',value});
    const terms={
      purpose:v('p'),phoneUseRules:v('r'),executionPeriod:v('e'),
      parentSupportMeasures:v('s'),supervisionMeasures:v('m'),
      incentives:v('i'),breachResponsibilities:v('b'),
    };
    const blocked=await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-consent-missing-draft'),
      payload:{
        expectedCaseVersion:f.caseVersion,
        adultPartyPersonId:f.manager.personId,
        childPartyPersonId:child.personId,
        childParticipationId:p.rows[0]!.id,
        sourceTemplateVersion:'phone-use-contract-v1',
        dependencyRefs:[],
        terms,
      },
    });
    expect(blocked.statusCode,blocked.body).toBe(409);
    expect(blocked.json().code).toBe('COMPLIANCE_BLOCKED');
    const rows=await admin.query(
      `SELECT count(*)::int AS n FROM digital_use_contract_versions WHERE case_id=$1`,
      [f.caseId]
    );
    expect(rows.rows[0].n).toBe(0);
  });

  it('Slice 14 Consent revoked before Contract commit blocks confirmation with zero success write', async () => {
    const child=await loginWithLabel(app,`s14-consent-revoked-before-commit-child-${crypto.randomUUID()}`);
    const f = await fixture('s14-consent-revoked-before-commit', app, child);
    await admin.query(
      `INSERT INTO family_members(family_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [f.familyId,child.personId]
    );
    const p=await admin.query<{id:string}>(
      `INSERT INTO case_participants
        (family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$5,now()) RETURNING id`,
      [f.familyId,f.caseId,child.personId,crypto.randomUUID().replaceAll('-','').repeat(2),f.manager.personId]
    );
    await forceSceneNode(f,'A4004');
    await admin.query(
      `UPDATE scene_node_states
          SET status='COMPLETED',completed_at=now(),revision=revision+1
        WHERE case_id=$1 AND node_code='A4004'`,
      [f.caseId]
    );
    const v=(value:string)=>({state:'VALUE',value});
    const terms={
      purpose:v('p'),phoneUseRules:v('r'),executionPeriod:v('e'),
      parentSupportMeasures:v('s'),supervisionMeasures:v('m'),
      incentives:v('i'),breachResponsibilities:v('b'),
    };
    const draft=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-consent-revoked-before-commit-draft'),
      payload:{
        expectedCaseVersion:f.caseVersion,adultPartyPersonId:f.manager.personId,
        childPartyPersonId:child.personId,childParticipationId:p.rows[0]!.id,
        sourceTemplateVersion:'phone-use-contract-v1',dependencyRefs:[],terms,
      },
    });
    expect(draft.statusCode,draft.body).toBe(201);

    const consent=await makeUnder14Consent(f,child);
    await revokeUnder14Consent(f,child,consent.consentId,consent.noticeHash);

    const blocked=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,'s14-consent-revoked-before-commit-confirm'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(blocked.statusCode,blocked.body).toBe(409);
    expect(blocked.json().code).toBe('COMPLIANCE_BLOCKED');

    const truth=await admin.query(
      `SELECT status,parent_confirmation,child_confirmation
         FROM digital_use_contract_versions WHERE case_id=$1 AND version=1`,
      [f.caseId]
    );
    expect(truth.rows).toEqual([{status:'DRAFT',parent_confirmation:null,child_confirmation:null}]);
    const residue=await admin.query(
      `SELECT
         (SELECT count(*)::int FROM scene_artifacts WHERE case_id=$1 AND artifact_type='PHONE_USE_CONTRACT_DOCUMENT') AS documents,
         (SELECT count(*)::int FROM business_audit_events
           WHERE resource_id=$1 AND event_type IN ('PHONE_USE_CONTRACT_CONFIRMED','PHONE_USE_CONTRACT_ACTIVATED')) AS success_audits`,
      [f.caseId]
    );
    expect(residue.rows[0]).toEqual({documents:0,success_audits:0});
  });

  it('Slice 14 Consent revocation blocks future support but preserves historical ACTIVE Contract truth', async () => {
    const child=await loginWithLabel(app,`s14-consent-revoked-child-${crypto.randomUUID()}`);
    const f = await fixture('s14-consent-revoked', app, child);
    await admin.query(
      `INSERT INTO family_members(family_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [f.familyId,child.personId]
    );
    const p=await admin.query<{id:string}>(
      `INSERT INTO case_participants
        (family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$5,now()) RETURNING id`,
      [f.familyId,f.caseId,child.personId,crypto.randomUUID().replaceAll('-','').repeat(2),f.manager.personId]
    );
    await forceSceneNode(f,'A4004');
    await admin.query(
      `UPDATE scene_node_states
          SET status='COMPLETED',completed_at=now(),revision=revision+1
        WHERE case_id=$1 AND node_code='A4004'`,
      [f.caseId]
    );
    const v=(value:string)=>({state:'VALUE',value});
    const terms={
      purpose:v('p'),phoneUseRules:v('r'),executionPeriod:v('e'),
      parentSupportMeasures:v('s'),supervisionMeasures:v('m'),
      incentives:v('i'),breachResponsibilities:v('b'),
    };
    const draft=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-consent-revoked-draft'),
      payload:{
        expectedCaseVersion:f.caseVersion,adultPartyPersonId:f.manager.personId,
        childPartyPersonId:child.personId,childParticipationId:p.rows[0]!.id,
        sourceTemplateVersion:'phone-use-contract-v1',dependencyRefs:[],terms,
      },
    });
    expect(draft.statusCode,draft.body).toBe(201);
    const adult=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,'s14-consent-revoked-adult'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(adult.statusCode,adult.body).toBe(200);
    const childConfirm=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(child.token,'s14-consent-revoked-child-confirm'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(childConfirm.statusCode,childConfirm.body).toBe(200);
    expect(childConfirm.json().status).toBe('ACTIVE');

    const consent=await makeUnder14Consent(f,child);
    await revokeUnder14Consent(f,child,consent.consentId,consent.noticeHash);

    const blocked=await app.inject({
      method:'GET',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/faq`,
      headers:auth(f.manager.token),
    });
    expect(blocked.statusCode,blocked.body).toBe(409);
    expect(blocked.json().code).toBe('COMPLIANCE_BLOCKED');
    const blockedEntry=await app.inject({method:'GET',url:'/api/v1/cases/'+f.caseId+'/digital-use/review-entry/A5002',headers:auth(f.manager.token)});
    expect(blockedEntry.statusCode,blockedEntry.body).toBe(409);
    expect(blockedEntry.json().code).toBe('COMPLIANCE_BLOCKED');
    expect(blockedEntry.headers['cache-control']).toBe('private, no-store');


    const history=await admin.query(
      `SELECT status,activated_at,superseded_at
         FROM digital_use_contract_versions
        WHERE case_id=$1 AND version=1`,
      [f.caseId]
    );
    expect(history.rows[0].status).toBe('ACTIVE');
    expect(history.rows[0].activated_at).not.toBeNull();
    expect(history.rows[0].superseded_at).toBeNull();
    const docs=await admin.query(
      `SELECT count(*)::int AS n FROM scene_artifacts
        WHERE case_id=$1 AND artifact_type='PHONE_USE_CONTRACT_DOCUMENT'`,
      [f.caseId]
    );
    expect(docs.rows[0].n).toBe(1);
  });

  it('Slice 14 activation fault rolls child confirmation back with Scene/Contract truth', async () => {
    const child = await loginWithLabel(app, `s14-fault-child-${crypto.randomUUID()}`);
    const f = await fixture('s14-contract-fault', app, child);
    await admin.query(`INSERT INTO family_members(family_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,[f.familyId,child.personId]);
    const p=await admin.query<{id:string}>(
      `INSERT INTO case_participants(family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$5,now()) RETURNING id`,
      [f.familyId,f.caseId,child.personId,crypto.randomUUID().replaceAll('-','').repeat(2),f.manager.personId]
    );
    await forceSceneNode(f,'A4004');
    await admin.query(`UPDATE scene_node_states SET status='COMPLETED',completed_at=now(),revision=revision+1 WHERE case_id=$1 AND node_code='A4004'`,[f.caseId]);
    const v=(value:string)=>({state:'VALUE',value});
    const terms={purpose:v('p'),phoneUseRules:v('r'),executionPeriod:v('e'),parentSupportMeasures:v('s'),supervisionMeasures:v('m'),incentives:v('i'),breachResponsibilities:v('b')};
    const draft=await app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,headers:commandHeaders(f.manager.token,'s14-fault-draft'),payload:{expectedCaseVersion:f.caseVersion,adultPartyPersonId:f.manager.personId,childPartyPersonId:child.personId,childParticipationId:p.rows[0]!.id,sourceTemplateVersion:'phone-use-contract-v1',dependencyRefs:[],terms}});
    expect(draft.statusCode,draft.body).toBe(201);
    const adult=await app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,headers:commandHeaders(f.manager.token,'s14-fault-adult'),payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1}});
    expect(adult.statusCode,adult.body).toBe(200);

    const cleanup=await installFaultTrigger({
      table:'scene_artifacts',timing:'BEFORE',event:'INSERT',
      condition:`NEW.case_id='${f.caseId}'::uuid AND NEW.artifact_type='PHONE_USE_CONTRACT_DOCUMENT'`,
      label:'s14_contract_document',
    });
    try{
      const failed=await app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,headers:commandHeaders(child.token,'s14-fault-child'),payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1}});
      expect(failed.statusCode).toBe(500);
    }finally{await cleanup();}

    const rolled=await admin.query(
      `SELECT status,parent_confirmation IS NOT NULL AS parent_ok,child_confirmation IS NOT NULL AS child_ok,activated_at
         FROM digital_use_contract_versions WHERE case_id=$1 AND version=1`,
      [f.caseId]
    );
    expect(rolled.rows[0]).toMatchObject({
      status:'PENDING_CONFIRMATION',parent_ok:true,child_ok:false,activated_at:null,
    });
    const scene=await admin.query(
      `SELECT status FROM scene_node_states WHERE case_id=$1 AND node_code='A4010'`,
      [f.caseId]
    );
    expect(scene.rows[0].status).toBe('AVAILABLE');
    const docs=await admin.query(`SELECT count(*)::int AS n FROM scene_artifacts WHERE case_id=$1 AND artifact_type='PHONE_USE_CONTRACT_DOCUMENT'`,[f.caseId]);
    expect(docs.rows[0].n).toBe(0);

    const retry=await app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,headers:commandHeaders(child.token,'s14-fault-child-retry'),payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1}});
    expect(retry.statusCode,retry.body).toBe(200);
    expect(retry.json().status).toBe('ACTIVE');
  });

  it('Slice 14 A4012 keeps old ACTIVE truth until the replacement is independently reconfirmed', async () => {
    const child = await loginWithLabel(app, `s14-revision-child-${crypto.randomUUID()}`);
    const managerLoginCode = `du-hard-s14-revision-${crypto.randomUUID()}`;
    const managerSession = await login(app, managerLoginCode);
    const f = await fixture('s14-revision', app, child, managerSession);
    const url = `/api/v1/cases/${f.caseId}/digital-use/contract/current/versions`;
    const readVersions = (token: string) => app.inject({
      method: 'GET', url, headers: auth(token),
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const optIn = '?include=CHILD_CONFIRMATION_CONTEXT';
    async function readChildChoice() {
      const response = await fetch(origin + url + optIn, { headers: auth(child.token) });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      return response.json();
    }
    function signAsChild(choice: { expectedCaseVersion: number; openRevision: { version: number; draftRevision: number } },
      headers = commandHeaders(child.token, 's14-child-context')) {
      return fetch(`${origin}/api/v1/cases/${f.caseId}/digital-use/contract/${choice.openRevision.version}/confirm`, {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          expectedCaseVersion: choice.expectedCaseVersion, expectedDraftRevision: choice.openRevision.draftRevision,
        }),
      });
    }
    const initial = await readVersions(f.manager.token);
    expect(initial.statusCode, initial.body).toBe(404);
    expect(initial.json().code).toBe('PHONE_USE_CONTRACT_NOT_FOUND');
    await admin.query(`INSERT INTO family_members(family_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,[f.familyId,child.personId]);
    const p=await admin.query<{id:string}>(
      `INSERT INTO case_participants(family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$5,now()) RETURNING id`,
      [f.familyId,f.caseId,child.personId,crypto.randomUUID().replaceAll('-','').repeat(2),f.manager.personId]
    );
    await forceSceneNode(f,'A4004');
    await admin.query(`UPDATE scene_node_states SET status='COMPLETED',completed_at=now(),revision=revision+1 WHERE case_id=$1 AND node_code='A4004'`,[f.caseId]);
    const v=(value:string)=>({state:'VALUE',value});
    const terms={purpose:v('p'),phoneUseRules:v('r'),executionPeriod:v('e'),parentSupportMeasures:v('s'),supervisionMeasures:v('m'),incentives:v('i'),breachResponsibilities:v('b')};
    const draft=await app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,headers:commandHeaders(f.manager.token,'s14-rev-draft'),payload:{expectedCaseVersion:f.caseVersion,adultPartyPersonId:f.manager.personId,childPartyPersonId:child.personId,childParticipationId:p.rows[0]!.id,sourceTemplateVersion:'phone-use-contract-v1',dependencyRefs:[],terms}});
    expect(draft.statusCode,draft.body).toBe(201);
    const initialDraftRead = await readVersions(f.manager.token);
    expect(initialDraftRead.statusCode, initialDraftRead.body).toBe(200);
    expect(initialDraftRead.json()).toEqual({ activeVersion: null, openRevision: draft.json() });

    const firstChoice = await readChildChoice();
    expect(firstChoice.expectedCaseVersion).toBe(f.caseVersion);
    expect(firstChoice.openRevision).toMatchObject({ version: 1, draftRevision: 1 });
    const firstKey = commandHeaders(child.token, 's14-rev-child');
    const childResponse = await signAsChild(firstChoice, firstKey);
    expect(childResponse.status).toBe(200);
    const firstChildReceipt = await childResponse.json();
    expect(firstChildReceipt.status).toBe('PENDING_CONFIRMATION');
    const signedView = await readChildChoice();
    expect(signedView).toEqual({ activeVersion: null, openRevision: firstChildReceipt, expectedCaseVersion: null });
    const firstReplay = await signAsChild(firstChoice, firstKey);
    expect(firstReplay.status).toBe(200);
    expect(await firstReplay.json()).toEqual(firstChildReceipt);
    const adult = await app.inject({
      method: 'POST', url: `/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers: commandHeaders(f.manager.token, 's14-rev-adult'),
      payload: { expectedCaseVersion: f.caseVersion, expectedDraftRevision: 1 },
    });
    expect(adult.statusCode, adult.body).toBe(200);
    expect((await readChildChoice()).expectedCaseVersion).toBeNull();
    const active1=await admin.query(`SELECT id,status FROM digital_use_contract_versions WHERE case_id=$1 AND version=1`,[f.caseId]);
    expect(active1.rows[0].status).toBe('ACTIVE');

    const [r1,r2]=await Promise.all([
      app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/revise`,headers:commandHeaders(f.manager.token,'s14-rev-a'),payload:{expectedCaseVersion:f.caseVersion,expectedActiveDraftRevision:1,updateTrigger:'PERIOD_COMPLETE',updateReason:'Execution period completed'}}),
      app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/revise`,headers:commandHeaders(f.manager.token,'s14-rev-b'),payload:{expectedCaseVersion:f.caseVersion,expectedActiveDraftRevision:1,updateTrigger:'PERIOD_COMPLETE',updateReason:'Execution period completed'}}),
    ]);
    expect([r1.statusCode,r2.statusCode].sort()).toEqual([201,409]);

    const readLegacyCurrent = () => app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/digital-use/contract/current`,
      headers: auth(f.manager.token),
    });
    const legacyAfterDraft = await readLegacyCurrent();
    expect(legacyAfterDraft.statusCode, legacyAfterDraft.body).toBe(200);
    expect(legacyAfterDraft.json()).toEqual((r1.statusCode === 201 ? r1 : r2).json());

    const expectVersions = async (
      token: string, active: object, openRevision: object | null,
    ) => {
      const read = await readVersions(token);
      expect(read.statusCode, read.body).toBe(200);
      expect(read.json()).toEqual({
        activeVersion: { contract: active, execution: { status: 'EXECUTABLE' } },
        openRevision,
      });
    };

    const endpoint=origin+'/api/v1/cases/'+f.caseId+'/scene/nodes/A4011';
    type Ref={id:string;version:number};
    const view=(v:Ref,token=f.manager.token)=>fetch(endpoint+'?view=OWN_EXECUTION_FEEDBACK&contractVersionId='+v.id+'&contractVersion='+v.version,{headers:auth(token)});
    const items=async (v:Ref)=>{
      const result=await view(v);
      expect(result.status).toBe(200);
      expect(result.headers.get('cache-control')).toBe('private, no-store');
      const body=await result.json();
      expect(body).toMatchObject({contractVersionId:v.id,contractVersion:v.version});
      return body.items;
    };
    const submit=async(v:Ref,note:string,key=crypto.randomUUID(),token=f.manager.token,extra={})=>{
      const detail=await fetch(endpoint,{headers:auth(f.manager.token)});
      expect(detail.status).toBe(200);
      const node=await detail.json();
      expect(JSON.stringify(node)).not.toContain('synthetic-a4011-');
      return fetch(endpoint+'/responses',{method:'POST',headers:{...auth(token),'idempotency-key':key,'content-type':'application/json'},
       body:JSON.stringify({expectedCaseVersion:f.caseVersion,expectedNodeRevision:node.node.revision,targetPersonId:f.targetPersonId,
        response:{action:'EXECUTION_FEEDBACK',contractVersionId:v.id,contractVersion:v.version,note,...extra}})});
    };
    const initialRef={id:active1.rows[0].id,version:1};
    const firstKeyFeedback=crypto.randomUUID();
    const firstText='synthetic-a4011-before-login';
    expect(await items(initialRef)).toEqual([]);
    const records=await Promise.all([submit(initialRef,firstText,firstKeyFeedback),submit(initialRef,firstText,firstKeyFeedback)]);
    for(const response of records){
      const raw=await response.text();
      expect(response.status,raw.slice(0,125)).toBe(200);
      expect(raw).not.toContain(firstText);
    }
    expect((await submit(initialRef,'different',firstKeyFeedback)).status).toBe(409);
    expect((await submit(initialRef,'   ')).status).toBe(422);
    expect((await submit(initialRef,'📝'.repeat(2001))).status).toBe(422);
    for (const invalidQuery of [
      '?view=OWN_EXECUTION_FEEDBACK',
      '?contractVersionId=' + initialRef.id + '&contractVersion=1',
      '?view=OWN_EXECUTION_FEEDBACK&contractVersionId=' + initialRef.id + '&contractVersion=01',
    ]) {
      const denied = await fetch(endpoint + invalidQuery, { headers: auth(f.manager.token) });
      expect(denied.status).toBe(422);
      expect(await denied.text()).not.toContain(firstText);
    }
    expect((await submit(initialRef,'forged',crypto.randomUUID(),f.manager.token,{authorId:child.personId})).status).toBe(422);
    expect((await submit(legacyAfterDraft.json(),'draft')).status).toBe(409);
    expect((await view(legacyAfterDraft.json())).status).toBe(409);
    expect((await view(initialRef,child.token)).status).toBe(404);
    expect((await submit(initialRef,'child',crypto.randomUUID(),child.token)).status).toBe(404);
    const priorLogin=await items(initialRef);
    expect(priorLogin).toEqual([{id:expect.any(String),note:firstText,recordedAt:expect.any(String)}]);

    // Closed policies are immutable. Restore processing only through a successor.
    async function restoreFeedbackPolicy(policyId: string) {
      const { rows: [closed] } = await admin.query(
        'SELECT policy_version, effective_until FROM compliance_feature_policies WHERE id=$1', [policyId]);
      await migrator.query(`SELECT app.publish_compliance_feature_policy(
        'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,$1,
        'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
        'Restore after A4011 deadline competition','evidence://slice12/a4011-release',
        greatest(now(), $2::timestamptz),'migration:slice12-feedback-recovery')`,
        [closed.policy_version + 1, closed.effective_until]);
    }

    // Delay the exact real SQL read or replay after the service has authorized
    // and signed it. A stale transaction_timestamp must not release the result.
    async function blockedPastCutoff(action: () => Promise<Response>) {
      const blocker = await admin.connect();
      let pending: Promise<Response> | undefined;
      let policyId: string | undefined;
      try {
        await blocker.query('BEGIN');
        await blocker.query('LOCK TABLE app.a4011_own_execution_feedback IN ACCESS EXCLUSIVE MODE');
        const { rows: [owner] } = await blocker.query('SELECT pg_backend_pid() AS pid');
        const { rows: [policy] } = await admin.query(
          `UPDATE compliance_feature_policies SET effective_until=clock_timestamp()+interval '1600 milliseconds'
            WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND feature_contract_revision='v1'
              AND effective_until IS NULL RETURNING id, effective_until`);
        policyId = policy.id;
        pending = action();
        await vi.waitFor(async () => {
          const { rows: [state] } = await admin.query(
            `SELECT clock_timestamp() < $2 AS live, EXISTS (
               SELECT FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))
                 AND query LIKE '%app.a4011_access_own_feedback%') AS waiting`,
            [owner.pid, policy.effective_until]);
          expect(state).toEqual({ live: true, waiting: true });
        }, { interval: 20, timeout: 1400 });
        await blocker.query('SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp()))+0.05)',
          [policy.effective_until]);
        await blocker.query('COMMIT');
        const result = await pending;
        expect(result.status).toBe(409);
        expect(await result.json()).toMatchObject({ code: 'COMPLIANCE_BLOCKED' });
      } finally {
        await blocker.query('ROLLBACK').finally(() => blocker.release());
        if (pending) await Promise.allSettled([pending]);
        if (policyId) await restoreFeedbackPolicy(policyId);
      }
    }
    await blockedPastCutoff(() => view(initialRef));
    await blockedPastCutoff(() => submit(initialRef, firstText, firstKeyFeedback));

    // A deferred trigger executes after the write statement and before the
    // real settlement check. Prove that both cutoff errors escape COMMIT
    // as typed denials and roll back the entry and the generic receipt.
    const deferred = 'a4011_0cutoff_' + crypto.randomUUID().replaceAll('-', '');
    await admin.query(`CREATE FUNCTION ${deferred}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_sleep(greatest(0, extract(epoch FROM
          least(NEW.session_expires_at, NEW.policy_expires_at) - clock_timestamp())) + 0.05);
        RETURN NULL;
      END $$;
      CREATE CONSTRAINT TRIGGER ${deferred} AFTER INSERT ON app.a4011_own_execution_feedback
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
        WHEN (NEW.case_id='${f.caseId}'::uuid) EXECUTE FUNCTION ${deferred}()`);
    try {
      for (const policyFirst of [false, true]) {
        const key = crypto.randomUUID();
        const { rows: [clock] } = await admin.query(
          'SELECT session_epoch, extract(epoch FROM clock_timestamp())::float8 AS now FROM accounts WHERE id=$1',
          [f.manager.accountId]);
        const cutoff = clock.now + 1.5;
        const shortSession = signToken({ accountId: f.manager.accountId, epoch: clock.session_epoch,
          exp: policyFirst ? cutoff + 4 : cutoff }, process.env['SESSION_SECRET']!);
        let policyId: string | undefined;
        try {
          if (policyFirst) {
            const { rows: [policy] } = await admin.query(
              `UPDATE compliance_feature_policies SET effective_until=to_timestamp($1)
                WHERE feature_code='DIGITAL_USE_ASSESSMENT_RUNTIME' AND feature_contract_revision='v1'
                  AND effective_until IS NULL RETURNING id`, [cutoff]);
            policyId = policy.id;
          }
          const denied = await submit(initialRef, 'synthetic-a4011-deferred', key, shortSession);
          expect(denied.status).toBe(policyFirst ? 409 : 401);
          expect(await denied.json()).toMatchObject({ code: policyFirst ? 'COMPLIANCE_BLOCKED' : 'UNAUTHENTICATED' });
          const { rows: [state] } = await admin.query(
            `SELECT clock_timestamp()>=to_timestamp($1) AS expired,
              EXISTS(SELECT FROM app.a4011_own_execution_feedback WHERE account_id=$2 AND key_bytes=convert_to($3,'UTF8')) AS private_row,
              EXISTS(SELECT FROM idempotency_keys WHERE actor_account_id=$2 AND idempotency_key=$3) AS receipt`,
            [cutoff, f.manager.accountId, key]);
          expect(state).toEqual({ expired: true, private_row: false, receipt: false });
        } finally {
          if (policyId) await restoreFeedbackPolicy(policyId);
        }
      }
    } finally {
      await admin.query(`DROP TRIGGER ${deferred} ON app.a4011_own_execution_feedback; DROP FUNCTION ${deferred}()`);
    }
    expect(await items(initialRef)).toEqual(priorLogin);

    const reentered = await login(app, managerLoginCode);
    expect(reentered).toMatchObject({ accountId: f.manager.accountId, personId: f.manager.personId });
    expect(reentered.token).not.toBe(f.manager.token);
    f.manager = reentered;

    expect(await items(initialRef)).toEqual(priorLogin);
    expect((await submit(initialRef,firstText,firstKeyFeedback)).status).toBe(200);
    expect(await items(initialRef)).toEqual(priorLogin);

    const activeDraftView = await readVersions(reentered.token);
    expect(activeDraftView.statusCode, activeDraftView.body).toBe(200);
    const v1 = activeDraftView.json().activeVersion.contract;
    expect(v1).toMatchObject({
      id: active1.rows[0].id, familyId: f.familyId, caseId: f.caseId,
      version: 1, draftRevision: 1, status: 'ACTIVE', reviewState: 'CURRENT',
      parentConfirmation: { accountId: f.manager.accountId, personId: f.manager.personId },
      childConfirmation: { accountId: child.accountId, personId: child.personId },
    });
    await expectVersions(f.manager.token, v1, legacyAfterDraft.json());
    await expectVersions(child.token, v1, legacyAfterDraft.json());
    const outside = await fixture('s14-current-versions-outsider');
    const outsideRead = await readVersions(outside.manager.token);
    expect(outsideRead.statusCode, outsideRead.body).toBe(404);
    expect(outsideRead.json()).toEqual({ code: 'PHONE_USE_CONTRACT_NOT_FOUND', message: 'PHONE_USE_CONTRACT_NOT_FOUND' });


    const pending=await admin.query(
      `SELECT version,status,supersedes_id,parent_confirmation,child_confirmation
         FROM digital_use_contract_versions WHERE case_id=$1 ORDER BY version`,
      [f.caseId]
    );
    expect(pending.rows).toHaveLength(2);
    expect(pending.rows[0]).toMatchObject({version:1,status:'ACTIVE'});
    expect(pending.rows[1]).toMatchObject({
      version:2,status:'DRAFT',supersedes_id:active1.rows[0].id,parent_confirmation:null,child_confirmation:null,
    });


    expect((await view(initialRef,outside.manager.token)).status).toBe(404);

    // Change only the bindings of two isolated synthetic identities. Keep
    // both Bearers valid and both Families intact to distinguish a stale
    // Account from a new Account that now resolves to the signing Person.
    const preSwap = await fetch(endpoint, { headers: auth(f.manager.token) });
    expect(preSwap.status).toBe(200);
    const originalRevision = (await preSwap.json()).node.revision;
    const signingPerson = f.manager.personId;
    const signingAccount = f.manager.accountId;
    const otherPerson = outside.manager.personId;
    const otherAccount = outside.manager.accountId;
    const storedFeedback = async () => (await admin.query(
      `SELECT id, account_id, author_id, contract_id, version, key_bytes, note, recorded_at
         FROM app.a4011_own_execution_feedback WHERE case_id=$1 ORDER BY id`, [f.caseId])).rows;
    const beforeSwap = await storedFeedback();
    expect(beforeSwap).toEqual([expect.objectContaining({
      id: priorLogin[0].id, account_id: signingAccount, author_id: signingPerson, contract_id: v1.id,
      version: 1, key_bytes: Buffer.from(firstKeyFeedback, 'utf8'), note: firstText,
    })]);
    async function swapFixtureAccounts(first: string, second: string) {
      const tx = await admin.connect();
      try {
        await tx.query('BEGIN');
        const detached = await tx.query(
          `UPDATE persons SET account_id=NULL WHERE (id=$1 AND account_id=$2) OR (id=$3 AND account_id=$4)`,
          [signingPerson, first, otherPerson, second]);
        expect(detached.rowCount).toBe(2);
        const rebound = await tx.query(
          `UPDATE persons SET account_id=CASE WHEN id=$1 THEN $2::uuid ELSE $4::uuid END
           WHERE id IN ($1,$3) AND account_id IS NULL`, [signingPerson, second, otherPerson, first]);
        expect(rebound.rowCount).toBe(2);
        await tx.query('COMMIT');
      } catch (error) {
        await tx.query('ROLLBACK');
        throw error;
      } finally {
        tx.release();
      }
    }
    await swapFixtureAccounts(signingAccount, otherAccount);
    try {
      for (const token of [f.manager.token, outside.manager.token]) {
        const denied = await view(initialRef, token);
        expect(denied.status).toBe(404);
        expect(await denied.text()).not.toContain(firstText);
        for (const key of [firstKeyFeedback, crypto.randomUUID()]) {
          const refused = await fetch(endpoint + '/responses', {
            method: 'POST',
            headers: { ...auth(token), 'idempotency-key': key, 'content-type': 'application/json' },
            body: JSON.stringify({
              expectedCaseVersion: f.caseVersion, expectedNodeRevision: originalRevision,
              targetPersonId: f.targetPersonId, response: { action: 'EXECUTION_FEEDBACK',
                contractVersionId: initialRef.id, contractVersion: initialRef.version, note: firstText },
            }),
          });
          const refusedBody = await refused.json();
          expect(refused.status, [refusedBody.code, token === f.manager.token ? 'old-account' : 'old-person',
            key === firstKeyFeedback ? 'replay' : 'new'].join('/')).toBe(404);
          expect(JSON.stringify(refusedBody)).not.toContain(firstText);
        }
      }
      expect(await storedFeedback()).toEqual(beforeSwap);
    } finally {
      await swapFixtureAccounts(otherAccount, signingAccount);
    }
    expect(await items(initialRef)).toEqual(priorLogin);
    expect((await submit(initialRef, firstText, firstKeyFeedback)).status).toBe(200);
    expect(await storedFeedback()).toEqual(beforeSwap);


    const previousCaseChoice = await readChildChoice();
    expect(previousCaseChoice).toMatchObject({ expectedCaseVersion: f.caseVersion, openRevision: { version: 2, draftRevision: 1 } });
    const otherCase = await createCase(app, f.manager.token, 'contract-switch');
    expect(otherCase.statusCode, otherCase.body).toBe(201);
    const switchTo = (to: string, from: string, version: number) => app.inject({
      method: 'POST', url: `/api/v1/cases/${to}/switch-primary`,
      headers: commandHeaders(f.manager.token, 's14-contract-switch'),
      payload: { reason: 'Review the other issue before returning', expectedPrimaryCaseId: from, expectedPrimaryVersion: version },
    });
    const switched = await switchTo(otherCase.json().id, f.caseId, f.caseVersion);
    expect(switched.statusCode, switched.body).toBe(200);
    expect((await readChildChoice()).expectedCaseVersion).toBeNull();
    const returned = await switchTo(f.caseId, otherCase.json().id, switched.json().primary.version);
    expect(returned.statusCode, returned.body).toBe(200);
    f.caseVersion = returned.json().primary.version;
    const staleCase = await signAsChild(previousCaseChoice);
    expect(staleCase.status).toBe(409);
    expect((await staleCase.json()).code).toBe('STALE_CASE_VERSION');
    const previousRevisionChoice = await readChildChoice();
    expect(previousRevisionChoice).toMatchObject({ expectedCaseVersion: f.caseVersion, openRevision: { version: 2, draftRevision: 1 } });

    const pendingTerms = Object.fromEntries(Object.keys(terms).map((field) => [field, { state: 'PENDING' }]));
    const emptyPatch=await app.inject({
      method:'PATCH',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts/2`,
      headers:commandHeaders(f.manager.token,'s14-rev-patch-empty'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1,dependencyRefs:[],terms:pendingTerms},
    });
    expect(emptyPatch.statusCode,emptyPatch.body).toBe(200);
    expect(emptyPatch.json()).toMatchObject({version:2,draftRevision:2,status:'DRAFT'});
    const staleRevision = await signAsChild(previousRevisionChoice);
    expect(staleRevision.status).toBe(409);
    expect((await staleRevision.json()).code).toBe('PHONE_USE_CONTRACT_STALE_REVISION');
    expect((await readChildChoice()).expectedCaseVersion).toBeNull();
    const emptyConfirmations = await Promise.all([f.manager, child].map((actor, index) => app.inject({
      method: 'POST', url: `/api/v1/cases/${f.caseId}/digital-use/contract/2/confirm`,
      headers: commandHeaders(actor.token, `s14-rev-empty-confirm-${index}`),
      payload: { expectedCaseVersion: f.caseVersion, expectedDraftRevision: 2 },
    })));
    expect(emptyConfirmations.map((response) => response.statusCode)).toEqual([422, 422]);
    const afterEmptyConfirm = await admin.query(
      `SELECT version,status,parent_confirmation IS NOT NULL AS parent_ok,child_confirmation IS NOT NULL AS child_ok
         FROM digital_use_contract_versions WHERE case_id=$1 ORDER BY version`,
      [f.caseId]
    );
    expect(afterEmptyConfirm.rows).toEqual([
      {version:1,status:'ACTIVE',parent_ok:true,child_ok:true},
      {version:2,status:'DRAFT',parent_ok:false,child_ok:false},
    ]);

    const patch=await app.inject({
      method:'PATCH',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts/2`,
      headers:commandHeaders(f.manager.token,'s14-rev-patch'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:2,dependencyRefs:[],terms:{...terms,phoneUseRules:v('updated rule')}},
    });
    expect(patch.statusCode,patch.body).toBe(200);
    expect(patch.json()).toMatchObject({version:2,draftRevision:3,status:'DRAFT'});
    const stale=await app.inject({
      method:'PATCH',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts/2`,
      headers:commandHeaders(f.manager.token,'s14-rev-stale'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1,dependencyRefs:[],terms},
    });
    expect(stale.statusCode,stale.body).toBe(409);
    expect(stale.json().code).toBe('PHONE_USE_CONTRACT_STALE_REVISION');

    const confirmAdult=await app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/2/confirm`,headers:commandHeaders(f.manager.token,'s14-rev-confirm-adult'),payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:3}});
    expect(confirmAdult.statusCode,confirmAdult.body).toBe(200);
    expect(confirmAdult.json().status).toBe('PENDING_CONFIRMATION');
    const stillOld=await admin.query(`SELECT version,status FROM digital_use_contract_versions WHERE case_id=$1 AND status='ACTIVE'`,[f.caseId]);
    expect(stillOld.rows).toEqual([{version:1,status:'ACTIVE'}]);
    const legacyAfterFirstSignature = await readLegacyCurrent();
    expect(legacyAfterFirstSignature.statusCode, legacyAfterFirstSignature.body).toBe(200);
    expect(legacyAfterFirstSignature.json()).toEqual(confirmAdult.json());
    await expectVersions(f.manager.token, v1, confirmAdult.json());
    await expectVersions(child.token, v1, confirmAdult.json());
    expect(confirmAdult.json()).toMatchObject({
      parentConfirmation: { accountId: f.manager.accountId, draftRevision: 3 },
      childConfirmation: null,
    });




    expect((await submit(confirmAdult.json(),'single')).status).toBe(409);
    const singleKey=crypto.randomUUID();
    const cleanupFeedback=await installFaultTrigger({
      table:'idempotency_keys',timing:'BEFORE',event:'INSERT',
      condition:`NEW.actor_account_id='${f.manager.accountId}'::uuid AND NEW.command_type='DIGITAL_USE_NODE_RESPONSE' AND NEW.response_status=200`,
      label:'feedback_settlement',
    });
    try {
      expect((await submit(v1,'synthetic-a4011-single',singleKey)).status).toBe(500);
      expect(await items(v1)).toEqual(priorLogin);
    } finally { await cleanupFeedback(); }
    expect((await submit(v1,'synthetic-a4011-single',singleKey)).status).toBe(200);
    expect((await items(v1)).map((item:any)=>item.note)).toEqual([firstText,'synthetic-a4011-single']);

    const currentChildChoice = await readChildChoice();
    expect(currentChildChoice).toMatchObject({
      expectedCaseVersion: f.caseVersion, activeVersion: { contract: v1 }, openRevision: confirmAdult.json(),
    });
    const childV2Key = commandHeaders(child.token, 's14-rev-confirm-child');
    const cleanupSupersedeFault=await installFaultTrigger({
      table:'scene_artifacts',timing:'BEFORE',event:'INSERT',
      condition:`NEW.case_id='${f.caseId}'::uuid AND NEW.artifact_type='PHONE_USE_CONTRACT_DOCUMENT' AND NEW.revision=2`,
      label:'s14_contract_supersede_document',
    });
    try{
      const failedChild = await signAsChild(currentChildChoice, childV2Key);
      expect(failedChild.status).toBe(500);
    }finally{await cleanupSupersedeFault();}
    const rolledSupersede=await admin.query(
      `SELECT version,status,child_confirmation IS NOT NULL AS child_ok
         FROM digital_use_contract_versions WHERE case_id=$1 ORDER BY version`,
      [f.caseId]
    );
    expect(rolledSupersede.rows).toEqual([
      {version:1,status:'ACTIVE',child_ok:true},
      {version:2,status:'PENDING_CONFIRMATION',child_ok:false},
    ]);
    await expectVersions(f.manager.token, v1, confirmAdult.json());

    // Queue a real feedback write on each side of a competing owner command.
    // Observe all three database waiters before releasing the Family fence.
    async function competeWithFeedback<T>(version: Ref, change: () => Promise<T>): Promise<T> {
      const detail = await fetch(endpoint, { headers: auth(f.manager.token) });
      expect(detail.status).toBe(200);
      const revision = (await detail.json()).node.revision;
      const note = 'synthetic-a4011-fence-' + version.version;
      const submitLocked = () => fetch(endpoint + '/responses', {
        method: 'POST',
        headers: { ...commandHeaders(f.manager.token, 'feedback-fence'), 'content-type': 'application/json' },
        body: JSON.stringify({
          expectedCaseVersion: f.caseVersion, expectedNodeRevision: revision, targetPersonId: f.targetPersonId,
          response: { action: 'EXECUTION_FEEDBACK', contractVersionId: version.id, contractVersion: version.version, note },
        }),
      });
      const blocker = await admin.connect();
      const requests: Promise<unknown>[] = [];
      let open = false;
      try {
        await blocker.query('BEGIN');
        open = true;
        const { rows: [owner] } = await blocker.query(
          'SELECT pg_backend_pid() AS pid FROM families WHERE id=$1 FOR UPDATE', [f.familyId]);
        async function queue<R>(request: Promise<R>) {
          requests.push(request);
          await vi.waitFor(async () => {
            const { rows: [state] } = await admin.query(
              `WITH RECURSIVE waiting(pid) AS (
                VALUES ($1::integer)
                UNION
                SELECT a.pid FROM pg_stat_activity a JOIN waiting w ON w.pid=ANY(pg_blocking_pids(a.pid))
                  WHERE a.datname=current_database()
              ) SELECT count(*)::int-1 AS waiting FROM waiting`, [owner.pid]);
            expect(state.waiting).toBe(requests.length);
          }, { timeout: 2500, interval: 20 });
        }
        const before = submitLocked();
        await queue(before);
        const changed = change();
        await queue(changed);
        const after = submitLocked();
        await queue(after);
        await blocker.query('COMMIT');
        open = false;
        const [accepted, outcome, denied] = await Promise.all([before, changed, after]);
        expect(accepted.status).toBe(200);
        expect(denied.status).toBe(409);
        expect(await denied.text()).not.toContain(note);
        const history = await admin.query(
          'SELECT id FROM app.a4011_own_execution_feedback WHERE case_id=$1 AND contract_id=$2 AND note=$3',
          [f.caseId, version.id, note]);
        expect(history.rowCount).toBe(1);
        return outcome;
      } finally {
        if (open) await blocker.query('ROLLBACK');
        blocker.release();
        await Promise.allSettled(requests);
      }
    }

    const confirmChild = await competeWithFeedback(v1, () => signAsChild(currentChildChoice, childV2Key));
    expect(confirmChild.status).toBe(200);
    const activatedChild = await confirmChild.json();
    expect(activatedChild.status).toBe('ACTIVE');
    await expectVersions(f.manager.token, activatedChild, null);
    await expectVersions(child.token, activatedChild, null);
    expect((await readChildChoice()).expectedCaseVersion).toBeNull();
    expect((await readLegacyCurrent()).json()).toEqual(activatedChild);

    const final=await admin.query(`SELECT version,status,supersedes_id FROM digital_use_contract_versions WHERE case_id=$1 ORDER BY version`,[f.caseId]);
    expect(final.rows).toEqual([
      {version:1,status:'SUPERSEDED',supersedes_id:null},
      {version:2,status:'ACTIVE',supersedes_id:active1.rows[0].id},
    ]);

    const documentHistory=await admin.query(
      `SELECT id,revision,supersedes_id,source_node_code,owner_person_id,
              data->>'projectionNodeCode' AS projection_node_code,
              data->>'contractVersionId' AS contract_version_id
         FROM scene_artifacts
        WHERE case_id=$1 AND artifact_type='PHONE_USE_CONTRACT_DOCUMENT'
        ORDER BY revision`,
      [f.caseId]
    );
    expect(documentHistory.rows).toHaveLength(2);
    expect(documentHistory.rows[0]).toMatchObject({
      revision:1,supersedes_id:null,source_node_code:'A4010',
      owner_person_id:f.manager.personId,
      projection_node_code:'A4010',contract_version_id:active1.rows[0].id,
    });
    expect(documentHistory.rows[1]).toMatchObject({
      revision:2,supersedes_id:documentHistory.rows[0].id,source_node_code:'A4010',
      owner_person_id:f.manager.personId,
      projection_node_code:'A4012',contract_version_id:activatedChild.id,
    });


    expect((await view(v1)).status).toBe(409);
    expect((await submit(v1,'old')).status).toBe(409);
    expect((await submit(v1,'synthetic-a4011-single',singleKey)).status).toBe(409);
    expect(await items(activatedChild)).toEqual([]);
    const latestKey=crypto.randomUUID();
    expect((await submit(activatedChild,'synthetic-a4011-new',latestKey)).status).toBe(200);
    expect((await items(activatedChild)).map((item:any)=>item.note)).toEqual(['synthetic-a4011-new']);
    expect(JSON.stringify((await readVersions(child.token)).json())).not.toContain('synthetic-a4011-');
    const envelope=await fetch(origin+'/api/v1/cases/'+f.caseId+'/scene',{headers:auth(f.manager.token)});
    expect(envelope.status).toBe(200);
    expect(await envelope.text()).not.toContain('synthetic-a4011-');

    const staleSupersede=await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/revise`,
      headers:commandHeaders(f.manager.token,'s14-rev-stale-active-basis'),
      payload:{
        expectedCaseVersion:f.caseVersion,
        expectedActiveDraftRevision:1,
        updateTrigger:'PERIOD_COMPLETE',
        updateReason:'Stale active basis must not create another successor',
      },
    });
    expect(staleSupersede.statusCode,staleSupersede.body).toBe(409);
    expect(staleSupersede.json().code).toBe('PHONE_USE_CONTRACT_STALE_REVISION');

    const newProblem=await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/2/revise`,
      headers:commandHeaders(f.manager.token,'s14-rev-new-problem-v3'),
      payload:{
        expectedCaseVersion:f.caseVersion,
        expectedActiveDraftRevision:3,
        updateTrigger:'NEW_PROBLEM',
        updateReason:'A new family phone-use issue emerged',
      },
    });
    expect(newProblem.statusCode,newProblem.body).toBe(201);
    expect(newProblem.json()).toMatchObject({
      version:3,status:'DRAFT',supersedesId:activatedChild.id,updateTrigger:'NEW_PROBLEM',
    });
    const activeAfterNewProblem=await admin.query(
      `SELECT version,status FROM digital_use_contract_versions WHERE case_id=$1 AND status='ACTIVE'`,
      [f.caseId]
    );
    expect(activeAfterNewProblem.rows).toEqual([{version:2,status:'ACTIVE'}]);

    const thirdVersionFirstSignature = await app.inject({
      method: 'POST', url: `/api/v1/cases/${f.caseId}/digital-use/contract/3/confirm`,
      headers: commandHeaders(f.manager.token, 's14-rev-confirm-v3-adult'),
      payload: { expectedCaseVersion: f.caseVersion, expectedDraftRevision: 1 },
    });
    expect(thirdVersionFirstSignature.statusCode, thirdVersionFirstSignature.body).toBe(200);
    expect(thirdVersionFirstSignature.json().status).toBe('PENDING_CONFIRMATION');
    await expectVersions(child.token, activatedChild, thirdVersionFirstSignature.json());

    const beforeWithdrawal = await admin.query(
      `SELECT * FROM digital_use_contract_versions WHERE case_id=$1 ORDER BY version`, [f.caseId]);
    expect(beforeWithdrawal.rows[0]).toMatchObject({
      id: v1.id,
      status: 'SUPERSEDED',
      parent_confirmation: v1.parentConfirmation,
      child_confirmation: v1.childConfirmation,
    });
    const withdrawn = await competeWithFeedback(activatedChild, () => withdrawParticipation(app, child.token, p.rows[0]!.id));
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    expect(withdrawn.json().state).toBe('WITHDRAWN');

    expect((await view(activatedChild)).status).toBe(409);
    expect((await submit(activatedChild,'withdrawn')).status).toBe(409);
    expect((await submit(activatedChild,'synthetic-a4011-new',latestKey)).status).toBe(409);
    const counts=(await admin.query(`SELECT
     (SELECT count(*)::int FROM app.a4011_own_execution_feedback WHERE case_id=$1 AND contract_id=$2 AND version=1) v1,
     (SELECT count(*)::int FROM app.a4011_own_execution_feedback WHERE case_id=$1 AND contract_id=$3 AND version=2) v2,
     (SELECT count(*)::int FROM scene_artifacts WHERE case_id=$1 AND (artifact_type='PHONE_USE_CONTRACT_SUPPORT_LOG'
       OR data::text LIKE '%synthetic-a4011-%')) artifacts,
     (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$4 AND response_body::text LIKE '%synthetic-a4011-%') receipts`,
     [f.caseId,v1.id,activatedChild.id,f.manager.accountId])).rows[0];
    expect(counts).toEqual({v1:3,v2:2,artifacts:0,receipts:0});

    const childOptInAfterWithdrawal = await fetch(origin + url + optIn, { headers: auth(child.token) });
    expect(childOptInAfterWithdrawal.status).toBe(404);
    const childAfterWithdrawal = await readVersions(child.token);
    expect(childAfterWithdrawal.statusCode, childAfterWithdrawal.body).toBe(404);
    expect(childAfterWithdrawal.json()).toEqual({ code: 'PHONE_USE_CONTRACT_NOT_FOUND', message: 'PHONE_USE_CONTRACT_NOT_FOUND' });
    const managerAfterWithdrawal = await readVersions(f.manager.token);
    expect(managerAfterWithdrawal.statusCode, managerAfterWithdrawal.body).toBe(200);
    expect(managerAfterWithdrawal.json()).toEqual({
      activeVersion: {
        contract: activatedChild,
        execution: { status: 'BLOCKED', reasonCode: 'PHONE_USE_CONTRACT_CONSENT_BLOCKED' },
      },
      openRevision: thirdVersionFirstSignature.json(),
    });
    const afterWithdrawal = await admin.query(
      `SELECT * FROM digital_use_contract_versions WHERE case_id=$1 ORDER BY version`, [f.caseId]);
    expect(afterWithdrawal.rows).toEqual(beforeWithdrawal.rows);

  });


  async function preparePhoneContractCase(label:string) {
    const child=await loginWithLabel(app,`${label}-child-${crypto.randomUUID()}`);
    const f = await fixture(label, app, child);
    await admin.query(
      `INSERT INTO family_members(family_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [f.familyId,child.personId]
    );
    const participation=await admin.query<{id:string}>(
      `INSERT INTO case_participants
        (family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$5,now())
       RETURNING id`,
      [f.familyId,f.caseId,child.personId,crypto.randomUUID().replaceAll('-','').repeat(2),f.manager.personId]
    );
    await forceSceneNode(f,'A4004');
    await admin.query(
      `UPDATE scene_node_states
          SET status='COMPLETED',completed_at=now(),revision=revision+1
        WHERE case_id=$1 AND node_code='A4004'`,
      [f.caseId]
    );
    const v=(value:string)=>({state:'VALUE' as const,value});
    const terms={
      purpose:v('p'),phoneUseRules:v('r'),executionPeriod:v('e'),
      parentSupportMeasures:v('s'),supervisionMeasures:v('m'),
      incentives:v('i'),breachResponsibilities:v('b'),
    };
    const draftPayload=(dependencyRefs:readonly unknown[])=>({
      expectedCaseVersion:f.caseVersion,
      adultPartyPersonId:f.manager.personId,
      childPartyPersonId:child.personId,
      childParticipationId:participation.rows[0]!.id,
      sourceTemplateVersion:'phone-use-contract-v1',
      dependencyRefs,
      terms,
    });
    return {f,child,terms,draftPayload};
  }

  async function insertAssertionSource(
    f:Fixture,
    input:{
      sourcePersonId?:string;
      subjectPersonId?:string;
      supersedesId?:string;
      validFrom?:string;
      validUntil?:string;
      conflictGroupId?:string;
      confirmationStatus?:'UNCONFIRMED'|'CONFIRMED'|'DISPUTED';
      content?:string;
    }={}
  ):Promise<string>{
    const row=await admin.query<{id:string}>(
      `INSERT INTO assertions
        (family_id,case_id,subject_person_id,source_kind,source_person_id,
         occurred_time_state,valid_from,valid_until,confirmation_status,
         supersedes_id,conflict_group_id,kind,content)
       VALUES($1,$2,$3,'SELF_STATEMENT',$4,'UNKNOWN',$5,$6,$7,$8,$9,'STATEMENT',$10)
       RETURNING id`,
      [
        f.familyId,f.caseId,input.subjectPersonId??f.manager.personId,
        input.sourcePersonId??f.manager.personId,
        input.validFrom??null,input.validUntil??null,input.confirmationStatus??'UNCONFIRMED',
        input.supersedesId??null,input.conflictGroupId??null,
        input.content??'Slice 14 dependency assertion',
      ]
    );
    return row.rows[0]!.id;
  }

  async function insertObservationSource(
    f:Fixture,
    input:{supersedesId?:string;validFrom?:string;validUntil?:string}={}
  ):Promise<string>{
    const row=await admin.query<{id:string}>(
      `INSERT INTO observations
        (family_id,case_id,subject_person_id,source_kind,source_person_id,
         occurred_time_state,valid_from,valid_until,confirmation_status,
         supersedes_id,observation_code,value_state,value_type,value_text)
       VALUES($1,$2,$3,'SELF_STATEMENT',$3,'UNKNOWN',$4,$5,'UNCONFIRMED',$6,
              'slice14.contract.source','KNOWN','TEXT','observed')
       RETURNING id`,
      [f.familyId,f.caseId,f.manager.personId,input.validFrom??null,input.validUntil??null,input.supersedesId??null]
    );
    return row.rows[0]!.id;
  }

  async function insertTimelineArtifact(f:Fixture,revision:number,supersedesId?:string){
    return withRlsTransaction(
      appPool,
      {
        familyId:f.familyId,
        accountId:f.manager.accountId,
        personId:f.manager.personId,
        purpose:'FAMILY_MANAGEMENT',
      },
      (tx)=>insertSceneArtifact(tx,{
        familyId:f.familyId,
        caseId:f.caseId,
        scenePackageVersion:'v1',
        artifactType:'TIMELINE',
        schemaVersion:'v1',
        sourceNodeCode:'A2007',
        data:{slice14Dependency:true,revision},
        ownerPersonId:f.manager.personId,
        sourceRefs:[],
        revision,
        ...(supersedesId===undefined?{}:{supersedesId}),
      })
    );
  }

  it('Slice 14 HIGH-001 blocks ASSERTION supersession at activation while preserving historical Evidence', async()=>{
    const {f,child,draftPayload}=await preparePhoneContractCase('s14-high001-assertion');
    const a1=await insertAssertionSource(f);
    const draft=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-high001-assertion-draft'),
      payload:draftPayload([{type:'ASSERTION',id:a1}]),
    });
    expect(draft.statusCode,draft.body).toBe(201);
    const adult=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,'s14-high001-assertion-adult'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(adult.statusCode,adult.body).toBe(200);
    expect(adult.json().status).toBe('PENDING_CONFIRMATION');

    const a2=await insertAssertionSource(f,{supersedesId:a1,content:'corrected Slice 14 dependency assertion'});
    expect(a2).not.toBe(a1);
    const childResponse=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(child.token,'s14-high001-assertion-child'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(childResponse.statusCode,childResponse.body).toBe(422);
    expect(childResponse.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
    const truth=await admin.query(
      `SELECT status,child_confirmation FROM digital_use_contract_versions WHERE case_id=$1 AND version=1`,
      [f.caseId]
    );
    expect(truth.rows).toEqual([{status:'PENDING_CONFIRMATION',child_confirmation:null}]);
    const history=await admin.query(
      `SELECT id,supersedes_id FROM assertions WHERE id=ANY($1::uuid[]) ORDER BY recorded_at,id`,
      [[a1,a2]]
    );
    expect(history.rows).toHaveLength(2);
  });

  it('Slice 14 HIGH-001 blocks OBSERVATION supersession at activation', async()=>{
    const {f,child,draftPayload}=await preparePhoneContractCase('s14-high001-observation');
    const o1=await insertObservationSource(f);
    const draft=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-high001-observation-draft'),
      payload:draftPayload([{type:'OBSERVATION',id:o1}]),
    });
    expect(draft.statusCode,draft.body).toBe(201);
    const adult=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,'s14-high001-observation-adult'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(adult.statusCode,adult.body).toBe(200);
    const o2=await insertObservationSource(f,{supersedesId:o1});
    expect(o2).not.toBe(o1);
    const blocked=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(child.token,'s14-high001-observation-child'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(blocked.statusCode,blocked.body).toBe(422);
    expect(blocked.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
    const active=await admin.query(
      `SELECT count(*)::int AS n FROM digital_use_contract_versions WHERE case_id=$1 AND status='ACTIVE'`,
      [f.caseId]
    );
    expect(active.rows[0].n).toBe(0);
  });

  it('Slice 14 HIGH-001 rejects expired and not-yet-valid Evidence at draft creation', async()=>{
    const expiredCase=await preparePhoneContractCase('s14-high001-expired');
    const expired=await insertAssertionSource(expiredCase.f,{
      validFrom:new Date(Date.now()-120_000).toISOString(),
      validUntil:new Date(Date.now()-60_000).toISOString(),
    });
    const expiredDraft=await app.inject({
      method:'POST',url:`/api/v1/cases/${expiredCase.f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(expiredCase.f.manager.token,'s14-high001-expired-draft'),
      payload:expiredCase.draftPayload([{
        type:'RECORD_MARKER',markerCode:'A200401',
        evidenceRefs:[{type:'ASSERTION',id:expired}],
      }]),
    });
    expect(expiredDraft.statusCode,expiredDraft.body).toBe(422);
    expect(expiredDraft.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');

    const futureCase=await preparePhoneContractCase('s14-high001-future');
    const future=await insertAssertionSource(futureCase.f,{
      validFrom:new Date(Date.now()+60_000).toISOString(),
      validUntil:new Date(Date.now()+120_000).toISOString(),
    });
    const futureDraft=await app.inject({
      method:'POST',url:`/api/v1/cases/${futureCase.f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(futureCase.f.manager.token,'s14-high001-future-draft'),
      payload:futureCase.draftPayload([{type:'ASSERTION',id:future}]),
    });
    expect(futureDraft.statusCode,futureDraft.body).toBe(422);
    expect(futureDraft.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
  });

  it('Slice 14 HIGH-001 revalidates stale Evidence on draft update', async()=>{
    const {f,draftPayload,terms}=await preparePhoneContractCase('s14-high001-update');
    const a1=await insertAssertionSource(f);
    const draft=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-high001-update-draft'),
      payload:draftPayload([{type:'ASSERTION',id:a1}]),
    });
    expect(draft.statusCode,draft.body).toBe(201);
    await insertAssertionSource(f,{supersedesId:a1,content:'corrected before draft update'});
    const patch=await app.inject({
      method:'PATCH',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts/1`,
      headers:commandHeaders(f.manager.token,'s14-high001-update-patch'),
      payload:{
        expectedCaseVersion:f.caseVersion,
        expectedDraftRevision:1,
        dependencyRefs:[{type:'ASSERTION',id:a1}],
        terms:{...terms,phoneUseRules:{state:'VALUE',value:'updated'}},
      },
    });
    expect(patch.statusCode,patch.body).toBe(422);
    expect(patch.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
  });

  it('Slice 14 HIGH-001 accepts current Scene Artifact then blocks its exact superseded ref at activation', async()=>{
    const {f,child,draftPayload}=await preparePhoneContractCase('s14-high001-scene');
    const a1=await insertTimelineArtifact(f,1);
    const current=await withRlsTransaction(
      appPool,
      {familyId:f.familyId,accountId:f.manager.accountId,personId:f.manager.personId,purpose:'FAMILY_MANAGEMENT'},
      (tx)=>resolveSceneArtifactRefCurrentness(tx,{artifactId:a1.id,familyId:f.familyId,caseId:f.caseId})
    );
    expect(current.status).toBe('CURRENT');
    const draft=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-high001-scene-draft'),
      payload:draftPayload([{type:'SCENE_ARTIFACT',id:a1.id}]),
    });
    expect(draft.statusCode,draft.body).toBe(201);
    const adult=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,'s14-high001-scene-adult'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(adult.statusCode,adult.body).toBe(200);
    const a2=await insertTimelineArtifact(f,2,a1.id);
    expect(a2.supersedes_id).toBe(a1.id);
    const blocked=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(child.token,'s14-high001-scene-child'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(blocked.statusCode,blocked.body).toBe(422);
    expect(blocked.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
    const history=await admin.query(
      `SELECT id,revision,supersedes_id FROM scene_artifacts WHERE id=ANY($1::uuid[]) ORDER BY revision`,
      [[a1.id,a2.id]]
    );
    expect(history.rows).toHaveLength(2);
    const active=await admin.query(
      `SELECT count(*)::int AS n FROM digital_use_contract_versions WHERE case_id=$1 AND status='ACTIVE'`,
      [f.caseId]
    );
    expect(active.rows[0].n).toBe(0);
  });

  it('Slice 14 AS-73 rejects corrected child-related source and does not substitute parent truth', async()=>{
    const {f,child,draftPayload}=await preparePhoneContractCase('s14-high001-child-source');
    const childSource=await insertAssertionSource(f,{
      sourcePersonId:child.personId,
      subjectPersonId:child.personId,
      content:'child source v1',
    });
    const draft=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-high001-child-source-draft'),
      payload:draftPayload([{type:'ASSERTION',id:childSource}]),
    });
    expect(draft.statusCode,draft.body).toBe(201);
    const adult=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,'s14-high001-child-source-adult'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(adult.statusCode,adult.body).toBe(200);
    const correctedChild=await insertAssertionSource(f,{
      sourcePersonId:child.personId,
      subjectPersonId:child.personId,
      supersedesId:childSource,
      content:'child source corrected',
    });
    const parentSubstitute=await insertAssertionSource(f,{
      sourcePersonId:f.manager.personId,
      subjectPersonId:child.personId,
      content:'parent substitute must not replace exact child dependency',
    });
    expect(correctedChild).not.toBe(childSource);
    expect(parentSubstitute).not.toBe(childSource);
    const blocked=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(child.token,'s14-high001-child-source-child-confirm'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(blocked.statusCode,blocked.body).toBe(422);
    expect(blocked.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
    const truth=await admin.query(
      `SELECT status,parent_confirmation IS NOT NULL AS parent_ok,child_confirmation
       FROM digital_use_contract_versions WHERE case_id=$1 AND version=1`,
      [f.caseId]
    );
    expect(truth.rows).toEqual([{status:'PENDING_CONFIRMATION',parent_ok:true,child_confirmation:null}]);
  });

  it('Slice 14 HIGH-001 serializes Scene correction before activation and never commits false ACTIVE', async()=>{
    const {f,child,draftPayload}=await preparePhoneContractCase('s14-high001-race');
    const a1=await insertTimelineArtifact(f,1);
    const draft=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-high001-race-draft'),
      payload:draftPayload([{type:'SCENE_ARTIFACT',id:a1.id}]),
    });
    expect(draft.statusCode,draft.body).toBe(201);
    const adult=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,'s14-high001-race-adult'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(adult.statusCode,adult.body).toBe(200);

    let markCorrectionReady!:()=>void;
    const correctionReady=new Promise<void>((resolve)=>{markCorrectionReady=resolve;});
    let releaseCorrection!:()=>void;
    const correctionHold=new Promise<void>((resolve)=>{releaseCorrection=resolve;});
    const correction=withRlsTransaction(
      appPool,
      {familyId:f.familyId,accountId:f.manager.accountId,personId:f.manager.personId,purpose:'FAMILY_MANAGEMENT'},
      async(tx)=>{
        expect(await lockFamilyForPrimaryDecision(tx,f.familyId)).toBe(true);
        expect(await lockSceneCase(tx,f.caseId)).not.toBeNull();
        await insertSceneArtifact(tx,{
          familyId:f.familyId,caseId:f.caseId,scenePackageVersion:'v1',
          artifactType:'TIMELINE',schemaVersion:'v1',sourceNodeCode:'A2007',
          data:{slice14Dependency:true,revision:2},ownerPersonId:f.manager.personId,
          sourceRefs:[],revision:2,supersedesId:a1.id,
        });
        markCorrectionReady();
        await correctionHold;
      }
    );
    await correctionReady;

    let activationSettled=false;
    const activationPromise=app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(child.token,'s14-high001-race-child'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    }).then((response)=>{activationSettled=true;return response;});
    await new Promise((resolve)=>setTimeout(resolve,75));
    expect(activationSettled).toBe(false);
    releaseCorrection();
    await correction;
    const activation=await activationPromise;
    expect(activation.statusCode,activation.body).toBe(422);
    expect(activation.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
    const truth=await admin.query(
      `SELECT status,child_confirmation,activated_at
       FROM digital_use_contract_versions WHERE case_id=$1 AND version=1`,
      [f.caseId]
    );
    expect(truth.rows).toEqual([{status:'PENDING_CONFIRMATION',child_confirmation:null,activated_at:null}]);
  });


  it('Slice 14 HIGH-001 fails closed on Evidence conflict and disputed confirmation owner state', async()=>{
    const conflictCase=await preparePhoneContractCase('s14-high001-conflict');
    const conflictId=crypto.randomUUID();
    const conflicted=await insertAssertionSource(conflictCase.f,{conflictGroupId:conflictId});
    const conflictDraft=await app.inject({
      method:'POST',url:`/api/v1/cases/${conflictCase.f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(conflictCase.f.manager.token,'s14-high001-conflict-draft'),
      payload:conflictCase.draftPayload([{type:'ASSERTION',id:conflicted}]),
    });
    expect(conflictDraft.statusCode,conflictDraft.body).toBe(422);
    expect(conflictDraft.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');

    const disputedCase=await preparePhoneContractCase('s14-high001-disputed');
    const disputed=await insertAssertionSource(disputedCase.f,{confirmationStatus:'DISPUTED'});
    const disputedDraft=await app.inject({
      method:'POST',url:`/api/v1/cases/${disputedCase.f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(disputedCase.f.manager.token,'s14-high001-disputed-draft'),
      payload:disputedCase.draftPayload([{type:'ASSERTION',id:disputed}]),
    });
    expect(disputedDraft.statusCode,disputedDraft.body).toBe(422);
    expect(disputedDraft.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
  });

  it('Slice 14 AS-72 preserves historical ACTIVE truth but blocks stale-source support and revision', async()=>{
    const {f,child,draftPayload}=await preparePhoneContractCase('s14-high001-active-history');
    const a1=await insertTimelineArtifact(f,1);
    const draft=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,
      headers:commandHeaders(f.manager.token,'s14-high001-active-history-draft'),
      payload:draftPayload([{type:'SCENE_ARTIFACT',id:a1.id}]),
    });
    expect(draft.statusCode,draft.body).toBe(201);
    const adult=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(f.manager.token,'s14-high001-active-history-adult'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(adult.statusCode,adult.body).toBe(200);
    const childConfirm=await app.inject({
      method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,
      headers:commandHeaders(child.token,'s14-high001-active-history-child'),
      payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1},
    });
    expect(childConfirm.statusCode,childConfirm.body).toBe(200);
    expect(childConfirm.json().status).toBe('ACTIVE');

    const readVersions = (token: string) => app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/digital-use/contract/current/versions`,
      headers: auth(token),
    });
    const current = await readVersions(child.token);
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json()).toEqual({
      activeVersion: { contract: childConfirm.json(), execution: { status: 'EXECUTABLE' } },
      openRevision: null,
    });

    await insertTimelineArtifact(f,2,a1.id);

    for (const party of [f.manager, child]) {
      const blocked = await readVersions(party.token);
      expect(blocked.statusCode, blocked.body).toBe(200);
      expect(blocked.json()).toEqual({
        activeVersion: {
          contract: childConfirm.json(),
          execution: { status: 'BLOCKED', reasonCode: 'PHONE_USE_CONTRACT_STALE_REVISION' },
        },
        openRevision: null,
      });
    }

    const support=await app.inject({
      method:'GET',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/faq`,
      headers:auth(f.manager.token),
    });
    expect(support.statusCode,support.body).toBe(422);
    expect(support.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');

    const revise=await app.inject({
      method:'POST',
      url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/revise`,
      headers:commandHeaders(f.manager.token,'s14-high001-active-history-revise'),
      payload:{
        expectedCaseVersion:f.caseVersion,
        expectedActiveDraftRevision:1,
        updateTrigger:'NEW_PROBLEM',
        updateReason:'must not reuse corrected dependency truth',
      },
    });
    expect(revise.statusCode,revise.body).toBe(422);
    expect(revise.json().code).toBe('PHONE_USE_CONTRACT_INVALID_PAYLOAD');

    const history=await admin.query(
      `SELECT version,status,activated_at,superseded_at,dependency_refs
         FROM digital_use_contract_versions WHERE case_id=$1 ORDER BY version`,
      [f.caseId]
    );
    expect(history.rows).toHaveLength(1);
    expect(history.rows[0].version).toBe(1);
    expect(history.rows[0].status).toBe('ACTIVE');
    expect(history.rows[0].activated_at).not.toBeNull();
    expect(history.rows[0].superseded_at).toBeNull();
    expect(history.rows[0].dependency_refs).toEqual([{type:'SCENE_ARTIFACT',id:a1.id}]);
  });

  it('A2 ACTIVE NEEDS_REVIEW blocks every execution branch and recovers unchanged same-version authority', async () => {
    const child = await loginWithLabel(app, `s14-revision-child-${crypto.randomUUID()}`);
    const f = await fixture('a2-review', app, child);
    await admin.query(`INSERT INTO family_members(family_id,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,[f.familyId,child.personId]);
    const p=await admin.query<{id:string}>(
      `INSERT INTO case_participants(family_id,case_id,person_id,state,invite_token_hash,invite_expires_at,created_by_person_id,accepted_at)
       VALUES($1,$2,$3,'ACTIVE',$4,now()+interval '1 day',$5,now()) RETURNING id`,
      [f.familyId,f.caseId,child.personId,crypto.randomUUID().replaceAll('-','').repeat(2),f.manager.personId]
    );
    await forceSceneNode(f,'A4004');
    await admin.query(`UPDATE scene_node_states SET status='COMPLETED',completed_at=now(),revision=revision+1 WHERE case_id=$1 AND node_code='A4004'`,[f.caseId]);
    const v=(value:string)=>({state:'VALUE',value});
    const terms={purpose:v('p'),phoneUseRules:v('r'),executionPeriod:v('e'),parentSupportMeasures:v('s'),supervisionMeasures:v('m'),incentives:v('i'),breachResponsibilities:v('b')};
    const draft=await app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts`,headers:commandHeaders(f.manager.token,'a2-review-draft'),payload:{expectedCaseVersion:f.caseVersion,adultPartyPersonId:f.manager.personId,childPartyPersonId:child.personId,childParticipationId:p.rows[0]!.id,sourceTemplateVersion:'phone-use-contract-v1',dependencyRefs:[{type:'DIALOGUE_MESSAGE',id:f.messageId}],terms}});
    expect(draft.statusCode,draft.body).toBe(201);
    const [adult,childResponse]=await Promise.all([
      app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,headers:commandHeaders(f.manager.token,'a2-review-adult'),payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1}}),
      app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/confirm`,headers:commandHeaders(child.token,'a2-review-child'),payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1}}),
    ]);
    expect([adult.statusCode,childResponse.statusCode]).toEqual([200,200]);
    const active1=await admin.query(`SELECT id,status FROM digital_use_contract_versions WHERE case_id=$1 AND version=1`,[f.caseId]);
    expect(active1.rows[0].status).toBe('ACTIVE');

    const currentVersions = (token: string) => app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/digital-use/contract/current/versions`,
      headers: auth(token),
    });
    for (const party of [f.manager, child]) {
      const executable = await currentVersions(party.token);
      expect(executable.statusCode, executable.body).toBe(200);
      expect(executable.json()).toMatchObject({
        activeVersion: {
          contract: {
            id: active1.rows[0].id, version: 1, status: 'ACTIVE',
            dependencyRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }],
          },
          execution: { status: 'EXECUTABLE' },
        },
        openRevision: null,
      });
    }



    const before=(await admin.query(`SELECT * FROM digital_use_contract_versions WHERE case_id=$1 AND version=1`,[f.caseId])).rows[0];
    await withRlsTransaction(appPool,{familyId:f.familyId,accountId:f.manager.accountId,personId:f.manager.personId,purpose:'FAMILY_MANAGEMENT'},async tx=>{
      await tx.query(`SELECT app.propagate_downstream_dependency_review($1,$2,$3::jsonb)`,[f.familyId,f.caseId,JSON.stringify({type:'DIALOGUE_MESSAGE',id:f.messageId})]);
    });
    const current=await app.inject({method:'GET',url:`/api/v1/cases/${f.caseId}/digital-use/contract/current`,headers:auth(f.manager.token)});
    expect(current.statusCode,current.body).toBe(200);
    expect(current.json()).toMatchObject({version:1,status:'ACTIVE',reviewState:'NEEDS_REVIEW'});
    const rejectedReviewEntry=await app.inject({method:'GET',url:'/api/v1/cases/'+f.caseId+'/digital-use/review-entry/A5002',headers:auth(f.manager.token)});
    expect(rejectedReviewEntry.statusCode,rejectedReviewEntry.body).toBe(409);
    expect(rejectedReviewEntry.json().code).toBe('PHONE_USE_CONTRACT_STALE_REVISION');
    const needsReview = await currentVersions(f.manager.token);
    expect(needsReview.statusCode, needsReview.body).toBe(200);
    expect(needsReview.json()).toEqual({
      activeVersion: {
        contract: current.json(),
        execution: { status: 'BLOCKED', reasonCode: 'PHONE_USE_CONTRACT_STALE_REVISION' },
      },
      openRevision: null,
    });

    const node=(await admin.query(`SELECT revision FROM scene_node_states WHERE case_id=$1 AND node_code='A4011'`,[f.caseId])).rows[0];
    const privateView = (id: string, version: number) => app.inject({
      method: 'GET',
      url: `/api/v1/cases/${f.caseId}/scene/nodes/A4011?view=OWN_EXECUTION_FEEDBACK&contractVersionId=${id}&contractVersion=${version}`,
      headers: auth(f.manager.token),
    });
    expect((await privateView(before.id, 1)).statusCode).toBe(409);
    const staleFeedback = await respondSceneNode(f, 'A4011', node.revision, {
      action: 'EXECUTION_FEEDBACK', contractVersionId: before.id, contractVersion: 1, note: 'synthetic-a4011-stale',
    }, crypto.randomUUID());
    expect(staleFeedback.statusCode).toBe(409);
    for(const action of ['FAQ_VIEWED','PERIOD_COMPLETE','NEW_PROBLEM']){
      const blocked=await respondSceneNode(f,'A4011',node.revision,{
        action,...(action==='FAQ_VIEWED'?{topic:'CONTRACT_DURATION'}:{}),contractVersionId:before.id,contractVersion:1,
      },`a2-blocked-${action}-${crypto.randomUUID()}`);
      expect(blocked.statusCode,blocked.body).toBe(409);
      expect(blocked.json().code).toBe('PHONE_USE_CONTRACT_STALE_REVISION');
    }
    const payload={expectedCaseVersion:f.caseVersion,expectedDraftRevision:1,
      expectedUpdatedAt:current.json().updatedAt,outcome:'NO_MATERIAL_CHANGE'};
    const url=`/api/v1/cases/${f.caseId}/digital-use/contract/1/review`;
    const stale=await app.inject({method:'POST',url,headers:commandHeaders(f.manager.token,crypto.randomUUID()),payload:{...payload,expectedUpdatedAt:'2020-01-01T00:00:00.000Z'}});
    expect(stale.statusCode,stale.body).toBe(409);
    const headers=commandHeaders(f.manager.token,crypto.randomUUID());
    const reviewed=await app.inject({method:'POST',url,headers,payload});
    expect(reviewed.statusCode,reviewed.body).toBe(200);
    expect(reviewed.json()).toMatchObject({id:before.id,version:1,draftRevision:1,status:'ACTIVE',reviewState:'CURRENT'});
    const restored = await currentVersions(child.token);
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toEqual({
      activeVersion: { contract: reviewed.json(), execution: {status: 'EXECUTABLE'} },
      openRevision: null,
    });

    const replay=await app.inject({method:'POST',url,headers,payload});
    expect(replay.statusCode,replay.body).toBe(200);
    expect(replay.json()).toEqual(reviewed.json());
    const after=(await admin.query(`SELECT * FROM digital_use_contract_versions WHERE id=$1`,[before.id])).rows[0];
    for(const key of Object.keys(before).filter(key=>!['updated_at','review_state'].includes(key))) expect(after[key],key).toEqual(before[key]);
    const evidence=(await admin.query(`SELECT count(*)::int AS n FROM business_audit_events WHERE resource_id=$1 AND event_type='PHONE_USE_CONTRACT_REVIEW_STATE_CHANGED' AND metadata->>'toReviewState'='CURRENT'`,[before.id])).rows[0];
    expect(evidence.n).toBe(1);
    expect((await admin.query(`SELECT count(*)::int AS n FROM digital_use_contract_versions WHERE case_id=$1`,[f.caseId])).rows[0].n).toBe(1);
    await withRlsTransaction(appPool,{familyId:f.familyId,accountId:f.manager.accountId,personId:f.manager.personId,purpose:'FAMILY_MANAGEMENT'},async tx=>{
      await tx.query(`SELECT app.propagate_downstream_dependency_review($1,$2,$3::jsonb)`,[f.familyId,f.caseId,JSON.stringify({type:'DIALOGUE_MESSAGE',id:f.messageId})]);
    });
    const successor=await app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/1/revise`,headers:commandHeaders(f.manager.token,crypto.randomUUID()),payload:{expectedCaseVersion:f.caseVersion,expectedActiveDraftRevision:1,updateTrigger:'NEW_PROBLEM',updateReason:'Materially change the agreed phone-use rule after review'}});
    expect(successor.statusCode,successor.body).toBe(201);
    expect(successor.json()).toMatchObject({version:2,supersedesId:before.id,status:'DRAFT',reviewState:'NEEDS_REVIEW'});
    const contextualVersions = (token: string) => app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/digital-use/contract/current/versions?include=CHILD_CONFIRMATION_CONTEXT`,
      headers: auth(token),
    });
    const reviewChoice = await contextualVersions(child.token);
    expect(reviewChoice.statusCode, reviewChoice.body).toBe(200);
    expect(reviewChoice.json()).toMatchObject({ openRevision: successor.json(), expectedCaseVersion: null });
    const changedTerms={...terms,phoneUseRules:v('Revised agreed business rule')};
    const corrected=await app.inject({method:'PATCH',url:`/api/v1/cases/${f.caseId}/digital-use/contract/drafts/2`,headers:commandHeaders(f.manager.token,crypto.randomUUID()),payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:1,dependencyRefs:[],terms:changedTerms}});
    expect(corrected.statusCode,corrected.body).toBe(200);
    expect(corrected.json()).toMatchObject({version:2,draftRevision:2,reviewState:'CURRENT'});
    for(const actor of [f.manager,child]){
      const confirmation=await app.inject({method:'POST',url:`/api/v1/cases/${f.caseId}/digital-use/contract/2/confirm`,headers:commandHeaders(actor.token,crypto.randomUUID()),payload:{expectedCaseVersion:f.caseVersion,expectedDraftRevision:2}});
      expect(confirmation.statusCode,confirmation.body).toBe(200);
    }
    const history=(await admin.query(`SELECT version,status,review_state,phone_use_rules,parent_confirmation,child_confirmation FROM digital_use_contract_versions WHERE case_id=$1 ORDER BY version`,[f.caseId])).rows;
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({version:1,status:'SUPERSEDED',review_state:'NEEDS_REVIEW',phone_use_rules:before.phone_use_rules,parent_confirmation:before.parent_confirmation,child_confirmation:before.child_confirmation});
    expect(history[1]).toMatchObject({version:2,status:'ACTIVE',review_state:'CURRENT',phone_use_rules:changedTerms.phoneUseRules});

    const heldDraft = await app.inject({
      method: 'POST', url: `/api/v1/cases/${f.caseId}/digital-use/contract/2/revise`,
      headers: commandHeaders(f.manager.token, 's14-held-open-draft'),
      payload: { expectedCaseVersion: f.caseVersion, expectedActiveDraftRevision: 2,
        updateTrigger: 'NEW_PROBLEM', updateReason: 'Review a later family request' },
    });
    expect(heldDraft.statusCode, heldDraft.body).toBe(201);
    const executableV2 = (await currentVersions(f.manager.token)).json().activeVersion.contract;
    expect((await privateView(executableV2.id, 2)).json().items).toEqual([]);
    const beforeHold = await contextualVersions(child.token);
    expect(beforeHold.json()).toMatchObject({ openRevision: heldDraft.json(), expectedCaseVersion: f.caseVersion });

    await admin.query(`UPDATE cases SET status='SAFETY_HOLD' WHERE id=$1`, [f.caseId]);
    expect((await privateView(executableV2.id, 2)).statusCode).toBe(409);
    for (const party of [f.manager, child]) {
      const held = await contextualVersions(party.token);
      expect(held.statusCode, held.body).toBe(200);
      expect(held.json()).toMatchObject({
        activeVersion: {
          contract: { version: 2, status: 'ACTIVE', reviewState: 'CURRENT' },
          execution: { status: 'BLOCKED', reasonCode: 'SAFETY_HOLD_BLOCKED' },
        },
        openRevision: heldDraft.json(), expectedCaseVersion: null,
      });
    }

  });


});
