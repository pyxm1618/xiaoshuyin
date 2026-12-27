/**
 * T031 — Scope guard (FR-018 / FR-020 / SC-008).
 *
 * Case Core exposes exactly three operations and nothing else; the database
 * contains no participant / evidence / formulation / safety / plan / task /
 * notification objects, and `cases` carries no content columns.
 */

import { predecessorTableNames } from '../setup/phase4-migration-inventory.js';
import { expectDataRequestMigrationInventory, expectDialogueRunMigrationInventory } from '../setup/migrations.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { createAdminPool } from '../setup/db.js';
import { auth, commandHeaders, createFamily, loginWithLabel } from '../setup/api.js';
import { createCase } from '../setup/participation.js';

let verifyPool: pg.Pool;

const FORBIDDEN_ROUTE_FRAGMENTS = [
  '/cases/current',
  '/pause',
  '/resume',

  '/participants',
  '/evidence',
  '/statements',
  '/observations',
];

const FORBIDDEN_TABLES = [
  'participation_invites',
  'safety_states',
  'intervention_instances',
  'plan_versions',
  'tasks',
  'checkins',
  'reviews',
  'case_followup_schedules',
  'notifications',
  'notification_attempts',
  'ai_runs',
  'data_requests',
];

const FORBIDDEN_CASE_COLUMNS = [
  'title', 'summary', 'description', 'problem_description', 'problem_summary',
  'visibility', 'case_role', 'participant_id', 'deleted_at',
];

