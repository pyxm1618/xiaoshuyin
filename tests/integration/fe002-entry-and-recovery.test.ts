import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import * as compliance from '@xiaoshuyin/compliance';
import { buildApp } from '../../apps/server/api/src/app.js';
import { createAdminPool } from '../setup/db.js';
import {
  auth, createConsentRequest, createFamily, createMember, grantConsent,
  login, loginWithLabel, revokeConsent, valueInput,
} from '../setup/api.js';

describe('FE002 service entry and bounded consent recovery', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let admin: pg.Pool;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    admin = createAdminPool();
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await admin?.end();
    await app?.close();
  });

  async function family(label: string) {
    const code = `fe002-${label}-${crypto.randomUUID()}`;
    const actor = await login(app, code);
    const response = await createFamily(app, actor.token, label);
    expect(response.statusCode, response.body).toBe(201);
    return { ...actor, code, familyId: response.json().id as string };
  }

  async function childFixture(label: string) {
    const actor = await family(label);
    const request = await createConsentRequest(app, actor.token, label);
    expect(request.statusCode, request.body).toBe(201);
    const granted = await grantConsent(app, actor.token, label, request.json().requestId);
    expect(granted.statusCode, granted.body).toBe(201);
    const child = await createMember(app, actor.token, actor.familyId, label, {
      ageBand: 'UNDER_14', ageBandSource: 'GUARDIAN_RELAY',
      guardianConsentId: granted.json().id,
      values: [valueInput('不应出现在恢复摘要中的孩子姓名')],
    });
    expect(child.statusCode, child.body).toBe(201);
    return { ...actor, childId: child.json().personId as string, consentId: granted.json().id as string };
  }

  async function recovery(token: string) {
    const response = await app.inject({ method: 'GET', url: '/api/v1/consents', headers: auth(token) });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(body.consentAdministrationRecovery).toMatchObject({
      scope: 'GUARDIAN_CONSENT_ADMINISTRATION', completeness: 'NOT_A_FAMILY_ROSTER',
    });
    return body;
  }

  async function appendLegacyRevocation(
    consentId: string,
    childId: string,
    overrides: { boundPersonId?: string; noticeHash?: string; policyVersion?: string; evidence?: object },
  ) {
    // Legacy/fault fixtures are appended. Never disable or bypass the existing
    // immutable-record trigger to manufacture a corrupted historical UPDATE.
    const result = await admin.query(
      `INSERT INTO consent_records
        (family_id,guardian_person_id,guardian_account_id,purpose,decision,version,
         onboarding_request_id,bound_person_id,bound_at,notice_version,notice_hash,
         policy_version,evidence,supersedes_id)
       SELECT family_id,guardian_person_id,guardian_account_id,purpose,'REVOKED',version+1,
         NULL,COALESCE($2::uuid,bound_person_id),bound_at,notice_version,
         COALESCE($3::text,notice_hash),COALESCE($4::text,policy_version),
         COALESCE($5::jsonb,evidence),id FROM consent_records WHERE id=$1
       RETURNING id,version`,
      [consentId, overrides.boundPersonId ?? null, overrides.noticeHash ?? null,
        overrides.policyVersion ?? null, overrides.evidence ? JSON.stringify(overrides.evidence) : null],
    );
    const current = result.rows[0];
    await admin.query(
      'UPDATE person_compliance_profiles SET guardian_consent_record_id=$1, guardian_consent_version=$2 WHERE person_id=$3',
      [current.id, current.version, childId],
    );
  }

  it('entry: anonymous callers receive unavailable service facts independent of liveness', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/service-entry?open=true' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      contentVersion: 'fe002-entry-v1',
      serviceScope: '围绕家庭当前的数字使用问题，提供信息整理、目标制定和行动支持。',
      aiDisclosure: '你正在与 AI 服务互动；AI 生成或实质改写的内容会显示相应标识。',
      availability: { status: 'UNAVAILABLE', reason: 'SERVICE_OPENING_NOT_VERIFIED' },
      necessaryAuthorization: { status: 'UNAVAILABLE', reason: 'ENTRY_AUTHORIZATION_SCOPE_NOT_APPROVED' },
    });
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.json()).toEqual({ status: 'ok' });
  });

  it('notice: anonymous callers receive the exact body and evidence statements', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/compliance/notices' });
    expect(response.statusCode).toBe(200);
    const notice = response.json().notices[0];
    expect(notice.version).toBe('v1');
    expect(notice.hash).toBe('2f8bf14402d5a32ba9e399477567fe763a859a64af416fa68c7784485e2246bf');
    expect(createHash('sha256').update(notice.body).digest('hex')).toBe(notice.hash);
    expect(createHash('sha256').update(notice.acceptanceText).digest('hex')).toBe(notice.acceptanceHash);
    expect(createHash('sha256').update(notice.revocationText).digest('hex')).toBe(notice.revocationHash);
  });

  it('entry: public reads do not open consent history or command methods', async () => {
    for (const [method, url] of [
      ['GET', '/api/v1/consents'],
      ['POST', '/api/v1/compliance/notices'],
      ['POST', '/api/v1/service-entry'],
    ] as const) {
      const response = await app.inject({ method, url });
      expect(response.statusCode).toBe(401);
      expect(response.json().code).toBe('UNAUTHENTICATED');
    }
  });

  it('no family and no children are scoped empty results, never complete rosters', async () => {
    const noFamily = await loginWithLabel(app, 'fe002-empty');
    const a = await recovery(noFamily.token);
    expect(a.items).toEqual([]);
    expect(a.consentAdministrationRecovery.subjects).toEqual([]);
    const owner = await family('empty-family');
    const b = await recovery(owner.token);
    expect(b.items).toEqual([]);
    expect(b.consentAdministrationRecovery.subjects).toEqual([]);
  });

  it('fresh session restores current guardian consent identity without child profile values or writes', async () => {
    const actor = await childFixture('restore');
    const refreshed = await login(app, actor.code);
    expect(refreshed.personId).toBe(actor.personId);
    const counts = async () => (await admin.query(
      `SELECT (SELECT count(*) FROM persons) AS persons,
        (SELECT count(*) FROM family_members WHERE family_id=$1) AS members,
        (SELECT count(*) FROM consent_records WHERE family_id=$1) AS consents,
        (SELECT count(*) FROM person_profile_values WHERE person_id=$2) AS values,
        (SELECT count(*) FROM business_audit_events WHERE family_id=$1) AS audits,
        (SELECT count(*) FROM idempotency_keys WHERE actor_account_id=$3) AS idempotency`,
      [actor.familyId, actor.childId, actor.accountId],
    )).rows[0];
    const before = await counts();
    const first = await recovery(refreshed.token);
    const second = await recovery(refreshed.token);
    expect(second).toEqual(first);
    expect(first.consentAdministrationRecovery.subjects).toEqual([{
      personId: actor.childId, consentId: actor.consentId,
      consentVersion: 1, status: 'CURRENT_VALID',
    }]);
    expect(JSON.stringify(first.consentAdministrationRecovery)).not.toContain('不应出现在');
    expect(Object.keys(first.consentAdministrationRecovery.subjects[0]).sort())
      .toEqual(['consentId', 'consentVersion', 'personId', 'status']);
    expect(await counts()).toEqual(before);
  });

  it('revocation and superseded grants restore the current REVOKED fact, not a historical grant', async () => {
    const actor = await childFixture('revoke');
    const revoked = await revokeConsent(app, actor.token, 'fe002-revoke', actor.consentId);
    expect(revoked.statusCode, revoked.body).toBe(200);
    const body = await recovery(actor.token);
    expect(body.items).toHaveLength(2);
    expect(body.consentAdministrationRecovery.subjects).toEqual([{
      personId: actor.childId, consentId: revoked.json().id,
      consentVersion: 2, status: 'REVOKED',
    }]);
  });

  it('a current guardian with a stale profile pointer receives UNAVAILABLE, with no unverified current metadata', async () => {
    const actor = await childFixture('stale');
    const revoked = await revokeConsent(app, actor.token, 'fe002-stale', actor.consentId);
    expect(revoked.statusCode).toBe(200);
    await admin.query(
      'UPDATE person_compliance_profiles SET guardian_consent_record_id=$1, guardian_consent_version=1 WHERE person_id=$2',
      [actor.consentId, actor.childId],
    );
    const body = await recovery(actor.token);
    expect(body.consentAdministrationRecovery.subjects).toEqual([{
      personId: actor.childId, consentId: null, consentVersion: null, status: 'UNAVAILABLE',
    }]);
  });

  it('mismatched profile version cannot be exposed as a currently valid grant', async () => {
    const actor = await childFixture('version');
    await admin.query('UPDATE person_compliance_profiles SET guardian_consent_version=999 WHERE person_id=$1', [actor.childId]);
    const body = await recovery(actor.token);
    expect(body.consentAdministrationRecovery.subjects).toEqual([{
      personId: actor.childId, consentId: null, consentVersion: null, status: 'UNAVAILABLE',
    }]);
  });

  it('family membership and manager status cannot substitute for current guardianship', async () => {
    const actor = await childFixture('guardian');
    const member = await loginWithLabel(app, 'fe002-other-member');
    await admin.query('INSERT INTO family_members (family_id,person_id) VALUES ($1,$2)', [actor.familyId, member.personId]);
    expect((await recovery(member.token)).consentAdministrationRecovery.subjects).toEqual([]);
    await admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2', [member.personId, actor.childId]);
    expect((await recovery(actor.token)).consentAdministrationRecovery.subjects).toEqual([]);
  });

  it.each(['evidence', 'notice', 'policy'] as const)('a revoked row with invalid %s is UNAVAILABLE, not a verified revocation', async (invalid) => {
    const actor = await childFixture(`revoked-${invalid}`);
    const revoked = await revokeConsent(app, actor.token, `invalid-${invalid}`, actor.consentId);
    expect(revoked.statusCode).toBe(200);
    const overrides = {
      evidence: { evidence: {} },
      notice: { noticeHash: '0'.repeat(64) },
      policy: { policyVersion: 'unapproved-scope' },
    };
    await appendLegacyRevocation(revoked.json().id, actor.childId, overrides[invalid]);
    expect((await recovery(actor.token)).consentAdministrationRecovery.subjects).toEqual([{
      personId: actor.childId, consentId: null, consentVersion: null, status: 'UNAVAILABLE',
    }]);
  });

  it('a revoked current pointer bound to a different subject cannot authenticate a revocation', async () => {
    const actor = await childFixture('revoked-subject');
    const revoked = await revokeConsent(app, actor.token, 'revoked-subject', actor.consentId);
    expect(revoked.statusCode).toBe(200);
    const other = await loginWithLabel(app, 'fe002-wrong-bound-subject');
    await appendLegacyRevocation(revoked.json().id, actor.childId, { boundPersonId: other.personId });
    expect((await recovery(actor.token)).consentAdministrationRecovery.subjects).toEqual([{
      personId: actor.childId, consentId: null, consentVersion: null, status: 'UNAVAILABLE',
    }]);
  });

  it('a profile pointing at another family consent exposes no foreign current metadata', async () => {
    const actor = await childFixture('pointer-family');
    const foreign = await childFixture('foreign-pointer');
    await admin.query('UPDATE person_compliance_profiles SET guardian_consent_record_id=$1 WHERE person_id=$2', [foreign.consentId, actor.childId]);
    const body = await recovery(actor.token);
    expect(body.consentAdministrationRecovery.subjects).toEqual([{
      personId: actor.childId, consentId: null, consentVersion: null, status: 'UNAVAILABLE',
    }]);
    expect(JSON.stringify(body)).not.toContain(foreign.consentId);
    expect(JSON.stringify(body)).not.toContain(foreign.childId);
  });

  it('another family and a 14–17 member are not misrepresented as consent-administration subjects', async () => {
    const actor = await childFixture('isolation');
    const other = await family('other-family');
    const foreign = await recovery(other.token);
    expect(foreign.items).toEqual([]);
    expect(foreign.consentAdministrationRecovery.subjects).toEqual([]);
    expect(JSON.stringify(foreign)).not.toContain(actor.childId);
    const child = await createMember(app, other.token, other.familyId, 'teen', {
      ageBand: 'MINOR_14_17', ageBandSource: 'GUARDIAN_RELAY',
      values: [valueInput('未获批准读取的14至17岁档案')],
    });
    expect(child.statusCode, child.body).toBe(201);
    const response = await recovery(other.token);
    expect(response.consentAdministrationRecovery.subjects).toEqual([]);
    expect(JSON.stringify(response)).not.toContain(child.json().personId);
  });

  it('database failure during recovery is 500, never a successful empty family result', async () => {
    const actor = await childFixture('fault');
    vi.spyOn(compliance, 'getConsentRecordForGate').mockRejectedValueOnce(new Error('private-database-detail'));
    const response = await app.inject({ method: 'GET', url: '/api/v1/consents', headers: auth(actor.token) });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
    expect(response.body).not.toContain('private-database-detail');
  });
});
