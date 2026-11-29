/**
 * Slice 8 — real application-service lifecycle (start → present → confirm /
 * dispute / correction) against a migrated PostgreSQL database.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { insertProblemFormulationVersion, recordStatement, resolveTraceableStatement } from '@xiaoshuyin/domain';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { createAdminPool } from '../setup/db.js';
import { createMember } from '../setup/api.js';
import {
  confirmProblemFormulation,
  correctProblemFormulation,
  disputeProblemFormulation,
  presentProblemFormulation,
  startAssessment,
} from '../../apps/server/api/src/services/problem-formulations.js';

const PREFIX = 't8life_';

describe('problem formulation lifecycle (Slice 8)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let seq = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    admin = createAdminPool();
    pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  });

  afterAll(async () => {
    try {
      await admin.query(
        `DELETE FROM problem_formulations WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 'T8LIFE-%')`
      );
      await admin.query(
        `DELETE FROM business_audit_events WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 'T8LIFE-%')`
      );
      await admin.query(
        `DELETE FROM case_events WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 'T8LIFE-%')`
      );
      await admin.query(
        `DELETE FROM cases WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 'T8LIFE-%')`
      );
      await admin.query(
        `DELETE FROM dialogue_messages WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 'T8LIFE-%')`
      );
      await admin.query(
        `DELETE FROM idempotency_keys WHERE actor_account_id IN (SELECT id FROM accounts WHERE wechat_openid LIKE '${PREFIX}%')`
      );
      await admin.query(
        `DELETE FROM family_members WHERE family_id IN (SELECT id FROM families WHERE display_name LIKE 'T8LIFE-%')`
      );
      await admin.query(`DELETE FROM families WHERE display_name LIKE 'T8LIFE-%'`);
      await admin.query(
        `DELETE FROM persons WHERE created_by_account_id IN (SELECT id FROM accounts WHERE wechat_openid LIKE '${PREFIX}%')`
      );
      await admin.query(`DELETE FROM accounts WHERE wechat_openid LIKE '${PREFIX}%'`);
    } catch {
      // best-effort
    }
    await pool.end();
    await admin.end();
    await app.close();
  });

  async function login(label: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/wechat',
      payload: { code: `${PREFIX}${label}_${Date.now()}_${seq++}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    return {
      token: body.sessionToken as string,
      personId: body.person.id as string,
      accountId: body.accountId as string,
    };
  }

  async function family(token: string, label: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/families',
      headers: {
        authorization: `Bearer ${token}`,
        'idempotency-key': `t8life-fam-${label}-${Date.now()}-${seq++}`,
      },
      payload: {
        displayName: `T8LIFE-${label}`,
        creator: { ageBand: 'ADULT', ageBandSource: 'SELF_STATEMENT' },
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json().id as string;
  }

  async function createCase(token: string, label: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/cases',
      headers: {
        authorization: `Bearer ${token}`,
        'idempotency-key': `t8life-case-${label}-${Date.now()}-${seq++}`,
      },
      payload: {},
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; version: number; phase: string };
  }

  async function message(token: string, caseId: string, label: string) {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/messages`,
      headers: {
        authorization: `Bearer ${token}`,
        'idempotency-key': `t8life-msg-${label}-${Date.now()}-${seq++}`,
      },
      payload: { content: '孩子最近不愿意上学，可能需要先了解发生了什么。' },
    });
    expect(res.statusCode).toBe(201);
    return res.json().id as string;
  }

  function key(label: string) {
    return `t8life-${label}-${Date.now()}-${seq++}`;
  }

  function content(messageId: string) {
    const ref = { type: 'DIALOGUE_MESSAGE' as const, id: messageId };
    return {
      primaryProblem: { text: '当前主要问题是拒绝上学', evidenceRefs: [ref] },
      keyFactors: [],
      evidenceRefs: [ref],
      unknowns: [],
      conflicts: [],
      sceneFit: 'family_common_core',
      alternativeExplanations: [{ text: '也可能是短期身体不适' }],
      reassessmentConditions: [{ text: '出现新的持续拒学证据' }],
      exitConditions: [{ text: '已确认不再属于当前服务范围' }],
      dependencyRefs: [{ type: 'EVIDENCE' as const, evidence: ref }],
    };
  }

  async function prepare(label: string) {
    const owner = await login(label);
    const familyId = await family(owner.token, label);
    const created = await createCase(owner.token, `${label}-case`);
    const messageId = await message(owner.token, created.id, label);
    return { owner, familyId, created, messageId };
  }

  it('withholds a legacy snapshot based on another member’s private message', async () => {
    const { owner, familyId, created, messageId } = await prepare('private-source');
    const member = await login('private-source-member');
    await admin.query('INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)', [
      familyId, member.personId,
    ]);
    const actor = { accountId: owner.accountId, personId: owner.personId };
    const started = await startAssessment(pool, {
      actor, familyId, caseId: created.id,
      expectedCaseVersion: created.version, idempotencyKey: key('private-source-start'),
    });
    expect(started.status).toBe(200);
    const privateText = 'Synthetic participation note';
    const { rows: [message] } = await admin.query(
      `INSERT INTO dialogue_messages (family_id, case_id, actor_account_id, source_person_id, content)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [familyId, created.id, member.accountId, member.personId, privateText]
    );

    const selected = await withRlsTransaction(
      pool, { ...actor, familyId, purpose: 'FAMILY_MANAGEMENT' },
      (tx) => resolveTraceableStatement(tx, created.id)
    );
    expect(selected).toEqual({ type: 'DIALOGUE_MESSAGE', id: messageId });

    const denied = await presentProblemFormulation(pool, {
      actor, familyId, caseId: created.id,
      expectedCaseVersion: started.body.caseVersion, idempotencyKey: key('private-source-present'),
      content: content(message.id),
    });
    expect(denied.status).toBe(422);

    const oldContent = content(message.id);
    oldContent.primaryProblem.text = privateText;
    await insertProblemFormulationVersion(admin, {
      familyId, caseId: created.id, version: 1,
      content: oldContent, userResponse: null, supersedesVersion: null,
    });
    const current = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${created.id}/problem-formulations/current`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(current.statusCode).toBe(200);
    expect(current.json().current).toBeNull();
  });

  it('preserves both sides of a structured duration conflict and requires independent support to confirm', async () => {
    const { owner, familyId, created, messageId } = await prepare('structured-conflict');
    const actor = { accountId: owner.accountId, personId: owner.personId };
    const started = await startAssessment(pool, {
      actor, familyId, caseId: created.id,
      expectedCaseVersion: created.version, idempotencyKey: key('structured-conflict-start'),
    });
    expect(started.status).toBe(200);

    const member = await createMember(app, owner.token, familyId, key('structured-reporter'), {
      ageBand: 'MINOR_14_17',
      ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(member.statusCode).toBe(201);
    const childId = member.json().personId as string;
    const reporter = await createMember(app, owner.token, familyId, key('second-structured-reporter'), {
      ageBand: 'MINOR_14_17',
      ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(reporter.statusCode).toBe(201);
    const secondSourceId = reporter.json().personId as string;
    const recordReport = async (report: string, sourcePersonId: string) => {
      const assertion = await withRlsTransaction(
        pool, { ...actor, familyId, purpose: 'FAMILY_MANAGEMENT' },
        (tx) => recordStatement(
          tx,
          { actorAccountId: actor.accountId, actorPersonId: actor.personId, familyId,
            caseId: created.id, purpose: 'FAMILY_MANAGEMENT' },
          { subjectPersonId: childId, sourcePersonId, sourceKind: 'OTHER_MEMBER_RELAY',
            occurredTimeState: 'UNKNOWN',
            confirmationStatus: 'UNCONFIRMED', content: report }
        )
      );
      return { type: 'ASSERTION' as const, id: assertion.id };
    };
    const long = await recordReport(
      'DUA:v1:a1001.duration.total_auxiliary:{"state":"KNOWN","minutesPerDay":360,"certainty":"ESTIMATE"}',
      owner.personId
    );
    const short = await recordReport(
      'DUA:v1:a1001.duration.total_auxiliary:{"state":"KNOWN","minutesPerDay":120,"certainty":"ESTIMATE"}',
      secondSourceId
    );
    const sleep = await recordReport(
      'DUA:v1:a1001.impact.sleep:{"state":"KNOWN","impacted":true}', owner.personId
    );
    const refs = [short, long, sleep];
    const baseContent = content(messageId);
    const validContent = {
      ...baseContent,
      sceneFit: 'DIGITAL_USE',
      primaryProblem: { text: '本次评估报告了睡眠受影响。', evidenceRefs: [sleep] },
      keyFactors: [{ text: '睡眠受到影响。', evidenceRefs: [sleep] }],
      evidenceRefs: [...baseContent.evidenceRefs, ...refs],
      conflicts: [{ topic: '总时长仍需核对。', evidenceRefs: [short, long] }],
      dependencyRefs: [
        ...baseContent.dependencyRefs,
        ...refs.map((evidence) => ({ type: 'EVIDENCE' as const, evidence })),
      ],
    };

    const request = { actor, familyId, caseId: created.id, expectedCaseVersion: started.body.caseVersion };
    const incomplete = await presentProblemFormulation(pool, {
      ...request, idempotencyKey: key('incomplete-understanding'),
      content: { ...validContent, alternativeExplanations: [] },
    });
    expect(incomplete.status).toBe(422);

    const omitted = await presentProblemFormulation(pool, {
      ...request, idempotencyKey: key('omitted-conflict'),
      content: { ...validContent, conflicts: [] },
    });
    expect(omitted.status).toBe(422);

    const presented = await presentProblemFormulation(pool, {
      ...request, idempotencyKey: key('present-structured-conflict'), content: validContent,
    });
    expect(presented.status).toBe(200);
    expect(presented.body.current?.conflicts[0]?.evidenceRefs).toEqual([short, long]);

    const confirmed = await confirmProblemFormulation(pool, {
      ...request, expectedCaseVersion: presented.body.caseVersion,
      formulationVersion: 1, idempotencyKey: key('confirm-structured-conflict'), body: {},
    });
    expect(confirmed.status).toBe(200);
  });

  it('StartAssessment → Present → Confirm advances the Case to GOALS', async () => {
    const { owner, familyId, created, messageId } = await prepare('happy');

    const started = await startAssessment(pool, {
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId: created.id,
      expectedCaseVersion: created.version,
      idempotencyKey: key('start'),
    });
    expect(started.status).toBe(200);
    expect(started.body.caseVersion).toBe(created.version + 1);
    expect(started.body.current).toBeNull();

    const presented = await presentProblemFormulation(pool, {
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId: created.id,
      expectedCaseVersion: started.body.caseVersion,
      idempotencyKey: key('present'),
      content: content(messageId),
    });
    expect(presented.status).toBe(200);
    expect(presented.body.current?.status).toBe('PRESENTED');
    expect(presented.body.current?.version).toBe(1);
    expect(presented.body.current?.confirmedBy).toBeNull();

    const confirmed = await confirmProblemFormulation(pool, {
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId: created.id,
      expectedCaseVersion: presented.body.caseVersion,
      idempotencyKey: key('confirm'),
      formulationVersion: 1,
      body: { note: '确认这个问题理解' },
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.current?.status).toBe('CONFIRMED');
    expect(confirmed.body.current?.confirmedBy).toBe(owner.personId);

    const view = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${created.id}`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(view.statusCode).toBe(200);
    expect(view.json().phase).toBe('GOALS');
  });

  it('Dispute keeps PROBLEM_FORMULATION and blocks a later Confirm', async () => {
    const { owner, familyId, created, messageId } = await prepare('dispute');

    const started = await startAssessment(pool, {
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId: created.id,
      expectedCaseVersion: created.version,
      idempotencyKey: key('start'),
    });
    const presented = await presentProblemFormulation(pool, {
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId: created.id,
      expectedCaseVersion: started.body.caseVersion,
      idempotencyKey: key('present'),
      content: content(messageId),
    });

    const disputed = await disputeProblemFormulation(pool, {
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId: created.id,
      expectedCaseVersion: presented.body.caseVersion,
      idempotencyKey: key('dispute'),
      formulationVersion: 1,
      body: { note: '不同意这个判断' },
    });
    expect(disputed.status).toBe(200);
    expect(disputed.body.current?.status).toBe('DISPUTED');

    const view = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${created.id}`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(view.json().phase).toBe('PROBLEM_FORMULATION');

    const blocked = await confirmProblemFormulation(pool, {
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId: created.id,
      expectedCaseVersion: disputed.body.caseVersion,
      idempotencyKey: key('confirm-after-dispute'),
      formulationVersion: 1,
      body: {},
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ code: 'PROBLEM_FORMULATION_STATE_CONFLICT' });
  });

  it('Correction supersedes v1, creates v2 PRESENTED, and clears confirmation', async () => {
    const { owner, familyId, created, messageId } = await prepare('correct');

    const started = await startAssessment(pool, {
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId: created.id,
      expectedCaseVersion: created.version,
      idempotencyKey: key('start'),
    });
    const presented = await presentProblemFormulation(pool, {
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId: created.id,
      expectedCaseVersion: started.body.caseVersion,
      idempotencyKey: key('present'),
      content: content(messageId),
    });

    const corrected = await correctProblemFormulation(pool, {
      actor: { accountId: owner.accountId, personId: owner.personId },
      familyId,
      caseId: created.id,
      expectedCaseVersion: presented.body.caseVersion,
      idempotencyKey: key('correct'),
      formulationVersion: 1,
      changes: { primaryProblem: { text: '更精确的主要问题', evidenceRefs: [{ type: 'DIALOGUE_MESSAGE', id: messageId }] } },
      note: '补充更准确的描述',
    });
    expect(corrected.status).toBe(201);
    expect(corrected.body.current?.version).toBe(2);
    expect(corrected.body.current?.status).toBe('PRESENTED');
    expect(corrected.body.current?.supersedesVersion).toBe(1);
    expect(corrected.body.current?.confirmedBy).toBeNull();

    const rows = await admin.query(
      `SELECT version, status, primary_problem FROM problem_formulations
       WHERE case_id = $1 ORDER BY version`,
      [created.id]
    );
    expect(rows.rows.map((row: any) => row.status)).toEqual(['SUPERSEDED', 'PRESENTED']);
    expect(rows.rows[0].primary_problem.text).toBe('当前主要问题是拒绝上学');
  });
});