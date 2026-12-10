/**
 * Test-only database helper.
 * Provides admin pool for test assertions that bypass RLS.
 * Uses TEST_ADMIN_DATABASE_URL (test-only, not in production env contract).
 */

import pg from 'pg';

export function createAdminPool(): pg.Pool {
  const url = process.env['TEST_ADMIN_DATABASE_URL'];
  if (!url) {
    throw new Error(
      'Missing required environment variable: TEST_ADMIN_DATABASE_URL. ' +
        'Set it to the admin/superuser PostgreSQL connection string for test assertions.'
    );
  }
  return new pg.Pool({ connectionString: url, max: 5 });
}

/** Seed a pre-083 CLOSED row for tests of existing historical read/deny paths. */
export async function updateHistoricalClosedCase<Row extends pg.QueryResultRow = pg.QueryResultRow>(
  admin: pg.Pool,
  statement: string,
  values: unknown[],
): Promise<pg.QueryResult<Row>> {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE public.cases DISABLE TRIGGER cases_caregiver_closure_edge');
    const result = await client.query<Row>(statement, values);
    await client.query('ALTER TABLE public.cases ENABLE TRIGGER cases_caregiver_closure_edge');
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
