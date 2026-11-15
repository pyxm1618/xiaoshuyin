/**
 * Slice 9 test-only fixture helper.
 *
 * TEST-ONLY. This module is imported exclusively from `tests/**`. It is not
 * exported by any package entry point and cannot be imported by production
 * code (production entry points never re-export it). It constructs fixture
 * state (including a direct Case status set) purely to exercise real domain
 * commands; it is never a production bypass.
 */

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

export interface ActorSession {
  token: string;
  accountId: string;
  personId: string;
}

export interface StaffAuthoritySeed {
  staffIdentityId: string;
  capabilityGrantId: string;
  caseAssignmentId: string;
}

export interface SeedStaffAuthorityInput {
  accountId: string;
  personId: string;
  familyId: string;
  caseId: string;
  /** Defaults to SAFETY_RESOLVE. */
  capability?: string;
  /** Defaults to SAFETY. */
  capabilityScope?: string;
  capabilityStatus?: 'ACTIVE' | 'REVOKED';
  capabilityValidFrom?: Date | null;
  capabilityValidUntil?: Date | null;
  assignmentStatus?: 'ACTIVE' | 'REVOKED' | 'EXPIRED' | 'NONE';
  assignmentValidFrom?: Date | null;
  assignmentValidUntil?: Date | null;
  staffStatus?: 'ACTIVE' | 'REVOKED';
  grantedByPersonId?: string;
  assignedByPersonId?: string;
}

export interface SafetyFixture {
  app: FastifyInstance;
  admin: pg.Pool;
  pool: pg.Pool;
  prefix: string;
  login(label: string): Promise<ActorSession>;
  createFamily(session: ActorSession, label: string): Promise<string>;
  createCase(session: ActorSession, label?: string): Promise<CaseSummary>;
  getCase(caseId: string): Promise<CaseSummary>;
  setCaseStatus(caseId: string, status: string): Promise<void>;
  seedStaffAuthority(input: SeedStaffAuthorityInput): Promise<StaffAuthoritySeed>;
  revokeStaffCapability(grantId: string, revokedByPersonId: string): Promise<void>;
  revokeCaseAssignment(assignmentId: string, revokedByPersonId: string): Promise<void>;
  getStaffAuthority(accountId: string): Promise<{
    staffIdentityId: string;
    staffStatus: string;
    capabilityGrantId: string;
    capability: string;
    capabilityScope: string;
    capabilityStatus: string;
    caseAssignmentId: string;
    assignmentStatus: string;
  } | null>;
  countRiskEvents(caseId: string): Promise<number>;
  countCaseEvents(caseId: string): Promise<number>;
  countAuditEvents(resourceId: string): Promise<number>;
  cleanup(): Promise<void>;
  close(): Promise<void>;
}

export interface CaseSummary {
  id: string;
  familyId: string;
  status: string;
  phase: string;
  version: number;
  isPrimary: boolean;
}

