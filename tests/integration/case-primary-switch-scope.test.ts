/**
 * T730 — Case command scope (FR-020, plan D-14.1 / D-14.2).
 *
 * Real current-main baseline: FOUR Case business operations
 *   createCase / listCases / getCase / createCaseMessage
 * Slice 7 adds EXACTLY ONE Case business operation:
 *   switchPrimaryCase
 * Final: FIVE Case business operations.
 *
 * `createParticipationInvite` is a real current-main Case path operation but is
 * NOT a Case business operation under the approved frozen Scope classification
 * (Slice 4). It stays in the real path set and is excluded by operationId only —
 * never by filtering `/messages` or any other genuine Case path.
 *
 * Slice 7 introduces no other Case business operation.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { createAdminPool } from '../setup/db.js';

const spec = JSON.parse(
  readFileSync(new URL('../../packages/generated/openapi.json', import.meta.url), 'utf8')
);

const CASE_PATH_PREFIX = '/api/v1/cases';
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/** Existing current-main Case business operations (no Slice 7). */
const BASE_CASE_OPERATION_IDS = [
  'createCase',
  'listCases',
  'getCase',
  'createCaseMessage',
] as const;

/** The reviewed W2 receipt operation. */
const W2_ADDED_OPERATION_IDS = ['getInitialProblemStatementReceipt'] as const;
const EXPLICIT_BASELINE_READ_IDS = ['getFirstGoalBaselineReceipt'] as const;

/** The only Case business operation Slice 7 adds. */
const SLICE7_ADDED_OPERATION_IDS = ['switchPrimaryCase'] as const;

/** Slice 36 admits only the explicit caregiver exit command. */
const SLICE36_ADDED_OPERATION_IDS = ['closeCase', 'getCaregiverCaseClosure'] as const;
const SLICE37_ADDED_OPERATION_IDS = ['createCaseRecurrence', 'getOwnCaseRecurrenceSource'] as const;

/** The four Case business operations Slice 8 adds. */
const SLICE8_ADDED_OPERATION_IDS = [
  'getCurrentProblemFormulation',
  'confirmProblemFormulation',
  'disputeProblemFormulation',
  'correctProblemFormulation',
] as const;

/** Common Core Goal runtime adds two reviewed Case business operations (write + FE-006 current Goal read). */
const GOAL_RUNTIME_ADDED_OPERATION_IDS = ['getCurrentGoal', 'mutateGoal'] as const;
const PHASE4_ENTRY_OPERATION_IDS = [
  'getCurrentOwnCaregiverDraft',
  'getCurrentOwnCaregiverPendingConfirmation',
  'listCaregiverInterventionOptions',
  'selectCaregiverIntervention',
  'proposeCaregiverActionPlan',
] as const;

/** The four reviewed Slice 12 Case business operations. */
const SLICE12_ADDED_OPERATION_IDS = [
  'startDigitalUseAssessment',
  'getDigitalUseScene',
  'getDigitalUseSceneNode',
  'completeDigitalUseSceneNode',
] as const;

/** Phase 5 R2 — reviewed Phone Contract / Roleplay operations including the FE-012 current versions read. */
const PHONE_CONTRACT_ADDED_OPERATION_IDS = [
  'getPhoneUseContractTemplate',
  'getPhoneUseContractExamples',
  'getCurrentPhoneUseContract',
  'getCurrentPhoneUseContractVersions',
  'createPhoneUseContractDraft',
  'updatePhoneUseContractDraft',
  'confirmPhoneUseContractVersion',
  'revisePhoneUseContractVersion',
  'reviewPhoneUseContractVersion',
  'getPhoneUseContractFaq',
  'createPhoneUseRoleplay',
  'addPhoneUseRoleplayTurn',
  'ratePhoneUseRoleplayTurn',
  'selectPhoneUseRoleplayTurn',
] as const;

/** The two frozen M2 G2 entries; do not reclassify them as old Slice 7/8/12 or Phone Contract deltas. */
const M2_ENTRY_READ_OPERATION_IDS = ['getPhoneUseRoleplayEntry', 'getDigitalUseReviewEntry'] as const;
const M2_ENTRY_READ_OPERATIONS = [
  { method: 'GET', path: '/api/v1/cases/{id}/digital-use/roleplays/entry', operationId: 'getPhoneUseRoleplayEntry' },
  { method: 'GET', path: '/api/v1/cases/{id}/digital-use/review-entry/{nodeCode}', operationId: 'getDigitalUseReviewEntry' },
] as const;

