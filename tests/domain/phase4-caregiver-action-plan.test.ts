import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  checkCaregiverPlanConfirmation,
  decideCaregiverReviewCompletion,
  decideCaregiverPlanFeasibility,
  writeCaregiverDraft,
  type CaregiverPlanConfirmationInput,
  type CaregiverReviewCompletionInput,
} from '../../packages/domain/src/caregiver-action-plan.js';

const basis = { id: 'plan-version-1', version: 1, contentHash: 'a'.repeat(64) } as const;
const goal = { id: 'goal-1', version: 2 } as const;
const currentGoal = { ref: goal, confirmationState: 'CONFIRMED', reviewState: 'CURRENT' } as const;
const caseFacts = { id: 'case-1', status: 'OPEN', isPrimary: true } as const;
const plan = {
  ref: basis,
  caseId: caseFacts.id,
  goal,
  format: 'ACTION_PLAN',
  status: 'PENDING_CONFIRMATION',
  reviewState: 'CURRENT',
  ownerPersonId: 'caregiver',
  tasks: [{ ownerPersonId: 'caregiver', requiredCollaboratorPersonIds: [] }],
} as const;

const activation: CaregiverPlanConfirmationInput = {
  case: { ...caseFacts, phase: 'PLANNING' },
  plan,
  confirmation: { plan: basis, actorPersonId: 'caregiver' },
  currentGoal,
};

const completion: CaregiverReviewCompletionInput = {
  case: { ...caseFacts, phase: 'REVIEW' },
  plan: { ...plan, status: 'ACTIVE' },
  review: { ref: { id: 'review-1', version: 1 }, scope: 'CASE_OVERALL', caseId: caseFacts.id, plan: basis, goal },
  requestedReview: { id: 'review-1', version: 1 },
  action: 'CONTINUE',
  ownerEvidence: 'PASS',
};

