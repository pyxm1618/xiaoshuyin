import { afterAll, expect, it } from 'vitest';
import pg from 'pg';

const admin = new pg.Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.DATABASE_URL });

afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

it('preserves ordinary application-role assertions and fences responsibility storage', async () => {
  const tx = await app.connect();
  try {
    await tx.query('BEGIN');
    const { rows: [account] } = await admin.query(
      "INSERT INTO accounts (wechat_openid) VALUES ('goal-responsibility-storage-' || uuidv7()) RETURNING id",
    );
    const { rows: [person] } = await admin.query(
      'INSERT INTO persons (account_id,created_by_account_id) VALUES ($1,$1) RETURNING id', [account.id],
    );
    const { rows: [family] } = await admin.query(
      'INSERT INTO families (created_by_person_id) VALUES ($1) RETURNING id', [person.id],
    );
    await admin.query('INSERT INTO family_members(family_id,person_id) VALUES ($1,$2)', [family.id, person.id]);
    const { rows: [kase] } = await admin.query(
      "INSERT INTO cases (family_id,created_by_person_id,status,phase,is_primary,version) VALUES ($1,$2,'OPEN','GOALS',true,1) RETURNING id",
      [family.id, person.id],
    );
    await tx.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [account.id]);
    await tx.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')", [family.id, person.id]);
    const { rows: [legacy] } = await tx.query(
      `INSERT INTO assertions (family_id,case_id,subject_person_id,source_kind,source_person_id,
        occurred_time_state,confirmation_status,kind,content)
       VALUES ($1,$2,$3,'SELF_STATEMENT',$3,'UNKNOWN','UNCONFIRMED','STATEMENT','A prior ordinary statement')
       RETURNING id`, [family.id, kase.id, person.id],
    );
    const { rows: [stored] } = await tx.query(
      'SELECT content FROM assertions WHERE id=$1', [legacy.id],
    );
    expect(stored).toEqual({ content: 'A prior ordinary statement' });

    const { rows: [storage] } = await admin.query(`
      SELECT to_regclass('app.goal_responsibility_commit_keys')::text AS keys,
             to_regclass('app.goal_responsibility_access')::text AS guard
    `);
    expect(storage).toEqual({
      keys: 'app.goal_responsibility_commit_keys', guard: 'app.goal_responsibility_access',
    });
    const { rows: [markers] } = await tx.query(
      `SELECT responsibility_basis_goal_row_id, responsibility_participation_id, responsibility_event
       FROM assertions WHERE id=$1`, [legacy.id],
    );
    expect(markers).toEqual({
      responsibility_basis_goal_row_id: null, responsibility_participation_id: null, responsibility_event: null,
    });
    const { rows: [acl] } = await tx.query(`
      SELECT has_table_privilege('app.goal_responsibility_commit_keys', 'SELECT,INSERT,UPDATE,DELETE') AS keys,
             has_table_privilege('app.goal_responsibility_access', 'SELECT,INSERT,UPDATE,DELETE') AS guard
    `);
    expect(acl).toEqual({ keys: false, guard: false });
    const { rows: policies } = await admin.query(`
      SELECT relrowsecurity, relforcerowsecurity, polname, polpermissive
      FROM pg_policy JOIN pg_class ON pg_class.oid = polrelid
      WHERE pg_class.oid = 'public.assertions'::regclass
        AND polname LIKE 'assertions_responsibility_marker_%'
      ORDER BY polname
    `);
    expect(policies).toEqual([
      { relrowsecurity: true, relforcerowsecurity: true, polname: 'assertions_responsibility_marker_insert', polpermissive: false },
      { relrowsecurity: true, relforcerowsecurity: true, polname: 'assertions_responsibility_marker_read', polpermissive: false },
      { relrowsecurity: true, relforcerowsecurity: true, polname: 'assertions_responsibility_marker_update', polpermissive: false },
    ]);
  } finally {
    await tx.query('ROLLBACK');
    tx.release();
  }
});
