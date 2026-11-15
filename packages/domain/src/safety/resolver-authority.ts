/**
 * AUTH-007 + AUTH-008 — Safety-resolution authority fact source.
 *
 * This remains a FACT SOURCE, not a second authorization engine: its output
 * feeds the single `authorize()` decision. Authority is frozen in
 * `Docs/V1技术设计.md` §27.3 / §28.10 and `Docs/V1产品需求.md` §...:
 *
 *   - ResolveRisk requires an explicit `SAFETY_RESOLVE` capability;
 *   - a global capability alone is insufficient: the actor must hold a current
 *     assignment to THIS exact Case;
 *   - Family Manager / Guardian / ordinary participant / ordinary Account / AI
 *     never produce this fact by identity;
 *   - required Review Evidence and an approved Safety Policy context remain
 *     independent gates enforced by the ResolveRisk command.
 *
 * The production source is deliberately thin. It reads the transaction-local
 * authority reference that ONLY `app.set_staff_case_context(...)` can set after
 * it has verified the persisted Staff identity, SAFETY_RESOLVE grant and exact
 * Case assignment. The runtime database role has no direct privilege on the
 * Staff authority tables.
 *
 * There is no test-only verified authority source on the production surface.
 * The old "always UNAVAILABLE" posture is retired now that Authority is frozen
 * and a minimum persisted Staff authority source exists.
 */

import type { ApprovedPolicyIdentity } from './precheck.js';

export type SafetyResolutionAuthorityResult =
  | {
      status: 'VERIFIED';
      authorityRef: string;
      /** Structured audit identity, present when the production gate supplied it. */
      staffIdentityId?: string;
      capabilityGrantId?: string;
      caseAssignmentId?: string;
    }
  | { status: 'DENIED' }
  | { status: 'UNAVAILABLE' };

export interface SafetyResolutionAuthorityInput {
  familyId: string;
  caseId: string;
  accountId: string;
  personId: string;
  /**
   * The approved/versioned Safety Policy / Rule identity the caller intends to
   * bind this resolution to. The ResolveRisk command revalidates this exact
   * identity against the unresolved HOLD_ENTERED trace before any transition.
   */
  approvedPolicyContext: ApprovedPolicyIdentity;
}

/** Minimal structural query seam; satisfied by `pg.PoolClient`. */
export interface SafetyAuthorityQueryClient {
  query<T = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: T[] }>;
}

/** Port implemented by composition, not by business commands. */
export interface SafetyResolutionAuthoritySource {
  resolve(
    input: SafetyResolutionAuthorityInput
  ): Promise<SafetyResolutionAuthorityResult>;
}

interface AuthorityContextRow {
  authority_ref: string | null;
  staff_family_id: string | null;
  staff_case_id: string | null;
  account_id: string | null;
  person_id: string | null;
  staff_identity_id: string | null;
  capability_grant_id: string | null;
  case_assignment_id: string | null;
}

function nonEmpty(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * Production composition. The caller MUST have entered
 * `withStaffCaseDrizzleRlsTransaction(...)`, which invokes
 * `app.set_staff_case_context(...)` in the same transaction and on the same
 * checked-out client.
 */
export function createProductionSafetyResolutionAuthoritySource(
  client: SafetyAuthorityQueryClient
): SafetyResolutionAuthoritySource {
  return {
    async resolve(
      input: SafetyResolutionAuthorityInput
    ): Promise<SafetyResolutionAuthorityResult> {
      const { rows } = await client.query<AuthorityContextRow>(
        `SELECT
           app.safety_resolution_authority_ref() AS authority_ref,
           NULLIF(current_setting('app.staff_family_id', true), '') AS staff_family_id,
           NULLIF(current_setting('app.staff_case_id', true), '') AS staff_case_id,
           app_account_id()::text AS account_id,
           app_person_id()::text AS person_id,
           NULLIF(current_setting('app.staff_identity_id', true), '') AS staff_identity_id,
           NULLIF(current_setting('app.capability_grant_id', true), '') AS capability_grant_id,
           NULLIF(current_setting('app.case_assignment_id', true), '') AS case_assignment_id`
      );

      const row = rows[0];
      const authorityRef = nonEmpty(row?.authority_ref);
      if (authorityRef === undefined) {
        // The dedicated Staff Case context was never established in this
        // transaction. Fail closed; this is not a verified capability.
        return { status: 'UNAVAILABLE' };
      }

      // The reference is bound to one exact (Family, Case, Account, Person).
      // A mismatched call can never reuse another Case's context.
      if (
        row?.staff_family_id !== input.familyId ||
        row?.staff_case_id !== input.caseId ||
        row?.account_id !== input.accountId ||
        row?.person_id !== input.personId
      ) {
        return { status: 'DENIED' };
      }

      const staffIdentityId = nonEmpty(row?.staff_identity_id);
      const capabilityGrantId = nonEmpty(row?.capability_grant_id);
      const caseAssignmentId = nonEmpty(row?.case_assignment_id);

      return {
        status: 'VERIFIED',
        authorityRef,
        ...(staffIdentityId === undefined ? {} : { staffIdentityId }),
        ...(capabilityGrantId === undefined ? {} : { capabilityGrantId }),
        ...(caseAssignmentId === undefined ? {} : { caseAssignmentId }),
      };
    },
  };
}