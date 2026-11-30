import { describe, expect, it } from 'vitest';
import {
  buildA200401RecordMarker,
  buildA2010DownstreamBoundary,
  buildSolutionSummaryArtifactData,
  buildTimelineArtifactData,
  initialA1001Projection,
  resolveDigitalUseRuntimeNode,
} from '@xiaoshuyin/scenes/digital-use';

describe('T1206 Scene runtime pure primitives', () => {
  it('consumes the Slice 11 manifest and never promotes A200401 to a node', () => {
    expect(resolveDigitalUseRuntimeNode('A1001').nodeCode).toBe('A1001');
    expect(() => resolveDigitalUseRuntimeNode('A200401')).toThrow('SCENE_NODE_NOT_FOUND');
    expect(initialA1001Projection()).toMatchObject({
      scenePackageVersion:'v1', nodeCode:'A1001', status:'AVAILABLE', revision:1,
    });
  });

  it('builds A200401 only as a record marker backed by Evidence refs', () => {
    expect(buildA200401RecordMarker([
      {type:'OBSERVATION',id:'00000000-0000-7000-8000-000000000001'},
    ])).toEqual({
      type:'RECORD_MARKER',
      markerCode:'A200401',
      evidenceRefs:[{type:'OBSERVATION',id:'00000000-0000-7000-8000-000000000001'}],
    });
    expect(() => buildA200401RecordMarker([])).toThrow('SCENE_RESPONSE_INVALID');
  });

  it('builds timeline artifact data without scheduler or delivery truth', () => {
    const data=buildTimelineArtifactData({chosenDate:'2026-12-01'});
    expect(data).toMatchObject({
      timeline:{chosenDate:'2026-12-01'},
      followUpBasis:{
        kind:'DRAFT_ONLY',
        schedulerCreated:false,
        notificationScheduled:false,
        notificationDelivered:false,
      },
    });
  });

  it.each([
    {},
    { undecided: false },
    { cadence: 'weekly', note: 'we plan to discuss it' },
    { reviewDate: true },
    { reviewDate: '2026-02-30' },
    { reviewDate: 'next week' },
    { allianceCommunicationDays: 0 },
    { allianceCommunicationDays: 1.5 },
    { unrelatedNumber: 30 },
  ])('requires an actual date or task duration in %j', (timeline) => {
    expect(() => buildTimelineArtifactData(timeline)).toThrow('SCENE_RESPONSE_INVALID');
  });

  it('rejects a historical summary source without an interpretable timeline', () => {
    expect(() => buildSolutionSummaryArtifactData({
      timelineArtifactId: 'artifact-1',
      timelineData: { timeline: { undecided: false } },
    })).toThrow('SCENE_RESPONSE_INVALID');
  });

  it('summarizes the recorded time for each parallel path in family-facing text', () => {
    const result = buildSolutionSummaryArtifactData({
      timelineArtifactId: 'artifact-1',
      timelineData: buildTimelineArtifactData({
        allianceCommunicationDays: 6,
        contractPreparationDays: 2,
        reviewDate: '2026-12-01',
      }),
    });
    expect(result.document).toMatchObject({
      title: '手机使用方案总结',
      timing: [
        { label: '与家庭成员沟通', time: '6 天' },
        { label: '准备制订手机使用合约', time: '2 天' },
        { label: '回顾日期', time: '2026-12-01' },
      ],
      nextSteps: [
        { nodeCode: 'A3000', title: '建立家庭使用手机联盟' },
        { nodeCode: 'A4001', title: '制订手机使用合约' },
      ],
      reminderNote: expect.stringContaining('尚未安排提醒'),
    });
  });

  it('builds A2010 summary with truthful downstream-unavailable boundary', () => {
    const data=buildSolutionSummaryArtifactData({
      timelineArtifactId:'artifact-1',
      timelineData:{chosenDate:'2026-12-01'},
    });
    expect(data).toMatchObject({
      activation:{activePlan:false,interventionActive:false,executionActive:false},
      downstream:{
        routeIntent:'A3000', available:false,
        reasonCode:'DOWNSTREAM_RUNTIME_UNAVAILABLE',
      },
    });
    expect(buildA2010DownstreamBoundary().available).toBe(false);
  });
});
