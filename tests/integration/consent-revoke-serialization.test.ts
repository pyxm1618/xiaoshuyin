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
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import {
  assignConflictGroup,
  lockFamilyForPrimaryDecision,
  recordStatement,
  type ConflictGroupRef,
} from '../../packages/domain/src/index.js';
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

  async function recordAdultSource(
    manager: { accountId: string; personId: string },
    familyId: string,
    caseId: string,
    messageId: string,
    content: string,
  ): Promise<ConflictGroupRef> {
    const context = {
      familyId, caseId, actorAccountId: manager.accountId,
      actorPersonId: manager.personId, purpose: 'FAMILY_MANAGEMENT' as const,
    };
    const recorded = await withRlsTransaction(pool, {
      familyId, accountId: manager.accountId, personId: manager.personId, purpose: context.purpose,
    }, tx => recordStatement(tx, context, {
      subjectPersonId: manager.personId, sourceKind: 'SELF_STATEMENT', sourcePersonId: manager.personId,
      sourceMessageId: messageId, occurredTimeState: 'UNKNOWN', occurredAt: null,
      validFrom: null, validUntil: null, confirmationStatus: 'UNCONFIRMED', supersedesId: null, content,
    }));
    return { kind: 'ASSERTION', id: recorded.id };
  }

  async function fixture(dependencyOwner: DependencyOwner, bound: boolean, conflictSource = false) {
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
    const conflictRefs: ConflictGroupRef[] = [];
    if (conflictSource) {
      for (const suffix of ['one', 'two']) {
        conflictRefs.push(await recordAdultSource(
          manager, familyId, caseId, message.json().id,
          `T074 adult-owned conflict scheduling source ${suffix}.`,
        ));
      }
    }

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
    const evidence = conflictSource
      ? { type: 'ASSERTION' as const, id: conflictRefs[0]!.id }
      : { type: 'DIALOGUE_MESSAGE' as const, id: message.json().id as string };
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
      operation: 'SAVE', clarification: {"statementVersion":"PERSONAL_GOAL_V2","intent":"OBSERVABLE_CHANGE","observableChange":"T074 adult-owned Goal","reduction":"NO","protections":{"sleep":{"kind":"PROVIDED","index":1,"condition":"Usual bedtime stays unchanged.","caregiverAction":"I stop my own prompt before bedtime.","observation":"Record usual bedtime."},"necessaryLearningOrContact":{"kind":"PROVIDED","index":2,"condition":"Necessary learning and family contact stay available.","caregiverAction":"I keep essential access available.","observation":"Check whether an essential contact or task was missed."},"familyConflict":{"kind":"PROVIDED","index":3,"condition":"Pause discussion when disagreement escalates.","caregiverAction":"I pause my own discussion when conflict increases.","observation":"Record whether we stopped the discussion as agreed."}}} as const, problemFormulationId: formulation.id,
      problemFormulationVersion: formulation.version, baselineRefs: [evidence],
      targetDescription: 'T074 adult-owned Goal', observationMethod: 'Record the adult action.',
      observationWindow: '14 days', protectiveConditions: ['Keep private sources private.', 'Usual bedtime stays unchanged.', 'Necessary learning and family contact stay available.', 'Pause discussion when disagreement escalates.'],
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
    return {
      manager, familyId, caseId, consentId, childId, formulation, goal, goalRequest, revokeRequest,
      conflictRefs, messageId: message.json().id as string,
    };
  }

  type LawfulFixture = Awaited<ReturnType<typeof fixture>>;

  function conflictContext(f: LawfulFixture) {
    return {
      familyId: f.familyId, caseId: f.caseId, actorAccountId: f.manager.accountId,
      actorPersonId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT' as const,
    };
  }

  function conflictTransactionContext(f: LawfulFixture) {
    return {
      familyId: f.familyId, accountId: f.manager.accountId,
      personId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT',
    };
  }

  function conflictCall(f: LawfulFixture, refs = f.conflictRefs, context = conflictContext(f)) {
    return withRlsTransaction(pool, conflictTransactionContext(f), tx => assignConflictGroup(tx, context, refs));
  }

  async function conflictSnapshot(f: LawfulFixture) {
    return {
      state: await snapshot(f),
      assertions: (await admin.query('SELECT * FROM assertions WHERE case_id=$1 ORDER BY id', [f.caseId])).rows,
      cases: (await admin.query('SELECT * FROM cases WHERE id=$1', [f.caseId])).rows,
    };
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

  async function snapshot(f: Awaited<ReturnType<typeof fixture>>) {
    const { rows: [state] } = await admin.query(
      `SELECT
        (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM consent_records c WHERE c.family_id=$1) AS consents,
        (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.person_id) FROM person_compliance_profiles p
          JOIN family_members m ON m.person_id=p.person_id WHERE m.family_id=$1) AS profiles,
        (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM problem_formulations p WHERE p.family_id=$1) AS formulations,
        (SELECT jsonb_agg(to_jsonb(g) ORDER BY g.id) FROM goals g WHERE g.family_id=$1) AS goals,
        (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM dialogue_messages m WHERE m.family_id=$1) AS messages,
        (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM business_audit_events a WHERE a.family_id=$1) AS audits,
        (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM idempotency_keys k WHERE k.actor_account_id=$2) AS receipts`,
      [f.familyId, f.manager.accountId],
    );
    return state;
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
      expect(secondWaiter.query).toMatch(/FROM families.*FOR UPDATE/s);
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

  it('rejects first binding after revoke wins, without a Person, profile, membership or receipt', async () => {
    const f = await fixture('GOAL', false);
    const effects = () => admin.query(
      `SELECT
        (SELECT count(*)::int FROM persons WHERE created_by_account_id=$1) AS persons,
        (SELECT count(*)::int FROM family_members WHERE family_id=$2) AS members,
        (SELECT count(*)::int FROM person_compliance_profiles p JOIN family_members m
          ON m.person_id=p.person_id WHERE m.family_id=$2) AS profiles,
        (SELECT count(*)::int FROM business_audit_events WHERE family_id=$2 AND event_type='MEMBER_CREATED') AS member_audits`,
      [f.manager.accountId, f.familyId],
    );
    const before = (await effects()).rows;
    const bindingRequest = {
      method: 'POST' as const, url: `/api/v1/families/${f.familyId}/members`,
      headers: commandHeaders(f.manager.token, 't074-revoke-first-binding'),
      payload: { ageBand: 'UNDER_14', ageBandSource: 'GUARDIAN_RELAY', guardianConsentId: f.consentId },
    };
    const barrier = await admin.connect();
    let revocation: ReturnType<typeof app.inject> | undefined;
    let binding: ReturnType<typeof app.inject> | undefined;
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT id FROM consent_records WHERE id=$1 FOR UPDATE', [f.consentId]);
      const { rows: [gate] } = await barrier.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      revocation = app.inject(f.revokeRequest);
      const firstWaiter = await waitForBackend([gate!.pid]);
      binding = app.inject(bindingRequest);
      const secondWaiter = await waitForBackend([firstWaiter.pid]);
      await barrier.query('COMMIT');
      const { results, cycle } = await observeCompletion(revocation, binding, firstWaiter, secondWaiter);
      console.info('T074_BINDING_REVOKE_FIRST_TRACE', JSON.stringify({
        firstWaiter, secondWaiter, cycle, statuses: results.map(result => result.statusCode),
      }));
      expect(cycle).toEqual([]);
      expect(secondWaiter.query).toMatch(/FROM families.*FOR UPDATE/s);
      expect(results[0]!.statusCode, results[0]!.body).toBe(200);
      expect(results[1]!.statusCode, results[1]!.body).toBe(403);
      expect(results[1]!.json()).toMatchObject({ code: 'GUARDIAN_CONSENT_REQUIRED' });
      expect((await effects()).rows).toEqual(before);
      const { rows: receipts } = await admin.query(
        'SELECT id FROM idempotency_keys WHERE actor_account_id=$1 AND command_type=$2 AND idempotency_key=$3',
        [f.manager.accountId, 'MEMBER_CREATE', bindingRequest.headers['idempotency-key']],
      );
      expect(receipts).toEqual([]);
    } finally {
      await barrier.query('ROLLBACK').finally(() => barrier.release());
      await Promise.allSettled([revocation, binding]);
    }
  });

  it('rolls back propagation, then retries once without altering unrelated consent, source or Family', async () => {
    const f = await fixture('FORMULATION', true);
    const otherFamily = await fixture('GOAL', false);
    const otherRequest = await createConsentRequest(app, f.manager.token, 't074-unrelated-consent');
    expect(otherRequest.statusCode, otherRequest.body).toBe(201);
    const otherGrant = await grantConsent(app, f.manager.token, 't074-unrelated-consent', otherRequest.json().requestId);
    expect(otherGrant.statusCode, otherGrant.body).toBe(201);
    const readOtherConsent = () => admin.query('SELECT * FROM consent_records WHERE id=$1', [otherGrant.json().id]);
    const before = await snapshot(f);
    const otherBefore = await snapshot(otherFamily);
    const otherConsentBefore = (await readOtherConsent()).rows;
    const failure = `t074_propagation_${crypto.randomUUID().replaceAll('-', '')}`;
    await admin.query(`
      CREATE SEQUENCE ${failure}_seen;
      GRANT USAGE ON SEQUENCE ${failure}_seen TO xiaoshuyin_app,xiaoshuyin_migrator;
      CREATE FUNCTION ${failure}() RETURNS trigger LANGUAGE plpgsql AS $failure$
      BEGIN
        IF NEW.family_id='${f.familyId}'::uuid AND NEW.event_type='GOAL_REVIEW_STATE_CHANGED' THEN
          IF EXISTS (SELECT 1 FROM person_compliance_profiles
              WHERE person_id='${f.childId}'::uuid AND guardian_consent_version=2)
            AND EXISTS (SELECT 1 FROM problem_formulations
              WHERE case_id='${f.caseId}'::uuid AND review_state='NEEDS_REVIEW')
            AND EXISTS (SELECT 1 FROM goals
              WHERE goal_id='${f.goal.goalId}'::uuid AND review_state='NEEDS_REVIEW') THEN
            -- A diagnostic sequence is nontransactional: prove the failure
            -- occurred after all three mutations, never use it as authority.
            PERFORM nextval('${failure}_seen');
          END IF;
          RAISE EXCEPTION 'T074_PROPAGATION_AUDIT_FAILURE';
        END IF;
        RETURN NEW;
      END $failure$;
      CREATE TRIGGER ${failure} BEFORE INSERT ON business_audit_events
        FOR EACH ROW EXECUTE FUNCTION ${failure}();
    `);
    try {
      const failed = await app.inject(f.revokeRequest);
      expect(failed.statusCode, failed.body).toBe(500);
      const { rows: [observed] } = await admin.query(`SELECT last_value,is_called FROM ${failure}_seen`);
      expect(observed).toEqual({ last_value: '1', is_called: true });
      expect(await snapshot(f)).toEqual(before);
      expect(await snapshot(otherFamily)).toEqual(otherBefore);
    } finally {
      await admin.query(`DROP TRIGGER ${failure} ON business_audit_events; DROP FUNCTION ${failure}(); DROP SEQUENCE ${failure}_seen`);
    }
    const retried = await app.inject(f.revokeRequest);
    expect(retried.statusCode, retried.body).toBe(200);
    const replay = await app.inject(f.revokeRequest);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(retried.json());
    const after = await snapshot(f);
    expect(after.messages).toEqual(before.messages);
    expect((await readOtherConsent()).rows).toEqual(otherConsentBefore);
    expect(await snapshot(otherFamily)).toEqual(otherBefore);
    const { rows: [effects] } = await admin.query(
      `SELECT
        (SELECT count(*)::int FROM consent_records WHERE supersedes_id=$1) AS successors,
        (SELECT count(*)::int FROM business_audit_events WHERE family_id=$2 AND event_type='CONSENT_REVOKED') AS revoke_audits,
        (SELECT count(*)::int FROM business_audit_events WHERE family_id=$2 AND event_type='GOAL_REVIEW_STATE_CHANGED') AS goal_audits,
        (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$3
          AND command_type='GUARDIAN_CONSENT_REVOKE' AND idempotency_key=$4) AS receipts`,
      [f.consentId, f.familyId, f.manager.accountId, f.revokeRequest.headers['idempotency-key']],
    );
    expect(effects).toEqual({ successors: 1, revoke_audits: 1, goal_audits: 1, receipts: 1 });
    expect(after.formulations).toEqual([expect.objectContaining({ status: 'CONFIRMED', review_state: 'NEEDS_REVIEW' })]);
    expect(after.goals).toEqual([expect.objectContaining({ lifecycle_status: 'ACTIVE', review_state: 'NEEDS_REVIEW' })]);
  });

  it.each(['REQUEST', 'GRANT'] as const)('preserves lawful re-consent %s while revoke of its REVOKED predecessor is denied', async operation => {
    const f = await fixture('GOAL', true);
    const revoked = await app.inject(f.revokeRequest);
    expect(revoked.statusCode, revoked.body).toBe(200);
    const revokedId = revoked.json().id as string;
    let requestId: string | undefined;
    if (operation === 'GRANT') {
      const request = await createConsentRequest(app, f.manager.token, 't074-reconsent-before-lock', {
        existingSubjectPersonId: f.childId,
      });
      expect(request.statusCode, request.body).toBe(201);
      requestId = request.json().requestId as string;
    }
    const barrier = await admin.connect();
    let command: ReturnType<typeof app.inject> | undefined;
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT person_id FROM person_compliance_profiles WHERE person_id=$1 FOR UPDATE', [f.childId]);
      const { rows: [gate] } = await barrier.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      command = operation === 'REQUEST'
        ? createConsentRequest(app, f.manager.token, 't074-reconsent-under-lock', { existingSubjectPersonId: f.childId })
        : grantConsent(app, f.manager.token, 't074-reconsent-under-lock', requestId!);
      const waiter = await waitForBackend([gate!.pid]);
      expect(waiter.query).toMatch(/FROM person_compliance_profiles.*FOR UPDATE/s);
      const denied = await app.inject({
        method: 'POST', url: `/api/v1/consents/${revokedId}/revoke`,
        headers: commandHeaders(f.manager.token, 't074-reconsent-revoke'), payload: {},
      });
      expect(denied.statusCode, denied.body).toBe(409);
      expect(denied.json()).toMatchObject({ code: 'GUARDIAN_CONSENT_ALREADY_GRANTED' });
      await barrier.query('COMMIT');
      const completed = await command;
      expect(completed.statusCode, completed.body).toBe(201);
      const grant = operation === 'GRANT' ? completed : await grantConsent(
        app, f.manager.token, 't074-reconsent-after-lock', completed.json().requestId,
      );
      expect(grant.statusCode, grant.body).toBe(201);
      expect(grant.json()).toMatchObject({ decision: 'GRANTED', version: 3, supersedesId: revokedId, boundPersonId: f.childId });
      const { rows: [profile] } = await admin.query(
        'SELECT guardian_consent_record_id,guardian_consent_version FROM person_compliance_profiles WHERE person_id=$1', [f.childId],
      );
      expect(profile).toEqual({ guardian_consent_record_id: grant.json().id, guardian_consent_version: 3 });
      console.info('T074_RECONSENT_TRACE', JSON.stringify({ operation, waiter, deniedStatus: denied.statusCode, grantVersion: 3 }));
    } finally {
      await barrier.query('ROLLBACK').finally(() => barrier.release());
      await Promise.allSettled([command]);
    }
  });

  type ConflictOutcome =
    | { kind: 'CONFLICT'; ok: true; result: Awaited<ReturnType<typeof assignConflictGroup>> }
    | { kind: 'CONFLICT'; ok: false; code: string | undefined; message: string };
  type RevokeOutcome = { kind: 'REVOKE'; status: number; body: Record<string, unknown> };
  type SerializedOutcome = ConflictOutcome | RevokeOutcome;

  async function observeConflictCommands(
    first: Promise<SerializedOutcome>, second: Promise<SerializedOutcome>,
    firstWaiter: Waiter, secondWaiter: Waiter,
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
      if (rows.length === 2 && rows.every(row => row.blockers.includes(
        row.pid === firstWaiter.pid ? secondWaiter.pid : firstWaiter.pid))) return rows;
      throw new Error('Waiting for completion or a real PostgreSQL wait cycle');
    }, { interval: 20, timeout: 3000 });
    return { results: await completed, cycle };
  }

  it.each(['CONFLICT_FIRST', 'REVOKE_FIRST'] as const)(
    'MAJOR-01 serializes %s with lawful adult sources and no additional Consent gate', async winner => {
      const f = await fixture('FORMULATION', false, true);
      const beforeSources = (await admin.query(
        'SELECT * FROM assertions WHERE id=ANY($1::uuid[]) ORDER BY id', [f.conflictRefs.map(ref => ref.id)],
      )).rows;
      const beginConflict = (): Promise<ConflictOutcome> => conflictCall(f).then(
        result => ({ kind: 'CONFLICT' as const, ok: true as const, result }),
        error => ({ kind: 'CONFLICT' as const, ok: false as const, code: error.code, message: error.message }),
      );
      const beginRevoke = (): Promise<RevokeOutcome> => Promise.resolve(app.inject(f.revokeRequest)).then(
        response => ({ kind: 'REVOKE' as const, status: response.statusCode, body: response.json<Record<string, unknown>>() }),
      );
      const barrier = await admin.connect();
      let first: Promise<SerializedOutcome> | undefined;
      let second: Promise<SerializedOutcome> | undefined;
      try {
        await barrier.query('BEGIN');
        if (winner === 'CONFLICT_FIRST') {
          await barrier.query('SELECT id FROM goals WHERE goal_id=$1 AND version=1 FOR UPDATE', [f.goal.goalId]);
        } else {
          await barrier.query('SELECT id FROM consent_records WHERE id=$1 FOR UPDATE', [f.consentId]);
        }
        const gate = (await barrier.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!;
        first = winner === 'CONFLICT_FIRST' ? beginConflict() : beginRevoke();
        const firstWaiter = await waitForBackend([gate.pid]);
        second = winner === 'CONFLICT_FIRST' ? beginRevoke() : beginConflict();
        const secondWaiter = await waitForBackend([gate.pid, firstWaiter.pid], firstWaiter.pid);
        await barrier.query('COMMIT');
        const { results, cycle } = await observeConflictCommands(first, second, firstWaiter, secondWaiter);
        console.info('T074_CONFLICT_SERIALIZATION_TRACE', JSON.stringify({ winner, firstWaiter, secondWaiter, cycle, results }));
        expect(cycle).toEqual([]);
        expect(secondWaiter.query).toMatch(/FROM families.*FOR UPDATE/s);
        const assigned = results.find((result): result is ConflictOutcome => result.kind === 'CONFLICT')!;
        const revoked = results.find((result): result is RevokeOutcome => result.kind === 'REVOKE')!;
        expect(assigned.ok).toBe(true);
        if (!assigned.ok) throw new Error(`${assigned.code}: ${assigned.message}`);
        expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
        expect(revoked.body).toMatchObject({ decision: 'REVOKED', version: 2, supersedesId: f.consentId });
        const afterSources = (await admin.query(
          'SELECT * FROM assertions WHERE id=ANY($1::uuid[]) ORDER BY id', [f.conflictRefs.map(ref => ref.id)],
        )).rows;
        expect(afterSources).toEqual(beforeSources.map(source => ({ ...source, conflict_group_id: assigned.result.conflictGroupId })));
        expect((await admin.query('SELECT status,review_state FROM problem_formulations WHERE id=$1', [f.formulation.id])).rows)
          .toEqual([{ status: 'CONFIRMED', review_state: 'NEEDS_REVIEW' }]);
        expect((await admin.query(
          'SELECT lifecycle_status,confirmation_state,review_state FROM goals WHERE goal_id=$1', [f.goal.goalId],
        )).rows).toEqual([{ lifecycle_status: 'ACTIVE', confirmation_state: 'UNCONFIRMED', review_state: 'NEEDS_REVIEW' }]);
        const beforeReplay = await conflictSnapshot(f);
        expect(await conflictCall(f)).toEqual(assigned.result);
        const replay = await app.inject(f.revokeRequest);
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toEqual(revoked.body);
        expect(await conflictSnapshot(f)).toEqual(beforeReplay);
      } finally {
        await barrier.query('ROLLBACK').finally(() => barrier.release());
        await Promise.allSettled([first, second]);
      }
    },
  );

  it('MAJOR-01 rolls back conflict propagation and retries the same refs without new receipts or unrelated changes', async () => {
    const f = await fixture('FORMULATION', false, true);
    const otherFamily = await fixture('GOAL', false);
    const otherRequest = await createConsentRequest(app, f.manager.token, 't074-conflict-unrelated-consent');
    expect(otherRequest.statusCode, otherRequest.body).toBe(201);
    const otherGrant = await grantConsent(app, f.manager.token, 't074-conflict-unrelated-consent', otherRequest.json().requestId);
    expect(otherGrant.statusCode, otherGrant.body).toBe(201);
    const before = await conflictSnapshot(f);
    const otherBefore = await conflictSnapshot(otherFamily);
    const failure = `t074_conflict_${crypto.randomUUID().replaceAll('-', '')}`;
    await admin.query(`
      CREATE SEQUENCE ${failure}_seen;
      GRANT USAGE ON SEQUENCE ${failure}_seen TO xiaoshuyin_app,xiaoshuyin_migrator;
      CREATE FUNCTION ${failure}() RETURNS trigger LANGUAGE plpgsql AS $failure$
      BEGIN
        IF NEW.family_id='${f.familyId}'::uuid AND NEW.event_type='GOAL_REVIEW_STATE_CHANGED' THEN
          IF EXISTS (SELECT 1 FROM assertions WHERE id='${f.conflictRefs[0]!.id}'::uuid AND conflict_group_id IS NOT NULL)
            AND EXISTS (SELECT 1 FROM problem_formulations WHERE id='${f.formulation.id}'::uuid AND review_state='NEEDS_REVIEW')
            AND EXISTS (SELECT 1 FROM goals WHERE goal_id='${f.goal.goalId}'::uuid AND review_state='NEEDS_REVIEW') THEN
            PERFORM nextval('${failure}_seen');
          END IF;
          RAISE EXCEPTION 'T074_CONFLICT_PROPAGATION_AUDIT_FAILURE';
        END IF;
        RETURN NEW;
      END $failure$;
      CREATE TRIGGER ${failure} BEFORE INSERT ON business_audit_events
        FOR EACH ROW EXECUTE FUNCTION ${failure}();
    `);
    try {
      await expect(conflictCall(f)).rejects.toMatchObject({ message: 'T074_CONFLICT_PROPAGATION_AUDIT_FAILURE' });
      expect((await admin.query(`SELECT last_value,is_called FROM ${failure}_seen`)).rows)
        .toEqual([{ last_value: '1', is_called: true }]);
      expect(await conflictSnapshot(f)).toEqual(before);
      expect(await conflictSnapshot(otherFamily)).toEqual(otherBefore);
    } finally {
      await admin.query(`DROP TRIGGER ${failure} ON business_audit_events; DROP FUNCTION ${failure}(); DROP SEQUENCE ${failure}_seen`);
    }
    const retried = await conflictCall(f);
    expect(await conflictCall(f)).toEqual(retried);
    const after = await conflictSnapshot(f);
    expect(after.state.consents).toEqual(before.state.consents);
    expect(after.state.receipts).toEqual(before.state.receipts);
    expect(after.state.messages).toEqual(before.state.messages);
    expect(after.cases).toEqual(before.cases);
    expect(after.assertions).toEqual(before.assertions.map(source => ({ ...source, conflict_group_id: retried.conflictGroupId })));
    expect(await conflictSnapshot(otherFamily)).toEqual(otherBefore);
    expect((await admin.query(
      `SELECT count(*)::int AS count FROM business_audit_events
        WHERE family_id=$1 AND event_type='GOAL_REVIEW_STATE_CHANGED'`, [f.familyId],
    )).rows).toEqual([{ count: 1 }]);
    expect(after.state.formulations).toEqual([expect.objectContaining({ status: 'CONFIRMED', review_state: 'NEEDS_REVIEW' })]);
    expect(after.state.goals).toEqual([expect.objectContaining({ lifecycle_status: 'ACTIVE', review_state: 'NEEDS_REVIEW' })]);
  });

  it('MAJOR-01 preserves unauthorized and invalid-ref denials before a held Family fence', async () => {
    const f = await fixture('FORMULATION', false, true);
    const extra = await Promise.all(['three', 'four'].map(suffix => recordAdultSource(
      f.manager, f.familyId, f.caseId, f.messageId, `T074 adult-owned denial source ${suffix}.`,
    )));
    await conflictCall(f, [f.conflictRefs[0]!, extra[0]!]);
    await conflictCall(f, [f.conflictRefs[1]!, extra[1]!]);
    const before = await conflictSnapshot(f);
    const barrier = await admin.connect();
    const pending: Promise<{ code: string | undefined }>[] = [];
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [f.familyId]);
      const gate = (await barrier.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!;
      const checks = [
        { context: { ...conflictContext(f), actorPersonId: crypto.randomUUID() }, refs: f.conflictRefs, code: 'EVIDENCE_CASE_NOT_AUTHORIZED' },
        { context: conflictContext(f), refs: [], code: 'EVIDENCE_CONFLICT_INVALID' },
        { context: conflictContext(f), refs: [f.conflictRefs[0]!, { kind: 'ASSERTION' as const, id: crypto.randomUUID() }], code: 'EVIDENCE_CONFLICT_INVALID' },
        { context: conflictContext(f), refs: f.conflictRefs, code: 'EVIDENCE_CONFLICT_GROUP_IMMUTABLE' },
      ];
      for (const check of checks) {
        let settled = false;
        const command = conflictCall(f, check.refs, check.context).then(
          () => ({ code: undefined }), error => ({ code: error.code as string | undefined }),
        ).finally(() => { settled = true; });
        pending.push(command);
        await vi.waitFor(() => { expect(settled).toBe(true); }, { interval: 20, timeout: 1500 });
        expect(await command).toEqual({ code: check.code });
      }
      expect(await conflictSnapshot(f)).toEqual(before);
      expect((await admin.query(
        `SELECT pid FROM pg_stat_activity WHERE usename='xiaoshuyin_app' AND $1=ANY(pg_blocking_pids(pid))`, [gate.pid],
      )).rows).toEqual([]);
    } finally {
      await barrier.query('ROLLBACK').finally(() => barrier.release());
      await Promise.allSettled(pending);
    }
  });

  it('MAJOR-01 refreshes current refs after the Family wait and never migrates an existing group', async () => {
    const f = await fixture('FORMULATION', false, true);
    const extra = await Promise.all(['three', 'four'].map(suffix => recordAdultSource(
      f.manager, f.familyId, f.caseId, f.messageId, `T074 adult-owned current-group source ${suffix}.`,
    )));
    const groupA = await conflictCall(f, [f.conflictRefs[0]!, extra[0]!]);
    let releaseMutation = () => {};
    const mutationGate = new Promise<void>(resolve => { releaseMutation = resolve; });
    let holderPid: number | undefined;
    let queryTrace: string[] = [];
    const holder = withRlsTransaction(pool, conflictTransactionContext(f), async tx => {
      expect(await lockFamilyForPrimaryDecision(tx, f.familyId)).toBe(true);
      holderPid = (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await mutationGate;
      return assignConflictGroup(tx, conflictContext(f), [f.conflictRefs[1]!, extra[1]!]);
    }).then(result => ({ ok: true as const, result }), error => ({ ok: false as const, code: error.code }));
    let competing: Promise<{ ok: boolean; code?: string }> | undefined;
    try {
      await vi.waitFor(() => { expect(holderPid).toBeDefined(); }, { interval: 20, timeout: 3000 });
      competing = withRlsTransaction(pool, conflictTransactionContext(f), async tx => {
        // Observe real queries only: spyOn retains the original pg implementation.
        const queries = vi.spyOn(tx, 'query');
        try {
          return await assignConflictGroup(tx, conflictContext(f), f.conflictRefs);
        } finally {
          queryTrace = queries.mock.calls.map(call => typeof call[0] === 'string' ? call[0] : '');
          queries.mockRestore();
        }
      }).then(() => ({ ok: true }), error => ({ ok: false, code: error.code as string }));
      const waiter = await waitForBackend([holderPid!]);
      expect(waiter.query).toMatch(/FROM families.*FOR UPDATE/s);
      releaseMutation();
      const holderResult = await holder;
      expect(holderResult.ok).toBe(true);
      if (!holderResult.ok) throw new Error(holderResult.code);
      expect(holderResult.result.conflictGroupId).not.toBe(groupA.conflictGroupId);
      expect(await competing).toEqual({ ok: false, code: 'EVIDENCE_CONFLICT_GROUP_IMMUTABLE' });
      const fence = queryTrace.findIndex(query => /FROM families.*FOR UPDATE/s.test(query));
      expect(fence).toBeGreaterThan(-1);
      expect(queryTrace.slice(0, fence).filter(query => /FROM assertions/s.test(query))).toHaveLength(2);
      expect(queryTrace.slice(fence + 1).filter(query => /FROM assertions/s.test(query))).toHaveLength(2);
      const identityRead = (query: string) => query.includes('app_account_id()') && query.includes('app_person_id()');
      expect(queryTrace.slice(0, fence).filter(identityRead)).toHaveLength(1);
      expect(queryTrace.slice(fence + 1).filter(identityRead)).toHaveLength(1);
      const rows = (await admin.query(
        'SELECT id,conflict_group_id FROM assertions WHERE id=ANY($1::uuid[])',
        [[...f.conflictRefs, ...extra].map(ref => ref.id)],
      )).rows;
      for (const ref of [f.conflictRefs[0]!, extra[0]!]) {
        expect(rows.find(row => row.id === ref.id)?.conflict_group_id).toBe(groupA.conflictGroupId);
      }
      for (const ref of [f.conflictRefs[1]!, extra[1]!]) {
        expect(rows.find(row => row.id === ref.id)?.conflict_group_id).toBe(holderResult.result.conflictGroupId);
      }
      console.info('T074_CONFLICT_CURRENT_REFS_TRACE', JSON.stringify({ waiter, queryTrace, rows }));
    } finally {
      releaseMutation();
      await Promise.allSettled([holder, competing]);
    }
  });
});
