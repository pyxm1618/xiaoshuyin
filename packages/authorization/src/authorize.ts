/**
 * Unified authorize() — pure, fail-closed decision function.
 *
 * Frozen contracts:
 *   - `Docs/V1技术设计.md` §9 (single authorization entry, "ID present ≠ access")
 *   - `specs/001-family-identity-core/contracts/authorization-and-rls.md` §2
 *   - `specs/001-family-identity-core/plan.md` D-2 / D-5.2
 *   - `specs/002-case-core/plan.md` D-6 (Case increment only)
 *
 * Two independent dimensions (FR-006):
 *   - Family membership  → `family_members(family_id, person_id)`
 *   - Guardian relationship → `person_compliance_profiles.guardian_person_id`
 * They are never merged and never inferred from one another.
 *
 * The function is pure: it receives already-verified facts that the caller
 * MUST read from the database inside the request transaction. Missing facts
 * are treated as "false" (deny), never as "assumed true". `basis.manager` is
 * computed here (`familyCreatedByPersonId === actor.personId`); downstream
 * code MUST NOT recompute it.
 */

export type Action =
  | 'IDENTITY_SELF_READ' | 'FAMILY_CREATE' | 'FAMILY_READ'
  | 'MEMBER_CREATE' | 'MEMBER_UPDATE'
  | 'GUARDIAN_CONSENT_REQUEST' | 'GUARDIAN_CONSENT_GRANT' | 'GUARDIAN_CONSENT_REVOKE'
  | 'MINOR_PROCESSING'
  | 'CASE_CREATE' | 'CASE_LIST' | 'CASE_READ' | 'CASE_SWITCH_PRIMARY' | 'CASE_CLOSE' | 'CASE_CREATE_RECURRENCE'
  // Slice 8 Problem Formulation Core.
  | 'CASE_START_ASSESSMENT'
  | 'CASE_PRESENT_PROBLEM_FORMULATION'
  | 'CASE_CONFIRM_PROBLEM_FORMULATION'
  | 'CASE_DISPUTE_PROBLEM_FORMULATION'
  | 'CASE_CORRECT_PROBLEM_FORMULATION'
  | 'CASE_REASSESS_FROM_FORMULATION'
  | 'CASE_SAVE_GOAL' | 'CASE_CONFIRM_GOAL'
  | 'CASE_SELECT_INTERVENTION' | 'CASE_PROPOSE_PLAN' | 'CASE_CONFIRM_PLAN'
  | 'CASE_RECORD_EXECUTION' | 'CASE_RECORD_REVIEW_PROTECTION_OBSERVATION' | 'CASE_OPEN_REVIEW' | 'CASE_COMPLETE_REVIEW' | 'CASE_ENTER_MAINTENANCE' | 'CASE_PAUSE_PLAN' | 'CASE_RESUME_PLAN'
  | 'CASE_WAIT_FOR_INFORMATION' | 'CASE_REPORT_WAIT_OBSERVATION' | 'CASE_RESUME_AFTER_INFORMATION'
  // Slice 9 Safety control foundation. Internal domain commands only: neither
  // action has a public route.
  | 'CASE_ENTER_SAFETY_HOLD' | 'CASE_RESOLVE_RISK'
  // Slice 12 Digital Use Assessment Scene. These reuse FAMILY_MANAGEMENT and
  // never promote participant presence into Assessment authority.
  | 'CASE_READ_ASSESSMENT_SCENE' | 'CASE_RESPOND_ASSESSMENT_SCENE'
  // Slice 17 bounded family consumption. This never grants Knowledge admin.
  | 'CASE_READ_PROFESSIONAL_KNOWLEDGE'
  // Narrow Authorization-owner seam for Slice 14. This action authorizes only
  // the authenticated child Contract party to attempt confirmation of one
  // exact phone-use Contract version; Contract lifecycle remains domain-owned.
  | 'PHONE_USE_CONTRACT_CONFIRM_SELF'
  // Slice 4 Case Participant Core.
  | 'PARTICIPATION_INVITE_CREATE'
  | 'PARTICIPATION_READ_SELF' | 'PARTICIPATION_ACCEPT_SELF'
  | 'PARTICIPATION_DECLINE_SELF' | 'PARTICIPATION_WITHDRAW_SELF'
  | 'PARTICIPATION_READ_MANAGER' | 'PARTICIPATION_RESPOND_SELF'
  // Slice 006 identity binding (plan D-12). Registered closed set; every entry
  // is fail-closed when its actor / facts / resource do not match.
  | 'IDENTITY_BINDING_BOOTSTRAP'
  | 'IDENTITY_BINDING_CANDIDATE_DECIDE'
  | 'IDENTITY_BINDING_STATUS_SELF'
  | 'IDENTITY_BINDING_SESSION_EXCHANGE'
  | 'IDENTITY_BINDING_CONFIRMER_LIST'
  | 'IDENTITY_BINDING_SECOND_PARTY_DECIDE'
  // Slice 35 Referral. Family four reuse FAMILY_MANAGEMENT; the three Staff
  // actions never derive authority from household membership.
  | 'REFERRAL_READ' | 'REFERRAL_CREATE'
  | 'REFERRAL_ACCEPT' | 'REFERRAL_DECLINE'
  | 'REFERRAL_STAFF_READ'
  | 'REFERRAL_RECORD_CONTACTED' | 'REFERRAL_RECORD_CONNECTED'
  | 'REFERRAL_MARK_UNREACHABLE'
  | 'DATA_REQUEST_READ_SELF' | 'DATA_REQUEST_CREATE_SELF' | 'DATA_REQUEST_SELECT_OWN_A2001_SOURCE'
  | 'DATA_REQUEST_EXPORT_CREATE_SELF' | 'DATA_REQUEST_EXPORT_DOWNLOAD_SELF'
  | 'DATA_REQUEST_STAFF_LIST' | 'DATA_REQUEST_STAFF_CLAIM' | 'DATA_REQUEST_STAFF_VERIFY_SCOPE';

export type Purpose =
  | 'SELF_IDENTITY' | 'FAMILY_MANAGEMENT' | 'GUARDIAN_CONSENT'
  | 'PARTICIPATION' | 'IDENTITY_BINDING' | 'SAFETY_RESOLUTION'
  // Existing Digital Use stream identity; deliberately distinct from
  // PARTICIPATION, FAMILY_MANAGEMENT and GUARDIAN_CONSENT.
  | 'PHONE_USE_CONTRACT'
  | 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION'
  // Slice 35 technical selector for the narrow Staff Referral scope. It is not
  // a business Consent purpose and never composes with household context.
  | 'REFERRAL_EXCEPTION_SUPPORT'
  | 'DATA_RIGHTS_SELF_EXPORT' | 'DATA_RIGHTS_SELF_READ' | 'DATA_RIGHTS_SELF_SUBMIT' | 'DATA_RIGHTS_SELF_SOURCE_CHOICE' | 'DATA_RIGHTS_STAFF_REVIEW';

