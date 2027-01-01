import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { CreateCaseMessageRequest } from '@xiaoshuyin/contracts';

const body = {
  mode: 'CURRENT_GOAL_OBSERVATION', expectedCaseVersion: 7,
  formulationId: randomUUID(), formulationVersion: 1,
  goalId: randomUUID(), goalVersion: 3,
  content: '  睡前谈安排时，我停下了两次。\n📝  ',
  selection: { action: 'RECORD_IF_NONE' },
};

it('accepts only a purpose-specific new original for the seen current Goal', () => {
  for (const selection of [body.selection, { action: 'REPLACE_PENDING', expectedSelectionToken: randomUUID() }]) {
    expect(CreateCaseMessageRequest.parse({ ...body, selection })).toEqual({ ...body, selection });
  }
  for (const input of [
    { ...body, messageId: randomUUID() }, { ...body, actorPersonId: randomUUID() },
    { ...body, formulationVersion: 0 }, { ...body, goalId: undefined }, { ...body, goalVersion: 1.25 },
    { ...body, selection: { action: 'REPLACE_PENDING' } },
    { ...body, selection: { ...body.selection, expectedSelectionToken: randomUUID() } },
    { ...body, content: '  \n' }, { ...body, content: '\u0000' }, { ...body, content: '\uD800' },
    { ...body, content: 'a'.repeat(8001) },
  ]) expect(CreateCaseMessageRequest.safeParse(input).success).toBe(false);
  for (const legacy of [
    { content: body.content }, { mode: 'DIALOGUE', content: body.content },
    { mode: 'FIRST_GOAL_BASELINE', formulationId: body.formulationId, formulationVersion: 1, expectedCaseVersion: 7, content: body.content },
    { mode: 'INITIAL_PROBLEM_STATEMENT', expectedCaseVersion: 7, source: 'SELF_STATEMENT', submission: { kind: 'CASE_SCOPED' }, content: body.content },
  ]) expect(CreateCaseMessageRequest.parse(legacy)).toEqual(legacy);
});
