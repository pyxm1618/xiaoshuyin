import { registerCaregiverReviewCompleteFixture } from '../support/caregiver-review-complete-fixture.js';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyToken } from '../../apps/server/api/src/auth/session-token.js';
import { withCurrentConfirmedCaregiverReturn } from '../../apps/server/api/src/services/caregiver-action-plan.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, commandHeaders, login, revokeConsent } from '../setup/api.js';

describe('T3816 confirmed return attachment over TCP', () => {
  const fixture = registerCaregiverReviewCompleteFixture();

  async function selectReturn() {
    const f = await fixture.activeFixture(false, false, undefined, true);
    const { review } = await fixture.open(f);
    const timezone = 'America/New_York';
    const utc = new Date(Date.now() + 9 * 86400000).toISOString().replace(/\.\d{3}Z$/, '.106456Z');
    const dueAt = Temporal.Instant.from(utc).toZonedDateTimeISO(timezone).toString({ timeZoneName: 'never' });
    const result = await fixture.mutate(f, {
      ...fixture.completeBody(f, review, 'CONTINUE'), nextReview: { dueAt, timezone },
    }, fixture.headers(f, review.caseVersion));
    expect(result.statusCode, result.body).toBe(200);
    const current = await fixture.request({ url: `/api/v1/cases/${f.caseId}/followups?view=CURRENT_CONFIRMED_RETURN`,
      headers: auth(f.manager.token) });
    expect(current.statusCode, current.body).toBe(200);
    const confirmedReturn = { state: 'SCHEDULED', dueAt: utc, timezone };
    expect(current.json()).toEqual({ ...confirmedReturn, view: 'CURRENT_CONFIRMED_RETURN', trackingMode: 'USER_INITIATED_RETURN' });
    expect(current.headers.etag).toBe(`"case-v${result.json().caseVersion}"`);
    const expectedCaseVersion = Number(current.headers.etag!.slice(7, -1));
    return { f, reviewId: review.id, body: { type: 'EXPORT', scope: { kind: 'OWN_CONFIRMED_RETURN', caseId: f.caseId,
      expectedCaseVersion, confirmedReturn } } };
  }

  it('T3817 binds the transaction to the exact confirmed source and blocks callbacks after revocation', async () => {
    const { f, reviewId, body } = await selectReturn();
    const session = verifyToken(f.manager.token, process.env.SESSION_SECRET!, -1);
    if (!session) throw new Error('Expected a valid fixture session');
    const actor = { accountId: session.accountId, personId: f.manager.personId };
    let calls = 0;
    const read = () => withCurrentConfirmedCaregiverReturn(fixture.pool, { actor, session, caseId: f.caseId },
      async (client, scope, source) => {
        calls++;
        expect(scope).toEqual({ ...actor, familyId: f.familyId, caseId: f.caseId });
        const { rows } = await client.query('SELECT version FROM cases WHERE id=$1 FOR UPDATE NOWAIT', [scope.caseId]);
        expect(rows).toEqual([{ version: body.scope.expectedCaseVersion }]);
        return source;
      });
    expect(await read()).toEqual({ ...body.scope.confirmedReturn, caseVersion: body.scope.expectedCaseVersion,
      planVersionId: f.plan.id, reviewId });
    const revoked = await revokeConsent(fixture.api, f.manager.token, randomUUID(), f.consentId!);
    expect(revoked.statusCode, revoked.body).toBe(200);
    await expect(read()).rejects.toMatchObject({ code: 'CASE_NOT_FOUND' });
    expect(calls).toBe(1);
  });

  it('requires a configured lifetime even when the selection is current', async () => {
    const { f, body } = await selectReturn();
    const result = await fixture.request({ method: 'POST', url: '/api/v1/data-requests',
      headers: commandHeaders(f.manager.token), payload: body });
    expect(result.statusCode, result.body).toBe(503);
    expect(result.json().code).toBe('DEPENDENCY_UNAVAILABLE');
  });

  for (const stop of ['withdrawal', 'expiry'] as const) {
    it(`downloads exact bytes in a new session and refuses them after ${stop}`, async () => {
      const { f, body } = await selectReturn();
      const app = await buildApp({ ownReturnExportTtlMs: stop === 'expiry' ? 3000 : 60000 });
      try {
        const base = await app.listen({ host: '127.0.0.1', port: 0 });
        const post = await fetch(base + '/api/v1/data-requests', { method: 'POST',
          headers: { ...commandHeaders(f.manager.token), 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const raw = await post.text();
        expect(post.status, raw).toBe(201);
        const receipt = JSON.parse(raw);
        expect(receipt).toEqual({ id: expect.any(String), type: 'EXPORT', status: 'READY',
          scopeKind: 'OWN_CONFIRMED_RETURN', expiresAt: expect.any(String) });
        const session = await login(fixture.api, f.signInCode);
        expect(session.token).not.toBe(f.manager.token);
        const download = () => fetch(`${base}/api/v1/data-requests/${receipt.id}/download`, { headers: auth(session.token) });
        const file = await download();
        expect(file.status).toBe(200);
        expect(file.headers.get('content-disposition')).toBe('attachment; filename="confirmed-return.json"');
        expect(file.headers.get('cache-control')).toBe('private, no-store');
        expect(file.headers.get('content-type')).toMatch(/^application\/json\b/);
        const bytes = Buffer.from(await file.arrayBuffer());
        expect(JSON.parse(bytes.toString('utf8'))).toEqual(body.scope.confirmedReturn);
        const { rows } = await fixture.admin.query('SELECT attachment, expires_at FROM public.data_request_own_return_exports WHERE id=$1', [receipt.id]);
        expect(rows).toEqual([{ attachment: bytes, expires_at: new Date(receipt.expiresAt) }]);
        if (stop === 'withdrawal') {
          const revoke = await revokeConsent(fixture.api, session.token, randomUUID(), f.consentId!);
          expect(revoke.statusCode, revoke.body).toBe(200);
        } else {
          await fixture.admin.query('SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp())) + 0.05)', [receipt.expiresAt]);
        }
        const denied = await download();
        expect(denied.status).toBe(404);
        expect(denied.headers.has('content-disposition')).toBe(false);
        expect(await denied.json()).toMatchObject({ code: 'DATA_REQUEST_NOT_FOUND' });
      } finally {
        await app.close();
      }
    });
  }
});
