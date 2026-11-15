/**
 * T910 — `ResolveRisk`: the unique legal exit, through the single production
 * Staff authority gate.
 *
 * AUTH-007 + AUTH-008: every successful call here requires the persisted Staff
 * identity + SAFETY_RESOLVE grant + exact Case assignment facts. Family manager
 * identity alone is no longer sufficient.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { resolveRisk } from '../../apps/server/api/src/safety/resolve-risk.js';
import {
  runSafetyPrecheck,
  type ApprovedPolicyIdentity,
} from '../../packages/domain/src/safety/index.js';
import { createAdminPool } from '../setup/db.js';
import {
  createSafetyFixture,
  type SafetyFixture,
  type StaffAuthoritySeed,
} from '../setup/safety.js';

const PREFIX = 't910_';

const IDENTITY: ApprovedPolicyIdentity = {
  policyRef: 'policy.t910',
  policyVersion: '1',
  ruleRef: 'rule.t910',
  ruleVersion: '1',
};

let keySeq = 0;
const nextKey = (label: string) => `t910-${label}-${Date.now()}-${keySeq++}`;

describe('T910 ResolveRisk', () => {
  let fixture: SafetyFixture;
  let admin: pg.Pool;
  let owner: { token: string; accountId: string; personId: string };
  let familyId: string;

  beforeAll(async () => {
    const app = await buildApp();
    await app.ready();
    admin = createAdminPool();
    fixture = createSafetyFixture({ app, admin, prefix: PREFIX });
    owner = await fixture.login('owner');
    familyId = await fixture.createFamily(owner, 'main');
  });

  afterAll(async () => {
    await fixture.cleanup();
    await fixture.close();
    await admin.end();
    await fixture.app.close();
  });

  async function createHeldCase(options: { seedStaff?: boolean } = {}): Promise<{
    caseId: string;
    heldVersion: number;
    phase: string;
    messageId: string;
    staff: StaffAuthoritySeed | null;
  }> {
    const created = await fixture.createCase(owner);
    const before = await fixture.getCase(created.id);
    const decision = runSafetyPrecheck({
      case: { caseId: created.id, status: before.status as never, version: before.version },
      trustedPolicyIdentity: IDENTITY,
      approvedEvaluation: {
        outcome: 'HOLD_REQUIRED',
        ...IDENTITY,
        riskCategoryRef: 'CATEGORY_T910',
        evidenceRefs: [],
      },
    });
    await enterSafetyHold(fixture.pool, {
      accountId: owner.accountId,
      personId: owner.personId,
      caseId: created.id,
      idempotencyKey: nextKey('enter'),
      expectedCaseVersion: before.version,
      decision,
      trustedPolicyIdentity: IDENTITY,
    });

    const held = await fixture.getCase(created.id);

    // Evidence capture is NOT blocked by Safety Hold (FR-010).
    const message = await fixture.app.inject({
      method: 'POST',
      url: `/api/v1/cases/${created.id}/messages`,
      headers: {
        authorization: `Bearer ${owner.token}`,
        'idempotency-key': nextKey('msg'),
      },
      payload: { content: 'review evidence fixture' },
    });
    expect(message.statusCode).toBe(201);

    const staff =
      options.seedStaff === false
        ? null
        : await fixture.seedStaffAuthority({
            accountId: owner.accountId,
            personId: owner.personId,
            familyId,
            caseId: created.id,
            grantedByPersonId: owner.personId,
            assignedByPersonId: owner.personId,
          });

    return {
      caseId: created.id,
      heldVersion: held.version,
      phase: held.phase,
      messageId: message.json().id as string,
      staff,
    };
  }

  function resolve(
    caseId: string,
    expectedCaseVersion: number,
    reviewEvidenceRefs: Array<{ kind: string; ref: string }>,
    options: { key?: string } = {}
  ) {
    return resolveRisk(fixture.pool, {
      accountId: owner.accountId,
      personId: owner.personId,
      familyId,
      caseId,
      idempotencyKey: options.key ?? nextKey('resolve'),
      expectedCaseVersion,
      reviewEvidenceRefs,
      approvedPolicyContext: IDENTITY,
    });
  }

  it('denies a Family Manager without Staff authority in production composition', async () => {
    const held = await createHeldCase({ seedStaff: false });
    const riskBefore = await fixture.countRiskEvents(held.caseId);
    const eventsBefore = await fixture.countCaseEvents(held.caseId);

    await expect(
      resolve(held.caseId, held.heldVersion, [{ kind: 'MESSAGE', ref: held.messageId }])
    ).rejects.toMatchObject({ code: 'SAFETY_RESOLUTION_AUTHORITY_DENIED' });

    const after = await fixture.getCase(held.caseId);
    expect(after.status).toBe('SAFETY_HOLD');
    expect(after.version).toBe(held.heldVersion);
    expect(await fixture.countRiskEvents(held.caseId)).toBe(riskBefore);
    expect(await fixture.countCaseEvents(held.caseId)).toBe(eventsBefore);
  });

  it('denies a revoked SAFETY_RESOLVE grant with zero writes', async () => {
    const held = await createHeldCase();
    await fixture.revokeStaffCapability(held.staff!.capabilityGrantId, owner.personId);
    await expect(
      resolve(held.caseId, held.heldVersion, [{ kind: 'MESSAGE', ref: held.messageId }])
    ).rejects.toMatchObject({ code: 'SAFETY_RESOLUTION_AUTHORITY_DENIED' });
    expect((await fixture.getCase(held.caseId)).status).toBe('SAFETY_HOLD');
  });

  it('resolves SAFETY_HOLD -> WAITING with valid Staff authority and evidence', async () => {
    const held = await createHeldCase();
    const riskBefore = await fixture.countRiskEvents(held.caseId);

    const result = await resolve(held.caseId, held.heldVersion, [
      { kind: 'MESSAGE', ref: held.messageId },
    ]);

    expect(result.status).toBe(200);
    const body = result.body as Record<string, unknown>;
    expect(body).toMatchObject({
      caseId: held.caseId,
      status: 'WAITING',
      phase: held.phase,
      fromStatus: 'SAFETY_HOLD',
      fromVersion: held.heldVersion,
      version: held.heldVersion + 1,
    });

    const after = await fixture.getCase(held.caseId);
    expect(after.status).toBe('WAITING');
    expect(after.phase).toBe(held.phase);
    expect(after.version).toBe(held.heldVersion + 1);

    const { rows: resolution } = await admin.query(
      `SELECT * FROM risk_events WHERE case_id = $1 AND event_kind = 'RISK_RESOLVED'`,
      [held.caseId]
    );
    expect(resolution).toHaveLength(1);
    expect(resolution[0]).toMatchObject({
      decision_case_version: held.heldVersion,
      policy_ref: null,
    });
    expect(resolution[0].resolution_authority_ref).toContain(
      `staff_identity:${held.staff!.staffIdentityId}`
    );
    expect(resolution[0].resolution_authority_ref).toContain(
      `capability_grant:${held.staff!.capabilityGrantId}`
    );
    expect(resolution[0].resolution_authority_ref).toContain(
      `case_assignment:${held.staff!.caseAssignmentId}`
    );
    expect(resolution[0].resolution_authority_ref).toContain(
      `policy:${IDENTITY.policyRef}@${IDENTITY.policyVersion}`
    );
    expect(resolution[0].resolution_of_risk_event_id).toBeTruthy();
    expect(await fixture.countRiskEvents(held.caseId)).toBe(riskBefore + 1);

    const { rows: events } = await admin.query(
      `SELECT metadata FROM case_events WHERE case_id = $1 AND event_type = 'CASE_RISK_RESOLVED'`,
      [held.caseId]
    );
    expect(events).toHaveLength(1);
    expect(events[0].metadata).toEqual({
      fromStatus: 'SAFETY_HOLD',
      toStatus: 'WAITING',
      fromVersion: held.heldVersion,
      toVersion: held.heldVersion + 1,
      riskEventId: body.riskEventId,
    });

    const { rows: audit } = await admin.query(
      `SELECT metadata, actor_account_id FROM business_audit_events
        WHERE resource_id = $1 AND event_type = 'CASE_RISK_RESOLVED'`,
      [held.caseId]
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].actor_account_id).toBe(owner.accountId);
    expect(audit[0].metadata).toEqual({
      riskEventId: body.riskEventId,
      fromVersion: held.heldVersion,
      toVersion: held.heldVersion + 1,
      resolutionAuthorityRef: expect.stringContaining(
        `staff_identity:${held.staff!.staffIdentityId}`
      ),
      policyRef: IDENTITY.policyRef,
      policyVersion: IDENTITY.policyVersion,
      ruleRef: IDENTITY.ruleRef,
      ruleVersion: IDENTITY.ruleVersion,
      staffIdentityId: held.staff!.staffIdentityId,
      capabilityGrantId: held.staff!.capabilityGrantId,
      caseAssignmentId: held.staff!.caseAssignmentId,
    });

    // No auto-resume: nothing besides the Safety transition touched the Case.
    const { rows: caseEventTypes } = await admin.query(
      'SELECT event_type FROM case_events WHERE case_id = $1 ORDER BY occurred_at',
      [held.caseId]
    );
    expect(caseEventTypes.map((row: { event_type: string }) => row.event_type)).toEqual([
      'CASE_CREATED',
      'CASE_SAFETY_HOLD_ENTERED',
      'CASE_RISK_RESOLVED',
    ]);
  });

  it('rejects missing, malformed, missing-row and cross-Case review evidence', async () => {
    const held = await createHeldCase();

    const invalidSets: Array<Array<{ kind: string; ref: string }>> = [
      [],
      [{ kind: 'MESSAGE', ref: 'not-a-uuid' }],
      [{ kind: 'UNKNOWN_CARRIER', ref: held.messageId }],
      [{ kind: 'MESSAGE', ref: '00000000-0000-0000-0000-000000000000' }],
    ];

    for (const refs of invalidSets) {
      await expect(
        resolve(held.caseId, held.heldVersion, refs)
      ).rejects.toMatchObject({ code: 'SAFETY_REVIEW_EVIDENCE_INVALID' });
    }

    // A real message from a DIFFERENT Case of the same Family is rejected.
    const other = await fixture.createCase(owner);
    const otherMessage = await fixture.app.inject({
      method: 'POST',
      url: `/api/v1/cases/${other.id}/messages`,
      headers: {
        authorization: `Bearer ${owner.token}`,
        'idempotency-key': nextKey('othermsg'),
      },
      payload: { content: 'other case message' },
    });
    expect(otherMessage.statusCode).toBe(201);

    await expect(
      resolve(held.caseId, held.heldVersion, [
        { kind: 'MESSAGE', ref: otherMessage.json().id },
      ])
    ).rejects.toMatchObject({ code: 'SAFETY_REVIEW_EVIDENCE_INVALID' });

    expect((await fixture.getCase(held.caseId)).status).toBe('SAFETY_HOLD');
  });

  it('rejects a stale revision and a non-held Case', async () => {
    const held = await createHeldCase();
    await expect(
      resolve(held.caseId, held.heldVersion - 1, [{ kind: 'MESSAGE', ref: held.messageId }])
    ).rejects.toMatchObject({ code: 'STALE_CASE_VERSION' });

    const open = await fixture.createCase(owner);
    const openRow = await fixture.getCase(open.id);
    await fixture.seedStaffAuthority({
      accountId: owner.accountId,
      personId: owner.personId,
      familyId,
      caseId: open.id,
      grantedByPersonId: owner.personId,
      assignedByPersonId: owner.personId,
    });
    const openMessage = await fixture.app.inject({
      method: 'POST',
      url: `/api/v1/cases/${open.id}/messages`,
      headers: {
        authorization: `Bearer ${owner.token}`,
        'idempotency-key': nextKey('openmsg'),
      },
      payload: { content: 'open case message' },
    });

    await expect(
      resolve(open.id, openRow.version, [{ kind: 'MESSAGE', ref: openMessage.json().id }])
    ).rejects.toMatchObject({ code: 'SAFETY_HOLD_REQUIRED' });
    expect((await fixture.getCase(open.id)).status).toBe('OPEN');
  });

  it('rejects a stale or mismatched approved Safety Policy context', async () => {
    const held = await createHeldCase();
    await expect(
      resolveRisk(fixture.pool, {
        accountId: owner.accountId,
        personId: owner.personId,
        familyId,
        caseId: held.caseId,
        idempotencyKey: nextKey('policy'),
        expectedCaseVersion: held.heldVersion,
        reviewEvidenceRefs: [{ kind: 'MESSAGE', ref: held.messageId }],
        approvedPolicyContext: { ...IDENTITY, policyVersion: '2' },
      })
    ).rejects.toMatchObject({ code: 'SAFETY_POLICY_CONTEXT_INVALID' });
    expect((await fixture.getCase(held.caseId)).status).toBe('SAFETY_HOLD');
  });

  it('replays the same key and rejects a changed payload', async () => {
    const held = await createHeldCase();
    const key = nextKey('replay');
    const refs = [{ kind: 'MESSAGE', ref: held.messageId }];

    const first = await resolve(held.caseId, held.heldVersion, refs, { key });
    const riskAfter = await fixture.countRiskEvents(held.caseId);
    const eventsAfter = await fixture.countCaseEvents(held.caseId);
    const auditAfter = await fixture.countAuditEvents(held.caseId);

    const second = await resolve(held.caseId, held.heldVersion, refs, { key });
    expect(second).toEqual(first);
    expect(await fixture.countRiskEvents(held.caseId)).toBe(riskAfter);
    expect(await fixture.countCaseEvents(held.caseId)).toBe(eventsAfter);
    expect(await fixture.countAuditEvents(held.caseId)).toBe(auditAfter);
    expect((await fixture.getCase(held.caseId)).version).toBe(held.heldVersion + 1);

    const other = await createHeldCase();
    await expect(
      resolve(other.caseId, other.heldVersion, [{ kind: 'MESSAGE', ref: other.messageId }], {
        key,
      })
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });
  });

  it('registers no public route for the resolution command', async () => {
    const routes = fixture.app.printRoutes({ commonPrefix: false });
    expect(routes).not.toContain('/resolve-risk');
    expect(routes).not.toContain('/safety');
  });
});