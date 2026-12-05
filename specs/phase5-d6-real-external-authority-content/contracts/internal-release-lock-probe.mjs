// Isolated PostgreSQL mechanism probe, not production authority or an approval issuer.
// Requires the repository migrations and an explicitly disposable test database.
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL;
const runtimeUrl = process.env.DATABASE_URL;
if (process.env.D6_DISPOSABLE_DATABASE !== 'xsy_d6_probe' || !adminUrl || !runtimeUrl) {
  throw new Error('This probe requires the explicit disposable D6 database');
}
const admin = new pg.Client({ connectionString: adminUrl });
const runtime = new pg.Client({ connectionString: runtimeUrl });
const writer = new pg.Client({ connectionString: adminUrl });
await Promise.all([admin.connect(), runtime.connect(), writer.connect()]);
const results = { testOnly: true, productionAuthority: false, checks: [] };
const check = (name, observation) => results.checks.push({ name, observation });
try {
  for (const client of [admin, runtime, writer]) {
    const { rows: [database] } = await client.query('SELECT current_database() AS name');
    assert.equal(database.name, 'xsy_d6_probe');
  }
  const { rows: [identity] } = await runtime.query(
    'SELECT current_user AS role, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user',
  );
  assert.equal(identity.role, 'xiaoshuyin_app');
  assert.equal(identity.rolsuper, false);
  assert.equal(identity.rolbypassrls, false);
  const { rows: [account] } = await admin.query(
    'INSERT INTO accounts(wechat_openid) VALUES($1) RETURNING id', ['D6_DISPOSABLE_' + randomUUID()],
  );
  const { rows: [person] } = await admin.query(
    'INSERT INTO persons(account_id,created_by_account_id) VALUES($1,$1) RETURNING id', [account.id],
  );
  const { rows: [family] } = await admin.query(
    'INSERT INTO families(created_by_person_id) VALUES($1) RETURNING id', [person.id],
  );
  const { rows: [item] } = await admin.query(
    'INSERT INTO professional_knowledge_items(knowledge_key,created_by_account_id,created_by_person_id) VALUES($1,$2,$3) RETURNING id',
    ['D6_DISPOSABLE_' + randomUUID(), account.id, person.id],
  );
  // Synthetic published row only in the disposable database, matching existing test fixtures.
  const scope = { product: 'V1', sceneCode: 'DIGITAL_USE', scenePackageVersion: 'test-only',
    stages: ['ASSESSMENT'], ageBands: ['ADULT'], applicability: [], exclusions: [], riskLevels: ['LOW'], locale: 'zh-CN' };
  const { rows: [version] } = await admin.query(
    `INSERT INTO professional_knowledge_versions(knowledge_id,semantic_version,lifecycle_status,review_state,validity_state,
      content,content_hash,source_set_hash,scope_metadata,locale,released_at,effective_from,created_by_account_id,created_by_person_id)
     VALUES($1,'1.0.0','PUBLISHED','CURRENT','VALID','{"testOnly":true}',$2,$3,$4,'zh-CN',clock_timestamp(),clock_timestamp(),$5,$6)
     RETURNING id`, [item.id, 'a'.repeat(64), 'b'.repeat(64), scope, account.id, person.id],
  );
  const beginRuntime = async (isolation) => {
    await runtime.query('BEGIN ISOLATION LEVEL ' + isolation);
    await runtime.query(`SELECT set_config('app.account_id',$1,true), set_config('app.person_id',$2,true),
      set_config('app.family_id',$3,true), set_config('app.purpose','PROFESSIONAL_KNOWLEDGE_CONSUMPTION',true)`,
    [account.id, person.id, family.id]);
  };
  await beginRuntime('REPEATABLE READ');
  assert.equal((await runtime.query('SELECT id FROM professional_knowledge_versions WHERE id=$1', [version.id])).rowCount, 1);
  await writer.query(`UPDATE professional_knowledge_versions SET lifecycle_status='RETIRED',revision=revision+1 WHERE id=$1`, [version.id]);
  const stale = await runtime.query('SELECT lifecycle_status FROM professional_knowledge_versions WHERE id=$1', [version.id]);
  assert.equal(stale.rows[0]?.lifecycle_status, 'PUBLISHED');
  check('existing repeatable-read snapshot', 'retirement committed but the existing consumer snapshot still reads PUBLISHED');
  await runtime.query('ROLLBACK');

  // New fixture; never reset a retired real version to PUBLISHED.
  const { rows: [second] } = await admin.query(
    `INSERT INTO professional_knowledge_versions(knowledge_id,semantic_version,lifecycle_status,review_state,validity_state,
      content,content_hash,source_set_hash,scope_metadata,locale,released_at,effective_from,created_by_account_id,created_by_person_id)
     VALUES($1,'2.0.0','PUBLISHED','CURRENT','VALID','{"testOnly":true}',$2,$3,$4,'zh-CN',clock_timestamp(),clock_timestamp(),$5,$6)
     RETURNING id`, [item.id, 'a'.repeat(64), 'b'.repeat(64), scope, account.id, person.id],
  );
  await beginRuntime('READ COMMITTED');
  assert.equal((await runtime.query('SELECT id FROM professional_knowledge_versions WHERE id=$1', [second.id])).rowCount, 1);
  const lock = await runtime.query('SELECT id FROM professional_knowledge_versions WHERE id=$1 FOR SHARE', [second.id]);
  assert.equal(lock.rowCount, 0);
  check('family role cannot obtain a publication row lock', 'ordinary SELECT sees one row; FOR SHARE sees zero under existing UPDATE RLS');
  await runtime.query('ROLLBACK');

  // Mechanism feasibility only: privileged lock holder is NOT a proposed production bypass.
  await admin.query('BEGIN');
  await admin.query('SELECT id FROM professional_knowledge_versions WHERE id=$1 FOR SHARE', [second.id]);
  const { rows: [pid] } = await writer.query('SELECT pg_backend_pid() AS id');
  const pending = writer.query(`UPDATE professional_knowledge_versions SET lifecycle_status='RETIRED',revision=revision+1 WHERE id=$1`, [second.id]);
  let blocked = false;
  for (let attempt = 0; attempt < 100 && !blocked; attempt += 1) {
    const { rows: [state] } = await runtime.query(
      'SELECT cardinality(pg_blocking_pids($1))>0 AS blocked', [pid.id],
    );
    blocked = state.blocked;
    if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(blocked, true);
  check('protected row-lock feasibility', 'actual PostgreSQL blocker proves retirement waits behind SHARE lock');
  await admin.query('COMMIT');
  assert.equal((await pending).rowCount, 1);
  await beginRuntime('READ COMMITTED');
  assert.equal((await runtime.query('SELECT id FROM professional_knowledge_versions WHERE id=$1', [second.id])).rowCount, 0);
  check('retire-first rejection', 'fresh family consumption sees no retired publication');
  await runtime.query('ROLLBACK');
  console.log(JSON.stringify(results, null, 2));
} finally {
  await Promise.allSettled([admin.query('ROLLBACK'), runtime.query('ROLLBACK'), writer.query('ROLLBACK')]);
  await Promise.allSettled([admin.end(), runtime.end(), writer.end()]);
}
