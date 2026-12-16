import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { decideFamilyAction } from '../../apps/server/api/src/authz.js';
import { withDrizzleRlsTransaction } from '../../apps/server/api/src/db/drizzle-tx.js';
import { createFamily, loginWithLabel } from '../setup/api.js';
import { createAdminPool } from '../setup/db.js';
import { createCase } from '../setup/participation.js';

describe('Phase 4 caregiver command authorization', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let appDb: pg.Pool;
  let admin: pg.Pool;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    appDb = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    admin = createAdminPool();
  });

  afterAll(async () => {
    await appDb.end();
    await admin.end();
    await app.close();
  });

  it.each(['CASE_SELECT_INTERVENTION', 'CASE_PROPOSE_PLAN', 'CASE_CONFIRM_PLAN', 'CASE_RECORD_EXECUTION', 'CASE_RECORD_REVIEW_PROTECTION_OBSERVATION', 'CASE_ENTER_MAINTENANCE'] as const)(
    '%s reads the authenticated manager’s current compliance profile',
    async (action) => {
      const actor = await loginWithLabel(app, action.toLowerCase());
      const family = await createFamily(app, actor.token, action.toLowerCase());
      expect(family.statusCode, family.body).toBe(201);
      const familyId = family.json().id as string;
      const kase = await createCase(app, actor.token, action.toLowerCase());
      expect(kase.statusCode, kase.body).toBe(201);
      const caseId = kase.json().id as string;
      const context = {
        accountId: actor.accountId,
        personId: actor.personId,
        familyId,
        purpose: 'FAMILY_MANAGEMENT',
      } as const;
      const decide = (requestedAction: typeof action | 'CASE_READ') =>
        withDrizzleRlsTransaction(appDb, context, (_tx, client) =>
          decideFamilyAction(client, {
            ...context,
            caseId,
            action: requestedAction,
            resource: { type: 'CASE', familyId, caseId },
          })
        );

      expect(await decide(action)).toMatchObject({ decision: 'ALLOW' });

      const updated = await admin.query(
        "UPDATE person_compliance_profiles SET age_band = 'UNKNOWN' WHERE person_id = $1",
        [actor.personId]
      );
      expect(updated.rowCount).toBe(1);

      expect(await decide(action)).toEqual({ decision: 'DENY', reason: 'AGE_BAND_UNKNOWN' });
      expect(await decide('CASE_READ')).toMatchObject({ decision: 'ALLOW' });
    },
  );
});
