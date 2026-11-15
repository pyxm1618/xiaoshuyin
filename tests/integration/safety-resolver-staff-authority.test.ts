/**
 * AUTH-007 + AUTH-008 — production Staff authority counterfactual matrix.
 *
 * Every case below exercises the REAL production gate
 * (`app.set_staff_case_context(...)`) and the single `authorize()` decision.
 * No injected test authority source is used.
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
  type ActorSession,
  type SafetyFixture,
} from '../setup/safety.js';

const PREFIX = 'auth007_';

const IDENTITY: ApprovedPolicyIdentity = {
  policyRef: 'policy.auth007',
  policyVersion: '1',
  ruleRef: 'rule.auth007',
  ruleVersion: '1',
};

let keySeq = 0;
const nextKey = (label: string) => `auth007-${label}-${Date.now()}-${keySeq++}`;

describe('AUTH-007 + AUTH-008 Staff resolver authority', () => {
  let fixture: SafetyFixture;
  let admin: pg.Pool;
  let owner: ActorSession;
  let outsider: ActorSession;
  let familyId: string;

  beforeAll(async () => {
    const app = await buildApp();
    await app.ready();
    admin = createAdminPool();
    fixture = createSafetyFixture({ app, admin, prefix: PREFIX });
    owner = await fixture.login('owner');
    outsider = await fixture.login('outsider');
    familyId = await fixture.createFamily(owner, 'main');
  });

  afterAll(async () => {
    await fixture.cleanup();
    await fixture.close();
    await admin.end();
    await fixture.app.close();
  });

  async function createHeldCase(): Promise<{
    caseId: string;
    heldVersion: number;
    messageId: string;
  }> {
    const created = await fixture.createCase(owner);
    const before = await fixture.getCase(created.id);
    const decision = runSafetyPrecheck({
      case: { caseId: created.id, status: before.status as never, version: before.version },
      trustedPolicyIdentity: IDENTITY,
      approvedEvaluation: {
        outcome: 'HOLD_REQUIRED',
        ...IDENTITY,
        riskCategoryRef: 'CATEGORY_AUTH007',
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

    const message = await fixture.app.inject({
      method: 'POST',
      url: `/api/v1/cases/${created.id}/messages`,
      headers: {
        authorization: `Bearer ${owner.token}`,
        'idempotency-key': nextKey('msg'),
      },
      payload: { content: 'authority matrix evidence' },
    });
    expect(message.statusCode).toBe(201);

    return {
      caseId: created.id,
      heldVersion: held.version,
      messageId: message.json().id as string,
    };
  }

  function seed(
    actor: ActorSession,
    caseId: string,
    overrides: Partial<Parameters<SafetyFixture['seedStaffAuthority']>[0]> = {}
  ) {
    return fixture.seedStaffAuthority({
      accountId: actor.accountId,
      personId: actor.personId,
      familyId,
      caseId,
      grantedByPersonId: owner.personId,
      assignedByPersonId: owner.personId,
      ...overrides,
    });
  }

  function resolveAs(
    actor: ActorSession,
    caseId: string,
    expectedCaseVersion: number,
    refs: Array<{ kind: string; ref: string }>,
    policyContext: ApprovedPolicyIdentity = IDENTITY,
    key = nextKey('resolve')
  ) {
    return resolveRisk(fixture.pool, {
      accountId: actor.accountId,
      personId: actor.personId,
      familyId,
      caseId,
      idempotencyKey: key,
      expectedCaseVersion,
      reviewEvidenceRefs: refs,
      approvedPolicyContext: policyContext,
    });
  }

  async function expectDenied(
    actor: ActorSession,
    held: { caseId: string; heldVersion: number; messageId: string }
  ): Promise<void> {
    await expect(
      resolveAs(actor, held.caseId, held.heldVersion, [
        { kind: 'MESSAGE', ref: held.messageId },
      ])
    ).rejects.toMatchObject({ code: 'SAFETY_RESOLUTION_AUTHORITY_DENIED' });
    const after = await fixture.getCase(held.caseId);
    expect(after.status).toBe('SAFETY_HOLD');
    expect(after.version).toBe(held.heldVersion);
  }

  it('denies when SAFETY_RESOLVE is absent (another capability does not imply it)', async () => {
    const actor = await fixture.login('no_capability');
    const held = await createHeldCase();
    await seed(actor, held.caseId, { capability: 'SAFETY_REVIEW' });
    await expectDenied(actor, held);
  });

  it('denies a valid SAFETY_RESOLVE grant without a Case assignment', async () => {
    const actor = await fixture.login('no_assignment');
    const held = await createHeldCase();
    await seed(actor, held.caseId, { assignmentStatus: 'NONE' });
    await expectDenied(actor, held);
  });

  it('denies a Case assignment issued for another Case', async () => {
    const actor = await fixture.login('other_case');
    const held = await createHeldCase();
    const otherCase = await fixture.createCase(owner);
    await seed(actor, otherCase.id);
    await expectDenied(actor, held);
  });

  it('denies a revoked Case assignment', async () => {
    const actor = await fixture.login('revoked_assignment');
    const held = await createHeldCase();
    const seeded = await seed(actor, held.caseId);
    await fixture.revokeCaseAssignment(seeded.caseAssignmentId, owner.personId);
    await expectDenied(actor, held);
  });

  it('denies an expired Case assignment', async () => {
    const actor = await fixture.login('expired_assignment');
    const held = await createHeldCase();
    await seed(actor, held.caseId, {
      assignmentValidFrom: new Date(Date.now() - 120_000),
      assignmentValidUntil: new Date(Date.now() - 60_000),
    });
    await expectDenied(actor, held);
  });

  it('denies a revoked SAFETY_RESOLVE grant', async () => {
    const actor = await fixture.login('revoked_capability');
    const held = await createHeldCase();
    const seeded = await seed(actor, held.caseId);
    await fixture.revokeStaffCapability(seeded.capabilityGrantId, owner.personId);
    await expectDenied(actor, held);
  });

  it('denies a revoked Staff identity', async () => {
    const actor = await fixture.login('revoked_identity');
    const held = await createHeldCase();
    await seed(actor, held.caseId, { staffStatus: 'REVOKED' });
    await expectDenied(actor, held);
  });

  it('denies a Hard-Disabled Staff Account (AUTH-001 regression)', async () => {
    const actor = await fixture.login('disabled_account');
    const held = await createHeldCase();
    await seed(actor, held.caseId);
    await admin.query("UPDATE accounts SET status = 'DISABLED' WHERE id = $1", [
      actor.accountId,
    ]);
    await expectDenied(actor, held);
  });

  it('denies a Family Manager with no Staff authority', async () => {
    const held = await createHeldCase();
    await expectDenied(owner, held);
  });

  it('denies an ordinary Account / ordinary participant with no Staff authority', async () => {
    const held = await createHeldCase();
    // The outsider is an authenticated Account but has neither household role
    // nor Staff authority.
    await expectDenied(outsider, held);
  });

  it('authorizes only the full fact set and records the exact audit linkage', async () => {
    const actor = await fixture.login('full_authority');
    const held = await createHeldCase();
    const seeded = await seed(actor, held.caseId);

    const result = await resolveAs(actor, held.caseId, held.heldVersion, [
      { kind: 'MESSAGE', ref: held.messageId },
    ]);
    expect(result.status).toBe(200);

    const after = await fixture.getCase(held.caseId);
    expect(after.status).toBe('WAITING');
    expect(after.version).toBe(held.heldVersion + 1);

    const { rows: resolution } = await admin.query<{
      resolution_authority_ref: string;
      evidence_refs: Array<{ kind: string; ref: string }>;
      actor_account_id: string;
    }>(
      `SELECT resolution_authority_ref, evidence_refs, actor_account_id
         FROM risk_events
        WHERE case_id = $1 AND event_kind = 'RISK_RESOLVED'`,
      [held.caseId]
    );
    expect(resolution).toHaveLength(1);
    expect(resolution[0]!.actor_account_id).toBe(actor.accountId);
    expect(resolution[0]!.evidence_refs).toEqual([
      { kind: 'MESSAGE', ref: held.messageId },
    ]);
    expect(resolution[0]!.resolution_authority_ref).toContain(
      `staff_identity:${seeded.staffIdentityId}`
    );
    expect(resolution[0]!.resolution_authority_ref).toContain(
      `capability_grant:${seeded.capabilityGrantId}`
    );
    expect(resolution[0]!.resolution_authority_ref).toContain(
      `case_assignment:${seeded.caseAssignmentId}`
    );
    expect(resolution[0]!.resolution_authority_ref).toContain(
      `policy:${IDENTITY.policyRef}@${IDENTITY.policyVersion}`
    );

    const { rows: audit } = await admin.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM business_audit_events
        WHERE resource_id = $1 AND event_type = 'CASE_RISK_RESOLVED'`,
      [held.caseId]
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({
      staffIdentityId: seeded.staffIdentityId,
      capabilityGrantId: seeded.capabilityGrantId,
      caseAssignmentId: seeded.caseAssignmentId,
      policyRef: IDENTITY.policyRef,
      policyVersion: IDENTITY.policyVersion,
      ruleRef: IDENTITY.ruleRef,
      ruleVersion: IDENTITY.ruleVersion,
    });

    const { rows: authorityRows } = await admin.query<{
      granted_by_person_id: string;
      assigned_by_person_id: string;
      capability_status: string;
      assignment_status: string;
    }>(
      `SELECT g.granted_by_person_id, ca.assigned_by_person_id,
              g.status AS capability_status, ca.status AS assignment_status
         FROM staff_capability_grants g
         JOIN staff_case_assignments ca ON ca.staff_identity_id = g.staff_identity_id
        WHERE g.id = $1 AND ca.id = $2`,
      [seeded.capabilityGrantId, seeded.caseAssignmentId]
    );
    expect(authorityRows).toEqual([
      {
        granted_by_person_id: owner.personId,
        assigned_by_person_id: owner.personId,
        capability_status: 'ACTIVE',
        assignment_status: 'ACTIVE',
      },
    ]);
  });

  it('denies a valid Staff authority without required Review Evidence', async () => {
    const actor = await fixture.login('no_evidence');
    const held = await createHeldCase();
    await seed(actor, held.caseId);
    await expect(
      resolveAs(actor, held.caseId, held.heldVersion, [])
    ).rejects.toMatchObject({ code: 'SAFETY_REVIEW_EVIDENCE_INVALID' });
    expect((await fixture.getCase(held.caseId)).status).toBe('SAFETY_HOLD');
  });

  it('denies an unapproved or mismatched Safety Policy context', async () => {
    const actor = await fixture.login('wrong_policy');
    const held = await createHeldCase();
    await seed(actor, held.caseId);
    await expect(
      resolveAs(
        actor,
        held.caseId,
        held.heldVersion,
        [{ kind: 'MESSAGE', ref: held.messageId }],
        { ...IDENTITY, ruleVersion: '2' }
      )
    ).rejects.toMatchObject({ code: 'SAFETY_POLICY_CONTEXT_INVALID' });
    expect((await fixture.getCase(held.caseId)).status).toBe('SAFETY_HOLD');
  });

  it('does not auto-resume old work on SAFETY_HOLD -> WAITING', async () => {
    const actor = await fixture.login('no_resume');
    const held = await createHeldCase();
    await seed(actor, held.caseId);
    await resolveAs(actor, held.caseId, held.heldVersion, [
      { kind: 'MESSAGE', ref: held.messageId },
    ]);

    const { rows } = await admin.query<{ event_type: string }>(
      'SELECT event_type FROM case_events WHERE case_id = $1 ORDER BY occurred_at',
      [held.caseId]
    );
    expect(rows.map((row) => row.event_type)).toEqual([
      'CASE_CREATED',
      'CASE_SAFETY_HOLD_ENTERED',
      'CASE_RISK_RESOLVED',
    ]);
  });

  it('keeps Staff tables RLS-forced, runtime-unreadable and function-gated', async () => {
    const { rows: rls } = await admin.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
         FROM pg_class
        WHERE relname IN (
          'staff_identities', 'staff_capability_grants', 'staff_case_assignments'
        )
        ORDER BY relname`
    );
    expect(rls).toHaveLength(3);
    for (const row of rls) {
      expect(row.relrowsecurity, row.relname).toBe(true);
      expect(row.relforcerowsecurity, row.relname).toBe(true);
    }

    const { rows: privileges } = await admin.query<{
      select_identity: boolean;
      insert_identity: boolean;
      select_grant: boolean;
      select_assignment: boolean;
    }>(
      `SELECT
         has_table_privilege('xiaoshuyin_app', 'staff_identities', 'SELECT') AS select_identity,
         has_table_privilege('xiaoshuyin_app', 'staff_identities', 'INSERT') AS insert_identity,
         has_table_privilege('xiaoshuyin_app', 'staff_capability_grants', 'SELECT') AS select_grant,
         has_table_privilege('xiaoshuyin_app', 'staff_case_assignments', 'SELECT') AS select_assignment`
    );
    expect(privileges[0]).toEqual({
      select_identity: false,
      insert_identity: false,
      select_grant: false,
      select_assignment: false,
    });

    const { rows: functions } = await admin.query<{
      context_execute: boolean;
      ref_execute: boolean;
    }>(
      `SELECT
         has_function_privilege(
           'xiaoshuyin_app',
           'app.set_staff_case_context(uuid,uuid,uuid,uuid,text,text,text,text,text)',
           'EXECUTE'
         ) AS context_execute,
         has_function_privilege(
           'xiaoshuyin_app',
           'app.safety_resolution_authority_ref()',
           'EXECUTE'
         ) AS ref_execute`
    );
    expect(functions[0]).toEqual({ context_execute: true, ref_execute: true });

    // The runtime role cannot bypass the gate by querying the authority tables.
    await expect(
      fixture.pool.query('SELECT count(*) FROM staff_identities')
    ).rejects.toMatchObject({ code: '42501' });
  });
});