export function createSafetyFixture(options: {
  app: FastifyInstance;
  admin: pg.Pool;
  prefix: string;
  displayLabel?: string;
}): SafetyFixture {
  const { app, admin, prefix } = options;
  const label = options.displayLabel ?? prefix;
  // Modest pool: the full suite runs 3 workers against one database, and the
  // Safety concurrency tests need at most two simultaneous commands.
  const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 3 });
  let seq = 0;

  async function login(name: string): Promise<ActorSession> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/wechat',
      payload: { code: `${prefix}${name}_${Date.now()}_${seq++}` },
    });
    if (res.statusCode !== 200) {
      throw new Error(`fixture login failed: ${res.statusCode} ${res.body}`);
    }
    const body = res.json();
    return {
      token: body.sessionToken as string,
      accountId: body.accountId as string,
      personId: body.person.id as string,
    };
  }

  async function createFamily(session: ActorSession, name: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/families',
      headers: {
        authorization: `Bearer ${session.token}`,
        'idempotency-key': `${prefix}fam-${name}-${Date.now()}-${seq++}`,
      },
      payload: {
        displayName: `${label}-${name}`,
        creator: { ageBand: 'ADULT', ageBandSource: 'SELF_STATEMENT' },
      },
    });
    if (res.statusCode !== 201) {
      throw new Error(`fixture family failed: ${res.statusCode} ${res.body}`);
    }
    return res.json().id as string;
  }

  async function createCase(session: ActorSession, _name = 'case'): Promise<CaseSummary> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/cases',
      headers: {
        authorization: `Bearer ${session.token}`,
        'idempotency-key': `${prefix}case-${Date.now()}-${seq++}`,
      },
      payload: {},
    });
    if (res.statusCode !== 201) {
      throw new Error(`fixture case failed: ${res.statusCode} ${res.body}`);
    }
    return getCase(res.json().id as string);
  }

  async function getCase(caseId: string): Promise<CaseSummary> {
    const { rows } = await admin.query<{
      id: string;
      family_id: string;
      status: string;
      phase: string;
      version: number;
      is_primary: boolean;
    }>(
      `SELECT id, family_id, status, phase, version, is_primary
         FROM cases WHERE id = $1`,
      [caseId]
    );
    const row = rows[0];
    if (!row) throw new Error(`fixture case not found: ${caseId}`);
    return {
      id: row.id,
      familyId: row.family_id,
      status: row.status,
      phase: row.phase,
      version: row.version,
      isPrimary: row.is_primary,
    };
  }

  /**
   * TEST-ONLY fixture state construction. Production code must never do this:
   * only `EnterSafetyHold` / `ResolveRisk` may transition Safety state.
   */
  async function setCaseStatus(caseId: string, status: string): Promise<void> {
    await admin.query(`UPDATE cases SET status = $2, version = version + 1 WHERE id = $1`, [
      caseId,
      status,
    ]);
  }

  /**
   * TEST-ONLY Staff authority fixture. It creates the same persisted facts a
   * production operator would grant explicitly: identity binding, capability
   * grant and Case assignment. No production code imports this helper.
   */
  async function seedStaffAuthority(
    input: SeedStaffAuthorityInput
  ): Promise<StaffAuthoritySeed> {
    const capability = input.capability ?? 'SAFETY_RESOLVE';
    const capabilityScope = input.capabilityScope ?? 'SAFETY';
    const grantedByPersonId = input.grantedByPersonId ?? input.personId;
    const assignedByPersonId = input.assignedByPersonId ?? input.personId;
    const capabilityStatus = input.capabilityStatus ?? 'ACTIVE';
    const assignmentStatus = input.assignmentStatus ?? 'ACTIVE';

    let identity = (
      await admin.query<{ id: string; status: string }>(
        'SELECT id, status FROM staff_identities WHERE account_id = $1',
        [input.accountId]
      )
    ).rows[0];
    if (!identity) {
      identity = (
        await admin.query<{ id: string; status: string }>(
          `INSERT INTO staff_identities (account_id, person_id)
           VALUES ($1, $2)
           RETURNING id, status`,
          [input.accountId, input.personId]
        )
      ).rows[0]!;
    }
    if ((input.staffStatus ?? 'ACTIVE') === 'REVOKED' && identity.status === 'ACTIVE') {
      await admin.query(
        `UPDATE staff_identities
            SET status = 'REVOKED', revoked_at = now(), revoked_by_person_id = $2
          WHERE id = $1`,
        [identity.id, grantedByPersonId]
      );
    }

    let grant = (
      await admin.query<{ id: string; status: string }>(
        `SELECT id, status
           FROM staff_capability_grants
          WHERE staff_identity_id = $1
            AND capability = $2
            AND capability_scope = $3
            AND status = 'ACTIVE'`,
        [identity.id, capability, capabilityScope]
      )
    ).rows[0];
    if (!grant) {
      grant = (
        await admin.query<{ id: string; status: string }>(
          `INSERT INTO staff_capability_grants
             (staff_identity_id, capability, capability_scope, valid_from, valid_until, granted_by_person_id)
           VALUES ($1, $2, $3, COALESCE($4, now()), $5, $6)
           RETURNING id, status`,
          [
            identity.id,
            capability,
            capabilityScope,
            input.capabilityValidFrom ?? null,
            input.capabilityValidUntil ?? null,
            grantedByPersonId,
          ]
        )
      ).rows[0]!;
    }
    if (capabilityStatus === 'REVOKED' && grant.status === 'ACTIVE') {
      await admin.query(
        `UPDATE staff_capability_grants
            SET status = 'REVOKED', revoked_at = now(), revoked_by_person_id = $2
          WHERE id = $1`,
        [grant.id, grantedByPersonId]
      );
    }

    if (assignmentStatus === 'NONE') {
      return {
        staffIdentityId: identity.id,
        capabilityGrantId: grant.id,
        caseAssignmentId: '',
      };
    }

    let assignment = (
      await admin.query<{ id: string; status: string }>(
        `SELECT id, status
           FROM staff_case_assignments
          WHERE staff_identity_id = $1 AND family_id = $2 AND case_id = $3 AND status = 'ACTIVE'`,
        [identity.id, input.familyId, input.caseId]
      )
    ).rows[0];
    if (!assignment) {
      assignment = (
        await admin.query<{ id: string; status: string }>(
          `INSERT INTO staff_case_assignments
             (staff_identity_id, family_id, case_id, valid_from, valid_until, assigned_by_person_id)
           VALUES ($1, $2, $3, COALESCE($4, now()), $5, $6)
           RETURNING id, status`,
          [
            identity.id,
            input.familyId,
            input.caseId,
            input.assignmentValidFrom ?? null,
            input.assignmentValidUntil ?? null,
            assignedByPersonId,
          ]
        )
      ).rows[0]!;
    }
    if (assignmentStatus !== 'ACTIVE' && assignment.status === 'ACTIVE') {
      await admin.query(
        `UPDATE staff_case_assignments
            SET status = $2, revoked_at = now(), revoked_by_person_id = $3
          WHERE id = $1`,
        [assignment.id, assignmentStatus, assignedByPersonId]
      );
    }

    return {
      staffIdentityId: identity.id,
      capabilityGrantId: grant.id,
      caseAssignmentId: assignment.id,
    };
  }

  async function revokeStaffCapability(
    grantId: string,
    revokedByPersonId: string
  ): Promise<void> {
    await admin.query(
      `UPDATE staff_capability_grants
          SET status = 'REVOKED', revoked_at = now(), revoked_by_person_id = $2
        WHERE id = $1 AND status = 'ACTIVE'`,
      [grantId, revokedByPersonId]
    );
  }

  async function revokeCaseAssignment(
    assignmentId: string,
    revokedByPersonId: string
  ): Promise<void> {
    await admin.query(
      `UPDATE staff_case_assignments
          SET status = 'REVOKED', revoked_at = now(), revoked_by_person_id = $2
        WHERE id = $1 AND status = 'ACTIVE'`,
      [assignmentId, revokedByPersonId]
    );
  }

  async function getStaffAuthority(accountId: string) {
    const { rows } = await admin.query<{
      staff_identity_id: string;
      staff_status: string;
      capability_grant_id: string;
      capability: string;
      capability_scope: string;
      capability_status: string;
      case_assignment_id: string;
      assignment_status: string;
    }>(
      `SELECT si.id AS staff_identity_id, si.status AS staff_status,
              g.id AS capability_grant_id, g.capability, g.capability_scope,
              g.status AS capability_status,
              ca.id AS case_assignment_id, ca.status AS assignment_status
         FROM staff_identities si
         JOIN staff_capability_grants g ON g.staff_identity_id = si.id
         JOIN staff_case_assignments ca ON ca.staff_identity_id = si.id
        WHERE si.account_id = $1
        ORDER BY ca.assigned_at DESC
        LIMIT 1`,
      [accountId]
    );
    const row = rows[0];
    if (!row) return null;
    return {
      staffIdentityId: row.staff_identity_id,
      staffStatus: row.staff_status,
      capabilityGrantId: row.capability_grant_id,
      capability: row.capability,
      capabilityScope: row.capability_scope,
      capabilityStatus: row.capability_status,
      caseAssignmentId: row.case_assignment_id,
      assignmentStatus: row.assignment_status,
    };
  }

  async function countRiskEvents(caseId: string): Promise<number> {
    const { rows } = await admin.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM risk_events WHERE case_id = $1',
      [caseId]
    );
    return Number(rows[0]!.count);
  }

  async function countCaseEvents(caseId: string): Promise<number> {
    const { rows } = await admin.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM case_events WHERE case_id = $1',
      [caseId]
    );
    return Number(rows[0]!.count);
  }

  async function countAuditEvents(resourceId: string): Promise<number> {
    const { rows } = await admin.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM business_audit_events WHERE resource_id = $1',
      [resourceId]
    );
    return Number(rows[0]!.count);
  }

  async function cleanup(): Promise<void> {
    const familyIds = `SELECT id FROM families WHERE display_name LIKE '${label}-%'`;
    // The test provider stores `fake_<login code>` as the OpenID. Match both the
    // bare prefix and that provider prefix so repeated local runs do not leak
    // fixture accounts/persons.
    const accountMatch = `(wechat_openid LIKE '${prefix}%' OR wechat_openid LIKE 'fake_${prefix}%')`;
    const staffAccountIds = `SELECT id FROM accounts WHERE ${accountMatch}`;

    // Authority history is append-only in production. Test cleanup is an
    // explicit maintenance operation; it must set the transaction-local flag
    // before the DELETE guard allows physical fixture removal.
    try {
      await admin.query('BEGIN');
      await admin.query("SET LOCAL app.staff_authority_maintenance = 'on'");
      await admin.query(
        `DELETE FROM staff_case_assignments
          WHERE staff_identity_id IN (
            SELECT id FROM staff_identities WHERE account_id IN (${staffAccountIds})
          )`
      );
      await admin.query(
        `DELETE FROM staff_capability_grants
          WHERE staff_identity_id IN (
            SELECT id FROM staff_identities WHERE account_id IN (${staffAccountIds})
          )`
      );
      await admin.query(
        `DELETE FROM staff_identities WHERE account_id IN (${staffAccountIds})`
      );
      await admin.query('COMMIT');
    } catch {
      try {
        await admin.query('ROLLBACK');
      } catch {
        // best-effort cleanup
      }
    }

    try {
      await admin.query(`DELETE FROM risk_events WHERE family_id IN (${familyIds})`);
      await admin.query(`DELETE FROM business_audit_events WHERE family_id IN (${familyIds})`);
      await admin.query(`DELETE FROM case_events WHERE family_id IN (${familyIds})`);
      await admin.query(`DELETE FROM cases WHERE family_id IN (${familyIds})`);
      await admin.query(
        `DELETE FROM idempotency_keys WHERE actor_account_id IN (SELECT id FROM accounts WHERE ${accountMatch})`
      );
      await admin.query(`DELETE FROM family_members WHERE family_id IN (${familyIds})`);
      await admin.query(`DELETE FROM families WHERE display_name LIKE '${label}-%'`);
      await admin.query(
        `DELETE FROM persons WHERE created_by_account_id IN (SELECT id FROM accounts WHERE ${accountMatch})`
      );
      await admin.query(`DELETE FROM accounts WHERE ${accountMatch}`);
    } catch {
      // best-effort cleanup
    }
  }

  async function close(): Promise<void> {
    await pool.end();
  }

  return {
    app,
    admin,
    pool,
    prefix,
    login,
    createFamily,
    createCase,
    getCase,
    setCaseStatus,
    seedStaffAuthority,
    revokeStaffCapability,
    revokeCaseAssignment,
    getStaffAuthority,
    countRiskEvents,
    countCaseEvents,
    countAuditEvents,
    cleanup,
    close,
  };
}