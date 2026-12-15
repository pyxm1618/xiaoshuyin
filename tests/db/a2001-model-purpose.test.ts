import { describe, it, expect, afterAll } from 'vitest';
import pg from 'pg';
import { createAdminPool } from '../setup/db.js';

describe('MP-T1 purpose isolation', () => {
  const admin = createAdminPool();
  const app = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(async () => {
    await Promise.all([admin.end(), app.end()]);
  });

  it('keeps the ledger and basis forced, and ordinary callers outside the writer', async () => {
    const result = await admin.query(`SELECT relname FROM pg_class WHERE relname IN
      ('consent_records','a2001_model_basis') AND relrowsecurity AND relforcerowsecurity`);
    expect(result.rowCount).toBe(2);
    await expect(app.query("select app.append_a2001_decision('{}'::jsonb)")).rejects.toMatchObject({
      code: '42501',
    });
    await expect(app.query('select * from a2001_model_basis')).rejects.toMatchObject({ code: '42501' });
    await expect(
      app.query("insert into consent_records(purpose) values('A2001_MODEL_PROCESSING')"),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
