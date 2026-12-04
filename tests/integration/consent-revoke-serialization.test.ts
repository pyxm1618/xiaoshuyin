/**
 * 001 T074 / FR-021 — lawful Consent -> Formulation/Goal serialization.
 *
 * Business records come from the authenticated API or the existing authorized
 * Common Core service. A v1 consent is only a version dependency here: the
 * Case processes the adult's own message, never the optional under-14 child.
 * No CASE coverage, shared private reply, synthetic grant or model is supplied.
 * The admin connection only observes PostgreSQL and holds a scheduling lock.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import {
  presentProblemFormulation,
  startAssessment,
} from '../../apps/server/api/src/services/problem-formulations.js';
import {
  auth,
  commandHeaders,
  createConsentRequest,
  createFamily,
  createMember,
  grantConsent,
  loginWithLabel,
} from '../setup/api.js';
import { createAdminPool } from '../setup/db.js';
import { createCase } from '../setup/participation.js';

type DependencyOwner = 'GOAL' | 'FORMULATION';
type Winner = 'GOAL_FIRST' | 'REVOKE_FIRST';
interface Waiter {
  pid: number;
  usename: string;
  wait_event: string;
  query: string;
  blockers: number[];
}

describe('T074 lawful Consent revocation serialization', () => {
  let app: FastifyInstance;
  let pool: pg.Pool;
  let admin: pg.Pool;

  beforeAll(async () => {
    const url = new URL(process.env['DATABASE_URL']!);
    url.searchParams.set('options', '-c lock_timeout=8000 -c statement_timeout=10000');
    app = await buildApp({ env: { ...process.env, DATABASE_URL: url.toString() } });
    await app.ready();
    pool = new pg.Pool({ connectionString: url.toString() });
    admin = createAdminPool();
    const { rows: [role] } = await pool.query(
      `SELECT current_user AS name, rolbypassrls, rolsuper
         FROM pg_roles WHERE rolname=current_user`,
    );
    expect(role).toEqual({ name: 'xiaoshuyin_app', rolbypassrls: false, rolsuper: false });
  });

  afterAll(async () => {
    await pool.end();
    await app.close();
    await admin.end();
  });

  async function fixture(dependencyOwner: DependencyOwner, bound: boolean) {
    const label = `t074-${crypto.randomUUID()}`;
    const manager = await loginWithLabel(app, label);
    const family = await createFamily(app, manager.token, label);
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id as string;
    const created = await createCase(app, manager.token, label);
    expect(created.statusCode, created.body).toBe(201);
    const caseId = created.json().id as string;
    const message = await app.inject({
      method: 'POST', url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(manager.token, label),
      payload: { content: 'T074 adult-owned transaction fixture.' },
    });
    expect(message.statusCode, message.body).toBe(201);

    const request = await createConsentRequest(app, manager.token, label);
    expect(request.statusCode, request.body).toBe(201);
    const grant = await grantConsent(app, manager.token, label, request.json().requestId);
    expect(grant.statusCode, grant.body).toBe(201);
    const consentId = grant.json().id as string;
    let childId: string | null = null;
    if (bound) {
      const child = await createMember(app, manager.token, familyId, label, {
        ageBand: 'UNDER_14', ageBandSource: 'GUARDIAN_RELAY', guardianConsentId: consentId,
      });
      expect(child.statusCode, child.body).toBe(201);
      childId = child.json().personId as string;
    }

    const actor = { accountId: manager.accountId, personId: manager.personId };
    const started = await startAssessment(pool, {
      actor, familyId, caseId, expectedCaseVersion: created.json().version,
      idempotencyKey: `t074-start-${crypto.randomUUID()}`,
    });
    expect(started.status).toBe(200);
    const evidence = { type: 'DIALOGUE_MESSAGE' as const, id: message.json().id as string };
    const consent = { type: 'CONSENT' as const, id: consentId, version: 1 };
    const presented = await presentProblemFormulation(pool, {
      actor, familyId, caseId, expectedCaseVersion: started.body.caseVersion,
      idempotencyKey: `t074-present-${crypto.randomUUID()}`,
      content: {
        primaryProblem: { text: 'T074 transaction fixture', evidenceRefs: [evidence] },
        keyFactors: [], evidenceRefs: [evidence], unknowns: [], conflicts: [],
        sceneFit: 'family_common_core', alternativeExplanations: [],
        reassessmentConditions: [{ text: 'Review changed source authority.' }],
        exitConditions: [],
        dependencyRefs: [
          { type: 'EVIDENCE', evidence },
          ...(dependencyOwner === 'FORMULATION' ? [consent] : []),
        ],
      },
    });
    expect(presented.status, JSON.stringify(presented.body)).toBe(200);
    const formulation = presented.body.current!;
    const confirmed = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/problem-formulations/${formulation.version}/confirm`,
      headers: {
        ...commandHeaders(manager.token, label),
        'if-match': `"case-v${presented.body.caseVersion}"`,
      },
      payload: {},
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const payload = {
      operation: 'SAVE', problemFormulationId: formulation.id,
      problemFormulationVersion: formulation.version, baselineRefs: [evidence],
      targetDescription: 'T074 adult-owned Goal', observationMethod: 'Record the adult action.',
      observationWindow: '14 days', protectiveConditions: ['Keep private sources private.'],
      parentActions: ['Record the adult action.'], reviewPoint: 'After 14 days.',
      dependencyRefs: [...formulation.dependencyRefs, ...(dependencyOwner === 'GOAL' ? [consent] : [])],
      participantResponsibilities: [],
    };
    const saved = await app.inject({
      method: 'POST', url: `/api/v1/cases/${caseId}/goals`,
      headers: {
        ...commandHeaders(manager.token, label),
        'if-match': `"case-v${confirmed.json().caseVersion}"`,
      },
      payload,
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const goal = saved.json();
    expect(goal).toMatchObject({ goalVersion: 1, confirmationState: 'UNCONFIRMED', phase: 'GOALS' });
    const goalRequest = {
      method: 'POST' as const, url: `/api/v1/cases/${caseId}/goals`,
      headers: {
        ...commandHeaders(manager.token, label), 'if-match': `"case-v${goal.caseVersion}"`,
      },
      payload: { ...payload, targetDescription: 'T074 next adult-owned Goal' },
    };
    const revokeRequest = {
      method: 'POST' as const, url: `/api/v1/consents/${consentId}/revoke`,
      headers: commandHeaders(manager.token, label), payload: {},
    };
    return { manager, familyId, caseId, consentId, childId, formulation, goal, goalRequest, revokeRequest };
  }

  async function waitForBackend(blockers: number[], exclude?: number): Promise<Waiter> {
    return vi.waitFor(async () => {
      const { rows } = await admin.query<Waiter>(
        `SELECT pid,usename,wait_event,query,pg_blocking_pids(pid) AS blockers
           FROM pg_stat_activity
          WHERE usename='xiaoshuyin_app' AND $1::int[] && pg_blocking_pids(pid)
            AND pid IS DISTINCT FROM $2::int`,
        [blockers, exclude ?? null],
      );
      expect(rows).toHaveLength(1);
      return rows[0]!;
    }, { interval: 20, timeout: 3000 });
  }

  async function observeCompletion(
    first: ReturnType<typeof app.inject>,
    second: ReturnType<typeof app.inject>,
    firstWaiter: Waiter,
    secondWaiter: Waiter,
  ) {
    let settled = false;
    const completed = Promise.all([first, second]).finally(() => { settled = true; });
    const cycle = await vi.waitFor(async () => {
      if (settled) return [];
      const { rows } = await admin.query<Waiter>(
        `SELECT pid,usename,wait_event,query,pg_blocking_pids(pid) AS blockers
           FROM pg_stat_activity WHERE pid=ANY($1::int[])`,
        [[firstWaiter.pid, secondWaiter.pid]],
      );
      if (rows.length === 2 && rows.every(row =>
        row.blockers.includes(row.pid === firstWaiter.pid ? secondWaiter.pid : firstWaiter.pid))) return rows;
      throw new Error('Waiting for completion or a real PostgreSQL wait cycle');
    }, { interval: 20, timeout: 3000 });
    return { results: await completed, cycle };
  }

  async function runInObservedOrder(f: Awaited<ReturnType<typeof fixture>>, winner: Winner) {
    const barrier = await admin.connect();
    let first: ReturnType<typeof app.inject> | undefined;
    let second: ReturnType<typeof app.inject> | undefined;
    try {
      await barrier.query('BEGIN');
      if (winner === 'GOAL_FIRST') {
        await barrier.query('SELECT id FROM goals WHERE goal_id=$1 AND version=1 FOR UPDATE', [f.goal.goalId]);
      } else {
        await barrier.query('SELECT id FROM consent_records WHERE id=$1 FOR UPDATE', [f.consentId]);
      }
      const { rows: [gate] } = await barrier.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      first = app.inject(winner === 'GOAL_FIRST' ? f.goalRequest : f.revokeRequest);
      const firstWaiter = await waitForBackend([gate!.pid]);
      second = app.inject(winner === 'GOAL_FIRST' ? f.revokeRequest : f.goalRequest);
      const secondWaiter = await waitForBackend([gate!.pid, firstWaiter.pid], firstWaiter.pid);
      await barrier.query('COMMIT');

      const { results, cycle } = await observeCompletion(first, second, firstWaiter, secondWaiter);
      console.info('T074_LOCK_TRACE', JSON.stringify({
        winner, bound: f.childId !== null, firstWaiter, secondWaiter, cycle,
        statuses: results.map(result => result.statusCode),
      }));
      expect(cycle).toEqual([]);
      expect(secondWaiter.query).toMatch(/FROM families.*FOR UPDATE/s);
      return winner === 'GOAL_FIRST'
        ? [results[1]!, results[0]!] as const : [results[0]!, results[1]!] as const;
    } finally {
      await barrier.query('ROLLBACK').finally(() => barrier.release());
      await Promise.allSettled([first, second]);
    }
  }

  const races = (['GOAL', 'FORMULATION'] as const).flatMap(dependencyOwner =>
    [false, true].flatMap(bound =>
      (['GOAL_FIRST', 'REVOKE_FIRST'] as const).map(winner => ({ dependencyOwner, bound, winner }))));

  it.each(races)('serializes $winner (dependency=$dependencyOwner, bound=$bound) without a deadlock', async ({ dependencyOwner, bound, winner }) => {
    const f = await fixture(dependencyOwner, bound);
    const [revoked, saved] = await runInObservedOrder(f, winner);
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect(revoked.json()).toMatchObject({ decision: 'REVOKED', version: 2, supersedesId: f.consentId });
    expect(saved.statusCode, saved.body).toBe(winner === 'GOAL_FIRST' ? 201 : 409);
    if (winner === 'REVOKE_FIRST') {
      expect(saved.json().code).toBe(dependencyOwner === 'FORMULATION' ? 'CASE_PHASE_CONFLICT' : 'CONSENT_BLOCKED');
      const receipts = await admin.query(
        'SELECT id FROM idempotency_keys WHERE actor_account_id=$1 AND idempotency_key=$2',
        [f.manager.accountId, f.goalRequest.headers['idempotency-key']],
      );
      expect(receipts.rows).toEqual([]);
    }
    const { rows: goals } = await admin.query(
      `SELECT version,lifecycle_status,confirmation_state,review_state
         FROM goals WHERE goal_id=$1 ORDER BY version`, [f.goal.goalId],
    );
    expect(goals).toEqual(winner === 'GOAL_FIRST' ? [
      { version: 1, lifecycle_status: 'SUPERSEDED', confirmation_state: 'UNCONFIRMED', review_state: 'CURRENT' },
      { version: 2, lifecycle_status: 'ACTIVE', confirmation_state: 'UNCONFIRMED', review_state: 'NEEDS_REVIEW' },
    ] : [
      { version: 1, lifecycle_status: 'ACTIVE', confirmation_state: 'UNCONFIRMED', review_state: 'NEEDS_REVIEW' },
    ]);
    const { rows: formulations } = await admin.query(
      'SELECT status,review_state FROM problem_formulations WHERE case_id=$1', [f.caseId],
    );
    expect(formulations).toEqual([{
      status: 'CONFIRMED', review_state: dependencyOwner === 'FORMULATION' ? 'NEEDS_REVIEW' : 'CURRENT',
    }]);
    if (f.childId) {
      const { rows: [profile] } = await admin.query(
        'SELECT guardian_consent_record_id,guardian_consent_version FROM person_compliance_profiles WHERE person_id=$1',
        [f.childId],
      );
      expect(profile).toEqual({ guardian_consent_record_id: revoked.json().id, guardian_consent_version: 2 });
    }
    const replay = await app.inject(f.revokeRequest);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(revoked.json());
    const after = await app.inject({
      ...f.goalRequest,
      headers: {
        ...commandHeaders(f.manager.token, 't074-after'),
        'if-match': `"case-v${winner === 'GOAL_FIRST' ? saved.json().caseVersion : f.goal.caseVersion}"`,
      },
    });
    expect(after.statusCode, after.body).toBe(409);
    const current = await app.inject({
      method: 'GET', url: `/api/v1/cases/${f.caseId}/problem-formulations/current`, headers: auth(f.manager.token),
    });
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json().current === null).toBe(dependencyOwner === 'FORMULATION');
  });

  it('does not deadlock against lawful first binding of the same unbound consent', async () => {
    const f = await fixture('GOAL', false);
    const pause = `t074_binding_${crypto.randomUUID().replaceAll('-', '')}`;
    const barrier = await admin.connect();
    let binding: ReturnType<typeof app.inject> | undefined;
    let revocation: ReturnType<typeof app.inject> | undefined;
    await admin.query(`
      CREATE FUNCTION ${pause}() RETURNS trigger LANGUAGE plpgsql AS $pause$
      BEGIN
        IF NEW.family_id='${f.familyId}'::uuid AND NEW.person_id<>'${f.manager.personId}'::uuid THEN
          PERFORM pg_advisory_xact_lock(hashtextextended('${pause}',0));
        END IF;
        RETURN NEW;
      END $pause$;
      CREATE TRIGGER ${pause} BEFORE INSERT ON family_members
        FOR EACH ROW EXECUTE FUNCTION ${pause}();
    `);
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [pause]);
      const { rows: [gate] } = await barrier.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      binding = createMember(app, f.manager.token, f.familyId, 't074-binding-race', {
        ageBand: 'UNDER_14', ageBandSource: 'GUARDIAN_RELAY', guardianConsentId: f.consentId,
      });
      const firstWaiter = await waitForBackend([gate!.pid]);
      revocation = app.inject(f.revokeRequest);
      const secondWaiter = await waitForBackend([firstWaiter.pid]);
      await barrier.query('COMMIT');
      const { results, cycle } = await observeCompletion(binding, revocation, firstWaiter, secondWaiter);
      console.info('T074_BINDING_LOCK_TRACE', JSON.stringify({
        firstWaiter, secondWaiter, cycle, statuses: results.map(result => result.statusCode),
      }));
      expect(cycle).toEqual([]);
      expect(results[0]!.statusCode, results[0]!.body).toBe(201);
      expect(results[1]!.statusCode, results[1]!.body).toBe(200);
      const { rows: [profile] } = await admin.query(
        'SELECT guardian_consent_record_id,guardian_consent_version FROM person_compliance_profiles WHERE person_id=$1',
        [results[0]!.json().personId],
      );
      expect(profile).toEqual({ guardian_consent_record_id: results[1]!.json().id, guardian_consent_version: 2 });
    } finally {
      await barrier.query('ROLLBACK').finally(() => barrier.release());
      await Promise.allSettled([binding, revocation]);
      await admin.query(`DROP TRIGGER ${pause} ON family_members; DROP FUNCTION ${pause}()`);
    }
  });
});
