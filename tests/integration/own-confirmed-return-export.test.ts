import { registerCaregiverReviewCompleteFixture } from '../support/caregiver-review-complete-fixture.js';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { signToken, verifyToken } from '../../apps/server/api/src/auth/session-token.js';
import { withCurrentConfirmedCaregiverReturn } from '../../apps/server/api/src/services/caregiver-action-plan.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, commandHeaders, createFamily, login, revokeConsent } from '../setup/api.js';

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

  it('pages proved historical receipts by original microsecond and ID without mixing the deletion cursor', async () => {
    const {f} = await selectReturn();
    const other = await fixture.activeFixture();
    const synthetic = await fixture.admin.connect();
    // Test-only historical, already swept rows. Bypass the issuance trigger only in
    // this admin fixture transaction; all actual reads below use the ordinary app.
    try {
      await synthetic.query('BEGIN');
      await synthetic.query("SET LOCAL session_replication_role='replica'");
      await synthetic.query(`WITH e AS (INSERT INTO public.business_audit_events
        (family_id,actor_account_id,event_type,resource_type,resource_id,occurred_at)
        SELECT $1,$2,'DATA_REQUEST_EXPORT_READY','DATA_REQUEST_EXPORT',uuidv7(),'2025-12-19T12:34:56.123456Z'::timestamptz
        FROM generate_series(1,52) RETURNING id)
        INSERT INTO public.own_return_receipt_subjects(event_id,original_person_id) SELECT id,$3 FROM e`,
        [f.familyId,f.manager.accountId,f.manager.personId]);
      await synthetic.query('COMMIT');
    } finally { await synthetic.query('ROLLBACK'); synthetic.release(); }
    const url='/api/v1/me?view=DATA_REQUEST_RECEIPTS';
    const scope='&scopeKind=OWN_CONFIRMED_RETURN';
    const page=(token:string, suffix='') => fixture.request({url:url+scope+suffix,headers:auth(token)});
    const first=(await page(f.manager.token)).json().dataRequestReceipts;
    expect(first.items).toHaveLength(50);
    const second=(await page(f.manager.token,'&cursor='+first.nextCursor)).json().dataRequestReceipts;
    expect(second.items).toHaveLength(2); expect(second.nextCursor).toBeNull();
    const all=[...first.items,...second.items];
    const ids=all.map(x=>x.id);
    expect([...new Set(ids)].sort().reverse()).toEqual(ids);
    expect(all.every(item=>item.submittedAt==='2025-12-19T12:34:56.123456Z')).toBe(true);
    expect((await page(other.manager.token)).json()).toEqual({dataRequestReceipts:{items:[],nextCursor:null}});
    expect((await fixture.request({url:url+'&cursor='+first.nextCursor,headers:auth(f.manager.token)})).statusCode).toBe(422);
    expect((await page(f.manager.token,'&cursor='+first.nextCursor.substring('return1.'.length))).statusCode).toBe(422);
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
      const history = await fetch(base+'/api/v1/me?view=DATA_REQUEST_RECEIPTS&scopeKind=OWN_CONFIRMED_RETURN',{headers:auth(f.manager.token)});
      expect(history.status).toBe(200);
      expect(await history.json()).toEqual({dataRequestReceipts:{items:[{id:(first.body as {id:string}).id,type:'EXPORT',scopeKind:'OWN_CONFIRMED_RETURN',submittedAt:expect.any(String)}],nextCursor:null}});
      expect(await count()).toEqual({ files: 1, events: 1, keys: 2 });
      const stale = await submit(commandHeaders(f.manager.token), { ...body, scope: { ...body.scope,
        expectedCaseVersion: body.scope.expectedCaseVersion - 1 } });
      expect(stale).toMatchObject({ status: 409, body: { code: 'DATA_REQUEST_CASE_CONTEXT_CONFLICT' } });
      expect(await count()).toEqual({ files: 1, events: 1, keys: 2 });
    } finally {
      await app.close();
    }
  });

  it('rejects another owner and Case, and does not substitute a new review with identical display values', async () => {
    const { f, body, reviewId } = await selectReturn();
    const outsider = await fixture.activeFixture();
    const app = await buildApp({ ownReturnExportTtlMs: 60000 });
    try {
      const base = await app.listen({ host: '127.0.0.1', port: 0 });
      const post = (scope: typeof body.scope) => fetch(base + '/api/v1/data-requests', { method: 'POST',
        headers: { ...commandHeaders(f.manager.token), 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, scope }) });
      const created = await post(body.scope);
      expect(created.status).toBe(201);
      const { id } = await created.json() as { id: string };
      const download = (token: string) => fetch(`${base}/api/v1/data-requests/${id}/download`, { headers: auth(token) });
      const hidden = async (response: Response) => {
        expect(response.status).toBe(404);
        expect(response.headers.has('content-disposition')).toBe(false);
        expect(await response.json()).toMatchObject({ code: 'DATA_REQUEST_NOT_FOUND' });
      };
      const detail = (actorToken: string) => fetch(base + '/api/v1/data-requests/' + id + '?scopeKind=OWN_CONFIRMED_RETURN', { headers: auth(actorToken) });
      expect((await detail(outsider.manager.token)).status).toBe(404);
      // A pre-116 receipt can still be proved from its original, surviving file.
      await fixture.admin.query(`DELETE FROM public.own_return_receipt_subjects WHERE event_id=(
        SELECT id FROM public.business_audit_events WHERE resource_id=$1 AND event_type='DATA_REQUEST_EXPORT_READY')`,[id]);
      expect(await (await detail(f.manager.token)).json()).toMatchObject({id,availability:'READY'});
      expect((await detail(outsider.manager.token)).status).toBe(404);
      expect((await fetch(base + '/api/v1/data-requests/' + id, {headers:auth(f.manager.token)})).status).toBe(404);
      expect((await fetch(base + '/api/v1/data-requests/' + id + '?scopeKind=OWN_CONFIRMED_RETURN&view=SCOPE_REVIEW_CLAIM', {headers:auth(f.manager.token)})).status).toBe(422);
      await hidden(await download(outsider.manager.token));
      await hidden(await post({ ...body.scope, caseId: outsider.caseId }));
      const { review } = await fixture.open(f, body.scope.expectedCaseVersion);
      expect(review.id).not.toBe(reviewId);
      const { timezone, dueAt: utc } = body.scope.confirmedReturn;
      const dueAt = Temporal.Instant.from(utc).toZonedDateTimeISO(timezone).toString({ timeZoneName: 'never' });
      const completed = await fixture.mutate(f, {
        ...fixture.completeBody(f, review, 'CONTINUE'), nextReview: { dueAt, timezone },
      }, fixture.headers(f, review.caseVersion));
      expect(completed.statusCode, completed.body).toBe(200);
      const version = completed.json().caseVersion;
      expect(version).toBeGreaterThan(body.scope.expectedCaseVersion);
      const current = await fixture.request({ url: `/api/v1/cases/${f.caseId}/followups?view=CURRENT_CONFIRMED_RETURN`,
        headers: auth(f.manager.token) });
      expect(current.json()).toMatchObject(body.scope.confirmedReturn);
      expect(await (await detail(f.manager.token)).json()).toEqual({ id, type:'EXPORT', scopeKind:'OWN_CONFIRMED_RETURN', submittedAt:expect.any(String), availability:'UNAVAILABLE' });
      await hidden(await download(f.manager.token));
      expect((await post(body.scope)).status).toBe(409);
      const replacement = await post({ ...body.scope, expectedCaseVersion: version });
      expect(replacement.status).toBe(201);
      expect((await replacement.json() as { id: string }).id).not.toBe(id);
      const rows = await fixture.admin.query('SELECT review_id FROM data_request_own_return_exports WHERE case_id=$1 ORDER BY generated_at', [f.caseId]);
      expect(rows.rows).toEqual([{ review_id: reviewId }, { review_id: review.id }]);
    } finally {
      await app.close();
    }
  });

  it('hides missing and ambiguous family membership and a stale scope behind the same download 404', async () => {
    const { f, body } = await selectReturn();
    const app = await buildApp({ ownReturnExportTtlMs: 60000 });
    try {
      const base = await app.listen({ host: '127.0.0.1', port: 0 });
      const post = await fetch(base + '/api/v1/data-requests', { method: 'POST',
        headers: { ...commandHeaders(f.manager.token), 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(post.status).toBe(201);
      const { id } = await post.json() as { id: string };
      const download = () => fetch(`${base}/api/v1/data-requests/${id}/download`, { headers: auth(f.manager.token) });
      const historyDetail = () => fetch(base + '/api/v1/data-requests/' + id + '?scopeKind=OWN_CONFIRMED_RETURN', {headers:auth(f.manager.token)});
      const expectHidden = async () => {
        const denied = await download();
        expect(denied.status).toBe(404);
        expect(denied.headers.has('content-disposition')).toBe(false);
        expect(await denied.json()).toMatchObject({ code: 'DATA_REQUEST_NOT_FOUND' });
      };
      const memberships: string[] = [];
      for (let i = 0; i < 2; i++) {
        const other = await login(fixture.api, randomUUID());
        const family = await createFamily(fixture.api, other.token, randomUUID());
        expect(family.statusCode).toBe(201);
        memberships.push(family.json().id);
      }
      // Hide only this fixture's original membership; do not delete an FK-bound source.
      await fixture.admin.query(`CREATE POLICY test_096_hide_current ON family_members AS RESTRICTIVE FOR SELECT
        TO xiaoshuyin_app USING (person_id <> '${f.manager.personId}' OR family_id <> '${f.familyId}')`);
      try {
        await expectHidden();
        expect((await historyDetail()).status).toBe(404);
        await fixture.admin.query('INSERT INTO family_members(family_id,person_id) SELECT unnest($1::uuid[]),$2',
          [memberships, f.manager.personId]);
        await expectHidden();
      } finally {
        await fixture.admin.query('DROP POLICY test_096_hide_current ON family_members');
      }
      expect((await download()).status).toBe(200);
      await fixture.admin.query(`CREATE FUNCTION public.test_096_stale() RETURNS boolean LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_SERIALIZATION' USING ERRCODE='40001'; END; $$;
        CREATE POLICY test_096_stale ON family_members AS RESTRICTIVE FOR SELECT TO xiaoshuyin_app
        USING (CASE WHEN person_id='${f.manager.personId}' AND public.app_person_id()=person_id
          THEN public.test_096_stale() ELSE true END)`);
      try {
        await expectHidden();
        const actualFault = await historyDetail();
        expect(actualFault.status).toBeGreaterThanOrEqual(500);
      } finally {
        await fixture.admin.query('DROP POLICY test_096_stale ON family_members; DROP FUNCTION public.test_096_stale()');
      }
    } finally {
      await app.close();
    }
  });

  it('caps each concurrent sweep at 100 without removing live files or sources', async () => {
    const { f, body } = await selectReturn();
    const app = await buildApp({ ownReturnExportTtlMs: 60000 });
    const first = await fixture.admin.connect();
    const second = await fixture.admin.connect();
    try {
      const base = await app.listen({ host: '127.0.0.1', port: 0 });
      const created = await fetch(base + '/api/v1/data-requests', { method: 'POST',
        headers: { ...commandHeaders(f.manager.token), 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(created.status).toBe(201);
      const { id } = await created.json() as { id: string };
      const before = await fixture.effects(f);
      // Each connection stages a private backlog solely for the SQL batch-limit test.
      // Roll both transactions back; no synthetic file or receipt is committed.
      const prepare = async (client: typeof first) => {
        await client.query('BEGIN');
        const seed = await client.query(`INSERT INTO data_request_own_return_exports
          (requester_account_id, requester_person_id, family_id, case_id, plan_version_id, review_id,
           source_digest, attachment, generated_at, expires_at)
          SELECT requester_account_id, requester_person_id, family_id, case_id, plan_version_id, review_id,
            source_digest, attachment, now()-interval '3 days', now()-interval '2 days'
          FROM data_request_own_return_exports CROSS JOIN generate_series(1,101) WHERE id=$1`, [id]);
        expect(seed.rowCount).toBe(101);
        await client.query('SET LOCAL ROLE xiaoshuyin_app');
      };
      await Promise.all([prepare(first), prepare(second)]);
      const sweep = async (client: typeof first) => (await client.query('SELECT app.sweep_own_return_exports() AS swept')).rows[0].swept;
      expect(await Promise.all([sweep(first), sweep(second)])).toEqual([100, 100]);
      for (const client of [first, second]) {
        await client.query('RESET ROLE');
        expect((await client.query('SELECT count(*)::int AS n FROM data_request_own_return_exports WHERE case_id=$1', [f.caseId])).rows)
          .toEqual([{ n: 2 }]);
      }
      expect(await fixture.effects(f)).toEqual(before);
      expect((await fixture.admin.query('SELECT 1 FROM data_request_own_return_exports WHERE id=$1', [id])).rowCount).toBe(1);
    } finally {
      for (const client of [first, second]) {
        try { await client.query('ROLLBACK'); } finally { client.release(); }
      }
      await app.close();
    }
  });

  it('skips locked expiry, retries a failed sweep on the registered interval, and preserves the original review', async () => {
    const { f, body } = await selectReturn();
    const app = await buildApp({ ownReturnExportTtlMs: 3000 });
    const peer = await buildApp();
    const lock = await fixture.admin.connect();
    let locked = false;
    const timers = vi.spyOn(globalThis, 'setInterval');
    try {
      const base = await app.listen({ host: '127.0.0.1', port: 0 });
      const created = await fetch(base + '/api/v1/data-requests', { method: 'POST',
        headers: { ...commandHeaders(f.manager.token), 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(created.status).toBe(201);
      const { id, expiresAt } = await created.json() as { id: string; expiresAt: string };
      const before = await fixture.effects(f);
      const count = async () => (await fixture.admin.query('SELECT 1 FROM data_request_own_return_exports WHERE id=$1', [id])).rowCount;
      await lock.query('BEGIN');
      locked = true;
      expect((await lock.query('SELECT 1 FROM data_request_own_return_exports WHERE id=$1 FOR UPDATE', [id])).rowCount).toBe(1);
      await lock.query('SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp())) + 0.05)', [expiresAt]);
      const timer = timers.mock.calls.find(([fn, ms]) => ms === 60000 && typeof fn === 'function' && fn.name === 'sweepExpiredFiles');
      if (!timer || typeof timer[0] !== 'function') throw new Error('Expected the real expiry timer');
      const tick = timer[0];
      await Promise.all([tick(), peer.ready()]);
      expect(await count()).toBe(1);
      await lock.query('ROLLBACK');
      locked = false;
      await fixture.admin.query(`CREATE FUNCTION public.fail_096_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'TEST_ONLY_SWEEP'; END; $$;
        CREATE TRIGGER fail_096_expiry BEFORE DELETE ON data_request_own_return_exports
          FOR EACH ROW WHEN (OLD.id='${id}') EXECUTE FUNCTION public.fail_096_expiry()`);
      try {
        const errors = vi.spyOn(app.log, 'error');
        await tick();
        expect(errors).toHaveBeenCalledWith({ code: 'EXPORT_SWEEP_FAILED' }, expect.any(String));
        expect(await count()).toBe(1);
      } finally {
        await fixture.admin.query('DROP TRIGGER fail_096_expiry ON data_request_own_return_exports; DROP FUNCTION public.fail_096_expiry()');
      }
      await tick();
      expect(await count()).toBe(0);
      expect(await fixture.effects(f)).toEqual(before);
    } finally {
      timers.mockRestore();
      try { if (locked) await lock.query('ROLLBACK'); } finally { lock.release(); }
      await Promise.all([app.close(), peer.close()]);
    }
  });

  for (const boundary of ['file', 'session'] as const) {
    it(`refuses retrieved attachment and replay after a real pre-send delay exceeds the ${boundary} deadline`, async () => {
      const { f, body } = await selectReturn();
      const app = await buildApp({ ownReturnExportTtlMs: boundary === 'file' ? 3000 : 60000 });
      let until: string | undefined;
      const seen: string[] = [];
      app.addHook('onSend', async (req, reply, payload) => {
        if (until && reply.statusCode < 300) {
          seen.push(req.method);
          await fixture.admin.query('SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp())) + 0.05)', [until]);
        }
        return payload;
      });
      try {
        const base = await app.listen({ host: '127.0.0.1', port: 0 });
        const key = randomUUID();
        const submit = (token: string) => fetch(base + '/api/v1/data-requests', { method: 'POST',
          headers: { ...auth(token), 'idempotency-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const created = await submit(f.manager.token);
        expect(created.status).toBe(201);
        const receipt = await created.json() as { id: string; expiresAt: string };
        const original = verifyToken(f.manager.token, process.env.SESSION_SECRET!, -1)!;
        const exp = Math.ceil(Date.now() / 1000) + 3;
        const token = boundary === 'session' ? signToken({ ...original, exp }, process.env.SESSION_SECRET!) : f.manager.token;
        until = boundary === 'session' ? new Date(exp * 1000).toISOString() : receipt.expiresAt;
        const results = await Promise.all([
          fetch(`${base}/api/v1/data-requests/${receipt.id}/download`, { headers: auth(token) }), submit(token),
        ]);
        expect(seen.sort()).toEqual(['GET', 'POST']);
        for (const denied of results) {
          expect(denied.status).toBe(boundary === 'session' ? 401 : 404);
          expect(denied.headers.has('content-disposition')).toBe(false);
          expect(await denied.json()).toMatchObject({ code: boundary === 'session' ? 'UNAUTHENTICATED' : 'DATA_REQUEST_NOT_FOUND' });
        }
      } finally {
        await app.close();
      }
    });
  }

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
        const listUrl = base + '/api/v1/me?view=DATA_REQUEST_RECEIPTS&scopeKind=OWN_CONFIRMED_RETURN';
        expect((await fetch(base+'/api/v1/auth/logout', {method:'POST', headers:auth(f.manager.token)})).status).toBe(204);
        expect((await fetch(listUrl,{headers:auth(f.manager.token)})).status).toBe(401);
        const session = await login(fixture.api, f.signInCode);
        expect(session.token).not.toBe(f.manager.token);
        // Simulate cold start: request contains no old ID. Derive it exclusively from the returned list.
        const list = await fetch(listUrl, {headers:auth(session.token)});
        expect(list.status).toBe(200);
        expect(list.headers.get('cache-control')).toBe('private, no-store');
        const page = await list.json() as { dataRequestReceipts:{items:Array<{id:string;submittedAt:string}>} };
        expect(page).toEqual({dataRequestReceipts:{items:[{id:receipt.id,type:'EXPORT',scopeKind:'OWN_CONFIRMED_RETURN',submittedAt:expect.stringMatching(/\.\d{6}Z$/)}],nextCursor:null}});
        const original = page.dataRequestReceipts.items[0]!;
        const detail = () => fetch(base + '/api/v1/data-requests/' + original.id + '?scopeKind=OWN_CONFIRMED_RETURN', {headers:auth(session.token)});
        expect(await (await detail()).json()).toEqual({...original, availability:'READY',expiresAt:receipt.expiresAt});
        const download = () => fetch(`${base}/api/v1/data-requests/${original.id}/download`, { headers: auth(session.token) });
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
        expect(await (await detail()).json()).toEqual({...original,availability:'UNAVAILABLE'});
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
            expect(await (await detail()).json()).toEqual({...original,availability:'UNAVAILABLE'});
            // Legacy post-sweep: historical first-201 and audit alone prove only Account, not Person.
            await fixture.admin.query('DELETE FROM public.own_return_receipt_subjects WHERE event_id=(SELECT id FROM public.business_audit_events WHERE resource_id=$1 AND event_type=$2)',[receipt.id,'DATA_REQUEST_EXPORT_READY']);
            expect((await detail()).status).toBe(404);
            expect(await (await fetch(listUrl,{headers:auth(session.token)})).json()).toEqual({dataRequestReceipts:{items:[],nextCursor:null}});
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
