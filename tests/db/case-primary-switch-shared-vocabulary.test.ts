/**
 * S7-II-H01 — shared CHECK vocabularies must be a superset of the current
 * main baseline. Slice 7 may only append its own literals; it must not rebuild
 * an older whitelist that drops Slice 4 participation values.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { createAdminPool } from '../setup/db.js';
import {
  expectOwnReturnExportInventory, ownReturnExportVocabulary, modelBasisApplied,
  verifyScopeApplied, verifyScopeVocabulary, dataRequestScopeReviewApplied, dataRequestScopeReviewVocabulary, dataRequestIntakeVocabulary, expectDataRequestMigrationInventory, goalResponsibilityMigration, referralMigration,
} from '../setup/migrations.js';
import {
  phase4DraftGatewayApplied, phase4PlanActivationApplied, phase4PlanActivationAuditEvents,
  phase4PlanActivationCaseEvents, phase4PlanActivationCommands,
  phase4CheckinApplied, phase4CheckinAuditEvents, phase4CheckinCommands,
  phase4ReviewApplied, phase4ReviewAuditEvents, phase4ReviewCommands,
  phase4ReviewCompletionApplied, phase4ReviewCompletionAuditEvents, phase4ReviewCompletionCommands,
  phase4VoluntaryPlanApplied, phase4VoluntaryPlanAuditEvents, phase4VoluntaryPlanCommands,
  phase4ReviewWaitApplied, phase4ReviewWaitAuditEvents, phase4ReviewWaitCommands,
} from '../setup/phase4-migration-inventory.js';

const EXPECTED_AUDIT_EVENTS = [
  'FAMILY_CREATED',
  'MEMBER_CREATED',
  'MEMBER_PROFILE_VALUE_RECORDED',
  'CONSENT_REQUEST_CREATED',
  'CONSENT_GRANTED',
  'CONSENT_REVOKED',
  'CASE_CREATED',
  'MESSAGE_RECORDED',
  'ASSERTION_RECORDED',
  'OBSERVATION_RECORDED',
  'PARTICIPATION_INVITE_CREATED',
  'PARTICIPATION_ACCEPTED',
  'PARTICIPATION_DECLINED',
  'PARTICIPATION_EXPIRED',
  'PARTICIPATION_WITHDRAWN',
  'CASE_PRIMARY_SWITCHED',
  'CASE_ASSESSMENT_STARTED',
  'CASE_PROBLEM_FORMULATION_PRESENTED',
  'CASE_PROBLEM_FORMULATION_CONFIRMED',
  'CASE_PROBLEM_FORMULATION_DISPUTED',
  'CASE_PROBLEM_FORMULATION_CORRECTED',
  'CASE_REASSESSMENT_STARTED',
  // Slice 9 Safety control foundation appends two literals; every earlier
  // value above must survive.
  'CASE_SAFETY_HOLD_ENTERED',
  'CASE_RISK_RESOLVED',
  // Slice 1 Consent Owner 01004 remediation appends exactly three
  // supplemental-assessment consent outcomes.
  'CONSENT_SUPPLEMENTAL_ASSESSMENT_GRANTED',
  'CONSENT_SUPPLEMENTAL_ASSESSMENT_DECLINED',
  'CONSENT_SUPPLEMENTAL_ASSESSMENT_REVOKED',
  'DIGITAL_USE_NODE_COMPLETED',
  // Slice 14 phone-use Contract / roleplay audit vocabulary.
  'PHONE_USE_CONTRACT_DRAFT_SAVED',
  'PHONE_USE_CONTRACT_CONFIRMED',
  'PHONE_USE_CONTRACT_ACTIVATED',
  'PHONE_USE_CONTRACT_SUPERSEDED',
  'PHONE_USE_ROLEPLAY_RECORDED',
  // AUTH-006 Problem Formulation review-resolution audit vocabulary.
  'CASE_PROBLEM_FORMULATION_REVIEW_RESOLVED',
  'CASE_PROBLEM_FORMULATION_MATERIAL_CHANGE_RESOLVED',
  'INTERVENTION_DEFINITION_CANDIDATE_CREATED',
  'INTERVENTION_DEFINITION_SUCCESSOR_CREATED',
  'INTERVENTION_DEFINITION_SUPERSEDED',
  'INTERVENTION_DEFINITION_RETIRED',
  'INTERVENTION_ELIGIBILITY_EVALUATED',
  'INTERVENTION_ELIGIBILITY_BLOCKED',
  'GOAL_SAVED',
  'GOAL_CONFIRMED',
  'GOAL_REVIEW_STATE_CHANGED',
  'PHONE_USE_CONTRACT_REVIEW_STATE_CHANGED',
  'PROFESSIONAL_KNOWLEDGE_AUTHORITY_DENIED',
  'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATED',
  'PROFESSIONAL_KNOWLEDGE_CANDIDATE_EDITED',
  'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORDED',
  'PROFESSIONAL_KNOWLEDGE_RELEASED',
  'PROFESSIONAL_KNOWLEDGE_SUPERSEDED',
  'PROFESSIONAL_KNOWLEDGE_RETIRED',
  'PROFESSIONAL_KNOWLEDGE_VALIDITY_CHANGED',
  'STAFF_AUTHORITY_GRANTED',
  'STAFF_AUTHORITY_REVOKED',
];

const EXPECTED_COMMANDS = [
  'FAMILY_CREATE',
  'MEMBER_CREATE',
  'MEMBER_UPDATE',
  'GUARDIAN_CONSENT_REQUEST',
  'GUARDIAN_CONSENT_GRANT',
  'GUARDIAN_CONSENT_REVOKE',
  'CASE_CREATE',
  'CASE_MESSAGE_CREATE',
  'PARTICIPATION_INVITE_CREATE',
  'PARTICIPATION_ACCEPT',
  'PARTICIPATION_DECLINE',
  'PARTICIPATION_WITHDRAW',
  'CASE_SWITCH_PRIMARY',
  'CASE_START_ASSESSMENT',
  'PROBLEM_FORMULATION_PRESENT',
  'PROBLEM_FORMULATION_CONFIRM',
  'PROBLEM_FORMULATION_DISPUTE',
  'PROBLEM_FORMULATION_CORRECT',
  'CASE_REASSESS_FROM_FORMULATION',
  // Slice 9 Safety commands use the same idempotency store/vocabulary.
  'CASE_ENTER_SAFETY_HOLD',
  'CASE_RESOLVE_RISK',
  'DIGITAL_USE_ASSESSMENT_RESUME',
  'DIGITAL_USE_NODE_RESPONSE',
  // Slice 14 reuses the shared text-key idempotency owner.
  'PHONE_USE_CONTRACT_DRAFT_SAVE',
  'PHONE_USE_CONTRACT_CONFIRM',
  'PHONE_USE_CONTRACT_REVISE',
  'PHONE_USE_ROLEPLAY_CREATE',
  'PHONE_USE_ROLEPLAY_TURN',
  'PHONE_USE_ROLEPLAY_RATE',
  'PHONE_USE_ROLEPLAY_SELECT',
  // AUTH-006 single authoritative review-resolution command.
  'PROBLEM_FORMULATION_REVIEW_RESOLVE',
  'INTERVENTION_DEFINITION_CREATE',
  'INTERVENTION_DEFINITION_SUCCESSOR_CREATE',
  'INTERVENTION_DEFINITION_RETIRE',
  'INTERVENTION_DEFINITION_SUPERSEDE',
  'GOAL_SAVE',
  'GOAL_CONFIRM',
  'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATE',
  'PROFESSIONAL_KNOWLEDGE_SUCCESSOR_CREATE',
  'PROFESSIONAL_KNOWLEDGE_CANDIDATE_EDIT',
  'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD',
  'PROFESSIONAL_KNOWLEDGE_RELEASE',
  'PROFESSIONAL_KNOWLEDGE_RETIRE',
  'PROFESSIONAL_KNOWLEDGE_DEPENDENCY_PROPAGATE',
  'STAFF_AUTHORITY_GRANT',
  'STAFF_AUTHORITY_REVOKE',
];

const EXPECTED_RESOURCE_TYPES = [
  'FAMILY',
  'PERSON',
  'CONSENT',
  'CASE',
  'DIALOGUE_MESSAGE',
  'ASSERTION',
  'OBSERVATION',
  'CASE_PARTICIPANT',
  'PROBLEM_FORMULATION',
  'INTERVENTION_DEFINITION',
  'GOAL',
  'PHONE_USE_CONTRACT',
  'PROFESSIONAL_KNOWLEDGE',
  'STAFF_ASSIGNMENT',
];

const REFERRAL_EVENTS = [
  'REFERRAL_CREATED',
  'REFERRAL_ACCEPTED',
  'REFERRAL_CONTACTED',
  'REFERRAL_CONNECTED',
  'REFERRAL_DECLINED',
  'REFERRAL_UNREACHABLE',
];

const REFERRAL_COMMANDS = [
  'REFERRAL_CREATE',
  'REFERRAL_ACCEPT',
  'REFERRAL_DECLINE',
  'REFERRAL_RECORD_CONTACTED',
  'REFERRAL_RECORD_CONNECTED',
  'REFERRAL_MARK_UNREACHABLE',
];

function literalsOf(definition: string): string[] {
  return [...definition.matchAll(/'([A-Z_][A-Z_0-9]*)'/g)]
    .map((match) => match[1])
    .filter((literal): literal is string => literal !== undefined);
}

describe('shared CHECK vocabulary (S7-II-H01)', () => {
  let admin: pg.Pool;

  beforeAll(() => {
    admin = createAdminPool();
  });

  afterAll(async () => {
    await admin.end();
  });

  async function definition(conname: string): Promise<string> {
    const { rows } = await admin.query(
      `SELECT pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conname = $1`,
      [conname]
    );
    expect(rows, conname).toHaveLength(1);
    return rows[0].definition as string;
  }

  async function caregiverClosureApplied(): Promise<boolean> {
    const { rows: [migration] } = await admin.query<{ applied: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = '083_case_caregiver_closure.sql') AS applied",
    );
    return migration!.applied;
  }

  async function observationApplied(): Promise<boolean> {
    return (await admin.query(
      "SELECT 1 FROM schema_migrations WHERE filename='106_phase4_review_protection_observation.sql'",
    )).rowCount === 1;
  }
  async function maintenanceApplied(): Promise<boolean> {
    return (await admin.query(
      "SELECT 1 FROM schema_migrations WHERE filename='101_case_maintenance_entry.sql'",
    )).rowCount === 1;
  }

  async function referralApplied(): Promise<boolean> {
    const { rows } = await admin.query<{ applied: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
      [referralMigration],
    );
    return rows[0]?.applied === true;
  }

  it('business_audit_events.event_type preserves the exact reviewed vocabulary of the applied migrations', async () => {
    const values = literalsOf(await definition('business_audit_events_event_type_check'));
    const planActivation = await phase4PlanActivationApplied(admin);
    expect(new Set(values)).toEqual(new Set([
      ...EXPECTED_AUDIT_EVENTS, ...(planActivation ? phase4PlanActivationAuditEvents : []),
      ...(await phase4CheckinApplied(admin) ? phase4CheckinAuditEvents : []),
      ...(await phase4ReviewApplied(admin) ? phase4ReviewAuditEvents : []),
      ...(await phase4ReviewCompletionApplied(admin) ? phase4ReviewCompletionAuditEvents : []),
      ...(await phase4VoluntaryPlanApplied(admin) ? phase4VoluntaryPlanAuditEvents : []),
      ...(await phase4ReviewWaitApplied(admin) ? phase4ReviewWaitAuditEvents : []),
      ...(await observationApplied() ? ['CAREGIVER_REVIEW_PROTECTION_OBSERVATION_RECORDED'] : []),
      ...(await caregiverClosureApplied() ? ['CASE_CLOSED'] : []),
      ...(await maintenanceApplied() ? ['CAREGIVER_MAINTENANCE_ENTERED'] : []),
      ...(await modelBasisApplied(admin) ? ['A2001_MODEL_DECIDED'] : []),
      ...(await referralApplied() ? REFERRAL_EVENTS : []),
      ...(await expectDataRequestMigrationInventory(admin) ? [dataRequestIntakeVocabulary.auditEvent] : []),
      ...(await expectOwnReturnExportInventory(admin) ? [ownReturnExportVocabulary.auditEvent] : []),
      ...(await dataRequestScopeReviewApplied(admin) ? [dataRequestScopeReviewVocabulary.auditEvent] : []),
      ...(await verifyScopeApplied(admin) ? [verifyScopeVocabulary.auditEvent] : []),
    ]));
  });

  it('business_audit_events.resource_type preserves the exact reviewed vocabulary through Phase 5 C3', async () => {
    const values = literalsOf(await definition('business_audit_events_resource_type_check'));
    expect(new Set(values)).toEqual(new Set([
      ...EXPECTED_RESOURCE_TYPES,
      ...(await referralApplied() ? ['REFERRAL'] : []),
      ...(await expectDataRequestMigrationInventory(admin) ? [dataRequestIntakeVocabulary.auditResource] : []),
      ...(await expectOwnReturnExportInventory(admin) ? [ownReturnExportVocabulary.auditResource] : []),
    ]));
  });

  it('idempotency_keys.command_type preserves the exact vocabulary of the applied migrations', async () => {
    const values = literalsOf(await definition('idempotency_keys_command_type_check'));
    const gatewayApplied = await phase4DraftGatewayApplied(admin);
    const planActivation = await phase4PlanActivationApplied(admin);
    const { rows: [migration] } = await admin.query<{ applied: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = $1) AS applied',
      [goalResponsibilityMigration],
    );
    const { rows: [recurrence] } = await admin.query<{ applied: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE filename = '085_case_recurrence.sql') AS applied",
    );
    expect(new Set(values)).toEqual(new Set([
      ...EXPECTED_COMMANDS,
      ...(recurrence?.applied ? ['CASE_CREATE_RECURRENCE'] : []),
      ...(migration?.applied ? ['GOAL_RESPONSIBILITY_CONFIRM', 'GOAL_RESPONSIBILITY_RETRACT'] : []),
      ...(gatewayApplied ? ['CASE_SELECT_INTERVENTION', 'CASE_PROPOSE_PLAN'] : []),
      ...(planActivation ? phase4PlanActivationCommands : []),
      ...(await phase4CheckinApplied(admin) ? phase4CheckinCommands : []),
      ...(await phase4ReviewApplied(admin) ? phase4ReviewCommands : []),
      ...(await phase4ReviewCompletionApplied(admin) ? phase4ReviewCompletionCommands : []),
      ...(await phase4VoluntaryPlanApplied(admin) ? phase4VoluntaryPlanCommands : []),
      ...(await phase4ReviewWaitApplied(admin) ? phase4ReviewWaitCommands : []),
      ...(await observationApplied() ? ['CASE_RECORD_REVIEW_PROTECTION_OBSERVATION'] : []),
      ...(await caregiverClosureApplied() ? ['CASE_CLOSE'] : []),
      ...(await maintenanceApplied() ? ['CASE_ENTER_MAINTENANCE'] : []),
      ...(await modelBasisApplied(admin) ? ['A2001_MODEL_DECIDE','A2001_MODEL_REVOKE'] : []),
      ...(await referralApplied() ? REFERRAL_COMMANDS : []),
      ...(await expectDataRequestMigrationInventory(admin) ? [dataRequestIntakeVocabulary.command] : []),
      ...(await expectOwnReturnExportInventory(admin) ? [ownReturnExportVocabulary.command] : []),
      ...(await dataRequestScopeReviewApplied(admin) ? [dataRequestScopeReviewVocabulary.command] : []),
      ...(await verifyScopeApplied(admin) ? [verifyScopeVocabulary.command] : []),
    ]));
  });

  it('case_events.event_type is the exact reviewed vocabulary of the applied migrations', async () => {
    const values = literalsOf(await definition('case_events_event_type_check'));
    const planActivation = await phase4PlanActivationApplied(admin);
    expect(new Set(values)).toEqual(
      new Set([
        'CASE_CREATED',
        'CASE_PRIMARY_ASSIGNED',
        'CASE_PRIMARY_REVOKED',
        'CASE_ASSESSMENT_STARTED',
        'CASE_PROBLEM_FORMULATION_PRESENTED',
        'CASE_PROBLEM_FORMULATION_CONFIRMED',
        'CASE_PROBLEM_FORMULATION_DISPUTED',
        'CASE_PROBLEM_FORMULATION_CORRECTED',
        'CASE_REASSESSMENT_STARTED',
        'CASE_SAFETY_HOLD_ENTERED',
        'CASE_RISK_RESOLVED',
        'CASE_DIGITAL_USE_NODE_COMPLETED',
        'CASE_GOAL_CONFIRMED',
        ...(planActivation ? phase4PlanActivationCaseEvents : []),
        ...(await caregiverClosureApplied() ? ['CASE_CLOSED'] : []),
        ...(await maintenanceApplied() ? ['CASE_ENTERED_MAINTENANCE'] : []),
        ...(await referralApplied() ? REFERRAL_EVENTS : []),
      ])
    );
  });

  it('idempotency key representation stays text-only for participation and bytea-only for switch/Safety commands', async () => {
    const text = await definition('idempotency_keys_key_representation_check');
    expect(text).toContain('CASE_CREATE');
    expect(text).toContain('CASE_SWITCH_PRIMARY');
    expect(text).toContain('CASE_ENTER_SAFETY_HOLD');
    expect(text).toContain('CASE_RESOLVE_RISK');
    expect(text).toContain('idempotency_key_bytes');
  });
});
