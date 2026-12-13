import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { runSafetyPrecheck } from '@xiaoshuyin/domain';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { auth, createFamily, login, loginWithLabel } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

const sessionSecret = 's36-synthetic-session-only-not-for-use';

let closeDatabase: (() => Promise<void>) | undefined;
let app: Awaited<ReturnType<typeof buildApp>>;
let origin: string;
let admin: pg.Client;
let runtime: pg.Pool;

beforeAll(async () => {
  process.env['SESSION_SECRET'] = sessionSecret;
  closeDatabase = await createGoalResponsibilityTestDatabase();
  admin = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  await admin.connect();
  await admin.query("SET log_parameter_max_length = 0; SET log_parameter_max_length_on_error = 0");
  runtime = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  const keyId = `closure-test-${randomUUID()}`;
  const secret = randomBytes(32);
  await admin.query('INSERT INTO app.caregiver_draft_commit_keys(key_id, secret) VALUES ($1, $2)', [keyId, secret]);
  process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'] = keyId;
  process.env['CAREGIVER_DRAFT_COMMIT_KEY'] = secret.toString('hex');
  app = await buildApp();
  origin = await app.listen({ host: '127.0.0.1', port: 0 });
});
afterAll(async () => {
  await app?.close();
  await runtime?.end();
  await admin?.end();
  await closeDatabase?.();
});

function submit(caseId: string, token: string, body: unknown, version = 1, key = randomUUID()) {
  return fetch(`${origin}/api/v1/cases/${caseId}/close`, {
    method: 'POST',
    headers: { ...auth(token), 'Content-Type': 'application/json', 'Idempotency-Key': key, 'If-Match': `"case-v${version}"` },
    body: JSON.stringify(body),
  });
}

function readWithdrawal(caseId: string, token: string) {
  return fetch(`${origin}/api/v1/cases/${caseId}/closure`, { headers: auth(token) });
}

it('requires authentication before inspecting the request body', async () => {
  const response = await fetch(`${origin}/api/v1/cases/${randomUUID()}/close`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"reason":',
  });
  expect(response.status).toBe(401);
});