/**
 * Structured resource contract (authorization-and-rls.md §2.1).
 * Every identifier below arrives from the request and is therefore an
 * unverified parameter until the facts/decision prove otherwise.
 */
export type Resource =
  | { type: 'SELF'; personId: string }
  | { type: 'FAMILY'; familyId: string }
  | { type: 'MEMBER'; familyId: string; personId: string }
  | { type: 'CONSENT'; familyId: string; consentId?: string }
  | { type: 'CASE'; familyId: string; caseId: string }
  | { type: 'PARTICIPATION'; participationId: string }
  | {
      type: 'PHONE_USE_CONTRACT_VERSION';
      familyId: string;
      caseId: string;
      contractVersionId: string;
      partyPersonId: string;
      partyRole: 'CHILD';
    }
  | { type: 'BINDING'; attemptId: string | null; personId: string | null }
  | {
      type: 'REFERRAL';
      familyId: string;
      caseId: string;
      referralId?: string;
    };

export type AgeBandValue = 'ADULT' | 'MINOR_14_17' | 'UNDER_14' | 'UNKNOWN';

export type DenyReason =
  | 'NO_ACTOR' | 'UNSUPPORTED_DIMENSION' | 'UNSUPPORTED_ACTION' | 'UNSUPPORTED_PURPOSE'
  | 'FAMILY_CONTEXT_REQUIRED' | 'NOT_FAMILY_MEMBER' | 'NOT_FAMILY_MANAGER'
  | 'NOT_GUARDIAN' | 'AGE_BAND_UNKNOWN' | 'CASE_CONTEXT_REQUIRED'
  | 'PARTICIPATION_CONTEXT_REQUIRED' | 'NOT_PARTICIPANT' | 'AUTHORIZATION_ERROR'
  // Narrow phone-use Contract confirmation denials.
  | 'CONTRACT_CONFIRMATION_CONTEXT_INVALID' | 'NOT_CONTRACT_PARTY'
  | 'PARTICIPATION_NOT_ACTIVE'
  // Slice 9: no separately verified Safety-resolution capability.
  | 'NOT_SAFETY_RESOLVER'
  // Slice 006 binding-specific denials.
  | 'BINDING_CONTEXT_INVALID' | 'NOT_BINDING_AUTHORIZED_CONFIRMER'
  | 'BINDING_AGE_UNSUPPORTED' | 'BINDING_TARGET_INVALID'
  // Slice 35: no verified EXCEPTION_SUPPORT Staff fact for the exact Case.
  | 'NOT_EXCEPTION_SUPPORT' | 'REFERRAL_CONTEXT_REQUIRED';

export type Decision =
  | {
      decision: 'ALLOW';
      basis: {
        membership: boolean;
        manager: boolean;
        purpose: Purpose;
        authority?:
          | 'GUARDIAN'
          | 'FAMILY_MANAGER'
          | 'SAFETY_RESOLVER'
          | 'EXCEPTION_SUPPORT'
          | null;
      };
    }
  | { decision: 'DENY'; reason: DenyReason };

/**
 * Facts that MUST be read from the database by the caller before deciding.
 * They are the verified inputs of the pure function — never caller opinions.
 */
export interface SafetyResolutionFact {
  verified: boolean;
  authorityRef: string;
  capability: 'SAFETY_RESOLVE';
  capabilityGrantId: string;
  assignmentId: string;
  familyId: string;
  caseId: string;
  accountId: string;
  personId: string;
}

/**
 * Slice 35: separately verified Staff EXCEPTION_SUPPORT fact for one exact
 * Case. Household membership, manager status, participation and every other
 * grant never produce it.
 */
export interface ExceptionSupportFact {
  verified: boolean;
  authorityRef: string;
  capability: 'EXCEPTION_SUPPORT';
  assignmentId: string;
  familyId: string;
  caseId: string;
  accountId: string;
  personId: string;
}

export interface AuthorizeFacts {
  /** `family_members(familyId, actor.personId)` exists. */
  membership: boolean;
  // ── Slice 006 binding facts (all optional; absent = deny) ──
  targetPersonId?: string | null;
  targetFamilyId?: string | null;
  targetAgeBand?: AgeBandValue | null;
  /** Current guardian relationship of the target Person. */
  bindingGuardianPersonId?: string | null;
  /** Target family's `created_by_person_id`. */
  bindingFamilyCreatedByPersonId?: string | null;
  /** Real `families.created_by_person_id` for the target family. */
  familyCreatedByPersonId: string | null;
  /** Real `person_compliance_profiles.age_band` of the actor; null = no profile. */
  actorAgeBand: AgeBandValue | null;
  /** Real guardian identity of the consent / consent request being acted on. */
  guardianPersonId: string | null;
  /** Real membership of the targeted person in the target family. */
  targetIsFamilyMember: boolean;
  /**
   * Slice 9: separately verified Safety-resolution capability fact.
   *
   * Absent / `null` / `verified: false` means NO capability. Family manager,
   * guardian, participant and ordinary Account privileges NEVER produce this
   * fact; a dedicated fact source must supply it.
   */
  safetyResolution?: SafetyResolutionFact | null;
  /**
   * Slice 35 Staff Referral fact. Absent / null / verified:false = no Staff
   * Referral authority. Staff actions additionally require the dedicated
   * REFERRAL_EXCEPTION_SUPPORT purpose and a null household family context.
   */
  referralExceptionSupport?: ExceptionSupportFact | null;
  /**
   * Narrow Slice 14 owner-remediation facts. Every value is read by the future
   * caller from authoritative rows inside its transaction. This object is not
   * Contract lifecycle state and authorize() never queries the database.
   *
   * The duplicate scope fields are intentional: request/resource dimensions
   * are untrusted and must match independently-read Contract/participation
   * facts before self-confirmation can be attempted.
   */
  phoneUseContractConfirmation?: {
    contractVersionId: string;
    contractFamilyId: string;
    contractCaseId: string;
    contractPartyPersonId: string;
    contractPartyRole: 'CHILD';
    participationId: string;
    participationFamilyId: string;
    participationCaseId: string;
    participationPersonId: string;
    participationState: 'PENDING' | 'ACTIVE' | 'DECLINED' | 'EXPIRED' | 'WITHDRAWN';
  } | null;
  /**
   * Real `families.id` the facts were read from. Internal (not a frozen
   * contract) and used to prove that `FAMILY_CREATE` is deciding on the row
   * that was actually persisted in this transaction.
   */
  familyId?: string | null;
  staffDataRights?: {
    accountId: string; personId: string; caseId: string; familyId: string;
    assignmentId: string; parentGrantId: string;
  };
}

