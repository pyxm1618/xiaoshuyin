/** T1326 tests use the migrated database and the ordinary runtime role. */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordStatement } from '../../packages/domain/src/evidence.js';
import { decideIdempotency } from '../../packages/domain/src/idempotency.js';
import { getFamilyAllianceStatementBody, getIdempotencyKey } from '../../packages/domain/src/repository.js';
import { repoMigrationFiles } from '../setup/migrations.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MIGRATIONS = join(ROOT, 'db', 'migrations');
const TARGET = '094_family_alliance_assertion_bodies.sql';

const sourceKey = 'A3112.progress_note';
const prefix = `DUFA:v1:${sourceKey}:`;
const emptyBodyLength = `${prefix}{"note":""}`.length;
const boundaryTextLength = 8000 - emptyBodyLength - 10;
const boundaryNote = '🟢'.repeat(5) + '"'.repeat(Math.floor(boundaryTextLength / 2))
  + '中'.repeat(boundaryTextLength % 2);
const boundaryBody = prefix + JSON.stringify({ note: boundaryNote });
const extendedBody = prefix + JSON.stringify({ note: boundaryNote + '中' });
const purpose = 'FAMILY_MANAGEMENT' as const;

let admin: pg.Client;
let app: pg.Pool;

async function seed(client: pg.Client = admin) {
  const { rows: [fixture] } = await client.query(
    `WITH account AS (
       INSERT INTO accounts (wechat_openid) VALUES ($1) RETURNING id
     ), person AS (
       INSERT INTO persons (account_id,created_by_account_id)
       SELECT id,id FROM account RETURNING id,account_id
     ), family AS (
       INSERT INTO families (created_by_person_id) SELECT id FROM person RETURNING id
     ), membership AS (
       INSERT INTO family_members (family_id,person_id) SELECT family.id,person.id FROM family,person
     ), profile AS (
       INSERT INTO person_compliance_profiles (person_id,age_band,minor_mode,verified_source)
       SELECT id,'ADULT',false,'SELF_STATEMENT' FROM person
     ), cases_created AS (
       INSERT INTO cases (family_id,created_by_person_id,status,phase,is_primary,version)
       SELECT family.id,person.id,'OPEN','INTAKE',is_primary,1
       FROM family,person,(VALUES (true),(false)) AS roles(is_primary)
       RETURNING id,is_primary
     )
     SELECT person.account_id,person.id AS person_id,family.id AS family_id,
            (SELECT id FROM cases_created WHERE is_primary) AS case_id,
            (SELECT id FROM cases_created WHERE NOT is_primary) AS other_case_id
     FROM person,family`,
    [`t1326_${randomUUID()}`]
  );
  return {
    actorAccountId: fixture.account_id as string,
    actorPersonId: fixture.person_id as string,
    familyId: fixture.family_id as string,
    caseId: fixture.case_id as string,
    otherCaseId: fixture.other_case_id as string,
    purpose,
  };
}

type Fixture = Awaited<ReturnType<typeof seed>>;

async function withRuntime<T>(
  fixture: Fixture,
  operation: (tx: pg.PoolClient) => Promise<T>,
  transactionPurpose: string = purpose,
  pool: pg.Pool = app
): Promise<T> {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    await tx.query('SELECT app.set_identity_context($1,$2)', [fixture.actorAccountId, transactionPurpose]);
    await tx.query('SELECT app.set_family_context($1,$2,$3)', [
      fixture.familyId, fixture.actorPersonId, transactionPurpose,
    ]);
    const result = await operation(tx);
    await tx.query('COMMIT');
    return result;
  } finally {
    try {
      await tx.query('ROLLBACK');
    } finally {
      tx.release();
    }
  }
}

function draft(fixture: Fixture, content: string, supersedesId?: string) {
  return {
    content,
    subjectPersonId: fixture.actorPersonId,
    sourceKind: 'SELF_STATEMENT' as const,
    sourcePersonId: fixture.actorPersonId,
    occurredTimeState: 'UNKNOWN' as const,
    confirmationStatus: 'UNCONFIRMED' as const,
    supersedesId,
  };
}

