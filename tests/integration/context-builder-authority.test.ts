import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { beginControlObservation } from '../../apps/server/api/src/ai/context-builder/build.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { createAuthenticate } from '../../apps/server/api/src/plugins/auth.js';
import { startAssessment } from '../../apps/server/api/src/services/problem-formulations.js';
import { commandHeaders } from '../setup/api.js';
import { addBoundAdultNonManagerToFamily, createParticipationFixture, buildParticipationApp } from '../setup/participation.js';

let harness: Awaited<ReturnType<typeof buildParticipationApp>>;
let runtime: pg.Pool;
let authenticate: ReturnType<typeof createAuthenticate>;
const secret = process.env['SESSION_SECRET']!;
const statements: string[] = [];

beforeAll(async () => {
  harness = await buildParticipationApp();
  runtime = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 4 });
  const { rows: [role] } = await runtime.query(
    `SELECT current_user AS name, rolsuper, rolbypassrls,
            current_setting('server_version_num')::int / 10000 AS major
       FROM pg_roles WHERE rolname = current_user`,
  );
  expect(role).toEqual({ name: 'xiaoshuyin_app', rolsuper: false, rolbypassrls: false, major: 18 });
  const { rows: tables } = await runtime.query(
    `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relname IN ('cases', 'scene_node_states') ORDER BY relname`,
  );
  expect(tables).toEqual(['cases', 'scene_node_states'].map((relname) => ({
    relname, relrowsecurity: true, relforcerowsecurity: true,
  })));
  await runtime.end();
  runtime = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 4 });
  runtime.on('connect', (client) => {
    const query = client.query.bind(client);
    vi.spyOn(client, 'query').mockImplementation(((sql: string, ...args: unknown[]) => {
      statements.push(sql.replace(/\s+/g, ' ').trim());
      return Reflect.apply(query, client, [sql, ...args]);
    }) as typeof client.query);
  });
  authenticate = createAuthenticate(runtime, secret);
});

// Check all observed SQL, including auth and RLS setup, for every scenario.
const admittedStatements = new Set([
  'BEGIN', 'BEGIN ISOLATION LEVEL REPEATABLE READ', 'COMMIT', 'ROLLBACK',
  "SELECT set_config('app.account_id', $1, true)",
  "SELECT set_config('app.purpose', 'SELF_IDENTITY', true)",
  'SELECT id, session_epoch, status FROM accounts WHERE id = $1',
  'SELECT id FROM persons WHERE account_id = $1',
  'SELECT app.set_identity_context($1, $2)',
  'SELECT app_account_id()::text AS account_id, app_person_id()::text AS person_id, app_current_purpose() AS purpose',
  'SELECT app.set_family_context($1, $2, $3)',
  'SELECT created_by_person_id FROM families WHERE id = $1',
  'SELECT 1 FROM family_members WHERE family_id = $1 AND person_id = $2',
  'SELECT status FROM cases WHERE id = $1',
  'SELECT id, family_id, created_by_person_id, status, phase, is_primary, version, created_at, updated_at FROM cases WHERE id = $1',
  "SELECT scene_package_version FROM scene_node_states WHERE case_id = $1 AND node_code = 'A1001'",
]);

afterEach(() => {
  const observed = statements.splice(0);
  expect(observed.filter(sql => !admittedStatements.has(sql))).toEqual([]);
});

afterAll(async () => {
  await runtime?.end();
  await harness?.close();
});

async function fixture() {
  const row = await createParticipationFixture(harness, `b1-${randomUUID()}`);
  return { ...row, scope: {
    familyId: row.familyId, caseId: row.caseId, purpose: 'FAMILY_MANAGEMENT' as const, assessmentScene: false,
  } };
}

function session(accountId: string, epoch = 0, exp = Date.now() / 1000 + 120) {
  return signToken({ accountId, epoch, exp }, secret);
}

async function actor(token: string) {
  const request = { headers: { authorization: `Bearer ${token}` }, actor: null } as FastifyRequest;
  await authenticate(request);
  expect(request.actor).not.toBeNull();
  return request.actor;
}

async function attempt(f: Awaited<ReturnType<typeof fixture>>, scope = f.scope) {
  const token = f.manager.token;
  const started = await beginControlObservation(runtime, await actor(token), scope);
  expect(started.status).toBe('RECHECK_REQUIRED');
  if (started.status !== 'RECHECK_REQUIRED') throw new Error('First observation failed');
  return { recheck: started.recheck, token };
}