/**
 * Actor is a closed union in the Plan (ACCOUNT / BINDING_CONTEXT /
 * WECHAT_CANDIDATE). It is represented additively here so every Slice 1 caller
 * keeps passing `{ accountId, personId }` unchanged; `kind` defaults to
 * `ACCOUNT` when omitted.
 */
export interface AuthActor {
  kind?: 'ACCOUNT' | 'BINDING_CONTEXT' | 'WECHAT_CANDIDATE';
  accountId?: string;
  personId?: string;
  contextId?: string;
  candidateIdentityDigest?: string;
}

export interface AuthInput {
  actor: AuthActor;
  product: 'V1';
  family: { familyId: string } | null;
  case: { caseId: string } | null;
  /**
   * Slice 4 target context. Existing callers may provide only person/state.
   * The Contract-confirmation seam additionally requires the exact
   * participation id + Family + Case so it cannot promote ordinary participant
   * presence into Contract mutation authority.
   */
  participation?: {
    participationId?: string;
    familyId?: string;
    caseId?: string;
    personId: string;
    state: 'PENDING' | 'ACTIVE' | 'DECLINED' | 'EXPIRED' | 'WITHDRAWN';
  } | null;
  resource: Resource;
  action: Action;
  purpose: Purpose;
  /** Required for every family-scoped action. Absent facts deny (fail-closed). */
  facts?: AuthorizeFacts;
}

const REGISTERED_ACTIONS: Action[] = [
  'IDENTITY_SELF_READ', 'FAMILY_CREATE', 'FAMILY_READ',
  'DATA_REQUEST_EXPORT_CREATE_SELF', 'DATA_REQUEST_EXPORT_DOWNLOAD_SELF',
  'DATA_REQUEST_READ_SELF', 'DATA_REQUEST_CREATE_SELF', 'DATA_REQUEST_SELECT_OWN_A2001_SOURCE', 'DATA_REQUEST_STAFF_LIST', 'DATA_REQUEST_STAFF_CLAIM', 'DATA_REQUEST_STAFF_VERIFY_SCOPE',
  'MEMBER_CREATE', 'MEMBER_UPDATE',
  'GUARDIAN_CONSENT_REQUEST', 'GUARDIAN_CONSENT_GRANT', 'GUARDIAN_CONSENT_REVOKE',
  'MINOR_PROCESSING',
  'CASE_CREATE', 'CASE_LIST', 'CASE_READ', 'CASE_SWITCH_PRIMARY', 'CASE_CLOSE', 'CASE_CREATE_RECURRENCE',
  'CASE_START_ASSESSMENT', 'CASE_PRESENT_PROBLEM_FORMULATION',
  'CASE_CONFIRM_PROBLEM_FORMULATION', 'CASE_DISPUTE_PROBLEM_FORMULATION',
  'CASE_CORRECT_PROBLEM_FORMULATION', 'CASE_REASSESS_FROM_FORMULATION',
  'CASE_SAVE_GOAL', 'CASE_CONFIRM_GOAL',
  'CASE_SELECT_INTERVENTION', 'CASE_PROPOSE_PLAN', 'CASE_CONFIRM_PLAN',
  'CASE_RECORD_EXECUTION', 'CASE_RECORD_REVIEW_PROTECTION_OBSERVATION', 'CASE_OPEN_REVIEW', 'CASE_COMPLETE_REVIEW', 'CASE_ENTER_MAINTENANCE', 'CASE_PAUSE_PLAN', 'CASE_RESUME_PLAN',
  'CASE_WAIT_FOR_INFORMATION', 'CASE_REPORT_WAIT_OBSERVATION', 'CASE_RESUME_AFTER_INFORMATION',
  'CASE_ENTER_SAFETY_HOLD', 'CASE_RESOLVE_RISK',
  'CASE_READ_ASSESSMENT_SCENE', 'CASE_RESPOND_ASSESSMENT_SCENE',
  'CASE_READ_PROFESSIONAL_KNOWLEDGE',
  'PHONE_USE_CONTRACT_CONFIRM_SELF',
  'PARTICIPATION_INVITE_CREATE', 'PARTICIPATION_READ_SELF',
  'PARTICIPATION_ACCEPT_SELF', 'PARTICIPATION_DECLINE_SELF',
  'PARTICIPATION_WITHDRAW_SELF', 'PARTICIPATION_READ_MANAGER',
  'PARTICIPATION_RESPOND_SELF',
  'IDENTITY_BINDING_BOOTSTRAP', 'IDENTITY_BINDING_CANDIDATE_DECIDE',
  'IDENTITY_BINDING_STATUS_SELF', 'IDENTITY_BINDING_SESSION_EXCHANGE',
  'IDENTITY_BINDING_CONFIRMER_LIST', 'IDENTITY_BINDING_SECOND_PARTY_DECIDE',
  'REFERRAL_READ', 'REFERRAL_CREATE', 'REFERRAL_ACCEPT', 'REFERRAL_DECLINE',
  'REFERRAL_STAFF_READ', 'REFERRAL_RECORD_CONTACTED', 'REFERRAL_RECORD_CONNECTED',
  'REFERRAL_MARK_UNREACHABLE',
];

const REGISTERED_PURPOSES: Purpose[] = [
  'DATA_RIGHTS_SELF_EXPORT', 'DATA_RIGHTS_SELF_READ', 'DATA_RIGHTS_SELF_SUBMIT', 'DATA_RIGHTS_SELF_SOURCE_CHOICE', 'DATA_RIGHTS_STAFF_REVIEW',
  'SELF_IDENTITY', 'FAMILY_MANAGEMENT', 'GUARDIAN_CONSENT', 'PARTICIPATION', 'IDENTITY_BINDING',
  'PHONE_USE_CONTRACT', 'SAFETY_RESOLUTION',
  'PROFESSIONAL_KNOWLEDGE_CONSUMPTION',
  'REFERRAL_EXCEPTION_SUPPORT',
];

const BINDING_ACTIONS: Action[] = [
  'IDENTITY_BINDING_BOOTSTRAP', 'IDENTITY_BINDING_CANDIDATE_DECIDE',
  'IDENTITY_BINDING_STATUS_SELF', 'IDENTITY_BINDING_SESSION_EXCHANGE',
  'IDENTITY_BINDING_CONFIRMER_LIST', 'IDENTITY_BINDING_SECOND_PARTY_DECIDE',
];

/** Actions that only make sense inside a resolved Family scope. */
const FAMILY_ACTIONS: Action[] = [
  'FAMILY_READ', 'MEMBER_CREATE', 'MEMBER_UPDATE',
  'GUARDIAN_CONSENT_REQUEST', 'GUARDIAN_CONSENT_GRANT', 'GUARDIAN_CONSENT_REVOKE',
];

