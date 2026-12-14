import { describe, expect, it } from 'vitest';
import { registerCaregiverReviewCompleteFixture } from '../support/caregiver-review-complete-fixture.js';

describe('039 maintenance entry', () => {
  const fixture = registerCaregiverReviewCompleteFixture();

  it('recognizes the command but cannot infer stable conditions from a missing observation', async () => {
    const f = await fixture.activeFixture();
    const { review } = await fixture.open(f);
    const before = await fixture.effects(f);
    expect(before.kase.phase).toBe('REVIEW');
    expect(before.reviews[0].protective_condition_observations).toEqual([]);
    const command = {
      operation: 'ENTER_MAINTENANCE', planVersionId: f.plan.id,
      review: { id: review.id, version: 1 },
      sourceRefs: [{ type: 'DIALOGUE_MESSAGE', id: f.messageId }],
    };
    const result = await fixture.mutate(f, command, fixture.headers(f, review.caseVersion));
    const after = await fixture.effects(f);
    expect(after.kase).toEqual(before.kase);
    expect(after.reviews).toEqual(before.reviews);
    expect(result.statusCode, result.body).toBe(409);
  });
});