/** The reviewed FE-003 R2 strict Case return summary read operation. */
const FE003_R2_RETURN_OPERATION_IDS = ['getCaseReturnSummary'] as const;
const REFERRAL_CASE_OPERATION_IDS = ['listCaseReferrals', 'createReferral', 'acceptReferral', 'declineReferral'] as const;

/** Real Case path operations that are not Case business operations. */
const NON_BUSINESS_OPERATION_IDS = ['createParticipationInvite'] as const;

/** Exact reviewed Case paths, including the Phase 4 read. */
const KNOWN_CASE_PATHS = [
  '/api/v1/cases',
  '/api/v1/cases/{id}',
  '/api/v1/cases/{id}/return-summary',
  '/api/v1/cases/{id}/close',
  '/api/v1/cases/{id}/closure',
  '/api/v1/cases/{id}/recurrences',
  '/api/v1/cases/{id}/referrals',
  '/api/v1/cases/{id}/referrals/{referralId}/accept',
  '/api/v1/cases/{id}/referrals/{referralId}/decline',
  '/api/v1/cases/{id}/messages',
  '/api/v1/cases/{id}/messages/first-goal-baseline-receipt',
  '/api/v1/cases/{id}/messages/initial-statement-receipt',
  '/api/v1/cases/{id}/goals',
  '/api/v1/cases/{id}/goals/current',
  '/api/v1/cases/{id}/interventions',
  '/api/v1/cases/{id}/interventions/{code}/select',
  '/api/v1/cases/{id}/plans/propose',
  '/api/v1/cases/{id}/plans/current-draft',
  '/api/v1/cases/{id}/plans/current-pending-confirmation',
  '/api/v1/cases/{id}/tasks',
  '/api/v1/cases/{id}/checkins',
  '/api/v1/cases/{id}/followups',
  '/api/v1/cases/{id}/reviews',
  '/api/v1/cases/{id}/participation-invites',
  '/api/v1/cases/{id}/switch-primary',
  '/api/v1/cases/{id}/problem-formulations/current',
  '/api/v1/cases/{id}/problem-formulations/{version}/confirm',
  '/api/v1/cases/{id}/problem-formulations/{version}/dispute',
  '/api/v1/cases/{id}/problem-formulations/{version}/corrections',
  '/api/v1/cases/{id}/assessments',
  '/api/v1/cases/{id}/scene',
  '/api/v1/cases/{id}/scene/nodes/{nodeCode}',
  '/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses',
  '/api/v1/cases/{id}/digital-use/contract/template',
  '/api/v1/cases/{id}/digital-use/contract/examples',
  '/api/v1/cases/{id}/digital-use/contract/current',
  '/api/v1/cases/{id}/digital-use/contract/current/versions',
  '/api/v1/cases/{id}/digital-use/contract/drafts',
  '/api/v1/cases/{id}/digital-use/contract/drafts/{version}',
  '/api/v1/cases/{id}/digital-use/contract/{version}/confirm',
  '/api/v1/cases/{id}/digital-use/contract/{version}/revise',
  '/api/v1/cases/{id}/digital-use/contract/{version}/review',
  '/api/v1/cases/{id}/digital-use/contract/faq',
  '/api/v1/cases/{id}/digital-use/roleplays',
  '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/turns',
  '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/rate',
  '/api/v1/cases/{id}/digital-use/roleplays/{sessionId}/select',
  '/api/v1/cases/{id}/digital-use/roleplays/entry',
  '/api/v1/cases/{id}/digital-use/review-entry/{nodeCode}',
] as const;

interface OperationRef {
  method: string;
  path: string;
  operationId: string;
}

function casePathKeys(): string[] {
  return Object.keys(spec.paths).filter(
    (path) => path === CASE_PATH_PREFIX || path.startsWith(`${CASE_PATH_PREFIX}/`)
  );
}

function caseOperations(): OperationRef[] {
  const operations: OperationRef[] = [];
  for (const path of casePathKeys()) {
    const item = spec.paths[path] ?? {};
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (operation?.operationId) {
        operations.push({ method: method.toUpperCase(), path, operationId: operation.operationId });
      }
    }
  }
  return operations;
}

const PHASE4_FEEDBACK_OPERATION_IDS = ['listCaregiverPlanTasks', 'recordCaregiverPlanCheckin', 'listCaregiverPlanFollowups'] as const;

const PHASE4_REVIEW_OPERATION_IDS = ['listCaregiverPlanReviews', 'mutateCaregiverPlanReview'] as const;

