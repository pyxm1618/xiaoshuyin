import { expect, it } from 'vitest';
import { auth } from '../setup/api.js';
import { candidateSession, confirmerDecision, startBinding } from '../setup/identity-binding.js';
import { acceptInvite, buildParticipationApp, createParticipationFixture, invite } from '../setup/participation.js';

it('checks fresh child re-entry and existing-ID withdrawal over loopback HTTP', async () => {
  const harness = await buildParticipationApp();
  try {
    const fixture = await createParticipationFixture(harness, 's004-reentry', { ageBand: 'MINOR_14_17' });
    const invited = await invite(harness.app, fixture.manager.token, fixture.caseId, fixture.targetPersonId);
    expect(invited.statusCode).toBe(201);
    const { inviteToken, participationId } = invited.json();
    const childCode = 's004_child_reentry_local_fixture';
    const { contextToken, attemptId } = await startBinding(harness, {
      guardian: fixture.manager, familyId: fixture.familyId, targetPersonId: fixture.targetPersonId,
      invitationToken: inviteToken, participationId,
    }, childCode);
    const confirmed = await confirmerDecision(harness, fixture.manager.token, attemptId, {
      personId: fixture.targetPersonId, decision: 'AFFIRM',
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().state).toBe('COMMITTED');
    const originalSession = await candidateSession(harness, contextToken);
    expect(originalSession.statusCode).toBe(200);
    const oldToken = originalSession.json().sessionToken;
    const accepted = await acceptInvite(harness.app, oldToken, inviteToken);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().state).toBe('ACTIVE');

    const origin = await harness.app.listen({ host: '127.0.0.1', port: 0 });
    async function request(path: string, token?: string, payload?: object, method = 'GET') {
      const response = await fetch(origin + '/api/v1' + path, {
        method,
        headers: { ...(token ? auth(token) : {}), ...(payload ? { 'content-type': 'application/json' } : {}) },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const body = response.status === 204 ? {} : await response.json();
      return { status: response.status, body };
    }

    expect((await request('/auth/logout', oldToken, undefined, 'POST')).status).toBe(204);
    expect((await request('/me', oldToken)).status).toBe(401);
    const loginResponse = await request('/auth/wechat', undefined, { code: childCode }, 'POST');
    expect(loginResponse.status).toBe(200);
    expect(loginResponse.body.person.id).toBe(fixture.targetPersonId);
    const freshToken = loginResponse.body.sessionToken;
    expect(freshToken).not.toBe(oldToken);

    const paths = ['/me', '/families/current', '/compliance/profile', '/cases', '/participations'];
    const freshEvidence = [];
    for (const path of paths) {
      const result = await request(path, freshToken);
      expect(JSON.stringify(result.body)).not.toContain(participationId);
      expect(JSON.stringify(result.body)).not.toContain(inviteToken);
      freshEvidence.push({ path, status: result.status, keys: Object.keys(result.body).sort(), code: result.body.code, items: result.body.items?.length });
    }
    const known = await request('/participations/' + participationId, freshToken);
    expect(known.status).toBe(200);
    expect(known.body).toMatchObject({ id: participationId, personId: fixture.targetPersonId, caseId: fixture.caseId, state: 'ACTIVE' });
    const withdrawn = await request('/participations/' + participationId + '/withdraw', freshToken, { idempotencyKey: 's004-reentry-evidence-withdraw' }, 'POST');
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body).toMatchObject({ id: participationId, state: 'WITHDRAWN', acceptedAt: known.body.acceptedAt });
    expect(withdrawn.body.withdrawnAt).toBeTruthy();
    const reread = await request('/participations/' + participationId, freshToken);
    expect(reread.status).toBe(200);
    expect(reread.body).toMatchObject({ state: 'WITHDRAWN', withdrawnAt: withdrawn.body.withdrawnAt });
    console.log(JSON.stringify({
      binding: 'COMMITTED', accepted: 'ACTIVE', logout: 204, oldSession: 401, freshLogin: 200,
      loginHasParticipationIdentifier: JSON.stringify(loginResponse.body).includes(participationId),
      freshEvidence,
      knownId: { status: known.status, state: known.body.state, keys: Object.keys(known.body).sort() },
      withdraw: { status: withdrawn.status, state: withdrawn.body.state, keys: Object.keys(withdrawn.body).sort() },
      reread: { status: reread.status, state: reread.body.state },
    }));
  } finally {
    await harness.close();
  }
});
