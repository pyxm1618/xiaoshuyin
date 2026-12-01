import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { auth, commandHeaders, createFamily, createMember, loginWithLabel } from '../setup/api.js';
import { candidateSession, confirmerDecision, startBinding } from '../setup/identity-binding.js';
import { acceptInvite, buildParticipationApp, createCase, invite, withdrawParticipation } from '../setup/participation.js';

it('records and retracts an active minor’s explicit Goal responsibility while preserving ordinary replies', async () => {
  const harness = await buildParticipationApp();
  const { app } = harness;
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
    const savedPayload = {
      operation: 'SAVE', problemFormulationId: formulation.id, problemFormulationVersion: formulation.version,
      baselineRefs: [formulation.evidenceRefs[0]],
      targetDescription: 'Reduce evening disruption while preserving needed contact.',
      observationMethod: 'Observe bedtime and required-contact access.', observationWindow: '14 days',
      protectiveConditions: ['Preserve necessary family contact.'],
      parentActions: ['Use one agreed transition prompt.'], reviewPoint: 'After 14 days.',
      dependencyRefs: formulation.dependencyRefs, participantResponsibilities: [],
    };
    const saved = await app.inject({
      method: 'POST', url: `${casePath}/goals`,
      headers: {
        ...commandHeaders(manager.token, 'goal-save'),
        'if-match': `"case-v${currentCase.json().version}"`,
      },
      payload: savedPayload,
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const goal = saved.json();
    expect(goal).toMatchObject({ operation: 'SAVE', confirmationState: 'UNCONFIRMED', phase: 'GOALS' });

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

    const saveSharedGoal = (assertionId: string, requestKey: string) => {
      const evidence = { type: 'ASSERTION', id: assertionId };
      return app.inject({
        method: 'POST', url: `${casePath}/goals`,
        headers: {
          ...commandHeaders(manager.token, requestKey),
          'if-match': `"case-v${basisCase.json().version}"`,
        },
        payload: {
          ...savedPayload,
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
    const sharedGoal = await saveSharedGoal(renewedAssertionId, 'goal-save-with-current-commitment');
    expect(sharedGoal.statusCode, sharedGoal.body).toBe(201);
    expect(sharedGoal.json()).toMatchObject({
      goalId: goal.goalId, goalVersion: goal.goalVersion + 1, confirmationState: 'UNCONFIRMED',
    });

    const confirmedGoal = await app.inject({
      method: 'POST', url: `${casePath}/goals`,
      headers: {
        ...commandHeaders(manager.token, 'goal-confirm-with-current-commitment'),
        'if-match': `"case-v${sharedGoal.json().caseVersion}"`,
      },
      payload: { operation: 'CONFIRM', goalId: goal.goalId, goalVersion: sharedGoal.json().goalVersion },
    });
    expect(confirmedGoal.statusCode, confirmedGoal.body).toBe(200);
    expect(confirmedGoal.json()).toMatchObject({ confirmationState: 'CONFIRMED', phase: 'PLANNING' });

    const withdrawn = await withdrawParticipation(app, childToken, participationId);
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    expect(withdrawn.json()).toMatchObject({ state: 'WITHDRAWN' });
    const { rows } = await harness.admin.query(
      'SELECT confirmation_state, review_state FROM goals WHERE case_id = $1 AND goal_id = $2 AND version = $3',
      [caseId, goal.goalId, sharedGoal.json().goalVersion]
    );
    expect(rows).toEqual([{ confirmation_state: 'CONFIRMED', review_state: 'NEEDS_REVIEW' }]);
  } finally {
    vi.unstubAllEnvs();
    try {
      await harness.admin.query(
        'DELETE FROM compliance_feature_policies WHERE review_evidence_ref = $1',
        [policyEvidenceRef]
      );
    } finally {
      await migrator.end();
      await harness.close();
    }
  }
});