describe('Case scope guard (T031)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    verifyPool = createAdminPool();
  });

  afterAll(async () => {
    await verifyPool.end();
    await app.close();
  });

  it('preserves the approved Case core while later reviewed nested routes coexist', () => {
    const routes = app.printRoutes({ commonPrefix: false });
    // Collection: POST + GET (+ implicit HEAD). Detail: GET (+ HEAD).
    expect(routes).toContain('/api/v1/cases (POST, GET)');
    const caseBlock = routes.slice(routes.indexOf('/api/v1/cases'));
    expect(caseBlock).toContain('/:id (GET)');
    // Slice 3 adds exactly one approved nested public operation.
    expect(caseBlock).toContain('/messages (POST)');
    // Slice 7 adds exactly one approved nested public operation.
    expect(caseBlock).toContain('/switch-primary (POST)');
    // Exactly one Case subtree: no second `/cases/...` root line.
    const roots = routes.split('\n').filter((line) => line.includes('/api/v1/cases'));
    expect(roots.length).toBe(1);
  });

  it('registers only POST for switch and close and exactly GET and POST for recurrences', async () => {
    const routes = app.printRoutes({ commonPrefix: false });
    for (const path of ['/switch-primary', '/close']) {
      expect(routes).toContain(`${path} (POST)`);
      const url = `/api/v1/cases/:id${path}`;
      expect(app.hasRoute({ method: 'POST', url })).toBe(true);
      for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const) {
        expect(routes).not.toContain(`${path} (${method}`);
        expect(app.hasRoute({ method, url })).toBe(false);
      }
    }
    expect(routes).toContain('/recurrences (GET, POST)');
    const draftUrl = '/api/v1/cases/:id/plans/current-draft';
    expect(app.hasRoute({ method: 'GET', url: draftUrl })).toBe(true);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const) expect(app.hasRoute({method, url:draftUrl})).toBe(false);
    const pendingUrl = '/api/v1/cases/:id/plans/current-pending-confirmation';
    expect(app.hasRoute({ method: 'GET', url: pendingUrl })).toBe(true);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const) expect(app.hasRoute({method, url:pendingUrl})).toBe(false);
    const recurrenceUrl = '/api/v1/cases/:id/recurrences';
    for (const method of ['GET', 'POST'] as const) {
      expect(app.hasRoute({ method, url: recurrenceUrl })).toBe(true);
    }
    for (const method of ['PUT', 'PATCH', 'DELETE', 'HEAD'] as const) {
      expect(app.hasRoute({ method, url: recurrenceUrl })).toBe(false);
    }

    // Deny other verbs even for a real eligible source lookup, not just a missing id.
    const label = crypto.randomUUID();
    const adult = await loginWithLabel(app, label);
    expect((await createFamily(app, adult.token, label)).statusCode).toBe(201);
    const initial = await createCase(app, adult.token, label);
    expect(initial.statusCode).toBe(201);
    const { id, version } = initial.json();
    expect((await app.inject({
      method: 'POST', url: `/api/v1/cases/${id}/close`,
      headers: { ...commandHeaders(adult.token, 'scope-close'), 'if-match': `"case-v${version}"` },
      payload: { reason: 'USER_WITHDREW' },
    })).statusCode).toBe(200);
    const recurrence = await app.inject({
      method: 'POST', url: `/api/v1/cases/${id}/recurrences`,
      headers: { ...commandHeaders(adult.token, 'scope-recur'), 'if-match': `"case-v${version + 1}"` },
      payload: { intent: 'CREATE_RECURRENCE' },
    });
    expect(recurrence.statusCode).toBe(201);
    const url = `/api/v1/cases/${recurrence.json().caseId}/recurrences?view=SOURCE`;
    const read = await app.inject({ method: 'GET', url, headers: auth(adult.token) });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual({ view: 'SOURCE', sourceCaseId: id });
    for (const method of ['PUT', 'PATCH', 'DELETE', 'HEAD'] as const) {
      const denied = await app.inject({ method, url, headers: auth(adult.token) });
      expect(denied.statusCode, method).toBe(404);
      expect(denied.body).not.toContain(id);
    }
  });

  it('does not register any out-of-scope Case route', () => {
    const routes = app.printRoutes({ commonPrefix: false });
    for (const fragment of FORBIDDEN_ROUTE_FRAGMENTS) {
      expect(routes, `route fragment ${fragment}`).not.toContain(fragment);
    }
  });

  it('unregistered Case sub-paths really 404 at runtime', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/wechat',
      payload: { code: `t031_${Date.now()}` },
    });
    const token = login.json().sessionToken as string;
    // Resolve a current Family so the detail branch is reachable (otherwise the
    // Slice 1 Family semantics answer first).
    await app.inject({
      method: 'POST',
      url: '/api/v1/families',
      headers: {
        authorization: `Bearer ${token}`,
        'idempotency-key': `t031-fam-${Date.now()}`,
      },
      payload: {
        displayName: 'T031',
        creator: { ageBand: 'ADULT', ageBandSource: 'SELF_STATEMENT' },
      },
    });
    // `/cases/current` is not a registered route: it can only fall into the
    // `:id` parameter, where a non-UUID converges to the uniform Case-not-found
    // 404 — never a Case payload and never a dedicated route.
    const current = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/current',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(current.statusCode).toBe(404);
    expect(current.json()).toEqual({ code: 'CASE_NOT_FOUND', message: 'Case not found' });

    const nested = await app.inject({
      method: 'GET',
      url: '/api/v1/cases/x/switch-primary',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(nested.statusCode).toBe(404);
    const nestedBody = nested.json();
    for (const key of ['id', 'status', 'phase', 'primary', 'version', 'createdAt']) {
      expect(Object.keys(nestedBody)).not.toContain(key);
    }
  });

  it('database contains none of the out-of-scope tables', async () => {
    const { rows } = await verifyPool.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
    );
    const names = await predecessorTableNames(verifyPool, rows.map(row => row.tablename));
    const dialogueRunApplied = await expectDialogueRunMigrationInventory(verifyPool);
    const dataRequestApplied = await expectDataRequestMigrationInventory(verifyPool);
    for (const table of FORBIDDEN_TABLES) {
      if (dialogueRunApplied && table === 'ai_runs') continue;
      if (dataRequestApplied && table === 'data_requests') continue;
      expect(names, `forbidden table ${table}`).not.toContain(table);
    }
  });

  it('cases carries none of the forbidden content columns', async () => {
    const { rows } = await verifyPool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'cases'`
    );
    const cols = rows.map((r: any) => r.column_name);
    for (const col of FORBIDDEN_CASE_COLUMNS) {
      expect(cols, `forbidden column ${col}`).not.toContain(col);
    }
  });

  it('case_events exposes only the frozen event vocabulary and no read-audit vocabulary', async () => {
    const { rows } = await verifyPool.query(`
      SELECT pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = 'case_events'::regclass AND contype = 'c'
    `);
    const text = rows.map((r: any) => r.def).join(' ');
    expect(text).toContain('CASE_CREATED');
    // Slice 7 adds exactly two lifecycle event types (no read audit).
    expect(text).toContain('CASE_PRIMARY_ASSIGNED');
    expect(text).toContain('CASE_PRIMARY_REVOKED');
    for (const forbidden of ['CASE_VIEWED', 'CASE_LISTED', 'CASE_ACCESSED']) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('no access-log table exists', async () => {
    const { rows } = await verifyPool.query(
      `SELECT tablename FROM pg_tables
       WHERE schemaname = 'public' AND (tablename LIKE '%access%' OR tablename LIKE '%audit_log%')`
    );
    expect(rows).toEqual([]);
  });
});
