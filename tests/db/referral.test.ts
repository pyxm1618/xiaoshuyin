/**
 * Slice 35 Group I — DB-level schema, guard, RLS and least-privilege evidence.
 *
 * Runs on real PostgreSQL 18 with the real migrator and runtime roles.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { caseIdempotencyKeyBytes, completeIdempotency, createProductionExceptionSupportSource, getReferral, listAcceptedStaffReferrals, reserveIdempotency } from '@xiaoshuyin/domain';
import { buildApp } from '../../apps/server/api/src/app.js';
import { commandHeaders, createFamily, loginWithLabel } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';
import {
  publishReferralOfferPolicy,
  referralFixtureContentHash,
  referralFixtureResource,
  referralTestResourceSource,
  seedReferralResourceScope,
  seedReferralOccurrence,
  seedReferralResources,
  withdrawReferralTestResource,
} from '../support/referral-source.js';

let closeDatabase: (() => Promise<void>) | undefined;
let migrator: pg.Client;
let appClient: pg.Client;
let app: Awaited<ReturnType<typeof buildApp>>;

interface Fixture {
  token: string;
  accountId: string;
  personId: string;
  familyId: string;
  caseId: string;
  caseVersion: number;
  referralId?: string;
}

const fixtures = new Map<string, Fixture>();

async function scenario(key: string): Promise<Fixture> {
  const existing = fixtures.get(key);
  if (existing) return existing;
  const label = randomUUID();
  const manager = await loginWithLabel(app, `s35db-${key}-${label}`);
  const family = await createFamily(app, manager.token, label);
  expect(family.statusCode, family.body).toBe(201);
  const created = await createCase(app, manager.token, label);
  expect(created.statusCode, created.body).toBe(201);
  const body = created.json() as { id: string; version: number };
  const fixture: Fixture = {
    token: manager.token,
    accountId: manager.accountId,
    personId: manager.personId,
    familyId: family.json().id as string,
    caseId: body.id,
    caseVersion: body.version,
  };
  await seedReferralResourceScope(migrator, fixture);
  fixtures.set(key, fixture);
  return fixture;
}

async function proposeReferral(fixture: Fixture, key = 'approved-current'): Promise<string> {
  const resource = referralFixtureResource(key);
  const created = await app.inject({
    method: 'POST',
    url: `/api/v1/cases/${fixture.caseId}/referrals`,
    headers: {
      ...commandHeaders(fixture.token),
      'if-match': `"case-v${fixture.caseVersion}"`,
    },
    payload: { resourceId: resource.resourceId, resourceVersion: resource.resourceVersion },
  });
  expect(created.statusCode, created.body).toBe(201);
  return (created.json() as { id: string }).id;
}

beforeAll(async () => {
  process.env['SESSION_SECRET'] = 'slice35-referral-db-session-secret-value!';
  closeDatabase = await createGoalResponsibilityTestDatabase();
  migrator = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  await migrator.connect();
  await seedReferralResources(migrator);
  await publishReferralOfferPolicy(migrator);
  appClient = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await appClient.connect();
  app = await buildApp({ referral: { resourceSource: referralTestResourceSource } });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await appClient?.end();
  await migrator?.end();
  await closeDatabase?.();
});

async function withRls<T>(
  ctx: { accountId: string; familyId: string; personId: string },
  fn: (client: pg.Client) => Promise<T>
): Promise<T> {
  await appClient.query('BEGIN');
  try {
    await appClient.query('SELECT app.set_identity_context($1, $2)', [
      ctx.accountId,
      'FAMILY_MANAGEMENT',
    ]);
    await appClient.query('SELECT app.set_family_context($1, $2, $3)', [
      ctx.familyId,
      ctx.personId,
      'FAMILY_MANAGEMENT',
    ]);
    const result = await fn(appClient);
    await appClient.query('COMMIT');
    return result;
  } catch (error) {
    await appClient.query('ROLLBACK');
    throw error;
  }
}

async function withMigratorFamily<T>(
  familyId: string,
  fn: (client: pg.Client) => Promise<T>
): Promise<T> {
  await migrator.query('BEGIN');
  try {
    await migrator.query("SELECT set_config('app.family_id', $1, true)", [familyId]);
    const result = await fn(migrator);
    await migrator.query('COMMIT');
    return result;
  } catch (error) {
    await migrator.query('ROLLBACK');
    throw error;
  }
}

describe('Slice 35 migration 079 physical authority', () => {
  it('admits a non-member Staff actor through real C3 grants without opening Case or household reads', async () => {
    const target = await scenario('staff-context');
    const referralId = await proposeReferral(target);
    const accepted = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${target.caseId}/referrals/${referralId}/accept`,
      headers: { ...commandHeaders(target.token), 'if-match': '"referral-v1"' },
      payload: {},
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    const otherCase = await scenario('staff-context-other');
    await proposeReferral(otherCase);
    const staff = await loginWithLabel(app, `s35-staff-${randomUUID()}`);
    const operator = await loginWithLabel(app, `s35-operator-${randomUUID()}`);
    const admin = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
    await admin.connect();
    try {
      await admin.query(
        `INSERT INTO staff_assignments
             (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
           VALUES ($1, $2, 'SERVICE_CONTROL', 'GLOBAL', $1, clock_timestamp())`,
        [operator.accountId, operator.personId]
      );
    } finally {
      await admin.end();
    }
    const grant = (payload: object) => app.inject({
      method: 'POST',
      url: '/api/v1/staff/capability-grants',
      headers: commandHeaders(operator.token),
      payload,
    });
    const authority = {
      accountId: staff.accountId,
      personId: staff.personId,
      capability: 'EXCEPTION_SUPPORT',
      validFrom: new Date(Date.now() - 60_000).toISOString(),
      validUntil: null,
    };
    const parent = await grant({ ...authority, scope: 'GLOBAL' });
    expect(parent.statusCode, parent.body).toBe(200);
    const assignment = await grant({
      ...authority,
      scope: 'CASE',
      familyId: target.familyId,
      caseId: target.caseId,
      parentGrantId: parent.json().id,
    });
    expect(assignment.statusCode, assignment.body).toBe(200);

    const resource = referralFixtureResource('approved-current');
    const { reference } = await seedReferralOccurrence(migrator, {
      caseId: target.caseId, familyId: target.familyId, referralId,
      resourceId: resource.resourceId, resourceVersion: resource.resourceVersion,
      recordedBy: staff.accountId, processing: { kind: 'NOT_REQUIRED' },
      kind: 'CONTACT', outcome: 'FAILED', allowedUses: ['MARK_UNREACHABLE'],
    });
    const { rows: [occurrence] } = await migrator.query<{ occurred_at: Date }>(
      'SELECT occurred_at FROM referral_fixture.occurrences WHERE id = $1',
      [reference.recordId],
    );

    async function observeStaffScope() {
      await appClient.query('BEGIN');
      try {
        await appClient.query(
          "SELECT app.set_identity_context($1, 'REFERRAL_EXCEPTION_SUPPORT')", [staff.accountId]
        );
        const result = await appClient.query(
          'SELECT app.set_staff_referral_case_context($1, $2) AS family_id',
          [assignment.json().id, target.caseId]
        );
        expect(result.rows).toEqual([{ family_id: target.familyId }]);
        const source = createProductionExceptionSupportSource(appClient);
        const identity = { accountId: staff.accountId, personId: staff.personId };
        await expect(source.resolve({ ...identity, caseId: target.caseId })).resolves.toMatchObject({
          status: 'VERIFIED',
          assignmentId: assignment.json().id,
          familyId: target.familyId,
          caseId: target.caseId,
          ...identity,
        });
        await expect(source.resolve({ ...identity, caseId: otherCase.caseId })).resolves.toEqual({
          status: 'DENIED',
        });
        expect((await appClient.query('SELECT app_family_id() AS family_id')).rows)
          .toEqual([{ family_id: null }]);
        expect((await appClient.query('SELECT id FROM cases WHERE id = $1', [target.caseId])).rows)
          .toEqual([]);
        expect((await appClient.query('SELECT id FROM referrals')).rows).toEqual([{ id: referralId }]);
        const keyBytes = caseIdempotencyKeyBytes(randomUUID());
        expect(await reserveIdempotency(appClient, {
          actorAccountId: staff.accountId, commandType: 'REFERRAL_RECORD_CONTACTED',
          keyBytes, requestHash: '0'.repeat(64),
        })).toBe(true);
        const recordContact = (evidence: typeof reference, occurredAt: string) => appClient.query(
          `SELECT app.write_referral_command(
             'RECORD_CONTACTED', $1, $2, $3, 2, NULL, NULL, NULL, $4, $5, 0, '{}'::uuid[]
           )`,
          [target.caseId, target.familyId, referralId, JSON.stringify({ evidence, occurredAt }), keyBytes],
        );

        await appClient.query('SAVEPOINT before_contact');
        await expect(recordContact(
          { ...reference, recordId: randomUUID() }, occurrence!.occurred_at.toISOString(),
        )).rejects.toMatchObject({ code: '42501', message: 'REFERRAL_WRITE_SOURCE_REQUIRED' });
        await appClient.query('ROLLBACK TO SAVEPOINT before_contact');

        // The actual contact attempt exists. Its owner has only admitted this
        // record for evaluating an unreachable outcome.
        await expect(recordContact(reference, occurrence!.occurred_at.toISOString()))
          .rejects.toMatchObject({ code: '42501', message: 'REFERRAL_WRITE_SOURCE_REQUIRED' });

      } finally {
        await appClient.query('ROLLBACK');
      }
    }

    await observeStaffScope();
    const revoked = await app.inject({
      method: 'POST',
      url: `/api/v1/staff/capability-grants/${parent.json().id}/revoke`,
      headers: commandHeaders(operator.token),
    });
    expect(revoked.statusCode, revoked.body).toBe(200);
    await expect(observeStaffScope()).rejects.toMatchObject({ code: '42501' });
  });

  it('reads only the accepted same-case record under ordinary RLS with unchanged rows and event counts', async () => {
    const target = await scenario('accepted-reader');
    const other = await scenario('accepted-reader-other');
    const accept = async (fixture: Fixture, id: string) => {
      const result = await app.inject({
        method: 'POST',
        url: `/api/v1/cases/${fixture.caseId}/referrals/${id}/accept`,
        headers: { ...commandHeaders(fixture.token), 'if-match': '"referral-v1"' },
        payload: {},
      });
      expect(result.statusCode, result.body).toBe(200);
    };
    const acceptedId = await proposeReferral(target);
    await accept(target, acceptedId);
    const proposedId = await proposeReferral(target, 'approved-current-alternative');
    const otherAcceptedId = await proposeReferral(other);
    await accept(other, otherAcceptedId);

    const admin = new pg.Client({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
    const runtime = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    await admin.connect();
    const tx = await runtime.connect();
    const cases = [target.caseId, other.caseId];
    const observe = async () => ({
      rows: (await admin.query(
        'SELECT id, case_id, family_id, status, version, created_at, updated_at FROM referrals WHERE case_id = ANY($1::uuid[]) ORDER BY id',
        [cases]
      )).rows,
      counts: (await admin.query(`SELECT
          (SELECT count(*) FROM case_events WHERE case_id = ANY($1::uuid[]) AND event_type LIKE 'REFERRAL_%') AS events,
          (SELECT count(*) FROM business_audit_events WHERE resource_type = 'REFERRAL') AS audits,
          (SELECT count(*) FROM idempotency_keys WHERE command_type LIKE 'REFERRAL_%') AS idempotency`, [cases])).rows,
    });
    const withManager = async (fixture: Fixture, read: () => Promise<void>) => {
      await tx.query('BEGIN');
      try {
        await tx.query("SELECT app.set_identity_context($1, 'FAMILY_MANAGEMENT')", [fixture.accountId]);
        await tx.query("SELECT app.set_family_context($1, $2, 'FAMILY_MANAGEMENT')", [fixture.familyId, fixture.personId]);
        await read();
        await tx.query('COMMIT');
      } catch (error) {
        await tx.query('ROLLBACK');
        throw error;
      }
    };
    try {
      expect((await tx.query(
        'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user'
      )).rows).toStrictEqual([{ rolsuper: false, rolbypassrls: false }]);
      const before = await observe();
      expect(before.rows).toHaveLength(3);
      expect(before.rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: acceptedId, status: 'ACCEPTED', version: 2 }),
        expect.objectContaining({ id: proposedId, status: 'PROPOSED', version: 1 }),
        expect.objectContaining({ id: otherAcceptedId, status: 'ACCEPTED', version: 2 }),
      ]));
      const targetScope = { caseId: target.caseId, familyId: target.familyId };
      const otherScope = { caseId: other.caseId, familyId: other.familyId };
      await withManager(target, async () => {
        const original = await getReferral(tx, { caseId: target.caseId, referralId: acceptedId });
        // A lawful family manager has the same RLS read as the old readers;
        // this raw helper does not itself confer a Staff HTTP capability.
        await expect(listAcceptedStaffReferrals(tx, targetScope)).resolves.toStrictEqual([original]);
        await expect(listAcceptedStaffReferrals(tx, targetScope)).resolves.toStrictEqual([original]);
        await expect(listAcceptedStaffReferrals(tx, { caseId: target.caseId, familyId: other.familyId })).resolves.toEqual([]);
        await expect(listAcceptedStaffReferrals(tx, { caseId: other.caseId, familyId: target.familyId })).resolves.toEqual([]);
        await expect(listAcceptedStaffReferrals(tx, otherScope)).resolves.toEqual([]);
      });
      await withManager(other, async () => {
        const own = await getReferral(tx, { caseId: other.caseId, referralId: otherAcceptedId });
        await expect(listAcceptedStaffReferrals(tx, otherScope)).resolves.toStrictEqual([own]);
        await expect(listAcceptedStaffReferrals(tx, targetScope)).resolves.toEqual([]);
      });
      expect(await observe()).toStrictEqual(before);
    } finally {
      tx.release();
      await runtime.end();
      await admin.end();
    }
  });

  it('installs FORCE RLS, exact policies and least-privilege grants', async () => {
    const tables = await migrator.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
         FROM pg_class
        WHERE relnamespace = 'public'::regnamespace
          AND relname IN ('support_resources', 'referrals')
        ORDER BY relname`
    );
    expect(tables.rows).toEqual([
      { relname: 'referrals', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'support_resources', relrowsecurity: true, relforcerowsecurity: true },
    ]);

    const policies = await migrator.query<{ policyname: string; cmd: string; roles: string[] }>(
      `SELECT policyname, cmd, roles::text[] AS roles
         FROM pg_policies
        WHERE schemaname = 'public'
          AND (tablename IN ('support_resources', 'referrals')
               OR policyname IN ('case_events_staff_referral_history_read',
                                 'case_events_staff_referral_insert',
                                 'audit_staff_referral_history_read',
                                 'audit_staff_referral_insert'))
        ORDER BY policyname`
    );
    expect(policies.rows).toEqual([
      { policyname: 'audit_staff_referral_history_read', cmd: 'SELECT', roles: ['xiaoshuyin_app', 'xiaoshuyin_migrator'] },
      { policyname: 'audit_staff_referral_insert', cmd: 'INSERT', roles: ['xiaoshuyin_migrator'] },
      { policyname: 'case_events_staff_referral_history_read', cmd: 'SELECT', roles: ['xiaoshuyin_app', 'xiaoshuyin_migrator'] },
      { policyname: 'case_events_staff_referral_insert', cmd: 'INSERT', roles: ['xiaoshuyin_migrator'] },
      {
        policyname: 'referrals_family_scope',
        cmd: 'ALL',
        roles: ['xiaoshuyin_app', 'xiaoshuyin_migrator'],
      },
      { policyname: 'referrals_staff_select', cmd: 'SELECT', roles: ['xiaoshuyin_app', 'xiaoshuyin_migrator'] },
      { policyname: 'referrals_staff_update', cmd: 'UPDATE', roles: ['xiaoshuyin_migrator'] },
      { policyname: 'support_resources_migrator', cmd: 'ALL', roles: ['xiaoshuyin_migrator'] },
    ]);

    const grants = await migrator.query<{
      support_select: boolean;
      support_insert: boolean;
      support_update: boolean;
      referrals_select: boolean;
      referrals_insert: boolean;
      referrals_update: boolean;
      referrals_delete: boolean;
    }>(
      `SELECT
         has_table_privilege('xiaoshuyin_app','public.support_resources','SELECT') AS support_select,
         has_any_column_privilege('xiaoshuyin_app','public.support_resources','INSERT') AS support_insert,
         has_any_column_privilege('xiaoshuyin_app','public.support_resources','UPDATE') AS support_update,
         has_table_privilege('xiaoshuyin_app','public.referrals','SELECT') AS referrals_select,
         has_any_column_privilege('xiaoshuyin_app','public.referrals','INSERT') AS referrals_insert,
         has_any_column_privilege('xiaoshuyin_app','public.referrals','UPDATE') AS referrals_update,
         has_table_privilege('xiaoshuyin_app','public.referrals','DELETE') AS referrals_delete`
    );
    expect(grants.rows[0]).toEqual({
      support_select: false,
      support_insert: false,
      support_update: false,
      referrals_select: true,
      referrals_insert: false,
      referrals_update: false,
      referrals_delete: false,
    });

    const columns = await migrator.query<{ column_name: string; privilege_type: string }>(
      `SELECT column_name, privilege_type
         FROM information_schema.column_privileges
        WHERE grantee = 'xiaoshuyin_app'
          AND table_name = 'referrals'
          AND privilege_type IN ('INSERT','UPDATE')
        ORDER BY privilege_type, column_name`
    );
    expect(columns.rows).toEqual([]);

    const triggers = await migrator.query<{ tgname: string }>(
      `SELECT tgname
         FROM pg_trigger
        WHERE NOT tgisinternal
          AND tgname IN (
            'support_resources_append_only',
            'referrals_transition_guard',
            'referrals_transition_history_required',
            'zz_referrals_staff_referral_authority',
            'case_events_referral_consistency',
            'business_audit_referral_consistency'
          )
        ORDER BY tgname`
    );
    expect(triggers.rows.map((row) => row.tgname)).toEqual([
      'business_audit_referral_consistency',
      'case_events_referral_consistency',
      'referrals_transition_guard',
      'referrals_transition_history_required',
      'support_resources_append_only',
      'zz_referrals_staff_referral_authority',
    ]);

    const constraints = await migrator.query<{ conname: string }>(
      `SELECT conname
         FROM pg_constraint
        WHERE conrelid IN ('public.support_resources'::regclass, 'public.referrals'::regclass)
          AND conname IN (
            'support_resources_version_identity_key',
            'referrals_case_family_fk',
            'referrals_resource_version_fk',
            'referrals_status_check',
            'referrals_version_check'
          )
        ORDER BY conname`
    );
    expect(constraints.rows.map((row) => row.conname)).toEqual([
      'referrals_case_family_fk',
      'referrals_resource_version_fk',
      'referrals_status_check',
      'referrals_version_check',
      'support_resources_version_identity_key',
    ]);
  });

  it('enforces the append-only resource history', async () => {
    const resource = referralFixtureResource('approved-current');
    await expect(
      migrator.query(
        `UPDATE support_resources SET display_name = 'mutated'
          WHERE resource_id = $1 AND resource_version = $2`,
        [resource.resourceId, resource.resourceVersion]
      )
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      migrator.query(
        `DELETE FROM support_resources
          WHERE resource_id = $1 AND resource_version = $2`,
        [resource.resourceId, resource.resourceVersion]
      )
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects illegal initial state and direct illegal transitions', async () => {
    const a = await scenario('guard');
    const resource = referralFixtureResource('approved-current');

    await expect(
      withMigratorFamily(a.familyId, (client) =>
        client.query(
          `INSERT INTO referrals (case_id, family_id, resource_id, resource_version, status)
           VALUES ($1, $2, $3, $4, 'ACCEPTED')`,
          [a.caseId, a.familyId, resource.resourceId, resource.resourceVersion]
        )
      )
    ).rejects.toMatchObject({ code: '23514' });

    const referralId = await proposeReferral(a);
    await expect(
      withMigratorFamily(a.familyId, (client) =>
        client.query(
          `UPDATE referrals SET status = 'CONNECTED', version = version + 1
            WHERE id = $1`,
          [referralId]
        )
      )
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      withMigratorFamily(a.familyId, (client) =>
        client.query('DELETE FROM referrals WHERE id = $1', [referralId])
      )
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('requires the owned command, independent source and exact completed reservation at the runtime boundary', async () => {
    const fixture = await scenario('runtime-command');
    const admitted = referralFixtureResource('approved-current');
    const unsupported = referralFixtureResource('unverified-source');
    const reserve = (client: pg.Client, keyBytes: Buffer) => reserveIdempotency(client, {
      actorAccountId: fixture.accountId,
      commandType: 'REFERRAL_CREATE',
      keyBytes,
      requestHash: '0'.repeat(64),
    });
    const write = (client: pg.Client, key: Buffer, resource = admitted, epoch = 0) => client.query(
      `SELECT * FROM app.write_referral_command(
         'CREATE', $1, $2, NULL, $3, $4, $5, $6, '{}'::jsonb, $7, $8, '{}'::uuid[]
       )`,
      [fixture.caseId, fixture.familyId, fixture.caseVersion, resource.resourceId, resource.resourceVersion,
        referralFixtureContentHash(resource), key, epoch],
    );
    const counts = () => withMigratorFamily(fixture.familyId, (client) => client.query(
      `SELECT
         (SELECT count(*) FROM referrals WHERE case_id = $1) AS referrals,
         (SELECT count(*) FROM case_events WHERE case_id = $1 AND event_type LIKE 'REFERRAL_%') AS events,
         (SELECT count(*) FROM business_audit_events WHERE family_id = $2 AND resource_type = 'REFERRAL') AS audits`,
      [fixture.caseId, fixture.familyId],
    ));
    const before = (await counts()).rows;
    const key = caseIdempotencyKeyBytes(randomUUID());
    await expect(withRls(fixture, (client) => client.query(
      'INSERT INTO referrals (case_id, family_id, resource_id, resource_version) VALUES ($1, $2, $3, $4)',
      [fixture.caseId, fixture.familyId, admitted.resourceId, admitted.resourceVersion],
    ))).rejects.toMatchObject({ code: '42501' });
    await expect(withRls(fixture, (client) => client.query(
      'UPDATE referral_fixture.case_scopes SET audience = $2 WHERE case_id = $1',
      [fixture.caseId, 'forged'],
    ))).rejects.toMatchObject({ code: '42501', message: 'REFERRAL_FIXTURE_OWNER_REQUIRED' });
    await expect(withRls(fixture, (client) => write(client, key, admitted, -1)))
      .rejects.toMatchObject({ code: '42501', message: 'REFERRAL_ACCOUNT_INACTIVE' });
    await expect(withRls(fixture, (client) => write(client, key)))
      .rejects.toMatchObject({ code: '23514', message: 'REFERRAL_TRANSITION_RECEIPT_REQUIRED' });

    await expect(withRls(fixture, async (client) => {
      expect(await reserve(client, key)).toBe(true);
      await write(client, key, unsupported);
    })).rejects.toMatchObject({ code: '42501', message: 'REFERRAL_WRITE_SOURCE_REQUIRED' });

    await expect(withRls(fixture, async (client) => {
      expect(await reserve(client, key)).toBe(true);
      const { rows } = await write(client, key);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'PROPOSED', version: 1 });
    })).rejects.toMatchObject({ code: '23514', message: 'REFERRAL_TRANSITION_RECEIPT_REQUIRED' });

    await expect(withRls(fixture, async (client) => {
      const unrelated = caseIdempotencyKeyBytes(randomUUID());
      expect(await reserve(client, key)).toBe(true);
      expect(await reserve(client, unrelated)).toBe(true);
      const { rows: [row] } = await write(client, key);
      await completeIdempotency(client, {
        actorAccountId: fixture.accountId, commandType: 'REFERRAL_CREATE', keyBytes: unrelated, status: 201,
        body: { id: row.id, caseId: row.case_id, status: row.status, version: row.version, recordedAt: row.updated_at },
      });
    })).rejects.toMatchObject({ code: '23514', message: 'REFERRAL_TRANSITION_RECEIPT_REQUIRED' });

    expect((await counts()).rows).toEqual(before);
    const id = await proposeReferral(fixture);
    expect((await counts()).rows).toEqual([{ referrals: '1', events: '1', audits: '1' }]);
    await expect(withRls(fixture, (client) => client.query(
      `INSERT INTO case_events (family_id, case_id, actor_account_id, event_type, metadata)
       VALUES ($1, $2, $3, 'REFERRAL_CREATED', jsonb_build_object('referralId', $4::text))`,
      [fixture.familyId, fixture.caseId, fixture.accountId, id],
    ))).rejects.toMatchObject({ code: '42501', message: 'REFERRAL_COMMAND_REQUIRED' });
    await expect(withRls(fixture, (client) => client.query(
      `INSERT INTO business_audit_events (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
       VALUES ($1, $2, 'REFERRAL_CREATED', 'REFERRAL', $3, '{}'::jsonb)`,
      [fixture.familyId, fixture.accountId, id],
    ))).rejects.toMatchObject({ code: '42501', message: 'REFERRAL_COMMAND_REQUIRED' });
  });

  it('rejects referral events and audits that do not match the aggregate', async () => {
    const b = await scenario('event-guard');
    const referralId = await proposeReferral(b);

    await expect(
      withMigratorFamily(b.familyId, (client) =>
        client.query(
          `INSERT INTO case_events (family_id, case_id, actor_account_id, event_type, metadata)
           VALUES ($1, $2, $3, 'REFERRAL_ACCEPTED', $4::jsonb)`,
          [
            b.familyId,
            b.caseId,
            b.accountId,
            JSON.stringify({
              referralId,
              resourceId: referralFixtureResource('approved-current').resourceId,
              resourceVersion: 1,
              fromStatus: 'PROPOSED',
              toStatus: 'ACCEPTED',
              version: 2,
            }),
          ]
        )
      )
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      withMigratorFamily(b.familyId, (client) =>
        client.query(
          `INSERT INTO business_audit_events
             (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
           VALUES ($1, $2, 'REFERRAL_ACCEPTED', 'REFERRAL', $3, $4::jsonb)`,
          [b.familyId, b.accountId, referralId, JSON.stringify({ status: 'PROPOSED', version: 1 })]
        )
      )
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      withMigratorFamily(b.familyId, (client) =>
        client.query(
          `INSERT INTO business_audit_events
             (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
           VALUES ($1, $2, 'REFERRAL_CREATED', 'REFERRAL', $3, $4::jsonb)`,
          [b.familyId, b.accountId, referralId, JSON.stringify({ status: 'PROPOSED', version: 1 })]
        )
      )
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('rolls back a Referral version when its event or audit is missing', async () => {
    const fixture = await scenario('atomic-history');
    const referralId = await proposeReferral(fixture);
    const resource = referralFixtureResource('approved-current');

    for (const appendEvent of [false, true]) {
      await expect(
        withMigratorFamily(fixture.familyId, async (client) => {
          await client.query(
            `UPDATE referrals SET status = 'ACCEPTED', version = 2 WHERE id = $1`,
            [referralId]
          );
          if (appendEvent) {
            await client.query(
              `INSERT INTO case_events (family_id, case_id, actor_account_id, event_type, metadata)
               VALUES ($1, $2, $3, 'REFERRAL_ACCEPTED', $4::jsonb)`,
              [
                fixture.familyId,
                fixture.caseId,
                fixture.accountId,
                JSON.stringify({
                  referralId,
                  resourceId: resource.resourceId,
                  resourceVersion: resource.resourceVersion,
                  fromStatus: 'PROPOSED',
                  toStatus: 'ACCEPTED',
                  version: 2,
                }),
              ]
            );
          }
        })
      ).rejects.toMatchObject({ code: '23514', message: 'REFERRAL_TRANSITION_HISTORY_REQUIRED' });
    }

    const beforeRetry = await withMigratorFamily(fixture.familyId, (client) => client.query(
      `SELECT status, version,
          (SELECT count(*) FROM case_events WHERE metadata ->> 'referralId' = $1::text) AS history_count,
          (SELECT count(*) FROM business_audit_events
            WHERE resource_type = 'REFERRAL' AND resource_id = $1::uuid) AS audit_count
         FROM referrals WHERE id = $1::uuid`,
      [referralId]
    ));
    expect(beforeRetry.rows).toEqual([
      { status: 'PROPOSED', version: 1, history_count: '1', audit_count: '1' },
    ]);

    const accepted = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${fixture.caseId}/referrals/${referralId}/accept`,
      headers: { ...commandHeaders(fixture.token), 'if-match': '"referral-v1"' },
      payload: {},
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json()).toMatchObject({ status: 'ACCEPTED', version: 2 });

    await expect(
      withRls(fixture, (client) => client.query(
        `UPDATE referrals SET status = 'CONTACTED', version = 3 WHERE id = $1`,
        [referralId]
      ))
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('enforces Family-scoped RLS for referrals and resources', async () => {
    const a = await scenario('rls-a');
    const b = await scenario('rls-b');
    const referralId = await proposeReferral(a);

    const totals = await withRls(a, (client) =>
      client.query<{
        referrals: string;
        events: string;
        audits: string;
        idempotency: string;
        case_version: number;
        case_status: string;
      }>(
        `SELECT
           (SELECT count(*) FROM referrals WHERE case_id = $1) AS referrals,
           (SELECT count(*) FROM case_events
             WHERE case_id = $1 AND event_type LIKE 'REFERRAL_%') AS events,
           (SELECT count(*) FROM business_audit_events
             WHERE resource_type = 'REFERRAL' AND resource_id = $2) AS audits,
           (SELECT count(*) FROM idempotency_keys
             WHERE actor_account_id = $3 AND command_type LIKE 'REFERRAL_%') AS idempotency,
           (SELECT version FROM cases WHERE id = $1) AS case_version,
           (SELECT status FROM cases WHERE id = $1) AS case_status`,
        [a.caseId, referralId, a.accountId]
      )
    );
    expect(totals.rows[0]).toEqual({
      referrals: '1',
      events: '0',
      audits: '0',
      idempotency: '1',
      case_version: a.caseVersion,
      case_status: 'OPEN',
    });

    const noContext = await appClient.query('SELECT id FROM referrals');
    expect(noContext.rows).toEqual([]);

    const familyA = await withRls(a, (client) =>
      client.query<{ id: string }>('SELECT id FROM referrals ORDER BY id')
    );
    expect(familyA.rows.map((row) => row.id)).toContain(referralId);

    const familyB = await withRls(b, (client) =>
      client.query('SELECT id FROM referrals')
    );
    expect(familyB.rows).toEqual([]);

    const member = await loginWithLabel(app, `s35db-ordinary-member-${randomUUID()}`);
    await withMigratorFamily(a.familyId, (client) => client.query(
      'INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)',
      [a.familyId, member.personId]
    ));
    const memberAccess = await withRls({ ...member, familyId: a.familyId }, (client) =>
      client.query(
        'SELECT EXISTS (SELECT 1 FROM referrals WHERE id = $1) AS can_read_referral',
        [referralId],
      )
    );
    expect(memberAccess.rows).toEqual([{ can_read_referral: false }]);

    for (const household of [a, b]) {
      await expect(withRls(household, (client) =>
        client.query('SELECT resource_id, contact_path FROM support_resources'),
      )).rejects.toMatchObject({ code: '42501' });
    }

    const staffDenied = await withRls(a, (client) =>
      client.query<{ authorized: boolean }>(
        "SELECT app.staff_referral_case_authorized($1) AS authorized",
        [a.caseId]
      )
    );
    expect(staffDenied.rows[0]?.authorized).toBe(false);
    await expect(
      withRls(a, (client) =>
        client.query('SELECT app.set_staff_referral_case_context($1, $2)', [
          randomUUID(),
          a.caseId,
        ])
      )
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('verifies only the currently effective exact resource in a live household scope', async () => {
    const fixture = await scenario('resource-current');
    const current = referralFixtureResource('approved-current');
    const expired = referralFixtureResource('expired');
    const withdrawn = referralFixtureResource('withdrawn');
    const { rows: [privileges] } = await appClient.query(`
      SELECT has_function_privilege('app.referral_resource_current(uuid,integer)', 'EXECUTE') AS current,
             has_function_privilege('app.referral_resource_successor_at(uuid,integer)', 'EXECUTE') AS successor,
             has_function_privilege('app.referral_resource_projection_matches(uuid,integer,text)', 'EXECUTE') AS matches
    `);
    expect(privileges).toEqual({ current: false, successor: false, matches: false });

    await withRls(fixture, async (client) => {
      const resolve = (resource: typeof current) =>
        referralTestResourceSource(client as pg.PoolClient).resolve({
          caseId: fixture.caseId, familyId: fixture.familyId,
          resourceId: resource.resourceId, resourceVersion: resource.resourceVersion,
        });
      expect(await resolve(current)).toMatchObject({ status: 'VERIFIED' });
      for (const resource of [referralFixtureResource('approved-current-v2'), expired, withdrawn]) {
        expect(await resolve(resource)).toEqual({ status: 'UNAVAILABLE' });
      }
    });
  });

  it('makes a prior approval unavailable after an effective withdrawal is appended', async () => {
    const fixture = await scenario('withdrawal');
    const { resourceId, resourceVersion } = referralFixtureResource('approved-to-withdraw');
    const readAvailability = () => withRls(fixture, (client) =>
      referralTestResourceSource(client as pg.PoolClient).resolve({
        resourceId, resourceVersion, caseId: fixture.caseId, familyId: fixture.familyId,
      }));
    expect(await readAvailability()).toMatchObject({ status: 'VERIFIED' });
    const { rows: [beforeWithdrawal] } = await migrator.query<{ at: Date }>('SELECT clock_timestamp() AS at');
    expect(beforeWithdrawal?.at).toBeInstanceOf(Date);

    await withdrawReferralTestResource(migrator, 'approved-to-withdraw');

    expect(await readAvailability()).toEqual({ status: 'UNAVAILABLE' });
    const history = await migrator.query(
      `SELECT referral_fixture.resource_qualified_at($1, $2, $3) AS formerly_qualified,
              referral_fixture.resource_qualified_at($1, $2, clock_timestamp()) AS currently_qualified`,
      [resourceId, resourceVersion, beforeWithdrawal!.at],
    );
    expect(history.rows).toEqual([{ formerly_qualified: true, currently_qualified: false }]);

    const futureKey = 'approved-current-alternative';
    const future = referralFixtureResource(futureKey);
    await withdrawReferralTestResource(migrator, futureKey, 3600);
    const { rows: [successor] } = await migrator.query<{ valid_from: Date }>(
      'SELECT valid_from FROM support_resources WHERE resource_id = $1 AND resource_version = $2',
      [future.resourceId, future.resourceVersion + 1],
    );
    expect(successor?.valid_from).toBeInstanceOf(Date);
    const admitted = await withRls(fixture, (client) => referralTestResourceSource(client as pg.PoolClient).resolve({
      caseId: fixture.caseId, familyId: fixture.familyId,
      resourceId: future.resourceId, resourceVersion: future.resourceVersion,
    }));
    expect(admitted).toMatchObject({ status: 'VERIFIED', resource: { validUntil: successor!.valid_from } });

    await expect(withRls(fixture, (client) => client.query(
      'SELECT resource_version FROM support_resources WHERE resource_id = $1 AND resource_version = $2',
      [resourceId, resourceVersion + 1],
    ))).rejects.toMatchObject({ code: '42501' });
  });
});
