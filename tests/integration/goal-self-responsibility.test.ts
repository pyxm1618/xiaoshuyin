import {recordGoalFixtureObservation,withGoalFixtureObservation} from '../support/goal-v3-observation-fixture.js';
import { buildIntakeFixtureApp, readIntakePublicationRef } from '../support/intake-publication.js';
import { createInterventionDefinitionCandidate } from '../../apps/server/api/src/services/intervention-definitions.js';
import { TEST_ONLY_QUALIFICATION_PROVIDER, interventionSemantic } from '../support/intervention.js';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { auth, commandHeaders, createFamily, createMember, loginWithLabel } from '../setup/api.js';
import { candidateSession, confirmerDecision, startBinding } from '../setup/identity-binding.js';
import { acceptInvite, createCase, invite, withdrawParticipation } from '../setup/participation.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

let closeDatabase: (() => Promise<void>) | undefined;
beforeAll(async () => {
  closeDatabase = await createGoalResponsibilityTestDatabase();
});
afterAll(async () => {
  await closeDatabase?.();
});

it('records and retracts an active minor’s explicit Goal responsibility while preserving ordinary replies', async () => {
  const app = await buildIntakeFixtureApp();
  const admin = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  const harness = { app, admin, close: async () => { await admin.end(); await app.close(); } };
  const applicationPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  const migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  const policyEvidenceRef = `evidence://tests/goal-self-responsibility/${randomUUID()}`;
  const keyId = `goal_responsibility_http_${randomUUID()}`;
  const secret = randomBytes(32);
  try {
    await migrator.connect();
    await migrator.query(
      'INSERT INTO app.goal_responsibility_commit_keys (key_id, secret_bytes) VALUES ($1, $2)',
      [keyId, secret]
    );
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY_ID', keyId);
    vi.stubEnv('GOAL_RESPONSIBILITY_COMMIT_KEY', secret.toString('hex'));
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
          ...await readIntakePublicationRef(app, manager.token, casePath.split('/').at(-1)!, nodeCode),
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
    const refreshedScene = await app.inject({
      method: 'GET', url: `${casePath}/scene`, headers: auth(manager.token),
    });
    expect(refreshedScene.statusCode, refreshedScene.body).toBe(200);
    scene = refreshedScene.json();
    await respond('A2003', {
      expectedDuration: { state: 'KNOWN', minutesPerDay: 90, certainty: 'ESTIMATE' },
      reason: { state: 'KNOWN', text: 'Reduce disruption around daily routines.' },
      priorMethods: { state: 'UNKNOWN' },
      observedEffect: { state: 'UNKNOWN' },
      difficulties: { state: 'KNOWN', text: 'Transitions are difficult.' },
    });
    await respond('A2004', { decision: 'YES' });
    await respond('A2005', { decision: 'WILLING' });
    await respond('A2007', { timeline: { reviewDate: '2026-12-01', cadence: 'weekly' } });
    await respond('A2010', { action: 'GENERATE_SUMMARY' });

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
    const accepted = await acceptInvite(app, childToken, inviteToken);
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json()).toMatchObject({ state: 'ACTIVE' });

    const currentCase = await app.inject({ method: 'GET', url: casePath, headers: auth(manager.token) });
    expect(currentCase.statusCode, currentCase.body).toBe(200);
    const v2Payload = {
      operation: 'SAVE', clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"Reduce evening disruption while preserving needed contact.","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const, problemFormulationId: formulation.id, problemFormulationVersion: formulation.version,
      baselineRefs: [formulation.evidenceRefs[0]],
      targetDescription: 'Reduce evening disruption while preserving needed contact.',
      observationMethod: 'Observe bedtime and required-contact access.', observationWindow: '14 days',
      protectiveConditions: ['Preserve necessary family contact.', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
      parentActions: ['Use one agreed transition prompt.'], reviewPoint: 'After 14 days.',
      dependencyRefs: formulation.dependencyRefs, participantResponsibilities: [],
    };
    const receipt=await recordGoalFixtureObservation(app,{token:manager.token,caseId,caseVersion:currentCase.json().version,
      formulationId:formulation.id,formulationVersion:formulation.version});
    const savedPayload=withGoalFixtureObservation(v2Payload,receipt);
    const draft=await app.inject({method:'POST',url:casePath+'/goals',headers:{...commandHeaders(manager.token,'goal-draft'),
      'if-match':`"case-v${currentCase.json().version}"`},payload:{...savedPayload,clarification:{...savedPayload.clarification,adoption:'DRAFT'}}});
    expect(draft.statusCode,draft.body).toBe(201);expect(draft.json().goalVersion).toBe(1);
    const readOriginal=await app.inject({method:'GET',url:casePath+'/goals/current?baselineForGoalId='+draft.json().goalId+'&baselineForGoalVersion=1',headers:auth(manager.token)});
    expect(readOriginal.json().ownOriginalBaseline).toMatchObject({state:'AVAILABLE',messageId:receipt.id});
    const saved = await app.inject({
      method: 'POST', url: `${casePath}/goals`,
      headers: {
        ...commandHeaders(manager.token, 'goal-save'),
        'if-match': `"case-v${draft.json().caseVersion}"`,
      },
      payload: savedPayload,
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const goal = saved.json();
    expect(goal).toMatchObject({ operation: 'SAVE', goalVersion:2, confirmationState: 'UNCONFIRMED', phase: 'GOALS' });
    const countObservations=async()=> (await harness.admin.query(`SELECT
      (SELECT count(*)::int FROM app.goal_observation_sources WHERE case_id=$1) AS sources,
      (SELECT count(*)::int FROM app.goal_observation_selections l JOIN goals g ON g.id=l.goal_row_id WHERE g.case_id=$1) AS selections,
      (SELECT count(*)::int FROM dialogue_messages WHERE case_id=$1) AS messages`,[caseId])).rows[0];
    const beforeResponsibility=await countObservations();
    expect(beforeResponsibility.selections).toBe(1);

    const responsesUrl = `/api/v1/participations/${participationId}/responses`;
    const content = 'I would like to discuss the bedtime routine.';
    const ordinary = await app.inject({
      method: 'POST', url: responsesUrl, headers: commandHeaders(childToken, 'goal-ordinary-reply'),
      payload: { content },
    });
    expect(ordinary.statusCode, ordinary.body).toBe(201);
    expect(ordinary.json()).toMatchObject({ caseId, participationId, authorPersonId: targetPersonId, content });
    expect(ordinary.json()).not.toHaveProperty('operation');
    expect(ordinary.json()).not.toHaveProperty('assertionId');
    const afterOrdinary=await countObservations();
    expect(afterOrdinary).toEqual({...beforeResponsibility,messages:beforeResponsibility.messages+1});

    const basisCase = await app.inject({ method: 'GET', url: casePath, headers: auth(manager.token) });
    expect(basisCase.statusCode, basisCase.body).toBe(200);
    const confirmRequest = {
      method: 'POST' as const, url: responsesUrl, headers: commandHeaders(childToken, 'goal-commitment'),
      payload: {
        operation: 'CONFIRM_GOAL_RESPONSIBILITY', goalId: goal.goalId, goalVersion: goal.goalVersion,
        expectedCaseVersion: basisCase.json().version,
        responsibility: 'I will leave my phone outside my bedroom on school nights.',
      },
    };
    const commitment = await app.inject(confirmRequest);
    expect(commitment.statusCode, commitment.body).toBe(201);
    expect(commitment.json()).toEqual({
      operation: 'CONFIRM_GOAL_RESPONSIBILITY', participationId, goalId: goal.goalId,
      basisGoalVersion: goal.goalVersion, assertionId: expect.any(String), recordedAt: expect.any(String),
    });

    const originalAssertionId = commitment.json().assertionId;
    const confirmRetry = await app.inject(confirmRequest);
    expect(confirmRetry.statusCode, confirmRetry.body).toBe(201);
    expect(confirmRetry.json()).toEqual(commitment.json());
    const retractRequest = {
      method: 'POST' as const, url: responsesUrl, headers: commandHeaders(childToken, 'goal-retraction'),
      payload: { operation: 'RETRACT_GOAL_RESPONSIBILITY', assertionId: originalAssertionId },
    };
    const retraction = await app.inject(retractRequest);
    expect(retraction.statusCode, retraction.body).toBe(201);
    expect(retraction.json()).toEqual({
      operation: 'RETRACT_GOAL_RESPONSIBILITY', participationId, goalId: goal.goalId,
      basisGoalVersion: goal.goalVersion, assertionId: expect.any(String), recordedAt: expect.any(String),
      retractedAssertionId: originalAssertionId,
    });
    expect(retraction.json().assertionId).not.toBe(originalAssertionId);
    const withdrawnConfirmation = await app.inject(confirmRequest);
    expect(withdrawnConfirmation.statusCode, withdrawnConfirmation.body).toBe(409);
    expect(withdrawnConfirmation.json()).not.toHaveProperty('assertionId');
    const replay = await app.inject(retractRequest);
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json()).toEqual(retraction.json());

    const saveSharedGoal = (assertionId: string, requestKey: string, changedClarification = false) => {
      const evidence = { type: 'ASSERTION', id: assertionId };
      return app.inject({
        method: 'POST', url: `${casePath}/goals`,
        headers: {
          ...commandHeaders(manager.token, requestKey),
          'if-match': `"case-v${basisCase.json().version}"`,
        },
        payload: {
          ...savedPayload,
          ...(changedClarification ? {clarification:{intent:'OBEDIENCE_ONLY',reduction:'NO'}} : {}),
          dependencyRefs: [...savedPayload.dependencyRefs, { type: 'EVIDENCE', evidence }],
          participantResponsibilities: [{
            personId: targetPersonId,
            responsibility: confirmRequest.payload.responsibility,
            evidenceRefs: [evidence],
          }],
        },
      });
    };
    const withdrawnSave = await saveSharedGoal(originalAssertionId, 'goal-save-after-retraction');
    expect(withdrawnSave.statusCode, withdrawnSave.body).toBe(409);

    const renewed = await app.inject({
      ...confirmRequest,
      headers: commandHeaders(childToken, 'goal-renewed-commitment'),
    });
    expect(renewed.statusCode, renewed.body).toBe(201);
    const renewedAssertionId = renewed.json().assertionId;
    const changed=await saveSharedGoal(renewedAssertionId,'goal-other-basis',true);
    expect(changed.statusCode,changed.body).toBe(409);
    const sharedGoal = await saveSharedGoal(renewedAssertionId, 'goal-save-with-current-commitment');
    expect(sharedGoal.statusCode, sharedGoal.body).toBe(201);
    expect(sharedGoal.json()).toMatchObject({
      goalId: goal.goalId, goalVersion: goal.goalVersion + 1, confirmationState: 'UNCONFIRMED',
    });

    const childRead=await app.inject({method:'GET',url:casePath+'/goals/current?observationForGoalId='+goal.goalId+'&observationForGoalVersion=3&observationKind=ADOPTED',headers:auth(childToken)});
    expect(childRead.body).not.toContain(receipt.id);
    const successor=await app.inject({method:'GET',url:casePath+'/goals/current?observationForGoalId='+goal.goalId+'&observationForGoalVersion=3&observationKind=ADOPTED',headers:auth(manager.token)});
    expect(successor.statusCode,successor.body).toBe(200);
    expect(successor.json().confirm.decision).toBe('ALLOWED');
    expect(successor.json().ownCurrentObservation).toMatchObject({state:'AVAILABLE',kind:'ADOPTED',messageId:receipt.id,proof:{kind:'RESPONSIBILITY_SUCCESSOR',adoptedGoalVersion:2}});
    expect(successor.json().ownCurrentObservation.proof).not.toHaveProperty('selectionToken');
    expect(await countObservations()).toEqual(afterOrdinary);
    const confirmedGoal = await app.inject({
      method: 'POST', url: `${casePath}/goals`,
      headers: {
        ...commandHeaders(manager.token, 'goal-confirm-with-current-commitment'),
        'if-match': `"case-v${sharedGoal.json().caseVersion}"`,
      },
      payload: { operation: 'CONFIRM', goalId: goal.goalId, goalVersion: sharedGoal.json().goalVersion },
    });
    expect(confirmedGoal.statusCode, confirmedGoal.body).toBe(200);
    expect(confirmedGoal.json()).toMatchObject({ confirmationState: 'CONFIRMED', phase: 'PLANNING',goalVersion:3 });
    expect(await countObservations()).toEqual(afterOrdinary);

    const reviewer = await loginWithLabel(app, `goal-plan-reviewer-${label}`);
    await harness.admin.query(
      `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id)
       VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)`,
      [reviewer.accountId, reviewer.personId],
    );
    const interventionCode = 'PLAN_' + reviewer.personId.replaceAll('-', '').toUpperCase();
    const definition = await createInterventionDefinitionCandidate(applicationPool, {
      actor: reviewer, sceneId: 'DIGITAL_USE', interventionCode,
      semantic: interventionSemantic(), approvalScope: 'DIGITAL_USE',
      idempotencyKey: `goal-plan-fixture-${label}`,
    }, TEST_ONLY_QUALIFICATION_PROVIDER);
    const goalVersion = sharedGoal.json().goalVersion;
    const planTask = {
      ownerPersonId: targetPersonId, requiredCollaboratorPersonIds: [],
      action: confirmRequest.payload.responsibility, triggerOrCadence: 'School nights',
      observationMethod: 'Caregiver observation', supportOrBarrierPlan: 'Leave a charging spot outside the room',
    };
    // As in the 056 storage suite, the synthetic selection and snapshot use the
    // migrator fixture lane. The Goal, action and Assertion originate in HTTP.
    const persistSnapshot = async (planId: string, version: number, predecessor: string | null) => {
      await migrator.query('BEGIN');
      try {
        await migrator.query('SELECT app.set_identity_context($1,$2)', [manager.accountId, 'FAMILY_MANAGEMENT']);
        await migrator.query('SELECT app.set_family_context($1,$2,$3)', [familyId, manager.personId, 'FAMILY_MANAGEMENT']);
        const { rows: [instance] } = await migrator.query(
          `INSERT INTO intervention_instances
             (family_id,case_id,owner_person_id,goal_id,goal_version,problem_formulation_id,
              problem_formulation_version,scene_id,stream_code,scene_package_version,intervention_code,
              intervention_definition_id,intervention_definition_version,intervention_definition_hash,
              rationale,eligibility_result,dependency_refs)
           SELECT family_id,case_id,$4,goal_id,version,problem_formulation_id,
             problem_formulation_version,'DIGITAL_USE','FAMILY_ALLIANCE','v1',$5,$6,$7,$8,
             'Synthetic storage fixture','{"allowed":true}',dependency_refs
           FROM goals WHERE case_id=$1 AND goal_id=$2 AND version=$3 RETURNING id`,
          [caseId, goal.goalId, goalVersion, manager.personId, interventionCode,
            definition.id, definition.version, definition.contentHash],
        );
        await migrator.query(
          `INSERT INTO plan_version_interventions
             (plan_version_id,position,intervention_instance_id,case_id,family_id,plan_owner_person_id,
              goal_id,goal_version,problem_formulation_id,problem_formulation_version)
           SELECT $4,1,$5,case_id,family_id,$6,goal_id,version,problem_formulation_id,problem_formulation_version
           FROM goals WHERE case_id=$1 AND goal_id=$2 AND version=$3`,
          [caseId, goal.goalId, goalVersion, planId, instance.id, manager.personId],
        );
        const { rows: [snapshot] } = await migrator.query(
          `INSERT INTO plan_versions
             (id,case_id,family_id,owner_person_id,goal_id,goal_version,problem_formulation_id,
              problem_formulation_version,version,predecessor_plan_version_id,plan_format,rationale,tasks,
              review_at,review_conditions,adjust_conditions,pause_conditions,safety_conditions,dependency_refs)
           SELECT $4,case_id,family_id,$5,goal_id,version,problem_formulation_id,problem_formulation_version,
             $6,$7,'FAMILY_AGREEMENT','Synthetic storage fixture',$8,now()+interval '8 days',
             '["Review"]','["Adjust"]','["Pause"]','["Stop"]',dependency_refs
           FROM goals WHERE case_id=$1 AND goal_id=$2 AND version=$3
           RETURNING id, goal_id, goal_version, tasks, dependency_refs, status, content_hash`,
          [caseId, goal.goalId, goalVersion, planId, manager.personId, version, predecessor, JSON.stringify([planTask])],
        );
        await migrator.query('COMMIT');
        return snapshot;
      } catch (error) {
        await migrator.query('ROLLBACK');
        throw error;
      }
    };
    const planId = randomUUID();
    const snapshot = await persistSnapshot(planId, 1, null);
    expect(snapshot).toMatchObject({
      id: planId, goal_id: goal.goalId, goal_version: goalVersion, tasks: [planTask],
      status: 'DRAFT', content_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(snapshot.dependency_refs).toContainEqual({
      type: 'EVIDENCE', evidence: { type: 'ASSERTION', id: renewedAssertionId },
    });

    const withdrawn = await withdrawParticipation(app, childToken, participationId);
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    expect(withdrawn.json()).toMatchObject({ state: 'WITHDRAWN' });
    const { rows } = await harness.admin.query(
      'SELECT confirmation_state, review_state FROM goals WHERE case_id = $1 AND goal_id = $2 AND version = $3',
      [caseId, goal.goalId, sharedGoal.json().goalVersion]
    );
    expect(rows).toEqual([{ confirmation_state: 'CONFIRMED', review_state: 'NEEDS_REVIEW' }]);
    await expect(persistSnapshot(randomUUID(), 2, planId)).rejects.toMatchObject({
      code: '23514', message: 'CAREGIVER_DRAFT_GOAL_NOT_CURRENT',
    });
    const { rows: history } = await harness.admin.query(
      'SELECT id, goal_id, goal_version, tasks, dependency_refs, status, content_hash FROM plan_versions WHERE case_id=$1',
      [caseId],
    );
    expect(history).toEqual([snapshot]);
    const { rows: effects } = await harness.admin.query(
      `SELECT
         (SELECT count(*)::int FROM intervention_instances WHERE case_id=$1) AS selections,
         (SELECT count(*)::int FROM plan_version_interventions WHERE case_id=$1) AS links,
         (SELECT count(*)::int FROM tasks WHERE case_id=$1) AS tasks`, [caseId],
    );
    expect(effects).toEqual([{ selections: 1, links: 1, tasks: 0 }]);
  } finally {
    vi.unstubAllEnvs();
    try {
      await harness.admin.query(
        'DELETE FROM compliance_feature_policies WHERE review_evidence_ref = $1',
        [policyEvidenceRef]
      );
    } finally {
      await applicationPool.end();
      await migrator.end();
      await harness.close();
    }
  }
});
