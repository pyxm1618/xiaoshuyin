import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CaseReturnSummaryResponse,
} from '../../packages/contracts/src/schemas.js';
import { readAuthorizedSceneInTransaction } from '../../apps/server/api/src/services/digital-use-assessment.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

let closeDb: (() => Promise<void>) | undefined;
let adminPool: pg.Pool;
let appPool: pg.Pool;
let isTearingDown = false;

beforeAll(async () => {
  closeDb = await createGoalResponsibilityTestDatabase();
  const ignoreDrop = (err: Error & { code?: string }) => {
    if (isTearingDown && err?.code === '57P01') return;
    throw err;
  };
  adminPool = new pg.Pool({ connectionString: process.env['TEST_ADMIN_DATABASE_URL'] }).on('error', ignoreDrop);
  appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] }).on('error', ignoreDrop);
});

afterAll(async () => {
  isTearingDown = true;
  await Promise.all([adminPool?.end(), appPool?.end()]);
  await closeDb?.();
});

describe('FE-003 R2 DTO contract & 012 intra-transaction seam', () => {
  it('enforces strict CaseReturnSummaryResponse validation and rejects extra keys or invalid unknown/verified shortcuts', () => {
    const validSample = {
      case: {
        id: randomUUID(),
        status: 'OPEN',
        phase: 'INTAKE',
        primary: true,
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      understanding: { state: 'UNAVAILABLE' },
      scene: { state: 'UNAVAILABLE' },
      comparison: { state: 'UNKNOWN' },
      actions: { state: 'UNKNOWN' },
      safety: { state: 'UNAVAILABLE' },
      support: { state: 'UNAVAILABLE' },
    };
    expect(CaseReturnSummaryResponse.safeParse(validSample).success).toBe(true);

    // Extra fields rejected
    expect(
      CaseReturnSummaryResponse.safeParse({ ...validSample, extra: true }).success
    ).toBe(false);

    // BLOCKED / UNKNOWN action MUST NOT carry target
    expect(
      CaseReturnSummaryResponse.safeParse({
        ...validSample,
        actions: {
          state: 'VERIFIED',
          items: [
            {
              actionCode: 'START_ASSESSMENT',
              decision: 'BLOCKED',
              target: { operationId: 'startAssessment', parameters: { id: validSample.case.id } },
            },
          ],
        },
      }).success
    ).toBe(false);

    // Empty support resources array rejected (must be UNAVAILABLE instead)
    expect(
      CaseReturnSummaryResponse.safeParse({
        ...validSample,
        support: { state: 'AVAILABLE', value: { resources: [] } },
      }).success
    ).toBe(false);
  });

  it('downgrades unstarted Scene / non-manager actor cleanly to UNAVAILABLE in readAuthorizedSceneInTransaction while propagating SQL failures', async () => {
    const { rows: [acc] } = await adminPool.query<{ id: string }>(
      `INSERT INTO accounts (wechat_openid, status, session_epoch)
       VALUES ('crr-seam-' || uuidv7(), 'ACTIVE', 1) RETURNING id`
    );
    const { rows: [person] } = await adminPool.query<{ id: string }>(
      `INSERT INTO persons (account_id, created_by_account_id) VALUES ($1, $1) RETURNING id`,
      [acc.id]
    );
    const { rows: [family] } = await adminPool.query<{ id: string }>(
      `INSERT INTO families (created_by_person_id) VALUES ($1) RETURNING id`,
      [person.id]
    );
    await adminPool.query(
      `INSERT INTO family_members (family_id, person_id) VALUES ($1, $2)`,
      [family.id, person.id]
    );
    const { rows: [kase] } = await adminPool.query<{ id: string }>(
      `INSERT INTO cases (family_id, created_by_person_id, status, phase, is_primary, version)
       VALUES ($1, $2, 'OPEN', 'INTAKE', true, 1) RETURNING id`,
      [family.id, person.id]
    );

    const tx = await appPool.connect();
    try {
      await tx.query('BEGIN');
      await tx.query(`SELECT app.set_identity_context($1, 'FAMILY_MANAGEMENT')`, [acc.id]);
      await tx.query(`SELECT app.set_family_context($1, $2, 'FAMILY_MANAGEMENT')`, [
        family.id,
        person.id,
      ]);

      // Unstarted Scene returns UNAVAILABLE without leaking internal error
      const unstarted = await readAuthorizedSceneInTransaction(tx, {
        actor: { accountId: acc.id, personId: person.id },
        familyId: family.id,
        caseId: kase.id,
      });
      expect(unstarted).toEqual({ state: 'UNAVAILABLE' });

      // SQL error inside transaction MUST propagate rather than collapse to UNAVAILABLE
      const fakeBrokenTx = {
        query: async () => {
          throw Object.assign(new Error('statement timeout'), { code: '57014' });
        },
      } as unknown as pg.PoolClient;
      await expect(
        readAuthorizedSceneInTransaction(fakeBrokenTx, {
          actor: { accountId: acc.id, personId: person.id },
          familyId: family.id,
          caseId: kase.id,
        })
      ).rejects.toMatchObject({ code: '57014' });

      await tx.query('ROLLBACK');
    } finally {
      tx.release();
    }
  });
});