describe('Phase 4 parent-only ACTION_PLAN domain guards', () => {
  it.each([
    ['CAN_EXECUTE', ['PASS'], 'READY_TO_CONFIRM', []],
    ['CAN_EXECUTE', [], 'UNVERIFIED', ['PROTECTIVE_CONDITION_UNVERIFIED']],
    ['CAN_EXECUTE', ['PASS', 'UNKNOWN'], 'UNVERIFIED', ['PROTECTIVE_CONDITION_UNVERIFIED']],
    ['CAN_EXECUTE', ['BLOCK', 'UNKNOWN'], 'NEEDS_ADJUSTMENT',
      ['PROTECTIVE_CONDITION_FAILED', 'PROTECTIVE_CONDITION_UNVERIFIED']],
    ['NEEDS_ADJUSTMENT', ['PASS', 'PASS'], 'NEEDS_ADJUSTMENT', ['CAREGIVER_ADJUSTMENT_REQUIRED']],
    ['UNSURE', ['BLOCK', 'UNKNOWN'], 'NEEDS_ADJUSTMENT',
      ['CAREGIVER_UNSURE', 'PROTECTIVE_CONDITION_FAILED', 'PROTECTIVE_CONDITION_UNVERIFIED']],
  ] as const)('derives readiness for %s from %j', (answer, conditions, outcome, reasonCodes) => {
    expect(decideCaregiverPlanFeasibility(answer, conditions)).toEqual({ outcome, reasonCodes });
  });

  it('accepts only the exact current caregiver proposal at the activation guard', () => {
    expect(checkCaregiverPlanConfirmation(activation)).toEqual({ allowed: true });
  });

  it.each([
    ['actor', { actorPersonId: 'child' }, 'CAREGIVER_CONFIRMATION_MISMATCH'],
    ['version ID', { plan: { ...basis, id: 'other-plan-version' } }, 'PLAN_VERSION_MISMATCH'],
    ['version number', { plan: { ...basis, version: 2 } }, 'PLAN_VERSION_MISMATCH'],
    ['content hash', { plan: { ...basis, contentHash: 'b'.repeat(64) } }, 'PLAN_VERSION_MISMATCH'],
  ] as const)('denies a different confirmation %s', (_name, confirmation, code) => {
    expect(checkCaregiverPlanConfirmation({
      ...activation,
      confirmation: { ...activation.confirmation, ...confirmation },
    })).toEqual({ allowed: false, code });
  });

  it.each([
    ['no task', { tasks: [] }, 'PARENT_ONLY_ACTION_REQUIRED'],
    ['child owner', { tasks: [{ ownerPersonId: 'child', requiredCollaboratorPersonIds: [] }] }, 'PARENT_ONLY_ACTION_REQUIRED'],
    ['child collaborator', { tasks: [{ ownerPersonId: 'caregiver', requiredCollaboratorPersonIds: ['child'] }] }, 'PARENT_ONLY_ACTION_REQUIRED'],
    ['phone agreement', { format: 'FAMILY_AGREEMENT' }, 'PARENT_ONLY_ACTION_REQUIRED'],
    ['superseded plan', { status: 'SUPERSEDED' }, 'PLAN_NOT_CONFIRMABLE'],
    ['previously activated plan', { status: 'ACTIVE' }, 'PLAN_NOT_CONFIRMABLE'],
    ['unreviewed plan', { reviewState: 'NEEDS_REVIEW' }, 'PLAN_NOT_CONFIRMABLE'],
    ['different case', { caseId: 'other-case' }, 'PLAN_CASE_MISMATCH'],
  ] as const)('keeps %s from activating', (_name, changes, code) => {
    expect(checkCaregiverPlanConfirmation({
      ...activation,
      plan: { ...plan, ...changes },
    })).toEqual({ allowed: false, code });
  });

  it('pins the confirmation to the current, confirmed Goal version', () => {
    expect(checkCaregiverPlanConfirmation({
      ...activation,
      currentGoal: { ...currentGoal, ref: { ...goal, version: 3 } },
    })).toEqual({ allowed: false, code: 'GOAL_NOT_CURRENT' });
    expect(checkCaregiverPlanConfirmation({
      ...activation,
      currentGoal: { ...currentGoal, confirmationState: 'UNCONFIRMED' },
    })).toEqual({ allowed: false, code: 'GOAL_NOT_CURRENT' });
  });

  it('requires a primary open Case at PLANNING, including the shared Safety guard', () => {
    expect(checkCaregiverPlanConfirmation({
      ...activation,
      case: { ...activation.case, status: 'SAFETY_HOLD' },
    })).toEqual({ allowed: false, code: 'SAFETY_HOLD_BLOCKED' });
    expect(checkCaregiverPlanConfirmation({
      ...activation,
      case: { ...activation.case, isPrimary: false },
    })).toEqual({ allowed: false, code: 'CASE_NOT_CURRENT' });
    expect(checkCaregiverPlanConfirmation({
      ...activation,
      case: { ...activation.case, phase: 'GOALS' },
    })).toEqual({ allowed: false, code: 'CASE_NOT_CURRENT' });
  });

  it.each([
    ['CONTINUE', 'EXECUTION'],
    ['ADJUST_PLAN', 'PLANNING'],
    ['REASSESS', 'ASSESSMENT'],
  ] as const)('projects the approved %s direction from REVIEW', (action, nextPhase) => {
    expect(decideCaregiverReviewCompletion({ ...completion, action })).toEqual({ allowed: true, nextPhase });
  });

  it.each([
    ['UNKNOWN', 'REVIEW_EVIDENCE_UNVERIFIED'],
    ['BLOCK', 'REVIEW_EVIDENCE_BLOCKED'],
  ] as const)('requires owner-backed evidence and preserves %s', (ownerEvidence, code) => {
    expect(decideCaregiverReviewCompletion({ ...completion, ownerEvidence })).toEqual({ allowed: false, code });
  });

  it('does not use a stale Plan or an independently scoped Scene review as a current execution basis', () => {
    expect(decideCaregiverReviewCompletion({
      ...completion,
      plan: { ...completion.plan, reviewState: 'NEEDS_REVIEW' },
    })).toEqual({ allowed: false, code: 'PLAN_NOT_CURRENT' });
    expect(decideCaregiverReviewCompletion({
      ...completion,
      requestedReview: { ...completion.requestedReview, version: 2 },
    })).toEqual({ allowed: false, code: 'REVIEW_BASIS_MISMATCH' });
    expect(decideCaregiverReviewCompletion({
      ...completion,
      review: { ...completion.review, scope: 'FAMILY_ALLIANCE_TARGET_LIST' },
    })).toEqual({ allowed: false, code: 'REVIEW_BASIS_MISMATCH' });
    expect(decideCaregiverReviewCompletion({
      ...completion,
      review: { ...completion.review, goal: { ...goal, version: 3 } },
    })).toEqual({ allowed: false, code: 'REVIEW_BASIS_MISMATCH' });
    expect(decideCaregiverReviewCompletion({
      ...completion,
      review: { ...completion.review, plan: { ...basis, contentHash: 'b'.repeat(64) } },
    })).toEqual({ allowed: false, code: 'REVIEW_BASIS_MISMATCH' });
  });

  it('preserves archived versions as history and allows supported adjustment from a paused basis', () => {
    expect(decideCaregiverReviewCompletion({
      ...completion,
      action: 'REASSESS',
      plan: { ...completion.plan, status: 'SUPERSEDED' },
    })).toEqual({ allowed: false, code: 'PLAN_NOT_CURRENT' });
    expect(decideCaregiverReviewCompletion({
      ...completion,
      action: 'ADJUST_PLAN',
      plan: { ...completion.plan, status: 'PAUSED', reviewState: 'NEEDS_REVIEW' },
    })).toEqual({ allowed: true, nextPhase: 'PLANNING' });
    expect(decideCaregiverReviewCompletion({
      ...completion,
      plan: { ...plan, status: 'ACTIVE', format: 'FAMILY_AGREEMENT' },
    })).toEqual({ allowed: false, code: 'REVIEW_BASIS_MISMATCH' });
  });

  it('does not allow a Review to bypass the current Case Safety state', () => {
    expect(decideCaregiverReviewCompletion({
      ...completion,
      action: 'REASSESS',
      case: { ...completion.case, status: 'SAFETY_HOLD' },
    })).toEqual({ allowed: false, code: 'SAFETY_HOLD_BLOCKED' });
  });
});

describe('Phase 4 trusted caregiver command repository', () => {
  const payload = '{"intent":{"rationale":"家长自己执行"},"protocol":"fixture"}';
  const credential = { keyId: 'isolated-test', payload, mac: Buffer.alloc(32) };

  it('passes the unchanged signed payload and MAC to the scoped verifier on the given client', async () => {
    const id = '00000000-0000-7000-8000-000000000001';
    const query = vi.fn().mockResolvedValue({ rows: [{ id }] });
    const client = { query } as unknown as PoolClient;

    await expect(writeCaregiverDraft(client, credential)).resolves.toBe(id);
    expect(query).toHaveBeenCalledExactlyOnceWith(
      'SELECT app.commit_caregiver_draft($1::text, $2::text, $3::bytea) AS id',
      [credential.keyId, credential.payload, credential.mac],
    );
  });

  it('propagates a verifier denial without calling another writer', async () => {
    const denied = Object.assign(new Error('CAREGIVER_DRAFT_TRUSTED_COMMIT_INVALID'), { code: '42501' });
    const query = vi.fn().mockRejectedValue(denied);
    const client = { query } as unknown as PoolClient;

    await expect(writeCaregiverDraft(client, credential)).rejects.toBe(denied);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