describe('case primary switch scope (T730)', () => {
  let admin: pg.Pool;

  beforeAll(async () => {
    admin = createAdminPool();
  });

  afterAll(async () => {
    await admin.end();
  });

  it('keeps the exact 50 approved Case business operations', () => {
    // Path layer: every real Case path is present, and nothing unexpected was added.
    const paths = casePathKeys();
    expect(paths.sort()).toEqual([...KNOWN_CASE_PATHS].sort());
    expect(paths.filter((path) => !(KNOWN_CASE_PATHS as readonly string[]).includes(path))).toEqual(
      []
    );

    // Operation layer: collect every Case path operation by operationId.
    const operations = caseOperations();
    expect(operations.map((op) => `${op.method} ${op.path}`).sort()).toEqual(
      [
        'GET /api/v1/cases',
        'GET /api/v1/cases/{id}',
        'GET /api/v1/cases/{id}/return-summary',
        'POST /api/v1/cases/{id}/close',
        'GET /api/v1/cases/{id}/closure',
        'GET /api/v1/cases/{id}/recurrences',
        'POST /api/v1/cases/{id}/recurrences',
        'GET /api/v1/cases/{id}/referrals',
        'POST /api/v1/cases/{id}/referrals',
        'POST /api/v1/cases/{id}/referrals/{referralId}/accept',
        'POST /api/v1/cases/{id}/referrals/{referralId}/decline',
        'POST /api/v1/cases',
        'GET /api/v1/cases/{id}/goals/current',
        'POST /api/v1/cases/{id}/goals',
        'GET /api/v1/cases/{id}/interventions',
        'POST /api/v1/cases/{id}/interventions/{code}/select',
        'POST /api/v1/cases/{id}/plans/propose',
        'GET /api/v1/cases/{id}/plans/current-draft',
        'GET /api/v1/cases/{id}/plans/current-pending-confirmation',
        'GET /api/v1/cases/{id}/tasks',
        'POST /api/v1/cases/{id}/checkins',
        'GET /api/v1/cases/{id}/followups',
        'GET /api/v1/cases/{id}/reviews',
        'POST /api/v1/cases/{id}/reviews',
        'POST /api/v1/cases/{id}/messages',
        'GET /api/v1/cases/{id}/messages/first-goal-baseline-receipt',
        'GET /api/v1/cases/{id}/messages/initial-statement-receipt',
        'POST /api/v1/cases/{id}/participation-invites',
        'POST /api/v1/cases/{id}/switch-primary',
        'GET /api/v1/cases/{id}/problem-formulations/current',
        'POST /api/v1/cases/{id}/problem-formulations/{version}/confirm',
        'POST /api/v1/cases/{id}/problem-formulations/{version}/dispute',
        'POST /api/v1/cases/{id}/problem-formulations/{version}/corrections',
        'POST /api/v1/cases/{id}/assessments',
        'GET /api/v1/cases/{id}/scene',
        'GET /api/v1/cases/{id}/scene/nodes/{nodeCode}',
        'POST /api/v1/cases/{id}/scene/nodes/{nodeCode}/responses',
        'GET /api/v1/cases/{id}/digital-use/contract/template',
        'GET /api/v1/cases/{id}/digital-use/contract/examples',
        'GET /api/v1/cases/{id}/digital-use/contract/current',
        'GET /api/v1/cases/{id}/digital-use/contract/current/versions',
        'POST /api/v1/cases/{id}/digital-use/contract/drafts',
        'PATCH /api/v1/cases/{id}/digital-use/contract/drafts/{version}',
        'POST /api/v1/cases/{id}/digital-use/contract/{version}/confirm',
        'POST /api/v1/cases/{id}/digital-use/contract/{version}/revise',
        'POST /api/v1/cases/{id}/digital-use/contract/{version}/review',
        'GET /api/v1/cases/{id}/digital-use/contract/faq',
        'POST /api/v1/cases/{id}/digital-use/roleplays',
        'POST /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/turns',
        'POST /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/rate',
        'POST /api/v1/cases/{id}/digital-use/roleplays/{sessionId}/select',
        'GET /api/v1/cases/{id}/digital-use/roleplays/entry',
        'GET /api/v1/cases/{id}/digital-use/review-entry/{nodeCode}',
      ].sort()
    );

    // The non-business operation must still be real; excluding it may not shrink
    // the path set into a false green.
    const nonBusiness = operations.filter((op) =>
      (NON_BUSINESS_OPERATION_IDS as readonly string[]).includes(op.operationId)
    );
    expect(nonBusiness.map((op) => `${op.method} ${op.path}`)).toEqual([
      'POST /api/v1/cases/{id}/participation-invites',
    ]);

    const businessOperationIds = operations
      .filter((op) => !(NON_BUSINESS_OPERATION_IDS as readonly string[]).includes(op.operationId))
      .map((op) => op.operationId)
      .sort();

    // Base = 4: every pre-Slice-7 business operation is really present.
    for (const base of BASE_CASE_OPERATION_IDS) {
      expect(businessOperationIds, `missing Base operation ${base}`).toContain(base);
    }
    expect(BASE_CASE_OPERATION_IDS).toHaveLength(4);

    // Keep the historic exact 50 business operations and add only the two frozen M2 reads.
    expect(businessOperationIds).toEqual(
      [
        ...BASE_CASE_OPERATION_IDS,
        ...FE003_R2_RETURN_OPERATION_IDS,
        ...REFERRAL_CASE_OPERATION_IDS,
        ...W2_ADDED_OPERATION_IDS,
        ...EXPLICIT_BASELINE_READ_IDS,
        ...SLICE7_ADDED_OPERATION_IDS,
        ...SLICE36_ADDED_OPERATION_IDS,
        ...SLICE37_ADDED_OPERATION_IDS,
        ...SLICE8_ADDED_OPERATION_IDS,
        ...SLICE12_ADDED_OPERATION_IDS,
        ...PHONE_CONTRACT_ADDED_OPERATION_IDS,
        ...M2_ENTRY_READ_OPERATION_IDS,
        ...GOAL_RUNTIME_ADDED_OPERATION_IDS,
        ...PHASE4_ENTRY_OPERATION_IDS,
        ...PHASE4_FEEDBACK_OPERATION_IDS,
        ...PHASE4_REVIEW_OPERATION_IDS,
      ].sort()
    );
    expect(businessOperationIds.filter(id => !(M2_ENTRY_READ_OPERATION_IDS as readonly string[]).includes(id))).toHaveLength(50);
    expect(businessOperationIds).toHaveLength(52);
    expect(operations.filter(op =>
      M2_ENTRY_READ_OPERATIONS.some(entry => entry.path === op.path)
    ).sort((a, b) => a.path.localeCompare(b.path))).toEqual(
      [...M2_ENTRY_READ_OPERATIONS].sort((a, b) => a.path.localeCompare(b.path))
    );
    for (const entry of M2_ENTRY_READ_OPERATIONS) {
      expect(Object.keys(spec.paths[entry.path])).toEqual(['get']);
    }

    // Slice 7 delta = exactly 1.
    const slice7Delta = businessOperationIds.filter(
      (id) =>
        !(BASE_CASE_OPERATION_IDS as readonly string[]).includes(id) &&
        !(FE003_R2_RETURN_OPERATION_IDS as readonly string[]).includes(id) &&
        !(REFERRAL_CASE_OPERATION_IDS as readonly string[]).includes(id) &&
        !(W2_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(EXPLICIT_BASELINE_READ_IDS as readonly string[]).includes(id) &&
        !(SLICE8_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE12_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHONE_CONTRACT_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(M2_ENTRY_READ_OPERATION_IDS as readonly string[]).includes(id) &&
        !(GOAL_RUNTIME_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_ENTRY_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_FEEDBACK_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_REVIEW_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE36_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE37_ADDED_OPERATION_IDS as readonly string[]).includes(id)
    );
    expect(slice7Delta).toEqual(['switchPrimaryCase']);
    expect(slice7Delta).toHaveLength(1);

    const slice8Delta = businessOperationIds.filter(
      (id) =>
        !(BASE_CASE_OPERATION_IDS as readonly string[]).includes(id) &&
        !(FE003_R2_RETURN_OPERATION_IDS as readonly string[]).includes(id) &&
        !(REFERRAL_CASE_OPERATION_IDS as readonly string[]).includes(id) &&
        !(W2_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(EXPLICIT_BASELINE_READ_IDS as readonly string[]).includes(id) &&
        !(SLICE7_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE12_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHONE_CONTRACT_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(M2_ENTRY_READ_OPERATION_IDS as readonly string[]).includes(id) &&
        !(GOAL_RUNTIME_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_ENTRY_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_FEEDBACK_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_REVIEW_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE36_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE37_ADDED_OPERATION_IDS as readonly string[]).includes(id)
    );
    expect(slice8Delta.sort()).toEqual([...SLICE8_ADDED_OPERATION_IDS].sort());
    expect(slice8Delta).toHaveLength(4);

    const slice12Delta = businessOperationIds.filter(
      (id) =>
        !(BASE_CASE_OPERATION_IDS as readonly string[]).includes(id) &&
        !(FE003_R2_RETURN_OPERATION_IDS as readonly string[]).includes(id) &&
        !(REFERRAL_CASE_OPERATION_IDS as readonly string[]).includes(id) &&
        !(W2_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(EXPLICIT_BASELINE_READ_IDS as readonly string[]).includes(id) &&
        !(SLICE7_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE8_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHONE_CONTRACT_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(M2_ENTRY_READ_OPERATION_IDS as readonly string[]).includes(id) &&
        !(GOAL_RUNTIME_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_ENTRY_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_FEEDBACK_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_REVIEW_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE36_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE37_ADDED_OPERATION_IDS as readonly string[]).includes(id)
    );
    expect(slice12Delta.sort()).toEqual([...SLICE12_ADDED_OPERATION_IDS].sort());
    expect(slice12Delta).toHaveLength(4);

    const phoneContractDelta = businessOperationIds.filter((id) =>
      (PHONE_CONTRACT_ADDED_OPERATION_IDS as readonly string[]).includes(id)
    );
    expect(phoneContractDelta.sort()).toEqual(
      [...PHONE_CONTRACT_ADDED_OPERATION_IDS].sort()
    );
    expect(phoneContractDelta).toHaveLength(14);

    const goalDelta = businessOperationIds.filter((id) =>
      (GOAL_RUNTIME_ADDED_OPERATION_IDS as readonly string[]).includes(id)
    );
    expect(goalDelta.sort()).toEqual(['getCurrentGoal', 'mutateGoal']);
    expect(goalDelta).toHaveLength(2);

    // Unexpected Case business operations = 0.
    const unexpected = businessOperationIds.filter(
      (id) =>
        !(BASE_CASE_OPERATION_IDS as readonly string[]).includes(id) &&
        !(FE003_R2_RETURN_OPERATION_IDS as readonly string[]).includes(id) &&
        !(REFERRAL_CASE_OPERATION_IDS as readonly string[]).includes(id) &&
        !(W2_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(EXPLICIT_BASELINE_READ_IDS as readonly string[]).includes(id) &&
        !(SLICE7_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE8_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE12_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHONE_CONTRACT_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(M2_ENTRY_READ_OPERATION_IDS as readonly string[]).includes(id) &&
        !(GOAL_RUNTIME_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_ENTRY_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_FEEDBACK_OPERATION_IDS as readonly string[]).includes(id) &&
        !(PHASE4_REVIEW_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE36_ADDED_OPERATION_IDS as readonly string[]).includes(id) &&
        !(SLICE37_ADDED_OPERATION_IDS as readonly string[]).includes(id)
    );
    expect(unexpected).toEqual([]);
  });

  it('does not register any out-of-scope Case path', () => {
    const all = Object.keys(spec.paths).join('\n');
    for (const forbidden of [
      '/cases/current',
      '/cases/{id}/primary',
      '/cases/{id}/pause',
      '/cases/{id}/resume',
      '/cases/{id}/participants',
      '/cases/{id}/evidence',
      '/cases/{id}/statements',
      '/cases/{id}/observations',
    ]) {
      expect(all.includes(forbidden), forbidden).toBe(false);
    }
  });

  it('does not create out-of-scope tables or columns', async () => {
    const { rows: tables } = await admin.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
    );
    const names = tables.map((r: any) => r.tablename);
    for (const forbidden of [
      // `case_participants` (Slice 4), `problem_formulations` (Slice 8) and
      // `risk_events` (Slice 9) are approved tables. Slice 7's zero-schema
      // expansion proof lives in migration-repro / db:evidence.
      'safety_states',
    ]) {
      expect(names, forbidden).not.toContain(forbidden);
    }
    const { rows: [migration079] } = await admin.query<{ applied: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM schema_migrations WHERE filename = '079_referral_foundation.sql'
       ) AS applied`
    );
    // Slice 35 owns this table only once its reviewed migration is registered.
    expect(names.includes('referrals')).toBe(migration079?.applied === true);

    // Slice 9 adds exactly one approved trace table.
    expect(names).toContain('risk_events');

    const { rows: columns } = await admin.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'cases'`
    );
    const cols = columns.map((r: any) => r.column_name);
    for (const forbidden of [
      'switch_reason',
      'previous_primary_id',
      'primary_since',
      'switched_at',
      'title',
      'summary',
      'description',
    ]) {
      expect(cols, forbidden).not.toContain(forbidden);
    }
  });

  it('keeps exactly one primary index per Family', async () => {
    const { rows } = await admin.query(
      `SELECT count(*)::int c FROM pg_indexes WHERE indexname = 'cases_one_primary_open_per_family'`
    );
    expect(rows[0].c).toBe(1);
  });
});
