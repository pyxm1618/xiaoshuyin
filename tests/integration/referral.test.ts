/**
 * Slice 35 Group I — real authenticated HTTP for user Referral paths.
 *
 * Real PostgreSQL 18, real runtime role/RLS, real sessions and real
 * transactions. The TEST-provenance resource source is injected only here.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, createSafetyProductionService } from '../../apps/server/api/src/app.js';
import { withAuthorizedCaseRead } from '../../apps/server/api/src/auth/case-read-release.js';
import { signToken, verifyToken } from '../../apps/server/api/src/auth/session-token.js';
import { readReferralFacts, recordStaffReferralDecision, verifyCurrentHandoff, type ReferralServiceDeps } from '../../apps/server/api/src/services/referrals.js';
import { auth, commandHeaders, createConsentRequest, createFamily, createMember, grantConsent, login, loginWithLabel, revokeConsent } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';
import {
  publishReferralOfferPolicy,
  referralFixtureResource,
  referralTestEvidenceSource,
  fixtureOutcomeSelection, fixtureOutcomeEvidence, installOutcomeFixture,
  referralTestSelectionSource,
  referralTestResourceSource,
  seedReferralOccurrence,
  seedReferralResources,
  seedReferralResourceScope,
  withdrawReferralTestResource,
} from '../support/referral-source.js';

const TEST_SESSION_SECRET = 'slice35-referral-integration-session-secret!';

let closeDatabase: (() => Promise<void>) | undefined;
let app: Awaited<ReturnType<typeof buildApp>>;
let productionOrigin: string;
let productionApp: Awaited<ReturnType<typeof buildApp>>;
let adminPool: pg.Pool;
let migrator: pg.Client;
const inspectedEvidence = new Set<string>();

beforeAll(async () => {
  process.env['SESSION_SECRET'] = TEST_SESSION_SECRET;
  closeDatabase = await createGoalResponsibilityTestDatabase();
  migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  await migrator.connect();
  await seedReferralResources(migrator);
  await publishReferralOfferPolicy(migrator);
  app = await buildApp({
    referral: {
      resourceSource: referralTestResourceSource,
      evidenceSource: (tx) => {
        const source = referralTestEvidenceSource(tx);
        return {
          ...source,
          resolve(request) {
            inspectedEvidence.add(request.reference.recordId);
            return source.resolve(request);
          },
        };
      },
    },
  });
  await app.ready();
  productionApp = await buildApp();
  productionOrigin = await productionApp.listen({ host: '127.0.0.1', port: 0 });
  adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
});

afterAll(async () => {
  await productionApp?.close();
  await app?.close();
  await adminPool?.end();
  await migrator?.end();
  await closeDatabase?.();
});

interface Scenario {
  token: string;
  accountId: string;
  personId: string;
  familyId: string;
  caseId: string;
  caseVersion: number;
}

async function newScenario(
  target: Awaited<ReturnType<typeof buildApp>> = app,
  region?: string
): Promise<Scenario> {
  const label = randomUUID();
  const manager = await loginWithLabel(target, `s35-${label}`);
  const family = await createFamily(target, manager.token, label);
  expect(family.statusCode, family.body).toBe(201);
  const created = await createCase(target, manager.token, label);
  expect(created.statusCode, created.body).toBe(201);
  const body = created.json() as { id: string; version: number };
  const familyId = family.json().id as string;
  await seedReferralResourceScope(migrator, { caseId: body.id, familyId, ...(region ? { region } : {}) });
  return {
    token: manager.token,
    accountId: manager.accountId,
    personId: manager.personId,
    familyId,
    caseId: body.id,
    caseVersion: body.version,
  };
}

it('authorizes the Staff Referral endpoint only with current C3 authority for its Case', async () => {
  const scenario = await newScenario();
  const otherCase = await newScenario();
  const staffCode = `s35-staff-${randomUUID()}`;
  let staff = await login(app, staffCode);
  const readStaff = async (caseId: string, token?: string) => {
    const response = await fetch(`${productionOrigin}/api/v1/staff/cases/${caseId}/referrals`, {
      headers: token === undefined ? {} : auth(token),
    });
    const body = await response.text();
    return {
      statusCode: response.status, body,
      headers: Object.fromEntries(response.headers),
      json: () => JSON.parse(body),
    };
  };
  const readSnapshot = async () => (await adminPool.query(
    `SELECT (SELECT to_jsonb(c) FROM cases c WHERE id = $1) AS current_case,
            (SELECT jsonb_agg(r ORDER BY r.id) FROM referrals r WHERE case_id = $1) AS referrals,
            (SELECT jsonb_agg(e ORDER BY e.id) FROM case_events e WHERE case_id = $1) AS events,
            (SELECT jsonb_agg(a ORDER BY a.id) FROM business_audit_events a WHERE resource_type = 'REFERRAL') AS audits,
            (SELECT jsonb_agg(i ORDER BY i.id) FROM idempotency_keys i WHERE command_type LIKE 'REFERRAL_%') AS receipts`,
    [scenario.caseId],
  )).rows[0];
  const operator = await loginWithLabel(app, `s35-operator-${randomUUID()}`);
  const created = await app.inject({
    method: 'POST',
    url: `/api/v1/cases/${scenario.caseId}/referrals`,
    headers: createHeaders(scenario.token, scenario.caseVersion),
    payload: {
      resourceId: referralFixtureResource('approved-current').resourceId,
      resourceVersion: referralFixtureResource('approved-current').resourceVersion,
    },
  });
  expect(created.statusCode, created.body).toBe(201);
  const referralId = created.json().id as string;
  const staffRecord = (
    caseId: string, token: string, path: string, version: number, payload: object,
    key = `s35-staff-${randomUUID()}`, targetReferralId = referralId,
  ) => app.inject({
    method: 'POST',
    url: `/api/v1/staff/cases/${caseId}/referrals/${targetReferralId}/${path}`,
    headers: { ...auth(token), 'idempotency-key': key, 'if-match': `"referral-v${version}"` },
    payload,
  });
  const contacted = (caseId: string, token: string) => staffRecord(caseId, token, 'contacted', 1, {
    evidenceRef: { sourceId: 'technical-test', recordId: 'not-admitted', recordVersion: '1' },
  });
  await adminPool.query(
    `INSERT INTO staff_assignments
       (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
     VALUES ($1, $2, 'SERVICE_CONTROL', 'GLOBAL', $1, clock_timestamp())`,
    [operator.accountId, operator.personId]
  );
  const grant = (payload: object) => app.inject({
    method: 'POST',
    url: '/api/v1/staff/capability-grants',
    headers: commandHeaders(operator.token),
    payload,
  });
  const authority = {
    accountId: staff.accountId,
    personId: staff.personId,
    capability: 'EXCEPTION_SUPPORT',
    validFrom: new Date(Date.now() - 60_000).toISOString(),
    validUntil: null,
  };
  expect((await contacted(scenario.caseId, scenario.token)).json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
  const parent = await grant({ ...authority, scope: 'GLOBAL' });
  expect(parent.statusCode, parent.body).toBe(200);
  expect((await contacted(scenario.caseId, staff.token)).json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
  const unauthenticated = await readStaff(scenario.caseId);
  expect(unauthenticated.statusCode).toBe(401);
  expect(unauthenticated.headers['cache-control']).toBe('no-store');
  expect((await readStaff('invalid-uuid', staff.token)).statusCode).toBe(422);
  for (const token of [staff.token, scenario.token]) {
    const denied = await readStaff(scenario.caseId, token);
    expect(denied.statusCode).toBe(404);
    expect(denied.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
  }
  const assignment = await grant({
    ...authority,
    scope: 'CASE',
    caseId: scenario.caseId,
    familyId: scenario.familyId,
    parentGrantId: parent.json().id,
  });
  expect(assignment.statusCode, assignment.body).toBe(200);
  const beforeEmpty = await readSnapshot();
  const empty = await readStaff(scenario.caseId, staff.token);
  expect(empty.statusCode, empty.body).toBe(200);
  expect(empty.headers['cache-control']).toBe('no-store');
  expect(empty.json()).toEqual({ caseId: scenario.caseId, items: [] });
  expect(await readSnapshot()).toEqual(beforeEmpty);
  const unavailableSelection = await fetch(`${productionOrigin}/api/v1/staff/cases/${scenario.caseId}/referrals?view=CONTACT_SELECTION`, { headers: auth(staff.token) });
  expect(unavailableSelection.status).toBe(503);
  expect(await unavailableSelection.json()).toMatchObject({code: 'DEPENDENCY_UNAVAILABLE'});
  const wrongCase = await readStaff(otherCase.caseId, staff.token);
  expect(wrongCase.statusCode).toBe(404);
  expect(wrongCase.json()).toEqual((await readStaff(randomUUID(), staff.token)).json());
  const familyReadByStaff = await productionApp.inject({
    method: 'GET', url: `/api/v1/cases/${scenario.caseId}/referrals`, headers: auth(staff.token),
  });
  expect(familyReadByStaff.statusCode).toBeGreaterThanOrEqual(400);
  const personHolder = await adminPool.connect();
  try {
    await personHolder.query('BEGIN');
    await personHolder.query('SELECT id FROM persons WHERE id = $1 FOR UPDATE', [staff.personId]);
    const busy = await readStaff(scenario.caseId, staff.token);
    expect(busy.statusCode, busy.body).toBe(503);
    expect(busy.json()).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  } finally {
    await personHolder.query('ROLLBACK');
    personHolder.release();
  }
  const authorized = await contacted(scenario.caseId, staff.token);
  expect(authorized.statusCode, authorized.body).toBe(503);
  expect(authorized.json()).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  expect(authorized.headers['cache-control']).toBe('no-store');
  expect((await contacted(otherCase.caseId, staff.token)).json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
  const accepted = await app.inject({
    method: 'POST',
    url: `/api/v1/cases/${scenario.caseId}/referrals/${referralId}/accept`,
    headers: { ...commandHeaders(scenario.token), 'if-match': '"referral-v1"' },
    payload: {},
  });
  expect(accepted.statusCode, accepted.body).toBe(200);
  // New session with an assignment and no prior decision receipt. Even a
  // single ID supplies no verified association to a real service.
  const cold = await login(app, staffCode);
  expect(cold.accountId).toBe(staff.accountId);
  expect((await readStaff(scenario.caseId, staff.token)).statusCode).toBe(401);
  staff = cold;
  const beforeCold = await readSnapshot();
  const singleCandidate = await readStaff(scenario.caseId, cold.token);
  expect(singleCandidate.statusCode, singleCandidate.body).toBe(200);
  expect(singleCandidate.json()).toEqual({
    caseId: scenario.caseId,
    items: [{
      referralId, status: 'ACCEPTED', version: accepted.json().version, recordedAt: accepted.json().recordedAt,
    }],
  });
  expect(await readSnapshot()).toEqual(beforeCold);
  const nothingInferred = await createReferral(scenario);
  const secondCandidateId = nothingInferred.json().id as string;
  expect(nothingInferred.statusCode, nothingInferred.body).toBe(201);
  const secondAcceptForRead = await app.inject({
    method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${secondCandidateId}/accept`,
    headers: referralHeaders(scenario.token, 1), payload: {},
  });
  expect(secondAcceptForRead.statusCode, secondAcceptForRead.body).toBe(200);
  const beforeMultiple = await readSnapshot();
  const multipleCandidates = await readStaff(scenario.caseId, cold.token);
  expect(multipleCandidates.statusCode, multipleCandidates.body).toBe(200);
  expect(multipleCandidates.json().items.map(({ referralId }: { referralId: string }) => referralId))
    .toEqual([referralId, secondCandidateId]);
  expect(await readSnapshot()).toEqual(beforeMultiple);
  const closeSecondCandidate = await app.inject({
    method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${secondCandidateId}/decline`,
    headers: referralHeaders(scenario.token, 2), payload: {},
  });
  expect(closeSecondCandidate.statusCode, closeSecondCandidate.body).toBe(200);

  const { resourceId, resourceVersion } = referralFixtureResource('approved-current');
  const scope = { ...scenario, referralId, resourceId, resourceVersion, recordedBy: staff.accountId };
  const attempt = await seedReferralOccurrence(migrator, {
    ...scope, processing: { kind: 'NOT_REQUIRED' }, kind: 'CONTACT', outcome: 'UNKNOWN',
  });
  const noPolicy = await staffRecord(scenario.caseId, staff.token, 'contacted', 2, { evidenceRef: attempt.reference });
  expect(noPolicy.statusCode, noPolicy.body).toBe(503);
  expect(inspectedEvidence.has(attempt.reference.recordId)).toBe(false);
  await publishReferralOfferPolicy(migrator, { featureCode: 'REFERRAL_STAFF_EVIDENCE' });
  const noAgeAuthority = await staffRecord(scenario.caseId, staff.token, 'contacted', 2, { evidenceRef: attempt.reference });
  expect(noAgeAuthority.statusCode, noAgeAuthority.body).toBe(403);
  expect(inspectedEvidence.has(attempt.reference.recordId)).toBe(false);
  await adminPool.query(
    `INSERT INTO person_compliance_profiles (person_id, age_band, minor_mode, verified_source)
     VALUES ($1, 'ADULT', false, 'SELF_STATEMENT')
     ON CONFLICT (person_id) DO UPDATE SET age_band = 'ADULT', minor_mode = false, verified_source = 'SELF_STATEMENT'`,
    [staff.personId],
  );
  const foreignSubject = await seedReferralOccurrence(migrator, {
    ...scope, processing: { kind: 'REQUIRED', subjectPersonId: otherCase.personId },
    kind: 'CONTACT', outcome: 'UNKNOWN',
  });
  const subjectOutsideCase = await staffRecord(scenario.caseId, staff.token, 'contacted', 2, {
    evidenceRef: foreignSubject.reference,
  });
  expect(subjectOutsideCase.statusCode, subjectOutsideCase.body).toBe(403);
  expect(inspectedEvidence.has(foreignSubject.reference.recordId)).toBe(false);

  const unprofiled = await loginWithLabel(app, `s35-subject-${randomUUID()}`);
  await adminPool.query(
    'INSERT INTO family_members (family_id, person_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [scenario.familyId, unprofiled.personId],
  );
  const unprofiledSubject = await seedReferralOccurrence(migrator, {
    ...scope, processing: { kind: 'REQUIRED', subjectPersonId: unprofiled.personId },
    kind: 'CONTACT', outcome: 'UNKNOWN',
  });
  const subjectWithoutProfile = await staffRecord(scenario.caseId, staff.token, 'contacted', 2, {
    evidenceRef: unprofiledSubject.reference,
  });
  expect(subjectWithoutProfile.statusCode, subjectWithoutProfile.body).toBe(403);
  expect(inspectedEvidence.has(unprofiledSubject.reference.recordId)).toBe(false);

  const minorMember = await createMember(app, scenario.token, scenario.familyId, 'staff-minor', {
    ageBand: 'MINOR_14_17', ageBandSource: 'GUARDIAN_RELAY',
  });
  expect(minorMember.statusCode, minorMember.body).toBe(201);
  const minorSubject = await seedReferralOccurrence(migrator, {
    ...scope, processing: { kind: 'REQUIRED', subjectPersonId: minorMember.json().personId },
    kind: 'CONTACT', outcome: 'UNKNOWN',
  });
  const subjectMinorUnsupported = await staffRecord(scenario.caseId, staff.token, 'contacted', 2, {
    evidenceRef: minorSubject.reference,
  });
  expect(subjectMinorUnsupported.statusCode, subjectMinorUnsupported.body).toBe(403);
  expect(inspectedEvidence.has(minorSubject.reference.recordId)).toBe(false);

  const sendOnly = await seedReferralOccurrence(migrator, {
    ...scope, processing: { kind: 'NOT_REQUIRED' }, kind: 'SEND_ONLY', outcome: 'FAILED',
  });
  const wrong = await staffRecord(scenario.caseId, staff.token, 'contacted', 2, { evidenceRef: sendOnly.reference });
  expect(wrong.statusCode, wrong.body).toBe(422);
  const handoff = await seedReferralOccurrence(migrator, {
    ...scope, processing: { kind: 'NOT_REQUIRED' }, kind: 'HANDOFF', outcome: 'CONNECTED',
  });
  const premature = await staffRecord(scenario.caseId, staff.token, 'connected', 2, { handoffEvidenceRef: handoff.reference });
  expect(premature.statusCode, premature.body).toBe(409);
  const attemptKey = randomUUID();
  const recorded = await staffRecord(scenario.caseId, staff.token, 'contacted', 2, { evidenceRef: attempt.reference }, attemptKey);
  expect(recorded.statusCode, recorded.body).toBe(200);
  expect(inspectedEvidence.has(attempt.reference.recordId)).toBe(true);
  expect(recorded.json()).toMatchObject({ id: referralId, status: 'CONTACTED', version: 3 });
  const beforeKnownRead = await readSnapshot();
  const known = await readStaff(scenario.caseId, staff.token);
  const receipt = recorded.json();
  expect(known.statusCode, known.body).toBe(200);
  expect(known.json()).toEqual({
    caseId: receipt.caseId,
    items: [{ referralId: receipt.id, status: 'CONTACTED', version: receipt.version, recordedAt: receipt.recordedAt }],
  });
  expect(await readSnapshot()).toEqual(beforeKnownRead);
  const defaultStaffWrite = (path: string, version: number, payload: object) => productionApp.inject({
    method: 'POST', url: `/api/v1/staff/cases/${scenario.caseId}/referrals/${referralId}/${path}`,
    headers: referralHeaders(staff.token, version), payload,
  });
  for (const [path, version, payload] of [
    ['contacted', 2, { evidenceRef: attempt.reference }],
    ['connected', 3, { handoffEvidenceRef: handoff.reference }],
    ['unreachable', 3, { evidenceRefs: [attempt.reference] }],
  ] as const) {
    const unavailable = await defaultStaffWrite(path, version, payload);
    expect(unavailable.statusCode, unavailable.body).toBe(503);
    expect(unavailable.json()).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  }
  const stale = await staffRecord(scenario.caseId, staff.token, 'connected', 2, { handoffEvidenceRef: handoff.reference });
  expect(stale.statusCode, stale.body).toBe(409);
  expect(stale.json()).toMatchObject({ code: 'REFERRAL_VERSION_CONFLICT' });
  const replay = await staffRecord(scenario.caseId, staff.token, 'contacted', 2, { evidenceRef: attempt.reference }, attemptKey);
  expect(replay.json()).toEqual(recorded.json());
  const connected = await staffRecord(scenario.caseId, staff.token, 'connected', known.json().items[0].version, { handoffEvidenceRef: handoff.reference });
  expect(connected.statusCode, connected.body).toBe(200);
  expect(connected.json()).toMatchObject({ id: referralId, status: 'CONNECTED', version: 4 });
  expect((await readStaff(scenario.caseId, staff.token)).json()).toEqual({ caseId: scenario.caseId, items: [] });

  const { rows: authorities } = await adminPool.query(
    `SELECT event_type, metadata ->> 'staffAssignmentId' AS assignment,
            metadata ->> 'parentGrantId' AS parent
       FROM case_events WHERE case_id = $1 AND event_type IN ('REFERRAL_CONTACTED', 'REFERRAL_CONNECTED')
      UNION ALL
     SELECT event_type, metadata ->> 'staffAssignmentId', metadata ->> 'parentGrantId'
       FROM business_audit_events WHERE resource_id = $2 AND event_type IN ('REFERRAL_CONTACTED', 'REFERRAL_CONNECTED')`,
    [scenario.caseId, referralId],
  );
  expect(authorities).toHaveLength(4);
  for (const row of authorities) expect(row).toMatchObject({ assignment: assignment.json().id, parent: parent.json().id });


  const token = verifyToken(scenario.token, TEST_SESSION_SECRET, -1)!;
  const input = {
    actor: { accountId: scenario.accountId, personId: scenario.personId, sessionEpoch: token.epoch, expiresAt: token.exp * 1000 },
    familyId: scenario.familyId, caseId: scenario.caseId, referralId, expectedVersion: 4,
    action: 'REFERRAL_READ' as const, purpose: 'FAMILY_MANAGEMENT' as const,
  };
  const deps = { resourceSource: referralTestResourceSource, evidenceSource: referralTestEvidenceSource };
  const runtimePool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  const consumeInOwnerTransaction = () => withAuthorizedCaseRead({
    pool: runtimePool,
    actor: input.actor,
    authorizationHeader: `Bearer ${scenario.token}`,
    sessionSecret: TEST_SESSION_SECRET,
    caseId: scenario.caseId,
    callback: (context) => verifyCurrentHandoff(context, input, deps),
  });
  try {
    await expect(consumeInOwnerTransaction()).resolves.toEqual({
      resultKind: 'VERIFIED', reference: handoff.reference, version: 4,
    });
    await expect(verifyCurrentHandoff(runtimePool, input, deps)).resolves.toEqual({
      resultKind: 'VERIFIED', reference: handoff.reference, version: 4,
    });
    await expect(verifyCurrentHandoff(runtimePool, { ...input, expectedVersion: 3 }, deps)).resolves.toEqual({
      resultKind: 'UNKNOWN',
    });
    await expect(readReferralFacts(runtimePool, { ...input, familyId: otherCase.familyId }, deps)).resolves.toEqual({
      resultKind: 'DENIED',
    });
    await migrator.query(
      'UPDATE referral_fixture.occurrence_permissions SET use_revoked_at = clock_timestamp() WHERE id = $1',
      [handoff.permissionId],
    );
    await expect(verifyCurrentHandoff(runtimePool, input, deps)).resolves.toEqual({ resultKind: 'UNKNOWN' });
    await expect(consumeInOwnerTransaction()).resolves.toEqual({ resultKind: 'UNKNOWN' });
    const denied = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${referralId}/decline`,
      headers: { ...commandHeaders(scenario.token), 'if-match': '"referral-v4"' },
      payload: {},
    });
    expect(denied.statusCode, denied.body).toBe(200);
    expect(denied.json()).toMatchObject({ status: 'DECLINED', version: 5 });
    await expect(verifyCurrentHandoff(runtimePool, { ...input, expectedVersion: 5 }, deps)).resolves.toEqual({
      resultKind: 'NO_CURRENT_HANDOFF',
    });
  } finally {
    await runtimePool.end();
  }

  // T3514 — a real UNDER_14 v1 guardian consent, created and revoked through
  // the Consent owner's public HTTP paths, never authorizes Staff Referral
  // processing. The authorized basis must refuse before any protected
  // evidence is read, including under a concurrent revoke.
  const under14Request = await createConsentRequest(app, scenario.token, `s35-under14-${randomUUID()}`);
  expect(under14Request.statusCode, under14Request.body).toBe(201);
  const under14Consent = await grantConsent(app, scenario.token, 's35-under14', under14Request.json().requestId);
  expect(under14Consent.statusCode, under14Consent.body).toBe(201);
  expect(under14Consent.json()).toMatchObject({ decision: 'GRANTED', version: 1, purpose: 'UNDER_14_GUARDIAN_CONSENT' });
  const under14Member = await createMember(app, scenario.token, scenario.familyId, 's35-under14', {
    ageBand: 'UNDER_14', ageBandSource: 'GUARDIAN_RELAY', guardianConsentId: under14Consent.json().id,
  });
  expect(under14Member.statusCode, under14Member.body).toBe(201);
  const under14PersonId = under14Member.json().personId as string;

  const consentReferral = await app.inject({
    method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals`,
    headers: createHeaders(scenario.token, scenario.caseVersion),
    payload: { resourceId, resourceVersion },
  });
  expect(consentReferral.statusCode, consentReferral.body).toBe(201);
  const consentReferralId = consentReferral.json().id as string;
  const consentAccepted = await app.inject({
    method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${consentReferralId}/accept`,
    headers: { ...commandHeaders(scenario.token), 'if-match': '"referral-v1"' }, payload: {},
  });
  expect(consentAccepted.statusCode, consentAccepted.body).toBe(200);
  const consentOccurrence = await seedReferralOccurrence(migrator, {
    ...scope, referralId: consentReferralId,
    processing: { kind: 'REQUIRED', subjectPersonId: under14PersonId },
    kind: 'CONTACT', outcome: 'UNKNOWN',
  });
  const recordUnder14 = () => staffRecord(scenario.caseId, staff.token, 'contacted', 2,
    { evidenceRef: consentOccurrence.reference }, randomUUID(), consentReferralId);
  const under14Granted = await recordUnder14();
  expect(under14Granted.statusCode, under14Granted.body).toBe(403);
  expect(inspectedEvidence.has(consentOccurrence.reference.recordId)).toBe(false);

  // Concurrent revoke: the real revoke writer holds the Consent chain head
  // while Staff qualification waits; once it commits, the stale GRANTED basis
  // must never be used.
  const blocker = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  await blocker.connect();
  const blockerPid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
  const pauseKey = -85350002;
  await adminPool.query(`
    CREATE OR REPLACE FUNCTION public.pause_referral_consent_revoke() RETURNS trigger
    LANGUAGE plpgsql AS $pause$
    BEGIN
      IF NEW.decision = 'REVOKED' AND NEW.purpose = 'UNDER_14_GUARDIAN_CONSENT'
         AND NEW.family_id::text = TG_ARGV[0] THEN
        PERFORM pg_advisory_xact_lock(TG_ARGV[1]::bigint);
      END IF;
      RETURN NEW;
    END $pause$;
    DROP TRIGGER IF EXISTS pause_referral_consent_revoke_trigger ON consent_records;
    CREATE TRIGGER pause_referral_consent_revoke_trigger
      BEFORE INSERT ON consent_records FOR EACH ROW
      EXECUTE FUNCTION public.pause_referral_consent_revoke('${scenario.familyId}', '${pauseKey}');
  `);
  await blocker.query('SELECT pg_advisory_lock($1)', [pauseKey]);
  let pendingUnder14: ReturnType<typeof staffRecord> | undefined;
  try {
    const revokePromise = revokeConsent(app, scenario.token, 's35-under14-revoke', under14Consent.json().id, {
      reason: 'T3514 currentness',
    });
    await waitForBlockedBackend(blockerPid);
    pendingUnder14 = recordUnder14();
    // The current Referral purpose cannot use the onboarding Consent, so
    // the decision stays denied even while the revocation is incomplete.
    const concurrentDenied = await pendingUnder14;
    expect(concurrentDenied.statusCode, concurrentDenied.body).toBe(403);
    await blocker.query('SELECT pg_advisory_unlock($1)', [pauseKey]);
    const revoked = await revokePromise;
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect(revoked.json()).toMatchObject({ decision: 'REVOKED', version: 2, purpose: 'UNDER_14_GUARDIAN_CONSENT' });
  } finally {
    await blocker.query('SELECT pg_advisory_unlock($1)', [pauseKey]).catch(() => undefined);
    await pendingUnder14;
    await blocker.end();
    await adminPool.query(`
      DROP TRIGGER IF EXISTS pause_referral_consent_revoke_trigger ON consent_records;
      DROP FUNCTION IF EXISTS public.pause_referral_consent_revoke();
    `);
  }
  expect(inspectedEvidence.has(consentOccurrence.reference.recordId)).toBe(false);

  const under14AfterRevoke = await recordUnder14();
  expect(under14AfterRevoke.statusCode, under14AfterRevoke.body).toBe(403);
  const regrantRequest = await createConsentRequest(app, scenario.token, 's35-under14-v3', {
    existingSubjectPersonId: under14PersonId,
  });
  expect(regrantRequest.statusCode, regrantRequest.body).toBe(201);
  const regrant = await grantConsent(app, scenario.token, 's35-under14-v3', regrantRequest.json().requestId);
  expect(regrant.statusCode, regrant.body).toBe(201);
  expect(regrant.json()).toMatchObject({ decision: 'GRANTED', version: 3 });
  const under14Regranted = await recordUnder14();
  expect(under14Regranted.statusCode, under14Regranted.body).toBe(403);
  expect(inspectedEvidence.has(consentOccurrence.reference.recordId)).toBe(false);
  const consentReferralClosed = await app.inject({
    method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${consentReferralId}/decline`,
    headers: { ...commandHeaders(scenario.token), 'if-match': '"referral-v2"' }, payload: {},
  });
  expect(consentReferralClosed.statusCode, consentReferralClosed.body).toBe(200);
  expect(consentReferralClosed.json()).toMatchObject({ status: 'DECLINED', version: 3 });

  const second = await app.inject({
    method: 'POST',
    url: `/api/v1/cases/${scenario.caseId}/referrals`,
    headers: createHeaders(scenario.token, scenario.caseVersion),
    payload: { resourceId, resourceVersion },
  });
  expect(second.statusCode, second.body).toBe(201);
  const secondId = second.json().id as string;
  const secondAccept = await app.inject({
    method: 'POST',
    url: `/api/v1/cases/${scenario.caseId}/referrals/${secondId}/accept`,
    headers: { ...commandHeaders(scenario.token), 'if-match': '"referral-v1"' },
    payload: {},
  });
  expect(secondAccept.statusCode, secondAccept.body).toBe(200);
  const failed = await seedReferralOccurrence(migrator, {
    ...scope, referralId: secondId, processing: { kind: 'REQUIRED', subjectPersonId: scenario.personId },
    kind: 'CONTACT', outcome: 'FAILED',
  });
  const revokedAttempt = await seedReferralOccurrence(migrator, {
    ...scope, referralId: secondId, processing: { kind: 'NOT_REQUIRED' }, kind: 'CONTACT', outcome: 'FAILED',
  });
  const revokeEvidence = 'UPDATE referral_fixture.occurrence_permissions SET use_revoked_at = clock_timestamp() WHERE id = $1';
  const revoker = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  await revoker.connect();
  try {
    await revoker.query('BEGIN');
    const { rows: [backend] } = await revoker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await revoker.query(revokeEvidence, [revokedAttempt.permissionId]);
    const before = (await statusCounts(scenario.caseId)).rows[0];
    const contender = staffRecord(
      scenario.caseId, staff.token, 'contacted', 2, { evidenceRef: revokedAttempt.reference }, randomUUID(), secondId,
    );
    try {
      await waitForDatabaseBlock(backend!.pid);
      await revoker.query('COMMIT');
      const rejected = await contender;
      expect(rejected.statusCode, rejected.body).toBe(422);
      expect((await statusCounts(scenario.caseId)).rows[0]).toEqual(before);
    } finally {
      await revoker.query('ROLLBACK');
      await contender;
    }
  } finally {
    await revoker.end();
  }
  // This occurrence happened under the approved original Case scope. A new
  // occurrence after the change cannot borrow that earlier approval.
  await migrator.query("UPDATE referral_fixture.case_scopes SET region = region || '-other' WHERE case_id = $1", [scenario.caseId]);
  const outOfScopeOccurrence = await seedReferralOccurrence(migrator, {
    ...scope, referralId: secondId, processing: { kind: 'NOT_REQUIRED' }, kind: 'CONTACT', outcome: 'FAILED',
  });
  const currentlyInapplicable = await app.inject({
    method: 'GET', url: `/api/v1/cases/${scenario.caseId}/referrals`, headers: auth(scenario.token),
  });
  expect(currentlyInapplicable.statusCode, currentlyInapplicable.body).toBe(200);
  expect(currentlyInapplicable.json().items).toContainEqual(expect.objectContaining({
    id: secondId, resource: expect.objectContaining({ availability: 'UNAVAILABLE' }),
  }));
  const outsideHistoricalScope = await staffRecord(
    scenario.caseId, staff.token, 'contacted', 2, { evidenceRef: outOfScopeOccurrence.reference }, randomUUID(), secondId,
  );
  expect(outsideHistoricalScope.statusCode, outsideHistoricalScope.body).toBe(422);
  const sameKey = randomUUID();
  const recordSecond = () => staffRecord(
    scenario.caseId, staff.token, 'contacted', 2, { evidenceRef: failed.reference }, sameKey, secondId,
  );
  const beforeConcurrent = (await statusCounts(scenario.caseId)).rows[0]!;
  const [secondContact, duplicateContact] = await Promise.all([recordSecond(), recordSecond()]);
  expect(secondContact.statusCode, secondContact.body).toBe(200);
  expect(duplicateContact.json()).toEqual(secondContact.json());
  await migrator.query("UPDATE referral_fixture.case_scopes SET region = regexp_replace(region, '-other$', '') WHERE case_id = $1", [scenario.caseId]);
  const afterConcurrent = (await statusCounts(scenario.caseId)).rows[0]!;
  expect(Number(afterConcurrent.events) - Number(beforeConcurrent.events)).toBe(1);
  expect(Number(afterConcurrent.audits) - Number(beforeConcurrent.audits)).toBe(1);
  const unrelatedFailure = await staffRecord(
    scenario.caseId, staff.token, 'unreachable', 3, { evidenceRefs: [attempt.reference] }, randomUUID(), secondId,
  );
  expect(unrelatedFailure.statusCode, unrelatedFailure.body).toBe(422);
  const unsupportedFailure = await seedReferralOccurrence(migrator, {
    ...scope, referralId: secondId, processing: { kind: 'REQUIRED', subjectPersonId: minorMember.json().personId },
    kind: 'CONTACT', outcome: 'FAILED',
  });
  inspectedEvidence.delete(failed.reference.recordId);
  const mixedProcessing = await staffRecord(
    scenario.caseId, staff.token, 'unreachable', 3,
    { evidenceRefs: [failed.reference, unsupportedFailure.reference] }, randomUUID(), secondId,
  );
  expect(mixedProcessing.statusCode, mixedProcessing.body).toBe(403);
  expect(inspectedEvidence.has(failed.reference.recordId)).toBe(false);
  expect(inspectedEvidence.has(unsupportedFailure.reference.recordId)).toBe(false);

  const revokeParent = () => app.inject({
    method: 'POST',
    url: `/api/v1/staff/capability-grants/${parent.json().id}/revoke`,
    headers: commandHeaders(operator.token),
  });
  const unreachable = await recordBeforeEvidenceRevocation(
    secondId,
    () => staffRecord(
      scenario.caseId, staff.token, 'unreachable', 3, { evidenceRefs: [failed.reference] }, randomUUID(), secondId,
    ),
    failed.permissionId,
    revokeParent,
  );
  expect(unreachable.statusCode, unreachable.body).toBe(200);
  expect(unreachable.json()).toMatchObject({ id: secondId, status: 'UNREACHABLE', version: 4 });
  const declineUnreachable = await app.inject({
    method: 'POST',
    url: `/api/v1/cases/${scenario.caseId}/referrals/${secondId}/decline`,
    headers: { ...commandHeaders(scenario.token), 'if-match': '"referral-v4"' },
    payload: {},
  });
  expect(declineUnreachable.statusCode, declineUnreachable.body).toBe(200);
  expect(declineUnreachable.json()).toMatchObject({ status: 'DECLINED', version: 5 });
  expect((await contacted(scenario.caseId, staff.token)).json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
  expect((await staffRecord(scenario.caseId, staff.token, 'contacted', 2, { evidenceRef: attempt.reference }, attemptKey)).json())
    .toMatchObject({ code: 'CASE_NOT_FOUND' });

  const operatorToken = verifyToken(operator.token, TEST_SESSION_SECRET, -1)!;
  const revokeFirst = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await revokeFirst.connect();
  try {
    const { rows: [backend] } = await revokeFirst.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    for (const target of ['ASSIGNMENT', 'PARENT']) {
      const nextParent = await grant({ ...authority, scope: 'GLOBAL' });
      expect(nextParent.statusCode, nextParent.body).toBe(200);
      const grantCase = () => grant({
        ...authority, scope: 'CASE', caseId: scenario.caseId, familyId: scenario.familyId,
        parentGrantId: nextParent.json().id,
      });
      let nextAssignment = await grantCase();
      expect(nextAssignment.statusCode, nextAssignment.body).toBe(200);
      if (target === 'ASSIGNMENT') {
        const proposal = await createReferral(scenario);
        expect(proposal.statusCode, proposal.body).toBe(201);
        const id = proposal.json().id as string;
        const acceptedForRace = await app.inject({
          method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/accept`,
          headers: referralHeaders(scenario.token, 1), payload: {},
        });
        expect(acceptedForRace.statusCode, acceptedForRace.body).toBe(200);
        const occurrence = await seedReferralOccurrence(migrator, {
          ...scope, referralId: id, processing: { kind: 'REQUIRED', subjectPersonId: scenario.personId },
          kind: 'CONTACT', outcome: 'FAILED',
        });
        const contact = await staffRecord(scenario.caseId, staff.token, 'contacted', 2,
          { evidenceRef: occurrence.reference }, randomUUID(), id);
        expect(contact.statusCode, contact.body).toBe(200);
        const exactAssignment = nextAssignment.json().id;
        const commandFirst = await recordBeforeEvidenceRevocation(id,
          () => staffRecord(scenario.caseId, staff.token, 'unreachable', 3,
            { evidenceRefs: [occurrence.reference] }, randomUUID(), id),
          occurrence.permissionId,
          () => app.inject({
            method: 'POST', url: `/api/v1/staff/capability-grants/${exactAssignment}/revoke`,
            headers: commandHeaders(operator.token),
          }),
        );
        expect(commandFirst.statusCode, commandFirst.body).toBe(200);
        expect(commandFirst.json()).toMatchObject({ id, status: 'UNREACHABLE', version: 4 });
        nextAssignment = await grantCase();
        expect(nextAssignment.statusCode, nextAssignment.body).toBe(200);
        expect((await readStaff(scenario.caseId, staff.token)).json()).toEqual({ caseId: scenario.caseId, items: [] });
      }
      const counts = (await statusCounts(scenario.caseId)).rows[0];
      await revokeFirst.query('BEGIN');
      let replayAfterRevocation: ReturnType<typeof staffRecord> | undefined;
      let readAfterRevocation: ReturnType<typeof readStaff> | undefined;
      try {
        await revokeFirst.query('SELECT app.set_identity_context($1, $2)', [operator.accountId, 'STAFF_AUTHORITY_CONTROL']);
        const grantId = target === 'ASSIGNMENT' ? nextAssignment.json().id : nextParent.json().id;
        await revokeFirst.query('SELECT app.revoke_staff_authority($1, $2)', [operatorToken.epoch, grantId]);
        readAfterRevocation = readStaff(scenario.caseId, staff.token);
        await waitForDatabaseBlock(backend!.pid);
        replayAfterRevocation = staffRecord(
          scenario.caseId, staff.token, 'contacted', 2, { evidenceRef: attempt.reference }, attemptKey,
        );
        await revokeFirst.query('COMMIT');
        const deniedRead = await readAfterRevocation;
        expect(deniedRead.statusCode, deniedRead.body).toBe(404);
        expect(deniedRead.json()).toEqual(wrongCase.json());
        const denied = await replayAfterRevocation;
        expect(denied.statusCode, denied.body).toBe(404);
        expect(denied.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
        expect((await statusCounts(scenario.caseId)).rows[0]).toEqual(counts);
      } finally {
        await revokeFirst.query('ROLLBACK');
        await Promise.all([replayAfterRevocation, readAfterRevocation]);
      }

      if (target === 'ASSIGNMENT') {
        const retiredParent = await app.inject({
          method: 'POST', url: `/api/v1/staff/capability-grants/${nextParent.json().id}/revoke`,
          headers: commandHeaders(operator.token),
        });
        expect(retiredParent.statusCode, retiredParent.body).toBe(200);
      }
    }
  } finally {
    await revokeFirst.end();
  }

  const raceCandidate = await createReferral(scenario);
  expect(raceCandidate.statusCode, raceCandidate.body).toBe(201);
  const raceCandidateId = raceCandidate.json().id as string;
  const acceptedForReadRace = await app.inject({
    method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${raceCandidateId}/accept`,
    headers: referralHeaders(scenario.token, 1), payload: {},
  });
  expect(acceptedForReadRace.statusCode, acceptedForReadRace.body).toBe(200);
  const raceReceipt = acceptedForReadRace.json();
  // Hold the Case so the actual GET acquires C3 before the operator's
  // revocation. The two runtime connections must visibly queue in that order.
  const caseHolder = await adminPool.connect();
  const readRevoker = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await readRevoker.connect();
  try {
    const { rows: [holder] } = await caseHolder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const { rows: [revoker] } = await readRevoker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    for (const target of ['ASSIGNMENT', 'PARENT']) {
      const parent = await grant({ ...authority, scope: 'GLOBAL' });
      expect(parent.statusCode, parent.body).toBe(200);
      const assignment = await grant({
        ...authority, scope: 'CASE', caseId: scenario.caseId, familyId: scenario.familyId,
        parentGrantId: parent.json().id,
      });
      expect(assignment.statusCode, assignment.body).toBe(200);
      const beforeRead = await readSnapshot();
      await caseHolder.query('BEGIN');
      await caseHolder.query('SELECT id FROM cases WHERE id = $1 FOR UPDATE', [scenario.caseId]);
      await readRevoker.query('BEGIN');
      let pendingRead: ReturnType<typeof readStaff> | undefined;
      let pendingRevoke: Promise<unknown> | undefined;
      try {
        await readRevoker.query('SELECT app.set_identity_context($1, $2)', [operator.accountId, 'STAFF_AUTHORITY_CONTROL']);
        pendingRead = readStaff(scenario.caseId, staff.token);
        const readerPid = await waitForBlockedBackend(holder!.pid);
        pendingRevoke = readRevoker.query('SELECT app.revoke_staff_authority($1, $2)', [
          operatorToken.epoch, target === 'ASSIGNMENT' ? assignment.json().id : parent.json().id,
        ]);
        await waitForDatabaseBlock(readerPid, revoker!.pid);
        await caseHolder.query('COMMIT');
        const released = await pendingRead;
        expect(released.statusCode, released.body).toBe(200);
        expect(released.json()).toEqual({ caseId: scenario.caseId, items: [{
          referralId: raceCandidateId, status: 'ACCEPTED', version: raceReceipt.version, recordedAt: raceReceipt.recordedAt,
        }] });
        await pendingRevoke;
        await readRevoker.query('COMMIT');
        const after = await readStaff(scenario.caseId, staff.token);
        expect(after.statusCode).toBe(404);
        expect(after.json()).toEqual(wrongCase.json());
        expect(await readSnapshot()).toEqual(beforeRead);
      } finally {
        await caseHolder.query('ROLLBACK');
        await Promise.all([pendingRead, pendingRevoke]);
        await readRevoker.query('ROLLBACK');
      }
      if (target === 'ASSIGNMENT') {
        const retiredParent = await app.inject({
          method: 'POST', url: `/api/v1/staff/capability-grants/${parent.json().id}/revoke`,
          headers: commandHeaders(operator.token),
        });
        expect(retiredParent.statusCode, retiredParent.body).toBe(200);
      }
    }
  } finally {
    await readRevoker.end();
    caseHolder.release();
  }

  const staffSession = verifyToken(staff.token, TEST_SESSION_SECRET, -1)!;
  const readExpiryHolder = await adminPool.connect();
  try {
    const { rows: [holder] } = await readExpiryHolder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const cutoffCases = [
      { sessionExpires: true, authorityExpires: null, status: 401 },
      { sessionExpires: false, authorityExpires: 'ASSIGNMENT', status: 404 },
      { sessionExpires: false, authorityExpires: 'GLOBAL', status: 404 },
      { sessionExpires: true, authorityExpires: 'ASSIGNMENT', status: 401 },
      { sessionExpires: true, authorityExpires: 'GLOBAL', status: 401 },
    ] as const;
    for (const cutoff of cutoffCases) {
      const expires = Math.ceil((Date.now() + 1500) / 1000);
      const deadline = new Date(expires * 1000).toISOString();
      const parent = await grant({
        ...authority, scope: 'GLOBAL', validUntil: cutoff.authorityExpires === 'GLOBAL' ? deadline : null,
      });
      expect(parent.statusCode, parent.body).toBe(200);
      const assignment = await grant({
        ...authority, scope: 'CASE', caseId: scenario.caseId, familyId: scenario.familyId,
        parentGrantId: parent.json().id, validUntil: cutoff.authorityExpires === 'ASSIGNMENT' ? deadline : null,
      });
      expect(assignment.statusCode, assignment.body).toBe(200);
      const session = cutoff.sessionExpires
        ? signToken({ ...staffSession, exp: expires }, TEST_SESSION_SECRET)
        : staff.token;
      const before = await readSnapshot();
      await readExpiryHolder.query('BEGIN');
      await readExpiryHolder.query('SELECT id FROM cases WHERE id = $1 FOR UPDATE', [scenario.caseId]);
      let pendingRead: ReturnType<typeof readStaff> | undefined;
      try {
        pendingRead = readStaff(scenario.caseId, session);
        await waitForDatabaseBlock(holder!.pid);
        await readExpiryHolder.query('SELECT pg_sleep_until($1::timestamptz)', [deadline]);
        await readExpiryHolder.query('COMMIT');
        const expired = await pendingRead;
        expect(expired.statusCode, JSON.stringify({ cutoff, body: expired.body })).toBe(cutoff.status);
        expect(expired.headers['cache-control']).toBe('no-store');
        expect(expired.json()).toMatchObject({ code: cutoff.sessionExpires ? 'UNAUTHENTICATED' : 'CASE_NOT_FOUND' });
        expect(expired.json()).not.toHaveProperty('items');
        expect(await readSnapshot()).toEqual(before);
      } finally {
        await readExpiryHolder.query('ROLLBACK');
        await pendingRead;
      }
      const revoke = await app.inject({
        method: 'POST', url: `/api/v1/staff/capability-grants/${parent.json().id}/revoke`,
        headers: commandHeaders(operator.token),
      });
      expect(revoke.statusCode, revoke.body).toBe(200);
    }
  } finally {
    readExpiryHolder.release();
  }

  for (const expiringAuthority of ['ASSIGNMENT', 'GLOBAL'] as const) {
    const proposed = await app.inject({
      method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals`,
      headers: createHeaders(scenario.token, scenario.caseVersion), payload: { resourceId, resourceVersion },
    });
    expect(proposed.statusCode, proposed.body).toBe(201);
    const expiringReferralId = proposed.json().id as string;
    const accepted = await app.inject({
      method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${expiringReferralId}/accept`,
      headers: { ...commandHeaders(scenario.token), 'if-match': '"referral-v1"' }, payload: {},
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    const occurrence = await seedReferralOccurrence(migrator, {
      ...scope, referralId: expiringReferralId, processing: { kind: 'NOT_REQUIRED' },
      kind: 'CONTACT', outcome: 'UNKNOWN',
    });
    const deadline = new Date(Date.now() + 1500);
    const parent = await grant({
      ...authority, scope: 'GLOBAL', validUntil: expiringAuthority === 'GLOBAL' ? deadline.toISOString() : null,
    });
    expect(parent.statusCode, parent.body).toBe(200);
    const assignment = await grant({
      ...authority, scope: 'CASE', caseId: scenario.caseId, familyId: scenario.familyId,
      parentGrantId: parent.json().id, validUntil: expiringAuthority === 'ASSIGNMENT' ? deadline.toISOString() : null,
    });
    expect(assignment.statusCode, assignment.body).toBe(200);

    // Let a real commit finish while C3 is current, then pause return to the
    // service until the actual database clock has crossed the grant expiry.
    const runtimePool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    let committedAt: Date | undefined;
    const delayedPool = new Proxy(runtimePool, {
      get(pool, property) {
        if (property !== 'connect') return Reflect.get(pool, property);
        return async () => {
          const client = await pool.connect();
          return new Proxy(client, {
            get(connection, clientProperty) {
              if (clientProperty !== 'query') return Reflect.get(connection, clientProperty);
              return async (...args: unknown[]) => {
                const result = await Reflect.apply(connection.query, connection, args);
                if (args[0] === 'COMMIT') {
                  const { rows: [clock] } = await adminPool.query<{ now: Date }>('SELECT clock_timestamp() AS now');
                  committedAt = clock!.now;
                  await adminPool.query('SELECT pg_sleep_until($1::timestamptz)', [deadline.toISOString()]);
                }
                return result;
              };
            },
          });
        };
      },
    });
    try {
      await expect(recordStaffReferralDecision(delayedPool, {
        actor: { accountId: staff.accountId, personId: staff.personId, sessionEpoch: staffSession.epoch,
          expiresAt: staffSession.exp * 1000 },
        caseId: scenario.caseId, referralId: expiringReferralId, expectedVersion: 2,
        idempotencyKey: randomUUID(), command: 'RECORD_CONTACTED', reference: occurrence.reference,
      }, { evidenceSource: referralTestEvidenceSource })).rejects.toMatchObject({ code: 'CASE_NOT_FOUND' });
      expect(committedAt).toBeInstanceOf(Date);
      expect(committedAt!.getTime()).toBeLessThan(deadline.getTime());
      const { rows } = await adminPool.query('SELECT status, version FROM referrals WHERE id = $1', [expiringReferralId]);
      expect(rows).toEqual([{ status: 'CONTACTED', version: 3 }]);
    } finally {
      await runtimePool.end();
      const revoke = await app.inject({
        method: 'POST', url: `/api/v1/staff/capability-grants/${parent.json().id}/revoke`,
        headers: commandHeaders(operator.token),
      });
      expect(revoke.statusCode, revoke.body).toBe(200);
    }
  }

}, 30000);

function createHeaders(
  token: string,
  caseVersion: number,
  key = `s35-create-${randomUUID()}`
) {
  return {
    ...commandHeaders(token, key),
    'if-match': `"case-v${caseVersion}"`,
  };
}

async function waitForDatabaseBlock(blockerPid: number, blockedPid?: number) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const { rows: [state] } = await adminPool.query<{ waiting: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database()
            AND ($2::integer IS NULL OR pid = $2)
            AND $1::integer = ANY(pg_blocking_pids(pid))
       ) AS waiting`, [blockerPid, blockedPid ?? null],
    );
    if (state?.waiting) return;
    await new Promise((resume) => setTimeout(resume, 10));
  }
  throw new Error(`PostgreSQL did not observe blocking by backend ${blockerPid}`);
}

async function waitForBlockedBackend(blockerPid: number): Promise<number> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const { rows: [row] } = await adminPool.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity
        WHERE datname = current_database() AND $1::integer = ANY(pg_blocking_pids(pid))
        LIMIT 1`, [blockerPid],
    );
    if (row) return row.pid;
    await new Promise((resume) => setTimeout(resume, 10));
  }
  throw new Error(`PostgreSQL did not observe a backend blocked by ${blockerPid}`);
}

async function recordBeforeEvidenceRevocation<T>(
  referralId: string,
  record: () => PromiseLike<T>,
  permissionId: string,
  revokeStaffAuthority: () => PromiseLike<{ statusCode: number; body: string }>,
): Promise<T> {
  const holder = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  const revoker = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  const lockKey = -85350001;
  await holder.connect();
  await revoker.connect();
  try {
    await adminPool.query(`CREATE FUNCTION public.pause_referral_test_transition() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.event_type = 'REFERRAL_UNREACHABLE'
           AND NEW.metadata->>'referralId' = TG_ARGV[0] THEN
          PERFORM pg_advisory_xact_lock(TG_ARGV[1]::bigint);
        END IF;
        RETURN NEW;
      END $$`);
    await adminPool.query(`CREATE TRIGGER pause_referral_test_transition BEFORE INSERT ON case_events
      FOR EACH ROW EXECUTE FUNCTION public.pause_referral_test_transition('${referralId}', '${lockKey}')`);
    const { rows: [holderBackend] } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const { rows: [revokerBackend] } = await revoker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock($1)', [lockKey]);
    const operation = Promise.resolve(record());
    let revoke: Promise<unknown> | undefined;
    let staffAuthorityRevocation: Promise<{ statusCode: number; body: string }> | undefined;
    try {
      await waitForDatabaseBlock(holderBackend!.pid);
      const { rows: [operationBackend] } = await adminPool.query<{ pid: number }>(
        'SELECT pid FROM pg_stat_activity WHERE $1::integer = ANY(pg_blocking_pids(pid))',
        [holderBackend!.pid],
      );
      revoke = revoker.query(
        'UPDATE referral_fixture.occurrence_permissions SET use_revoked_at = clock_timestamp() WHERE id = $1',
        [permissionId],
      );
      await waitForDatabaseBlock(operationBackend!.pid, revokerBackend!.pid);
      staffAuthorityRevocation = Promise.resolve(revokeStaffAuthority());
      const deadline = Date.now() + 3000;
      for (;;) {
        const { rows: [state] } = await adminPool.query<{ waiting: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database()
                AND usename = 'xiaoshuyin_app'
                AND pid <> $2
                AND $1::integer = ANY(pg_blocking_pids(pid))
           ) AS waiting`, [operationBackend!.pid, revokerBackend!.pid],
        );
        if (state?.waiting) break;
        if (Date.now() >= deadline) throw new Error('C3 revocation did not wait for the Referral transition');
        await new Promise((resume) => setTimeout(resume, 10));
      }
      await holder.query('COMMIT');
      return await operation;
    } finally {
      await holder.query('ROLLBACK');
      await Promise.all([operation, revoke]);
      if (staffAuthorityRevocation) {
        const response = await staffAuthorityRevocation;
        expect(response.statusCode, response.body).toBe(200);
      }
    }
  } finally {
    await holder.end();
    await revoker.end();
    await adminPool.query('DROP TRIGGER IF EXISTS pause_referral_test_transition ON case_events');
    await adminPool.query('DROP FUNCTION IF EXISTS public.pause_referral_test_transition()');
  }
}

async function pauseAfterResourceApproval() {
  const pinned = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  const pausedApp = await buildApp({
    referral: {
      resourceSource: (tx) => ({
        resolve: async (input) => {
          const result = await referralTestResourceSource(tx).resolve(input);
          if (result.status !== 'VERIFIED') throw new Error('Expected approved test resource at the barrier');
          const { rows: [operation] } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          pinned.resolve(operation!.pid);
          await release.promise;
          return result;
        },
      }),
    },
  });
  return { pausedApp, pinned, release };
}

function referralHeaders(
  token: string,
  version: number,
  key = `s35-ref-${randomUUID()}`
) {
  return {
    ...commandHeaders(token, key),
    'if-match': `"referral-v${version}"`,
  };
}

function resourceBody(key: string) {
  const resource = referralFixtureResource(key);
  return {
    resourceId: resource.resourceId,
    resourceVersion: resource.resourceVersion,
  };
}

async function createReferral(
  scenario: Scenario,
  key = 'approved-current',
  headers = createHeaders(scenario.token, scenario.caseVersion)
) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/cases/${scenario.caseId}/referrals`,
    headers,
    payload: resourceBody(key),
  });
}

function statusCounts(caseId: string) {
  return adminPool.query<{
    referrals: string;
    events: string;
    audits: string;
    idempotency: string;
  }>(
    `SELECT
       (SELECT count(*) FROM referrals WHERE case_id = $1) AS referrals,
       (SELECT count(*) FROM case_events
         WHERE case_id = $1 AND event_type LIKE 'REFERRAL_%') AS events,
       (SELECT count(*) FROM business_audit_events
         WHERE resource_type = 'REFERRAL') AS audits,
       (SELECT count(*) FROM idempotency_keys
         WHERE command_type LIKE 'REFERRAL_%') AS idempotency`,
    [caseId]
  );
}

it('offers only independently disclosed actual attempts and records the selected one using the original command', async () => {
  const scenario = await newScenario();
  const other = await newScenario();
  const staff = await loginWithLabel(app, '035-selection-staff-'+randomUUID());
  const operator = await loginWithLabel(app, '035-selection-operator-'+randomUUID());
  await adminPool.query(`INSERT INTO staff_assignments
    (account_id,person_id,capability,scope_type,granted_by_account_id,valid_from)
    VALUES ($1,$2,'SERVICE_CONTROL','GLOBAL',$1,clock_timestamp())`, [operator.accountId,operator.personId]);
  const grant = (data: object) => app.inject({method:'POST',url:'/api/v1/staff/capability-grants',
    headers:commandHeaders(operator.token),payload:{accountId:staff.accountId,personId:staff.personId,
      capability:'EXCEPTION_SUPPORT',validFrom:new Date(Date.now()-60000).toISOString(),validUntil:null,...data}});
  const global = await grant({scope:'GLOBAL'});
  expect(global.statusCode,global.body).toBe(200);
  const assigned = await grant({scope:'CASE',caseId:scenario.caseId,familyId:scenario.familyId,parentGrantId:global.json().id});
  expect(assigned.statusCode,assigned.body).toBe(200);
  if (!(await adminPool.query("SELECT 1 FROM compliance_feature_policies WHERE feature_code='REFERRAL_STAFF_EVIDENCE'")).rowCount) {
    await publishReferralOfferPolicy(migrator,{featureCode:'REFERRAL_STAFF_EVIDENCE'});
  }
  await adminPool.query(`INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source)
    VALUES ($1,'ADULT',false,'SELF_STATEMENT') ON CONFLICT(person_id) DO UPDATE SET age_band='ADULT',minor_mode=false`,[staff.personId]);
  let reads=0;
  const reviewedScopes: {caseId:string;familyId:string;referralId:string}[]=[];
  let evidenceReads=0;
  let fault: 'none'|'wrong-assignment'|'wrong-version'|'wrong-actor'|'wrong-resource'|'expired'|'expired-list'|'expires-in-flight'|'err'='none';
  const selectionDeps: ReferralServiceDeps = {
    evidenceSource:tx=>{
      const evidence=referralTestEvidenceSource(tx);
      return {...evidence, async resolve(request) { evidenceReads++; return evidence.resolve(request); }};
    },
    contactSelectionSource:tx=>{
      const rows=referralTestSelectionSource(tx);
      return {
        async list(scope){
          reads++;
          reviewedScopes.push({caseId:scope.caseId,familyId:scope.familyId,referralId:scope.referralId});
          if(fault==='err') throw new Error('synthetic fixture unavailable');
          const result=await rows.list(scope);
          if(result.status==='VERIFIED' && fault==='expired-list') return {...result,validUntil:new Date(0)};
          if(result.status==='VERIFIED' && fault==='wrong-assignment') return {...result,scope:{...scope,assignmentId:randomUUID()}};
          if(result.status==='VERIFIED' && fault==='wrong-resource') return {...result,scope:{...scope,resourceVersion:scope.resourceVersion+1}};
          if(result.status==='VERIFIED' && fault==='wrong-actor') return {...result,scope:{...scope,actorAccountId:randomUUID()}};
          if(result.status==='VERIFIED' && fault==='wrong-version') return {...result,references:result.references.map(r=>({...r,recordVersion:'2'}))};
          return result;
        },
        async display(scope,reference) {
          const result=await rows.display(scope,reference);
          if (result.status === 'VERIFIED' && fault === 'expires-in-flight') {
            const { rows: [clock] } = await tx.query<{ deadline: Date }>(
              "SELECT clock_timestamp()+interval '20 milliseconds' AS deadline");
            await tx.query('SELECT pg_sleep(0.05)');
            return {...result,validUntil:clock!.deadline};
          }
          return result.status==='VERIFIED' && fault==='expired' ? {...result,validUntil:new Date(0)} : result;
        },
      };
    },
  };
  const preview=await buildApp({referral:selectionDeps});
  try {
    const origin=await preview.listen({host:'127.0.0.1',port:0});
    const get=(caseId=scenario.caseId,token=staff.token,query='?view=CONTACT_SELECTION')=>
      fetch(`${origin}/api/v1/staff/cases/${caseId}/referrals${query}`,{headers:auth(token)});
    const created=[];
    for (const [key,label] of [['approved-current','服务甲'],['approved-current-alternative','服务乙']] as const) {
      const createdRequest=await createReferral(scenario,key);
      expect(createdRequest.statusCode,createdRequest.body).toBe(201);
      const referralId=String(createdRequest.json().id);
      const accepted=await app.inject({method:'POST',url:`/api/v1/cases/${scenario.caseId}/referrals/${referralId}/accept`,
        headers:referralHeaders(scenario.token,1),payload:{}});
      expect(accepted.statusCode,accepted.body).toBe(200);
      const {resourceId,resourceVersion}=referralFixtureResource(key);
      created.push({referralId,resourceId,resourceVersion,label});
    }
    const [first,second]=[created[0]!,created[1]!];
    // A real PROPOSED record in this same Case must not reach the selection
    // evidence source. Another Case contains a real ACCEPTED record too.
    const proposedRequest=await createReferral(scenario,'approved-for-c2-hold-withdrawal');
    expect(proposedRequest.statusCode,proposedRequest.body).toBe(201);
    const proposedId=String(proposedRequest.json().id);
    expect(proposedRequest.json()).toMatchObject({status:'PROPOSED',version:1});
    const otherRequest=await createReferral(other);
    expect(otherRequest.statusCode,otherRequest.body).toBe(201);
    const otherId=String(otherRequest.json().id);
    const otherAccepted=await app.inject({method:'POST',url:`/api/v1/cases/${other.caseId}/referrals/${otherId}/accept`,
      headers:referralHeaders(other.token,1),payload:{}});
    expect(otherAccepted.statusCode,otherAccepted.body).toBe(200);

    const stat=async()=>(await statusCounts(scenario.caseId)).rows;
    const states=async()=>(await adminPool.query(
      'SELECT id,case_id,family_id,status,version,updated_at FROM referrals WHERE case_id=ANY($1::uuid[]) ORDER BY id',
      [[scenario.caseId,other.caseId]]
    )).rows;
    const initial=await stat();
    const initialStates=await states();
    expect(initialStates).toHaveLength(4);
    expect(initialStates).toEqual(expect.arrayContaining([
      expect.objectContaining({id:proposedId,status:'PROPOSED',version:1}),
      expect.objectContaining({id:otherId,status:'ACCEPTED',version:2}),
    ]));
    expect((await get(other.caseId)).status).toBe(404);
    expect((await get(scenario.caseId,scenario.token)).status).toBe(404);
    const summary=await get(scenario.caseId,staff.token,'');
    expect(summary.status).toBe(200);
    const summaryBody=await summary.json() as {items:object[]};
    expect(summaryBody.items.map(i=>Object.keys(i).sort())).toEqual(Array(2).fill(['recordedAt','referralId','status','version']));
    expect(reads).toBe(0);
    expect(await(await get()).json()).toEqual({caseId:scenario.caseId,items:[]});
    expect((await get(scenario.caseId,staff.token,'?view=FORGED')).status).toBe(422);
    const seed=async (r:typeof first,kind:'CONTACT'|'SEND_ONLY',recorder=staff.accountId)=>{
      const e=await seedReferralOccurrence(migrator,{caseId:scenario.caseId,familyId:scenario.familyId,
        referralId:r.referralId,resourceId:r.resourceId,resourceVersion:r.resourceVersion,recordedBy:recorder,
        processing:{kind:'NOT_REQUIRED'},kind,outcome:'UNKNOWN'});
      await migrator.query(`INSERT INTO referral_fixture.staff_display_releases
        (occurrence_id,actor_account_id,actor_person_id,assignment_id,case_id,family_id,referral_id,resource_id,resource_version,service_label,description)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [e.reference.recordId,staff.accountId,staff.personId,assigned.json().id,scenario.caseId,scenario.familyId,r.referralId,r.resourceId,r.resourceVersion,r.label,'已核实的联系尝试']);
      return e;
    };
    await seed(first,'SEND_ONLY');
    await seed(first,'CONTACT',operator.accountId);
    expect(await(await get()).json()).toEqual({caseId:scenario.caseId,items:[]});
    const a=await seed(first,'CONTACT'), b=await seed(second,'CONTACT');
    const scopeStart=reviewedScopes.length;
    const selected=await get();
    expect(reviewedScopes.slice(scopeStart)).toStrictEqual([first,second].map(r=>({
      caseId:scenario.caseId,familyId:scenario.familyId,referralId:r.referralId,
    })));
    expect(selected.status).toBe(200);
    expect(selected.headers.get('cache-control')).toBe('no-store');
    const body=await selected.json() as {caseId:string;items:{referralId:string;serviceLabel:string;version:number;contactEvents:{evidenceRef:typeof a.reference;occurredAt:string;description:string}[]}[]};
    expect(body.caseId).toBe(scenario.caseId);
    expect(body.items).toHaveLength(2);
    for(const [i,r,e] of [[0,first,a],[1,second,b]] as const) {
      const expected=(await migrator.query<{occurred_at:Date}>('SELECT occurred_at FROM referral_fixture.occurrences WHERE id=$1',[e.reference.recordId])).rows[0]!;
      expect(body.items[i]).toEqual({referralId:r.referralId,status:'ACCEPTED',version:2,serviceLabel:r.label,
        contactEvents:[{occurredAt:expected.occurred_at.toISOString(),description:'已核实的联系尝试',evidenceRef:e.reference}]});
    }
    for(const bad of ['wrong-assignment','wrong-resource','wrong-actor','wrong-version','expired','expires-in-flight','err'] as const) {
      fault=bad;
      const resp=await get(); expect(resp.status,bad).toBe(503);
      expect(await resp.json()).toMatchObject({code:'DEPENDENCY_UNAVAILABLE'});
    }
    fault='expired-list';
    const readsBeforeExpiry=evidenceReads;
    expect((await get()).status).toBe(503);
    expect(evidenceReads).toBe(readsBeforeExpiry);
    fault='none';
    expect(await stat()).toEqual(initial);
    expect(await states()).toStrictEqual(initialStates);
    const submit=async (row:typeof body.items[number], key:string,version=row.version)=>{
      const res=await fetch(`${origin}/api/v1/staff/cases/${scenario.caseId}/referrals/${row.referralId}/contacted`,{
        method:'POST', headers:{...auth(staff.token),'content-type':'application/json',
          'if-match':`"referral-v${version}"`,'idempotency-key':key},
        body:JSON.stringify({evidenceRef:row.contactEvents[0]!.evidenceRef})});
      const data=await res.text();
      return {statusCode:res.status,body:data,json:()=>JSON.parse(data)};
    };
    const key=randomUUID();
    const firstResult=await submit(body.items[1]!,key);
    expect(firstResult.statusCode,firstResult.body).toBe(200);
    expect(firstResult.json()).toMatchObject({id:second.referralId,status:'CONTACTED',version:3});
    const afterWrite=await stat();
    expect((await submit(body.items[1]!,key)).json()).toEqual(firstResult.json());
    expect((await submit(body.items[1]!,randomUUID())).statusCode).toBe(409);
    await migrator.query('UPDATE referral_fixture.occurrence_permissions SET use_revoked_at=clock_timestamp() WHERE id=$1',[a.permissionId]);
    expect(await(await get()).json()).toEqual({caseId:scenario.caseId,items:[]});
    expect((await submit(body.items[0]!,randomUUID())).statusCode).toBe(422);
    const revoke=await app.inject({method:'POST',url:`/api/v1/staff/capability-grants/${assigned.json().id}/revoke`,headers:commandHeaders(operator.token)});
    expect(revoke.statusCode,revoke.body).toBe(200);
    const beforeDenied=reads;
    expect((await get()).status).toBe(404);
    expect((await submit(body.items[0]!,randomUUID())).statusCode).toBe(404);
    expect(reads).toBe(beforeDenied);
    expect(await stat()).toEqual(afterWrite);
    const finalStates=await states();
    for(const id of [proposedId,otherId]) {
      expect(finalStates.find(r=>r.id===id)).toStrictEqual(initialStates.find(r=>r.id===id));
    }
  } finally { await preview.close(); }
}, 30000);

it('exposes only authorized complete outcome publications and reuses both original Staff commands over TCP', async()=>{
  await installOutcomeFixture(migrator);
  const scenario=await newScenario(), other=await newScenario();
  const staff=await loginWithLabel(app,'outcome-staff-'+randomUUID()), operator=await loginWithLabel(app,'outcome-control-'+randomUUID());
  await adminPool.query("INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id,valid_from) VALUES ($1,$2,'SERVICE_CONTROL','GLOBAL',$1,clock_timestamp())",[operator.accountId,operator.personId]);
  const grant=(params:object)=>app.inject({method:'POST',url:'/api/v1/staff/capability-grants',headers:commandHeaders(operator.token),
    payload:{accountId:staff.accountId,personId:staff.personId,capability:'EXCEPTION_SUPPORT',validFrom:new Date(Date.now()-60000).toISOString(),validUntil:null,...params}});
  const parent=await grant({scope:'GLOBAL'});expect(parent.statusCode).toBe(200);
  const assigned=await grant({scope:'CASE',caseId:scenario.caseId,familyId:scenario.familyId,parentGrantId:parent.json().id});expect(assigned.statusCode).toBe(200);
  if(!(await adminPool.query("SELECT 1 FROM compliance_feature_policies WHERE feature_code='REFERRAL_STAFF_EVIDENCE'")).rowCount)
    await publishReferralOfferPolicy(migrator,{featureCode:'REFERRAL_STAFF_EVIDENCE'});
  await adminPool.query("INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source) VALUES ($1,'ADULT',false,'SELF_STATEMENT') ON CONFLICT(person_id) DO UPDATE SET age_band='ADULT',minor_mode=false",[staff.personId]);
  const scope={caseId:scenario.caseId,familyId:scenario.familyId,assignmentId:assigned.json().id,actorAccountId:staff.accountId,actorPersonId:staff.personId};
  const args=[scenario.caseId,scenario.familyId,assigned.json().id,staff.accountId,staff.personId];
  const names=['outcome_selection','outcome_evidence','outcome_display'] as const;
  const counts={prepare:0,list:0,occ:0,display:0};let fault='none';let cancelled=false;let lateQueryDenied=false;
  let slowStarted:()=>void=()=>undefined, finishLate:()=>void=()=>undefined, onLock:()=>void=()=>undefined, hold:Promise<void>|undefined;
  const preview=await buildApp({referral:{
    evidenceSource:(tx)=>{const src=fixtureOutcomeEvidence(tx);return {...src,
      async resolve(req){counts.occ++;return src.resolve(req);}};},
    outcomeSelectionSource:(tx)=>{const src=fixtureOutcomeSelection(tx);return {
      async prepareCase(s,signal){
        counts.prepare++;const proof=await src.prepareCase(s,signal);
        if(hold){onLock();await hold;}
        if(fault==='late'){
          slowStarted();signal.addEventListener('abort',()=>{cancelled=true;},{once:true});
          await new Promise<void>(resolve=>{finishLate=resolve;});
          try{await tx.query('SELECT 1');}catch{lateQueryDenied=true;}
        }
        if(proof.status==='VERIFIED' && fault==='deadline'){
          const {rows:[time]}=await tx.query("SELECT clock_timestamp()+interval '15 milliseconds' AS until");
          await tx.query('SELECT pg_sleep(0.040)');
          return {...proof,validUntil:time!.until};
        }
        if(proof.status==='VERIFIED' && fault==='wrong')return {...proof,scope:{...s,assignmentId:randomUUID()}};
        return proof;
      },
      async list(...params){counts.list++;const got=await src.list(...params);return got;},
      async display(...params){counts.display++;return src.display(...params);}
    };}
  }});
  try {
    const origin=await preview.listen({host:'127.0.0.1',port:0});
    const url=(caseId=scenario.caseId)=>origin+'/api/v1/staff/cases/'+caseId+'/referrals';
    const read=(token=staff.token,caseId=scenario.caseId)=>fetch(url(caseId)+'?view=OUTCOME_SELECTION',{headers:auth(token)});
    const clear=async()=>{const r=await read();expect(r.status,await r.clone().text()).toBe(200);expect(r.headers.get('cache-control')).toBe('no-store');expect(await r.json()).toEqual({caseId:scenario.caseId,items:[]});};
    const missing=async()=>{const r=await read();expect(r.status,await r.clone().text()).toBe(503);expect(await r.json()).toMatchObject({code:'DEPENDENCY_UNAVAILABLE'});};
    const state=async()=>({counts:(await statusCounts(scenario.caseId)).rows,rows:(await adminPool.query('SELECT id,status,version,updated_at FROM referrals WHERE case_id=$1 ORDER BY id',[scenario.caseId])).rows});
    const initState=await state();
    expect((await fetch(url()+'?view=OUTCOME_SELECTION')).status).toBe(401);
    expect((await read(scenario.token)).status).toBe(404);expect((await read(staff.token,other.caseId)).status).toBe(404);
    expect((await fetch(url()+'?view=OUTCOME_SELECTION&result=anything',{headers:auth(staff.token)})).status).toBe(422);
    expect((await fetch(url()+'?view=OUTCOME_SELECTION',{method:'HEAD',headers:auth(staff.token)})).status).not.toBe(200);
    expect(counts.prepare).toBe(0);
    await missing(); // actual source objects present, no coverage rows
    const seed=async(n:typeof names[number])=>migrator.query('INSERT INTO referral_fixture.'+n+
      '(case_id,family_id,assignment_id,actor_account_id,actor_person_id,revision,connected,unreachable,publication) VALUES ($1,$2,$3,$4,$5,$6,true,true,$7)',[...args,'synthetic.rev1',n==='outcome_display'?'[]':'{}']);
    await seed(names[0]);await missing();await seed(names[1]);await seed(names[2]);await clear();
    const update=async(n:typeof names[number],set:string,p?:unknown)=>migrator.query('UPDATE referral_fixture.'+n+' SET '+set+' WHERE case_id=$1',p===undefined?[scenario.caseId]:[scenario.caseId,p]);
    for(const n of [names[0],names[1]]){
      await update(n,'unreachable=false');await missing();await update(n,'unreachable=true');await clear();
      await update(n,"valid_until=clock_timestamp()-interval '1 second'");await missing();await update(n,'valid_until=NULL');
    }
    await update(names[1],"revision='wrong'");await missing();await update(names[1],"revision='synthetic.rev1'");
    fault='wrong';await missing();fault='deadline';await missing();fault='none';
    expect((await fetch(url()+'?view=OUTCOME_SELECTION',{headers:auth(operator.token)})).status).toBe(404);
    const prior=counts.prepare;
    expect((await fetch(url(),{headers:auth(staff.token)})).status).toBe(200);
    expect((await fetch(url()+'?view=CONTACT_SELECTION',{headers:auth(staff.token)})).status).toBe(503);
    expect(counts.prepare).toBe(prior);
    expect(counts.list).toBe(0);expect(counts.occ).toBe(0);expect(counts.display).toBe(0);
    expect(await state()).toStrictEqual(initState);
    // A slow/noncooperative test adapter cannot retain a real application
    // transaction or later use its checkout, including the zero-row path.
    fault='late';const entered=new Promise<void>(r=>slowStarted=r);const waiting=read();await entered;
    expect((await waiting).status).toBe(503);expect(cancelled).toBe(true);
    await update(names[0],"revision='synthetic.rev1'");finishLate();await new Promise(r=>setTimeout(r,10));expect(lateQueryDenied).toBe(true);fault='none';await clear();

    const rows=[];for(const key of ['approved-current','approved-current-alternative']){
      const c=await createReferral(scenario,key);expect(c.statusCode,c.body).toBe(201);
      const referralId=c.json().id as string, {resourceId,resourceVersion}=referralFixtureResource(key);
      const a=await app.inject({method:'POST',url:'/api/v1/cases/'+scenario.caseId+'/referrals/'+referralId+'/accept',headers:referralHeaders(scenario.token,1),payload:{}});
      expect(a.statusCode,a.body).toBe(200);rows.push({...scope,referralId,referralVersion:3,resourceId,resourceVersion});
    }
    await clear();expect(counts.list).toBe(0);
    await update(names[1],'connected=false');await missing();await update(names[1],'connected=true');
    const record=async(row:typeof rows[number],action:string,payload:object,version:number,idempotencyKey=randomUUID())=>{
      const r=await fetch(url()+'/'+row.referralId+'/'+action,{method:'POST',headers:{...auth(staff.token),'content-type':'application/json',
        'idempotency-key':idempotencyKey,'if-match':'"referral-v'+version+'"'},body:JSON.stringify(payload)});
      return {status:r.status,body:await r.json()};};
    const occurrence=(row:typeof rows[number],kind:'HANDOFF'|'CONTACT',outcome:'CONNECTED'|'FAILED'|'UNKNOWN')=>
      seedReferralOccurrence(migrator,{...row,recordedBy:staff.accountId,processing:{kind:'NOT_REQUIRED'},kind,outcome});
    for(const row of rows){
      const attempted=await occurrence(row,'CONTACT','UNKNOWN');
      const r=await record(row,'contacted',{evidenceRef:attempted.reference},2);expect(r.status,JSON.stringify(r.body)).toBe(200);
    }
    const [r1,r2]=rows as [typeof rows[number],typeof rows[number]];
    const handoff=await occurrence(r1,'HANDOFF','CONNECTED'), first=await occurrence(r2,'CONTACT','FAILED');
    await new Promise(r=>setTimeout(r,1050)); // two genuinely distinct original occurrence times
    const last=await occurrence(r2,'CONTACT','FAILED');
    const choice1={kind:'CONNECTED',handoffEvidenceRef:handoff.reference}, choice2={kind:'UNREACHABLE',evidenceRefs:[first.reference,last.reference]};
    const manifest=Object.fromEntries([[r1.referralId,{scope:r1,choices:[choice1]}],[r2.referralId,{scope:r2,choices:[choice2]}]]);
    const display=[{scope:r1,choice:choice1,serviceLabel:'衔接窗口甲',description:'已核准的服务交接'},
      {scope:r2,choice:choice2,serviceLabel:'联系窗口乙',description:'已核准的未达事件组'}];
    await update(names[0],'publication=$2::jsonb',JSON.stringify(manifest));await update(names[2],'publication=$2::jsonb',JSON.stringify(display));
    const setManifest=(m:object)=>update(names[0],'publication=$2::jsonb',JSON.stringify(m));
    const setDisplay=(d:unknown[])=>update(names[2],'publication=$2::jsonb',JSON.stringify(d));
    // An absent member of a positively complete publication differs from a
    // present but internally malformed work item: it must not become zero choices.
    await setManifest({...manifest,[r1.referralId]:{scope:r1}});await missing();
    const stale={...manifest,[r1.referralId]:{scope:{...r1,resourceVersion:r1.resourceVersion+1},choices:[choice1]}};
    await setManifest(stale);await missing();
    const forB=(choices:unknown[])=>({...manifest,[r2.referralId]:{scope:r2,choices}});
    await setManifest(forB([{...choice2,evidenceRefs:[first.reference,first.reference]}]));await missing();
    await setManifest(forB([choice1,choice2]));await missing();
    // Each candidate also needs an independently approved release for its
    // exact ordered group. Neither trimming nor reversing preserves approval.
    await setManifest(forB([{...choice2,evidenceRefs:[first.reference]}]));await missing();
    await setManifest(forB([{...choice2,evidenceRefs:[last.reference,first.reference]}]));await missing();
    // A single *affirmatively approved* failure is lawful; do not invent a quota.
    const single={...choice2,evidenceRefs:[first.reference]};
    await setManifest(forB([single]));await setDisplay([display[0],{...display[1],choice:single}]);
    const one=await read();expect(one.status,await one.clone().text()).toBe(200);
    expect((await one.json()).items.find((i:{referralId:string})=>i.referralId===r2.referralId).outcomes[0].attempts).toHaveLength(1);
    // The original independent occurrence source, not the display publication,
    // decides if it was actually a HANDOFF. A mere contact is not one.
    const notHandoff=await seedReferralOccurrence(migrator,{...r1,recordedBy:staff.accountId,processing:{kind:'NOT_REQUIRED'},
      kind:'CONTACT',outcome:'CONNECTED',allowedUses:['RECORD_CONNECTED']});
    const wrongOutcome={kind:'CONNECTED',handoffEvidenceRef:notHandoff.reference};
    await setManifest({...manifest,[r1.referralId]:{scope:r1,choices:[wrongOutcome]}});
    await setDisplay([{...display[0],choice:wrongOutcome},display[1]]);await missing();
    // Same presentation down to seconds cannot distinguish two distinct facts.
    const copy=await occurrence(r1,'HANDOFF','CONNECTED');
    await migrator.query('UPDATE referral_fixture.occurrences SET occurred_at=(SELECT occurred_at FROM referral_fixture.occurrences WHERE id=$1) WHERE id=$2',[handoff.reference.recordId,copy.reference.recordId]);
    const identicalDisplay={kind:'CONNECTED',handoffEvidenceRef:copy.reference};
    await setManifest({...manifest,[r1.referralId]:{scope:r1,choices:[choice1,identicalDisplay]}});
    await setDisplay([...display,{...display[0],choice:identicalDisplay}]);await missing();
    await setManifest(manifest);await setDisplay(display);
    const otherStaff=await loginWithLabel(app,'outcome-other-'+randomUUID());
    const grantOther=(part:object)=>grant({accountId:otherStaff.accountId,personId:otherStaff.personId,...part});
    const otherGlobal=await grantOther({scope:'GLOBAL'});expect(otherGlobal.statusCode).toBe(200);
    expect((await read(otherStaff.token)).status).toBe(404);
    expect((await grantOther({scope:'CASE',caseId:scenario.caseId,familyId:scenario.familyId,parentGrantId:otherGlobal.json().id})).statusCode).toBe(200);
    await adminPool.query("INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source) VALUES ($1,'ADULT',false,'SELF_STATEMENT') ON CONFLICT(person_id) DO UPDATE SET age_band='ADULT',minor_mode=false",[otherStaff.personId]);
    const unrelated=await read(otherStaff.token);expect(unrelated.status).toBe(503);expect(await unrelated.json()).toMatchObject({code:'DEPENDENCY_UNAVAILABLE'});

    const before=await state();
    expect(before.rows).toHaveLength(2);expect(before.rows.every(r=>r.status==='CONTACTED'&&r.version===3)).toBe(true);
    await migrator.query('UPDATE referral_fixture.occurrence_permissions SET use_revoked_at=clock_timestamp() WHERE id=$1',[last.permissionId]);
    const beforeProtected=counts.occ, beforeDisplay=counts.display;await missing();expect(counts.occ).toBe(beforeProtected);expect(counts.display).toBe(beforeDisplay);
    await migrator.query('UPDATE referral_fixture.occurrence_permissions SET use_revoked_at=NULL WHERE id=$1',[last.permissionId]);
    await update(names[2],'publication=$2::jsonb',JSON.stringify(display.slice(0,1)));await missing();
    await update(names[2],'publication=$2::jsonb',JSON.stringify(display));
    const ordered=await read();expect(ordered.status,await ordered.clone().text()).toBe(200);
    const body=await ordered.json();
    expect(body.items).toHaveLength(2);expect(body.items.map((i:{status:string})=>i.status)).toEqual(['CONTACTED','CONTACTED']);
    const a=body.items.find((i:{referralId:string})=>i.referralId===r1.referralId).outcomes[0],
      b=body.items.find((i:{referralId:string})=>i.referralId===r2.referralId).outcomes[0];
    expect(a).toEqual({kind:'CONNECTED',description:display[0]!.description,occurredAt:expect.any(String),handoffEvidenceRef:handoff.reference});
    expect(b).toEqual({kind:'UNREACHABLE',description:display[1]!.description,attempts:[
      {occurredAt:expect.any(String),evidenceRef:first.reference},{occurredAt:expect.any(String),evidenceRef:last.reference}]});
    const originalTimes=(await migrator.query('SELECT id,occurred_at FROM referral_fixture.occurrences WHERE id=ANY($1::uuid[])',[[handoff.reference.recordId,first.reference.recordId,last.reference.recordId]])).rows;
    const actualTime=(id:string)=>originalTimes.find(x=>x.id===id).occurred_at.toISOString();
    expect(a.occurredAt).toBe(actualTime(handoff.reference.recordId));expect(b.attempts.map((x:{occurredAt:string})=>x.occurredAt)).toEqual([actualTime(first.reference.recordId),actualTime(last.reference.recordId)]);
    expect(await state()).toStrictEqual(before);
    // Actual publication withdrawal serializes with a live authorized read.
    let go!:()=>void;hold=new Promise<void>(r=>go=r);const started=new Promise<void>(r=>onLock=r);const reading=read();await started;
    let changed=false;const withdrawal=update(names[0],'connected=false').then(()=>{changed=true;});
    await new Promise(r=>setTimeout(r,40));expect(changed).toBe(false);go();hold=undefined;
    expect((await reading).status).toBe(200);await withdrawal;await missing();await update(names[0],'connected=true');
    const ck=randomUUID(),uk=randomUUID();
    const c=await record(r1,'connected',{handoffEvidenceRef:a.handoffEvidenceRef},3,ck);
    expect(c.status,JSON.stringify(c.body)).toBe(200);expect(c.body).toMatchObject({id:r1.referralId,status:'CONNECTED',version:4});
    const u=await record(r2,'unreachable',{evidenceRefs:b.attempts.map((x:{evidenceRef:object})=>x.evidenceRef)},3,uk);
    expect(u.status,JSON.stringify(u.body)).toBe(200);expect(u.body).toMatchObject({id:r2.referralId,status:'UNREACHABLE',version:4});
    await clear();const after=await state();
    expect(after.rows.find(r=>r.id===r1.referralId)).toMatchObject({status:'CONNECTED',version:4});
    expect(after.rows.find(r=>r.id===r2.referralId)).toMatchObject({status:'UNREACHABLE',version:4});
    for(const key of ['events','audits','idempotency'] as const)expect(Number(after.counts[0]![key])-Number(before.counts[0]![key])).toBe(2);
    expect((await record(r1,'connected',{handoffEvidenceRef:a.handoffEvidenceRef},3,ck)).body).toStrictEqual(c.body);
    expect((await record(r2,'unreachable',{evidenceRefs:[first.reference,last.reference]},3,uk)).body).toStrictEqual(u.body);
    const n=counts.prepare;expect((await app.inject({method:'POST',url:'/api/v1/staff/capability-grants/'+parent.json().id+'/revoke',headers:commandHeaders(operator.token)})).statusCode).toBe(200);
    expect((await read()).status).toBe(404);expect(counts.prepare).toBe(n);expect(await state()).toStrictEqual(after);
  }finally{await preview.close();}
},40000);

describe('Slice 35 Group I user Referral HTTP', () => {
  it('creates, reads, accepts and declines with truthful receipts and ETags', async () => {
    const scenario = await newScenario();
    const created = await createReferral(scenario);
    expect(created.statusCode, created.body).toBe(201);
    expect(created.headers['etag']).toBe('"referral-v1"');
    expect(created.headers['cache-control']).toBe('no-store');
    const receipt = created.json() as {
      id: string;
      caseId: string;
      status: string;
      version: number;
      recordedAt: string;
    };
    expect(receipt).toMatchObject({
      caseId: scenario.caseId,
      status: 'PROPOSED',
      version: 1,
    });
    expect(receipt.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number.isNaN(Date.parse(receipt.recordedAt))).toBe(false);

    const before = (await statusCounts(scenario.caseId)).rows[0];
    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${scenario.caseId}/referrals`,
      headers: auth(scenario.token),
    });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.headers['cache-control']).toBe('no-store');
    const listed = list.json() as {
      resultKind: string;
      items: Array<Record<string, unknown>>;
    };
    expect(listed.resultKind).toBe('COMPLETE');
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      id: receipt.id,
      status: 'PROPOSED',
      version: 1,
      resource: {
        resourceId: referralFixtureResource('approved-current').resourceId,
        resourceVersion: 1,
        availability: 'CURRENT',
        displayName: 'Technical Test Support A',
        contactPath: 'test-channel:referral-a',
      },
    });
    const after = (await statusCounts(scenario.caseId)).rows[0];
    expect(after).toEqual(before);

    const accepted = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${receipt.id}/accept`,
      headers: referralHeaders(scenario.token, 1),
      payload: {},
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.headers['etag']).toBe('"referral-v2"');
    expect(accepted.json()).toMatchObject({ status: 'ACCEPTED', version: 2 });

    const declined = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${receipt.id}/decline`,
      headers: referralHeaders(scenario.token, 2),
      payload: {},
    });
    expect(declined.statusCode, declined.body).toBe(200);
    expect(declined.headers['etag']).toBe('"referral-v3"');
    expect(declined.json()).toMatchObject({ status: 'DECLINED', version: 3 });

    const caseRow = await adminPool.query<{ version: number; status: string }>(
      'SELECT version, status FROM cases WHERE id = $1',
      [scenario.caseId]
    );
    expect(caseRow.rows[0]).toEqual({
      version: scenario.caseVersion,
      status: 'OPEN',
    });
  });

  it('replays an identical request and rejects a same-key different payload', async () => {
    const scenario = await newScenario();
    const key = `s35-replay-${randomUUID()}`;
    const headers = createHeaders(scenario.token, scenario.caseVersion, key);
    const first = await createReferral(scenario, 'approved-current', headers);
    expect(first.statusCode, first.body).toBe(201);
    const second = await createReferral(scenario, 'approved-current', headers);
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json()).toEqual(first.json());
    expect(second.headers['etag']).toBe('"referral-v1"');

    const mismatch = await createReferral(scenario, 'approved-current-alternative', headers);
    expect(mismatch.statusCode, mismatch.body).toBe(409);
    expect(mismatch.json()).toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });

    const rows = await adminPool.query<{ count: string }>(
      `SELECT count(*) FROM referrals WHERE case_id = $1`,
      [scenario.caseId]
    );
    expect(rows.rows[0]?.count).toBe('1');
  });

  it('replays the original CREATE receipt after an actual Case version advance', async () => {
    const scenario = await newScenario();
    const headers = createHeaders(scenario.token, scenario.caseVersion);
    const first = await createReferral(scenario, 'approved-current', headers);
    expect(first.statusCode, first.body).toBe(201);

    const other = await createCase(app, scenario.token, 'switch-target');
    expect(other.statusCode, other.body).toBe(201);
    const switched = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${other.json().id}/switch-primary`,
      headers: commandHeaders(scenario.token),
      payload: {
        reason: 'Group I replay verification',
        expectedPrimaryCaseId: scenario.caseId,
        expectedPrimaryVersion: scenario.caseVersion,
      },
    });
    expect(switched.statusCode, switched.body).toBe(200);
    const version = await adminPool.query('SELECT version FROM cases WHERE id = $1', [scenario.caseId]);
    expect(version.rows[0]?.version).toBeGreaterThan(scenario.caseVersion);

    const before = (await statusCounts(scenario.caseId)).rows[0];
    const replay = await createReferral(scenario, 'approved-current', headers);
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json()).toEqual(first.json());
    expect(replay.headers['etag']).toBe(first.headers['etag']);
    expect((await statusCounts(scenario.caseId)).rows[0]).toEqual(before);

    const newCommand = await createReferral(scenario);
    expect(newCommand.statusCode, newCommand.body).toBe(409);
    expect(newCommand.json().code).toBe('STALE_CASE_VERSION');
  });

  it('enforces case and referral expected versions', async () => {
    const scenario = await newScenario();
    const staleCase = await createReferral(
      scenario,
      'approved-current',
      createHeaders(scenario.token, scenario.caseVersion + 1)
    );
    expect(staleCase.statusCode, staleCase.body).toBe(409);
    expect(staleCase.json()).toMatchObject({ code: 'STALE_CASE_VERSION' });

    const created = await createReferral(scenario);
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json() as { id: string }).id;

    const staleReferral = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/accept`,
      headers: referralHeaders(scenario.token, 2),
      payload: {},
    });
    expect(staleReferral.statusCode, staleReferral.body).toBe(409);
    expect(staleReferral.json()).toMatchObject({
      code: 'REFERRAL_VERSION_CONFLICT',
    });

    const malformed = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/accept`,
      headers: { ...commandHeaders(scenario.token), 'if-match': 'referral-v2' },
      payload: {},
    });
    expect(malformed.statusCode, malformed.body).toBe(422);
  });

  it('rejects non-current, withdrawn and non-test-provenance resources', async () => {
    const scenario = await newScenario();
    for (const key of ['expired', 'withdrawn', 'approved-provenance', 'unverified-source', 'approved-current-v2']) {
      const res = await createReferral(scenario, key);
      expect(res.statusCode, `${key}: ${res.body}`).toBe(409);
      expect(res.json()).toMatchObject({ code: 'REFERRAL_RESOURCE_UNAVAILABLE' });
    }
    const unknownVersion = await createReferral(
      scenario,
      'approved-current',
      createHeaders(scenario.token, scenario.caseVersion)
    );
    expect(unknownVersion.statusCode).toBe(201);

    const wrongVersion = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals`,
      headers: createHeaders(scenario.token, scenario.caseVersion),
      payload: {
        resourceId: referralFixtureResource('approved-current').resourceId,
        resourceVersion: 9,
      },
    });
    expect(wrongVersion.statusCode, wrongVersion.body).toBe(409);
    expect(wrongVersion.json()).toMatchObject({
      code: 'REFERRAL_RESOURCE_UNAVAILABLE',
    });
  });

  it('requires the exact approved Case scope and distinguishes a truly empty history', async () => {
    const scenario = await newScenario(app, 'TEST_REGION_NOT_COVERED');
    const request = await createConsentRequest(app, scenario.token, 's35-unrelated-onboarding');
    expect(request.statusCode, request.body).toBe(201);
    const grant = await grantConsent(app, scenario.token, 's35-unrelated-onboarding', request.json().requestId);
    expect(grant.json().decision).toBe('GRANTED');
    const child = await createMember(app, scenario.token, scenario.familyId, 's35-related-child', {
      ageBand: 'UNDER_14', ageBandSource: 'GUARDIAN_RELAY', guardianConsentId: grant.json().id,
    });
    expect(child.statusCode, child.body).toBe(201);
    const denied = await createReferral(scenario);
    expect(denied.statusCode, denied.body).toBe(409);
    const list = await app.inject({
      method: 'GET', url: `/api/v1/cases/${scenario.caseId}/referrals`, headers: auth(scenario.token),
    });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toEqual({ resultKind: 'COMPLETE', items: [] });
  });

  it('retains truthful history, blocks offer replays and permits refusal after source withdrawal', async () => {
    const scenario = await newScenario();
    const headers = createHeaders(scenario.token, scenario.caseVersion);
    const created = await createReferral(scenario, 'approved-to-withdraw', headers);
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id;
    const before = (await statusCounts(scenario.caseId)).rows[0];
    await withdrawReferralTestResource(migrator, 'approved-to-withdraw');

    const replay = await createReferral(scenario, 'approved-to-withdraw', headers);
    expect(replay.statusCode, replay.body).toBe(409);
    const accept = await app.inject({
      method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/accept`,
      headers: referralHeaders(scenario.token, 1), payload: {},
    });
    expect(accept.statusCode, accept.body).toBe(409);
    expect(accept.json().code).toBe('REFERRAL_RESOURCE_UNAVAILABLE');
    const read = await app.inject({
      method: 'GET', url: `/api/v1/cases/${scenario.caseId}/referrals`, headers: auth(scenario.token),
    });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toEqual({ resultKind: 'COMPLETE', items: [{
      id, status: 'PROPOSED', version: 1, recordedAt: created.json().recordedAt,
      resource: { ...resourceBody('approved-to-withdraw'), availability: 'UNAVAILABLE' },
    }] });
    expect((await statusCounts(scenario.caseId)).rows[0]).toEqual(before);

    const decline = await app.inject({
      method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/decline`,
      headers: referralHeaders(scenario.token, 1), payload: {},
    });
    expect(decline.statusCode, decline.body).toBe(200);
    expect(decline.json()).toMatchObject({ status: 'DECLINED', version: 2 });
  });

  it('uses the current offer policy and withholds details or replays when policy applicability is unknown', async () => {
    const scenario = await newScenario();
    const headers = createHeaders(scenario.token, scenario.caseVersion);
    const created = await createReferral(scenario, 'approved-current', headers);
    expect(created.statusCode, created.body).toBe(201);
    await publishReferralOfferPolicy(migrator, { expectedVersion: 1, version: 2, applicability: 'UNKNOWN' });
    try {
      const failed = await createReferral(scenario, 'approved-current', headers);
      expect(failed.statusCode, failed.body).toBe(503);
      expect(failed.json().code).toBe('DEPENDENCY_UNAVAILABLE');
      const result = await app.inject({
        method: 'GET', url: `/api/v1/cases/${scenario.caseId}/referrals`, headers: auth(scenario.token),
      });
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json().items[0].resource).toEqual({ ...resourceBody('approved-current'), availability: 'UNKNOWN' });
      const refused = await app.inject({
        method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${created.json().id}/decline`,
        headers: referralHeaders(scenario.token, 1), payload: {},
      });
      expect(refused.statusCode, refused.body).toBe(200);
    } finally {
      await publishReferralOfferPolicy(migrator, { expectedVersion: 2, version: 3 });
    }
  });

  it('production defaults to an unavailable resource source', async () => {
    const scenario = await newScenario(productionApp);
    const res = await productionApp.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals`,
      headers: createHeaders(scenario.token, scenario.caseVersion),
      payload: resourceBody('approved-current'),
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ code: 'REFERRAL_RESOURCE_UNAVAILABLE' });
  });

  it('decline remains lawful after refusal and does not resurrect or duplicate events', async () => {
    const scenario = await newScenario();
    const created = await createReferral(scenario);
    const id = (created.json() as { id: string }).id;

    const originalHeaders = referralHeaders(scenario.token, 1);
    const declined = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/decline`,
      headers: originalHeaders,
      payload: {},
    });
    expect(declined.statusCode, declined.body).toBe(200);
    expect(declined.json()).toMatchObject({ status: 'DECLINED', version: 2 });

    const mismatch = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/decline`,
      headers: { ...originalHeaders, 'if-match': '"referral-v2"' },
      payload: {},
    });
    expect(mismatch.statusCode, mismatch.body).toBe(409);
    expect(mismatch.json()).toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });

    const eventsBefore = await adminPool.query<{ count: string }>(
      `SELECT count(*) FROM case_events
        WHERE case_id = $1 AND event_type LIKE 'REFERRAL_%'`,
      [scenario.caseId]
    );
    const receipts = () => adminPool.query<{ id: string; response_body: unknown; idempotency_key_bytes: Buffer | null }>(
      `SELECT id, response_body, idempotency_key_bytes FROM idempotency_keys
         WHERE actor_account_id = $1 AND command_type = 'REFERRAL_DECLINE'`,
      [scenario.accountId],
    );
    expect((await receipts()).rows).toHaveLength(1);
    const repeatHeaders = referralHeaders(scenario.token, 2);
    const repeated = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/decline`,
      headers: repeatHeaders,
      payload: {},
    });
    expect(repeated.statusCode, repeated.body).toBe(200);
    expect(repeated.json()).toEqual(declined.json());
    const repeat = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/decline`,
      headers: repeatHeaders,
      payload: {},
    });
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.json()).toEqual(declined.json());
    const changedVersion = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/decline`,
      headers: { ...repeatHeaders, 'if-match': '"referral-v1"' },
      payload: {},
    });
    expect(changedVersion.statusCode, changedVersion.body).toBe(409);
    expect(changedVersion.json()).toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });

    const requests = (await receipts()).rows;
    const stored = requests.filter((row) =>
      typeof row.response_body === 'object' && row.response_body !== null && 'recordedAt' in row.response_body
    );
    expect(stored).toHaveLength(1);
    expect(stored[0]?.response_body).toEqual(declined.json());
    expect(Buffer.isBuffer(stored[0]?.idempotency_key_bytes)).toBe(true);
    expect(requests).toHaveLength(2);
    expect(requests).toContainEqual(expect.objectContaining({
      response_body: { originalReferralReceiptId: stored[0]?.id },
    }));
    const eventsAfter = await adminPool.query<{ count: string }>(
      `SELECT count(*) FROM case_events
        WHERE case_id = $1 AND event_type LIKE 'REFERRAL_%'`,
      [scenario.caseId]
    );
    expect(eventsAfter.rows[0]?.count).toBe(eventsBefore.rows[0]?.count);

    const acceptAfter = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/accept`,
      headers: referralHeaders(scenario.token, 2),
      payload: {},
    });
    expect(acceptAfter.statusCode, acceptAfter.body).toBe(409);
    expect(acceptAfter.json()).toMatchObject({ code: 'REFERRAL_STATE_CONFLICT' });


    const another = await createReferral(scenario);
    expect(another.statusCode, another.body).toBe(201);
    const sameKeyAnotherReferral = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${another.json().id}/decline`,
      headers: { ...repeatHeaders, 'if-match': '"referral-v1"' },
      payload: {},
    });
    expect(sameKeyAnotherReferral.statusCode, sameKeyAnotherReferral.body).toBe(409);
    expect(sameKeyAnotherReferral.json()).toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });
  });

  it('denies unauthenticated, non-member and cross-family access without leaking targets', async () => {
    const scenario = await newScenario();
    const created = await createReferral(scenario);
    const id = (created.json() as { id: string }).id;

    const anonymous = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${scenario.caseId}/referrals`,
    });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.headers['cache-control']).toBe('no-store');

    const outsider = await newScenario();
    const foreignList = await app.inject({
      method: 'GET',
      url: `/api/v1/cases/${scenario.caseId}/referrals`,
      headers: auth(outsider.token),
    });
    expect(foreignList.statusCode, foreignList.body).toBe(404);
    expect(foreignList.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });

    const foreignAccept = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${id}/accept`,
      headers: referralHeaders(outsider.token, 1),
      payload: {},
    });
    expect(foreignAccept.statusCode, foreignAccept.body).toBe(404);
    expect(foreignAccept.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });

    const foreignCreate = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals`,
      headers: createHeaders(outsider.token, outsider.caseVersion),
      payload: resourceBody('approved-current'),
    });
    expect(foreignCreate.statusCode, foreignCreate.body).toBe(404);
    expect(foreignCreate.json()).toMatchObject({ code: 'CASE_NOT_FOUND' });
  });

  it('does not authorize a participant or family member as the Case manager', async () => {
    const scenario = await newScenario();
    const member = await loginWithLabel(app, 'member-without-referral-authority');
    await adminPool.query('INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)', [scenario.familyId, member.personId]);
    const result = await app.inject({
      method: 'GET', url: `/api/v1/cases/${scenario.caseId}/referrals`, headers: auth(member.token),
    });
    expect(result.statusCode, result.body).toBe(403);
    expect(result.headers['cache-control']).toBe('no-store');
  });

  it('allows a currently admitted Referral while Safety Hold keeps the Case unchanged', async () => {
    const scenario = await newScenario();
    await adminPool.query("UPDATE cases SET status = 'SAFETY_HOLD', version = version + 1 WHERE id = $1", [scenario.caseId]);
    const query = 'SELECT status, phase, version, is_primary, updated_at FROM cases WHERE id = $1';
    const before = (await adminPool.query(query, [scenario.caseId])).rows[0];
    expect(before.status).toBe('SAFETY_HOLD');
    const created = await createReferral(scenario, 'approved-current', createHeaders(scenario.token, before.version));
    expect(created.statusCode, created.body).toBe(201);
    const result = await app.inject({
      method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${created.json().id}/accept`,
      headers: referralHeaders(scenario.token, 1), payload: {},
    });
    expect(result.statusCode, result.body).toBe(200);
    expect((await adminPool.query(query, [scenario.caseId])).rows[0]).toEqual(before);
  });

  it('waits for current account authority and suppresses a committed receipt after epoch revocation', async () => {
    const commandFirstScenario = await newScenario();
    const { pausedApp, pinned, release } = await pauseAfterResourceApproval();
    const commandFirst = pausedApp.inject({
      method: 'POST', url: `/api/v1/cases/${commandFirstScenario.caseId}/referrals`,
      headers: createHeaders(commandFirstScenario.token, commandFirstScenario.caseVersion),
      payload: resourceBody('approved-current'),
    });
    const accountRevoker = await adminPool.connect();
    let revoke: Promise<pg.QueryResult> | undefined;
    try {
      const { rows: [backend] } = await accountRevoker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const operationPid = await Promise.race([
        pinned.promise,
        Promise.resolve(commandFirst).then(() => { throw new Error('Command released before account barrier'); }),
      ]);
      revoke = accountRevoker.query(
        'UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = $1', [commandFirstScenario.accountId],
      );
      await waitForDatabaseBlock(operationPid, backend!.pid);
      release.resolve();
      const committed = await commandFirst;
      expect(committed.statusCode, committed.body).toBe(201);
      await revoke;
      expect((await statusCounts(commandFirstScenario.caseId)).rows[0]).toMatchObject({ referrals: '1', events: '1' });
      const denied = await createReferral(commandFirstScenario);
      expect(denied.statusCode, denied.body).toBe(401);
    } finally {
      release.resolve();
      await Promise.allSettled([Promise.resolve(commandFirst), revoke]);
      accountRevoker.release();
      await pausedApp.close();
    }

    const scenario = await newScenario();
    const headers = createHeaders(scenario.token, scenario.caseVersion);
    const first = await createReferral(scenario, 'approved-current', headers);
    expect(first.statusCode, first.body).toBe(201);
    const before = (await statusCounts(scenario.caseId)).rows[0];

    const revoker = await adminPool.connect();
    const backend = (await revoker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!;
    let replay: ReturnType<typeof createReferral> | undefined;
    try {
      await revoker.query('BEGIN');
      await revoker.query('UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = $1', [scenario.accountId]);
      replay = createReferral(scenario, 'approved-current', headers);
      await waitForDatabaseBlock(backend.pid);
      await revoker.query('COMMIT');
    } finally {
      await revoker.query('ROLLBACK');
      revoker.release();
      await replay;
    }
    const result = await replay;
    expect(result?.statusCode, result?.body).toBe(401);
    expect(result?.headers['etag']).toBeUndefined();
    expect((await statusCounts(scenario.caseId)).rows[0]).toEqual(before);
  });

  it('serializes resource approval and Case applicability revocation in both orders', async () => {
    const resource = referralFixtureResource('approved-current-alternative');
    const scenario = await newScenario();
    const get = (target = app) => target.inject({
      method: 'GET', url: `/api/v1/cases/${scenario.caseId}/referrals`, headers: auth(scenario.token),
    });
    const created = await createReferral(scenario, resource.key);
    expect(created.statusCode, created.body).toBe(201);
    const before = (await statusCounts(scenario.caseId)).rows[0];
    const reclaimer = await adminPool.connect();
    const { rows: [backend] } = await reclaimer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const changes = [
      {
        revoke: "UPDATE referral_fixture.resource_approvals SET valid_until = clock_timestamp() WHERE resource_id = $1",
        restore: 'UPDATE referral_fixture.resource_approvals SET valid_until = NULL WHERE resource_id = $1',
        id: resource.resourceId,
      },
      {
        revoke: "UPDATE referral_fixture.case_scopes SET region = region || '-revoked' WHERE case_id = $1",
        restore: "UPDATE referral_fixture.case_scopes SET region = regexp_replace(region, '-revoked$', '') WHERE case_id = $1",
        id: scenario.caseId,
      },
    ];

    try {
      for (const change of changes) {
        const hasContactPath = (body: string) => JSON.parse(body).items[0].resource.contactPath;
        await reclaimer.query('BEGIN');
        let revocationFirst: ReturnType<typeof get> | undefined;
        try {
          await reclaimer.query(change.revoke, [change.id]);
          revocationFirst = get();
          await waitForDatabaseBlock(backend!.pid);
          await reclaimer.query('COMMIT');
          const denied = await revocationFirst;
          expect(denied.statusCode, denied.body).toBe(200);
          expect(hasContactPath(denied.body)).toBeUndefined();
        } finally {
          await reclaimer.query('ROLLBACK');
          await revocationFirst;
          await reclaimer.query(change.restore, [change.id]);
        }

        const { pausedApp, pinned: offerPinned, release: releaseOffer } = await pauseAfterResourceApproval();
        const operationFirst = get(pausedApp);
        let revoke: Promise<pg.QueryResult> | undefined;
        try {
          const operationPid = await Promise.race([
            offerPinned.promise,
            Promise.resolve(operationFirst).then(() => { throw new Error('Offer released before source barrier'); }),
          ]);
          revoke = reclaimer.query(change.revoke, [change.id]);
          await waitForDatabaseBlock(operationPid, backend!.pid);
          releaseOffer.resolve();
          const disclosed = await operationFirst;
          expect(disclosed.statusCode, disclosed.body).toBe(200);
          expect(hasContactPath(disclosed.body)).toBe(resource.content.contactPath);
          await revoke;
          const afterRevocation = await get();
          expect(afterRevocation.statusCode, afterRevocation.body).toBe(200);
          expect(hasContactPath(afterRevocation.body)).toBeUndefined();
        } finally {
          releaseOffer.resolve();
          await Promise.allSettled([Promise.resolve(operationFirst), revoke]);
          await pausedApp.close();
          await reclaimer.query(change.restore, [change.id]);
        }
      }
      expect((await statusCounts(scenario.caseId)).rows[0]).toEqual(before);
    } finally {
      reclaimer.release();
    }
  });

  it.each([
    ['case_events', "NEW.event_type = 'REFERRAL_ACCEPTED'"],
    ['business_audit_events', "NEW.event_type = 'REFERRAL_ACCEPTED'"],
    ['idempotency_keys', "NEW.command_type = 'REFERRAL_ACCEPT'"],
  ])('rolls back the entire acceptance when %s rejects its write', async (table, predicate) => {
    const scenario = await newScenario();
    const created = await createReferral(scenario);
    expect(created.statusCode, created.body).toBe(201);
    const referralId = created.json().id;
    const before = (await statusCounts(scenario.caseId)).rows[0];
    const headers = referralHeaders(scenario.token, 1);
    const accept = () => app.inject({
      method: 'POST', url: `/api/v1/cases/${scenario.caseId}/referrals/${referralId}/accept`,
      headers, payload: {},
    });

    await adminPool.query(`CREATE FUNCTION public.referral_test_reject_write() RETURNS trigger
      LANGUAGE plpgsql AS $function$ BEGIN
        RAISE EXCEPTION 'REFERRAL_TEST_WRITE_REJECTED';
      END $function$`);
    let triggerInstalled = false;
    try {
      await adminPool.query(`CREATE TRIGGER referral_test_reject_write BEFORE INSERT ON public.${table}
        FOR EACH ROW WHEN (${predicate}) EXECUTE FUNCTION public.referral_test_reject_write()`);
      triggerInstalled = true;
      const failed = await accept();
      expect(failed.statusCode, failed.body).toBe(500);
      expect(failed.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
      expect((await statusCounts(scenario.caseId)).rows[0]).toEqual(before);
      const referral = await adminPool.query('SELECT status, version FROM referrals WHERE id = $1', [referralId]);
      expect(referral.rows).toEqual([{ status: 'PROPOSED', version: 1 }]);
    } finally {
      if (triggerInstalled) await adminPool.query(`DROP TRIGGER referral_test_reject_write ON public.${table}`);
      await adminPool.query('DROP FUNCTION public.referral_test_reject_write()');
    }

    const retried = await accept();
    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json()).toMatchObject({ status: 'ACCEPTED', version: 2 });
    const after = (await statusCounts(scenario.caseId)).rows[0]!;
    expect(after.referrals).toBe(before?.referrals);
    for (const effect of ['events', 'audits', 'idempotency'] as const) {
      expect(Number(after[effect]) - Number(before?.[effect])).toBe(1);
    }
  });

  it('rejects unknown referrals and strict-body violations', async () => {
    const scenario = await newScenario();
    const unknownId = randomUUID();
    const missing = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${unknownId}/accept`,
      headers: referralHeaders(scenario.token, 1),
      payload: {},
    });
    expect(missing.statusCode, missing.body).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'REFERRAL_NOT_FOUND' });

    const extra = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${unknownId}/accept`,
      headers: referralHeaders(scenario.token, 1),
      payload: { status: 'ACCEPTED' },
    });
    expect(extra.statusCode, extra.body).toBe(422);

    const malformed = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals`,
      headers: {
        ...createHeaders(scenario.token, scenario.caseVersion),
        'content-type': 'application/json',
      },
      payload: '{"resourceId":',
    });
    expect(malformed.statusCode, malformed.body).toBe(422);
    expect(malformed.headers['cache-control']).toBe('no-store');

    const empty = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${unknownId}/decline`,
      headers: { ...referralHeaders(scenario.token, 1), 'content-type': 'application/json' },
      payload: '',
    });
    expect(empty.statusCode, empty.body).toBe(422);
    expect(empty.json().code).toBe('VALIDATION_ERROR');
    expect(empty.headers['cache-control']).toBe('no-store');
  });
});

it('releases no withdrawn Referral path while a real C2 HOLD remains in force', async () => {
  const scenario = await newScenario();
  const runtime = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const rules = {
      policyRef: 'policy.synthetic.safety', policyVersion: '1',
      ruleRef: 'rule.synthetic.safety', ruleVersion: '1',
    };
    const safety = createSafetyProductionService(runtime, {
      async currentPolicyIdentity() { return rules; },
      async evaluate() {
        return { ...rules, outcome: 'HOLD_REQUIRED', riskCategoryRef: 'CATEGORY_SYNTHETIC', evidenceRefs: [] };
      },
    });
    const hold = await safety.enter({
      actor: { accountId: scenario.accountId, personId: scenario.personId },
      caseId: scenario.caseId, operationKey: randomUUID(),
    });
    expect(hold.kind).toBe('ENTER_HOLD');

    const caseState = async () => (await adminPool.query(
      'SELECT status,phase,is_primary,version,updated_at FROM cases WHERE id=$1', [scenario.caseId],
    )).rows[0];
    const state = await caseState();
    expect(state).toMatchObject({ status: 'SAFETY_HOLD', version: scenario.caseVersion + 1 });

    const key = 'approved-for-c2-hold-withdrawal';
    const headers = createHeaders(scenario.token, state.version);
    const created = await createReferral(scenario, key, headers);
    expect(created.statusCode, created.body).toBe(201);
    const receipt = created.json();
    const current = await app.inject({ url: `/api/v1/cases/${scenario.caseId}/referrals`, headers: auth(scenario.token) });
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json().items).toMatchObject([{ id: receipt.id, status: 'PROPOSED',
      resource: { availability: 'CURRENT', contactPath: referralFixtureResource(key).content.contactPath } }]);
    expect(current.json().items[0].resource.contactPath).toBeTypeOf('string');

    const checkpoint = (await statusCounts(scenario.caseId)).rows[0];
    await withdrawReferralTestResource(migrator, key);

    const replay = await createReferral(scenario, key, headers);
    expect(replay.statusCode, replay.body).toBe(409);
    const mutate = (action: 'accept' | 'decline') => app.inject({ method: 'POST',
      url: `/api/v1/cases/${scenario.caseId}/referrals/${receipt.id}/${action}`,
      headers: referralHeaders(scenario.token, 1), payload: {} });
    const accept = await mutate('accept');
    expect(accept.statusCode, accept.body).toBe(409);
    expect(accept.json().code).toBe('REFERRAL_RESOURCE_UNAVAILABLE');
    const returning = await app.inject({ url: `/api/v1/cases/${scenario.caseId}/referrals`, headers: auth(scenario.token) });
    expect(returning.statusCode, returning.body).toBe(200);
    expect(returning.headers['cache-control']).toBe('no-store');
    expect(returning.json()).toEqual({ resultKind: 'COMPLETE', items: [{
      id: receipt.id, status: 'PROPOSED', version: 1, recordedAt: receipt.recordedAt,
      resource: { ...resourceBody(key), availability: 'UNAVAILABLE' },
    }] });
    for (const response of [replay, accept, returning]) {
      expect(response.body).not.toContain(referralFixtureResource(key).content.contactPath);
    }
    expect((await statusCounts(scenario.caseId)).rows[0]).toEqual(checkpoint);
    const decline = await mutate('decline');
    expect(decline.statusCode, decline.body).toBe(200);
    expect(decline.json()).toMatchObject({ id: receipt.id, status: 'DECLINED', version: 2 });
    expect(await caseState()).toEqual(state);
  } finally {
    await runtime.end();
  }
}, 30_000);
