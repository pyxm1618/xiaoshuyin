import pg from 'pg';
import { listOwnA2001SourceChoices } from '../../packages/domain/src/data-requests.js';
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

it('keeps a tied UTC second unidentifiable after stop, without hiding another second or showing a stopped-only second', async () => {
  const pool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] });
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const { rows: [actor] } = await tx.query(`WITH a AS (
      INSERT INTO accounts(wechat_openid) VALUES ('scope-tie-' || uuidv7()) RETURNING id
    ), p AS (
      INSERT INTO persons(account_id,created_by_account_id) SELECT id,id FROM a RETURNING id,account_id
    ), f AS (
      INSERT INTO families(created_by_person_id) SELECT id FROM p RETURNING id
    ), fm AS (
      INSERT INTO family_members(family_id,person_id) SELECT f.id,p.id FROM f,p RETURNING family_id,person_id
    ), c AS (
      INSERT INTO cases(family_id,created_by_person_id,status,phase,is_primary,version)
        SELECT family_id,person_id,'OPEN','INTAKE',true,1 FROM fm RETURNING id
    )
    SELECT p.account_id AS "accountId",p.id AS "personId",f.id AS "familyId",c.id AS "caseId" FROM p,f,c`);
    await tx.query(`INSERT INTO scene_node_states
      (family_id,case_id,scene_package_version,node_code,source_node_code,status)
      VALUES ($1,$2,'v1','A1001','A1001','AVAILABLE')`, [actor.familyId, actor.caseId]);
    const { rows: [node] } = await tx.query(`INSERT INTO scene_node_states
      (family_id,case_id,scene_package_version,node_code,source_node_code,status)
      VALUES ($1,$2,'v1','A2001','01003','AVAILABLE') RETURNING id`, [actor.familyId, actor.caseId]);
    const { rows } = await tx.query(`WITH m AS (
      INSERT INTO dialogue_messages(family_id,case_id,actor_account_id,source_person_id,content,recorded_at)
        SELECT $1,$2,$3,$4,'synthetic', '2026-01-01 00:00:00Z'::timestamptz + delta
        FROM unnest(ARRAY[interval '1 ms', interval '999 ms', interval '1 second']) AS delta
        RETURNING id,recorded_at
    ), links AS (
      INSERT INTO a2001_first_answer_links(node_id,visit_id,caregiver_person_id,family_id,case_id,case_version,question_version,message_id)
        SELECT $5,uuidv7(),$4,$1,$2,1,'digital-use-family-triage-content-v1',m.id FROM m
    ) SELECT id FROM m ORDER BY recorded_at`, [actor.familyId, actor.caseId, actor.accountId, actor.personId, node.id]);
    const choices = async () => {
      await tx.query('SET LOCAL ROLE xiaoshuyin_app');
      await tx.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [actor.accountId]);
      await tx.query("SELECT app.set_family_context($1,$2,'FAMILY_MANAGEMENT')", [actor.familyId, actor.personId]);
      const result = await listOwnA2001SourceChoices(tx, actor, null);
      await tx.query('RESET ROLE');
      return result.items;
    };
    const stop = async (id: string) => {
      expect((await tx.query('UPDATE dialogue_messages SET rights_stopped=true WHERE id=$1 AND NOT rights_stopped', [id])).rowCount).toBe(1);
    };
    const other = { kind: 'A2001_FIRST_ANSWER', state: 'SELECTABLE', messageId: rows[2].id, recordedAt: '2026-01-01T00:00:01Z' };
    const tied = { kind: 'A2001_FIRST_ANSWER', state: 'UNIDENTIFIABLE', recordedAt: '2026-01-01T00:00:00Z' };
    expect(await choices()).toEqual([other, tied]);
    await stop(rows[0].id);
    expect(await choices()).toEqual([other, tied]);
    await stop(rows[1].id);
    expect(await choices()).toEqual([other]);
  } finally {
    await tx.query('ROLLBACK');
    tx.release();
    await pool.end();
  }
});
