import { afterAll, describe, expect, it } from 'vitest';
import { createAdminPool } from '../setup/db.js';

const admin = createAdminPool();
const queue = 'caregiver-followup';

afterAll(async () => {
  await admin.end();
});

describe('Phase 4 pg-boss producer installation', () => {
  it('provisions the pinned schema and exact dedicated caregiver queue', async () => {
    const { rows } = await admin.query(
      `SELECT version.version, queue.name, queue.policy, queue.partition, queue.notify
         FROM pgboss.version CROSS JOIN pgboss.queue
        WHERE queue.name = $1`,
      [queue],
    );
    expect(rows).toEqual([{
      version: 48, name: queue, policy: 'exclusive', partition: true, notify: false,
    }]);
  });

  it('allows the application to enqueue on the dedicated partition without worker privileges', async () => {
    const { rows } = await admin.query(
      `SELECT
         has_schema_privilege('xiaoshuyin_app', 'pgboss', 'USAGE') AS schema_usage,
         has_schema_privilege('xiaoshuyin_app', 'pgboss', 'CREATE') AS schema_create,
         has_table_privilege('xiaoshuyin_app', 'pgboss.queue', 'UPDATE') AS queue_write,
         has_any_column_privilege('xiaoshuyin_app', 'pgboss.job', 'INSERT') AS parent_insert,
         has_any_column_privilege('xiaoshuyin_app', 'pgboss.job_common', 'INSERT') AS common_insert,
         has_any_column_privilege('xiaoshuyin_app', job.oid, 'INSERT') AS partition_insert,
         has_any_column_privilege('xiaoshuyin_app', job.oid, 'UPDATE') AS partition_update,
         has_table_privilege('xiaoshuyin_app', job.oid, 'DELETE') AS partition_delete,
         has_column_privilege('xiaoshuyin_app', job.oid, 'id', 'SELECT') AS returns_id,
         has_column_privilege('xiaoshuyin_app', job.oid, 'data', 'SELECT') AS reads_payload,
         has_column_privilege('xiaoshuyin_app', job.oid, 'state', 'INSERT') AS sets_job_state,
         job.relrowsecurity AS partition_rls,
         has_function_privilege('xiaoshuyin_app','pgboss.create_queue(text,jsonb)','EXECUTE') AS creates_queue
       FROM pgboss.queue AS queue
       JOIN pg_class AS job ON job.oid = to_regclass('pgboss.' || queue.table_name)
       WHERE queue.name = $1`,
      [queue],
    );
    expect(rows).toEqual([{
      schema_usage: true, schema_create: false, queue_write: false, parent_insert: false,
      common_insert: false, partition_insert: true, partition_update: false, partition_delete: false,
      returns_id: true, reads_payload: false, sets_job_state: false, partition_rls: true,
      creates_queue: false,
    }]);
  });
});
