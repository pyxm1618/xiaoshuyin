import {
  acceptInvite,
  addBoundAdultTargetToFamily,
  addBoundAdultNonManagerToFamily,
  buildParticipationApp,
  createCase,
  createParticipationFixture,
  getParticipation,
  invite,
  withdrawParticipation,
} from '../setup/participation.js';
import {
  auth,
  commandHeaders,
  createConsentRequest,
  grantConsent,
  revokeConsent,
} from '../setup/api.js';
import { candidateSession, confirmerDecision, startBinding } from '../setup/identity-binding.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import pg from 'pg';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import {
  canonicalEvidenceKey,
  listFormulationAccessibleEvidenceRefs,
  resolveEvidenceRefs,
} from '../../packages/domain/src/problem-formulations.js';

describe('Finding #32 Child-authored Participation Responses API', () => {
  let h: Awaited<ReturnType<typeof buildParticipationApp>>;
  beforeAll(async () => {
    h = await buildParticipationApp();
  });
  afterAll(async () => {
    await h.close();
  });

  it('active participant submits response message with dialogue message and audit creation', async () => {
    const f = await createParticipationFixture(h, 'resp-active', { target: 'manager' });
    const target = await addBoundAdultTargetToFamily(h, f.familyId, 'resp-target');
    const created = await invite(h.app, f.manager.token, f.caseId, target.personId, 'resp-invite');
    expect(created.statusCode).toBe(201);
    const participationId = created.json().participationId;

    // 1. PENDING state cannot submit response -> 409 PARTICIPATION_STATE_CONFLICT
    const pendingRes = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': 'resp-pending-key-1',
      },
      payload: {
        content: '提前回复尝试',
      },
    });
    expect(pendingRes.statusCode).toBe(409);
    expect(pendingRes.json().code).toBe('PARTICIPATION_STATE_CONFLICT');
    expect(pendingRes.json().currentState).toBe('PENDING');

    // 2. Accept invite to become ACTIVE
    const accepted = await acceptInvite(
      h.app,
      target.token,
      created.json().inviteToken,
      'resp-accept-cmd'
    );
    expect(accepted.statusCode).toBe(200);

    const idemKey = 'resp-active-key-' + crypto.randomUUID();
    const content = '我希望每天晚上九点后不再使用手机';
    const endpoint = `/api/v1/participations/${participationId}/responses`;
    const missingKey = await h.app.inject({
      method: 'POST',
      url: endpoint,
      headers: auth(target.token),
      payload: { content },
    });
    expect(missingKey.statusCode).toBe(422);
    expect(missingKey.json().code).toBe('VALIDATION_ERROR');

    // 3. Header-only key is accepted for the first write.
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': idemKey,
      },
      payload: { content },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.id).toBeDefined();
    expect(body.caseId).toBe(f.caseId);
    expect(body.participationId).toBe(participationId);
    expect(body.authorPersonId).toBe(target.personId);
    expect(body.content).toBe(content);
    expect(body.createdAt).toBeDefined();

    // Verify DB dialogue_messages and audit events
    const msg = await h.admin.query(
      'SELECT id, case_id, source_person_id, content FROM dialogue_messages WHERE id = $1',
      [body.id]
    );
    expect(msg.rows[0]).toMatchObject({
      id: body.id,
      case_id: f.caseId,
      source_person_id: target.personId,
      content,
    });

    const audit = await h.admin.query(
      `SELECT event_type, actor_account_id FROM business_audit_events
       WHERE resource_id = $1 AND event_type = 'MESSAGE_RECORDED'`,
      [body.id]
    );
    expect(audit.rows.length).toBe(1);
    expect(audit.rows[0].actor_account_id).toBe(target.accountId);

    // 4. The body key is accepted when the header is absent.
    const replay = await h.app.inject({
      method: 'POST',
      url: endpoint,
      headers: auth(target.token),
      payload: { content, idempotencyKey: idemKey },
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.json().id).toBe(body.id);

    const headerWins = await h.app.inject({
      method: 'POST',
      url: endpoint,
      headers: { ...auth(target.token), 'idempotency-key': idemKey },
      payload: { content, idempotencyKey: 'resp-unused-body-key' },
    });
    expect(headerWins.statusCode).toBe(201);
    expect(headerWins.json().id).toBe(body.id);

    // No duplicate message in DB
    const count = await h.admin.query(
      'SELECT count(*)::int AS cnt FROM dialogue_messages WHERE case_id = $1',
      [f.caseId]
    );
    expect(count.rows[0].cnt).toBe(1);

    // 5. Payload mismatch with same key returns 409 IDEMPOTENCY_PAYLOAD_MISMATCH
    const mismatch = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': idemKey,
      },
      payload: { content: '不同的内容尝试重放' },
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    // 5.1 Same key reused on a DIFFERENT participation returns 409 IDEMPOTENCY_PAYLOAD_MISMATCH
    const c2 = await createCase(h.app, f.manager.token, 'resp-c2');
    const created2 = await invite(h.app, f.manager.token, c2.json().id, target.personId, 'resp-invite-2');
    const part2Id = created2.json().participationId;
    await acceptInvite(h.app, target.token, created2.json().inviteToken, 'resp-accept-2');

    const crossMismatch = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${part2Id}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': idemKey,
      },
      payload: { content },
    });
    expect(crossMismatch.statusCode).toBe(409);
    expect(crossMismatch.json().code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    // 6. Another user (e.g. manager) attempts to respond on child's participation -> 404 PARTICIPATION_NOT_FOUND
    const impostor = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${f.manager.token}`,
        'idempotency-key': 'resp-impostor-key-1',
      },
      payload: { content: '冒充提交' },
    });
    expect(impostor.statusCode).toBe(404);
    expect(impostor.json().code).toBe('PARTICIPATION_NOT_FOUND');

    // 7. Withdraw participation -> state becomes WITHDRAWN -> 409 PARTICIPATION_STATE_CONFLICT
    const withdrawn = await withdrawParticipation(
      h.app,
      target.token,
      participationId,
      'resp-withdraw-cmd'
    );
    expect(withdrawn.statusCode).toBe(200);

    const postWithdraw = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': 'resp-post-withdraw-key',
      },
      payload: { content: '撤回后的提交尝试' },
    });
    expect(postWithdraw.statusCode).toBe(409);
    expect(postWithdraw.json().code).toBe('PARTICIPATION_STATE_CONFLICT');
    expect(postWithdraw.json().currentState).toBe('WITHDRAWN');
  });

  it('keeps two participants in the same Case independent across self-response, purpose and withdrawal', async () => {
    const f = await createParticipationFixture(h, 'same-case-response-authority', {
      ageBand: 'MINOR_14_17',
    });
    const adult = await addBoundAdultNonManagerToFamily(h, f.familyId, 'same-case-response-adult');
    const childInvite = await invite(h.app, f.manager.token, f.caseId, f.targetPersonId);
    const adultInvite = await invite(h.app, f.manager.token, f.caseId, adult.personId);
    expect(childInvite.statusCode).toBe(201);
    expect(adultInvite.statusCode).toBe(201);
    const childPart = childInvite.json() as { participationId: string; inviteToken: string };
    const adultPart = adultInvite.json() as typeof childPart;

    const binding = await startBinding(h, {
      guardian: f.manager,
      familyId: f.familyId,
      targetPersonId: f.targetPersonId,
      invitationToken: childPart.inviteToken,
      participationId: childPart.participationId,
    }, `same_case_child_${crypto.randomUUID()}`);
    const confirmed = await confirmerDecision(h, f.manager.token, binding.pairingChallenge, {
      personId: f.targetPersonId,
      decision: 'AFFIRM',
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().state).toBe('COMMITTED');
    const session = await candidateSession(h, binding.contextToken);
    expect(session.statusCode).toBe(200);
    const childToken = session.json().sessionToken as string;
    const childAcceptance = await acceptInvite(h.app, childToken, childPart.inviteToken);
    const adultAcceptance = await acceptInvite(h.app, adult.token, adultPart.inviteToken);
    expect(childAcceptance.statusCode).toBe(200);
    expect(adultAcceptance.statusCode).toBe(200);
    expect(childAcceptance.json().state).toBe('ACTIVE');
    expect(adultAcceptance.json().state).toBe('ACTIVE');

    const submit = (token: string, participationId: string, payload: Record<string, unknown>, key: string) =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/participations/${participationId}/responses`,
        headers: { ...auth(token), 'idempotency-key': key },
        payload,
      });
    const childFeedback = { content: '我平时晚上八点用完电脑。' };
    const adultFeedback = { content: '晚饭后我会把我的手机放到书房。' };
    const childKey = `same-case-child-${crypto.randomUUID()}`;
    const attemptedPurpose = await submit(childToken, childPart.participationId, {
      ...childFeedback,
      purpose: 'COMMON_PLAN',
    }, `same-case-injected-purpose-${crypto.randomUUID()}`);
    expect(attemptedPurpose.statusCode).toBe(422);
    const modelPurpose = await submit(adult.token, adultPart.participationId, {
      ...adultFeedback,
      purpose: 'A2001_MODEL_PROCESSING',
    }, `same-case-model-purpose-${crypto.randomUUID()}`);
    expect(modelPurpose.statusCode).toBe(422);
    const childResponse = await submit(childToken, childPart.participationId, childFeedback, childKey);
    const adultResponse = await submit(adult.token, adultPart.participationId, adultFeedback, `same-case-adult-${crypto.randomUUID()}`);
    expect(childResponse.statusCode).toBe(201);
    expect(adultResponse.statusCode).toBe(201);
    expect(childResponse.json()).toMatchObject({ caseId: f.caseId, authorPersonId: f.targetPersonId, ...childFeedback });
    expect(adultResponse.json()).toMatchObject({ caseId: f.caseId, authorPersonId: adult.personId, ...adultFeedback });

    const peerRead = await getParticipation(h.app, childToken, adultPart.participationId);
    expect(peerRead.statusCode).toBe(404);
    const peerWrite = await submit(adult.token, childPart.participationId, adultFeedback, `same-case-cross-write-${crypto.randomUUID()}`);
    expect(peerWrite.statusCode).toBe(404);
    const managerRead = await getParticipation(h.app, f.manager.token, childPart.participationId);
    expect(managerRead.statusCode).toBe(200);
    expect(managerRead.json()).not.toHaveProperty('content');

    const managerResponse = await h.app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/messages`,
      headers: commandHeaders(f.manager.token, 'same-case-manager-source'),
      payload: { content: '我愿意记录接下来一周的作息。' },
    });
    expect(managerResponse.statusCode).toBe(201);
    const managerRef = { type: 'DIALOGUE_MESSAGE' as const, id: managerResponse.json().id as string };
    const participantRefs = [childResponse, adultResponse].map((response) => ({
      type: 'DIALOGUE_MESSAGE' as const,
      id: response.json().id as string,
    }));
    const runtime = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 1 });
    try {
      const accessible = await withRlsTransaction(runtime, {
        familyId: f.familyId,
        accountId: f.manager.accountId,
        personId: f.manager.personId,
        purpose: 'FAMILY_MANAGEMENT',
      }, (tx) => listFormulationAccessibleEvidenceRefs(tx, f.caseId, [...participantRefs, managerRef]));
      expect(accessible).toEqual([managerRef]);
    } finally {
      await runtime.end();
    }

    const withdrawn = await withdrawParticipation(h.app, childToken, childPart.participationId);
    expect(withdrawn.statusCode).toBe(200);
    expect(withdrawn.json().state).toBe('WITHDRAWN');
    const replay = await submit(childToken, childPart.participationId, childFeedback, childKey);
    expect(replay.statusCode).toBe(409);
    expect(replay.json()).toMatchObject({ code: 'PARTICIPATION_STATE_CONFLICT', currentState: 'WITHDRAWN' });
    const continued = await submit(adult.token, adultPart.participationId, adultFeedback, `same-case-adult-continue-${crypto.randomUUID()}`);
    expect(continued.statusCode).toBe(201);
    expect(continued.json().authorPersonId).toBe(adult.personId);

    const adultWithdrawn = await withdrawParticipation(h.app, adult.token, adultPart.participationId);
    expect(adultWithdrawn.statusCode).toBe(200);
    expect(adultWithdrawn.json().state).toBe('WITHDRAWN');
    const adultAfterWithdrawal = await submit(adult.token, adultPart.participationId, adultFeedback,
      `same-case-adult-after-withdraw-${crypto.randomUUID()}`);
    expect(adultAfterWithdrawal.statusCode).toBe(409);
    expect(adultAfterWithdrawal.json()).toMatchObject({
      code: 'PARTICIPATION_STATE_CONFLICT', currentState: 'WITHDRAWN',
    });

    const sources = await h.admin.query(
      `SELECT source_person_id, count(*)::int AS messages FROM dialogue_messages
        WHERE case_id = $1 GROUP BY source_person_id`, [f.caseId]
    );
    expect(sources.rows).toHaveLength(3);
    expect(sources.rows).toEqual(expect.arrayContaining([
      { source_person_id: f.targetPersonId, messages: 1 },
      { source_person_id: adult.personId, messages: 2 },
      { source_person_id: f.manager.personId, messages: 1 },
    ]));
    const sideEffects = await h.admin.query(
      `SELECT (SELECT count(*)::int FROM consent_records WHERE family_id = $1) AS consents,
              (SELECT count(*)::int FROM assertions WHERE case_id = $2) AS assertions,
              (SELECT count(*)::int FROM observations WHERE case_id = $2) AS observations`,
      [f.familyId, f.caseId],
    );
    expect(sideEffects.rows).toEqual([{ consents: 0, assertions: 0, observations: 0 }]);
  });

  it('allows MINOR_14_17 responses then blocks UNDER_14 administration-only, revoked and uncovered authority with zero side effects', async () => {
    const f = await createParticipationFixture(h, 'resp-u14', { target: 'manager' });
    const target = await addBoundAdultNonManagerToFamily(h, f.familyId, 'resp-u14-target');
    // Establish a legitimate active MINOR_14_17 participant first. The later
    // UNDER_14 profile change simulates a corrected classification.
    await h.admin.query(
      `UPDATE person_compliance_profiles SET age_band='MINOR_14_17',
         minor_mode=true, verified_source='GUARDIAN_RELAY' WHERE person_id=$1`,
      [target.personId]
    );

    // Invite and accept
    const created = await invite(h.app, f.manager.token, f.caseId, target.personId, 'resp-u14-invite');
    expect(created.statusCode).toBe(201);
    const participationId = created.json().participationId;
    const accepted = await acceptInvite(h.app, target.token, created.json().inviteToken, 'resp-u14-accept');
    expect(accepted.statusCode).toBe(200);

    // 3. ACTIVE + MINOR_14_17 processing authority -> 201
    const res1 = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': 'resp-u14-key-1',
      },
      payload: { content: '儿童首次合法回复' },
    });
    expect(res1.statusCode).toBe(201);
    expect(res1.json().id).toBeDefined();

    const baselineMsgCount = (await h.admin.query(
      'SELECT count(*)::int AS cnt FROM dialogue_messages WHERE case_id = $1',
      [f.caseId]
    )).rows[0].cnt;

    // Correct the age classification and attach valid administration-only guardian consent.
    const reqRes = await createConsentRequest(h.app, f.manager.token, 'resp-u14-req');
    expect(reqRes.statusCode).toBe(201);
    const grantRes = await grantConsent(h.app, f.manager.token, 'resp-u14-grant', reqRes.json().requestId);
    expect(grantRes.statusCode).toBe(201);
    const consent = grantRes.json();

    await h.admin.query(
      `UPDATE consent_records SET bound_person_id = $1, bound_at = now() WHERE id = $2`,
      [target.personId, consent.id]
    );

    await h.admin.query(
      `INSERT INTO person_compliance_profiles
         (person_id, age_band, minor_mode, guardian_person_id, guardian_consent_record_id, guardian_consent_version, verified_source)
       VALUES ($1, 'UNDER_14', true, $2, $3, 1, 'GUARDIAN_RELAY')
       ON CONFLICT (person_id) DO UPDATE
         SET age_band='UNDER_14', minor_mode=true, guardian_person_id=$2,
             guardian_consent_record_id=$3, guardian_consent_version=1, verified_source='GUARDIAN_RELAY'`,
      [target.personId, f.manager.personId, consent.id]
    );

    // A current v1 guardian consent covers consent administration ONLY (V1
    // Product Authority §19A.2). It must not authorize Case message processing.
    const blockedGranted = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': 'resp-u14-key-granted-blocked',
      },
      payload: { content: '不在同意处理范围内的回复' },
    });
    expect(blockedGranted.statusCode).toBe(403);
    expect(blockedGranted.json().code).toBe('FORBIDDEN');
    expect(blockedGranted.json().message).toBe('PARTICIPATION_PROCESSING_DISALLOWED');
    expect((await h.admin.query(
      'SELECT count(*)::int AS cnt FROM dialogue_messages WHERE case_id = $1',
      [f.caseId]
    )).rows[0].cnt).toBe(baselineMsgCount);
    expect((await h.admin.query(
      `SELECT count(*)::int AS cnt FROM business_audit_events WHERE actor_account_id = $1 AND event_type = 'MESSAGE_RECORDED'`,
      [target.accountId]
    )).rows[0].cnt).toBe(1);

    // 4. Revoke guardian consent via revoke API -> decision becomes 'REVOKED'
    const revokeRes = await revokeConsent(h.app, f.manager.token, 'resp-u14-revoke', consent.id, {
      reason: 'testing revocation',
    });
    expect(revokeRes.statusCode).toBe(200);

    // Attempt to respond -> blocked with 403
    const resRevoked = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': 'resp-u14-key-revoked',
      },
      payload: { content: '同意撤销后的回复尝试' },
    });
    expect(resRevoked.statusCode).toBe(403);
    expect(resRevoked.json().code).toBe('FORBIDDEN');
    expect(resRevoked.json().message).toBe('PARTICIPATION_PROCESSING_DISALLOWED');

    // Verify zero dialogue_message and zero audit side effects
    const postRevokeMsgCount = (await h.admin.query(
      'SELECT count(*)::int AS cnt FROM dialogue_messages WHERE case_id = $1',
      [f.caseId]
    )).rows[0].cnt;
    expect(postRevokeMsgCount).toBe(baselineMsgCount);

    const revokedAuditCount = (await h.admin.query(
      `SELECT count(*)::int AS cnt FROM business_audit_events WHERE actor_account_id = $1 AND event_type = 'MESSAGE_RECORDED'`,
      [target.accountId]
    )).rows[0].cnt;
    expect(revokedAuditCount).toBe(1); // Only the initial successful message was recorded

    // 5. Invalid / uncovered current processing authority (e.g. UNKNOWN age_band / uncovered compliance profile)
    await h.admin.query(
      `UPDATE person_compliance_profiles
         SET age_band = 'UNKNOWN',
             minor_mode = false,
             guardian_person_id = NULL,
             guardian_consent_record_id = NULL,
             guardian_consent_version = NULL
       WHERE person_id = $1`,
      [target.personId]
    );

    const resUncovered = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': 'resp-u14-key-uncovered',
      },
      payload: { content: '未覆盖合规档案的回复尝试' },
    });
    expect(resUncovered.statusCode).toBe(403);
    expect(resUncovered.json().code).toBe('FORBIDDEN');
    expect(resUncovered.json().message).toBe('PARTICIPATION_PROCESSING_DISALLOWED');

    // Verify zero side effect in DB
    const finalMsgCount = (await h.admin.query(
      'SELECT count(*)::int AS cnt FROM dialogue_messages WHERE case_id = $1',
      [f.caseId]
    )).rows[0].cnt;
    expect(finalMsgCount).toBe(baselineMsgCount);

    const finalAuditCount = (await h.admin.query(
      `SELECT count(*)::int AS cnt FROM business_audit_events WHERE actor_account_id = $1 AND event_type = 'MESSAGE_RECORDED'`,
      [target.accountId]
    )).rows[0].cnt;
    expect(finalAuditCount).toBe(1);
  });

  it('Finding #32 regression: same successful key after withdraw is blocked by preflight with 409 and does not replay 201', async () => {
    const f = await createParticipationFixture(h, 'resp-withdraw-replay', { target: 'manager' });
    const target = await addBoundAdultTargetToFamily(h, f.familyId, 'resp-target-withdraw-replay');

    const created = await invite(h.app, f.manager.token, f.caseId, target.personId, 'resp-w-rep-invite');
    expect(created.statusCode).toBe(201);
    const participationId = created.json().participationId;
    const accepted = await acceptInvite(h.app, target.token, created.json().inviteToken, 'resp-w-rep-accept');
    expect(accepted.statusCode).toBe(200);

    const successfulKey = 'resp-successful-key-withdraw';
    const payload = { content: '撤回前首次成功回复' };

    // 1. Initial response succeeds -> 201
    const res1 = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': successfulKey,
      },
      payload,
    });
    expect(res1.statusCode).toBe(201);

    // 2. Exact same key replay before withdraw succeeds with cached 201
    const replayBefore = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': successfulKey,
      },
      payload,
    });
    expect(replayBefore.statusCode).toBe(201);
    expect(replayBefore.json().id).toBe(res1.json().id);

    // 3. Withdraw participation -> state becomes WITHDRAWN
    const withdrawn = await withdrawParticipation(
      h.app,
      target.token,
      participationId,
      'resp-w-rep-withdraw-cmd'
    );
    expect(withdrawn.statusCode).toBe(200);

    // 4. Same successful key after withdraw MUST be blocked by preflight with 409 PARTICIPATION_STATE_CONFLICT
    const replayAfterWithdraw = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': successfulKey,
      },
      payload,
    });
    expect(replayAfterWithdraw.statusCode).toBe(409);
    expect(replayAfterWithdraw.json().code).toBe('PARTICIPATION_STATE_CONFLICT');
    expect(replayAfterWithdraw.json().currentState).toBe('WITHDRAWN');
  });

  it('Finding #32 regression: replay waiting on command lock rechecks a committed processing-authority change', async () => {
    const f = await createParticipationFixture(h, 'resp-authority-race', { target: 'manager' });
    const target = await addBoundAdultNonManagerToFamily(h, f.familyId, 'resp-race-target');
    await h.admin.query(
      `UPDATE person_compliance_profiles SET age_band='MINOR_14_17',
         minor_mode=true, verified_source='GUARDIAN_RELAY' WHERE person_id=$1`,
      [target.personId]
    );
    const created = await invite(h.app, f.manager.token, f.caseId, target.personId, 'resp-race-invite');
    expect(created.statusCode).toBe(201);
    const participationId = created.json().participationId;
    const accepted = await acceptInvite(h.app, target.token, created.json().inviteToken, 'resp-race-accept');
    expect(accepted.statusCode).toBe(200);

    const key = 'resp-authority-race-key';
    const submit = async () => h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: { authorization: `Bearer ${target.token}`, 'idempotency-key': key },
      payload: { content: '权限变更前的本人回复' },
    });
    expect((await submit()).statusCode).toBe(201);

    const blocker = await h.admin.connect();
    let replay: ReturnType<typeof submit> | undefined;
    try {
      await blocker.query('BEGIN');
      const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      // Hold the exact repository command lock, not an arbitrary timer.
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0::bigint))',
        [`${target.accountId}:CASE_MESSAGE_CREATE:${key}`]);
      let settled = false;
      replay = submit().finally(() => { settled = true; });

      // Observe the real waiting transaction before changing authority.
      let waiting = false;
      const deadline = Date.now() + 5000;
      while (!settled && Date.now() < deadline) {
        const rows = (await h.admin.query<{ waiting: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))
           ) AS waiting`, [pid]
        )).rows;
        if (rows[0]?.waiting === true) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiting, 'replay must wait on the transaction-scoped command lock').toBe(true);
      expect(settled).toBe(false);

      // Commit a newly uncovered age classification before releasing the lock.
      // A replay must use the current profile, not a previously authorized body.
      await blocker.query(
        `UPDATE person_compliance_profiles SET age_band='UNKNOWN',
           minor_mode=false, verified_source='SELF_STATEMENT' WHERE person_id=$1`,
        [target.personId]
      );
      await blocker.query('COMMIT');
      const denied = await replay;
      expect(denied.statusCode).toBe(403);
      expect(denied.json().code).toBe('FORBIDDEN');
      expect(denied.json().message).toBe('PARTICIPATION_PROCESSING_DISALLOWED');
    } finally {
      try {
        await blocker.query('ROLLBACK');
      } finally {
        blocker.release();
        await replay?.catch(() => undefined);
      }
    }

    expect((await h.admin.query(
      'SELECT count(*)::int AS cnt FROM dialogue_messages WHERE case_id = $1',
      [f.caseId]
    )).rows[0].cnt).toBe(1);
    expect((await h.admin.query(
      `SELECT count(*)::int AS cnt FROM business_audit_events WHERE actor_account_id = $1 AND event_type = 'MESSAGE_RECORDED'`,
      [target.accountId]
    )).rows[0].cnt).toBe(1);
  }, 20000);

  it('Finding #32 regression: same successful key after corrected UNDER_14 profile or consent revoke cannot replay 201', async () => {
    const f = await createParticipationFixture(h, 'resp-revoke-replay', { target: 'manager' });
    const target = await addBoundAdultNonManagerToFamily(h, f.familyId, 'resp-target-revoke-replay');
    await h.admin.query(
      `UPDATE person_compliance_profiles SET age_band='MINOR_14_17',
         minor_mode=true, verified_source='GUARDIAN_RELAY' WHERE person_id=$1`,
      [target.personId]
    );

    const created = await invite(h.app, f.manager.token, f.caseId, target.personId, 'resp-rev-rep-invite');
    expect(created.statusCode).toBe(201);
    const participationId = created.json().participationId;
    const accepted = await acceptInvite(h.app, target.token, created.json().inviteToken, 'resp-rev-rep-accept');
    expect(accepted.statusCode).toBe(200);

    const successfulKey = 'resp-successful-key-consent-revoke';
    const payload = { content: '撤销前首次成功回复' };

    // 1. Initial response succeeds -> 201
    const res1 = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': successfulKey,
      },
      payload,
    });
    expect(res1.statusCode).toBe(201);

    // 2. Exact same key replay before revoke succeeds with cached 201
    const replayBefore = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': successfulKey,
      },
      payload,
    });
    expect(replayBefore.statusCode).toBe(201);
    expect(replayBefore.json().id).toBe(res1.json().id);

    // Read the real minor-authored message through the existing downstream
    // Problem Formulation evidence resolver under the manager's real RLS context.
    // Preserve the author identity, never synthesize an Assertion or Observation.
    const appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL']! });
    try {
      const ref = { type: 'DIALOGUE_MESSAGE' as const, id: res1.json().id as string };
      const resolved = await withRlsTransaction(appPool, {
        accountId: f.manager.accountId, personId: f.manager.personId,
        familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT',
      }, tx => resolveEvidenceRefs(tx, f.caseId, [ref]));
      expect(resolved.missing).toEqual([]);
      expect(resolved.members.get(canonicalEvidenceKey(ref))).toMatchObject({
        ref, kind: 'DIALOGUE_MESSAGE', caseId: f.caseId, familyId: f.familyId,
        personIds: [target.personId], usable: true,
        assertionKind: null, sourceKind: null,
      });
    } finally {
      await appPool.end();
    }

    // Frozen Product Authority §19A.2 D5: v1 UNDER_14 consent only
    // covers guardian consent administration, not CASE processing.
    // An initially successful UNDER_14 CASE response is not a legal V1 state.
    // Setup UNDER_14 compliance profile + consent
    const reqRes = await createConsentRequest(h.app, f.manager.token, 'resp-rev-rep-req');
    expect(reqRes.statusCode).toBe(201);
    const grantRes = await grantConsent(h.app, f.manager.token, 'resp-rev-rep-grant', reqRes.json().requestId);
    expect(grantRes.statusCode).toBe(201);
    const consent = grantRes.json();

    await h.admin.query(
      `UPDATE consent_records SET bound_person_id = $1, bound_at = now() WHERE id = $2`,
      [target.personId, consent.id]
    );

    await h.admin.query(
      `INSERT INTO person_compliance_profiles
         (person_id, age_band, minor_mode, guardian_person_id, guardian_consent_record_id, guardian_consent_version, verified_source)
       VALUES ($1, 'UNDER_14', true, $2, $3, 1, 'GUARDIAN_RELAY')
       ON CONFLICT (person_id) DO UPDATE
         SET age_band='UNDER_14', minor_mode=true, guardian_person_id=$2,
             guardian_consent_record_id=$3, guardian_consent_version=1, verified_source='GUARDIAN_RELAY'`,
      [target.personId, f.manager.personId, consent.id]
    );

    // Even a GRANTED v1 consent does not cover Case processing.
    const replayAfterCorrection = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': successfulKey,
      },
      payload,
    });
    expect(replayAfterCorrection.statusCode).toBe(403);
    expect(replayAfterCorrection.json().code).toBe('FORBIDDEN');
    expect(replayAfterCorrection.json().message).toBe('PARTICIPATION_PROCESSING_DISALLOWED');

    // 3. Revoke consent
    const revokeRes = await revokeConsent(h.app, f.manager.token, 'resp-rev-rep-revoke-cmd', consent.id, {
      reason: 'testing revocation replay',
    });
    expect(revokeRes.statusCode).toBe(200);

    // 4. Same successful key after consent revoke MUST be blocked by preflight with 403 PARTICIPATION_PROCESSING_DISALLOWED
    const replayAfterRevoke = await h.app.inject({
      method: 'POST',
      url: `/api/v1/participations/${participationId}/responses`,
      headers: {
        authorization: `Bearer ${target.token}`,
        'idempotency-key': successfulKey,
      },
      payload,
    });
    expect(replayAfterRevoke.statusCode).toBe(403);
    expect(replayAfterRevoke.json().code).toBe('FORBIDDEN');
    expect(replayAfterRevoke.json().message).toBe('PARTICIPATION_PROCESSING_DISALLOWED');
    expect((await h.admin.query(
      'SELECT count(*)::int AS cnt FROM dialogue_messages WHERE case_id = $1',
      [f.caseId]
    )).rows[0].cnt).toBe(1);
    expect((await h.admin.query(
      `SELECT count(*)::int AS cnt FROM business_audit_events WHERE actor_account_id = $1 AND event_type = 'MESSAGE_RECORDED'`,
      [target.accountId]
    )).rows[0].cnt).toBe(1);
  });
});
