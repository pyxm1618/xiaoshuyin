import { describe, expect, it } from 'vitest';
import {
  CaregiverInterventionSelectionRequest,
  CaregiverPlanProposalRequest,
} from '../../packages/contracts/src/caregiver-action-plan-schemas.js';

const definitionId = '00000000-0000-4000-8000-000000000001';
const goal = { id: '00000000-0000-4000-8000-000000000002', version: 1 };

describe('Caregiver draft command contracts', () => {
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