async function completeNode(tx: pg.PoolClient, fixture: Fixture, id: string) {
  const refs = JSON.stringify([{ type: 'ASSERTION', id }]);
  await tx.query(
    `INSERT INTO scene_node_states
       (family_id,case_id,scene_package_version,node_code,source_node_code,status)
     VALUES ($1,$2,'v1','A1001','A1001','AVAILABLE') ON CONFLICT (case_id,node_code) DO NOTHING`,
    [fixture.familyId, fixture.caseId]
  );
  const { rows: [node] } = await tx.query(
    `INSERT INTO scene_node_states
       (family_id,case_id,scene_package_version,node_code,source_node_code,status,completed_at,output_refs)
     VALUES ($1,$2,'v1','A3112','A3112','COMPLETED',now(),$3)
     ON CONFLICT (case_id,node_code) DO UPDATE
       SET revision=scene_node_states.revision+1,completed_at=now(),output_refs=EXCLUDED.output_refs
     RETURNING revision`,
    [fixture.familyId, fixture.caseId, refs]
  );
  await tx.query(
    `INSERT INTO case_events (family_id,case_id,actor_account_id,event_type,metadata)
     VALUES ($1,$2,$3,'CASE_DIGITAL_USE_NODE_COMPLETED',$4)`,
    [fixture.familyId, fixture.caseId, fixture.actorAccountId, JSON.stringify({
      scenePackageVersion: 'v1', nodeCode: 'A3112', nodeRevision: node.revision,
      routeReasonCode: 'T1326_TEST', inputRefs: [], outputRefs: JSON.parse(refs),
      nextNodeCode: null, terminalCode: null,
    })]
  );
}

async function store(
  fixture: Fixture, body: string, supersedesId?: string
): Promise<string> {
  return withRuntime(fixture, async (tx) => {
    const { id } = await recordStatement(tx, fixture, draft(fixture, body, supersedesId), {
      familyAllianceSourceKey: sourceKey,
    });
    await completeNode(tx, fixture, id);
    return id;
  });
}

