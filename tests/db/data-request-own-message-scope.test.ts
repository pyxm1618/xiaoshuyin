import pg from 'pg';
import { expect, it } from 'vitest';

it('grants only the use lock, never message updates, stopped reads or propagation table access', async () => {
  const db = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await db.connect();
  try {
    const { rows } = await db.query(`SELECT relrowsecurity AS rls, relforcerowsecurity AS forced,
      has_any_column_privilege(current_user,oid,'SELECT,INSERT,UPDATE,REFERENCES') AS readable_or_mutable,
      has_table_privilege(current_user,oid,'DELETE,TRUNCATE') AS removable,
      has_any_column_privilege(current_user,'public.dialogue_messages','UPDATE') AS can_update,
      has_function_privilege(current_user,'app.lock_own_message_for_use(uuid,uuid,uuid)','EXECUTE') AS can_lock
      FROM pg_class WHERE oid = 'app.own_message_propagation'::regclass`);
    expect(rows).toEqual([{ rls: true, forced: true, readable_or_mutable: false, removable: false,
      can_update: false, can_lock: true }]);
    await expect(db.query('SELECT * FROM app.own_message_propagation')).rejects.toMatchObject({ code: '42501' });
    const result = await db.query('SELECT app.lock_own_message_for_use(uuidv7(),uuidv7(),uuidv7()) AS allowed');
    expect(result.rows).toEqual([{ allowed: false }]);
  } finally {
    await db.end();
  }
});