it('rejects an alternate reason or client-supplied Outcome through the real route', async () => {
  const adult = await loginWithLabel(app, randomUUID());
  const label = randomUUID();
  const family = await createFamily(app, adult.token, label);
  expect(family.statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  for (const command of [{ reason: 'OUT_OF_SCOPE' }, { reason: 'USER_WITHDREW', outcome: 'IMPROVED' }]) {
    const response = await submit(id, adult.token, command, version);
    expect(response.status).toBe(422);
    expect((await response.json()).code).toBe('VALIDATION_ERROR');
  }
});

it('closes a current primary exactly once, rejects stale and foreign requests, and preserves authorized history', async () => {
  const wechatCode = `close-manager-${randomUUID()}`;
  const adult = await login(app, wechatCode);
  const outsider = await loginWithLabel(app, randomUUID());
  const label = randomUUID();
  expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
  expect((await createFamily(app, outsider.token, randomUUID())).statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  const decision = { reason: 'USER_WITHDREW' };
  expect((await submit(id, outsider.token, decision, version)).status).toBe(404);
  expect((await submit('malformed', adult.token, decision, version)).status).toBe(404);
  expect((await submit(id, adult.token, decision, version + 1)).status).toBe(409);
  const key = randomUUID();
  const closed = await submit(id, adult.token, decision, version, key);
  const receipt = await closed.json();
  expect(closed.status, JSON.stringify(receipt)).toBe(200);
  expect(closed.headers.get('Cache-Control')).toBe('no-store');
  expect(closed.headers.get('ETag')).toBe(`"case-v${version + 1}"`);
  expect(receipt).toEqual({ caseId: id, caseVersion: version + 1, status: 'CLOSED', phase: 'CLOSED',
    closureReason: 'USER_WITHDREW', closedAt: expect.any(String) });
  const replay = await submit(id, adult.token, decision, version, key);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(receipt);
  const mismatch = await submit(id, adult.token, decision, version + 1, key);
  expect(mismatch.status).toBe(409);
  expect((await mismatch.json()).code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
  const repeated = await submit(id, adult.token, decision, version);
  expect((await repeated.json()).code).toBe('CASE_CLOSED');

  async function historySnapshot() {
    const { rows } = await admin.query(`SELECT
      c.status, c.phase, c.is_primary, c.version, f.outcome, f.outcome_basis, f.previous_phase,
      (SELECT count(*)::int FROM case_events WHERE case_id = c.id AND event_type = 'CASE_CLOSED') AS events,
      (SELECT count(*)::int FROM business_audit_events WHERE resource_id = c.id AND event_type = 'CASE_CLOSED') AS audits
      FROM cases c JOIN app.case_caregiver_closures f ON f.case_id = c.id WHERE c.id = $1`, [id]);
    return rows;
  }

  const beforeReads = await historySnapshot();
  expect(beforeReads).toEqual([{
    status: 'CLOSED', phase: 'CLOSED', is_primary: false, version: version + 1, outcome: 'UNKNOWN',
    outcome_basis: { state: 'NO_APPROVED_OUTCOME_SOURCE', reviewCandidatePresent: false },
    previous_phase: created.json().phase, events: 1, audits: 1,
  }]);
  const logout = await fetch(`${origin}/api/v1/auth/logout`, { method: 'POST', headers: auth(adult.token) });
  expect([200, 204]).toContain(logout.status);
  const staleReplay = await submit(id, adult.token, decision, version, key);
  expect(staleReplay.status).toBe(401);
  const fresh = await login(app, wechatCode);
  expect(fresh.token).not.toBe(adult.token);
  const detail = await fetch(`${origin}/api/v1/cases/${id}`, { headers: auth(fresh.token) });
  expect(detail.status).toBe(200);
  expect(await detail.json()).toMatchObject({ id, status: 'CLOSED', phase: 'CLOSED', primary: false, version: version + 1 });
  const listing = await fetch(`${origin}/api/v1/cases`, { headers: auth(fresh.token) });
  expect(listing.status).toBe(200);
  expect((await listing.json()).items).toContainEqual(expect.objectContaining({ id, status: 'CLOSED' }));
  const summary = await fetch(`${origin}/api/v1/cases/${id}/return-summary`, { headers: auth(fresh.token) });
  expect(summary.status).toBe(200);
  const hidden = await readWithdrawal(randomUUID(), fresh.token);
  expect(hidden.status).toBe(404);
  const hiddenBody = await hidden.text();
  expect(JSON.parse(hiddenBody)).toMatchObject({ code: 'CASE_NOT_FOUND' });
  for (const [caseId, token] of [[id, outsider.token], ['malformed', fresh.token]] as const) {
    const response = await readWithdrawal(caseId, token);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(hiddenBody);
  }
  const expired = await readWithdrawal(id, adult.token);
  expect(expired.status).toBe(401);
  expect((await expired.json()).code).toBe('UNAUTHENTICATED');

  await admin.query("UPDATE cases SET updated_at = clock_timestamp() + interval '1 hour' WHERE id = $1", [id]);
  const { rows: [original] } = await admin.query(`SELECT c.updated_at, f.closed_at, f.outcome,
       e.occurred_at, e.metadata
    FROM cases c JOIN app.case_caregiver_closures f ON f.case_id = c.id
    JOIN case_events e ON e.case_id = c.id AND e.id = f.case_event_id
    WHERE c.id = $1`, [id]);
  expect(original.updated_at.getTime()).toBeGreaterThan(original.closed_at.getTime());
  expect(original.outcome).toBe('UNKNOWN');
  expect(original.occurred_at.toISOString()).toBe(receipt.closedAt);
  expect(original.closed_at.toISOString()).toBe(receipt.closedAt);
  expect(original.metadata).toEqual({ reason: 'USER_WITHDREW', version: version + 1 });
  const review = await readWithdrawal(id, fresh.token);
  expect(review.status).toBe(200);
  expect(review.headers.get('Cache-Control')).toBe('private, no-store');
  expect(review.headers.has('etag')).toBe(false);
  expect(await review.json()).toEqual({ caseId: id, closureReason: 'USER_WITHDREW', closedAt: receipt.closedAt });
  expect(await historySnapshot()).toEqual(beforeReads);
});

it('reads the unmodified historical event committed under 083 after upgrading the same database', async () => {
  const name = `xsy_withdrawal_083_${randomUUID().replaceAll('-', '')}`;
  const migrations = resolve('db/migrations');
  const predecessor = mkdtempSync(join(tmpdir(), 'xsy-withdrawal-083-'));
  function databaseUrl(key: string) {
    const url = new URL(process.env[key]!);
    url.pathname = `/${name}`;
    return url.toString();
  }
  function migrate(directory: string) {
    execFileSync(process.execPath, ['scripts/db-migrate.mjs'], {
      env: { ...process.env, MIGRATIONS_DIR: directory, MIGRATION_DATABASE_URL: databaseUrl('MIGRATION_DATABASE_URL') },
      timeout: 25000,
    });
  }
  let legacyApp: typeof app | undefined;
  let historyDb: pg.Client | undefined;
  let databaseCreated = false;
  try {
    for (const file of readdirSync(migrations).filter(file => /^\d{3}_.+\.sql$/u.test(file) && file.slice(0, 3) <= '083')) {
      symlinkSync(join(migrations, file), join(predecessor, file));
    }
    await admin.query(`CREATE DATABASE "${name}" OWNER xiaoshuyin_migrator`);
    databaseCreated = true;
    migrate(predecessor);
    historyDb = new pg.Client({ connectionString: databaseUrl('TEST_ADMIN_DATABASE_URL') });
    await historyDb.connect();
    await historyDb.query('INSERT INTO app.caregiver_draft_commit_keys (key_id, secret) VALUES ($1,$2)', [
      process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'], Buffer.from(process.env['CAREGIVER_DRAFT_COMMIT_KEY']!, 'hex'),
    ]);
    legacyApp = await buildApp({ env: { ...process.env, DATABASE_URL: databaseUrl('DATABASE_URL') } });
    const legacyOrigin = await legacyApp.listen({ host: '127.0.0.1', port: 0 });
    const label = randomUUID();
    const adult = await loginWithLabel(legacyApp, label);
    expect((await createFamily(legacyApp, adult.token, label)).statusCode).toBe(201);
    const created = await createCase(legacyApp, adult.token, label);
    expect(created.statusCode).toBe(201);
    const { id, version } = created.json();
    const close = await fetch(`${legacyOrigin}/api/v1/cases/${id}/close`, {
      method: 'POST',
      headers: { ...auth(adult.token), 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(),
        'If-Match': `"case-v${version}"` },
      body: JSON.stringify({ reason: 'USER_WITHDREW' }),
    });
    expect(close.status).toBe(200);
    const receipt = await close.json();
    const snapshot = () => historyDb!.query("SELECT to_jsonb(e) AS row FROM case_events e WHERE e.case_id = $1 AND event_type = 'CASE_CLOSED'", [id]);
    const before = (await snapshot()).rows;
    expect(before).toHaveLength(1);
    migrate(migrations);
    expect((await snapshot()).rows).toEqual(before);
    const historical = await fetch(`${legacyOrigin}/api/v1/cases/${id}/closure`, { headers: auth(adult.token) });
    expect(historical.status).toBe(200);
    expect(await historical.json()).toEqual({ caseId: id, closureReason: 'USER_WITHDREW', closedAt: receipt.closedAt });
  } finally {
    await legacyApp?.close();
    await historyDb?.end();
    if (databaseCreated) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    rmSync(predecessor, { recursive: true, force: true });
  }
});

it('keeps the original withdrawal separate from the newly created recurrence with no read side effects', async () => {
  const label = randomUUID();
  const adult = await loginWithLabel(app, label);
  expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  const closed = await submit(id, adult.token, { reason: 'USER_WITHDREW' }, version);
  expect(closed.status).toBe(200);
  const receipt = await closed.json();
  const recurrence = await fetch(`${origin}/api/v1/cases/${id}/recurrences`, {
    method: 'POST',
    headers: { ...auth(adult.token), 'Content-Type': 'application/json',
      'Idempotency-Key': randomUUID(), 'If-Match': `"case-v${receipt.caseVersion}"` },
    body: JSON.stringify({ intent: 'CREATE_RECURRENCE' }),
  });
  expect(recurrence.status).toBe(201);
  const nextId = (await recurrence.json()).caseId;
  expect(nextId).not.toBe(id);
  const caseIds = [id, nextId];
  async function snapshot() {
    const { rows: [snapshot] } = await admin.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM cases c WHERE c.id = ANY($1::uuid[])) AS cases,
      (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.case_id) FROM app.case_caregiver_closures f WHERE f.case_id = ANY($1::uuid[])) AS closures,
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM case_events e WHERE e.case_id = ANY($1::uuid[])) AS events,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM business_audit_events a WHERE a.resource_id = ANY($1::uuid[])) AS audits,
      (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM idempotency_keys k WHERE k.actor_account_id = $2) AS receipts,
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM case_followup_schedules s WHERE s.case_id = ANY($1::uuid[])) AS schedules,
      (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM pgboss.job j JOIN case_followup_schedules s
        ON j.data->>'scheduleId' = s.id::text WHERE s.case_id = ANY($1::uuid[])) AS jobs`, [caseIds, adult.accountId]);
    return snapshot;
  }
  const beforeReads = await snapshot();
  expect(beforeReads.cases).toHaveLength(2);
  expect(beforeReads.closures).toHaveLength(1);
  expect(beforeReads.events.length).toBeGreaterThanOrEqual(3);
  const historical = await readWithdrawal(id, adult.token);
  expect(historical.status).toBe(200);
  expect(await historical.json()).toEqual({ caseId: id, closureReason: 'USER_WITHDREW', closedAt: receipt.closedAt });
  const newCase = await readWithdrawal(nextId, adult.token);
  expect(newCase.status).toBe(404);
  expect((await newCase.json()).code).toBe('CASE_NOT_FOUND');
  expect(await snapshot()).toEqual(beforeReads);
});

it.each(['NO_PROFILE', 'FUTURE_PROFILE', 'UNKNOWN_PROFILE', 'NO_MEMBERSHIP'] as const)(
  'conceals the original withdrawal when current eligibility changes to %s', async state => {
    const label = randomUUID();
    const adult = await loginWithLabel(app, label);
    const family = await createFamily(app, adult.token, label);
    expect(family.statusCode).toBe(201);
    const created = await createCase(app, adult.token, label);
    expect(created.statusCode).toBe(201);
    const { id, version } = created.json();
    expect((await submit(id, adult.token, { reason: 'USER_WITHDREW' }, version)).status).toBe(200);
    const missing = await readWithdrawal(randomUUID(), adult.token);
    expect(missing.status).toBe(404);
    if (state === 'NO_MEMBERSHIP') {
      await admin.query('DELETE FROM family_members WHERE family_id = $1 AND person_id = $2', [family.json().id, adult.personId]);
    } else {
      const statements = {
        NO_PROFILE: 'DELETE FROM person_compliance_profiles WHERE person_id = $1',
        FUTURE_PROFILE: "UPDATE person_compliance_profiles SET effective_at = clock_timestamp() + interval '1 day' WHERE person_id = $1",
        UNKNOWN_PROFILE: "UPDATE person_compliance_profiles SET verified_source = 'STAFF_RECORD' WHERE person_id = $1",
      };
      await admin.query(statements[state], [adult.personId]);
    }
    const response = await readWithdrawal(id, adult.token);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(await missing.text());
  },
);

it('conceals withdrawal from ordinary members, children, Staff and a different authorized manager', async () => {
  const label = randomUUID();
  const original = await loginWithLabel(app, label);
  const manager = await loginWithLabel(app, randomUUID());
  const child = await loginWithLabel(app, randomUUID());
  const staff = await loginWithLabel(app, randomUUID());
  const family = await createFamily(app, original.token, label);
  expect(family.statusCode).toBe(201);
  const familyId = family.json().id;
  const created = await createCase(app, original.token, label);
  const { id, version } = created.json();
  expect((await submit(id, original.token, { reason: 'USER_WITHDREW' }, version)).status).toBe(200);
  const hidden = await readWithdrawal(randomUUID(), original.token);
  expect(hidden.status).toBe(404);
  const hiddenBody = await hidden.text();

  await admin.query('INSERT INTO family_members (family_id, person_id) VALUES ($1,$2), ($1,$3)', [
    familyId, manager.personId, child.personId,
  ]);
  await admin.query("UPDATE person_compliance_profiles SET age_band = 'MINOR_14_17', minor_mode = true WHERE person_id = $1", [child.personId]);
  await admin.query(`INSERT INTO staff_assignments (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
    VALUES ($1, $2, 'SERVICE_CONTROL', 'GLOBAL', $1, clock_timestamp())`, [staff.accountId, staff.personId]);
  async function expectConcealed(token: string) {
    const response = await readWithdrawal(id, token);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(hiddenBody);
  }
  for (const token of [manager.token, child.token, staff.token]) await expectConcealed(token);
  await admin.query('UPDATE families SET created_by_person_id = $2 WHERE id = $1', [familyId, manager.personId]);
  const authorizedDetail = await fetch(`${origin}/api/v1/cases/${id}`, { headers: auth(manager.token) });
  expect(authorizedDetail.status).toBe(200);
  await expectConcealed(manager.token);
  await expectConcealed(original.token);
});

it('does not infer withdrawal from ordinary Case states', async () => {
  const label = randomUUID();
  const adult = await loginWithLabel(app, label);
  expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  const { id } = created.json();
  const hidden = await readWithdrawal(randomUUID(), adult.token);
  expect(hidden.status).toBe(404);
  const hiddenBody = await hidden.text();
  for (const state of ['OPEN', 'WAITING', 'LOST_CONTACT']) {
    const changed = await admin.query('UPDATE cases SET status = $2::case_status WHERE id = $1', [id, state]);
    expect(changed.rowCount).toBe(1);
    const response = await readWithdrawal(id, adult.token);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(hiddenBody);
  }
});

it.each(['WRONG_ACTOR', 'WRONG_REASON', 'WRONG_VERSION', 'MISSING', 'DUPLICATE', 'INVALID_TIME'] as const)(
  'does not return original withdrawal facts for %s event evidence', async state => {
    const label = randomUUID();
    const adult = await loginWithLabel(app, label);
    expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
    const created = await createCase(app, adult.token, label);
    expect(created.statusCode).toBe(201);
    const { id, version } = created.json();
    expect((await submit(id, adult.token, { reason: 'USER_WITHDREW' }, version)).status).toBe(200);
    const hidden = await readWithdrawal(randomUUID(), adult.token);
    expect(hidden.status).toBe(404);
    const hiddenBody = await hidden.text();
    const other = await loginWithLabel(app, randomUUID());
    const mutations = {
      WRONG_ACTOR: ["UPDATE case_events SET actor_account_id = $2 WHERE case_id = $1 AND event_type = 'CASE_CLOSED'", [id, other.accountId]],
      WRONG_REASON: [`UPDATE case_events SET metadata = metadata || '{"reason":"OUT_OF_SCOPE"}'::jsonb
        WHERE case_id = $1 AND event_type = 'CASE_CLOSED'`, [id]],
      WRONG_VERSION: [`UPDATE case_events SET metadata = metadata || jsonb_build_object('version', $2::int)
        WHERE case_id = $1 AND event_type = 'CASE_CLOSED'`, [id, version]],
      MISSING: ["DELETE FROM case_events WHERE case_id = $1 AND event_type = 'CASE_CLOSED'", [id]],
      INVALID_TIME: ["UPDATE case_events SET occurred_at = 'infinity' WHERE case_id = $1 AND event_type = 'CASE_CLOSED'", [id]],
      DUPLICATE: [`INSERT INTO case_events (case_id, family_id, actor_account_id, event_type, metadata, occurred_at)
        SELECT case_id, family_id, actor_account_id, event_type, metadata, occurred_at FROM case_events
        WHERE case_id = $1 AND event_type = 'CASE_CLOSED'`, [id]],
    } as const;
    const [statement, parameters] = mutations[state];
    // This disposable suite has no legitimate writer for conflicting historical evidence.
    await admin.query('BEGIN');
    try {
      await admin.query("SET LOCAL session_replication_role = 'replica'");
      const changed = await admin.query(statement, [...parameters]);
      expect(changed.rowCount).toBe(1);
      await admin.query('COMMIT');
    } finally {
      await admin.query('ROLLBACK');
    }
    const response = await readWithdrawal(id, adult.token);
    if (state === 'DUPLICATE' || state === 'INVALID_TIME') {
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
    } else {
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(hiddenBody);
    }
  },
);

it('withholds withdrawal on Profile lock conflict or a real event query failure', async () => {
  const label = randomUUID();
  const adult = await loginWithLabel(app, label);
  expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  const { id, version } = created.json();
  expect((await submit(id, adult.token, { reason: 'USER_WITHDREW' }, version)).status).toBe(200);
  const gate = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  await gate.connect();
  const serverError = { code: 'INTERNAL_ERROR', message: 'An internal error occurred' };
  try {
    await gate.query('BEGIN');
    await gate.query('SELECT person_id FROM person_compliance_profiles WHERE person_id = $1 FOR UPDATE', [adult.personId]);
    const conflict = await readWithdrawal(id, adult.token);
    expect(conflict.status).toBe(500);
    expect(await conflict.json()).toEqual(serverError);
  } finally {
    await gate.query('ROLLBACK');
    await gate.end();
  }
  expect((await readWithdrawal(id, adult.token)).status).toBe(200);
  // This name change is local to the isolated suite database.
  await admin.query('ALTER TABLE case_events RENAME TO isolated_unavailable_case_events');
  try {
    const fault = await readWithdrawal(id, adult.token);
    expect(fault.status).toBe(500);
    expect(await fault.json()).toEqual(serverError);
  } finally {
    await admin.query('ALTER TABLE isolated_unavailable_case_events RENAME TO case_events');
  }
  expect((await readWithdrawal(id, adult.token)).status).toBe(200);
});

it.each(['EXPIRED_OPEN', 'EXPIRED_CLOSED', 'REVOKED_CLOSED'] as const)(
  'rechecks withdrawal eligibility at a real Family lock wait for %s', async scenario => {
    const label = randomUUID();
    const adult = await loginWithLabel(app, label);
    const family = await createFamily(app, adult.token, label);
    expect(family.statusCode).toBe(201);
    const created = await createCase(app, adult.token, label);
    const { id, version } = created.json();
    if (scenario !== 'EXPIRED_OPEN') {
      expect((await submit(id, adult.token, { reason: 'USER_WITHDREW' }, version)).status).toBe(200);
    }
    const { rows: [account] } = await admin.query('SELECT session_epoch FROM accounts WHERE id=$1', [adult.accountId]);
    const gate = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
    await gate.connect();
    let pending: Promise<Response> | undefined;
    try {
      await gate.query('BEGIN');
      const { rows: [backend] } = await gate.query('SELECT pg_backend_pid() AS pid');
      await gate.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [family.json().id]);
      const expires = Math.ceil(Date.now() / 1000) + (scenario === 'REVOKED_CLOSED' ? 30 : 2);
      const token = signToken({ accountId: adult.accountId, epoch: account.session_epoch, exp: expires }, sessionSecret);
      pending = readWithdrawal(id, token);
      let blocked = false;
      for (let attempt = 0; attempt < 100 && !blocked; attempt += 1) {
        const { rowCount } = await admin.query(
          "SELECT 1 FROM pg_stat_activity WHERE usename='xiaoshuyin_app' AND $1=ANY(pg_blocking_pids(pid))",
          [backend.pid],
        );
        blocked = rowCount === 1;
        if (!blocked) await pause(10);
      }
      expect(blocked).toBe(true);
      if (scenario === 'REVOKED_CLOSED') {
        const revoked = await gate.query('DELETE FROM family_members WHERE family_id = $1 AND person_id = $2', [
          family.json().id, adult.personId,
        ]);
        expect(revoked.rowCount).toBe(1);
      } else {
        await pause(Math.max(0, expires * 1000 - Date.now() + 15));
      }
      await gate.query('COMMIT');
      const response = await pending;
      expect(response.status).toBe(scenario === 'REVOKED_CLOSED' ? 404 : 401);
      expect((await response.json()).code).toBe(scenario === 'REVOKED_CLOSED' ? 'CASE_NOT_FOUND' : 'UNAUTHENTICATED');
    } finally {
      await gate.query('ROLLBACK');
      await gate.end();
      if (pending) await pending;
    }
  },
);

it('guards ordinary runtime mutations and reserves no durable pending closure slot', async () => {
  const adult = await loginWithLabel(app, randomUUID());
  const label = randomUUID();
  const family = await createFamily(app, adult.token, label);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id } = created.json();
  const familyId = family.json().id;
  const scope = { accountId: adult.accountId, personId: adult.personId, familyId, purpose: 'FAMILY_MANAGEMENT' as const };
  for (const statement of [
    "UPDATE cases SET status='CLOSED' WHERE id=$1",
    "UPDATE cases SET phase='CLOSED' WHERE id=$1",
  ]) {
    await expect(withRlsTransaction(runtime, scope, tx => tx.query(statement, [id])))
      .rejects.toMatchObject({ code: '42501' });
  }
  await expect(withRlsTransaction(runtime, scope, tx => tx.query(
    "INSERT INTO case_events (case_id, family_id, actor_account_id, event_type, metadata) VALUES ($1,$2,$3,'CASE_CLOSED','{}')",
    [id, familyId, adult.accountId],
  ))).rejects.toMatchObject({ code: '42501' });

  const slot = (status: number) => withRlsTransaction(runtime, scope, tx => tx.query(
    `INSERT INTO idempotency_keys (actor_account_id, command_type, idempotency_key_bytes,
       request_hash, response_status, response_body) VALUES ($1, 'CASE_CLOSE', $2, $3, $4, '{}')`,
    [adult.accountId, Buffer.from(randomUUID(), 'utf16le'), 'a'.repeat(64), status],
  ));
  await expect(slot(200)).rejects.toMatchObject({ code: '42501' });
  await expect(slot(0)).rejects.toMatchObject({ code: '23514', message: 'CASE_CLOSURE_INCOMPLETE' });
  const { rows: [state] } = await admin.query("SELECT status, phase FROM cases WHERE id=$1", [id]);
  expect(state).toEqual({ status: 'OPEN', phase: created.json().phase });
});

it.each(['COMMIT_REJECTED', 'ACK_LOST'] as const)('recovers exactly one settlement after %s', async failure => {
  const adult = await loginWithLabel(app, randomUUID());
  const label = randomUUID();
  expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  const key = randomUUID();
  const decision = { reason: 'USER_WITHDREW' };
  const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
  const closureClients = new WeakSet<pg.Client>();
  let faultCount = 0;
  const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const sql = args[0];
    if (typeof sql === 'string' && sql.includes('SELECT app.commit_caregiver_case_closure')) {
      closureClients.add(this);
    }
    if (sql === 'COMMIT' && closureClients.has(this)) {
      faultCount += 1;
      const error = Object.assign(new Error('isolated closure commit fault fixture'), { code: '08006' });
      if (failure === 'ACK_LOST') return Promise.resolve(originalQuery.apply(this, args)).then(() => { throw error; });
      return Promise.reject(error);
    }
    return originalQuery.apply(this, args);
  });
  try {
    const failed = await submit(id, adult.token, decision, version, key);
    expect(failed.status).toBe(500);
    expect(faultCount).toBe(1);
  } finally {
    spy.mockRestore();
  }
  const { rows: [afterFault] } = await admin.query(
    'SELECT status, version FROM public.cases WHERE id=$1',
    [id],
  );
  expect(afterFault).toEqual(failure === 'ACK_LOST'
    ? { status: 'CLOSED', version: version + 1 }
    : { status: 'OPEN', version });
  const recovered = await submit(id, adult.token, decision, version, key);
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toMatchObject({ caseId: id, caseVersion: version + 1 });
  const { rows: [counts] } = await admin.query(`SELECT
    (SELECT count(*)::int FROM app.case_caregiver_closures WHERE case_id=$1) AS facts,
    (SELECT count(*)::int FROM public.case_events WHERE case_id=$1 AND event_type='CASE_CLOSED') AS events,
    (SELECT count(*)::int FROM business_audit_events WHERE resource_id=$1 AND event_type='CASE_CLOSED') AS audits,
    (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2 AND command_type='CASE_CLOSE') AS receipts`,
    [id, adult.accountId],
  );
  expect(counts).toEqual({ facts: 1, events: 1, audits: 1, receipts: 1 });
});

it.each(['SAFETY_FIRST', 'CLOSURE_FIRST'] as const)('keeps Safety and closure outcomes distinct when %s', async order => {
  const adult = await loginWithLabel(app, randomUUID());
  const label = randomUUID();
  expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  const identity = { policyRef: 'policy.t907', policyVersion: '1', ruleRef: 'rule.t907', ruleVersion: '1' };
  const decision = runSafetyPrecheck({
    case: { caseId: id, status: 'OPEN', version }, trustedPolicyIdentity: identity,
    approvedEvaluation: { outcome: 'HOLD_REQUIRED', ...identity, riskCategoryRef: 'CATEGORY_T907',
      evidenceRefs: [{ kind: 'EVIDENCE', ref: 'ref-t907' }] },
  });
  const hold = () => enterSafetyHold(runtime, {
    accountId: adult.accountId, personId: adult.personId, caseId: id, expectedCaseVersion: version,
    idempotencyKey: randomUUID(), decision, trustedPolicyIdentity: identity,
  });
  const close = () => submit(id, adult.token, { reason: 'USER_WITHDREW' }, version);
  if (order === 'SAFETY_FIRST') {
    expect((await hold()).status).toBe(200);
    const refused = await close();
    expect(refused.status).toBe(409);
    expect((await refused.json()).code).toBe('SAFETY_HOLD_BLOCKED');
  } else {
    expect((await close()).status).toBe(200);
    await expect(hold()).rejects.toMatchObject({ code: 'SAFETY_PRECHECK_STALE' });
  }
  const { rows: [state] } = await admin.query(`SELECT status, version,
    (SELECT count(*)::int FROM risk_events WHERE case_id=$1) AS risks,
    (SELECT count(*)::int FROM app.case_caregiver_closures WHERE case_id=$1) AS closures
    FROM cases WHERE id=$1`, [id]);
  expect(state).toEqual(order === 'SAFETY_FIRST'
    ? { status: 'SAFETY_HOLD', version: version + 1, risks: 1, closures: 0 }
    : { status: 'CLOSED', version: version + 1, risks: 0, closures: 1 });
});

it('rechecks real session expiry after waiting on the Family lock and leaves no closure or receipt', async () => {
  const adult = await loginWithLabel(app, randomUUID());
  const label = randomUUID();
  const family = await createFamily(app, adult.token, label);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  const { rows: [account] } = await admin.query('SELECT session_epoch FROM accounts WHERE id=$1', [adult.accountId]);
  const gate = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  await gate.connect();
  let pending: ReturnType<typeof submit> | undefined;
  try {
    await gate.query('BEGIN');
    const { rows: [backend] } = await gate.query('SELECT pg_backend_pid() AS pid');
    await gate.query('SELECT id FROM families WHERE id=$1 FOR UPDATE', [family.json().id]);
    const expires = Math.ceil(Date.now() / 1000) + 2;
    const token = signToken({ accountId: adult.accountId, epoch: account.session_epoch, exp: expires }, sessionSecret);
    pending = submit(id, token, { reason: 'USER_WITHDREW' }, version);
    let blocked = false;
    for (let attempt = 0; attempt < 100 && !blocked; attempt += 1) {
      const { rowCount } = await admin.query(
        "SELECT 1 FROM pg_stat_activity WHERE usename='xiaoshuyin_app' AND $1=ANY(pg_blocking_pids(pid))",
        [backend.pid],
      );
      blocked = rowCount === 1;
      if (!blocked) await pause(10);
    }
    expect(blocked).toBe(true);
    await pause(Math.max(0, expires * 1000 - Date.now() + 15));
    await gate.query('COMMIT');
    expect((await pending).status).toBe(401);
  } finally {
    await gate.query('ROLLBACK');
    await gate.end();
    if (pending) await pending;
  }
  const { rows: [state] } = await admin.query(`SELECT status, version,
    (SELECT count(*)::int FROM app.case_caregiver_closures WHERE case_id=$1) AS closures,
    (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2 AND command_type='CASE_CLOSE') AS receipts
    FROM cases WHERE id=$1`, [id, adult.accountId]);
  expect(state).toEqual({ status: 'OPEN', version, closures: 0, receipts: 0 });
});

it('withholds the receipt and ETag if its session expires during HTTP serialization', async () => {
  const adult = await loginWithLabel(app, randomUUID());
  const label = randomUUID();
  expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  const { rows: [account] } = await admin.query('SELECT session_epoch FROM accounts WHERE id=$1', [adult.accountId]);
  const expires = Math.ceil(Date.now() / 1000) + 30;
  const token = signToken({ accountId: adult.accountId, epoch: account.session_epoch, exp: expires }, sessionSecret);
  const key = randomUUID();
  const decision = { reason: 'USER_WITHDREW' };
  expect((await submit(id, token, decision, version, key)).status).toBe(200);

  const realNow = Date.now;
  const realStringify = JSON.stringify;
  const realQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
  const closureClients = new WeakSet<pg.Client>();
  let committed = false;
  let serialized = false;
  const querySpy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const sql = args[0];
    if (typeof sql === 'string' && (sql.includes('SELECT app.commit_caregiver_case_closure') ||
      sql.includes("AND event_type = 'CASE_CLOSED'"))) closureClients.add(this);
    const result = realQuery.apply(this, args);
    if (sql === 'COMMIT' && closureClients.has(this)) return Promise.resolve(result).then(value => {
      committed = true;
      return value;
    });
    return result;
  });
  const clockSpy = vi.spyOn(Date, 'now').mockImplementation(() => serialized ? expires * 1000 : realNow());
  const jsonSpy = vi.spyOn(JSON, 'stringify').mockImplementation((value, replacer, space) => {
    if (committed && value?.caseId === id && value?.closureReason === 'USER_WITHDREW') serialized = true;
    return realStringify(value, replacer as never, space);
  });
  try {
    const withheld = await submit(id, token, decision, version, key);
    expect(committed && serialized).toBe(true);
    expect(withheld.status).toBe(401);
    expect(withheld.headers.has('ETag')).toBe(false);
    expect((await withheld.json()).code).toBe('UNAUTHENTICATED');

    committed = false;
    serialized = false;
    const withheldHistory = await readWithdrawal(id, token);
    expect(committed && serialized).toBe(true);
    expect(withheldHistory.status).toBe(401);
    expect((await withheldHistory.json()).code).toBe('UNAUTHENTICATED');
  } finally {
    querySpy.mockRestore();
    clockSpy.mockRestore();
    jsonSpy.mockRestore();
  }
});

it('returns CASE_NOT_OPEN without writes for a current primary in LOST_CONTACT', async () => {
  const adult = await loginWithLabel(app, randomUUID());
  const label = randomUUID();
  expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  // Seed the pre-existing status only. Submit closure through the normal TCP route.
  await admin.query("UPDATE cases SET status='LOST_CONTACT' WHERE id=$1", [id]);
  const snapshot = async () => (await admin.query(`SELECT to_jsonb(c) AS case_row,
    (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM case_followup_schedules s WHERE s.case_id=c.id) AS schedules,
    (SELECT count(*)::int FROM app.case_caregiver_closures f WHERE f.case_id=c.id) AS closures,
    (SELECT count(*)::int FROM case_events e WHERE e.case_id=c.id AND e.event_type='CASE_CLOSED') AS events,
    (SELECT count(*)::int FROM business_audit_events a WHERE a.resource_id=c.id AND a.event_type='CASE_CLOSED') AS audits,
    (SELECT count(*)::int FROM idempotency_keys k WHERE k.actor_account_id=$2 AND k.command_type='CASE_CLOSE') AS receipts
    FROM cases c WHERE c.id=$1`, [id, adult.accountId])).rows;
  const before = await snapshot();
  expect(before[0]).toMatchObject({ case_row: { status: 'LOST_CONTACT', is_primary: true, version },
    closures: 0, events: 0, audits: 0, receipts: 0 });
  const response = await submit(id, adult.token, { reason: 'USER_WITHDREW' }, version);
  expect(response.status).toBe(409);
  expect((await response.json()).code).toBe('CASE_NOT_OPEN');
  expect(await snapshot()).toEqual(before);
});

it.each([
  ['signing key', 'reviews', 500],
  ['signing key', 'business_audit_events', 500],
  ['session', 'reviews', 401],
  ['session', 'business_audit_events', 401],
] as const)(
  'rolls back a closure whose %s expires while waiting on %s',
  async (expiry, relation, status) => {
    const adult = await loginWithLabel(app, randomUUID());
    const label = randomUUID();
    expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
    const created = await createCase(app, adult.token, label);
    expect(created.statusCode).toBe(201);
    const { id, version } = created.json();
    const gate = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
    await gate.connect();
    const requestKey = randomUUID();
    const keyId = `closure-rotation-${randomUUID()}`;
    const key = randomBytes(32);
    let pending: ReturnType<typeof submit> | undefined;
    try {
      await gate.query('BEGIN');
      const { rows: [backend] } = await gate.query('SELECT pg_backend_pid() AS pid');
      await gate.query(`LOCK TABLE public.${relation} IN ACCESS EXCLUSIVE MODE`);
      const { rows: [clock] } = await admin.query<{ epoch: number; session_epoch: number }>(
        'SELECT ceil(extract(epoch FROM clock_timestamp()))::int AS epoch, session_epoch FROM accounts WHERE id=$1',
        [adult.accountId],
      );
      const sessionEnd = clock!.epoch + (expiry === 'session' ? 3 : 30);
      const deadline = new Date((expiry === 'session' ? sessionEnd : clock!.epoch + 3) * 1000);
      const token = signToken({ accountId: adult.accountId, epoch: clock!.session_epoch, exp: sessionEnd }, sessionSecret);
      if (expiry === 'signing key') {
        await admin.query(
          'INSERT INTO app.caregiver_draft_commit_keys(key_id, secret, accept_until) VALUES ($1, $2, $3)',
          [keyId, key, deadline],
        );
        vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY_ID', keyId);
        vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY', key.toString('hex'));
      }
      pending = submit(id, token, { reason: 'USER_WITHDREW' }, version, requestKey);

      let verifiedWait = false;
      for (let attempt = 0; attempt < 100 && !verifiedWait; attempt += 1) {
        const { rowCount } = await admin.query(`SELECT 1 FROM pg_stat_activity
          WHERE usename='xiaoshuyin_app' AND $1=ANY(pg_blocking_pids(pid))
            AND query LIKE 'SELECT app.commit_caregiver_case_closure(%'
            AND clock_timestamp() < $2`, [backend.pid, deadline]);
        verifiedWait = rowCount === 1;
        if (!verifiedWait) await pause(10);
      }
      expect(verifiedWait).toBe(true);

      const { rows: [remaining] } = await admin.query(
        'SELECT greatest(0, ceil(extract(epoch FROM ($1::timestamptz - clock_timestamp())) * 1000))::int AS remaining',
        [deadline],
      );
      await pause(remaining.remaining + 15);
      expect((await admin.query('SELECT clock_timestamp() >= $1 AS expired', [deadline])).rows[0].expired).toBe(true);
      await gate.query('COMMIT');
      const expired = await pending;
      expect(expired.status).toBe(status);
      expect((await expired.json()).code).toBe(expiry === 'session' ? 'UNAUTHENTICATED' : 'INTERNAL_ERROR');
      const { rows: [state] } = await admin.query(`SELECT status, phase, is_primary, version,
        (SELECT count(*)::int FROM app.case_caregiver_closures WHERE case_id=$1) AS facts,
        (SELECT count(*)::int FROM case_events WHERE case_id=$1 AND event_type='CASE_CLOSED') AS events,
        (SELECT count(*)::int FROM business_audit_events WHERE resource_id=$1 AND event_type='CASE_CLOSED') AS audits,
        (SELECT count(*)::int FROM idempotency_keys WHERE actor_account_id=$2 AND command_type='CASE_CLOSE') AS receipts,
        (SELECT count(*)::int FROM case_followup_schedules WHERE case_id=$1) AS schedules,
        (SELECT count(*)::int FROM pgboss.job j JOIN case_followup_schedules s
          ON j.data->>'scheduleId'=s.id::text WHERE s.case_id=$1) AS jobs
        FROM cases WHERE id=$1`, [id, adult.accountId]);
      expect(state).toEqual({ status: 'OPEN', phase: created.json().phase, is_primary: true, version,
        facts: 0, events: 0, audits: 0, receipts: 0, schedules: 0, jobs: 0 });
    } finally {
      await gate.query('ROLLBACK');
      await gate.end();
      if (pending) await pending;
      vi.unstubAllEnvs();
    }
    const retried = await submit(id, adult.token, { reason: 'USER_WITHDREW' }, version, requestKey);
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({ caseId: id, caseVersion: version + 1 });
  },
);

it('settles with a still-accepted retiring key and replays the same receipt with the current key', async () => {
  const adult = await loginWithLabel(app, randomUUID());
  const label = randomUUID();
  expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  const requestKey = randomUUID();
  const decision = { reason: 'USER_WITHDREW' };
  const retiringId = `closure-retiring-${randomUUID()}`;
  const retiringKey = randomBytes(32);
  await admin.query(`INSERT INTO app.caregiver_draft_commit_keys(key_id, secret, accept_until)
    VALUES ($1, $2, clock_timestamp() + interval '10 seconds')`, [retiringId, retiringKey]);
  let receipt: unknown;
  try {
    vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY_ID', retiringId);
    vi.stubEnv('CAREGIVER_DRAFT_COMMIT_KEY', retiringKey.toString('hex'));
    const committed = await submit(id, adult.token, decision, version, requestKey);
    expect(committed.status).toBe(200);
    receipt = await committed.json();
  } finally {
    vi.unstubAllEnvs();
  }
  const replay = await submit(id, adult.token, decision, version, requestKey);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(receipt);
});