/** Actions that additionally require `families.created_by_person_id === actor`. */
const MANAGER_ACTIONS: Action[] = [
  'MEMBER_CREATE', 'MEMBER_UPDATE', 'GUARDIAN_CONSENT_REQUEST',
];

/** Case actions (Slice 2 increment, plan D-6.2). */
const CASE_ACTIONS: Action[] = [
  'CASE_CREATE', 'CASE_LIST', 'CASE_READ', 'CASE_SWITCH_PRIMARY', 'CASE_CLOSE', 'CASE_CREATE_RECURRENCE',
  'CASE_START_ASSESSMENT', 'CASE_PRESENT_PROBLEM_FORMULATION',
  'CASE_CONFIRM_PROBLEM_FORMULATION', 'CASE_DISPUTE_PROBLEM_FORMULATION',
  'CASE_CORRECT_PROBLEM_FORMULATION', 'CASE_REASSESS_FROM_FORMULATION',
  'CASE_SAVE_GOAL', 'CASE_CONFIRM_GOAL',
  'CASE_SELECT_INTERVENTION', 'CASE_PROPOSE_PLAN', 'CASE_CONFIRM_PLAN',
  'CASE_RECORD_EXECUTION', 'CASE_RECORD_REVIEW_PROTECTION_OBSERVATION', 'CASE_OPEN_REVIEW', 'CASE_COMPLETE_REVIEW', 'CASE_ENTER_MAINTENANCE', 'CASE_PAUSE_PLAN', 'CASE_RESUME_PLAN',
  'CASE_WAIT_FOR_INFORMATION', 'CASE_REPORT_WAIT_OBSERVATION', 'CASE_RESUME_AFTER_INFORMATION',
  'CASE_ENTER_SAFETY_HOLD', 'CASE_RESOLVE_RISK',
  'CASE_READ_ASSESSMENT_SCENE', 'CASE_RESPOND_ASSESSMENT_SCENE',
  'CASE_READ_PROFESSIONAL_KNOWLEDGE',
];

const PHONE_USE_CONTRACT_ACTIONS: Action[] = [
  'PHONE_USE_CONTRACT_CONFIRM_SELF',
];

const PARTICIPATION_ACTIONS: Action[] = [
  'PARTICIPATION_INVITE_CREATE',
  'PARTICIPATION_READ_SELF',
  'PARTICIPATION_ACCEPT_SELF',
  'PARTICIPATION_DECLINE_SELF',
  'PARTICIPATION_WITHDRAW_SELF',
  'PARTICIPATION_READ_MANAGER',
  'PARTICIPATION_RESPOND_SELF',
];

const REFERRAL_FAMILY_ACTIONS: Action[] = [
  'REFERRAL_READ',
  'REFERRAL_CREATE',
  'REFERRAL_ACCEPT',
  'REFERRAL_DECLINE',
];

const REFERRAL_STAFF_ACTIONS: Action[] = [
  'REFERRAL_STAFF_READ',
  'REFERRAL_RECORD_CONTACTED',
  'REFERRAL_RECORD_CONNECTED',
  'REFERRAL_MARK_UNREACHABLE',
];

const REFERRAL_ACTIONS: Action[] = [
  ...REFERRAL_FAMILY_ACTIONS,
  ...REFERRAL_STAFF_ACTIONS,
];

const EMPTY_FACTS: AuthorizeFacts = {
  membership: false,
  familyCreatedByPersonId: null,
  actorAgeBand: null,
  guardianPersonId: null,
  targetIsFamilyMember: false,
  familyId: null,
};

export interface FamilyInfo {
  id: string;
  createdByPersonId: string;
}

/** Pure management predicate (plan.md D-2) — never reads family_members. */
export function isFamilyManager(family: FamilyInfo, actorPersonId: string): boolean {
  return family.createdByPersonId === actorPersonId;
}

function allow(
  manager: boolean,
  purpose: Purpose,
  membership = true,
  authority?:
    | 'GUARDIAN'
    | 'FAMILY_MANAGER'
    | 'SAFETY_RESOLVER'
    | 'EXCEPTION_SUPPORT'
    | null
): Decision {
  return {
    decision: 'ALLOW',
    basis: { membership, manager, purpose, ...(authority !== undefined ? { authority } : {}) },
  };
}

function deny(reason: DenyReason): Decision {
  return { decision: 'DENY', reason };
}

/**
 * Resource identifiers are request-supplied and therefore untrusted: a
 * mismatch against the resolved family scope is a denial, not a new context.
 */
function familyResourceMatches(
  input: AuthInput,
  target: 'FAMILY' | 'MEMBER' | 'CONSENT'
): boolean {
  if (input.family === null) return false;
  if (input.resource.type !== target) return false;
  return input.resource.familyId === input.family.familyId;
}

/**
 * Binding actions are a separate Gate (plan D-12). They never use Family
 * membership as authority; candidate actions are context-scoped, confirmer
 * actions use the frozen age matrix and the target Family's creator / current
 * guardian. Missing facts deny.
 */
function decideBindingAction(input: AuthInput, facts: AuthorizeFacts): Decision {
  if (input.purpose !== 'IDENTITY_BINDING') return deny('UNSUPPORTED_PURPOSE');
  if (input.resource.type !== 'BINDING') return deny('BINDING_TARGET_INVALID');

  const actor = input.actor;
  const kind = actor.kind ?? 'ACCOUNT';

  switch (input.action) {
    case 'IDENTITY_BINDING_BOOTSTRAP': {
      if (kind !== 'WECHAT_CANDIDATE' || !actor.candidateIdentityDigest) {
        return deny('NO_ACTOR');
      }
      return allow(false, input.purpose, false, null);
    }

    case 'IDENTITY_BINDING_CANDIDATE_DECIDE':
    case 'IDENTITY_BINDING_STATUS_SELF':
    case 'IDENTITY_BINDING_SESSION_EXCHANGE': {
      if (kind !== 'BINDING_CONTEXT' || !actor.contextId) {
        return deny('BINDING_CONTEXT_INVALID');
      }
      if (!actor.candidateIdentityDigest) return deny('BINDING_CONTEXT_INVALID');
      return allow(false, input.purpose, false, null);
    }

    case 'IDENTITY_BINDING_CONFIRMER_LIST':
    case 'IDENTITY_BINDING_SECOND_PARTY_DECIDE': {
      if (kind !== 'ACCOUNT' || !actor.accountId || !actor.personId) {
        return deny('NO_ACTOR');
      }
      if (
        !facts.targetPersonId ||
        !facts.targetFamilyId ||
        !facts.targetAgeBand ||
        !facts.bindingFamilyCreatedByPersonId ||
        !facts.targetIsFamilyMember
      ) {
        return deny('BINDING_TARGET_INVALID');
      }
      if (
        input.action === 'IDENTITY_BINDING_SECOND_PARTY_DECIDE' &&
        (!input.resource.attemptId || !input.resource.personId)
      ) {
        return deny('BINDING_TARGET_INVALID');
      }
      if (input.resource.personId && input.resource.personId !== facts.targetPersonId) {
        return deny('BINDING_TARGET_INVALID');
      }

      const ageBand = facts.targetAgeBand;
      if (ageBand === 'ADULT' || ageBand === 'UNKNOWN') {
        return deny('BINDING_AGE_UNSUPPORTED');
      }

      if (ageBand === 'UNDER_14') {
        if (!facts.bindingGuardianPersonId) return deny('BINDING_TARGET_INVALID');
        if (actor.personId !== facts.bindingGuardianPersonId) {
          return deny('NOT_BINDING_AUTHORIZED_CONFIRMER');
        }
        return allow(false, input.purpose, false, 'GUARDIAN');
      }

      // MINOR_14_17
      if (facts.bindingGuardianPersonId) {
        if (actor.personId !== facts.bindingGuardianPersonId) {
          return deny('NOT_BINDING_AUTHORIZED_CONFIRMER');
        }
        return allow(false, input.purpose, false, 'GUARDIAN');
      }
      if (actor.personId !== facts.bindingFamilyCreatedByPersonId) {
        return deny('NOT_BINDING_AUTHORIZED_CONFIRMER');
      }
      return allow(false, input.purpose, false, 'FAMILY_MANAGER');
    }

    default:
      return deny('UNSUPPORTED_ACTION');
  }
}

