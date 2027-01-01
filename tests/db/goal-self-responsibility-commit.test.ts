import {recordGoalFixtureObservation,withGoalFixtureObservation} from '../support/goal-v3-observation-fixture.js';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { auth, commandHeaders, createFamily, createMember, loginWithLabel } from '../setup/api.js';
import { candidateSession, confirmerDecision, startBinding } from '../setup/identity-binding.js';
import { acceptInvite, createCase, invite, withdrawParticipation } from '../setup/participation.js';
import { createAdminPool } from '../setup/db.js';
import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

let closeDatabase: (() => Promise<void>) | undefined;
beforeAll(async () => {
  closeDatabase = await createGoalResponsibilityTestDatabase();
});
afterAll(async () => {
  await closeDatabase?.();
});

it.each(['retract', 'withdraw without dependency', 'withdraw with dependency', 'expire a Goal-only baseline'] as const)(
  'maintains exact Goal responsibility on %s', async (ending) => {
  const app = await buildIntakeFixtureApp();
  const admin = createAdminPool();
  const harness = { app, admin, async close() { await Promise.all([app.close(), admin.end()]); } };
  const migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  const dbApp = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const policyEvidenceRef = `evidence://tests/goal-self-responsibility/${randomUUID()}`;
  try {
    await migrator.connect();
    for (const feature of ['DIGITAL_USE_ASSESSMENT_RUNTIME', 'DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME']) {
      await migrator.query(
        `SELECT app.publish_compliance_feature_policy($1,'v1',NULL,1,
          'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
          'Canonical no-model integration fixture',$2,
          now() - interval '1 minute','migration:goal-self-responsibility')`,
        [feature, policyEvidenceRef]
      );
    }

    const label = randomUUID();
    const manager = await loginWithLabel(app, `goal-manager-${label}`);
    const family = await createFamily(app, manager.token, label);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id;
    const member = await createMember(app, manager.token, familyId, label, {
      ageBand: 'MINOR_14_17', ageBandSource: 'OTHER_MEMBER_RELAY',
    });
    expect(member.statusCode, member.body).toBe(201);
    const targetPersonId = member.json().personId;
    const created = await createCase(app, manager.token, label);
    expect(created.statusCode, created.body).toBe(201);
    const { id: caseId, version } = created.json();
    const casePath = `/api/v1/cases/${caseId}`;

    const message = await app.inject({
      method: 'POST', url: `${casePath}/messages`,
      headers: commandHeaders(manager.token, 'goal-parent-message'),
      payload: { content: 'I am concerned that evening phone use disrupts sleep.' },
    });
    expect(message.statusCode, message.body).toBe(201);
    const start = await app.inject({
      method: 'POST', url: `${casePath}/assessments`,
      headers: commandHeaders(manager.token, 'goal-assessment-start'),
      payload: { expectedCaseVersion: version, targetPersonId },
    });
    expect(start.statusCode, start.body).toBe(200);
    let scene = start.json();
    const respond = async (nodeCode: string, response: Record<string, unknown>) => {
      expect(scene.currentNode?.nodeCode).toBe(nodeCode);
      const result = await app.inject({
        method: 'POST', url: `${casePath}/scene/nodes/${nodeCode}/responses`,
        headers: commandHeaders(manager.token, 'goal-assessment-node'),
        payload: {
          targetPersonId, expectedCaseVersion: scene.caseVersion,
          expectedNodeRevision: scene.currentNode.revision, response,
          ...await readIntakePublicationRef(app, manager.token, caseId, nodeCode),
        },
      });
      expect(result.statusCode, result.body).toBe(200);
      scene = result.json();
    };
    await respond('A1001', {
      devices: ['PHONE'],
      purposeDurations: {
        learningResearchHomework: { state: 'KNOWN', minutesPerDay: 30, certainty: 'ESTIMATE' },
        necessaryContact: { state: 'KNOWN', minutesPerDay: 15, certainty: 'EXACT' },
        entertainmentGamingVideoSocialNonLearning: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
      },
      functionalImpact: {
        sleep: { state: 'KNOWN', impacted: true },
        studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false },
        realWorldActivityDisplacement: { state: 'KNOWN', impacted: false },
      },
    });
    await respond('01002', { state: 'KNOWN', selections: ['A'] });
    await respond('01003', { state: 'KNOWN', selection: 'A' });

    const presented = await app.inject({
      method: 'GET', url: `${casePath}/problem-formulations/current`, headers: auth(manager.token),
    });
    expect(presented.statusCode, presented.body).toBe(200);
    expect(presented.json().current?.status).toBe('PRESENTED');
    const confirmation = await app.inject({
      method: 'POST',
      url: `${casePath}/problem-formulations/${presented.json().current.version}/confirm`,
      headers: { ...commandHeaders(manager.token, 'goal-formulation'), 'if-match': `"case-v${scene.caseVersion}"` },
      payload: {},
    });
    expect(confirmation.statusCode, confirmation.body).toBe(200);
    const formulation = confirmation.json().current;
    expect(formulation?.status).toBe('CONFIRMED');

    const invitation = await invite(app, manager.token, caseId, targetPersonId);
    expect(invitation.statusCode, invitation.body).toBe(201);
    const { inviteToken, participationId } = invitation.json();
    const binding = await startBinding(harness, {
      guardian: manager, familyId, targetPersonId, invitationToken: inviteToken, participationId,
    }, `goal_responsibility_${label}`);
    const bindingDecision = await confirmerDecision(harness, manager.token, binding.attemptId, {
      personId: targetPersonId, decision: 'AFFIRM',
    });
    expect(bindingDecision.statusCode, bindingDecision.body).toBe(200);
    const candidate = await candidateSession(harness, binding.contextToken);
    expect(candidate.statusCode, candidate.body).toBe(200);
    const childToken = candidate.json().sessionToken;
    await dbApp.connect();
    if (ending === 'withdraw without dependency') {
      const { rows: [child] } = await harness.admin.query(
        'SELECT account_id FROM persons WHERE id=$1', [targetPersonId],
      );
      await dbApp.query('BEGIN');
      try {
        await dbApp.query("SELECT app.set_identity_context($1,'PARTICIPATION')", [child.account_id]);
        await dbApp.query("SELECT app.set_family_context($1,$2,'PARTICIPATION')", [familyId, targetPersonId]);
        await dbApp.query('SELECT app.lock_goal_responsibility_family($1)', [participationId]);
      } finally {
        await dbApp.query('ROLLBACK');
      }
      const pending = await withdrawParticipation(app, childToken, participationId, 'pending-goal-withdraw');
      expect(pending.statusCode, pending.body).toBe(409);
    }
    const accepted = await acceptInvite(app, childToken, inviteToken);
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json()).toMatchObject({ state: 'ACTIVE' });

    const currentCase = await app.inject({ method: 'GET', url: casePath, headers: auth(manager.token) });
    expect(currentCase.statusCode, currentCase.body).toBe(200);
    const { rows: [expiringBaseline] } = ending === 'expire a Goal-only baseline'
      ? await harness.admin.query<{ id: string }>(
          `INSERT INTO assertions
             (family_id, case_id, subject_person_id, source_kind, source_person_id,
              occurred_time_state, confirmation_status, kind, content, valid_from, valid_until)
           VALUES ($1, $2, $3, 'SELF_STATEMENT', $3, 'UNKNOWN', 'UNCONFIRMED',
                   'STATEMENT', 'My bedtime routine has been difficult this week.',
                   clock_timestamp(), clock_timestamp() + interval '5 seconds')
           RETURNING id`,
          [familyId, caseId, manager.personId],
        )
      : { rows: [] };
    const authored=await recordGoalFixtureObservation(app,{token:manager.token,caseId,caseVersion:currentCase.json().version,formulationId:formulation.id,formulationVersion:formulation.version});
    const saved = await app.inject({
      method: 'POST', url: `${casePath}/goals`,
      headers: {
        ...commandHeaders(manager.token, 'goal-save'),
        'if-match': `"case-v${currentCase.json().version}"`,
      },
      payload: withGoalFixtureObservation({
        operation: 'SAVE', problemFormulationId: formulation.id, problemFormulationVersion: formulation.version,
        baselineRefs: expiringBaseline
          ? [{ type: 'ASSERTION', id: expiringBaseline.id }]
          : [formulation.evidenceRefs[0]],
        clarification:{"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"Reduce evening disruption while preserving needed contact.","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}},
        targetDescription: 'Reduce evening disruption while preserving needed contact.',
        observationMethod: 'Observe bedtime and required-contact access.', observationWindow: '14 days',
        protectiveConditions: ['Preserve necessary family contact.', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
        parentActions: ['Use one agreed transition prompt.'], reviewPoint: 'After 14 days.',
        dependencyRefs: formulation.dependencyRefs, participantResponsibilities: [],
      },authored),
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const goal = saved.json();
    expect(goal).toMatchObject({ operation: 'SAVE', confirmationState: 'UNCONFIRMED', phase: 'GOALS' });

    if (expiringBaseline) {
      const keyId = 'http-goal-commit-' + randomUUID();
      const key = randomBytes(32);
      await migrator.query(
        'INSERT INTO app.goal_responsibility_commit_keys(key_id,secret_bytes) VALUES ($1,$2)',
        [keyId, key],
      );
      vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', keyId);
      vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', key.toString('hex'));
      try {
        const url = `/api/v1/participations/${participationId}/responses`;
        const confirm = (key: string) => app.inject({
          method: 'POST',
          url,
          headers: commandHeaders(childToken, key),
          payload: {
            operation: 'CONFIRM_GOAL_RESPONSIBILITY',
            goalId: goal.goalId,
            goalVersion: goal.goalVersion,
            expectedCaseVersion: goal.caseVersion,
            responsibility: 'I will choose a time to stop using my phone in the evening.',
          },
        });
        const first = await confirm('normal-expiring-goal-confirm');
        expect(first.statusCode, first.body).toBe(201);
        await vi.waitFor(async () => {
          const { rows: [basis] } = await harness.admin.query<{ expired: boolean }>(
            'SELECT valid_until <= clock_timestamp() AS expired FROM assertions WHERE id=$1',
            [expiringBaseline.id],
          );
          expect(basis?.expired).toBe(true);
        }, { timeout: 8_000, interval: 100 });
        for (const key of ['normal-expiring-goal-confirm', 'normal-expired-goal-confirm']) {
          const denied = await confirm(key);
          expect(denied.statusCode, denied.body).toBe(409);
          expect(denied.json()).toEqual({ code: 'CASE_PHASE_CONFLICT', message: 'Goal responsibility basis changed' });
        }
        const retracted = await app.inject({
          method: 'POST',
          url,
          headers: commandHeaders(childToken, 'normal-expired-goal-retract'),
          payload: { operation: 'RETRACT_GOAL_RESPONSIBILITY', assertionId: first.json().assertionId },
        });
        expect(retracted.statusCode, retracted.body).toBe(201);
        expect(retracted.json()).toMatchObject({
          operation: 'RETRACT_GOAL_RESPONSIBILITY', participationId, goalId: goal.goalId,
          basisGoalVersion: goal.goalVersion, retractedAssertionId: first.json().assertionId,
        });
        return;
      } finally {
        vi.unstubAllEnvs();
      }
    }

    const { rows: [current] } = await harness.admin.query(
      `SELECT p.account_id,a.session_epoch,c.version,g.id AS goal_row_id
       FROM persons p JOIN accounts a ON a.id=p.account_id
       JOIN cases c ON c.id=$2 JOIN goals g ON g.case_id=c.id AND g.goal_id=$3
       WHERE p.id=$1`,
      [targetPersonId, caseId, goal.goalId],
    );
    const protocol = 'xiaoshuyin.goal-responsibility.commit.v1';
    const keyId = 'goal-commit-' + randomUUID();
    const key = randomBytes(32);
    await migrator.query('INSERT INTO app.goal_responsibility_commit_keys(key_id,secret_bytes) VALUES ($1,$2)',
      [keyId, key]);
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const freshAssertionId = randomUUID();
    const responsibility = 'I will choose a time to stop using my phone in the evening.';
    const positive = {
      basisGoalRowId: current.goal_row_id, basisGoalId: goal.goalId, basisGoalVersion: goal.goalVersion,
      currentFormulationId: formulation.id, currentFormulationVersion: formulation.version,
      canonicalAction: responsibility,
    };
    async function commit(command: string, originalAssertionId: string | null, resultAssertionId: string) {
      await dbApp.query('BEGIN');
      try {
        await dbApp.query("SELECT app.set_identity_context($1,'PARTICIPATION')", [current.account_id]);
        await dbApp.query("SELECT app.set_family_context($1,$2,'PARTICIPATION')", [familyId, targetPersonId]);
        const { rows: [time] } = await dbApp.query(
          `SELECT pg_current_xact_id()::text AS transaction_id,clock_timestamp() AS now,version
           FROM cases WHERE id=$1 AND family_id=$2`, [caseId, familyId],
        );
        const now = (time.now as Date).getTime();
        const isRetraction = command === 'RETRACT_GOAL_RESPONSIBILITY';
        const requestIdentity = isRetraction ? 'retraction' : 'confirmation';
        const payload = JSON.stringify({
          protocol, command, accountId: current.account_id, personId: targetPersonId,
          sessionEpoch: Number(current.session_epoch), sessionExp: Math.floor(now / 1000) + 60,
          familyId, caseId, participationId, currentCaseVersion: time.version, originalAssertionId,
          resultAssertionId, requestHash: hash(requestIdentity), idempotencyKeyHash: hash('key-' + requestIdentity),
          transactionId: time.transaction_id, issuedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 20_000).toISOString(), ...(isRetraction ? {} : positive),
        });
        const mac = createHmac('sha256', key);
        for (const field of [protocol, keyId, payload]) {
          const bytes = Buffer.from(field, 'utf8');
          const length = Buffer.alloc(4);
          length.writeUInt32BE(bytes.length);
          mac.update(length).update(bytes);
        }
        const { rows: [receipt] } = await dbApp.query(
          'SELECT * FROM app.commit_goal_responsibility($1,$2,$3)', [keyId, payload, mac.digest()],
        );
        await dbApp.query('COMMIT');
        return receipt;
      } catch (error) {
        await dbApp.query('ROLLBACK');
        throw error;
      }
    }

    const readAssertionAudit = async () => (await harness.admin.query(
      `SELECT family_id,actor_account_id,event_type,resource_type,resource_id,metadata
       FROM business_audit_events WHERE actor_account_id=$1 AND event_type='ASSERTION_RECORDED'
       ORDER BY occurred_at,id`, [current.account_id],
    )).rows;
    const assertionAudit = (resourceId: string) => ({
      family_id: familyId, actor_account_id: current.account_id, event_type: 'ASSERTION_RECORDED',
      resource_type: 'ASSERTION', resource_id: resourceId, metadata: {},
    });
    await expect(readAssertionAudit()).resolves.toEqual([]);
    const confirmed = await commit('CONFIRM_GOAL_RESPONSIBILITY', null, freshAssertionId);
    expect(confirmed).toEqual({
      assertion_id: freshAssertionId, goal_id: goal.goalId, basis_goal_version: goal.goalVersion,
      recorded_at: expect.any(Date),
    });
    await expect(readAssertionAudit()).resolves.toEqual([assertionAudit(freshAssertionId)]);
    await expect(commit('REVALIDATE_CONFIRMATION_RECEIPT', null, freshAssertionId)).resolves.toEqual(confirmed);
    await expect(readAssertionAudit()).resolves.toEqual([assertionAudit(freshAssertionId)]);
    if (ending === 'withdraw without dependency') {
      const baseline = (await harness.admin.query(
        'SELECT version,lifecycle_status,confirmation_state,review_state FROM goals WHERE id=$1',
        [current.goal_row_id],
      )).rows;
      const result = await withdrawParticipation(app, childToken, participationId);
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json()).toMatchObject({ state: 'WITHDRAWN' });
      expect((await harness.admin.query(
        'SELECT version,lifecycle_status,confirmation_state,review_state FROM goals WHERE id=$1',
        [current.goal_row_id],
      )).rows).toEqual(baseline);
      expect((await harness.admin.query(
        "SELECT count(*)::int AS count FROM business_audit_events WHERE resource_id=$1 AND event_type='GOAL_REVIEW_STATE_CHANGED'",
        [goal.goalId],
      )).rows).toEqual([{ count: 0 }]);
      return;
    }
    const successorId = randomUUID();
    const retracted = await commit('RETRACT_GOAL_RESPONSIBILITY', freshAssertionId, successorId);
    expect(retracted).toEqual({ ...confirmed, assertion_id: successorId, recorded_at: expect.any(Date) });
    const initialAudits = [assertionAudit(freshAssertionId), assertionAudit(successorId)];
    await expect(readAssertionAudit()).resolves.toEqual(initialAudits);
    await expect(commit('REVALIDATE_CONFIRMATION_RECEIPT', null, freshAssertionId))
      .rejects.toMatchObject({ code: '23514', message: 'GOAL_RESPONSIBILITY_BASIS_CHANGED' });
    await expect(commit('RETRACT_GOAL_RESPONSIBILITY', freshAssertionId, randomUUID()))
      .rejects.toMatchObject({ code: '23514', message: 'GOAL_RESPONSIBILITY_BASIS_CHANGED' });
    await expect(readAssertionAudit()).resolves.toEqual(initialAudits);
    const { rows } = await harness.admin.query(
      `SELECT id,content,supersedes_id,recorded_at,responsibility_event
       FROM assertions WHERE id=ANY($1::uuid[]) ORDER BY recorded_at,id`,
      [[freshAssertionId, successorId]],
    );
    expect(rows).toEqual([
      { id: freshAssertionId, content: responsibility, supersedes_id: null,
        recorded_at: confirmed.recorded_at, responsibility_event: 'CONFIRMED' },
      { id: successorId, content: responsibility, supersedes_id: freshAssertionId,
        recorded_at: retracted.recorded_at, responsibility_event: 'RETRACTED' },
    ]);
    const saveSuccessor = async (sourceId: string) => {
      await dbApp.query('BEGIN');
      try {
        await dbApp.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [manager.accountId]);
        await dbApp.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')", [familyId, manager.personId]);
        await dbApp.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [familyId]);
        const ref = { type: 'ASSERTION', id: sourceId };
        await dbApp.query("UPDATE goals SET lifecycle_status='SUPERSEDED' WHERE id=$1", [current.goal_row_id]);
        const { rows: [successor] } = await dbApp.query(
          `INSERT INTO goals (
            goal_id,family_id,case_id,version,problem_formulation_id,problem_formulation_version,
            baseline_refs,target_description,observation_method,observation_window,protective_conditions,
            parent_actions,review_point,dependency_refs,participant_responsibilities,saved_by_person_id,supersedes_version,clarification
          ) SELECT goal_id,family_id,case_id,version+1,problem_formulation_id,problem_formulation_version,
            baseline_refs,target_description,observation_method,observation_window,protective_conditions,
            parent_actions,review_point,dependency_refs || $2::jsonb,$3::jsonb,saved_by_person_id,version,clarification
          FROM goals WHERE id=$1 RETURNING id,version`, [
            current.goal_row_id,
            JSON.stringify([{ type: 'EVIDENCE', evidence: ref }]),
            JSON.stringify([{ personId: targetPersonId, responsibility, evidenceRefs: [ref] }]),
          ],
        );
        const bumped=await dbApp.query('UPDATE cases SET version=version+1,updated_at=now() WHERE id=$1 AND version=$2 RETURNING version',[caseId,current.version]);
        expect(bumped.rows).toEqual([{version:current.version+1}]);
        await dbApp.query("INSERT INTO business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id,metadata) VALUES($1,$2,'GOAL_SAVED','GOAL',$3,$4::jsonb)",
          [familyId,manager.accountId,goal.goalId,JSON.stringify({goalVersion:successor.version,caseId,caseVersion:current.version+1,problemFormulationId:formulation.id,problemFormulationVersion:formulation.version})]);
        await dbApp.query('COMMIT');
        return successor;
      } catch (error) {
        await dbApp.query('ROLLBACK');
        throw error;
      }
    };
    await expect(saveSuccessor(freshAssertionId))
      .rejects.toMatchObject({ code: '23514', message: 'GOAL_RESPONSIBILITY_BASIS_CHANGED' });
    const currentProof = randomUUID();
    await commit('CONFIRM_GOAL_RESPONSIBILITY', null, currentProof);
    await expect(saveSuccessor(currentProof)).resolves.toMatchObject({ version: goal.goalVersion + 1 });
    const { rows: versions } = await harness.admin.query(
      'SELECT version,lifecycle_status FROM goals WHERE goal_id=$1 ORDER BY version', [goal.goalId],
    );
    expect(versions).toEqual([
      { version: goal.goalVersion, lifecycle_status: 'SUPERSEDED' },
      { version: goal.goalVersion + 1, lifecycle_status: 'ACTIVE' },
    ]);
    await harness.admin.query(
      `INSERT INTO scene_node_states
        (family_id,case_id,scene_package_version,node_code,source_node_code,status,completed_at)
       SELECT family_id,case_id,scene_package_version,'A2010','A2007','COMPLETED',now()
       FROM scene_node_states WHERE case_id=$1 AND node_code='A1001'`, [caseId],
    );
    await dbApp.query('BEGIN');
    try {
      await dbApp.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [manager.accountId]);
      await dbApp.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')", [familyId, manager.personId]);
      const { rows: [transition] } = await dbApp.query(
        'SELECT app.confirm_goal_transition($1,$2,$3,$4,$5) AS version',
        [caseId, current.version+1, goal.goalId, goal.goalVersion + 1, manager.personId],
      );
      expect(transition).toEqual({ version: current.version + 2 });
      await dbApp.query('COMMIT');
    } catch (error) {
      await dbApp.query('ROLLBACK');
      throw error;
    }

    const readConsumerState = async () => (await harness.admin.query(
      `SELECT c.phase,g.confirmation_state,g.review_state
       FROM cases c JOIN goals g ON g.case_id=c.id WHERE g.goal_id=$1 AND g.version=$2`,
      [goal.goalId, goal.goalVersion + 1],
    )).rows[0];
    await expect(readConsumerState()).resolves.toEqual({
      phase: 'PLANNING', confirmation_state: 'CONFIRMED', review_state: 'CURRENT',
    });
    const requirePlanResponsibility = async () => {
      await migrator.query('BEGIN');
      try {
        await migrator.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [manager.accountId]);
        await migrator.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')", [familyId, manager.personId]);
        await migrator.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [familyId]);
        await migrator.query(
          'SELECT app.require_sourced_plan_task_responsibility($1,$2,$3,$4,$5,$6,$7)',
          [caseId, familyId, goal.goalId, goal.goalVersion + 1, manager.personId, targetPersonId, responsibility],
        );
      } finally {
        await migrator.query('ROLLBACK');
      }
    };
    await expect(requirePlanResponsibility()).resolves.toBeUndefined();
    if (ending === 'withdraw with dependency') {
      const result = await withdrawParticipation(app, childToken, participationId, 'bound-goal-withdraw');
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json()).toMatchObject({ state: 'WITHDRAWN' });
      const replay = await withdrawParticipation(app, childToken, participationId, 'bound-goal-withdraw');
      expect(replay.statusCode, replay.body).toBe(200);
      expect(replay.json()).toEqual(result.json());
      expect((await harness.admin.query(
        `SELECT responsibility_event,supersedes_id FROM assertions
         WHERE id=$1 OR supersedes_id=$1 ORDER BY id`, [currentProof],
      )).rows).toEqual([{ responsibility_event: 'CONFIRMED', supersedes_id: null }]);
      const { rows: audit } = await harness.admin.query(
        `SELECT actor_account_id,metadata->'dependency'->'evidence'->>'id' AS source_id
         FROM business_audit_events WHERE resource_id=$1 AND event_type='GOAL_REVIEW_STATE_CHANGED'`,
        [goal.goalId],
      );
      expect(audit).toEqual([{ actor_account_id: current.account_id, source_id: currentProof }]);
    } else {
      await commit('RETRACT_GOAL_RESPONSIBILITY', currentProof, randomUUID());
    }
    await expect(readConsumerState()).resolves.toEqual({
      phase: 'PLANNING', confirmation_state: 'CONFIRMED', review_state: 'NEEDS_REVIEW',
    });
    await expect(requirePlanResponsibility())
      .rejects.toMatchObject({ code: '23514', message: 'PLAN_TASK_RESPONSIBILITY_NOT_AUTHORIZED' });
  } finally {
    try {
      await harness.admin.query(
        'DELETE FROM compliance_feature_policies WHERE review_evidence_ref = $1', [policyEvidenceRef],
      );
    } finally {
      await Promise.all([dbApp.end(), migrator.end(), harness.close()]);
    }
  }
});
