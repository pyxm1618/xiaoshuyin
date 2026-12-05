import { describe, expect, it } from 'vitest';
import {
  CaregiverInterventionSelectionRequest,
  CaregiverPlanProposalRequest,
  CaregiverCheckinRequest,
  CaregiverCheckinReceipt,
  CaregiverExecutionTaskCollection,
  CaregiverExecutionFollowupCollection,
} from '../../packages/contracts/src/caregiver-action-plan-schemas.js';

const definitionId = '00000000-0000-4000-8000-000000000001';
const goal = { id: '00000000-0000-4000-8000-000000000002', version: 1 };

describe('Caregiver draft command contracts', () => {
  it('canonicalizes every command UUID without relaxing validation', () => {
    const id = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
    const upper = id.toUpperCase();
    const goal = { id: upper, version: 1 };
    const release = { definitionId: upper, definitionVersion: 2, contentHash: 'a'.repeat(64) };
    expect(CaregiverInterventionSelectionRequest.parse({ release, goal })).toEqual({
      goal: { ...goal, id }, release: { ...release, definitionId: id },
    });
    expect(CaregiverPlanProposalRequest.parse({
      interventionInstanceId: upper, predecessorPlanVersionId: upper, goal,
      caregiverExecution: { triggerOrCadence: 'Evening', burden: 'One minute', barrierPlan: 'Written cue' },
      reviewAt: '2027-01-03T19:00:00Z',
    })).toMatchObject({ interventionInstanceId: id, predecessorPlanVersionId: id, goal: { id } });
  });

  it('requires an exact release and created Goal reference for selection', () => {
    const release = { definitionId, definitionVersion: 2, contentHash: 'a'.repeat(64) };
    expect(CaregiverInterventionSelectionRequest.parse({ release, goal })).toEqual({ release, goal });
    expect(CaregiverInterventionSelectionRequest.safeParse({
      release: { ...release, contentHash: 'unverified' }, goal,
    }).success).toBe(false);
    expect(CaregiverInterventionSelectionRequest.safeParse({
      release, goal, allowed: true,
    }).success).toBe(false);
  });

  it('accepts caregiver context and excludes caller-provided assignments or professional instructions', () => {
    const caregiverExecution = { triggerOrCadence: 'Every evening', burden: 'One minute', barrierPlan: 'Written cue' };
    const proposal = {
      interventionInstanceId: definitionId, goal, caregiverExecution, reviewAt: '2027-01-03T19:00:00+08:00',
    };
    expect(CaregiverPlanProposalRequest.parse(proposal)).toEqual(proposal);
    expect(CaregiverPlanProposalRequest.safeParse({ ...proposal, reviewAt: '2027-01-03' }).success).toBe(false);
    expect(CaregiverPlanProposalRequest.safeParse({ ...proposal, reviewAt: '2027-01-03T19:00:00z' }).success).toBe(false);
    expect(CaregiverPlanProposalRequest.safeParse({ ...proposal, tasks: [] }).success).toBe(false);
    expect(CaregiverPlanProposalRequest.safeParse({
      ...proposal, caregiverExecution: { ...caregiverExecution, ownerPersonId: definitionId },
    }).success).toBe(false);
  });
});

describe('T007 caregiver feedback contracts', () => {
  const report = {
    clientSubmissionId: definitionId, planVersionId: goal.id, executionState: 'UNKNOWN',
    barriers: [], observedChanges: [], newConcerns: [], sourceRefs: [],
  };

  it('requires all seven fields and accepts reported UNKNOWN without inventing answers', () => {
    expect(CaregiverCheckinRequest.parse(report)).toEqual(report);
    for (const field of Object.keys(report)) {
      const missing = { ...report } as Record<string, unknown>;
      delete missing[field];
      expect(CaregiverCheckinRequest.safeParse(missing).success, field).toBe(false);
    }
    for (const extra of [{ submittedByPersonId: goal.id }, { familyId: goal.id }, { highRisk: false }, { taskId: null }]) {
      expect(CaregiverCheckinRequest.safeParse({ ...report, ...extra }).success).toBe(false);
    }
    for (const executionState of ['UNKNOWN', 'IN_PROGRESS', 'PARTIAL', 'COMPLETED', 'NOT_EXECUTED']) {
      expect(CaregiverCheckinRequest.safeParse({ ...report, executionState }).success).toBe(true);
    }
    expect(CaregiverCheckinRequest.safeParse({ ...report, executionState: 'IMPROVED' }).success).toBe(false);
  });

  it('canonicalizes UUIDs, rejects normalized duplicate refs, and preserves array order and original text', () => {
    const id = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
    const sourceRefs = [{ type: 'CHECKIN', id: id.toUpperCase() }, { type: 'DIALOGUE_MESSAGE', id }];
    const body = { ...report, clientSubmissionId: id.toUpperCase(), planVersionId: id.toUpperCase(), taskId: id.toUpperCase(),
      barriers: ['  不愿回答  ', '尚未开始'], observedChanges: ['睡眠更差，不能判断原因。'], sourceRefs };
    expect(CaregiverCheckinRequest.parse(body)).toEqual({ ...body, clientSubmissionId: id, planVersionId: id, taskId: id,
      sourceRefs: sourceRefs.map(ref => ({ ...ref, id })) });
    expect(CaregiverCheckinRequest.safeParse({ ...report, sourceRefs: [{ type: 'CHECKIN', id }, { type: 'CHECKIN', id: id.toUpperCase() }] }).success).toBe(false);
    expect(CaregiverCheckinRequest.safeParse({ ...report, barriers: ['\t \n'] }).success).toBe(false);
    expect(CaregiverCheckinRequest.safeParse({ ...report, sourceRefs: [{ type: 'ASSERTION', id, allowed: true }] }).success).toBe(false);
  });

  it('keeps the six-field receipt and real empty history separate from T006 views', () => {
    const receipt = { caseId: goal.id, caseVersion: 1, planVersionId: goal.id, id: definitionId,
      submittedByPersonId: definitionId, submittedAt: '2026-12-03T01:02:03.000Z' };
    expect(CaregiverCheckinReceipt.parse(receipt)).toEqual(receipt);
    expect(CaregiverCheckinReceipt.safeParse({ ...receipt, executionState: 'COMPLETED' }).success).toBe(false);
    expect(CaregiverExecutionTaskCollection.parse({ planVersionId: goal.id, items: [], checkins: [] })).toEqual({ planVersionId: goal.id, items: [], checkins: [] });
    const cancelled = { id: definitionId, planVersionId: goal.id, revision: 1, reviewAt: receipt.submittedAt,
      trackingMode: 'USER_INITIATED_RETURN', status: 'CANCELLED', cancelledAt: receipt.submittedAt };
    expect(CaregiverExecutionFollowupCollection.parse({ planVersionId: goal.id, items: [cancelled] }).items).toEqual([cancelled]);
  });
});