/**
 * Case actions reuse FAMILY_MANAGEMENT and the verified manager fact; there is
 * no separate Case role. Collection actions carry no case dimension while the
 * detail action requires one and its resource id must match (id present ≠
 * access).
 */
function decideCaseAction(
  input: AuthInput,
  facts: AuthorizeFacts,
  actorPersonId: string
): Decision {
  // a. Family context is mandatory for every Case action.
  if (input.family === null) return deny('FAMILY_CONTEXT_REQUIRED');

  // Finding #14: CASE_ENTER_SAFETY_HOLD is a deterministic system transition authority,
  // NOT a user-initiated household business action. Direct business authorization is denied.
  if (input.action === 'CASE_ENTER_SAFETY_HOLD') {
    return deny('UNSUPPORTED_ACTION');
  }

  // AUTH-007: ResolveRisk is a Staff authority decision, not a household
  // management decision. It stays inside the one authorize() seam but never
  // derives authority from Family membership, manager or guardian roles.
  if (input.action === 'CASE_RESOLVE_RISK') {
    if (input.case === null) return deny('CASE_CONTEXT_REQUIRED');
    if (input.resource.type !== 'CASE') return deny('NOT_SAFETY_RESOLVER');

    const capability = facts.safetyResolution ?? null;
    const actorKind = input.actor.kind ?? 'ACCOUNT';
    if (actorKind !== 'ACCOUNT') return deny('NO_ACTOR');

    if (
      input.purpose !== 'SAFETY_RESOLUTION' ||
      capability === null ||
      capability.verified !== true ||
      capability.capability !== 'SAFETY_RESOLVE' ||
      typeof capability.authorityRef !== 'string' ||
      capability.authorityRef.trim() === '' ||
      typeof capability.capabilityGrantId !== 'string' ||
      capability.capabilityGrantId.trim() === '' ||
      typeof capability.assignmentId !== 'string' ||
      capability.assignmentId.trim() === '' ||
      capability.familyId !== input.family.familyId ||
      capability.caseId !== input.case.caseId ||
      capability.accountId !== input.actor.accountId ||
      capability.personId !== actorPersonId ||
      input.resource.familyId !== input.family.familyId ||
      input.resource.caseId !== input.case.caseId
    ) {
      return deny('NOT_SAFETY_RESOLVER');
    }

    return allow(false, input.purpose, false, 'SAFETY_RESOLVER');
  }

  // Slice 17 family consumption is a separate bounded purpose. It reuses the
  // same verified Family/Case facts but cannot authorize Knowledge admin.
  if (input.action === 'CASE_READ_PROFESSIONAL_KNOWLEDGE') {
    if (input.purpose !== 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION') {
      return deny('UNSUPPORTED_PURPOSE');
    }
    if (!facts.membership) return deny('NOT_FAMILY_MEMBER');
    const manager = facts.familyCreatedByPersonId === actorPersonId;
    if (!manager) return deny('NOT_FAMILY_MANAGER');
    if (input.case === null) return deny('CASE_CONTEXT_REQUIRED');
    if (input.resource.type !== 'CASE') return deny('NOT_FAMILY_MEMBER');
    if (
      input.resource.familyId !== input.family.familyId ||
      input.resource.caseId !== input.case.caseId
    ) {
      return deny('NOT_FAMILY_MEMBER');
    }
    return allow(true, input.purpose);
  }

  // b. Ordinary Case management reuses FAMILY_MANAGEMENT; no Staff fact can
  // promote an actor into these household actions.
  if (input.purpose !== 'FAMILY_MANAGEMENT') return deny('UNSUPPORTED_PURPOSE');

  // c. Membership is a verified fact; RLS visibility is not authorization.
  if (!facts.membership) return deny('NOT_FAMILY_MEMBER');

  // d. Management subject = the Person who created the target Family.
  const manager = facts.familyCreatedByPersonId === actorPersonId;
  if (!manager) return deny('NOT_FAMILY_MANAGER');

  // e. Collection-level actions carry no case dimension.
  if (input.action === 'CASE_CREATE' || input.action === 'CASE_LIST') {
    if (input.case !== null) return deny('UNSUPPORTED_DIMENSION');
    if (input.resource.type !== 'FAMILY') return deny('NOT_FAMILY_MEMBER');
    if (input.resource.familyId !== input.family.familyId) {
      return deny('NOT_FAMILY_MEMBER');
    }
    return allow(true, input.purpose);
  }

  // f. Detail action requires a case dimension.
  if (input.case === null) return deny('CASE_CONTEXT_REQUIRED');
  if (input.resource.type !== 'CASE') return deny('NOT_FAMILY_MEMBER');
  if (input.resource.familyId !== input.family.familyId) {
    return deny('NOT_FAMILY_MEMBER');
  }
  if (input.resource.caseId !== input.case.caseId) return deny('NOT_FAMILY_MEMBER');

  // Caregiver Plan commands require a verified adult management subject.
  // Goal, release eligibility, Safety and lifecycle remain command-owned.
  if (input.action === 'CASE_SELECT_INTERVENTION' ||
      input.action === 'CASE_PROPOSE_PLAN' ||
      input.action === 'CASE_CONFIRM_PLAN' ||
      input.action === 'CASE_RECORD_EXECUTION' || input.action === 'CASE_RECORD_REVIEW_PROTECTION_OBSERVATION' || input.action === 'CASE_OPEN_REVIEW' ||
      input.action === 'CASE_COMPLETE_REVIEW' || input.action === 'CASE_ENTER_MAINTENANCE' || input.action === 'CASE_PAUSE_PLAN' || input.action === 'CASE_RESUME_PLAN' ||
      input.action === 'CASE_WAIT_FOR_INFORMATION' || input.action === 'CASE_REPORT_WAIT_OBSERVATION' ||
      input.action === 'CASE_RESUME_AFTER_INFORMATION' ||
      input.action === 'CASE_CLOSE' || input.action === 'CASE_CREATE_RECURRENCE') {
    if (facts.familyId !== input.family.familyId) return deny('NOT_FAMILY_MEMBER');
    if (facts.actorAgeBand !== 'ADULT') return deny('AGE_BAND_UNKNOWN');
  }

  return allow(true, input.purpose);
}

