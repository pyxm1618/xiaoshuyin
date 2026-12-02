import { describe, expect, it } from 'vitest';
import {
  CreateParticipationResponseRequest,
  GoalResponsibilityParticipationReceipt,
  GoalResponsibilityParticipationRequest,
  ParticipationResponseDto,
} from '@xiaoshuyin/contracts';

const goalId = '00000000-0000-4000-8000-000000000001';
const assertionId = '00000000-0000-4000-8000-000000000002';
const participationId = '00000000-0000-4000-8000-000000000003';
const retractionId = '00000000-0000-4000-8000-000000000004';

const confirm = {
  operation: 'CONFIRM_GOAL_RESPONSIBILITY',
  goalId,
  goalVersion: 1,
  expectedCaseVersion: 2147483647,
  responsibility: '  我的任务  保留原文。\n',
};

const retract = {
  operation: 'RETRACT_GOAL_RESPONSIBILITY',
  assertionId,
  idempotencyKey: 'retract-123',
};

const receipt = {
  operation: confirm.operation,
  participationId,
  goalId,
  basisGoalVersion: 1,
  assertionId,
  recordedAt: '2026-12-01T10:00:00.000Z',
};

describe('§2 participation Goal responsibility transport', () => {
  it('trims only the outer whitespace and accepts either strict request arm', () => {
    expect(GoalResponsibilityParticipationRequest.parse(confirm)).toEqual({
      ...confirm,
      responsibility: '我的任务  保留原文。',
    });
    expect(GoalResponsibilityParticipationRequest.parse(retract)).toEqual(retract);
  });

  it.each([
    { ...confirm, responsibility: ' \n\t ' },
    { ...confirm, responsibility: 'x'.repeat(2001) },
    { ...confirm, goalVersion: 0 },
    { ...confirm, goalVersion: '1' },
    { ...confirm, expectedCaseVersion: 1.5 },
    { ...confirm, expectedCaseVersion: 2147483648 },
    { ...confirm, goalId: 'not-a-uuid' },
    { ...confirm, idempotencyKey: 'short' },
    { ...confirm, idempotencyKey: 'x'.repeat(129) },
    { ...confirm, authorPersonId: participationId },
    { ...confirm, privateMessageId: assertionId },
    { ...confirm, consentGranted: true },
    { ...retract, responsibility: 'replacement' },
    { ...retract, supersedesId: assertionId },
    { ...retract, operation: 'UNKNOWN', content: 'old private reply' },
    { content: 'old private reply' },
  ])('rejects invalid responsibility transport %#', (request) => {
    expect(GoalResponsibilityParticipationRequest.safeParse(request).success).toBe(false);
  });

  it('returns strict, content-free receipts with a separate retracted assertion reference', () => {
    expect(GoalResponsibilityParticipationReceipt.parse(receipt)).toEqual(receipt);
    const retracted = {
      ...receipt,
      operation: retract.operation,
      assertionId: retractionId,
      retractedAssertionId: assertionId,
    };
    expect(GoalResponsibilityParticipationReceipt.parse(retracted)).toEqual(retracted);
    for (const invalid of [
      { ...receipt, responsibility: 'private' },
      { ...receipt, retractedAssertionId: assertionId },
      { ...receipt, basisGoalVersion: 2147483648 },
      { ...receipt, recordedAt: 'today' },
      { ...receipt, participationId: 'unknown' },
      { ...receipt, operation: retract.operation },
    ]) {
      expect(GoalResponsibilityParticipationReceipt.safeParse(invalid).success).toBe(false);
    }
  });

  it('keeps the legacy reply and receipt separate from the new discriminators', () => {
    const legacyRequest = { content: ' private reply ' };
    expect(CreateParticipationResponseRequest.parse(legacyRequest)).toEqual(legacyRequest);
    expect(CreateParticipationResponseRequest.safeParse({
      ...legacyRequest,
      operation: 'UNKNOWN',
    }).success).toBe(false);
    const legacyReceipt = {
      id: assertionId,
      caseId: goalId,
      authorPersonId: retractionId,
      participationId,
      content: legacyRequest.content,
      createdAt: receipt.recordedAt,
    };
    expect(ParticipationResponseDto.parse(legacyReceipt)).toEqual(legacyReceipt);
    expect(GoalResponsibilityParticipationReceipt.safeParse(legacyReceipt).success).toBe(false);
  });
});
