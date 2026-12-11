import { registerCaregiverReviewCompleteFixture, type ActiveFixture } from '../support/caregiver-review-complete-fixture.js';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withIdentityTransaction, withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { readCaregiverCurrentConfirmedReturn } from '../../packages/domain/src/caregiver-action-plan.js';
import { auth, createFamily, login } from '../setup/api.js';
import { createCase } from '../setup/participation.js';

const file = '088_phase4_caregiver_current_confirmed_return.sql';
const newReader = 'app.read_caregiver_current_confirmed_return(uuid)';
const historyReader = 'app.read_caregiver_followups(uuid,uuid)';
const exec = promisify(execFile);

async function acl(client: pg.Client | pg.Pool) {
  return (await client.query(`SELECT
    (SELECT to_jsonb(f) FROM (
      SELECT pg_get_functiondef(oid) AS definition, proacl::text AS acl
      FROM pg_proc WHERE oid=to_regprocedure($1)
    ) f) AS history,
    (SELECT to_jsonb(f) FROM (
      SELECT pg_get_userbyid(proowner) AS owner, prosecdef AS definer, proconfig AS settings,
        has_function_privilege('xiaoshuyin_app',oid,'EXECUTE') AS app_execute,
        EXISTS(SELECT FROM aclexplode(proacl) grant_entry WHERE grantee=0 AND privilege_type='EXECUTE') AS public_execute
      FROM pg_proc WHERE oid=to_regprocedure($2)
    ) f) AS current,
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.relname) FROM (
      SELECT relname, relrowsecurity, relforcerowsecurity, relacl::text,
        has_table_privilege('xiaoshuyin_app',oid,'SELECT') AS app_read,
        has_table_privilege('xiaoshuyin_app',oid,'INSERT,UPDATE,DELETE') AS app_write
      FROM pg_class WHERE oid IN ('public.case_followup_schedules'::regclass,
        'app.caregiver_case_review_proofs'::regclass)
    ) t) AS protected`, [historyReader, newReader])).rows[0];
}