it('projects only authorized Case and assessment binding controls after two independent transactions', async () => {
  const f = await fixture();
  // Seed only persisted binding metadata in the isolated household. The
  // assessment command's real Compliance gate is outside this observation.
  expect((await harness.admin.query(
    `INSERT INTO scene_node_states
       (family_id, case_id, scene_package_version, node_code, source_node_code, status)
     VALUES ($1, $2, 'v1', 'A1001', 'A1001', 'AVAILABLE')`, [f.familyId, f.caseId],
  )).rowCount).toBe(1);
  const egress = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected B1 egress'));
  try {
    const { recheck, token } = await attempt(f, { ...f.scope, assessmentScene: true });
    expect(await recheck(await actor(token))).toEqual({
      status: 'CONTROLS_MATCHED',
      controls: { familyId: f.familyId, caseId: f.caseId, status: 'OPEN', phase: 'INTAKE', version: 1,
        scenePackageVersion: 'v1' },
    });
    expect(egress).not.toHaveBeenCalled();
    const first = statements.indexOf('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const firstCommit = statements.indexOf('COMMIT', first);
    const second = statements.indexOf('BEGIN ISOLATION LEVEL REPEATABLE READ', firstCommit);
    expect(first).toBeGreaterThan(-1);
    expect(firstCommit).toBeGreaterThan(first);
    expect(second).toBeGreaterThan(firstCommit);
    for (const start of [first, second]) {
      const observation = statements.slice(start, statements.indexOf('COMMIT', start));
      expect(observation.filter(sql => sql.includes('FROM families'))).toHaveLength(2);
      expect(observation.findLastIndex(sql => sql.includes('FROM family_members')))
        .toBeLessThan(observation.findIndex(sql => sql.startsWith('SELECT status FROM cases')));
      expect(observation.findIndex(sql => sql.startsWith('SELECT status FROM cases')))
        .toBeLessThan(observation.findIndex(sql => sql.includes('FROM scene_node_states')));
    }
    expect(statements.filter(sql => sql.includes('FROM scene_node_states'))).toEqual(
      Array(2).fill("SELECT scene_package_version FROM scene_node_states WHERE case_id = $1 AND node_code = 'A1001'"),
    );
  } finally {
    egress.mockRestore();
  }
});

it('reports missing assessment binding and never reads it under the ordinary Case-only observation', async () => {
  const f = await fixture();
  const { recheck, token } = await attempt(f);
  expect(await recheck(await actor(token))).toEqual({
    status: 'CONTROLS_MATCHED',
    controls: { familyId: f.familyId, caseId: f.caseId, status: 'OPEN', phase: 'INTAKE', version: 1 },
  });
  expect(statements.some(sql => sql.includes('scene_node_states'))).toBe(false);
  expect(await beginControlObservation(runtime, await actor(token), { ...f.scope, assessmentScene: true }))
    .toEqual({ status: 'DEPENDENCY_UNAVAILABLE' });
});

it('denies mismatched actor, family, case and purpose without returning scoped values', async () => {
  const f = await fixture();
  const other = await fixture();
  const member = await addBoundAdultNonManagerToFamily(harness, f.familyId, 'b1-member');
  const owner = await actor(session(f.manager.accountId));
  const outsider = await actor(session(other.manager.accountId));
  for (const [subject, scope] of [
    [outsider, f.scope],
    [await actor(member.token), { ...f.scope, assessmentScene: true }],
    [owner, { ...f.scope, familyId: other.familyId }],
    [owner, { ...f.scope, caseId: other.caseId }],
    [owner, { ...f.scope, purpose: 'SELF_IDENTITY' as const }],
    [owner, { ...f.scope, caseId: randomUUID() }],
  ] as const) {
    expect(await beginControlObservation(runtime, subject, scope)).toEqual({ status: 'DENIED' });
  }
});

it('consumes a legal phase and version transition committed after the first observation', async () => {
  const f = await fixture();
  const message = await harness.app.inject({
    method: 'POST',
    url: `/api/v1/cases/${f.caseId}/messages`,
    headers: commandHeaders(f.manager.token, 'b1-statement'),
    payload: { content: 'B1 isolated assessment fixture' },
  });
  expect(message.statusCode).toBe(201);
  const { recheck, token } = await attempt(f);
  // Use an independent connection and the existing command. Keep fixture writes
  // off the pool whose statements are being checked for the B1 read boundary.
  const writer = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 1 });
  try {
    const change = await startAssessment(writer, {
      actor: { accountId: f.manager.accountId, personId: f.manager.personId },
      familyId: f.familyId, caseId: f.caseId, expectedCaseVersion: 1, idempotencyKey: randomUUID(),
    });
    expect(change).toMatchObject({ status: 200, body: { caseVersion: 2 } });
  } finally {
    await writer.end();
  }
  expect(await recheck(await actor(token))).toEqual({ status: 'STALE' });
  const fresh = await attempt(f);
  expect(await fresh.recheck(await actor(fresh.token))).toEqual({
    status: 'CONTROLS_MATCHED',
    controls: { familyId: f.familyId, caseId: f.caseId, status: 'OPEN', phase: 'ASSESSMENT', version: 2 },
  });
});

