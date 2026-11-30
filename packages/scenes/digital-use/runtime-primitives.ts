import { digitalUseNodeManifest } from './node-manifest.js';
import { DIGITAL_USE_PACKAGE_VERSION } from './types.js';

export type RuntimeEvidenceRef = {
  type: 'DIALOGUE_MESSAGE' | 'ASSERTION' | 'OBSERVATION';
  id: string;
};
export type RuntimeSceneRef =
  | RuntimeEvidenceRef
  | { type: 'SCENE_ARTIFACT'; id: string }
  | { type: 'RECORD_MARKER'; markerCode: 'A200401'; evidenceRefs: RuntimeEvidenceRef[] };

function runtimeError(code: string): never {
  throw Object.assign(new Error(code), { code });
}

/**
 * Consume the one Slice 11 manifest; this module is never a second registry.
 */
export function resolveDigitalUseRuntimeNode(nodeCode: string) {
  if (nodeCode === 'A200401') runtimeError('SCENE_NODE_NOT_FOUND');
  const node = digitalUseNodeManifest.find((entry) => entry.nodeCode === nodeCode);
  if (!node) runtimeError('SCENE_NODE_NOT_FOUND');
  return node;
}

export function assertRuntimePackageVersion(packageVersion: string): void {
  if (packageVersion !== DIGITAL_USE_PACKAGE_VERSION) {
    runtimeError('SCENE_PACKAGE_MISMATCH');
  }
}

export function buildA200401RecordMarker(
  evidenceRefs: readonly RuntimeEvidenceRef[]
): RuntimeSceneRef {
  if (evidenceRefs.length === 0) runtimeError('SCENE_RESPONSE_INVALID');
  const seen = new Set<string>();
  for (const ref of evidenceRefs) {
    const key=`${ref.type}:${ref.id}`;
    if (seen.has(key)) runtimeError('SCENE_RESPONSE_INVALID');
    seen.add(key);
  }
  return {
    type: 'RECORD_MARKER',
    markerCode: 'A200401',
    evidenceRefs: [...evidenceRefs],
  };
}

const TIMELINE_TASKS = [
  ['alliancePrinciples', '了解家庭使用手机联盟的原则'],
  ['allianceCommunication', '与家庭成员沟通'],
  ['allianceGoalList', '制订目标清单'],
  ['allianceGoalExecution', '实施目标清单中的任务'],
  ['contractPreparation', '准备制订手机使用合约'],
  ['contractConversation', '准备与孩子沟通'],
  ['contractTools', '选择合约工具'],
  ['contractDraft', '制订手机使用合约'],
  ['contractExecution', '执行手机使用合约'],
  ['contractSupport', '应对合约执行中的常见问题'],
] as const;

const TIMELINE_DAY_FIELDS = [
  ...TIMELINE_TASKS.map(([task, label]) => [`${task}Days`, label] as const),
  ['durationDays', '预计总用时'],
] as const;

const TIMELINE_DATE_FIELDS = [
  ...TIMELINE_TASKS.map(([task, label]) => [`${task}Date`, label] as const),
  ['chosenDate', '选定日期'],
  ['startDate', '开始日期'],
  ['endDate', '结束日期'],
  ['deadlineDate', '完成期限'],
  ['reviewDate', '回顾日期'],
] as const;

const TIMELINE_FIELDS = new Set<string>([
  ...TIMELINE_DAY_FIELDS.map(([key]) => key),
  ...TIMELINE_DATE_FIELDS.map(([key]) => key),
  'note',
  'cadence',
]);

const CADENCE_LABELS = new Map([['daily', '每天'], ['weekly', '每周'], ['monthly', '每月']]);

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith('0000-')) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function isTimelineText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 500;
}