/**
 * Narrow phone-use Contract child-confirmation authorization.
 *
 * This function decides only WHO may attempt confirmation. It deliberately
 * does not inspect Contract status/currentness/draft revision/transition
 * eligibility; those remain the future Slice 14 Contract aggregate's domain
 * invariants. All facts arrive from the caller's same transaction.
 */
function decidePhoneUseContractAction(
  input: AuthInput,
  facts: AuthorizeFacts,
  actorPersonId: string
): Decision {
  if (input.action !== 'PHONE_USE_CONTRACT_CONFIRM_SELF') {
    return deny('UNSUPPORTED_ACTION');
  }
  if (input.purpose !== 'PHONE_USE_CONTRACT') {
    return deny('UNSUPPORTED_PURPOSE');
  }
  if ((input.actor.kind ?? 'ACCOUNT') !== 'ACCOUNT') {
    return deny('NO_ACTOR');
  }
  if (input.family === null) return deny('FAMILY_CONTEXT_REQUIRED');
  if (input.case === null) return deny('CASE_CONTEXT_REQUIRED');
  if (input.resource.type !== 'PHONE_USE_CONTRACT_VERSION') {
    return deny('CONTRACT_CONFIRMATION_CONTEXT_INVALID');
  }
  if (!facts.membership) return deny('NOT_FAMILY_MEMBER');

  const participation = input.participation ?? null;
  if (participation === null) return deny('PARTICIPATION_CONTEXT_REQUIRED');
  if (participation.personId !== actorPersonId) return deny('NOT_PARTICIPANT');
  if (participation.state !== 'ACTIVE') return deny('PARTICIPATION_NOT_ACTIVE');
  if (
    !participation.participationId ||
    !participation.familyId ||
    !participation.caseId
  ) {
    return deny('CONTRACT_CONFIRMATION_CONTEXT_INVALID');
  }

  const confirmation = facts.phoneUseContractConfirmation ?? null;
  if (confirmation === null) {
    return deny('CONTRACT_CONFIRMATION_CONTEXT_INVALID');
  }

  // Only the exact CHILD party may confirm through this self action.
  if (
    input.resource.partyRole !== 'CHILD' ||
    confirmation.contractPartyRole !== 'CHILD' ||
    input.resource.partyPersonId !== actorPersonId ||
    confirmation.contractPartyPersonId !== actorPersonId
  ) {
    return deny('NOT_CONTRACT_PARTY');
  }

  // Request scope, Contract facts and participation facts must all name the
  // same Family + Case + Contract version + participation. Any mismatch fails
  // closed; no identifier supplied by the request establishes authority.
  if (
    input.resource.familyId !== input.family.familyId ||
    input.resource.caseId !== input.case.caseId ||
    confirmation.contractFamilyId !== input.family.familyId ||
    confirmation.contractCaseId !== input.case.caseId ||
    confirmation.contractVersionId !== input.resource.contractVersionId ||
    confirmation.participationId !== participation.participationId ||
    confirmation.participationFamilyId !== input.family.familyId ||
    confirmation.participationCaseId !== input.case.caseId ||
    confirmation.participationPersonId !== actorPersonId ||
    confirmation.participationState !== 'ACTIVE' ||
    participation.familyId !== input.family.familyId ||
    participation.caseId !== input.case.caseId
  ) {
    return deny('CONTRACT_CONFIRMATION_CONTEXT_INVALID');
  }

  return allow(false, input.purpose, true);
}

/**
 * Slice 4 participation authorization. This decides who may attempt an
 * operation; lifecycle state transitions stay in the participation domain.
 */
function decideParticipationAction(
  input: AuthInput,
  facts: AuthorizeFacts,
  actorPersonId: string
): Decision {
  const participation = input.participation ?? null;

  if (input.action === 'PARTICIPATION_INVITE_CREATE') {
    if (input.purpose !== 'FAMILY_MANAGEMENT') return deny('UNSUPPORTED_PURPOSE');
    if (input.family === null) return deny('FAMILY_CONTEXT_REQUIRED');
    if (input.case === null) return deny('CASE_CONTEXT_REQUIRED');
    if (input.resource.type !== 'CASE') return deny('NOT_FAMILY_MEMBER');
    if (
      input.resource.familyId !== input.family.familyId ||
      input.resource.caseId !== input.case.caseId
    ) {
      return deny('NOT_FAMILY_MEMBER');
    }
    if (!facts.membership) return deny('NOT_FAMILY_MEMBER');
    if (facts.familyCreatedByPersonId !== actorPersonId) return deny('NOT_FAMILY_MANAGER');
    return allow(true, input.purpose);
  }

  if (input.resource.type !== 'PARTICIPATION') {
    return deny('PARTICIPATION_CONTEXT_REQUIRED');
  }
  if (participation === null) return deny('PARTICIPATION_CONTEXT_REQUIRED');

  // Finding #26: Resource fact binding: resource.participationId must match verified participation fact
  if (
    participation.participationId !== undefined &&
    input.resource.participationId !== participation.participationId
  ) {
    return deny('PARTICIPATION_CONTEXT_REQUIRED');
  }

  if (input.action === 'PARTICIPATION_READ_MANAGER') {
    if (input.purpose !== 'FAMILY_MANAGEMENT') return deny('UNSUPPORTED_PURPOSE');
    if (input.family === null) return deny('FAMILY_CONTEXT_REQUIRED');
    if (!facts.membership) return deny('NOT_FAMILY_MEMBER');
    if (facts.familyCreatedByPersonId !== actorPersonId) return deny('NOT_FAMILY_MANAGER');
    // Finding #26: PARTICIPATION_READ_MANAGER requires authoritative participationId and familyId facts (fail-closed)
    if (
      !participation.participationId ||
      input.resource.participationId !== participation.participationId
    ) {
      return deny('PARTICIPATION_CONTEXT_REQUIRED');
    }
    if (
      !participation.familyId ||
      participation.familyId !== input.family.familyId
    ) {
      return deny('NOT_FAMILY_MEMBER');
    }
    // Runtime facts must be complete; a TS interface alone does not validate
    // a caller's authoritative snapshot. All existing lifecycle states remain readable.
    if (
      typeof participation.personId !== 'string' ||
      participation.personId.trim().length === 0 ||
      !['PENDING', 'ACTIVE', 'DECLINED', 'EXPIRED', 'WITHDRAWN'].includes(participation.state)
    ) {
      return deny('PARTICIPATION_CONTEXT_REQUIRED');
    }
    return allow(true, input.purpose);
  }

  if (input.action === 'PARTICIPATION_RESPOND_SELF') {
    if (input.purpose !== 'PARTICIPATION') return deny('UNSUPPORTED_PURPOSE');
    if (input.case !== null) return deny('UNSUPPORTED_DIMENSION');
    if (participation.personId !== actorPersonId) return deny('NOT_PARTICIPANT');
    if (participation.state !== 'ACTIVE') return deny('PARTICIPATION_NOT_ACTIVE');
    return allow(false, input.purpose, false);
  }

  if (input.purpose !== 'PARTICIPATION') return deny('UNSUPPORTED_PURPOSE');
  if (input.case !== null) return deny('UNSUPPORTED_DIMENSION');
  if (participation.personId !== actorPersonId) return deny('NOT_PARTICIPANT');
  return allow(false, input.purpose, false);
}

