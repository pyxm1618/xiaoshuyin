import { randomUUID } from 'node:crypto';
import { recordObservation } from '@xiaoshuyin/domain';
import { withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import { auth, login } from '../setup/api.js';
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

  async function eligible() {
    const f = await fixture.activeFixture();
    const { review } = await fixture.open(f);
    const guardian = await fixture.admin.query('UPDATE person_compliance_profiles SET guardian_person_id=$1 WHERE person_id=$2 AND guardian_person_id IS NULL',
      [f.manager.personId, f.childId]);
    expect(guardian.rowCount).toBe(1);
    const observation = await withRlsTransaction(fixture.pool,
      { ...f.manager, familyId: f.familyId, purpose: 'FAMILY_MANAGEMENT' }, tx => recordObservation(tx, {
        familyId: f.familyId, caseId: f.caseId, actorAccountId: f.manager.accountId,
        actorPersonId: f.manager.personId, purpose: 'FAMILY_MANAGEMENT',
      }, {
        subjectPersonId: f.childId, sourcePersonId: f.manager.personId, sourceKind: 'GUARDIAN_OBSERVATION',
        occurredTimeState: 'UNKNOWN', confirmationStatus: 'UNCONFIRMED',
        observationCode: 'test_only.maintenance.' + randomUUID(),
        value: { state: 'KNOWN', type: 'NUMBER', valueNumber: 8, unit: 'hours' },
      }));
    const ref = { type: 'OBSERVATION', id: observation.id };
    const maintenance = {
      stableConditions: ['合成保护条件'], retainedPractices: ['保留原约定'],
      checkpoints: [new Date(Date.now() + 86400000).toISOString()],
      relapseSignals: ['合成复发信号'], reentryConditions: ['按约定重新评估'],
    };
    f.authority.ruleExpiry = new Date(Date.now() + 60000).toISOString();
    f.authority.transformRule = (result, input) => {
      expect(input.request.operation).toBe('ENTER_MAINTENANCE');
      expect(input.currentSources).toContainEqual(expect.objectContaining({ ref, observationValueState: 'KNOWN' }));
      return { ...result, action: 'MAINTENANCE', actionSupport: 'PROTECTED_IMPROVEMENT',
        outcomeCandidate: 'IMPROVED', protectiveConditionObservations: [ref], maintenance };
    };
    const body = { operation: 'ENTER_MAINTENANCE', planVersionId: f.plan.id,
      review: { id: review.id, version: 1 }, sourceRefs: [ref] };
    return { f, review, body, maintenance, headers: fixture.headers(f, review.caseVersion) };
  }

  it('enters once from the signed review and reads the same private record after login', async () => {
    const { f, review, body, maintenance, headers } = await eligible();
    const result = await fixture.mutate(f, body, headers);
    expect(result.statusCode, result.body).toBe(200);
    const receipt = result.json();
    expect(receipt).toMatchObject({ ...maintenance, planVersionId: f.plan.id, version: 1,
      review: { id: review.id, version: 2 }, caseVersion: review.caseVersion + 1 });
    const replay = await fixture.mutate(f, body, headers);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(receipt);
    const after = await fixture.effects(f);
    expect(after.kase).toMatchObject({ phase: 'MAINTENANCE', status: 'OPEN', is_primary: true, version: receipt.caseVersion });
    expect(after.reviews).toHaveLength(2);
    expect(after.reviews[1].next_action).toBe('MAINTENANCE');
    const session = await login(fixture.api, f.signInCode);
    const read = await fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=MAINTENANCE&planVersionId=${f.plan.id}`,
      headers: auth(session.token) });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toEqual(receipt);
    expect(read.headers['cache-control']).toBe('no-store');
  });

  it('denies both current read and replay after loss of guardian scope', async () => {
    const { f, body, headers } = await eligible();
    expect((await fixture.mutate(f, body, headers)).statusCode).toBe(200);
    const revoked = await fixture.admin.query(
      'UPDATE person_compliance_profiles SET guardian_person_id=NULL WHERE person_id=$1 AND guardian_person_id=$2',
      [f.childId, f.manager.personId]);
    expect(revoked.rowCount).toBe(1);
    const session = await login(fixture.api, f.signInCode);
    const read = await fixture.request({ url: `/api/v1/cases/${f.caseId}/reviews?view=MAINTENANCE&planVersionId=${f.plan.id}`,
      headers: auth(session.token) });
    expect(read.statusCode).toBe(404);
    expect((await fixture.mutate(f, body, { ...headers, ...auth(session.token) })).statusCode).toBe(404);
  });

  it('serializes racing identical keys and rejects caller-supplied conclusions', async () => {
    const { f, body, headers, maintenance } = await eligible();
    expect((await fixture.mutate(f, { ...body, maintenance }, headers)).statusCode).toBe(422);
    const [first, second] = await Promise.all([fixture.mutate(f, body, headers), fixture.mutate(f, body, headers)]);
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(first.json()).toEqual(second.json());
    expect((await fixture.effects(f)).reviews).toHaveLength(2);
  });

  it('rolls back the entire transition if the command receipt is missing', async () => {
    const { f, body, headers } = await eligible();
    const before = await fixture.effects(f);
    const name = 'omit_receipt_' + randomUUID().replaceAll('-', '');
    await fixture.admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER ${name} BEFORE INSERT ON public.idempotency_keys FOR EACH ROW
      WHEN (NEW.command_type='CASE_ENTER_MAINTENANCE' AND NEW.actor_account_id='${f.manager.accountId}'::uuid)
      EXECUTE FUNCTION public.${name}()`);
    try {
      const denied = await fixture.mutate(f, body, headers);
      expect(denied.statusCode, denied.body).toBe(409);
      expect(denied.json().code).toBe('REVIEW_EVIDENCE_UNVERIFIED');
      expect(await fixture.effects(f)).toEqual(before);
    } finally {
      await fixture.admin.query(`DROP TRIGGER ${name} ON public.idempotency_keys; DROP FUNCTION public.${name}()`);
    }
    expect((await fixture.mutate(f, body, headers)).statusCode).toBe(200);
  });
});