describe('T1326 private structured assertion bodies', () => {
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: process.env.TEST_ADMIN_DATABASE_URL });
    app = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    await admin.connect();
  });

  afterAll(async () => {
    await app.end();
    await admin.end();
  });

  it('keeps the UTF-16 boundary inline and round-trips all storage transitions and history', async () => {
    const fixture = await seed();
    expect(boundaryBody.length).toBe(8000);
    expect(extendedBody.length).toBe(8001);
    await expect(withRuntime(fixture, (tx) =>
      recordStatement(tx, fixture, draft(fixture, extendedBody))
    )).rejects.toMatchObject({ code: 'EVIDENCE_CONTENT_INVALID' });

    const bodies = [boundaryBody, extendedBody, extendedBody.replace('🟢', '🔵'), boundaryBody];
    const ids: string[] = [];
    for (const body of bodies) ids.push(await store(fixture, body, ids.at(-1)));

    const { rows } = await admin.query(
      `SELECT a.id,a.content,a.confirmation_status,a.source_person_id,a.supersedes_id,b.body
       FROM assertions a LEFT JOIN app.assertion_structured_bodies b ON b.assertion_id=a.id
       WHERE a.family_id=$1 ORDER BY a.recorded_at,a.id`,
      [fixture.familyId]
    );
    expect(rows.map((row) => row.id)).toEqual(ids);
    expect(rows.map((row) => row.supersedes_id)).toEqual([null, ...ids.slice(0, -1)]);
    expect(rows.map((row) => row.body)).toEqual([null, bodies[1], bodies[2], null]);
    expect(rows.map((row) => row.content)).toEqual([
      bodies[0], `DUFA:internal:v1:${sourceKey}:${ids[1]}`,
      `DUFA:internal:v1:${sourceKey}:${ids[2]}`, bodies[3],
    ]);
    expect(rows.every((row) => row.source_person_id === fixture.actorPersonId
      && row.confirmation_status === 'UNCONFIRMED')).toBe(true);
    await withRuntime(fixture, async (tx) => {
      for (const [index, assertionId] of ids.entries()) {
        await expect(getFamilyAllianceStatementBody(tx, { ...fixture, assertionId, sourceKey }))
          .resolves.toBe(bodies[index]);
      }
      await expect(getFamilyAllianceStatementBody(tx, {
        ...fixture, assertionId: ids[1]!, caseId: fixture.otherCaseId, sourceKey,
      })).resolves.toBeNull();
      await expect(getFamilyAllianceStatementBody(tx, {
        ...fixture, assertionId: ids[1]!, sourceKey: 'A3113.help_note',
      })).resolves.toBeNull();
    });
  });

  it('rejects an extension without the completion proof at commit and rolls back the parent and audit', async () => {
    const fixture = await seed();
    await expect(withRuntime(fixture, (tx) =>
      recordStatement(tx, fixture, draft(fixture, extendedBody), { familyAllianceSourceKey: sourceKey })
    )).rejects.toMatchObject({ code: '23514' });
    const { rows } = await admin.query(
      `SELECT (SELECT count(*)::int FROM assertions WHERE family_id=$1) AS assertions,
              (SELECT count(*)::int FROM business_audit_events WHERE family_id=$1) AS audits`,
      [fixture.familyId]
    );
    expect(rows).toEqual([{ assertions: 0, audits: 0 }]);
  });

  it('rejects an unproven inline completion and ignores ordinary evidence carrying the same prefix', async () => {
    const fixture = await seed();
    const statement = await withRuntime(fixture, (tx) =>
      recordStatement(tx, fixture, draft(fixture, boundaryBody))
    );
    await expect(withRuntime(fixture, (tx) =>
      getFamilyAllianceStatementBody(tx, { ...fixture, assertionId: statement.id, sourceKey })
    )).resolves.toBeNull();
    await expect(withRuntime(fixture, (tx) =>
      recordStatement(tx, fixture, draft(fixture, boundaryBody, statement.id), {
        familyAllianceSourceKey: sourceKey,
      })
    )).rejects.toMatchObject({ code: 'EVIDENCE_SUPERSEDES_INVALID' });
    await expect(withRuntime(fixture, (tx) =>
      recordStatement(tx, fixture, draft(fixture, boundaryBody), { familyAllianceSourceKey: sourceKey })
    )).rejects.toMatchObject({ code: '23514', message: 'FAMILY_ALLIANCE_ASSERTION_COMPLETION_REQUIRED' });

    const assertionId = await store(fixture, boundaryBody);
    const { rows } = await admin.query(
      'SELECT id,content,supersedes_id FROM assertions WHERE family_id=$1 ORDER BY recorded_at,id',
      [fixture.familyId]
    );
    expect(rows).toEqual([
      { id: statement.id, content: boundaryBody, supersedes_id: null },
      { id: assertionId, content: boundaryBody, supersedes_id: null },
    ]);
  });

  it('refuses partial bodies at the SQL storage boundary for every structured response kind', async () => {
    const fixture = await seed();
    const currentId = await store(fixture, extendedBody);
    const claims = [
      ['A3112.progress', {
        targetCode: 'EMOTION_REGULATION_2',
        progress: { kind: 'EMOTION_REGULATION_2_LOG', entries: [], padding: '中'.repeat(8010) },
      }],
      ['A3082.progress', {
        targetCode: 'EMOTION_REGULATION_1',
        progress: { kind: 'EMOTION_REGULATION_1', modifyTarget: 'NO' },
      }],
      ['A3012.progress', {
        targetCode: 'SLEEP',
        progress: { kind: 'GENERAL_MATRIX', modifyTarget: 'NOT_DECIDED' },
      }],
      ['A3111.feasibility', {
        targetCode: 'EMOTION_REGULATION_2',
        feasibility: { problemBehavior: {}, replacementBehavior: {} },
      }],
    ] as const;
    for (const [key, incomplete] of claims) {
      const body = `DUFA:v1:${key}:${JSON.stringify(incomplete)}`;
      await expect(withRuntime(fixture, (tx) => tx.query(
        `SELECT id FROM app.write_family_alliance_assertion(
           $1,$2,$3,$4,$5,$4,'SELF_STATEMENT',$4,'STATEMENT',
           NULL,'UNKNOWN',NULL,NULL,NULL,'UNCONFIRMED',NULL,$6)`,
        [fixture.familyId, fixture.caseId, fixture.actorAccountId, fixture.actorPersonId, key, body]
      )), key).rejects.toMatchObject({
        code: '23514', constraint: 'family_alliance_assertion_content',
      });
    }
    const { rows } = await admin.query(
      `SELECT a.id,b.body FROM assertions a
       LEFT JOIN app.assertion_structured_bodies b ON b.assertion_id=a.id WHERE a.family_id=$1`,
      [fixture.familyId]
    );
    expect(rows).toEqual([{ id: currentId, body: extendedBody }]);
  });

  it('blocks direct body privileges, marker forgery and ordinary or cross-source correction', async () => {
    const fixture = await seed();
    const assertionId = await store(fixture, extendedBody);
    const { rows: [acl] } = await admin.query(
      `SELECT relrowsecurity,relforcerowsecurity,
              has_table_privilege('xiaoshuyin_app',oid,'SELECT,INSERT,UPDATE,DELETE') AS app_access
       FROM pg_class WHERE oid='app.assertion_structured_bodies'::regclass`
    );
    expect(acl).toEqual({ relrowsecurity: true, relforcerowsecurity: true, app_access: false });
    await expect(withRuntime(fixture, (tx) => tx.query(
      'SELECT body FROM app.assertion_structured_bodies WHERE assertion_id=$1', [assertionId]
    ))).rejects.toMatchObject({ code: '42501' });

    const forgedId = randomUUID();
    await expect(withRuntime(fixture, (tx) => tx.query(
      `INSERT INTO assertions (id,family_id,case_id,subject_person_id,source_person_id,
         source_kind,kind,occurred_time_state,confirmation_status,content)
       VALUES ($1,$2,$3,$4,$4,'SELF_STATEMENT','STATEMENT','UNKNOWN','UNCONFIRMED',$5)`,
      [forgedId, fixture.familyId, fixture.caseId, fixture.actorPersonId,
        `DUFA:internal:v1:${sourceKey}:${forgedId}`]
    ))).rejects.toMatchObject({ code: '42501' });
    await expect(withRuntime(fixture, (tx) =>
      recordStatement(tx, fixture, draft(fixture, 'ordinary correction', assertionId))
    )).rejects.toMatchObject({ code: 'EVIDENCE_SUPERSEDES_INVALID' });
    await expect(withRuntime(fixture, (tx) => recordStatement(tx, fixture, draft(
      fixture, extendedBody.replace(sourceKey, 'A3113.help_note'), assertionId
    ), { familyAllianceSourceKey: 'A3113.help_note' }))).rejects.toMatchObject({
      code: 'EVIDENCE_SUPERSEDES_INVALID',
    });

    const otherFamily = await seed();
    await expect(withRuntime(otherFamily, (tx) =>
      getFamilyAllianceStatementBody(tx, { ...fixture, sourceKey, assertionId })
    )).resolves.toBeNull();
    await expect(withRuntime(fixture, (tx) =>
      getFamilyAllianceStatementBody(tx, { ...fixture, sourceKey, assertionId }),
      'SELF_IDENTITY'
    )).resolves.toBeNull();
    await expect(withRuntime(fixture, (tx) =>
      getFamilyAllianceStatementBody(tx, { ...fixture, sourceKey, assertionId: randomUUID() })
    )).resolves.toBeNull();
  });

  it('checks storage input on the protected SQL boundary and preserves prior currentness after rejection', async () => {
    const fixture = await seed();
    const otherFamily = await seed();
    const assertionId = await store(fixture, extendedBody);
    const successorId = await store(fixture, extendedBody.replace('🟢', '🔵'), assertionId);
    const callWriter = (
      tx: pg.PoolClient, overrides: {
        familyId?: string; caseId?: string; sourceKey?: string; kind?: string;
        sourceKind?: string; body?: string; priorId?: string;
      }
    ) => tx.query(
      `SELECT id FROM app.write_family_alliance_assertion(
         $1,$2,$3,$4,$5,$4,$6,$4,$7,NULL,'UNKNOWN',NULL,NULL,NULL,'UNCONFIRMED',$8,$9)`,
      [overrides.familyId ?? fixture.familyId, overrides.caseId ?? fixture.caseId,
        fixture.actorAccountId, fixture.actorPersonId, overrides.sourceKey ?? sourceKey,
        overrides.sourceKind ?? 'SELF_STATEMENT', overrides.kind ?? 'STATEMENT',
        overrides.priorId ?? successorId, overrides.body ?? extendedBody]
    );

    for (const overrides of [
      { kind: 'FACT' },
      { sourceKind: 'GUARDIAN_RELAY' },
      { familyId: otherFamily.familyId, caseId: otherFamily.caseId },
      { caseId: otherFamily.caseId },
    ]) {
      await expect(withRuntime(fixture, (tx) => callWriter(tx, overrides)))
        .rejects.toMatchObject({ code: '42501' });
    }
    await expect(withRuntime(fixture, (tx) => callWriter(tx, {}), 'SELF_IDENTITY'))
      .rejects.toMatchObject({ code: '42501' });
    for (const overrides of [
      { sourceKey: 'A3081.feasibility' },
      { sourceKey: 'A3023.help_note' },
      { body: 'DUFA:v1:A3113.help_note:{"note":"wrong source"}' },
      { body: prefix + '{"note":false}' },
      { body: prefix + '{"note":"duplicate","note":"key"}' },
    ]) {
      await expect(withRuntime(fixture, (tx) => callWriter(tx, overrides))).rejects.toMatchObject({
        code: '23514', constraint: 'family_alliance_assertion_content',
      });
    }
    await expect(withRuntime(fixture, (tx) => callWriter(tx, { priorId: assertionId })))
      .rejects.toMatchObject({ code: '23514', constraint: 'family_alliance_assertion_lineage' });
    await expect(withRuntime(fixture, (tx) => callWriter(tx, {})))
      .rejects.toMatchObject({ code: '23514', message: 'FAMILY_ALLIANCE_ASSERTION_COMPLETION_REQUIRED' });
    const { rows } = await admin.query(
      `SELECT a.id,b.body FROM assertions a JOIN app.assertion_structured_bodies b ON b.assertion_id=a.id
       WHERE a.family_id=$1 ORDER BY a.recorded_at,a.id`,
      [fixture.familyId]
    );
    expect(rows).toEqual([
      { id: assertionId, body: extendedBody },
      { id: successorId, body: extendedBody.replace('🟢', '🔵') },
    ]);
  });

  it('does not allow unmatched, short or duplicate body rows and prevents marker/body mutation', async () => {
    const fixture = await seed();
    const assertionId = await store(fixture, extendedBody);
    const inlineId = await store(fixture, boundaryBody, assertionId);
    const testAdminScope = async (operation: () => Promise<unknown>) => {
      await admin.query('BEGIN');
      try {
        await admin.query('SELECT app.set_identity_context($1,$2)', [fixture.actorAccountId,purpose]);
        await admin.query('SELECT app.set_family_context($1,$2,$3)', [fixture.familyId,fixture.actorPersonId,purpose]);
        return await operation();
      } finally {
        await admin.query('ROLLBACK');
      }
    };
    for (const id of [randomUUID(), inlineId]) {
      await expect(testAdminScope(() => admin.query(
        'INSERT INTO app.assertion_structured_bodies (assertion_id,body) VALUES ($1,$2)', [id,extendedBody]
      ))).rejects.toMatchObject({ code: '23514', message: 'FAMILY_ALLIANCE_ASSERTION_BODY_INVALID' });
    }
    await expect(testAdminScope(() => admin.query(
      'INSERT INTO app.assertion_structured_bodies (assertion_id,body) VALUES ($1,$2)', [assertionId,boundaryBody]
    ))).rejects.toMatchObject({ code: '23514', message: 'FAMILY_ALLIANCE_ASSERTION_BODY_INVALID' });
    await expect(testAdminScope(() => admin.query(
      'INSERT INTO app.assertion_structured_bodies (assertion_id,body) VALUES ($1,$2)', [assertionId,extendedBody]
    ))).rejects.toMatchObject({ code: '23505' });
    await expect(admin.query(
      "UPDATE assertions SET content='changed' WHERE id=$1", [assertionId]
    )).rejects.toMatchObject({ code: '23514', message: 'FAMILY_ALLIANCE_ASSERTION_MARKER_IMMUTABLE' });
    await expect(admin.query(
      'UPDATE app.assertion_structured_bodies SET body=$1 WHERE assertion_id=$2', [boundaryBody,assertionId]
    )).rejects.toMatchObject({ code: '23514', message: 'FAMILY_ALLIANCE_ASSERTION_BODY_IMMUTABLE' });
  });
});

