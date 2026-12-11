/**
 * T3504 — exhaustive Referral transition graph and evidence locator contract.
 * Pure domain tests; persistence/DB behaviour lives in tests/db/referral.test.ts.
 */

import { describe, expect, it } from 'vitest';
import {
  ReferralError,
  assertEvidenceRef,
  isValidEvidenceRef,
  nextReferralStatus,
  type ReferralCommand,
} from '../../packages/domain/src/referral.js';
import {
  REFERRAL_STATUSES,
  type ReferralStatus,
} from '../../packages/domain/src/referral-schema.js';
import {
  authorize,
  type AuthInput,
  type AuthorizeFacts,
} from '../../packages/authorization/src/authorize.js';

const LEGAL: Readonly<
  Record<Exclude<ReferralCommand, 'CREATE'>, Readonly<Record<ReferralStatus, ReferralStatus | null>>>
> = {
  ACCEPT: {
    PROPOSED: 'ACCEPTED',
    ACCEPTED: null,
    CONTACTED: null,
    CONNECTED: null,
    DECLINED: null,
    UNREACHABLE: null,
  },
  DECLINE: {
    PROPOSED: 'DECLINED',
    ACCEPTED: 'DECLINED',
    CONTACTED: 'DECLINED',
    CONNECTED: 'DECLINED',
    DECLINED: null,
    UNREACHABLE: 'DECLINED',
  },
  RECORD_CONTACTED: {
    PROPOSED: null,
    ACCEPTED: 'CONTACTED',
    CONTACTED: null,
    CONNECTED: null,
    DECLINED: null,
    UNREACHABLE: null,
  },
  RECORD_CONNECTED: {
    PROPOSED: null,
    ACCEPTED: null,
    CONTACTED: 'CONNECTED',
    CONNECTED: null,
    DECLINED: null,
    UNREACHABLE: null,
  },
  MARK_UNREACHABLE: {
    PROPOSED: null,
    ACCEPTED: null,
    CONTACTED: 'UNREACHABLE',
    CONNECTED: null,
    DECLINED: null,
    UNREACHABLE: null,
  },
};

describe('Referral state graph (T3504)', () => {
  for (const command of Object.keys(LEGAL) as Array<keyof typeof LEGAL>) {
    for (const status of REFERRAL_STATUSES) {
      const expected = LEGAL[command][status];
      it(`${status} --${command}--> ${expected ?? 'REJECTED'}`, () => {
        if (expected === null) {
          try {
            nextReferralStatus(status, command);
            expect.unreachable('illegal transition must throw');
          } catch (error) {
            expect(error).toBeInstanceOf(ReferralError);
            expect((error as ReferralError).code).toBe('REFERRAL_STATE_CONFLICT');
          }
        } else {
          expect(nextReferralStatus(status, command)).toBe(expected);
        }
      });
    }
  }

  it('CREATE is not a transition from any existing state', () => {
    for (const status of REFERRAL_STATUSES) {
      expect(() => nextReferralStatus(status, 'CREATE')).toThrow(ReferralError);
    }
  });

  it('has exactly the six frozen statuses', () => {
    expect([...REFERRAL_STATUSES]).toEqual([
      'PROPOSED',
      'ACCEPTED',
      'CONTACTED',
      'CONNECTED',
      'DECLINED',
      'UNREACHABLE',
    ]);
  });
});