describe('T007 current confirmed caregiver return PostgreSQL boundaries', () => {
  const fixture = registerCaregiverReviewCompleteFixture();

  function appRead(f: ActiveFixture, caseId = f.caseId) {
    return withRlsTransaction(fixture.pool, { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' },
      tx => readCaregiverCurrentConfirmedReturn(tx, caseId));
  }

  async function settledReturn() {
    const f = await fixture.activeFixture();
    const { review } = await fixture.open(f);
    const result = await fixture.mutate(f, fixture.completeBody(f, review, 'CONTINUE'), fixture.headers(f, review.caseVersion));
    expect(result.statusCode, result.body).toBe(200);
    return { f, reviewId: review.id as string };
  }

  it('NR2 distinguishes app-role scope rejection from an authorized Case without a confirmed fact', async () => {
    const f = await fixture.activeFixture();
    const other = await fixture.activeFixture();
    expect(await appRead(f)).toEqual({ candidate: null });
    expect(await appRead(f, other.caseId)).toBeUndefined();
    expect(await withIdentityTransaction(fixture.pool, { accountId: f.manager.accountId, purpose: 'SELF_IDENTITY' },
      tx => readCaregiverCurrentConfirmedReturn(tx, f.caseId))).toBeUndefined();
    expect((await fixture.admin.query('SELECT candidate FROM app.read_caregiver_current_confirmed_return($1)', [f.caseId])).rows).toEqual([]);
    await fixture.admin.query("UPDATE person_compliance_profiles SET effective_at=clock_timestamp()+interval '1 day' WHERE person_id=$1",
      [f.manager.personId]);
    expect(await appRead(f)).toBeUndefined();
  });

  it('NR2 follows persisted state after due time and suppresses conflicting later non-CONTINUE sources', async () => {
    const { f, reviewId } = await settledReturn();
    const candidate = (await appRead(f))?.candidate;
    expect(candidate).toMatchObject({ state: 'SCHEDULED', planVersionId: f.plan.id, reviewId });

    // Age the one isolated fixture row without a multi-day wait. This changes
    // the stored timestamp only, while the latest settled source and status stay intact.
    const { rows: [aged] } = await fixture.admin.query(`UPDATE case_followup_schedules
      SET due_at=clock_timestamp()-interval '1 day' WHERE case_id=$1 AND review_id=$2
      RETURNING to_char(due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS due_at`, [f.caseId, reviewId]);
    expect(aged).toBeDefined();
    expect(await appRead(f)).toEqual({ candidate: { ...(candidate as object), dueAt: aged.due_at } });

    // A deliberately conflicted database fixture exercises the no-fallback rule
    // independently of the pending 087 real RESUME command.
    const { rows: [newer] } = await fixture.admin.query(`INSERT INTO case_followup_schedules
      (case_id,family_id,plan_version_id,owner_person_id,schedule_revision,node_type,due_at,timezone,
       tracking_mode,status,created_reason,cancelled_at)
      SELECT case_id,family_id,id,owner_person_id,3,'REVIEW',review_at,'Etc/UTC',
       'USER_INITIATED_RETURN','CANCELLED','TEST_ONLY_DIFFERENT_SOURCE',clock_timestamp()
      FROM plan_versions WHERE id=$1 AND case_id=$2 RETURNING id`, [f.plan.id, f.caseId]);
    expect(newer).toBeDefined();
    const before = await fixture.effects(f);
    expect(await appRead(f)).toEqual({ candidate: null });
    const current = await fixture.request({ url: `/api/v1/cases/${f.caseId}/followups?view=CURRENT_CONFIRMED_RETURN`,
      headers: auth(f.manager.token) });
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json()).toEqual({ view: 'CURRENT_CONFIRMED_RETURN', state: 'UNAVAILABLE' });
    expect(await fixture.effects(f)).toEqual(before);
  });

  it('NR2 does not disclose a Review and schedule lacking the exact completed proof', async () => {
    const { f, reviewId } = await settledReturn();
    expect((await appRead(f))?.candidate).toMatchObject({ reviewId, state: 'SCHEDULED' });
    const missing = await fixture.admin.query(`DELETE FROM app.caregiver_case_review_proofs
      WHERE case_id=$1 AND review_id=$2 AND review_version=2 AND operation='CASE_COMPLETE_REVIEW'
      RETURNING nonce`, [f.caseId, reviewId]);
    expect(missing.rowCount).toBe(1);
    const before = await fixture.effects(f);
    expect(await appRead(f)).toEqual({ candidate: null });
    expect(await fixture.effects(f)).toEqual(before);
  });

  it.each(['empty', 'populated'] as const)('NR3 migrates the %s database with stable historical privileges and an exact no-op rerun',
    async mode => {
      const target = `p4return_${randomUUID().replaceAll('-', '')}`;
      const admin = fixture.admin;
      const migrations = mkdtemp(join(tmpdir(), 'p4return-'));
      const dbUrl = (name: string) => {
        const url = new URL(process.env[name]!);
        url.pathname = target;
        return url.toString();
      };
      const MIGRATION_DATABASE_URL = dbUrl('MIGRATION_DATABASE_URL');
      const client = new pg.Client({ connectionString: dbUrl('TEST_ADMIN_DATABASE_URL') });
      const migrate = (dir?: string) => exec(process.execPath, ['scripts/db-migrate.mjs'], {
        env: { ...process.env, MIGRATION_DATABASE_URL, MIGRATIONS_DIR: dir }, timeout: 15_000,
      });
      let created = false;
      try {
        await admin.query(`CREATE DATABASE "${target}" OWNER xiaoshuyin_migrator`);
        created = true;
        await client.connect();
        await client.query('CREATE EXTENSION IF NOT EXISTS vector');
        const facts = () => client.query("SELECT to_jsonb(c) AS row FROM cases c ORDER BY id").then(result => result.rows);
        const ledger = () => client.query("SELECT to_jsonb(m) AS row FROM schema_migrations m ORDER BY filename").then(result => result.rows);
        let baseline;
        if (mode === 'populated') {
          const directory = await migrations;
          for (const name of (await readdir('db/migrations')).filter(name => name.endsWith('.sql') && name !== file)) {
            await cp(join('db/migrations', name), join(directory, name));
          }
          await migrate(directory);
          const app = await buildApp({ env: { ...process.env, DATABASE_URL: dbUrl('DATABASE_URL') } });
          try {
            const label = randomUUID();
            const owner = await login(app, label);
            const family = await createFamily(app, owner.token, label);
            expect(family.statusCode, family.body).toBe(201);
            const kase = await createCase(app, owner.token, label);
            expect(kase.statusCode, kase.body).toBe(201);
          } finally {
            await app.close();
          }
          baseline = { acl: await acl(client), facts: await facts(), ledger: await ledger() };
          expect(baseline.facts).toHaveLength(1);
          expect(baseline.acl.current).toBeNull();
          expect(baseline.ledger.some(({ row }) => row.filename.startsWith('076_'))).toBe(true);
          expect(baseline.ledger.some(({ row }) => row.filename.startsWith('085_'))).toBe(true);
        }
        const applied = await migrate();
        expect(applied.stdout).toContain(`APPLY ${file}`);
        const after = { acl: await acl(client), facts: await facts(), ledger: await ledger() };
        expect(after.acl.current).toEqual({ owner: 'xiaoshuyin_migrator', definer: true,
          settings: ['search_path=pg_catalog, pg_temp'], app_execute: true, public_execute: false });
        expect(after.acl.protected).toHaveLength(2);
        for (const permissions of after.acl.protected) {
          expect(permissions).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true, app_read: false, app_write: false });
        }
        expect(after.ledger.filter(({ row }) => row.filename === file)).toEqual([{
          row: expect.objectContaining({ content_checksum: createHash('sha256').update(await readFile(join('db/migrations', file))).digest('hex') }),
        }]);
        if (baseline) {
          expect(after.acl.history).toEqual(baseline.acl.history);
          expect(after.acl.protected).toEqual(baseline.acl.protected);
          expect(after.facts).toEqual(baseline.facts);
          expect(after.ledger.filter(({ row }) => row.filename !== file)).toEqual(baseline.ledger);
        } else {
          expect(after.facts).toEqual([]);
        }
        const rerun = await migrate();
        expect(rerun.stdout).toMatch(/Migration complete: 0 new,/);
        expect(await acl(client)).toEqual(after.acl);
        expect(await facts()).toEqual(after.facts);
        expect(await ledger()).toEqual(after.ledger);
      } finally {
        await client.end();
        if (created) await admin.query(`DROP DATABASE "${target}"`);
        await rm(await migrations, { recursive: true });
      }
    }, 45_000);
});