function databaseUrl(envName: string, database: string): string {
  const setting = process.env[envName];
  if (!setting) throw new Error(`${envName} is required for the 094 migration test`);
  const url = new URL(setting);
  url.pathname = `/${database}`;
  return url.toString();
}

function migrateTo(migrationUrl: string, directory: string): string {
  return execFileSync(process.execPath, [join(ROOT, 'scripts/db-migrate.mjs')], {
    cwd: ROOT,
    env: { ...process.env, MIGRATION_DATABASE_URL: migrationUrl, MIGRATIONS_DIR: directory },
    encoding: 'utf8',
    timeout: 120_000,
  });
}

it.each(['fresh', 'upgrade'] as const)(
  'T1326 applies 094 in the %s history and the runner replay is a no-op',
  async (mode) => {
    const database = `xsy_t1326_${mode}_${randomUUID().replaceAll('-', '')}`;
    const superuser = new pg.Client({ connectionString: databaseUrl('TEST_ADMIN_DATABASE_URL', 'postgres') });
    const verifier = new pg.Client({ connectionString: databaseUrl('TEST_ADMIN_DATABASE_URL', database) });
    const upgradeApp = new pg.Pool({ connectionString: databaseUrl('DATABASE_URL', database), max: 1 });
    const migrationUrl = databaseUrl('MIGRATION_DATABASE_URL', database);
    const beforeDir = mkdtempSync(join(tmpdir(), 'xsy-before-094-'));
    const baselineFiles = repoMigrationFiles.filter((filename) => filename < TARGET);
    let databaseCreated = false;
    const readLedger = () => verifier.query(
      `SELECT filename,applied_at,content_checksum,checksum_origin
       FROM schema_migrations ORDER BY filename`
    );
    const readEvidence = (familyId: string) => verifier.query(
      `SELECT a.id,a.content,a.kind,a.source_kind,a.source_person_id,a.subject_person_id,
              a.confirmation_status,a.recorded_at,a.supersedes_id,
              NOT EXISTS (SELECT FROM assertions successor WHERE successor.supersedes_id=a.id) AS current
       FROM assertions a WHERE a.family_id=$1 ORDER BY a.recorded_at,a.id`,
      [familyId]
    );
    const readReceipt = (actorAccountId: string) => verifier.query(
      `SELECT id,response_status,response_body,created_at FROM idempotency_keys
       WHERE actor_account_id=$1 AND command_type='DIGITAL_USE_NODE_RESPONSE'`,
      [actorAccountId]
    );
    try {
      await superuser.connect();
      await superuser.query(`CREATE DATABASE "${database}" OWNER xiaoshuyin_migrator`);
      databaseCreated = true;
      await verifier.connect();
      await verifier.query('CREATE EXTENSION IF NOT EXISTS vector');

      let beforeLedger: pg.QueryResult['rows'] = [];
      let previousFixture: Fixture | undefined;
      let previousEvidence;
      let previousReceipt;
      let legacyId: string | undefined;
      let legacyCorrectionId: string | undefined;
      let apparentMarkerId: string | undefined;
      const legacyCorrectionBody = boundaryBody.replace('🟢','🟡');
      if (mode === 'upgrade') {
        for (const filename of baselineFiles) copyFileSync(join(MIGRATIONS, filename), join(beforeDir, filename));
        expect(migrateTo(migrationUrl, beforeDir)).toContain(
          `Migration complete: ${baselineFiles.length} new, 0 previously applied.`
        );
        beforeLedger = (await readLedger()).rows;
        previousFixture = await seed(verifier);
        legacyId = randomUUID();
        legacyCorrectionId = randomUUID();
        apparentMarkerId = randomUUID();
        const legacyIdForWrite = legacyId;
        const legacyCorrectionIdForWrite = legacyCorrectionId;
        const apparentMarkerIdForWrite = apparentMarkerId;
        const fixture = previousFixture;
        await withRuntime(fixture, async (tx) => {
          await tx.query(
            `INSERT INTO assertions (id,family_id,case_id,subject_person_id,source_person_id,
               source_kind,kind,occurred_time_state,confirmation_status,content)
             VALUES ($1,$2,$3,$4,$4,'SELF_STATEMENT','STATEMENT','UNKNOWN','UNCONFIRMED',$5),
                    ($6,$2,$3,$4,$4,'SELF_STATEMENT','STATEMENT','UNKNOWN','UNCONFIRMED',$7)`,
            [legacyIdForWrite,fixture.familyId,fixture.caseId,fixture.actorPersonId,boundaryBody,
              apparentMarkerIdForWrite,`DUFA:internal:v1:${sourceKey}:${apparentMarkerIdForWrite}`]
          );
          await completeNode(tx,fixture,legacyIdForWrite);
          await tx.query(
            `INSERT INTO idempotency_keys (actor_account_id,command_type,idempotency_key,
                                           request_hash,response_status,response_body)
             VALUES ($1,'DIGITAL_USE_NODE_RESPONSE','t1326-legacy-key',$2,200,$3)`,
            [fixture.actorAccountId,'a'.repeat(64),JSON.stringify({
              outputRefs: [{ type: 'ASSERTION', id: legacyIdForWrite }],
            })]
          );
        },purpose,upgradeApp);
        await withRuntime(fixture, async (tx) => {
          await tx.query(
            `INSERT INTO assertions (id,family_id,case_id,subject_person_id,source_person_id,
               source_kind,kind,occurred_time_state,confirmation_status,content,supersedes_id)
             VALUES ($1,$2,$3,$4,$4,'SELF_STATEMENT','STATEMENT','UNKNOWN','SOURCE_CONFIRMED',$5,$6)`,
            [legacyCorrectionIdForWrite,fixture.familyId,fixture.caseId,fixture.actorPersonId,
              legacyCorrectionBody,legacyIdForWrite]
          );
          await completeNode(tx,fixture,legacyCorrectionIdForWrite);
        },purpose,upgradeApp);
        previousEvidence = (await readEvidence(fixture.familyId)).rows;
        previousReceipt = (await readReceipt(fixture.actorAccountId)).rows;
        expect(previousEvidence).toHaveLength(3);
        expect(previousEvidence).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: legacyId, content: boundaryBody, confirmation_status: 'UNCONFIRMED',
            current: false, supersedes_id: null }),
          expect.objectContaining({ id: legacyCorrectionId, content: legacyCorrectionBody,
            confirmation_status: 'SOURCE_CONFIRMED', current: true, supersedes_id: legacyId }),
        ]));
        expect(previousReceipt).toHaveLength(1);
      }
      expect(migrateTo(migrationUrl, MIGRATIONS)).toContain(`APPLY ${TARGET}`);
      const { rows: currentLedger } = await readLedger();
      expect(currentLedger.map(({filename}) => filename)).toEqual(repoMigrationFiles);
      expect(currentLedger.slice(0, beforeLedger.length)).toEqual(beforeLedger);
      expect(currentLedger.find(({filename}) => filename === TARGET)).toMatchObject({
        checksum_origin: 'APPLIED',
        content_checksum: createHash('sha256').update(readFileSync(join(MIGRATIONS,TARGET))).digest('hex'),
      });

      if (previousFixture && legacyId && legacyCorrectionId && apparentMarkerId) {
        const fixture = previousFixture;
        expect((await readEvidence(fixture.familyId)).rows).toEqual(previousEvidence);
        expect((await readReceipt(fixture.actorAccountId)).rows).toEqual(previousReceipt);
        const { rows: legacyMarkers } = await verifier.query(
          'SELECT family_alliance_source_key FROM assertions WHERE id=ANY($1::uuid[])',
          [[legacyId,legacyCorrectionId,apparentMarkerId]]
        );
        expect(legacyMarkers).toEqual(Array.from({ length: 3 }, () => ({ family_alliance_source_key: null })));
        const originalId = legacyId;
        const correctedId = legacyCorrectionId;
        const currentId = await withRuntime(fixture, async (tx) => {
          const body = (assertionId: string) => getFamilyAllianceStatementBody(tx, {
            ...fixture, sourceKey, assertionId,
          });
          await expect(body(originalId)).resolves.toBe(boundaryBody);
          await expect(body(correctedId)).resolves.toBe(legacyCorrectionBody);
          const receipt = await getIdempotencyKey(tx, fixture.actorAccountId,
            'DIGITAL_USE_NODE_RESPONSE','t1326-legacy-key');
          expect(decideIdempotency(receipt && {
            requestHash: receipt.request_hash,
            responseStatus: receipt.response_status,
            responseBody: receipt.response_body,
          },'a'.repeat(64))).toEqual({
            action: 'REPLAY', responseStatus: 200,
            responseBody: { outputRefs: [{ type: 'ASSERTION', id: originalId }] },
          });
          const result = await recordStatement(tx, fixture, draft(fixture, extendedBody, correctedId), {
            familyAllianceSourceKey: sourceKey,
          });
          await completeNode(tx,fixture,result.id);
          return result.id;
        },purpose,upgradeApp);
        const { rows: afterCorrection } = await readEvidence(fixture.familyId);
        expect(afterCorrection).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: originalId, content: boundaryBody, current: false }),
          expect.objectContaining({ id: correctedId, content: legacyCorrectionBody, current: false,
            confirmation_status: 'SOURCE_CONFIRMED', supersedes_id: originalId }),
          expect.objectContaining({ id: currentId, current: true, supersedes_id: correctedId }),
        ]));
        expect((await readReceipt(fixture.actorAccountId)).rows).toEqual(previousReceipt);
      }

      expect(migrateTo(migrationUrl, MIGRATIONS)).toContain(
        `Migration complete: 0 new, ${repoMigrationFiles.length} previously applied.`
      );
      expect((await readLedger()).rows).toEqual(currentLedger);
    } finally {
      try {
        await Promise.all([upgradeApp.end(), verifier.end()]);
        if (databaseCreated) await superuser.query(`DROP DATABASE "${database}" WITH (FORCE)`);
      } finally {
        await superuser.end();
        rmSync(beforeDir, { recursive: true, force: true });
      }
    }
  }, 240_000
);
