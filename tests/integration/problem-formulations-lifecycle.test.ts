/**
 * Slice 8 — real application-service lifecycle (start → present → confirm /
 * dispute / correction) against a migrated PostgreSQL database.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import {
  insertDigitalUseAssessmentTarget,
  insertProblemFormulationVersion,
  listFormulationAccessibleEvidenceRefs,
  recordStatement,
  resolveTraceableStatement,
} from '@xiaoshuyin/domain';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { assertCurrentDigitalUseProblemFormulation } from '../../apps/server/api/src/services/digital-use-case-lifecycle.js';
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

  it('withholds unaudited relays and the complete contents of groups with private members', async () => {
    const { owner, familyId, created } = await prepare('private-structured');
    const actor = { accountId: owner.accountId, personId: owner.personId };
    const member = await login('private-structured-member');
    await admin.query('INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)', [
      familyId, member.personId,
    ]);
    const groupId = crypto.randomUUID();
    const { rows: [privateRelay] } = await admin.query(
      `INSERT INTO assertions
         (family_id, case_id, subject_person_id, source_person_id, source_kind,
          occurred_time_state, confirmation_status, kind, content, conflict_group_id)
       VALUES ($1, $2, $3, $4, 'OTHER_MEMBER_RELAY', 'UNKNOWN', 'UNCONFIRMED', 'STATEMENT',
         'Synthetic relay without usable provenance', $5) RETURNING id`,
      [familyId, created.id, owner.personId, member.personId, groupId]
    );
    const { rows: [ownerReport] } = await admin.query(
      `INSERT INTO assertions
         (family_id, case_id, subject_person_id, source_person_id, source_kind,
          occurred_time_state, confirmation_status, kind, content, conflict_group_id)
       VALUES ($1, $2, $3, $3, 'SELF_STATEMENT', 'UNKNOWN', 'UNCONFIRMED', 'STATEMENT',
         'Synthetic report from the manager', $4) RETURNING id`,
      [familyId, created.id, owner.personId, groupId]
    );
    await expect(withRlsTransaction(pool, { ...actor, familyId, purpose: 'FAMILY_MANAGEMENT' },
      (tx) => listFormulationAccessibleEvidenceRefs(tx, created.id, [
        { type: 'ASSERTION', id: privateRelay.id }, { type: 'ASSERTION', id: ownerReport.id },
      ])
    )).resolves.toEqual([]);
    const legacyContent = {
      ...content((await admin.query('SELECT id FROM dialogue_messages WHERE case_id=$1', [created.id])).rows[0].id),
      conflicts: [{ topic: 'Synthetic old group-only reference', conflictGroupId: groupId }],
    };
    const legacy = await insertProblemFormulationVersion(admin, {
      familyId, caseId: created.id, version: 1,
      content: legacyContent, userResponse: null, supersedesVersion: null,
    });
    await admin.query(
      `UPDATE problem_formulations
         SET status='CONFIRMED', confirmed_by_person_id=$2, confirmed_at=now(),
             user_response=jsonb_build_object('kind','CONFIRM','actorPersonId',$2::uuid,'respondedAt',now())
       WHERE id=$1`, [legacy.id, owner.personId]
    );
    const projected = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${created.id}/problem-formulations/current`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(projected.statusCode).toBe(200);
    expect(projected.json().current).toBeNull();
    await expect(withRlsTransaction(pool, { ...actor, familyId, purpose: 'FAMILY_MANAGEMENT' },
      (tx) => assertCurrentDigitalUseProblemFormulation(tx, created.id)
    )).rejects.toMatchObject({ code: 'PROBLEM_FORMULATION_REQUIRED' });
  });

  it('rechecks group membership when replaying an already presented formulation', async () => {
    const { owner, familyId, created, messageId } = await prepare('private-group-replay');
    const actor = { accountId: owner.accountId, personId: owner.personId };
    const request = { actor, familyId, caseId: created.id };
    const started = await startAssessment(pool, {
      ...request, expectedCaseVersion: created.version, idempotencyKey: key('private-group-replay-start'),
    });
    expect(started.status).toBe(200);
    const groupId = crypto.randomUUID();
    const recordSide = async (source: string, statement: string) => {
      const { rows: [side] } = await admin.query(
        `INSERT INTO assertions (family_id, case_id, subject_person_id, source_person_id, source_kind,
            occurred_time_state, confirmation_status, kind, content, conflict_group_id)
         VALUES ($1, $2, $3, $3, 'SELF_STATEMENT', 'UNKNOWN', 'UNCONFIRMED', 'STATEMENT', $4, $5)
         RETURNING id`, [familyId, created.id, source, statement, groupId]
      );
      return { type: 'ASSERTION' as const, id: side.id as string };
    };
    const early = await recordSide(owner.personId, 'Synthetic first report');
    const late = await recordSide(owner.personId, 'Synthetic second report');
    const snapshot = content(messageId);
    const present = {
      ...request, expectedCaseVersion: started.body.caseVersion, idempotencyKey: key('private-group-replay-present'),
      content: {
        ...snapshot,
        conflicts: [{ topic: 'Synthetic timeline reports differ', conflictGroupId: groupId }],
        dependencyRefs: [...snapshot.dependencyRefs,
          ...[early, late].map((evidence) => ({ type: 'EVIDENCE' as const, evidence }))],
      },
    };
    const presented = await presentProblemFormulation(pool, present);
    expect(presented.status).toBe(200);
    expect(presented.body.current?.conflicts[0]?.conflictGroupId).toEqual(groupId);

    const member = await login('private-group-replay-member');
    await admin.query('INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)', [familyId, member.personId]);
    await recordSide(member.personId, 'Synthetic private third report');
    const replayed = await presentProblemFormulation(pool, present);
    expect(replayed.status).toBe(200);
    expect(replayed.body).toEqual({ caseVersion: presented.body.caseVersion, current: null });
  });

  it('checks the current bound assessment when presenting or correcting a working explanation', async () => {
    const { owner, familyId, created, messageId } = await prepare('decisive-conflict');
    const actor = { accountId: owner.accountId, personId: owner.personId };
    const request = { actor, familyId, caseId: created.id };
    const started = await startAssessment(pool, {
      ...request, expectedCaseVersion: created.version, idempotencyKey: key('decisive-conflict-start'),
    });
    expect(started.status).toBe(200);
    await withRlsTransaction(pool, { ...actor, familyId, purpose: 'FAMILY_MANAGEMENT' },
      (tx) => insertDigitalUseAssessmentTarget(tx, created.id, familyId, owner.personId, owner.personId)
    );
    const report = async (code: string, impacted: boolean) => {
      const assertion = await withRlsTransaction(pool, { ...actor, familyId, purpose: 'FAMILY_MANAGEMENT' },
        (tx) => recordStatement(tx, {
          ...request, actorAccountId: actor.accountId, actorPersonId: actor.personId, purpose: 'FAMILY_MANAGEMENT',
        }, {
          subjectPersonId: owner.personId, sourcePersonId: owner.personId, sourceKind: 'SELF_STATEMENT',
          occurredTimeState: 'UNKNOWN', confirmationStatus: 'UNCONFIRMED',
          content: `DUA:v1:a1001.impact.${code}:${JSON.stringify({ state: 'KNOWN', impacted })}`,
        })
      );
      return { type: 'ASSERTION' as const, id: assertion.id };
    };
    const yes = await report('sleep', true);
    const no = await report('sleep', false);
    const independent = await report('study_or_necessary_affairs', true);
    const base = content(messageId);
    const workingExplanation = {
      ...base,
      sceneFit: 'DIGITAL_USE',
      primaryProblem: { text: '学习受到影响。', evidenceRefs: [independent] },
      keyFactors: [{ text: '学习受到影响。', evidenceRefs: [independent] }],
      evidenceRefs: [...base.evidenceRefs, independent],
      dependencyRefs: [...base.dependencyRefs, { type: 'EVIDENCE' as const, evidence: independent }],
    };
    for (const reports of [[], [yes]]) {
      const omitted = await presentProblemFormulation(pool, {
        ...request, expectedCaseVersion: started.body.caseVersion, idempotencyKey: key('omitted-impact'),
        content: {
          ...workingExplanation,
          evidenceRefs: [...workingExplanation.evidenceRefs, ...reports],
          dependencyRefs: [...workingExplanation.dependencyRefs,
            ...reports.map((evidence) => ({ type: 'EVIDENCE' as const, evidence }))],
        },
      });
      expect(omitted.status).toBe(422);
    }
    const complete = await presentProblemFormulation(pool, {
      ...request, expectedCaseVersion: started.body.caseVersion, idempotencyKey: key('full-impact'),
      content: {
        ...workingExplanation,
        evidenceRefs: [...workingExplanation.evidenceRefs, yes, no],
        dependencyRefs: [...workingExplanation.dependencyRefs,
          ...[yes, no].map((evidence) => ({ type: 'EVIDENCE' as const, evidence }))],
        conflicts: [{ topic: '睡眠报告需核对。', evidenceRefs: [yes, no] }],
      },
    });
    expect(complete.status).toBe(200);
    const correction = await correctProblemFormulation(pool, {
      ...request, expectedCaseVersion: complete.body.caseVersion, formulationVersion: 1,
      idempotencyKey: key('omit-impact-in-correction'), changes: workingExplanation,
    });
    expect(correction.status).toBe(422);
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
    await withRlsTransaction(pool, { ...actor, familyId, purpose: 'FAMILY_MANAGEMENT' },
      (tx) => insertDigitalUseAssessmentTarget(tx, created.id, familyId, childId, owner.personId)
    );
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

    const omitDuration = {
      ...validContent,
      evidenceRefs: [...baseContent.evidenceRefs, sleep],
      conflicts: [],
      dependencyRefs: [...baseContent.dependencyRefs, { type: 'EVIDENCE' as const, evidence: sleep }],
    };
    const noDurationRefs = await presentProblemFormulation(pool, {
      ...request, idempotencyKey: key('omitted-duration-sides'), content: omitDuration,
    });
    expect(noDurationRefs.status).toBe(422);

    const presented = await presentProblemFormulation(pool, {
      ...request, idempotencyKey: key('present-structured-conflict'), content: validContent,
    });
    expect(presented.status).toBe(200);
    expect(presented.body.current?.conflicts[0]?.evidenceRefs).toEqual([short, long]);

    const droppedDuration = await correctProblemFormulation(pool, {
      ...request, expectedCaseVersion: presented.body.caseVersion,
      formulationVersion: 1, idempotencyKey: key('dropped-duration-sides'), changes: omitDuration,
    });
    expect(droppedDuration.status).toBe(422);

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