it.each(['SAFETY_HOLD', 'WAITING', 'CLOSED'] as const)('discards the old observation after persisted %s', async (status) => {
  const f = await fixture();
  const { recheck, token } = await attempt(f);
  if (status === 'CLOSED') {
    // The command uses the app's own pool. Keep the Context Builder read pool
    // instrumented independently, with the same SQL allowlist.
    const closed = await harness.app.inject({
      method: 'POST',
      url: `/api/v1/cases/${f.caseId}/close`,
      headers: { ...commandHeaders(token, 'b1-close'), 'if-match': '"case-v1"' },
      payload: { reason: 'USER_WITHDREW' },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json()).toMatchObject({ caseId: f.caseId, status: 'CLOSED', phase: 'CLOSED', caseVersion: 2 });
    const { rows } = await harness.admin.query(
      'SELECT status, phase, version FROM cases WHERE id = $1 AND family_id = $2', [f.caseId, f.familyId],
    );
    expect(rows).toEqual([{ status: 'CLOSED', phase: 'CLOSED', version: 2 }]);
  } else {
    // Seed persisted blocker state without issuing an evaluation or safety decision.
    expect((await harness.admin.query(
      'UPDATE cases SET status = $1, version = version + 1 WHERE id = $2 AND family_id = $3',
      [status, f.caseId, f.familyId],
    )).rowCount).toBe(1);
  }
  expect(await recheck(await actor(token))).toEqual({ status: 'DENIED' });
  expect(await beginControlObservation(runtime, await actor(token), f.scope)).toEqual({ status: 'DENIED' });
});

it('denies fresh auth entry on expiry, old epoch and disabled Account', async () => {
  const f = await fixture();
  const { recheck, token } = await attempt(f);
  await expect(actor(session(f.manager.accountId, 0, 1))).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect((await harness.admin.query('UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = $1',
    [f.manager.accountId])).rowCount).toBe(1);
  await expect(actor(token)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect((await harness.admin.query('UPDATE accounts SET status = $1 WHERE id = $2',
    ['DISABLED', f.manager.accountId])).rowCount).toBe(1);
  await expect(actor(session(f.manager.accountId, 2))).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect(await recheck(null)).toEqual({ status: 'DENIED' });
});

it('isolates concurrent observations and consumes a recheck once even when repeated concurrently', async () => {
  const [a, b] = [await fixture(), await fixture()];
  const [left, right, crossed] = await Promise.all([attempt(a), attempt(b), attempt(a)]);
  const [owner, other] = await Promise.all([actor(left.token), actor(right.token)]);
  const [first, replay, isolated, wrongActor] = await Promise.all([
    left.recheck(owner), left.recheck(owner), right.recheck(other), crossed.recheck(other),
  ]);
  expect(first).toMatchObject({ status: 'CONTROLS_MATCHED', controls: { caseId: a.caseId } });
  expect(replay).toEqual({ status: 'STALE' });
  expect(isolated).toMatchObject({ status: 'CONTROLS_MATCHED', controls: { caseId: b.caseId } });
  expect(wrongActor).toEqual({ status: 'DENIED' });
});

it('rechecks the Authorization owner when a committed change removes manager authority', async () => {
  const f = await fixture();
  const successor = await addBoundAdultNonManagerToFamily(harness, f.familyId, 'b1-successor');
  const { recheck, token } = await attempt(f);
  // Isolated fixture mutation. The original actor is still a member and has a valid session.
  expect((await harness.admin.query(
    'UPDATE families SET created_by_person_id = $1 WHERE id = $2 AND created_by_person_id = $3',
    [successor.personId, f.familyId, f.manager.personId],
  )).rowCount).toBe(1);
  expect(await recheck(await actor(token))).toEqual({ status: 'DENIED' });
  expect(await recheck(await actor(token))).toEqual({ status: 'STALE' });
});

it.each([
  ['version', 'UPDATE cases SET version = version + 1 WHERE id = $1 AND family_id = $2'],
  ['status', "UPDATE cases SET status = 'LOST_CONTACT' WHERE id = $1 AND family_id = $2"],
  ['phase', "UPDATE cases SET phase = 'ASSESSMENT' WHERE id = $1 AND family_id = $2"],
])('discards a committed %s change even when the other observed fields agree', async (_field, sql) => {
  const f = await fixture();
  const { recheck, token } = await attempt(f);
  // Independently vary each field to verify comparison, without inventing a Case owner command.
  expect((await harness.admin.query(sql, [f.caseId, f.familyId])).rowCount).toBe(1);
  expect(await recheck(await actor(token))).toEqual({ status: 'STALE' });
});

it('discards the first observation when the second transaction cannot open', async () => {
  const f = await fixture();
  const observer = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 1 });
  let started;
  try {
    started = await beginControlObservation(observer, await actor(f.manager.token), f.scope);
  } finally {
    await observer.end();
  }
  expect(started.status).toBe('RECHECK_REQUIRED');
  if (started.status !== 'RECHECK_REQUIRED') throw new Error('First observation failed');
  expect(await started.recheck(await actor(f.manager.token))).toEqual({ status: 'DEPENDENCY_UNAVAILABLE' });
  expect(await started.recheck(await actor(f.manager.token))).toEqual({ status: 'STALE' });
});