/**
 * Slice 35 Referral authorization. Family actions reuse the verified Family
 * management subject under FAMILY_MANAGEMENT; the three Staff actions require
 * the separate REFERRAL_EXCEPTION_SUPPORT purpose, a null household context and
 * an exact verified EXCEPTION_SUPPORT fact. Neither path can borrow the other.
 */
function decideReferralAction(
  input: AuthInput,
  facts: AuthorizeFacts,
  actorPersonId: string
): Decision {
  const isStaff = REFERRAL_STAFF_ACTIONS.includes(input.action);

  if (isStaff) {
    if (input.purpose !== 'REFERRAL_EXCEPTION_SUPPORT') {
      return deny('UNSUPPORTED_PURPOSE');
    }
    if ((input.actor.kind ?? 'ACCOUNT') !== 'ACCOUNT') return deny('NO_ACTOR');
    // Staff purpose never composes with a household Family context.
    if (input.family !== null) return deny('UNSUPPORTED_DIMENSION');
    if (input.case === null) return deny('CASE_CONTEXT_REQUIRED');
    if (input.resource.type !== 'REFERRAL') return deny('NOT_EXCEPTION_SUPPORT');
    if (
      !input.resource.familyId ||
      (input.action === 'REFERRAL_STAFF_READ'
        ? input.resource.referralId !== undefined
        : !input.resource.referralId) ||
      input.resource.caseId !== input.case.caseId
    ) {
      return deny('REFERRAL_CONTEXT_REQUIRED');
    }
    const capability = facts.referralExceptionSupport ?? null;
    if (
      capability === null ||
      capability.verified !== true ||
      capability.capability !== 'EXCEPTION_SUPPORT' ||
      typeof capability.authorityRef !== 'string' ||
      capability.authorityRef.trim() === '' ||
      typeof capability.assignmentId !== 'string' ||
      capability.assignmentId.trim() === '' ||
      capability.familyId !== input.resource.familyId ||
      capability.caseId !== input.case.caseId ||
      capability.accountId !== input.actor.accountId ||
      capability.personId !== actorPersonId
    ) {
      return deny('NOT_EXCEPTION_SUPPORT');
    }
    return allow(false, input.purpose, false, 'EXCEPTION_SUPPORT');
  }

  if (!REFERRAL_FAMILY_ACTIONS.includes(input.action)) {
    return deny('UNSUPPORTED_ACTION');
  }
  if (input.purpose !== 'FAMILY_MANAGEMENT') return deny('UNSUPPORTED_PURPOSE');
  if (input.family === null) return deny('FAMILY_CONTEXT_REQUIRED');
  if (input.case === null) return deny('CASE_CONTEXT_REQUIRED');
  if (input.resource.type !== 'REFERRAL') return deny('REFERRAL_CONTEXT_REQUIRED');
  if (
    input.resource.familyId !== input.family.familyId ||
    input.resource.caseId !== input.case.caseId
  ) {
    return deny('NOT_FAMILY_MEMBER');
  }
  const requiresReferralId =
    input.action === 'REFERRAL_ACCEPT' || input.action === 'REFERRAL_DECLINE';
  if (requiresReferralId) {
    if (!input.resource.referralId) return deny('REFERRAL_CONTEXT_REQUIRED');
  } else if (input.resource.referralId !== undefined) {
    return deny('UNSUPPORTED_DIMENSION');
  }
  if (!facts.membership || facts.familyId !== input.family.familyId) return deny('NOT_FAMILY_MEMBER');
  if (facts.familyCreatedByPersonId !== actorPersonId) {
    return deny('NOT_FAMILY_MANAGER');
  }
  return allow(true, input.purpose);
}

