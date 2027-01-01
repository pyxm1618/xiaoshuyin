import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const {
  getSceneNodeState,
  listCurrentSceneEvidenceStatements,
  listFormulationAccessibleEvidenceRefs,
  readDigitalUseAssessmentTarget,
  getCaseById,
  resolveEvidenceRefs,
  resolveActiveCaseParticipantPersonIds,
  getComplianceProfileForGate,
  prepareProblemFormulationInTransaction,
  presentProblemFormulationInTransaction,
} = vi.hoisted(() => ({
  getSceneNodeState: vi.fn(),
  listCurrentSceneEvidenceStatements: vi.fn(),
  listFormulationAccessibleEvidenceRefs: vi.fn(),
  readDigitalUseAssessmentTarget: vi.fn(),
  getCaseById: vi.fn(),
  resolveEvidenceRefs: vi.fn(),
  resolveActiveCaseParticipantPersonIds: vi.fn(),
  getComplianceProfileForGate: vi.fn(),
  prepareProblemFormulationInTransaction: vi.fn(),
  presentProblemFormulationInTransaction: vi.fn(),
}));

vi.mock('@xiaoshuyin/domain', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xiaoshuyin/domain')>();
  return {
    ...actual,
    getSceneNodeState,
    listCurrentSceneEvidenceStatements,
    listFormulationAccessibleEvidenceRefs,
    readDigitalUseAssessmentTarget,
    getCaseById,
    resolveEvidenceRefs,
    resolveActiveCaseParticipantPersonIds,
  };
});

vi.mock('@xiaoshuyin/compliance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xiaoshuyin/compliance')>();
  return { ...actual, getComplianceProfileForGate };
});

vi.mock('../../apps/server/api/src/services/problem-formulations.js', () => ({
  prepareProblemFormulationInTransaction,
  presentProblemFormulationInTransaction,
}));

import {
  buildDigitalUseProblemFormulationCandidate,
  presentDigitalUseProblemFormulationInTransaction,
} from '../../apps/server/api/src/services/digital-use-problem-formulation.js';

const caseId = '00000000-0000-7000-8000-000000000004';
const actorPersonId = '00000000-0000-7000-8000-000000000002';
const carrierId = '00000000-0000-7000-8000-000000000010';

function row(id: string, code: string, value: unknown) {
  return {
    id,
    family_id: '00000000-0000-7000-8000-000000000003',
    case_id: caseId,
    subject_person_id: actorPersonId,
    source_person_id: actorPersonId,
    content: `DUA:v1:${code}:${JSON.stringify(value)}`,
    confirmation_status: 'UNCONFIRMED',
    conflict_group_id: null,
    recorded_at: new Date('2026-11-13T00:00:00.000Z'),
  };
}

