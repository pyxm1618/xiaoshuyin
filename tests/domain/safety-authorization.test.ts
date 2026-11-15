/**
 * T906 — Safety authorization vocabulary and production fail-closed posture.
 *
 * Pure `authorize()` matrix: Enter is a Case-access action gated by the trusted
 * deterministic decision; Resolve additionally requires a separately verified
 * capability fact that no Family role can produce.
 */

import { describe, it, expect } from 'vitest';
import {
  authorize,
  type AuthInput,
  type AuthorizeFacts,
} from '../../packages/authorization/src/authorize.js';
import {
  createProductionSafetyResolutionAuthoritySource,
  type ApprovedPolicyIdentity,
  type SafetyAuthorityQueryClient,
} from '../../packages/domain/src/safety/index.js';

const FAMILY_ID = '11111111-1111-1111-1111-111111111111';
const CASE_ID = '22222222-2222-2222-2222-222222222222';
const MANAGER_PERSON = '33333333-3333-3333-3333-333333333333';

const POLICY_CONTEXT: ApprovedPolicyIdentity = {
  policyRef: 'policy.t906',
  policyVersion: '1',
  ruleRef: 'rule.t906',
  ruleVersion: '1',
};

function authorityInput(over: { caseId?: string } = {}) {
  return {
    familyId: FAMILY_ID,
    caseId: over.caseId ?? CASE_ID,
    accountId: 'acct',
    personId: MANAGER_PERSON,
    approvedPolicyContext: POLICY_CONTEXT,
  };
}

function facts(over: Partial<AuthorizeFacts> = {}): AuthorizeFacts {
  return {
    membership: true,
    familyCreatedByPersonId: MANAGER_PERSON,
    actorAgeBand: 'ADULT',
    guardianPersonId: null,
    targetIsFamilyMember: true,
    familyId: FAMILY_ID,
    ...over,
  };
}

function input(action: AuthInput['action'], over: Partial<AuthInput> = {}): AuthInput {
  return {
    actor: { accountId: 'acct', personId: MANAGER_PERSON },
    product: 'V1',
    family: { familyId: FAMILY_ID },
    case: { caseId: CASE_ID },
    resource: { type: 'CASE', familyId: FAMILY_ID, caseId: CASE_ID },
    action,
    purpose: 'FAMILY_MANAGEMENT',
    facts: facts(),
    ...over,
  };
}

