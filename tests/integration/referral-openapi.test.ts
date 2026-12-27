/**
 * Slice 35 — real registered route/schema surface.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ZodTypeAny } from 'zod';
import { buildApp } from '../../apps/server/api/src/app.js';
import {
  StaffReferralContactedRequest,
  StaffReferralConnectedRequest,
  StaffReferralWorkItemsResponse,
  StaffReferralContactSelectionResponse,
  StaffReferralOutcomeSelectionResponse,
  StaffReferralReadResponse,
  StaffReferralViewQuery,
  StaffReferralUnreachableRequest,
} from '../../packages/contracts/src/referral-schemas.js';

interface CapturedRoute {
  method: string;
  url: string;
  operationId?: string;
  body?: ZodTypeAny;
  querystring?: ZodTypeAny;
  response: Record<string, unknown>;
}

describe('Slice 35 Referral route surface', () => {
  const routes = new Map<string, CapturedRoute>();
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp({
      onRoute(route) {
        if (!String(route.url).includes('/referrals')) return;
        const methods = Array.isArray(route.method) ? route.method : [route.method];
        for (const method of methods) {
          const schema = route.schema as
            | {
                operationId?: string;
                body?: ZodTypeAny;
                querystring?: ZodTypeAny;
                response?: Record<string, unknown>;
              }
            | undefined;
          routes.set(`${String(method).toUpperCase()} ${route.url}`, {
            method: String(method).toUpperCase(),
            url: String(route.url),
            ...(schema?.operationId ? { operationId: schema.operationId } : {}),
            ...(schema?.querystring ? { querystring: schema.querystring } : {}),
            ...(schema?.body ? { body: schema.body } : {}),
            response: schema?.response ?? {},
          });
        }
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('registers the seven existing operations and the assigned Staff GET', () => {
    expect([...routes.keys()].sort()).toEqual([
      'GET /api/v1/cases/:id/referrals',
      'GET /api/v1/staff/cases/:id/referrals',
      'POST /api/v1/cases/:id/referrals',
      'POST /api/v1/cases/:id/referrals/:referralId/accept',
      'POST /api/v1/cases/:id/referrals/:referralId/decline',
      'POST /api/v1/staff/cases/:id/referrals/:referralId/connected',
      'POST /api/v1/staff/cases/:id/referrals/:referralId/contacted',
      'POST /api/v1/staff/cases/:id/referrals/:referralId/unreachable',
    ]);
    expect(
      [...routes.values()].map((route) => route.operationId).sort()
    ).toEqual([
      'acceptReferral',
      'createReferral',
      'declineReferral',
      'listCaseReferrals',
      'listStaffCaseReferrals',
      'markReferralUnreachable',
      'recordReferralConnected',
      'recordReferralContacted',
    ]);
  });

  it('validates the assigned Staff response as strict four-field work items', () => {
    const route = routes.get('GET /api/v1/staff/cases/:id/referrals');
    expect(route?.response['200']).toBe(StaffReferralReadResponse);
    expect(StaffReferralReadResponse.options[0]).toBe(StaffReferralWorkItemsResponse);
    expect(StaffReferralReadResponse.options[1]).toBe(StaffReferralContactSelectionResponse);
    expect(StaffReferralReadResponse.options[2]).toBe(StaffReferralOutcomeSelectionResponse);
    expect(StaffReferralReadResponse.options).toHaveLength(3);
    expect(StaffReferralViewQuery.safeParse({view:'OUTCOME_SELECTION'}).success).toBe(true);
    expect(route?.querystring).toBe(StaffReferralViewQuery);
    expect(StaffReferralViewQuery.safeParse({}).success).toBe(true);
    expect(StaffReferralViewQuery.safeParse({view:'CONTACT_SELECTION'}).success).toBe(true);
    expect(StaffReferralViewQuery.safeParse({view:'CONTACT_SELECTION',staffId:'not-allowed'}).success).toBe(false);
    expect(Object.keys(route?.response ?? {}).sort()).toEqual(['200', '401', '404', '422', '500', '503']);
    const id = '11111111-1111-4111-8111-111111111111';
    const item = { referralId: id, status: 'ACCEPTED', version: 2, recordedAt: '2026-12-11T00:00:00.000Z' };
    const parses = (entry: unknown) => StaffReferralWorkItemsResponse.safeParse({ caseId: id, items: [entry] }).success;
    expect(parses(item)).toBe(true);
    expect(parses({ ...item, status: 'CONTACTED' })).toBe(true);
    expect(parses({ ...item, displayName: 'Synthetic name' })).toBe(false);
    expect(parses({ ...item, status: 'CONNECTED' })).toBe(false);
    expect(parses({ ...item, version: 2147483648 })).toBe(false);
    expect(StaffReferralWorkItemsResponse.safeParse({ caseId: id, items: [], authority: 'staff' }).success).toBe(false);
  });

  it('binds each Staff route to its strict locator schema and response statuses', () => {
    for (const [suffix, schema] of [
      ['contacted', StaffReferralContactedRequest],
      ['connected', StaffReferralConnectedRequest],
      ['unreachable', StaffReferralUnreachableRequest],
    ] as const) {
      const route = routes.get(`POST /api/v1/staff/cases/:id/referrals/:referralId/${suffix}`);
      expect(route?.body).toBe(schema);
      expect(Object.keys(route?.response ?? {}).sort()).toEqual(
        ['200', '401', '403', '404', '409', '422', '500', '503'].sort()
      );
    }
  });

  it('uses strict Staff schemas without prescribing attempt counts', () => {
    const evidence = { sourceId: 'source', recordId: 'record-1', recordVersion: '1' };
    expect(StaffReferralContactedRequest.safeParse({ evidenceRef: evidence }).success).toBe(true);
    expect(StaffReferralContactedRequest.safeParse({ evidenceRef: evidence, actor: 'other' }).success).toBe(false);
    expect(StaffReferralConnectedRequest.safeParse({ handoffEvidenceRef: evidence }).success).toBe(true);
    expect(StaffReferralConnectedRequest.safeParse({ handoffEvidenceRef: { ...evidence, valid: true } }).success).toBe(false);
    expect(StaffReferralUnreachableRequest.safeParse({ evidenceRefs: [] }).success).toBe(false);
    const evidenceRefs = Array.from({ length: 17 }, (_, i) => ({ ...evidence, recordId: `record-${i + 1}` }));
    expect(StaffReferralUnreachableRequest.safeParse({ evidenceRefs }).success).toBe(true);
  });

  it('declares only strict bodies and the frozen response statuses', () => {
    const create = routes.get('POST /api/v1/cases/:id/referrals');
    const resourceId = '11111111-1111-4111-8111-111111111111';
    expect(create?.body?.safeParse({ resourceId, resourceVersion: 1 }).success).toBe(true);
    expect(
      create?.body?.safeParse({
        resourceId,
        resourceVersion: 1,
        status: 'ACCEPTED',
      }).success
    ).toBe(false);
    expect(Object.keys(create?.response ?? {}).sort()).toEqual(
      ['201', '401', '403', '404', '409', '422', '500', '503'].sort()
    );

    for (const path of [
      'POST /api/v1/cases/:id/referrals/:referralId/accept',
      'POST /api/v1/cases/:id/referrals/:referralId/decline',
    ]) {
      const route = routes.get(path);
      expect(route?.body?.safeParse({}).success, path).toBe(true);
      expect(route?.body?.safeParse({ evidenceRef: {} }).success, path).toBe(false);
      expect(Object.keys(route?.response ?? {}).sort()).toEqual(
        ['200', '401', '403', '404', '409', '422', '500', '503'].sort()
      );
    }

    const list = routes.get('GET /api/v1/cases/:id/referrals');
    expect(list?.body).toBeUndefined();
    expect(Object.keys(list?.response ?? {}).sort()).toEqual(
      ['200', '401', '403', '404', '422', '500', '503'].sort()
    );
  });
});
