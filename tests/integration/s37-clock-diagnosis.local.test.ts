import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import { auth, createFamily, createMember, loginWithLabel } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

const sessionSecret = 's37-synthetic-session-only-not-for-use';

let closeDatabase: (() => Promise<void>) | undefined;
let app: Awaited<ReturnType<typeof buildApp>>;
let origin: string;
let admin: pg.Client;

beforeAll(async () => {
  process.env['SESSION_SECRET'] = sessionSecret;
  closeDatabase = await createGoalResponsibilityTestDatabase();
  admin = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  await admin.connect();
  const migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  await migrator.connect();
  try {
    await migrator.query(`
      SELECT app.publish_compliance_feature_policy(
        'DIGITAL_USE_ASSESSMENT_RUNTIME','v1',NULL,1,
        'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
        'Slice 37 synthetic assessment integration','evidence://slice37/integration',
        now() - interval '1 minute','migration:slice37-integration'
      )
    `);
  } finally {
    await migrator.end();
  }
  await admin.query("SET log_parameter_max_length = 0; SET log_parameter_max_length_on_error = 0");
  const keyId = `recurrence-test-${randomUUID()}`;
  const secret = randomBytes(32);
  await admin.query('INSERT INTO app.caregiver_draft_commit_keys(key_id, secret) VALUES ($1, $2)', [keyId, secret]);
  process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'] = keyId;
  process.env['CAREGIVER_DRAFT_COMMIT_KEY'] = secret.toString('hex');
  app = await buildApp();
  origin = await app.listen({ host: '127.0.0.1', port: 0 });
});
afterAll(async () => {
  await app?.close();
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

function postJson(path: string, token: string, body: object, key = randomUUID()) {
  return fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { ...auth(token), 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
}

function writeStatement(caseId: string, token: string, expectedCaseVersion: number) {
  return postJson(`/api/v1/cases/${caseId}/messages`, token, {
    mode: 'INITIAL_PROBLEM_STATEMENT',
    content: 'Synthetic current family concern for this round',
    source: 'SELF_STATEMENT',
    expectedCaseVersion,
    submission: { kind: 'CASE_SCOPED' },
  });
}

function recur(caseId: string, token: string, version: number, key = randomUUID(), body: unknown = { intent: 'CREATE_RECURRENCE' }) {
  return fetch(`${origin}/api/v1/cases/${caseId}/recurrences`, {
    method: 'POST',
    headers: { ...auth(token), 'Content-Type': 'application/json', 'Idempotency-Key': key, 'If-Match': `"case-v${version}"` },
    body: JSON.stringify(body),
  });
}


it('first changes only the application clock around the same normally written adult profile', async () => {
  const label = randomUUID();
  const adult = await loginWithLabel(app, label);
  const family = await createFamily(app, adult.token, label);
  expect(family.statusCode).toBe(201);
  const created = await createCase(app, adult.token, label);
  expect(created.statusCode).toBe(201);
  const { id, version } = created.json();
  const query = async () => {
    const { rows: [row] } = await admin.query(`
      SELECT p.effective_at, p.age_band, p.minor_mode, p.verified_source, c.status, c.version,
        m.person_id IS NOT NULL AS member, f.created_by_person_id=p.person_id AS creator,
        clock_timestamp() >= p.effective_at AS db_current,
        (SELECT count(*)::int FROM app.case_caregiver_closures WHERE case_id=c.id) AS closures,
        (SELECT count(*)::int FROM app.case_recurrence_links WHERE source_case_id=c.id) AS links
      FROM public.person_compliance_profiles p
      JOIN public.cases c ON c.id=$2
      JOIN public.families f ON f.id=c.family_id
      LEFT JOIN public.family_members m ON m.family_id=f.id AND m.person_id=p.person_id
      WHERE p.person_id=$1`, [adult.personId,id]);
    return row;
  };
  const original = await query();
  expect(original).toMatchObject({ age_band:'ADULT', minor_mode:false, verified_source:'SELF_STATEMENT',
    member:true, creator:true, db_current:true, status:'OPEN', version, closures:0, links:0 });
  const key = randomUUID();
  const observe = async (offset: number, endpoint: 'close' | 'recurrence', fn: () => Promise<Response>) => {
    const originalQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    const statements = { profileReads: 0, slotWrites: 0, protectedCalls: 0 };
    const spy = vi.spyOn(pg.Client.prototype,'query').mockImplementation(function(this:pg.Client,...args:unknown[]) {
      const sql = args[0];
      if (typeof sql === 'string') {
        if (sql.includes('FROM person_compliance_profiles WHERE person_id = $1')) statements.profileReads += 1;
        if (sql.includes('INSERT INTO idempotency_keys')) statements.slotWrites += 1;
        if (sql.includes('SELECT app.commit_caregiver_case_closure') || sql.includes('SELECT app.authorize_case_recurrence')) statements.protectedCalls += 1;
      }
      return originalQuery.apply(this,args);
    });
    vi.setSystemTime(original.effective_at.getTime()+offset);
    try {
      expect(new Date().getTime()-original.effective_at.getTime()).toBe(offset);
      const r=await fn();
      console.log('CLOCK_ONLY',endpoint, offset, statements, r.status, (await r.json()).code ?? null);
      return { status:r.status, ...statements };
    } finally {
      vi.useRealTimers();
      spy.mockRestore();
    }
  };
  const close = () => submit(id, adult.token, { reason:'USER_WITHDREW' },version,key);
  expect(await observe(-250,'close',close)).toMatchObject({status:404,profileReads:1,slotWrites:0,protectedCalls:0});
  expect(await query()).toEqual(original);
  expect(await observe(250,'close',close)).toMatchObject({status:200,protectedCalls:1});
  const closed=await query();
  expect(closed).toMatchObject({ db_current:true,status:'CLOSED',version:version+1,closures:1,links:0 });
  const recurKey = randomUUID();
  const recurrence = () => recur(id,adult.token,version+1,recurKey);
  expect(await observe(-250,'recurrence',recurrence)).toMatchObject({status:404,profileReads:1,slotWrites:0,protectedCalls:0});
  expect(await query()).toEqual(closed);
  expect(await observe(250,'recurrence',recurrence)).toMatchObject({status:201,protectedCalls:3});
  expect(await query()).toMatchObject({ closures:1,links:1 });
});
