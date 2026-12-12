import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, commandHeaders, createFamily, login } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createAdminPool } from '../setup/db.js';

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
      const payload = await response.json();
      return { statusCode: response.status, headers: response.headers, json: () => payload };
    }
    const client = { inject(input: { method: string; url: string; headers?: Record<string, string>; payload?: unknown }) {
      return http(input.method, input.url, input.headers, input.payload);
    } } as unknown as typeof app;
    const parent = await login(client, randomUUID());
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
    const claimPath = `${listPath}/${requestId}/claim`;
    const claimHeaders = commandHeaders(staff.token, 'claim-staff');
    expect((await http('POST', claimPath, claimHeaders, { text: 'extra' })).statusCode).toBe(422);
    expect((await http('POST', `${listPath}/${randomUUID()}/claim`, claimHeaders, {})).json()).toEqual(denied.json());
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
    const revoked = await http('POST', `/api/v1/staff/capability-grants/${global.json().id}/revoke`,
      commandHeaders(operator.token, 'claim-revoke'));
    expect(revoked.statusCode).toBe(200);
    expect((await http('POST', claimPath, claimHeaders, {})).json()).toEqual(denied.json());
    const detailPath = `/api/v1/data-requests/${requestId}`;
    const original = await http('GET', detailPath, auth(parent.token));
    expect(original.json()).not.toHaveProperty('scopeReviewClaim');
    const detail = await http('GET', `${detailPath}?view=SCOPE_REVIEW_CLAIM`, auth(parent.token));
    expect(detail.json()).toEqual({ ...original.json(), status: 'PENDING',
      scopeReviewClaim: { claimedAt: claimed.json().claimedAt } });
  } finally {
    await app.close();
    await admin.end();
  }
});