describe('T1216 Digital Use Problem Formulation handoff', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSceneNodeState.mockResolvedValue({
      input_refs: [{ type: 'DIALOGUE_MESSAGE', id: carrierId }],
    });
    listFormulationAccessibleEvidenceRefs.mockImplementation(async (_tx, _caseId, refs) => refs);
    readDigitalUseAssessmentTarget.mockResolvedValue(actorPersonId);
    getCaseById.mockResolvedValue({ created_by_person_id: actorPersonId });
    resolveActiveCaseParticipantPersonIds.mockResolvedValue([]);
    getComplianceProfileForGate.mockResolvedValue(null);
    prepareProblemFormulationInTransaction.mockResolvedValue({
      mandatoryDependencyRefs: [],
    });
    resolveEvidenceRefs.mockImplementation(async (_tx, _caseId, refs) => ({
      missing: [],
      members: new Map(refs.map((ref: { type: string; id: string }) => [
        `${ref.type}:${ref.id.toLowerCase()}`,
        {
          ref,
          kind: ref.type,
          caseId,
          familyId: '00000000-0000-7000-8000-000000000003',
          personIds: [actorPersonId],
          usable: true,
          unknownState: null,
          conflictGroupId: null,
          assertionKind: ref.type === 'ASSERTION' ? 'STATEMENT' : null,
          confirmationStatus: ref.type === 'ASSERTION' ? 'UNCONFIRMED' : null,
        },
      ])),
    }));
  });

  it('preserves carrier, current Evidence and nonmaterial Unknown without inventing facts', async () => {
    listCurrentSceneEvidenceStatements.mockResolvedValue([
      row('00000000-0000-7000-8000-000000000011', 'a1001.impact.sleep', {
        state: 'KNOWN', impacted: true,
      }),
      row('00000000-0000-7000-8000-000000000012', 'a1001.impact.study_or_necessary_affairs', {
        state: 'UNKNOWN',
      }),
      row('00000000-0000-7000-8000-000000000013', '01002.emotion', {
        state: 'KNOWN', selections: ['C'],
      }),
      row('00000000-0000-7000-8000-000000000014', '01003.family_relationship', {
        state: 'KNOWN', selection: 'A',
      }),
    ]);

    const result = await buildDigitalUseProblemFormulationCandidate({} as never, {
      actor: {
        accountId: '00000000-0000-7000-8000-000000000001',
        personId: actorPersonId,
      },
      familyId: '00000000-0000-7000-8000-000000000003',
      caseId,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const sleepRef = { type: 'ASSERTION', id: '00000000-0000-7000-8000-000000000011' };
    expect(result.content.primaryProblem.text).toContain('睡眠');
    expect(result.content.primaryProblem.evidenceRefs).toContainEqual(sleepRef);
    expect(result.content.keyFactors).toEqual(
      expect.arrayContaining([expect.objectContaining({
        text: expect.stringContaining('睡眠'),
        evidenceRefs: [sleepRef],
      })])
    );
    expect(result.content.alternativeExplanations[0]?.text).toContain('情绪变化');
    expect(result.content.alternativeExplanations[0]?.text).toContain('学习压力');
    expect(result.content.reassessmentConditions).not.toHaveLength(0);
    expect(result.content.exitConditions).not.toHaveLength(0);
    expect(result.content.unknowns).toContainEqual({
      topic: 'a1001.impact.study_or_necessary_affairs',
      state: 'UNKNOWN',
      evidenceRefs: [],
    });
    expect(result.content.evidenceRefs).toContainEqual({
      type: 'DIALOGUE_MESSAGE',
      id: carrierId,
    });
    expect(result.content.dependencyRefs).toContainEqual({
      type: 'PACKAGE',
      key: 'DIGITAL_USE',
      version: 'v1',
    });
    expect(prepareProblemFormulationInTransaction).toHaveBeenCalledTimes(1);
    expect(prepareProblemFormulationInTransaction.mock.calls[0]![1]).toMatchObject({
      familyId: '00000000-0000-7000-8000-000000000003',
      caseId,
      content: {
        dependencyRefs: [],
      },
    });
  });

  it('FND-REM-005: preserves NOT_APPLICABLE as an unknown-like formulation item', async () => {
    listCurrentSceneEvidenceStatements.mockResolvedValue([
      row('00000000-0000-7000-8000-000000000015', 'a1001.impact.sleep', {
        state: 'NOT_APPLICABLE',
      }),
      row('00000000-0000-7000-8000-000000000016', '01002.emotion', {
        state: 'KNOWN', selections: ['A'],
      }),
    ]);

    const result = await buildDigitalUseProblemFormulationCandidate({} as never, {
      actor: {
        accountId: '00000000-0000-7000-8000-000000000001',
        personId: actorPersonId,
      },
      familyId: '00000000-0000-7000-8000-000000000003',
      caseId,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content.unknowns).toContainEqual({
      topic: 'a1001.impact.sleep',
      state: 'NOT_APPLICABLE',
      evidenceRefs: [],
    });
  });

  it('fails closed on contradictory current Evidence instead of choosing one side', async () => {
    listCurrentSceneEvidenceStatements.mockResolvedValue([
      row('00000000-0000-7000-8000-000000000021', '01002.emotion', {
        state: 'KNOWN', selections: ['A'],
      }),
      row('00000000-0000-7000-8000-000000000022', '01002.emotion', {
        state: 'KNOWN', selections: ['B'],
      }),
    ]);

    await expect(buildDigitalUseProblemFormulationCandidate({} as never, {
      actor: {
        accountId: '00000000-0000-7000-8000-000000000001',
        personId: actorPersonId,
      },
      familyId: '00000000-0000-7000-8000-000000000003',
      caseId,
    })).resolves.toEqual({
      ok: false,
      reasonCode: 'PROBLEM_FORMULATION_EVIDENCE_CONFLICT',
    });
  });

  it('blocks a contested functional dimension only when no other dimension independently supports continuing', async () => {
    const impactRows = [
      row('00000000-0000-7000-8000-000000000035', 'a1001.impact.sleep', {
        state: 'KNOWN', impacted: true,
      }),
      row('00000000-0000-7000-8000-000000000036', 'a1001.impact.sleep', {
        state: 'KNOWN', impacted: false,
      }),
    ];
    const input = {
      actor: {
        accountId: '00000000-0000-7000-8000-000000000001',
        personId: actorPersonId,
      },
      familyId: '00000000-0000-7000-8000-000000000003',
      caseId,
    };
    listCurrentSceneEvidenceStatements.mockResolvedValueOnce(impactRows);
    await expect(buildDigitalUseProblemFormulationCandidate({} as never, input)).resolves.toEqual({
      ok: false,
      reasonCode: 'PROBLEM_FORMULATION_EVIDENCE_CONFLICT',
    });

    const study = row('00000000-0000-7000-8000-000000000037', 'a1001.impact.study_or_necessary_affairs', {
      state: 'KNOWN', impacted: true,
    });
    listCurrentSceneEvidenceStatements.mockResolvedValueOnce([...impactRows, study]);
    const result = await buildDigitalUseProblemFormulationCandidate({} as never, input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content.conflicts[0]?.evidenceRefs).toEqual(
      impactRows.map(({ id }) => ({ type: 'ASSERTION', id }))
    );
    expect(result.content.keyFactors[0]?.evidenceRefs).toEqual([{ type: 'ASSERTION', id: study.id }]);
  });

  it('keeps an independent factor when a different dimension cannot be supported', async () => {
    const sleep = row('00000000-0000-7000-8000-000000000041', 'a1001.impact.sleep', {
      state: 'KNOWN', impacted: true,
    });
    const privateSleep = row('00000000-0000-7000-8000-000000000042', 'a1001.impact.sleep', {
      state: 'KNOWN', impacted: false,
    });
    const study = row('00000000-0000-7000-8000-000000000043', 'a1001.impact.study_or_necessary_affairs', {
      state: 'KNOWN', impacted: true,
    });
    const duration = row('00000000-0000-7000-8000-000000000044', 'a1001.duration.total_auxiliary', {
      state: 'KNOWN', minutesPerDay: 360,
    });
    const privateDuration = row('00000000-0000-7000-8000-000000000045', 'a1001.duration.total_auxiliary', {
      state: 'KNOWN', minutesPerDay: 120,
    });
    const input = {
      actor: { accountId: '00000000-0000-7000-8000-000000000001', personId: actorPersonId },
      familyId: '00000000-0000-7000-8000-000000000003',
      caseId,
    };
    listFormulationAccessibleEvidenceRefs.mockImplementation(async (_tx, _case, refs) =>
      refs.filter(({ id }: { id: string }) => id !== privateSleep.id && id !== privateDuration.id)
    );

    listCurrentSceneEvidenceStatements.mockResolvedValueOnce([sleep, privateSleep, study, duration, privateDuration]);
    const result = await buildDigitalUseProblemFormulationCandidate({} as never, input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content.keyFactors).toHaveLength(1);
    expect(result.content.keyFactors[0]?.evidenceRefs).toEqual([{ type: 'ASSERTION', id: study.id }]);
    expect(result.content.primaryProblem.text).not.toContain('睡眠');
    expect(result.content.conflicts).toEqual([]);
    expect(result.content.evidenceRefs).toEqual([
      { type: 'ASSERTION', id: study.id }, { type: 'DIALOGUE_MESSAGE', id: carrierId },
    ]);

    listCurrentSceneEvidenceStatements.mockResolvedValueOnce([sleep, privateSleep]);
    await expect(buildDigitalUseProblemFormulationCandidate({} as never, input)).resolves.toEqual({
      ok: false,
      reasonCode: 'PROBLEM_FORMULATION_EVIDENCE_UNRESOLVED',
    });
  });

  it('preserves both reported durations when independently reported sleep impact supports continuing', async () => {
    const shortReport = row('00000000-0000-7000-8000-000000000021', 'a1001.duration.total_auxiliary', {
      state: 'KNOWN', minutesPerDay: 90,
    });
    const longReport = row('00000000-0000-7000-8000-000000000022', 'a1001.duration.total_auxiliary', {
      state: 'KNOWN', minutesPerDay: 180,
    });
    const sleepReport = row('00000000-0000-7000-8000-000000000023', 'a1001.impact.sleep', {
      state: 'KNOWN', impacted: true,
    });
    listCurrentSceneEvidenceStatements.mockResolvedValue([shortReport, longReport, sleepReport]);

    const result = await buildDigitalUseProblemFormulationCandidate({} as never, {
      actor: {
        accountId: '00000000-0000-7000-8000-000000000001',
        personId: actorPersonId,
      },
      familyId: '00000000-0000-7000-8000-000000000003',
      caseId,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content.conflicts).toEqual([{
      topic: expect.stringMatching(/总时长.*90 分钟.*180 分钟/),
      evidenceRefs: [
        { type: 'ASSERTION', id: shortReport.id },
        { type: 'ASSERTION', id: longReport.id },
      ],
    }]);
    expect(result.content.primaryProblem.evidenceRefs).toContainEqual({
      type: 'ASSERTION', id: sleepReport.id,
    });
    expect(result.content.primaryProblem.evidenceRefs).not.toContainEqual({
      type: 'ASSERTION', id: shortReport.id,
    });
  });

  it('uses the Slice 8 owner-computed mandatory dependency set without recomputing it', async () => {
    listCurrentSceneEvidenceStatements.mockResolvedValue([
      row('00000000-0000-7000-8000-000000000025', 'a1001.impact.sleep', {
        state: 'KNOWN', impacted: true,
      }),
    ]);
    prepareProblemFormulationInTransaction.mockResolvedValueOnce({
      mandatoryDependencyRefs: [
        {
          type: 'CONSENT',
          id: '00000000-0000-7000-8000-000000000026',
          version: 3,
        },
      ],
    });

    const result = await buildDigitalUseProblemFormulationCandidate({} as never, {
      actor: {
        accountId: '00000000-0000-7000-8000-000000000001',
        personId: actorPersonId,
      },
      familyId: '00000000-0000-7000-8000-000000000003',
      caseId,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content.dependencyRefs).toContainEqual({
      type: 'CONSENT',
      id: '00000000-0000-7000-8000-000000000026',
      version: 3,
    });
    expect(result.content.dependencyRefs).toContainEqual({
      type: 'PACKAGE',
      key: 'DIGITAL_USE',
      version: 'v1',
    });
  });

  it('delegates presentation to the Slice 8 caller-owned seam and never writes formulation SQL', async () => {
    listCurrentSceneEvidenceStatements.mockResolvedValue([
      row('00000000-0000-7000-8000-000000000031', 'a1001.impact.sleep', {
        state: 'KNOWN', impacted: true,
      }),
    ]);
    presentProblemFormulationInTransaction.mockResolvedValue({
      status: 200,
      body: { caseVersion: 9, current: { version: 1 } },
      etag: '"case-v9"',
    });

    const result = await presentDigitalUseProblemFormulationInTransaction({} as never, {
      actor: {
        accountId: '00000000-0000-7000-8000-000000000001',
        personId: actorPersonId,
      },
      familyId: '00000000-0000-7000-8000-000000000003',
      caseId,
      nodeCode: '01003',
      expectedCaseVersion: 8,
      outerIdempotencyKey: '01234567-slice12-node-key',
    });

    expect(result).toEqual({ kind: 'PRESENTED', caseVersion: 9 });
    expect(presentProblemFormulationInTransaction).toHaveBeenCalledTimes(1);
    expect(presentProblemFormulationInTransaction.mock.calls[0]![1]).toMatchObject({
      caseId,
      expectedCaseVersion: 8,
      content: {
        primaryProblem: {
          text: expect.stringContaining('睡眠'),
        },
      },
    });

    const source = readFileSync(
      new URL('../../apps/server/api/src/services/digital-use-problem-formulation.ts', import.meta.url),
      'utf8'
    );
    expect(source).not.toMatch(/INSERT\s+INTO\s+problem_formulations/i);
    expect(source).not.toMatch(/UPDATE\s+problem_formulations/i);
  });
});

it('M1 deterministic current-source construction is not a first-PRESENT authorization or proof', async () => {
  const {buildDigitalUseProblemFormulationRecheckDraft,analyzeCurrentEvidence,isLiveDeterministicPrimary} =
    await import('../../apps/server/api/src/services/digital-use-problem-formulation.js');
  const context={
    actor:{accountId:'00000000-0000-7000-8000-000000000001',personId:actorPersonId},
    familyId:'00000000-0000-7000-8000-000000000003',caseId,
  };
  // Pure fixture content is NOT authorized Evidence. The caller of the future
  // recheck supplier must first select authorized exact source IDs, without
  // reading unrelated or inaccessible DUA answer bodies.
  const r=(selection:string)=>[
    row('00000000-0000-7000-8000-000000000011','a1001.impact.sleep',{state:'KNOWN',impacted:true}),
    row('00000000-0000-7000-8000-000000000013','01002.emotion',{state:'KNOWN',selections:['A']}),
    row('00000000-0000-7000-8000-000000000014','01003.family_relationship',{state:'KNOWN',selection})
  ];
  prepareProblemFormulationInTransaction.mockClear();
  presentProblemFormulationInTransaction.mockClear();
  listCurrentSceneEvidenceStatements.mockClear();
  const make=(selection:string)=>{
    const rows=r(selection);
    const analysis=analyzeCurrentEvidence(rows);
    if(!analysis.ok)throw new Error('unexpected fixture failure');
    const carrier={type:'DIALOGUE_MESSAGE' as const,id:carrierId};
    return buildDigitalUseProblemFormulationRecheckDraft({ok:true,carrier, refs:[
      carrier,...rows.map(({id})=>({type:'ASSERTION' as const,id}))
    ],analysis});
  };
  const a=make('A'),b=make('B');
  expect(b.alternativeExplanations[0].text).not.toBe(a.alternativeExplanations[0].text);
  expect(b.primaryProblem).toEqual(a.primaryProblem);
  expect(b.dependencyRefs).toEqual([{type:'PACKAGE',key:'DIGITAL_USE',version:'v1'}]);
  expect(prepareProblemFormulationInTransaction).not.toHaveBeenCalled();
  expect(presentProblemFormulationInTransaction).not.toHaveBeenCalled();
  expect(listCurrentSceneEvidenceStatements).not.toHaveBeenCalled();
  expect(isLiveDeterministicPrimary({} as never,{...context,content:b},b.primaryProblem.text)).toBe(false);
});