export function authorize(input: AuthInput): Decision {
  try {
    // 1. Closed registries.
    if (!REGISTERED_ACTIONS.includes(input.action)) return deny('UNSUPPORTED_ACTION');
    if (!REGISTERED_PURPOSES.includes(input.purpose)) return deny('UNSUPPORTED_PURPOSE');

    const facts = input.facts ?? EMPTY_FACTS;

    // 2. Binding actions have their own actor kinds (candidate context has no
    //    Account / Person). They are decided before the Account actor check.
    if (BINDING_ACTIONS.includes(input.action)) {
      return decideBindingAction(input, facts);
    }

    // 3. No authenticated Account actor → nothing else can be authorized.
    if (!input.actor?.accountId || !input.actor?.personId) return deny('NO_ACTOR');

    const actorPersonId = input.actor.personId;

    // Data rights use current self qualification, independent of ordinary Case progress.
    if (input.action === 'DATA_REQUEST_READ_SELF' || input.action === 'DATA_REQUEST_CREATE_SELF' ||
        input.action === 'DATA_REQUEST_SELECT_OWN_A2001_SOURCE' || input.action === 'DATA_REQUEST_EXPORT_CREATE_SELF' ||
        input.action === 'DATA_REQUEST_EXPORT_DOWNLOAD_SELF') {
      const purpose = input.action === 'DATA_REQUEST_READ_SELF' ? 'DATA_RIGHTS_SELF_READ' :
        input.action === 'DATA_REQUEST_CREATE_SELF' ? 'DATA_RIGHTS_SELF_SUBMIT' :
        input.action === 'DATA_REQUEST_SELECT_OWN_A2001_SOURCE' ? 'DATA_RIGHTS_SELF_SOURCE_CHOICE' : 'DATA_RIGHTS_SELF_EXPORT';
      if (input.purpose !== purpose) return deny('UNSUPPORTED_PURPOSE');
      if (input.case !== null || input.family !== null) return deny('UNSUPPORTED_DIMENSION');
      if (input.resource.type !== 'SELF' || input.resource.personId !== actorPersonId) return deny('NOT_FAMILY_MEMBER');
      if (facts.actorAgeBand !== 'ADULT') return deny('AGE_BAND_UNKNOWN');
      return allow(false, purpose);
    }

    if (input.action === 'DATA_REQUEST_STAFF_LIST' || input.action === 'DATA_REQUEST_STAFF_CLAIM' ||
        input.action === 'DATA_REQUEST_STAFF_VERIFY_SCOPE') {
      const scope = facts.staffDataRights;
      if (input.purpose !== 'DATA_RIGHTS_STAFF_REVIEW') return deny('UNSUPPORTED_PURPOSE');
      if (input.family !== null || input.case === null || input.resource.type !== 'CASE') return deny('UNSUPPORTED_DIMENSION');
      if (!scope || !scope.assignmentId || !scope.parentGrantId
          || scope.accountId !== input.actor.accountId || scope.personId !== actorPersonId
          || input.case.caseId !== scope.caseId || input.resource.caseId !== scope.caseId
          || input.resource.familyId !== scope.familyId) return deny('AUTHORIZATION_ERROR');
      return allow(false, input.purpose);
    }

    // 4. Narrow phone-use Contract child confirmation stays inside the single
    //    authoritative authorize() entry and is evaluated before generic
    //    participation/Case branches.
    if (PHONE_USE_CONTRACT_ACTIONS.includes(input.action)) {
      return decidePhoneUseContractAction(input, facts, actorPersonId);
    }

    // 5. Participation actions use the single authorization entry point.
    if (PARTICIPATION_ACTIONS.includes(input.action)) {
      return decideParticipationAction(input, facts, actorPersonId);
    }

    // 5b. Slice 35 Referral actions (family four + Staff three).
    if (REFERRAL_ACTIONS.includes(input.action)) {
      return decideReferralAction(input, facts, actorPersonId);
    }

    // 6. Case actions: dedicated branch (D-6.2); Case increment only.
    if (CASE_ACTIONS.includes(input.action)) {
      return decideCaseAction(input, facts, actorPersonId);
    }

    // 7. Non-Case actions keep Slice 1 fail-closed behavior on the case dimension.
    if (input.case !== null) return deny('UNSUPPORTED_DIMENSION');

    // 8. Family-scoped actions require an explicit family context.
    if (FAMILY_ACTIONS.includes(input.action) && input.family === null) {
      return deny('FAMILY_CONTEXT_REQUIRED');
    }

    // Real, instantaneous manager computation — never assumed, never stored.
    const manager = facts.familyCreatedByPersonId === actorPersonId;

    switch (input.action) {
      case 'IDENTITY_SELF_READ': {
        if (input.resource.type !== 'SELF') return deny('NOT_FAMILY_MEMBER');
        if (input.resource.personId !== actorPersonId) return deny('NOT_FAMILY_MEMBER');
        return allow(false, input.purpose);
      }

      case 'FAMILY_CREATE': {
        // The new family's `created_by_person_id` is written from actor.personId
        // by the creation command; the caller passes that persisted fact back.
        // Anything other than "the row says this actor" is a denial.
        //
        // Resource hardening: the request-supplied family id must equal the
        // real row that was just persisted, and the real row id must be the
        // one the facts were read from (id present ≠ access).
        if (input.resource.type !== 'FAMILY') return deny('NOT_FAMILY_MEMBER');
        if (facts.familyId === null || facts.familyId === undefined) return deny('NOT_FAMILY_MEMBER');
        if (facts.familyId !== input.resource.familyId) return deny('NOT_FAMILY_MEMBER');
        if (facts.familyCreatedByPersonId === null) return deny('NOT_FAMILY_MANAGER');
        if (facts.familyCreatedByPersonId !== actorPersonId) return deny('NOT_FAMILY_MANAGER');
        return allow(true, input.purpose);
      }

      case 'FAMILY_READ': {
        if (!familyResourceMatches(input, 'FAMILY')) return deny('NOT_FAMILY_MEMBER');
        if (!facts.membership) return deny('NOT_FAMILY_MEMBER');
        return allow(manager, input.purpose);
      }

      case 'MEMBER_CREATE': {
        if (!familyResourceMatches(input, 'FAMILY')) return deny('NOT_FAMILY_MEMBER');
        if (!facts.membership) return deny('NOT_FAMILY_MEMBER');
        if (!manager) return deny('NOT_FAMILY_MANAGER');
        return allow(true, input.purpose);
      }

      case 'MEMBER_UPDATE': {
        if (!familyResourceMatches(input, 'MEMBER')) return deny('NOT_FAMILY_MEMBER');
        if (!facts.membership) return deny('NOT_FAMILY_MEMBER');
        if (!manager) return deny('NOT_FAMILY_MANAGER');
        // Target person must really belong to this family.
        if (!facts.targetIsFamilyMember) return deny('NOT_FAMILY_MEMBER');
        return allow(true, input.purpose);
      }

      case 'GUARDIAN_CONSENT_REQUEST': {
        // Frozen action table (§2.3): membership + manager + actor ADULT.
        // UNKNOWN / MINOR_14_17 / UNDER_14 / missing profile NEVER pass.
        if (!familyResourceMatches(input, 'FAMILY')) return deny('NOT_FAMILY_MEMBER');
        if (!facts.membership) return deny('NOT_FAMILY_MEMBER');
        if (!manager) return deny('NOT_FAMILY_MANAGER');
        if (facts.actorAgeBand !== 'ADULT') return deny('AGE_BAND_UNKNOWN');
        return allow(true, input.purpose);
      }

      case 'GUARDIAN_CONSENT_GRANT':
      case 'GUARDIAN_CONSENT_REVOKE': {
        if (!familyResourceMatches(input, 'CONSENT')) return deny('NOT_FAMILY_MEMBER');
        if (!facts.membership) return deny('NOT_FAMILY_MEMBER');
        // Guardian authority is a separate dimension: membership and manager
        // status must never be promoted to guardian authority.
        if (facts.guardianPersonId === null) return deny('NOT_GUARDIAN');
        if (facts.guardianPersonId !== actorPersonId) return deny('NOT_GUARDIAN');
        return allow(manager, input.purpose);
      }

      case 'MINOR_PROCESSING': {
        // No family requirement of its own: the processing gate
        // (`assertMinorProcessingAllowed`, consent-onboarding.md §7) decides.
        return allow(false, input.purpose);
      }

      default:
        return deny('UNSUPPORTED_ACTION');
    }
  } catch {
    return deny('AUTHORIZATION_ERROR');
  }
}