describe('Referral evidence locator contract (T3504)', () => {
  const valid = {
    sourceId: 'source:referral-test',
    recordId: 'record.001',
    recordVersion: 'v1',
  };

  it('accepts an opaque three-part locator', () => {
    expect(isValidEvidenceRef(valid)).toBe(true);
    expect(assertEvidenceRef(valid)).toEqual(valid);
  });

  it.each([
    ['empty part', { ...valid, sourceId: '' }],
    ['control character', { ...valid, recordId: 'record\u0001' }],
    ['space / free text', { ...valid, recordVersion: 'v 1' }],
    ['url', { ...valid, sourceId: 'https://example.test/a' }],
    ['extra key', { ...valid, note: 'free text' }],
    ['missing part', { sourceId: 'a', recordId: 'b' }],
    ['non-string', { ...valid, recordId: 42 }],
  ])('rejects %s with REFERRAL_EVIDENCE_INVALID', (_label, value) => {
    expect(isValidEvidenceRef(value)).toBe(false);
    try {
      assertEvidenceRef(value);
      expect.unreachable('invalid locator must throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ReferralError);
      expect((error as ReferralError).code).toBe('REFERRAL_EVIDENCE_INVALID');
    }
  });

  it('accepts exactly 128 UTF-8 bytes and rejects 129', () => {
    const max = 'a'.repeat(128);
    expect(isValidEvidenceRef({ ...valid, recordId: max })).toBe(true);
    expect(isValidEvidenceRef({ ...valid, recordId: max + 'a' })).toBe(false);
    expect(isValidEvidenceRef({ ...valid, recordId: 'é'.repeat(64) })).toBe(false);
  });
});

describe('Referral authorization seam (T3505)', () => {
  const FAMILY = '11111111-1111-4111-8111-111111111111';
  const OTHER_FAMILY = '22222222-2222-4222-8222-222222222222';
  const CASE = '33333333-3333-4333-8333-333333333333';
  const OTHER_CASE = '44444444-4444-4444-8444-444444444444';
  const REFERRAL = '55555555-5555-4555-8555-555555555555';
  const ACTOR = '66666666-6666-4666-8666-666666666666';
  const MANAGER = '77777777-7777-4777-8777-777777777777';

  const householdFacts = (over: Partial<AuthorizeFacts> = {}): AuthorizeFacts => ({
    membership: true,
    familyCreatedByPersonId: MANAGER,
    actorAgeBand: 'ADULT',
    guardianPersonId: null,
    targetIsFamilyMember: false,
    familyId: FAMILY,
    ...over,
  });

  const staffFact = {
    verified: true,
    authorityRef: 'staff_assignment:assignment-1',
    capability: 'EXCEPTION_SUPPORT' as const,
    assignmentId: 'assignment-1',
    familyId: FAMILY,
    caseId: CASE,
    accountId: ACTOR,
    personId: MANAGER,
  };

  const familyInput = (over: Partial<AuthInput> = {}): AuthInput => ({
    actor: { accountId: ACTOR, personId: MANAGER },
    product: 'V1',
    family: { familyId: FAMILY },
    case: { caseId: CASE },
    resource: { type: 'REFERRAL', familyId: FAMILY, caseId: CASE },
    action: 'REFERRAL_READ',
    purpose: 'FAMILY_MANAGEMENT',
    facts: householdFacts(),
    ...over,
  });

  const staffInput = (over: Partial<AuthInput> = {}): AuthInput => ({
    actor: { accountId: ACTOR, personId: MANAGER },
    product: 'V1',
    family: null,
    case: { caseId: CASE },
    resource: {
      type: 'REFERRAL',
      familyId: FAMILY,
      caseId: CASE,
      referralId: REFERRAL,
    },
    action: 'REFERRAL_RECORD_CONTACTED',
    purpose: 'REFERRAL_EXCEPTION_SUPPORT',
    facts: householdFacts({
      membership: false,
      familyCreatedByPersonId: null,
      familyId: null,
      referralExceptionSupport: staffFact,
    }),
    ...over,
  });

  it('allows the exact family manager for all four family actions', () => {
    for (const action of [
      'REFERRAL_READ',
      'REFERRAL_CREATE',
      'REFERRAL_ACCEPT',
      'REFERRAL_DECLINE',
    ] as const) {
      const needsReferral = action === 'REFERRAL_ACCEPT' || action === 'REFERRAL_DECLINE';
      const decision = authorize(
        familyInput({
          action,
          ...(needsReferral
            ? { resource: { type: 'REFERRAL', familyId: FAMILY, caseId: CASE, referralId: REFERRAL } }
            : {}),
        })
      );
      expect(decision.decision, action).toBe('ALLOW');
      if (decision.decision === 'ALLOW') {
        expect(decision.basis.authority).toBeUndefined();
        expect(decision.basis.manager).toBe(true);
      }
    }
  });

  it('denies non-manager members, guardians and cross-family targets', () => {
    const member = authorize(
      familyInput({ facts: householdFacts({ familyCreatedByPersonId: ACTOR }) })
    );
    expect(member).toEqual({ decision: 'DENY', reason: 'NOT_FAMILY_MANAGER' });

    const nonMember = authorize(familyInput({ facts: householdFacts({ membership: false }) }));
    expect(nonMember).toEqual({ decision: 'DENY', reason: 'NOT_FAMILY_MEMBER' });

    const crossFamily = authorize(
      familyInput({ resource: { type: 'REFERRAL', familyId: OTHER_FAMILY, caseId: CASE } })
    );
    expect(crossFamily).toEqual({ decision: 'DENY', reason: 'NOT_FAMILY_MEMBER' });

    const crossCase = authorize(
      familyInput({ case: { caseId: OTHER_CASE } })
    );
    expect(crossCase).toEqual({ decision: 'DENY', reason: 'NOT_FAMILY_MEMBER' });
  });

  it('requires manager and membership facts for the exact target Family', () => {
    expect(authorize(familyInput({ facts: householdFacts({ familyId: OTHER_FAMILY }) }))).toEqual({
      decision: 'DENY', reason: 'NOT_FAMILY_MEMBER',
    });
  });

  it('denies family mutations without the exact referral id', () => {
    const accept = authorize(familyInput({ action: 'REFERRAL_ACCEPT' }));
    expect(accept).toEqual({ decision: 'DENY', reason: 'REFERRAL_CONTEXT_REQUIRED' });
    const readWithId = authorize(
      familyInput({
        action: 'REFERRAL_READ',
        resource: { type: 'REFERRAL', familyId: FAMILY, caseId: CASE, referralId: REFERRAL },
      })
    );
    expect(readWithId).toEqual({ decision: 'DENY', reason: 'UNSUPPORTED_DIMENSION' });
  });

  it('allows verified Staff EXCEPTION_SUPPORT without household membership', () => {
    for (const action of [
      'REFERRAL_RECORD_CONTACTED',
      'REFERRAL_RECORD_CONNECTED',
      'REFERRAL_MARK_UNREACHABLE',
    ] as const) {
      const decision = authorize(staffInput({ action }));
      expect(decision.decision, action).toBe('ALLOW');
      if (decision.decision === 'ALLOW') {
        expect(decision.basis.authority).toBe('EXCEPTION_SUPPORT');
        expect(decision.basis.membership).toBe(false);
      }
    }
  });

  it('allows assigned Staff reads only on the exact Case with a read-only selector', () => {
    const resource = { type: 'REFERRAL', familyId: FAMILY, caseId: CASE } as const;
    const read = (over: Partial<AuthInput> = {}) =>
      authorize(staffInput({ action: 'REFERRAL_STAFF_READ', resource, ...over }));

    expect(read()).toMatchObject({ decision: 'ALLOW', basis: { membership: false, authority: 'EXCEPTION_SUPPORT' } });
    for (const over of [
      { family: { familyId: FAMILY } },
      { resource: { ...resource, referralId: REFERRAL } },
      { resource: { ...resource, familyId: OTHER_FAMILY } },
      { resource: { ...resource, caseId: OTHER_CASE } },
      { purpose: 'FAMILY_MANAGEMENT' },
      { facts: householdFacts({ referralExceptionSupport: { ...staffFact, capability: 'SAFETY_RESOLVE' } as never }) },
      { action: 'REFERRAL_RECORD_CONTACTED' },
    ] satisfies Partial<AuthInput>[]) {
      expect(read(over)).toMatchObject({ decision: 'DENY' });
    }
  });

  it('denies Staff actions without a verified exact-Case fact', () => {
    for (const facts of [
      householdFacts({ membership: false }),
      householdFacts({ membership: false, referralExceptionSupport: { ...staffFact, verified: false } }),
      householdFacts({ membership: false, referralExceptionSupport: { ...staffFact, caseId: OTHER_CASE } }),
      householdFacts({ membership: false, referralExceptionSupport: { ...staffFact, familyId: OTHER_FAMILY } }),
      householdFacts({ membership: false, referralExceptionSupport: { ...staffFact, accountId: MANAGER } }),
      householdFacts({ membership: false, referralExceptionSupport: { ...staffFact, personId: ACTOR } }),
      householdFacts({ membership: false, referralExceptionSupport: { ...staffFact, capability: 'SAFETY_RESOLVE' } as never }),
    ]) {
      expect(authorize(staffInput({ facts }))).toEqual({
        decision: 'DENY',
        reason: 'NOT_EXCEPTION_SUPPORT',
      });
    }
  });

  it('never composes Staff purpose with a household family context', () => {
    expect(
      authorize(staffInput({ family: { familyId: FAMILY } }))
    ).toEqual({ decision: 'DENY', reason: 'UNSUPPORTED_DIMENSION' });
  });

  it('keeps the two purpose families separate', () => {
    expect(
      authorize(familyInput({ purpose: 'REFERRAL_EXCEPTION_SUPPORT' }))
    ).toEqual({ decision: 'DENY', reason: 'UNSUPPORTED_PURPOSE' });
    expect(authorize(staffInput({ purpose: 'FAMILY_MANAGEMENT' }))).toEqual({
      decision: 'DENY',
      reason: 'UNSUPPORTED_PURPOSE',
    });
    expect(authorize(staffInput({ purpose: 'SAFETY_RESOLUTION' }))).toEqual({
      decision: 'DENY',
      reason: 'UNSUPPORTED_PURPOSE',
    });
  });

  it('does not let a Staff fact authorize a family action', () => {
    const decision = authorize(
      familyInput({
        action: 'REFERRAL_DECLINE',
        actor: { accountId: ACTOR, personId: ACTOR },
        resource: { type: 'REFERRAL', familyId: FAMILY, caseId: CASE, referralId: REFERRAL },
        facts: householdFacts({ referralExceptionSupport: staffFact }),
      })
    );
    expect(decision).toEqual({ decision: 'DENY', reason: 'NOT_FAMILY_MANAGER' });
  });
});
