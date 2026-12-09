/**
 * Slice 35 Group I — real registered route/schema surface.
 *
 * Group I intentionally wires only the user GET + three POST decisions; the
 * three Staff commands stay contract-frozen but fail-closed (no handler).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ZodTypeAny } from 'zod';
import { buildApp } from '../../apps/server/api/src/app.js';
import {
  StaffReferralContactedRequest,
  StaffReferralConnectedRequest,
  StaffReferralUnreachableRequest,
} from '../../packages/contracts/src/referral-schemas.js';

interface CapturedRoute {
  method: string;
  url: string;
  operationId?: string;
  body?: ZodTypeAny;
  response: Record<string, unknown>;
}

describe('Slice 35 Group I Referral route surface', () => {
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
                response?: Record<string, unknown>;
              }
            | undefined;
          routes.set(`${String(method).toUpperCase()} ${route.url}`, {
            method: String(method).toUpperCase(),
            url: String(route.url),
            ...(schema?.operationId ? { operationId: schema.operationId } : {}),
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

  it('registers exactly the four Group I user operations', () => {
    expect([...routes.keys()].sort()).toEqual([
      'GET /api/v1/cases/:id/referrals',
      'POST /api/v1/cases/:id/referrals',
      'POST /api/v1/cases/:id/referrals/:referralId/accept',
      'POST /api/v1/cases/:id/referrals/:referralId/decline',
    ]);
    expect(
      [...routes.values()].map((route) => route.operationId).sort()
    ).toEqual([
      'acceptReferral',
      'createReferral',
      'declineReferral',
      'listCaseReferrals',
    ]);
  });

  it('keeps all three Staff Referral commands unwired in Group I', () => {
    for (const suffix of ['/contacted', '/connected', '/unreachable']) {
      expect(
        [...routes.keys()].some((key) => key.endsWith(suffix)),
        suffix
      ).toBe(false);
    }
  });

  it('prepares strict Staff schemas without registering Staff handlers or prescribing attempt counts', () => {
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
