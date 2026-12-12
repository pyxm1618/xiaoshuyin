import pg from 'pg';
import { expect, it } from 'vitest';

it('retains 089 receipt columns while denying the runtime role all private claim columns and table mutations', async () => {
  const client = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT attname AS name,
      has_column_privilege(current_user, attrelid, attnum, 'SELECT') AS readable,
      has_column_privilege(current_user, attrelid, attnum, 'UPDATE') AS mutable
      FROM pg_attribute WHERE attrelid = 'public.data_requests'::regclass AND attnum > 0
        AND NOT attisdropped AND starts_with(attname, 'scope_review_claim') ORDER BY attname`);
    expect(rows).toHaveLength(5);
    expect(rows.filter(row => row.readable).map(row => row.name)).toEqual(['scope_review_claimed_at']);
    expect(rows.some(row => row.mutable)).toBe(false);
  } finally {
    await client.end();
  }
});