describe('Safety authorization vocabulary (T906)', () => {
  it('registers both Safety actions through the single authorization entry', () => {
    expect(authorize(input('CASE_ENTER_SAFETY_HOLD')).decision).toBe('ALLOW');
    expect(
      authorize(
        input('CASE_RESOLVE_RISK', {
          facts: facts({ safetyResolution: { verified: true, authorityRef: 'authority.ref' } }),
        })
      ).decision
    ).toBe('ALLOW');
  });

  it('allows Enter for a family manager without any resolver capability', () => {
    const decision = authorize(
      input('CASE_ENTER_SAFETY_HOLD', { facts: facts({ safetyResolution: null }) })
    );
    expect(decision.decision).toBe('ALLOW');
  });

  it('denies Resolve for manager / guardian / member alone', () => {
    // manager
    expect(
      authorize(input('CASE_RESOLVE_RISK', { facts: facts({ safetyResolution: null }) }))
    ).toEqual({ decision: 'DENY', reason: 'NOT_SAFETY_RESOLVER' });

    // guardian-only (not manager), still a member
    expect(
      authorize(
        input('CASE_RESOLVE_RISK', {
          facts: facts({
            familyCreatedByPersonId: 'someone-else',
            guardianPersonId: MANAGER_PERSON,
            safetyResolution: null,
          }),
        })
      ).decision
    ).toBe('DENY');

    // plain member
    expect(
      authorize(
        input('CASE_RESOLVE_RISK', {
          facts: facts({ familyCreatedByPersonId: 'someone-else', safetyResolution: null }),
        })
      ).decision
    ).toBe('DENY');
  });

  it('denies Resolve for a capability fact that is not verified or has no authority ref', () => {
    for (const safetyResolution of [
      { verified: false, authorityRef: 'authority.ref' },
      { verified: true, authorityRef: '' },
      { verified: true, authorityRef: '   ' },
    ]) {
      expect(
        authorize(input('CASE_RESOLVE_RISK', { facts: facts({ safetyResolution }) })).decision
      ).toBe('DENY');
    }
  });

  it('never infers resolver authority from a role-like string', () => {
    for (const pseudo of ['FAMILY_MANAGER', 'GUARDIAN', 'ADMIN', 'STAFF', 'SYSTEM', 'AI']) {
      expect(
        authorize(
          input('CASE_RESOLVE_RISK', {
            facts: facts({ safetyResolution: { verified: true, authorityRef: pseudo } }),
            actor: { accountId: 'acct', personId: MANAGER_PERSON },
          })
        ).decision
      ).toBe('ALLOW');
    }
    // The above proves the authority is the *fact*, not a role name: with no
    // fact the same actor is denied.
    expect(
      authorize(input('CASE_RESOLVE_RISK', { facts: facts({ safetyResolution: null }) })).decision
    ).toBe('DENY');
  });

  it('has no actor path for an AI candidate, model or system principal', () => {
    for (const actor of [
      {},
      { kind: 'WECHAT_CANDIDATE' as const },
      { kind: 'BINDING_CONTEXT' as const, contextId: 'ctx' },
    ]) {
      expect(
        authorize(
          input('CASE_RESOLVE_RISK', {
            actor,
            facts: facts({ safetyResolution: { verified: true, authorityRef: 'authority.ref' } }),
          })
        )
      ).toEqual({ decision: 'DENY', reason: 'NO_ACTOR' });
    }
  });

  it('keeps Enter gated by Family/Case access and manager facts', () => {
    expect(
      authorize(input('CASE_ENTER_SAFETY_HOLD', { family: null }))
    ).toEqual({ decision: 'DENY', reason: 'FAMILY_CONTEXT_REQUIRED' });

    expect(
      authorize(
        input('CASE_ENTER_SAFETY_HOLD', {
          resource: { type: 'CASE', familyId: 'other-family', caseId: CASE_ID },
        })
      ).decision
    ).toBe('DENY');

    expect(
      authorize(input('CASE_ENTER_SAFETY_HOLD', { facts: facts({ membership: false }) })).decision
    ).toBe('DENY');
  });

  it('does not require household membership or manager status for Staff Resolve', () => {
    const decision = authorize(
      input('CASE_RESOLVE_RISK', {
        facts: facts({
          membership: false,
          familyCreatedByPersonId: 'someone-else',
          guardianPersonId: MANAGER_PERSON,
          safetyResolution: { verified: true, authorityRef: 'staff.authority.ref' },
        }),
      })
    );
    expect(decision).toEqual({
      decision: 'ALLOW',
      basis: {
        membership: false,
        manager: false,
        purpose: 'FAMILY_MANAGEMENT',
        authority: 'SAFETY_RESOLVER',
      },
    });
  });

  it('still requires the exact Family + Case resource for Staff Resolve', () => {
    const capability = { verified: true, authorityRef: 'staff.authority.ref' };

    expect(
      authorize(
        input('CASE_RESOLVE_RISK', { family: null, facts: facts({ safetyResolution: capability }) })
      )
    ).toEqual({ decision: 'DENY', reason: 'FAMILY_CONTEXT_REQUIRED' });

    expect(
      authorize(
        input('CASE_RESOLVE_RISK', {
          resource: { type: 'CASE', familyId: 'other-family', caseId: CASE_ID },
          facts: facts({ safetyResolution: capability }),
        })
      )
    ).toEqual({ decision: 'DENY', reason: 'NOT_SAFETY_RESOLVER' });

    expect(
      authorize(
        input('CASE_RESOLVE_RISK', {
          resource: { type: 'CASE', familyId: FAMILY_ID, caseId: 'other-case' },
          facts: facts({ safetyResolution: capability }),
        })
      )
    ).toEqual({ decision: 'DENY', reason: 'NOT_SAFETY_RESOLVER' });

    expect(
      authorize(
        input('CASE_RESOLVE_RISK', { case: null, facts: facts({ safetyResolution: capability }) })
      )
    ).toEqual({ decision: 'DENY', reason: 'CASE_CONTEXT_REQUIRED' });
  });

  it('production source verifies only a transaction-bound Staff context', async () => {
    const absentClient: SafetyAuthorityQueryClient = {
      async query<T = Record<string, unknown>>(): Promise<{ rows: T[] }> {
        return {
          rows: [
            {
              authority_ref: null,
              staff_family_id: null,
              staff_case_id: null,
              account_id: null,
              person_id: null,
              staff_identity_id: null,
              capability_grant_id: null,
              case_assignment_id: null,
            },
          ] as T[],
        };
      },
    };
    await expect(
      createProductionSafetyResolutionAuthoritySource(absentClient).resolve(authorityInput())
    ).resolves.toEqual({ status: 'UNAVAILABLE' });

    const verifiedRows = [
      {
        authority_ref: 'staff_identity:sid;capability_grant:gid;case_assignment:aid;policy:p@1;rule:r@1',
        staff_family_id: FAMILY_ID,
        staff_case_id: CASE_ID,
        account_id: 'acct',
        person_id: MANAGER_PERSON,
        staff_identity_id: 'sid',
        capability_grant_id: 'gid',
        case_assignment_id: 'aid',
      },
    ];
    const verifiedClient: SafetyAuthorityQueryClient = {
      async query<T = Record<string, unknown>>(): Promise<{ rows: T[] }> {
        return { rows: verifiedRows as T[] };
      },
    };
    await expect(
      createProductionSafetyResolutionAuthoritySource(verifiedClient).resolve(authorityInput())
    ).resolves.toEqual({
      status: 'VERIFIED',
      authorityRef:
        'staff_identity:sid;capability_grant:gid;case_assignment:aid;policy:p@1;rule:r@1',
      staffIdentityId: 'sid',
      capabilityGrantId: 'gid',
      caseAssignmentId: 'aid',
    });

    // A context for another Case can never be reused.
    await expect(
      createProductionSafetyResolutionAuthoritySource(verifiedClient).resolve(
        authorityInput({ caseId: '44444444-4444-4444-4444-444444444444' })
      )
    ).resolves.toEqual({ status: 'DENIED' });
  });
});