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

  it('rolls back a failed settlement and converges racing requests without extending the lifetime', async () => {
    const { f, body } = await selectReturn();
    const app = await buildApp({ ownReturnExportTtlMs: 60000 });
    try {
      const base = await app.listen({ host: '127.0.0.1', port: 0 });
      const original = commandHeaders(f.manager.token);
      const submit = async (headers = original, payload = body) => {
        const result = await fetch(base + '/api/v1/data-requests', { method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
        return { status: result.status, body: await result.json() };
      };
      const count = async () => (await fixture.admin.query(`SELECT
        (SELECT count(*)::int FROM data_request_own_return_exports WHERE case_id = $1) AS files,
        (SELECT count(*)::int FROM business_audit_events WHERE event_type = 'DATA_REQUEST_EXPORT_READY' AND family_id = $2) AS events,
        (SELECT count(*)::int FROM idempotency_keys WHERE command_type = 'DATA_REQUEST_EXPORT_CREATE_SELF' AND actor_account_id = $3) AS keys`,
      [f.caseId, f.familyId, f.manager.accountId])).rows[0];
      await fixture.admin.query(`CREATE FUNCTION public.abort_export_096() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_ONLY_ABORT_EXPORT'; END; $$;
        CREATE TRIGGER abort_export_096 BEFORE INSERT ON public.idempotency_keys
        FOR EACH ROW WHEN (NEW.command_type='DATA_REQUEST_EXPORT_CREATE_SELF' AND NEW.actor_account_id='${f.manager.accountId}')
        EXECUTE FUNCTION public.abort_export_096()`);
      try {
        expect((await submit()).status).toBe(500);
        expect(await count()).toEqual({ files: 0, events: 0, keys: 0 });
      } finally {
        await fixture.admin.query('DROP TRIGGER abort_export_096 ON public.idempotency_keys; DROP FUNCTION public.abort_export_096()');
      }
      const [first, replay, distinct] = await Promise.all([submit(), submit(), submit(commandHeaders(f.manager.token))]);
      expect([first.status, distinct.status].sort()).toEqual([200, 201]);
      expect(first).toEqual(replay);
      expect(first.body).toEqual(distinct.body);
      expect(await count()).toEqual({ files: 1, events: 1, keys: 2 });
      const stale = await submit(commandHeaders(f.manager.token), { ...body, scope: { ...body.scope,
        expectedCaseVersion: body.scope.expectedCaseVersion - 1 } });
      expect(stale).toMatchObject({ status: 409, body: { code: 'DATA_REQUEST_CASE_CONTEXT_CONFLICT' } });
      expect(await count()).toEqual({ files: 1, events: 1, keys: 2 });
    } finally {
      await app.close();
    }
  });

  for (const stop of ['withdrawal', 'expiry'] as const) {
    it(`downloads exact bytes in a new session and refuses them after ${stop}`, async () => {
      const { f, body } = await selectReturn();
      const app = await buildApp({ ownReturnExportTtlMs: stop === 'expiry' ? 3000 : 60000 });
      try {
        const base = await app.listen({ host: '127.0.0.1', port: 0 });
        const key = commandHeaders(f.manager.token)['idempotency-key']!;
        const submit = (token: string) => fetch(base + '/api/v1/data-requests', { method: 'POST',
          headers: { ...auth(token), 'idempotency-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const post = await submit(f.manager.token);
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
        expect((await submit(session.token)).status).toBe(404);
        if (stop === 'expiry') {
          const restarted = await buildApp();
          try {
            await restarted.ready();
            expect((await fixture.admin.query('SELECT 1 FROM data_request_own_return_exports WHERE id=$1',
              [receipt.id])).rowCount).toBe(0);
          } finally {
            await restarted.close();
          }
          expect((await submit(session.token)).status).toBe(404);
        }
      } finally {
        await app.close();
      }
    });
  }
});
