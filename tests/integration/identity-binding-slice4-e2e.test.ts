/**
 * T122 / T123 — Full Case C end-to-end against real Slice 4 runtime.
 *
 * Chain under test (no mock invitation lifecycle, no fake participation
 * table, no test-only replacement truth):
 *
 *   real Slice 4 invitation token
 *   -> Slice 5 invitation-aware bootstrap (production Slice4InvitationPort)
 *   -> candidate confirmation + second-party confirmation
 *   -> binding COMMITTED
 *   -> explicit Slice 4 accept
 *   -> participation ACTIVE
 *
 * T123 boundary: identity success never grants participation. PENDING and
 * TERMINAL bindings leave active participation at 0; even COMMITTED still
 * requires the explicit Slice 4 accept.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auth, createFamily, loginWithLabel } from '../setup/api.js';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Slice4InvitationPort } from '../../apps/server/api/src/identity-binding/invitation-slice4-adapter.js';
import type { InvitationResolutionPort } from '../../apps/server/api/src/identity-binding/invitation-port.js';
import {
  bootstrap,
  candidateSession,
  candidateStatus,
  confirmerDecision,
  personAccountId,
  startBinding,
  type BindingRuntime,
  type TargetFixture,
} from '../setup/identity-binding.js';
import {
  acceptInvite,
  addBoundAdultNonManagerToFamily,
  buildParticipationApp,
  createCase,
  createParticipationFixture,
  getParticipation,
  invite,
  lookupInvite,
  type ParticipationFixture,
  type ParticipationHarness,
} from '../setup/participation.js';

interface CaseCInvitation {
  fixture: ParticipationFixture;
  target: TargetFixture;
  participationId: string;
  invitationToken: string;
}

let h: ParticipationHarness;
let runtime: BindingRuntime;

beforeAll(async () => {
  // No injected invitation port: the app uses the production Slice 4 adapter.
  h = await buildParticipationApp();
  runtime = { app: h.app as FastifyInstance, admin: h.admin };
});

afterAll(async () => {
  await h.close();
});

async function createCaseCInvitation(label: string): Promise<CaseCInvitation> {
  const fixture = await createParticipationFixture(h, label, {
    target: 'member',
    ageBand: 'MINOR_14_17',
  });
  const created = await invite(
    h.app,
    fixture.manager.token,
    fixture.caseId,
    fixture.targetPersonId,
    `${label}-invite-${randomUUID()}`
  );
  expect(created.statusCode).toBe(201);
  const participationId = created.json().participationId as string;
  const invitationToken = created.json().inviteToken as string;
  return {
    fixture,
    target: {
      guardian: fixture.manager,
      familyId: fixture.familyId,
      targetPersonId: fixture.targetPersonId,
      invitationToken,
      participationId,
    },
    participationId,
    invitationToken,
  };
}

async function participationRow(participationId: string) {
  const { rows } = await h.admin.query(
    'SELECT state FROM case_participants WHERE id = $1',
    [participationId]
  );
  return rows[0] as { state: string } | undefined;
}

async function activeParticipationCount(personId: string): Promise<number> {
  const { rows } = await h.admin.query(
    `SELECT count(*)::int AS n FROM case_participants
      WHERE person_id = $1 AND state = 'ACTIVE'`,
    [personId]
  );
  return rows[0].n as number;
}

async function attemptRow(attemptId: string) {
  const { rows } = await h.admin.query(
    'SELECT state, terminal_reason FROM binding_attempts WHERE id = $1',
    [attemptId]
  );
  return rows[0] as { state: string; terminal_reason: string | null } | undefined;
}

async function bindingSafetySnapshot(personId: string) {
  const { rows } = await h.admin.query(
    `SELECT
       (SELECT count(*)::int FROM family_members WHERE person_id = $1) AS memberships,
       (SELECT count(*)::int FROM consent_records WHERE bound_person_id = $1) AS consents,
       (SELECT guardian_person_id::text FROM person_compliance_profiles WHERE person_id = $1) AS guardian`,
    [personId]
  );
  return rows[0];
}

describe('T122 — full Case C E2E: invitation -> binding -> explicit accept', () => {
  it('binds a real invited Person and leaves participation PENDING until Slice 4 accept', async () => {
    const c = await createCaseCInvitation('t122-case-c');
    expect(await personAccountId(runtime, c.target.targetPersonId)).toBeNull();
    expect((await lookupInvite(h.app, c.invitationToken)).statusCode).toBe(200);
    expect((await participationRow(c.participationId))?.state).toBe('PENDING');
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(0);
    const before = await bindingSafetySnapshot(c.target.targetPersonId);

    const { contextToken, attemptId } = await startBinding(
      runtime,
      c.target,
      `t122_case_c_${randomUUID()}`
    );

    // CANDIDATE AFFIRM alone: attempt pending, no Account, no ACTIVE.
    expect(await personAccountId(runtime, c.target.targetPersonId)).toBeNull();
    expect((await attemptRow(attemptId))?.state).toBe('PENDING');
    expect((await participationRow(c.participationId))?.state).toBe('PENDING');
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(0);
    expect((await candidateStatus(runtime, contextToken)).json().binding)
      .toBe('NOT_COMPLETED');

    // Second-party confirmation commits the binding only.
    const confirmed = await confirmerDecision(
      runtime,
      c.fixture.manager.token,
      attemptId,
      { personId: c.target.targetPersonId, decision: 'AFFIRM' }
    );
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().state).toBe('COMMITTED');

    const boundAccountId = await personAccountId(runtime, c.target.targetPersonId);
    expect(boundAccountId).not.toBeNull();
    // No P2: binding creates an Account link, never a second Person.
    const p2 = await h.admin.query(
      'SELECT count(*)::int AS n FROM persons WHERE created_by_account_id = $1',
      [boundAccountId]
    );
    expect(p2.rows[0].n).toBe(0);

    // Binding is not participation and grants no family / guardian / consent.
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(0);
    expect((await participationRow(c.participationId))?.state).toBe('PENDING');
    expect(await bindingSafetySnapshot(c.target.targetPersonId)).toEqual(before);

    // The newly bound Person can exchange the binding session, but the
    // participation is still explicitly PENDING.
    const session = await candidateSession(runtime, contextToken);
    expect(session.statusCode).toBe(200);
    expect(session.json().binding).toBe('COMMITTED');
    const sessionToken = session.json().sessionToken as string;
    const pending = await getParticipation(h.app, sessionToken, c.participationId);
    expect(pending.statusCode).toBe(200);
    expect(pending.json().state).toBe('PENDING');
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(0);

    // Explicit Slice 4 accept is the only path to ACTIVE.
    const accepted = await acceptInvite(
      h.app,
      sessionToken,
      c.invitationToken,
      `t122-accept-${randomUUID()}`
    );
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().state).toBe('ACTIVE');
    expect((await participationRow(c.participationId))?.state).toBe('ACTIVE');
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(1);
  });
});

describe('REM2-006 — Gate 2 production invitation concurrency barrier', () => {
  it('holds the Slice 4 invitation row lock through the final binding commit', async () => {
    const c = await createCaseCInvitation('rem2-gate2-lock');
    const { attemptId } = await startBinding(
      runtime,
      c.target,
      `rem2_gate2_lock_${randomUUID()}`
    );

    let signalLocked!: () => void;
    const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
    let releaseLock!: () => void;
    const release = new Promise<void>((resolve) => { releaseLock = resolve; });
    const production = new Slice4InvitationPort();
    const barrierPort: InvitationResolutionPort = {
      resolveByToken: (tx, token) => production.resolveByToken(tx, token),
      async resolveByParticipationId(tx, participationId) {
        // Production resolver performs SELECT ... FOR SHARE. Pause only after
        // it returns so Transaction B races inside the actual Gate 2 commit
        // window while Transaction A still owns a row lock that blocks UPDATE.
        const result = await production.resolveByParticipationId(tx, participationId);
        signalLocked();
        await release;
        return result;
      },
    };
    const barrierHarness = await buildParticipationApp(barrierPort);
    const barrierRuntime: BindingRuntime = {
      app: barrierHarness.app as FastifyInstance,
      admin: barrierHarness.admin,
    };
    const mutator = await h.admin.connect();

    try {
      const commitResponse = confirmerDecision(
        barrierRuntime,
        c.fixture.manager.token,
        attemptId,
        { personId: c.target.targetPersonId, decision: 'AFFIRM' }
      );
      await locked;

      await mutator.query('BEGIN');
      await mutator.query("SET LOCAL lock_timeout = '500ms'");
      let lockError: unknown = null;
      try {
        await mutator.query(
          `UPDATE case_participants
              SET state='DECLINED', declined_at=now(), updated_at=now()
            WHERE id=$1`,
          [c.participationId]
        );
      } catch (error) {
        lockError = error;
      }
      expect((lockError as { code?: string } | null)?.code).toBe('55P03');
      await mutator.query('ROLLBACK');

      releaseLock();
      const committed = await commitResponse;
      expect(committed.statusCode).toBe(200);
      expect(committed.json().state).toBe('COMMITTED');
      expect((await participationRow(c.participationId))?.state).toBe('PENDING');
      expect(await personAccountId(runtime, c.target.targetPersonId)).not.toBeNull();
    } finally {
      // Always release Transaction A if an assertion above fails, otherwise
      // teardown would wait forever on the intentionally paused commit.
      releaseLock();
      await mutator.query('ROLLBACK').catch(() => undefined);
      mutator.release();
      await barrierHarness.close();
    }
  });
});

describe('T123 — joint binding / participation state acceptance', () => {
  it('PENDING binding: zero active participation and invitation token alone is not identity', async () => {
    const c = await createCaseCInvitation('t123-pending');
    await startBinding(runtime, c.target, `t123_pending_${randomUUID()}`);

    expect((await attemptRow(
      (await h.admin.query(
        'SELECT id FROM binding_attempts WHERE target_person_id = $1 ORDER BY created_at DESC LIMIT 1',
        [c.target.targetPersonId]
      )).rows[0].id
    ))?.state).toBe('PENDING');
    expect((await participationRow(c.participationId))?.state).toBe('PENDING');
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(0);
    expect(await personAccountId(runtime, c.target.targetPersonId)).toBeNull();

    // Possessing the invitation token is not identity proof: a non-target
    // Account is rejected generically and the invitation state is unchanged.
    const denied = await acceptInvite(
      h.app,
      c.fixture.manager.token,
      c.invitationToken,
      `t123-pending-unauthorized-${randomUUID()}`
    );
    expect(denied.statusCode).toBe(404);
    expect(denied.json().code).toBe('PARTICIPATION_NOT_FOUND');
    expect((await participationRow(c.participationId))?.state).toBe('PENDING');
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(0);
  });

  it('TERMINAL binding: zero active participation and invitation lifecycle untouched', async () => {
    const c = await createCaseCInvitation('t123-terminal');
    const { attemptId } = await startBinding(
      runtime,
      c.target,
      `t123_terminal_${randomUUID()}`
    );

    const rejected = await confirmerDecision(
      runtime,
      c.fixture.manager.token,
      attemptId,
      { personId: c.target.targetPersonId, decision: 'REJECT' }
    );
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().state).toBe('TERMINAL');

    const attempt = await attemptRow(attemptId);
    expect(attempt?.state).toBe('TERMINAL');
    expect(attempt?.terminal_reason).toBe('RECOGNITION_REJECTED');

    expect(await personAccountId(runtime, c.target.targetPersonId)).toBeNull();
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(0);
    // Binding attempt failure must not decline / expire / withdraw Slice 4.
    expect((await participationRow(c.participationId))?.state).toBe('PENDING');
    expect((await lookupInvite(h.app, c.invitationToken)).statusCode).toBe(200);
  });

  it('COMMITTED binding still requires explicit accept (no silent participation grant)', async () => {
    const c = await createCaseCInvitation('t123-committed');
    const { contextToken, attemptId } = await startBinding(
      runtime,
      c.target,
      `t123_committed_${randomUUID()}`
    );
    const confirmed = await confirmerDecision(
      runtime,
      c.fixture.manager.token,
      attemptId,
      { personId: c.target.targetPersonId, decision: 'AFFIRM' }
    );
    expect(confirmed.json().state).toBe('COMMITTED');

    expect(await personAccountId(runtime, c.target.targetPersonId)).not.toBeNull();
    expect((await participationRow(c.participationId))?.state).toBe('PENDING');
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(0);

    const session = await candidateSession(runtime, contextToken);
    expect(session.statusCode).toBe(200);
    expect(session.json().binding).toBe('COMMITTED');
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(0);

    const accepted = await acceptInvite(
      h.app,
      session.json().sessionToken as string,
      c.invitationToken,
      `t123-accept-${randomUUID()}`
    );
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().state).toBe('ACTIVE');
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(1);
  });

  it('an unbound candidate cannot accept through bootstrap without a committed binding', async () => {
    const c = await createCaseCInvitation('t123-unbound');
    const boot = await bootstrap(
      runtime,
      c.invitationToken,
      `t123_unbound_${randomUUID()}`,
      `t123-bootstrap-${randomUUID()}`
    );
    expect(boot.statusCode).toBe(200);
    expect(boot.json().binding).toBe('NOT_COMPLETED');

    // The pending context is a transport credential, not a session.
    const denied = await acceptInvite(
      h.app,
      boot.json().pendingContextToken as string,
      c.invitationToken,
      `t123-unbound-accept-${randomUUID()}`
    );
    expect(denied.statusCode).toBe(401);
    expect((await participationRow(c.participationId))?.state).toBe('PENDING');
    expect(await activeParticipationCount(c.target.targetPersonId)).toBe(0);
  });
});
it('discovers only current own ACTIVE IDs after a Case C child logs in again, then supports the existing exit', async () => {
  const c = await createCaseCInvitation('self-active-reentry');
  const childCode = `self_active_reentry_${randomUUID()}`;
  const { contextToken, attemptId } = await startBinding(runtime, c.target, childCode);
  const origin = await h.app.listen({ host: '127.0.0.1', port: 0 });
  async function request(path: string, token?: string, method = 'GET', payload?: object) {
    return fetch(origin + '/api/v1' + path, {
      method,
      headers: { ...(token ? auth(token) : {}), ...(payload ? { 'content-type': 'application/json' } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
  }
  const discovery = '/participations/self/active';
  expect((await request(discovery)).status).toBe(401);
  expect((await request(discovery, contextToken)).status).toBe(401);
  const confirmed = await confirmerDecision(runtime, c.fixture.manager.token, attemptId, {
    personId: c.target.targetPersonId, decision: 'AFFIRM',
  });
  expect(confirmed.json().state).toBe('COMMITTED');
  const initial = await candidateSession(runtime, contextToken);
  expect(initial.statusCode).toBe(200);
  const oldToken = initial.json().sessionToken as string;
  expect(await (await request(discovery, oldToken)).json()).toEqual({ participationIds: [] });
  expect((await acceptInvite(h.app, oldToken, c.invitationToken)).json().state).toBe('ACTIVE');

  const secondCase = await createCase(h.app, c.fixture.manager.token, 'self-active-case-b');
  expect(secondCase.statusCode).toBe(201);
  const second = await invite(h.app, c.fixture.manager.token, secondCase.json().id, c.target.targetPersonId);
  expect(second.statusCode).toBe(201);
  expect((await acceptInvite(h.app, oldToken, second.json().inviteToken)).json().state).toBe('ACTIVE');

  expect((await request('/auth/logout', oldToken, 'POST')).status).toBe(204);
  expect((await request(discovery, oldToken)).status).toBe(401);
  const login = await request('/auth/wechat', undefined, 'POST', { code: childCode });
  expect(login.status).toBe(200);
  const { person, sessionToken } = await login.json();
  expect(person.id).toBe(c.target.targetPersonId);
  expect(sessionToken).not.toBe(oldToken);

  const unrelated = await loginWithLabel(h.app, `self-active-other-${randomUUID()}`);
  const unrelatedFamily = await createFamily(h.app, unrelated.token, 'self-active-other-family');
  expect(unrelatedFamily.statusCode).toBe(201);
  expect(unrelatedFamily.json().id).not.toBe(c.fixture.familyId);
  const peer = await addBoundAdultNonManagerToFamily(h, c.fixture.familyId, 'self-active-peer');
  for (const token of [c.fixture.manager.token, unrelated.token, peer.token]) {
    const result = await request(discovery, token);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ participationIds: [] });
  }

  async function readSnapshot() {
    const { rows } = await h.admin.query(
      `SELECT
         (SELECT jsonb_agg(to_jsonb(cp) ORDER BY cp.id) FROM case_participants cp WHERE cp.person_id = $1) AS participations,
         (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM business_audit_events e WHERE e.family_id = $2) AS audit,
         (SELECT account_id FROM persons WHERE id = $1) AS bound_account,
         (SELECT count(*) FROM idempotency_keys WHERE actor_account_id = $3) AS idempotency_count`,
      [person.id, c.fixture.familyId, await personAccountId(runtime, person.id)]
    );
    return rows[0];
  }
  const beforeDiscovery = await readSnapshot();
  const discovered = await request(discovery, sessionToken);
  expect(discovered.status).toBe(200);
  expect(discovered.headers.get('cache-control')).toBe('private, no-store');
  const { participationIds, ...unexpected } = await discovered.json();
  expect(unexpected).toEqual({});
  expect(new Set(participationIds)).toEqual(new Set([c.participationId, second.json().participationId]));
  expect(participationIds).toHaveLength(2);
  expect(await readSnapshot()).toEqual(beforeDiscovery);

  const retrievedId = participationIds.find((id: string) => id === c.participationId);
  const withdraw = await request(`/participations/${retrievedId}/withdraw`, sessionToken, 'POST', {
    idempotencyKey: 'self-active-reentry-withdraw',
  });
  expect(withdraw.status).toBe(200);
  const withdrawn = await withdraw.json();
  expect(withdrawn).toMatchObject({ id: retrievedId, state: 'WITHDRAWN' });
  expect(withdrawn.acceptedAt).toBeTruthy();
  expect(withdrawn.withdrawnAt).toBeTruthy();
  const { rows: audits } = await h.admin.query(
    `SELECT actor_account_id, metadata FROM business_audit_events
      WHERE event_type = 'PARTICIPATION_WITHDRAWN' AND resource_id = $1`,
    [retrievedId]
  );
  expect(audits).toEqual([{
    actor_account_id: beforeDiscovery.bound_account,
    metadata: { caseId: c.fixture.caseId, personId: person.id, fromState: 'ACTIVE', toState: 'WITHDRAWN' },
  }]);
  expect(await (await request(`/participations/${retrievedId}`, sessionToken)).json()).toEqual(withdrawn);
  expect(await (await request(discovery, sessionToken)).json()).toEqual({
    participationIds: [second.json().participationId],
  });
}, 30_000);