function timelineTiming(input: unknown): { label: string; time: string }[] | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const timeline = input as Record<string, unknown>;
  const timing: { label: string; time: string }[] = [];
  for (const [key, label] of TIMELINE_DAY_FIELDS) {
    if (!Object.hasOwn(timeline, key)) continue;
    const value = timeline[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null;
    timing.push({ label, time: `${value} 天` });
  }
  for (const [key, label] of TIMELINE_DATE_FIELDS) {
    if (!Object.hasOwn(timeline, key)) continue;
    const value = timeline[key];
    if (!isCalendarDate(value)) return null;
    timing.push({ label, time: value });
  }
  if (timing.length === 0 || Object.keys(timeline).some((key) => !TIMELINE_FIELDS.has(key))) return null;
  if (isCalendarDate(timeline.startDate) && isCalendarDate(timeline.endDate) &&
    timeline.endDate < timeline.startDate) return null;
  if (Object.hasOwn(timeline, 'note') && !isTimelineText(timeline.note)) return null;
  if (Object.hasOwn(timeline, 'cadence')) {
    if (!isTimelineText(timeline.cadence)) return null;
    timing.push({ label: '回顾频率', time: CADENCE_LABELS.get(timeline.cadence) ?? timeline.cadence });
  }
  return timing;
}

export const TIMELINE_REQUIRED_REASON = 'A2007_TIMELINE_REQUIRED';
export const TIMELINE_REPAIRED_REASON = 'A2007_TIMELINE_REPAIRED';

export function hasMeaningfulDigitalUseTimeline(input: unknown): boolean {
  return timelineTiming(input) !== null;
}

export function buildTimelineArtifactData(
  userTimelineInput: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  if (!hasMeaningfulDigitalUseTimeline(userTimelineInput)) {
    runtimeError('SCENE_RESPONSE_INVALID');
  }
  return Object.freeze({
    timeline: structuredClone(userTimelineInput),
    followUpBasis: {
      kind: 'DRAFT_ONLY',
      schedulerCreated: false,
      notificationScheduled: false,
      notificationDelivered: false,
    },
  });
}

export function buildSolutionSummaryArtifactData(input: {
  timelineArtifactId: string;
  timelineData: Readonly<Record<string, unknown>>;
}): Readonly<Record<string, unknown>> {
  const timeline = Object.hasOwn(input.timelineData, 'timeline')
    ? input.timelineData.timeline
    : input.timelineData;
  const timing = timelineTiming(timeline);
  if (!input.timelineArtifactId || timing === null) runtimeError('SCENE_RESPONSE_INVALID');
  return Object.freeze({
    derivedFromTimelineArtifactId: input.timelineArtifactId,
    timeline: structuredClone(input.timelineData),
    document: {
      title: '手机使用方案总结',
      introduction: '按照您填写的时间开始准备。建立家庭使用手机联盟和制订手机使用合约可以同时进行。',
      timing,
      nextSteps: [
        {
          nodeCode: 'A3000',
          title: '建立家庭使用手机联盟',
          description: '先了解家庭使用手机联盟的原则，再想想可以怎样与家人沟通。',
        },
        {
          nodeCode: 'A4001',
          title: '制订手机使用合约',
          description: '先阅读合约准备内容，再与孩子一起讨论可以试行的约定。',
        },
      ],
      reminderNote: '这些时间供您回顾计划，系统尚未安排提醒。',
    },
    activation: {
      activePlan: false,
      interventionActive: false,
      executionActive: false,
    },
    downstream: buildA2010DownstreamBoundary(),
  });
}

export function buildA2010DownstreamBoundary() {
  return Object.freeze({
    routeIntent: 'A3000',
    available: false,
    reasonCode: 'DOWNSTREAM_RUNTIME_UNAVAILABLE',
  });
}

export function validateRuntimeSceneRefs(
  refs: readonly RuntimeSceneRef[]
): boolean {
  const top = new Set<string>();
  for (const ref of refs) {
    if (ref.type === 'RECORD_MARKER') {
      if (ref.markerCode !== 'A200401' || ref.evidenceRefs.length === 0) return false;
      const nested = new Set<string>();
      for (const evidence of ref.evidenceRefs) {
        if (!evidence.id) return false;
        const key=`${evidence.type}:${evidence.id}`;
        if (nested.has(key)) return false;
        nested.add(key);
      }
      continue;
    }
    if (!ref.id) return false;
    const key=`${ref.type}:${ref.id}`;
    if (top.has(key)) return false;
    top.add(key);
  }
  return true;
}

export function initialA1001Projection() {
  const node=resolveDigitalUseRuntimeNode('A1001');
  return Object.freeze({
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: node.nodeCode,
    sourceNodeCode: node.sourceNodeCode,
    status: 'AVAILABLE' as const,
    revision: 1,
  });
}
