import { describe, expect, it } from 'vitest';
import {
  FAMILY_MEMORY_A1001_SLEEP_PREFIX,
  FAMILY_MEMORY_A_AUDIENCE,
  FAMILY_MEMORY_A_PURPOSE,
  FamilyMemoryError,
  buildA1001SleepMemoryCandidate,
  buildFamilyMemoryAdmissionKey,
  buildFamilyMemoryIdentityKey,
  deriveFamilyMemoryId,
  parseA1001SleepImpactContent,
} from '@xiaoshuyin/domain';
import {
  technicalSleepSourceContent,
  technicalUnresolvedSleepSourceContent,
} from '../support/family-memory-technical-scope.js';

const UUID_V5 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(FamilyMemoryError);
    expect((error as FamilyMemoryError).code).toBe(code);
    return;
  }
  throw new Error(`expected FamilyMemoryError ${code}`);
}

describe('Slice 34 A-TECH-v1 closed candidate', () => {
  it('parses only the exact canonical A1001 sleep-impact field', () => {
    expect(FAMILY_MEMORY_A1001_SLEEP_PREFIX).toBe('DUA:v1:a1001.impact.sleep:');

    expect(parseA1001SleepImpactContent(technicalSleepSourceContent(true))).toEqual({
      semanticType: 'REPORTED_SLEEP_IMPACT',
      state: 'KNOWN',
      impacted: true,
      reportSemantics: 'UNCONFIRMED',
      occurrenceTimeState: 'UNKNOWN',
    });
    expect(parseA1001SleepImpactContent(technicalSleepSourceContent(false))).toEqual({
      semanticType: 'REPORTED_SLEEP_IMPACT',
      state: 'KNOWN',
      impacted: false,
      reportSemantics: 'UNCONFIRMED',
      occurrenceTimeState: 'UNKNOWN',
    });
    expect(parseA1001SleepImpactContent(technicalUnresolvedSleepSourceContent('UNKNOWN'))).toEqual({
      semanticType: 'REPORTED_SLEEP_IMPACT',
      state: 'UNKNOWN',
      reportSemantics: 'UNCONFIRMED',
      occurrenceTimeState: 'UNKNOWN',
    });
  });

  it('derives a usable Memory candidate only from a KNOWN report', () => {
    const candidate = buildA1001SleepMemoryCandidate(technicalSleepSourceContent(true));
    expect(candidate).toMatchObject({ state: 'KNOWN', impacted: true });
    expect(Object.isFrozen(candidate)).toBe(true);

    for (const state of ['UNKNOWN', 'NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE'] as const) {
      expectCode(
        () => buildA1001SleepMemoryCandidate(technicalUnresolvedSleepSourceContent(state)),
        'FAMILY_MEMORY_SOURCE_UNRESOLVED'
      );
    }
  });

  it('rejects naked IDs, other fields, free text, malformed JSON and false Facts', () => {
    expectCode(
      () => parseA1001SleepImpactContent('2f1c8b7d-04f4-4cf5-9f71-7b4f4f96a3e1'),
      'FAMILY_MEMORY_SOURCE_NOT_A1001_SLEEP'
    );
    expectCode(
      () => parseA1001SleepImpactContent('DUA:v1:a1001.impact.study_or_necessary_affairs:{"state":"KNOWN","impacted":true}'),
      'FAMILY_MEMORY_SOURCE_NOT_A1001_SLEEP'
    );
    expectCode(
      () => parseA1001SleepImpactContent(`${FAMILY_MEMORY_A1001_SLEEP_PREFIX}the child sleeps badly`),
      'FAMILY_MEMORY_SOURCE_INVALID'
    );
    expectCode(
      () => parseA1001SleepImpactContent(`${FAMILY_MEMORY_A1001_SLEEP_PREFIX}{"state":"KNOWN","impacted":true`),
      'FAMILY_MEMORY_SOURCE_INVALID'
    );
    expectCode(
      () => parseA1001SleepImpactContent(
        `${FAMILY_MEMORY_A1001_SLEEP_PREFIX}{"state":"KNOWN","impacted":true,"fact":true}`
      ),
      'FAMILY_MEMORY_SOURCE_INVALID'
    );
    expectCode(
      () => parseA1001SleepImpactContent(
        `${FAMILY_MEMORY_A1001_SLEEP_PREFIX}{"state":"KNOWN","impacted":"true"}`
      ),
      'FAMILY_MEMORY_SOURCE_INVALID'
    );
    expectCode(
      () => parseA1001SleepImpactContent(
        `${FAMILY_MEMORY_A1001_SLEEP_PREFIX}{"state":"KNOWN"}`
      ),
      'FAMILY_MEMORY_SOURCE_INVALID'
    );
    expectCode(
      () => parseA1001SleepImpactContent(
        `${FAMILY_MEMORY_A1001_SLEEP_PREFIX}{"state":"UNKNOWN","impacted":true}`
      ),
      'FAMILY_MEMORY_SOURCE_INVALID'
    );
  });

  it('keeps identity and admission bindings deterministic and scope-exact', () => {
    const base = {
      familyId: '11111111-1111-4111-8111-111111111111',
      caseId: '22222222-2222-4222-8222-222222222222',
      subjectPersonId: '33333333-3333-4333-8333-333333333333',
      reporterPersonId: '44444444-4444-4444-8444-444444444444',
      purpose: FAMILY_MEMORY_A_PURPOSE,
      audience: FAMILY_MEMORY_A_AUDIENCE,
    };
    const identity = buildFamilyMemoryIdentityKey(base);
    expect(buildFamilyMemoryIdentityKey({ ...base })).toBe(identity);
    expect(buildFamilyMemoryIdentityKey({ ...base, subjectPersonId: crypto.randomUUID() })).not.toBe(identity);
    expect(buildFamilyMemoryIdentityKey({ ...base, reporterPersonId: crypto.randomUUID() })).not.toBe(identity);
    expect(buildFamilyMemoryIdentityKey({ ...base, familyId: crypto.randomUUID() })).not.toBe(identity);
    expect(buildFamilyMemoryIdentityKey({ ...base, purpose: 'OTHER_PURPOSE' })).not.toBe(identity);
    expect(buildFamilyMemoryIdentityKey({ ...base, audience: 'OTHER_AUDIENCE' })).not.toBe(identity);

    const admission = buildFamilyMemoryAdmissionKey({
      identity,
      sourceEventId: '55555555-5555-4555-8555-555555555555',
      sourceAssertionId: '66666666-6666-4666-8666-666666666666',
    });
    expect(
      buildFamilyMemoryAdmissionKey({
        identity,
        sourceEventId: '55555555-5555-4555-8555-555555555555',
        sourceAssertionId: '66666666-6666-4666-8666-666666666666',
      })
    ).toBe(admission);
    expect(
      buildFamilyMemoryAdmissionKey({
        identity,
        sourceEventId: crypto.randomUUID(),
        sourceAssertionId: '66666666-6666-4666-8666-666666666666',
      })
    ).not.toBe(admission);

    const memoryId = deriveFamilyMemoryId(identity);
    expect(memoryId).toMatch(UUID_V5);
    expect(deriveFamilyMemoryId(identity)).toBe(memoryId);
    expect(deriveFamilyMemoryId(`${identity}|other`)).not.toBe(memoryId);
  });
});
