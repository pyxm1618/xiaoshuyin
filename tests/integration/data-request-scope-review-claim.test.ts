import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, commandHeaders, createFamily, login } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createAdminPool } from '../setup/db.js';

const releaseBoundary = vi.hoisted(() => ({
  beforeRead: undefined as undefined | (() => Promise<void>),
}));

// Pause only the release query's timing. The C3 revoke and both database
// authorization reads still use the production implementations.
vi.mock('@xiaoshuyin/domain', async (importOriginal) => {
  const domain = await importOriginal<typeof import('@xiaoshuyin/domain')>();
  return { ...domain, async readStaffDataRightsScope(...args: Parameters<typeof domain.readStaffDataRightsScope>) {
    await releaseBoundary.beforeRead?.();
    return domain.readStaffDataRightsScope(...args);
  } };
});

it('lists and claims a live 089 receipt from the Staff member’s exact C3 Case assignment', async () => {
  const app = await buildApp();
  const admin = createAdminPool();
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    async function http(method: string, path: string, headers?: Record<string, string>, body?: unknown) {
      const response = await fetch(new URL(path, origin), {
        method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const payload = response.status === 204 ? undefined : await response.json();
      return { statusCode: response.status, headers: response.headers, json: () => payload };
    }
    const client = { inject(input: { method: string; url: string; headers?: Record<string, string>; payload?: unknown }) {
      return http(input.method, input.url, input.headers, input.payload);
    } } as unknown as typeof app;
    const parentCode = randomUUID();
    const parent = await login(client, parentCode);
    const operator = await login(client, randomUUID());
    const staff = await login(client, randomUUID());
    const family = await createFamily(client, parent.token, 'Claim fixture');
    expect(family.statusCode).toBe(201);
    const kase = await createCase(client, parent.token, 'Claim fixture');
    expect(kase.statusCode).toBe(201);
    const familyId = family.json().id;
    const caseId = kase.json().id;
    const source = await http('POST', `/api/v1/cases/${caseId}/messages`, commandHeaders(parent.token, 'claim-source'),
      { content: 'Synthetic family question.' });
    expect(source.statusCode).toBe(201);
    const accepted = await http('POST', '/api/v1/data-requests', commandHeaders(parent.token, 'claim-intake'), {
      type: 'DELETE', scope: { kind: 'OWN_DIALOGUE_MESSAGE', caseId, messageId: source.json().id },
    });
    expect(accepted.statusCode).toBe(201);
    const requestId = accepted.json().id;
    await admin.query(`INSERT INTO staff_assignments
      (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
      VALUES ($1,$2,'SERVICE_CONTROL','GLOBAL',$1,clock_timestamp() - interval '1 minute')`,
      [operator.accountId, operator.personId]);
    const grant = (body: object) => http('POST', '/api/v1/staff/capability-grants', commandHeaders(operator.token, 'claim-grant'), body);
    const authority = { accountId: staff.accountId, personId: staff.personId, capability: 'DATA_RIGHTS',
      validFrom: new Date(Date.now() - 30_000).toISOString(), validUntil: null };
    const global = await grant({ ...authority, scope: 'GLOBAL' });
    expect(global.statusCode).toBe(200);
    const pathFromCase = (id: string) => `/api/v1/staff/cases/${id}/data-requests`;
    const denied = await http('GET', pathFromCase(caseId), auth(staff.token));
    expect(denied.statusCode).toBe(404);
    expect(denied.json()).toMatchObject({ code: 'DATA_RIGHTS_CASE_UNAVAILABLE' });
    const view = '?view=MY_CLAIMED_PENDING_SCOPE';
    const ownPath = pathFromCase(caseId) + view;
    expect((await http('GET', ownPath, auth(staff.token))).statusCode).toBe(404);
    const child = await grant({ ...authority, scope: 'CASE', caseId, familyId, parentGrantId: global.json().id });
    expect(child.statusCode).toBe(200);
    const me = await http('GET', '/api/v1/staff/me', auth(staff.token));
    expect(me.statusCode).toBe(200);
    const assignment = me.json().assignments.find((entry: { id: string }) => entry.id === child.json().id);
    expect(assignment).toMatchObject({ scope: 'CASE', capability: 'DATA_RIGHTS', caseId });
    const listPath = `/api/v1/staff/cases/${assignment.caseId}/data-requests`;
    const listed = await http('GET', listPath, auth(staff.token));
    expect(listed.statusCode).toBe(200);
    expect((await http('GET', pathFromCase(randomUUID()), auth(staff.token))).json()).toEqual(denied.json());
    expect((await http('GET', listPath)).statusCode).toBe(401);
    expect((await http('GET', `${listPath}?cursor=invalid`, auth(staff.token))).statusCode).toBe(422);
    expect(listed.headers.get('cache-control')).toBe('private, no-store');
    expect(listed.json()).toEqual({ items: [{
      requestId, type: 'DELETE', scopeKind: 'OWN_DIALOGUE_MESSAGE', submittedAt: accepted.json().submittedAt,
    }], nextCursor: null });
    const readOwn = () => http('GET', ownPath, auth(staff.token));
    const emptyPage = { items: [], nextCursor: null };
    expect((await readOwn()).json()).toEqual(emptyPage);
    expect((await http('GET', ownPath)).statusCode).toBe(401);
    expect((await http('GET', pathFromCase(randomUUID()) + view, auth(staff.token))).statusCode).toBe(404);
    for (const query of ['?view=', '?view=UNKNOWN', view + '&view=MY_CLAIMED_PENDING_SCOPE',
      view + '&cursor=invalid', view + '&accountId=other']) {
      expect((await http('GET', listPath + query, auth(staff.token))).statusCode).toBe(422);
    }
    const claimPath = `${listPath}/${requestId}/claim`;
    const claimHeaders = commandHeaders(staff.token, 'claim-staff');
    expect((await http('POST', claimPath, claimHeaders, { text: 'extra' })).statusCode).toBe(422);
    expect((await http('POST', `${listPath}/${randomUUID()}/claim`, claimHeaders, {})).json()).toEqual(denied.json());
    await admin.query(`CREATE FUNCTION public.s38_claim_test_abort() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'S38_CLAIM_TEST_SETTLEMENT_ABORT'; END; $$;
      CREATE CONSTRAINT TRIGGER s38_claim_test_abort AFTER INSERT ON public.idempotency_keys
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.command_type = 'DATA_REQUEST_SCOPE_REVIEW_CLAIM')
      EXECUTE FUNCTION public.s38_claim_test_abort()`);
    try {
      const aborted = await http('POST', claimPath, claimHeaders, {});
      expect(aborted.statusCode).toBe(500);
      expect(aborted.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
      const afterFailure = await admin.query(`SELECT scope_review_claimed_at,
        (SELECT count(*)::int FROM public.business_audit_events
          WHERE resource_id=r.id AND event_type='DATA_REQUEST_SCOPE_REVIEW_CLAIMED') AS audits,
        (SELECT count(*)::int FROM public.idempotency_keys
          WHERE actor_account_id=$2 AND command_type='DATA_REQUEST_SCOPE_REVIEW_CLAIM') AS receipts
        FROM public.data_requests r WHERE r.id=$1`, [requestId, staff.accountId]);
      expect(afterFailure.rows).toEqual([{ scope_review_claimed_at: null, audits: 0, receipts: 0 }]);
    } finally {
      await admin.query('DROP TRIGGER s38_claim_test_abort ON public.idempotency_keys; DROP FUNCTION public.s38_claim_test_abort()');
    }
    const [claimed, alternate] = await Promise.all([
      http('POST', claimPath, claimHeaders, {}),
      http('POST', claimPath, claimHeaders, {}),
    ]);
    expect(alternate.statusCode).toBe(200);
    expect(alternate.json()).toEqual(claimed.json());
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json()).toEqual({ requestId, claimedAt: expect.any(String) });
    expect((await http('POST', claimPath, claimHeaders, {})).json()).toEqual(claimed.json());
    const conflict = await http('POST', claimPath, commandHeaders(staff.token, 'claim-conflict'), {});
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe('DATA_REQUEST_CLAIM_CONFLICT');
    expect((await http('GET', listPath, auth(staff.token))).json()).toEqual({ items: [], nextCursor: null });
    const { rows } = await admin.query(`SELECT r.status, a.actor_account_id, a.resource_id, a.metadata,
      r.scope_review_claim_assignment_id, r.scope_review_claim_parent_grant_id,
      a.occurred_at = r.scope_review_claimed_at AS exact_time
      FROM public.data_requests r JOIN public.business_audit_events a ON a.resource_id = r.id
      WHERE r.id=$1 AND a.event_type='DATA_REQUEST_SCOPE_REVIEW_CLAIMED'`, [requestId]);
    expect(rows).toEqual([{ status: 'PENDING', actor_account_id: staff.accountId, resource_id: requestId, metadata: {},
      scope_review_claim_assignment_id: child.json().id, scope_review_claim_parent_grant_id: global.json().id,
      exact_time: true }]);
    const found = await readOwn();
    expect(found.statusCode).toBe(200);
    expect(found.headers.get('cache-control')).toBe('private, no-store');
    expect(found.json()).toEqual(listed.json());
    // Simulate a dependency failure only at the independent response check.
    let reads = 0;
    releaseBoundary.beforeRead = async () => {
      if (++reads === 2) throw Object.assign(new Error('release lock timeout'), { code: '55P03' });
    };
    try {
      const failed = await readOwn();
      expect(failed.statusCode).toBe(503);
      expect(failed.json()).not.toHaveProperty('items');
    } finally {
      releaseBoundary.beforeRead = undefined;
    }
    async function checkTiedPages() {
      // Keep real intake, audit, idempotency and claim settlement. Only freeze the
      // submission clock for this synthetic Case to force a tie across the boundary.
      const sources = await admin.query(`INSERT INTO dialogue_messages
        (family_id, case_id, actor_account_id, source_person_id, content)
        SELECT $1,$2,$3,$4,'Pagination fixture ' || n FROM generate_series(1,51) n RETURNING id`,
        [familyId, caseId, parent.accountId, parent.personId]);
      await admin.query(`CREATE FUNCTION public.s38_tied_submission() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.submitted_at := '2024-01-01 00:00:00.123456+00'; RETURN NEW; END; $$;
        CREATE TRIGGER s38_tied_submission BEFORE INSERT ON public.data_requests
        FOR EACH ROW WHEN (NEW.case_id = '${caseId}'::uuid) EXECUTE FUNCTION public.s38_tied_submission()`);
      const ids: string[] = [];
      try {
        for (const message of sources.rows) {
          const receipt = await http('POST', '/api/v1/data-requests', commandHeaders(parent.token, 'page-intake'), {
            type: 'DELETE', scope: { kind: 'OWN_DIALOGUE_MESSAGE', caseId, messageId: message.id },
          });
          expect(receipt.statusCode).toBe(201);
          expect(receipt.json().submittedAt).toBe('2024-01-01T00:00:00.123456Z');
          ids.push(receipt.json().id);
        }
      } finally {
        await admin.query('DROP TRIGGER s38_tied_submission ON public.data_requests; DROP FUNCTION public.s38_tied_submission()');
      }
      const unclaimed = await http('GET', listPath, auth(staff.token));
      expect(unclaimed.json().items).toHaveLength(50);
      const afterUnclaimed = ownPath + '&cursor=' + unclaimed.json().nextCursor;
      expect((await http('GET', afterUnclaimed, auth(staff.token))).json()).toEqual(emptyPage);
      for (const id of ids) {
        const result = await http('POST', `${listPath}/${id}/claim`, commandHeaders(staff.token, 'page-claim'), {});
        expect(result.statusCode).toBe(200);
      }
      const first = (await readOwn()).json();
      expect(first.items).toHaveLength(50);
      const next = ownPath + '&cursor=' + first.nextCursor;
      const last = (await http('GET', next, auth(staff.token))).json();
      expect(last.items).toHaveLength(2);
      expect(last.nextCursor).toBeNull();
      expect([...first.items, ...last.items].map(item => item.requestId)).toEqual([requestId, ...ids.sort().reverse()]);
      expect((await http('GET', listPath + '?cursor=' + first.nextCursor, auth(staff.token))).json()).toEqual(emptyPage);
      return next;
    }
    const next = await checkTiedPages();
    const other = await login(client, randomUUID());
    const otherAuthority = { ...authority, accountId: other.accountId, personId: other.personId };
    const otherGlobal = await grant({ ...otherAuthority, scope: 'GLOBAL',
      validUntil: new Date(Date.now() + 2500).toISOString() });
    expect(otherGlobal.statusCode).toBe(200);
    const otherCase = await grant({ ...otherAuthority, scope: 'CASE', caseId, familyId, parentGrantId: otherGlobal.json().id });
    expect(otherCase.statusCode).toBe(200);
    expect((await http('GET', ownPath, auth(other.token))).json()).toEqual(emptyPage);
    expect((await http('GET', next, auth(other.token))).json()).toEqual(emptyPage);
    const secondSource = await admin.query(`INSERT INTO dialogue_messages
      (family_id, case_id, actor_account_id, source_person_id, content)
      VALUES ($1,$2,$3,$4,'Synthetic release timing source') RETURNING id`,
      [familyId, caseId, parent.accountId, parent.personId]);
    const secondIntake = await http('POST', '/api/v1/data-requests', commandHeaders(parent.token, 'claim-release-intake'), {
      type: 'DELETE', scope: { kind: 'OWN_DIALOGUE_MESSAGE', caseId, messageId: secondSource.rows[0].id },
    });
    expect(secondIntake.statusCode).toBe(201);
    const secondId = secondIntake.json().id;
    let scopeReads = 0;
    releaseBoundary.beforeRead = async () => {
      if (++scopeReads !== 2) return;
      const persisted = await admin.query('SELECT scope_review_claimed_at FROM public.data_requests WHERE id = $1', [secondId]);
      expect(persisted.rows[0].scope_review_claimed_at).toBeInstanceOf(Date);
      const revoked = await http('POST', `/api/v1/staff/capability-grants/${global.json().id}/revoke`,
        commandHeaders(operator.token, 'claim-revoke'));
      expect(revoked.statusCode).toBe(200);
    };
    try {
      const blocked = await http('POST', `${listPath}/${secondId}/claim`, commandHeaders(staff.token, 'claim-release'), {});
      expect(blocked.statusCode).toBe(404);
      expect(blocked.json()).toEqual(denied.json());
      expect(scopeReads).toBe(2);
    } finally {
      releaseBoundary.beforeRead = undefined;
    }
    expect((await http('POST', claimPath, claimHeaders, {})).json()).toEqual(denied.json());

    expect((await readOwn()).statusCode).toBe(404);
    expect((await http('GET', next, auth(staff.token))).statusCode).toBe(404);
    const renewedParent = await grant({ ...authority, scope: 'GLOBAL', validFrom: new Date().toISOString() });
    expect(renewedParent.statusCode).toBe(200);
    const renewedChild = await grant({ ...authority, scope: 'CASE', caseId, familyId, parentGrantId: renewedParent.json().id,
      validFrom: new Date().toISOString(), validUntil: new Date(Date.now() + 2500).toISOString() });
    expect(renewedChild.statusCode).toBe(200);
    expect((await http('POST', claimPath, claimHeaders, {})).json()).toEqual(denied.json());

    expect((await readOwn()).json()).toEqual(emptyPage);
    const thirdSource = await admin.query(`INSERT INTO dialogue_messages
      (family_id, case_id, actor_account_id, source_person_id, content)
      VALUES ($1,$2,$3,$4,'Synthetic lock timing source') RETURNING id`,
      [familyId, caseId, parent.accountId, parent.personId]);
    const thirdIntake = await http('POST', '/api/v1/data-requests', commandHeaders(parent.token, 'claim-locked-intake'), {
      type: 'DELETE', scope: { kind: 'OWN_DIALOGUE_MESSAGE', caseId, messageId: thirdSource.rows[0].id },
    });
    expect(thirdIntake.statusCode).toBe(201);
    const thirdId = thirdIntake.json().id;
    const rowLock = await admin.connect();
    let pending: ReturnType<typeof http> | undefined;
    try {
      await rowLock.query('BEGIN');
      await rowLock.query('SELECT id FROM public.data_requests WHERE id=$1 FOR UPDATE', [thirdId]);
      pending = http('POST', `${listPath}/${thirdId}/claim`, commandHeaders(staff.token, 'claim-lock-expiry'), {});
      await expect.poll(async () => {
        const { rows } = await admin.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND usename='xiaoshuyin_app' AND wait_event_type='Lock'
            AND query LIKE 'SELECT app.claim_staff_data_rights_request(%') AS waiting`);
        return rows[0].waiting;
      }, { timeout: 1500, interval: 20 }).toBe(true);
      await expect.poll(async () => {
        const { rows } = await admin.query('SELECT clock_timestamp() >= $1::timestamptz AS expired',
          [renewedChild.json().valid_until]);
        return rows[0].expired;
      }, { timeout: 3500, interval: 25 }).toBe(true);
    } finally {
      await rowLock.query('ROLLBACK');
      rowLock.release();
    }
    const expired = await pending;
    expect(expired?.statusCode).toBe(404);
    expect((await readOwn()).statusCode).toBe(404);
    expect((await http('GET', ownPath, auth(other.token))).statusCode).toBe(404);
    const absentClaim = await admin.query(`SELECT scope_review_claimed_at, (SELECT count(*)::int
      FROM public.business_audit_events WHERE resource_id=r.id AND event_type='DATA_REQUEST_SCOPE_REVIEW_CLAIMED') AS audits
      FROM public.data_requests r WHERE id=$1`, [thirdId]);
    expect(absentClaim.rows).toEqual([{ scope_review_claimed_at: null, audits: 0 }]);
    expect((await http('POST', '/api/v1/auth/logout', auth(parent.token))).statusCode).toBe(204);
    const newParentSession = await login(client, parentCode);
    const receipts = await http('GET', '/api/v1/me?view=DATA_REQUEST_RECEIPTS', auth(newParentSession.token));
    expect(receipts.statusCode).toBe(200);
    const receipt = receipts.json().dataRequestReceipts.items.find((item: { id: string }) => item.id === requestId);
    expect(receipt.id).toBe(requestId);
    const detailPath = `/api/v1/data-requests/${receipt.id}`;
    const original = await http('GET', detailPath, auth(newParentSession.token));
    expect(original.json()).not.toHaveProperty('scopeReviewClaim');
    const detail = await http('GET', `${detailPath}?view=SCOPE_REVIEW_CLAIM`, auth(newParentSession.token));
    expect(detail.json()).toEqual({ ...original.json(), status: 'PENDING',
      scopeReviewClaim: { claimedAt: claimed.json().claimedAt } });
  } finally {
    await app.close();
    await admin.end();
  }
});
