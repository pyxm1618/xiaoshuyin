/**
 * Slice 12 — Digital Use -> authoritative Slice 8 Problem Formulation handoff.
 *
 * This module only builds a deterministic candidate from current Evidence and
 * calls the merged Slice 8 caller-owned transaction seam. It never writes the
 * problem_formulations table directly.
 */
import type pg from 'pg';
import {parseEmotion} from './digital-use-triage-evidence.js';
import {
  canonicalDependencies,
  canonicalEvidenceRefs,
  canonicalEvidenceKey,
  canonicalJson,
  digitalUseComparableReport,
  getSceneNodeState,
  hashPayload,
  listCurrentSceneEvidenceStatements,
  listFormulationAccessibleEvidenceRefs,
  readDigitalUseAssessmentTarget,
  resolveEvidenceRefs,
  resolveTraceableStatement,
  type EvidenceRef,
  type ProblemFormulationContent,
} from '@xiaoshuyin/domain';
import { DIGITAL_USE_PACKAGE_VERSION } from '@xiaoshuyin/scenes/digital-use';
import {
  preparePresentProblemFormulationInTransaction,
  prepareAfterAdviceOriginalReceipt,
  prepareProblemFormulationInTransaction,
  presentProblemFormulationInTransaction,
  type PreparedPresentProblemFormulation,
} from './problem-formulations.js';

// Only the actual 012 producer may register an in-flight candidate. Object
// identity is not serialisable. Neither public PRESENT nor a replay can sign
// copied text or transfer a candidate between people, cases or transactions.
const livePrimary = new WeakMap<ProblemFormulationContent, {
  tx: pg.PoolClient; caseId: string; familyId: string; accountId: string; personId: string; text: string;
}>();
export function isLiveDeterministicPrimary(
  tx: pg.PoolClient, input: {familyId:string; caseId:string; actor:{accountId:string; personId:string};
    content:ProblemFormulationContent}, storedText: string,
): boolean {
  const proof = livePrimary.get(input.content);
  return proof !== undefined && proof.tx === tx && proof.caseId === input.caseId && proof.familyId === input.familyId &&
    proof.accountId === input.actor.accountId && proof.personId === input.actor.personId &&
    proof.text === input.content.primaryProblem.text && proof.text === storedText;
}

export type ProblemFormulationCandidateDecision =
  | { readonly ok: true; readonly content: ProblemFormulationContent }
  | {
      readonly ok: false;
      readonly reasonCode:
        | 'PROBLEM_FORMULATION_CARRIER_UNAVAILABLE'
        | 'PROBLEM_FORMULATION_EVIDENCE_UNRESOLVED'
        | 'PROBLEM_FORMULATION_EVIDENCE_CONFLICT'
        | 'PROBLEM_FORMULATION_EVIDENCE_INVALID';
    };

function structuredPayload(content: string): { code: string; value: unknown } | null {
  const match = /^DUA:v1:([^:]+):(.*)$/s.exec(content);
  if (!match) return null;
  try {
    return { code: match[1]!, value: JSON.parse(match[2]!) };
  } catch {
    return null;
  }
}

function collectUnresolvedStates(
  value: unknown,
  into: Set<'UNKNOWN' | 'NOT_COLLECTED' | 'DECLINED' | 'NOT_APPLICABLE'>
): void {
  if (Array.isArray(value)) {
    for (const item of value) collectUnresolvedStates(item, into);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const row = value as Record<string, unknown>;
  if (
    row['state'] === 'UNKNOWN' ||
    row['state'] === 'NOT_COLLECTED' ||
    row['state'] === 'DECLINED' ||
    row['state'] === 'NOT_APPLICABLE'
  ) {
    into.add(row['state']);
  }
  for (const nested of Object.values(row)) collectUnresolvedStates(nested, into);
}

const impactLabels = new Map([
  ['a1001.impact.sleep', '睡眠'],
  ['a1001.impact.study_or_necessary_affairs', '学习或必要事务'],
  ['a1001.impact.real_world_activity_displacement', '现实活动'],
]);
const durationLabels = new Map([
  ['a1001.duration.learning_research_homework', '学习使用时长'],
  ['a1001.duration.necessary_contact', '必要联系时长'],
  ['a1001.duration.entertainment_gaming_video_social_non_learning', '娱乐使用时长'],
  ['a1001.duration.total_auxiliary', '总时长'],
  ['a1001.duration.historical_band_auxiliary', '历史时长分档'],
]);

type AssessmentRows = Awaited<ReturnType<typeof listCurrentSceneEvidenceStatements>>;
const assertionRef = (row: AssessmentRows[number]): EvidenceRef => ({ type: 'ASSERTION', id: row.id });

type CurrentEvidenceAnalysis =
  | {
      readonly ok: true;
      readonly unknowns: ProblemFormulationContent['unknowns'];
      readonly conflicts: ProblemFormulationContent['conflicts'];
      readonly keyFactors: ProblemFormulationContent['keyFactors'];
      readonly relevantClues: string[];
    }
  | Exclude<ProblemFormulationCandidateDecision, { ok: true }>;

export function analyzeCurrentEvidence(rows: AssessmentRows): CurrentEvidenceAnalysis {
  const knownByCode = new Map<string, { value: unknown; row: AssessmentRows[number] }[]>();
  const unknownKeys = new Set<string>();
  const unknowns: ProblemFormulationContent['unknowns'] = [];

  for (const row of rows) {
    const structured = structuredPayload(row.content);
    if (!structured) return { ok: false, reasonCode: 'PROBLEM_FORMULATION_EVIDENCE_INVALID' };
    const { code, value } = structured;
    const unresolved = new Set<ProblemFormulationContent['unknowns'][number]['state']>();
    collectUnresolvedStates(value, unresolved);
    for (const state of unresolved) {
      const key = `${code}:${state}`;
      if (unknownKeys.has(key)) continue;
      unknownKeys.add(key);
      // The Assertion itself remains at the top level. Nested refs in the
      // owner contract identify native Observations.
      unknowns.push({ topic: code, state, evidenceRefs: [] });
    }
    const contested = row.conflict_group_id !== null || row.confirmation_status === 'DISPUTED';
    if (unresolved.size > 0 && !contested) continue;
    const comparable = digitalUseComparableReport(code, value);
    if ((impactLabels.has(code) || durationLabels.has(code)) && comparable === undefined) {
      return { ok: false, reasonCode: 'PROBLEM_FORMULATION_EVIDENCE_INVALID' };
    }
    const reports = knownByCode.get(code) ?? [];
    reports.push({ value: comparable ?? value, row });
    knownByCode.set(code, reports);
  }

  const keyFactors: ProblemFormulationContent['keyFactors'] = [];
  const conflicts: ProblemFormulationContent['conflicts'] = [];
  let blockingConflict = false;
  let directImpactConflict = false;
  const relevantClues: string[] = [];
  const otherNeedChoices = ['B', 'C', 'D', 'E'];
  for (const [code, reports] of knownByCode) {
    const impact = impactLabels.get(code);
    const duration = durationLabels.get(code);
    const values = new Set(reports.map(({ value }) => {
      // Only the validated choices are unordered. Keep all other fields and the original attestation.
      if (code === '01002.emotion' && value !== null && typeof value === 'object') {
        const emotion=parseEmotion(value);
        if (emotion?.kind === 'VALUE') return canonicalJson({...value, selections:[...emotion.value].sort()});
      }
      return canonicalJson(value);
    }));
    const groupIds = new Set(reports.map(({ row }) => row.conflict_group_id).filter((id) => id !== null));
    const disputed = reports.some(({ row }) => row.confirmation_status === 'DISPUTED');

    if (values.size > 1 || groupIds.size > 0 || disputed) {
      const label = duration ?? impact;
      if (!label) {
        blockingConflict = true;
        continue;
      }
      if (impact) directImpactConflict = true;

      const ungrouped = reports.filter(({ row }) => row.conflict_group_id === null);
      const ungroupedValues = new Set(ungrouped.map(({ value }) => value));
      if (ungroupedValues.size > 1) {
        conflicts.push({
          topic: duration
            ? `${label}的报告有分歧（${[...ungroupedValues].map((value) =>
              typeof value === 'number' ? `${value} 分钟/天` : value
            ).join('、')}），仍需核对。`
            : `${label}的报告不一致，仍需核对。`,
          evidenceRefs: canonicalEvidenceRefs(ungrouped.map(({ row }) => assertionRef(row))),
        });
      } else if (ungrouped.length > 0) {
        // One unresolved report alone cannot stand in for both sides.
        blockingConflict = true;
      }
      for (const conflictGroupId of groupIds) {
        conflicts.push({ topic: `${label}的报告存在争议，仍需核对。`, conflictGroupId });
      }
      continue;
    }

    if (impact && reports[0]?.value === true) {
      keyFactors.push({
        text: `本次评估中有报告称，数字使用影响了${impact}。`,
        evidenceRefs: canonicalEvidenceRefs(reports.map(({ row }) => assertionRef(row))),
      });
    }
    const reported = reports[0]?.value;
    if (!reported || typeof reported !== 'object' || !('state' in reported) || reported.state !== 'KNOWN') {
      continue;
    }
    if (code === '01002.emotion' && 'selections' in reported && Array.isArray(reported.selections) &&
        reported.selections.some((option) => otherNeedChoices.includes(option))) {
      relevantClues.push('情绪变化');
    }
    if (code === '01003.family_relationship' && 'selection' in reported && typeof reported.selection === 'string' &&
        otherNeedChoices.includes(reported.selection)) {
      relevantClues.push('亲子沟通或冲突');
    }
    if (code === 'triage.other_needs' && 'present' in reported && reported.present === true) {
      relevantClues.push('其他需要关注的问题');
    }
  }
  if (blockingConflict || (directImpactConflict && keyFactors.length === 0)) {
    return { ok: false, reasonCode: 'PROBLEM_FORMULATION_EVIDENCE_CONFLICT' };
  }
  return { ok: true, unknowns, conflicts, keyFactors, relevantClues };
}

export async function readDigitalUseProblemFormulationSources(
  tx: pg.PoolClient,
  input: {
    actor: { accountId: string; personId: string };
    familyId: string;
    caseId: string;
  }
 ) : Promise<
  | { readonly ok: true; readonly carrier: EvidenceRef; readonly refs: EvidenceRef[];
      readonly analysis: Extract<CurrentEvidenceAnalysis, { ok: true }> }
  | Exclude<ProblemFormulationCandidateDecision, { ok: true }>
> {
  const a1001 = await getSceneNodeState(tx, input.caseId, 'A1001');
  const initialRef = a1001?.input_refs.find(
    (ref): ref is EvidenceRef => ref.type === 'DIALOGUE_MESSAGE' || ref.type === 'ASSERTION'
  );
  const accessibleInitial = initialRef && (
    await listFormulationAccessibleEvidenceRefs(tx, input.caseId, [initialRef])
  ).length > 0;
  const carrier = accessibleInitial ? initialRef : await resolveTraceableStatement(tx, input.caseId);
  if (!carrier || carrier.type === 'OBSERVATION') {
    return { ok: false, reasonCode: 'PROBLEM_FORMULATION_CARRIER_UNAVAILABLE' };
  }

  const target = await readDigitalUseAssessmentTarget(tx, input.caseId);
  if (!target) return { ok: false, reasonCode: 'PROBLEM_FORMULATION_EVIDENCE_UNRESOLVED' };
  const assessmentRows = (await listCurrentSceneEvidenceStatements(tx, input.caseId, 'DUA:v1:'))
    .filter((row) => {
      const actorReport = row.content.startsWith('DUA:v1:a200') &&
        !row.content.startsWith('DUA:v1:a2003.observed_effect:');
      return row.subject_person_id === (actorReport ? input.actor.personId : target);
    });
  const allowed = new Set((await listFormulationAccessibleEvidenceRefs(
    tx, input.caseId, assessmentRows.map(assertionRef)
  )).map(canonicalEvidenceKey));
  // Do not interpret or publish a field with an inaccessible source. Treat
  // the whole field as unavailable before considering its visible reports.
  const fieldOf = (row: AssessmentRows[number]) => row.content.split(':', 4)[2];
  const excludedFields = new Set(assessmentRows
    .filter((row) => !allowed.has(canonicalEvidenceKey(assertionRef(row))))
    .map(fieldOf));
  const currentAssessment = assessmentRows.filter((row) => !excludedFields.has(fieldOf(row)));
  const analysis = analyzeCurrentEvidence(currentAssessment);
  if (!analysis.ok) return analysis;

  if (excludedFields.has('01002.emotion') || excludedFields.has('01003.family_relationship') ||
      excludedFields.has('triage.other_needs') ||
      (analysis.keyFactors.length === 0 && [...impactLabels.keys()].some((code) => excludedFields.has(code)))) {
    return { ok: false, reasonCode: 'PROBLEM_FORMULATION_EVIDENCE_UNRESOLVED' };
  }

  const refs = canonicalEvidenceRefs([carrier, ...currentAssessment.map(assertionRef)]);
  const resolution = await resolveEvidenceRefs(tx, input.caseId, refs);
  const carrierMember = resolution.members.get(canonicalEvidenceKey(carrier));
  if (!carrierMember?.usable || carrierMember.conflictGroupId !== null ||
      carrierMember.confirmationStatus === 'DISPUTED' ||
      (carrier.type === 'ASSERTION' && carrierMember.assertionKind !== 'STATEMENT')) {
    return { ok: false, reasonCode: 'PROBLEM_FORMULATION_CARRIER_UNAVAILABLE' };
  }
  if (resolution.missing.length > 0 || refs.some(
    (ref) => !resolution.members.get(canonicalEvidenceKey(ref))?.usable
  )) {
    return { ok: false, reasonCode: 'PROBLEM_FORMULATION_EVIDENCE_INVALID' };
  }

  return { ok: true, carrier, refs, analysis };
}

/** Pure deterministic content construction. No publication/PRESENT receipt,
 * authority assertion, idempotency slot, or mutable actor proof is created. */
function constructDigitalUseProblemFormulationContent(
  sources: Extract<Awaited<ReturnType<typeof readDigitalUseProblemFormulationSources>>, { ok: true }>
): ProblemFormulationContent {
  const { carrier, refs, analysis } = sources;
  const supportedImpacts = analysis.keyFactors.length > 0;
  const impactSummary = analysis.keyFactors.map(({ text }) => text).join('');
  const alternative = analysis.relevantClues.length > 0
    ? `本次评估记录了${analysis.relevantClues.join('、')}。请核对这些线索，以及学习压力或作息变化，是否更能解释目前的困难。`
    : '情绪、家庭关系、学习压力或作息变化也可能影响日常生活，目前还不能判断它们各自的作用。';
  const content: ProblemFormulationContent = {
    primaryProblem: {
      text: supportedImpacts
        ? `目前优先理解数字使用与日常生活的影响。${impactSummary}可以先在数字使用场景核对这些影响及出现的情境。`
        : '家庭提出了数字使用方面的困扰。目前还不能确定数字使用对日常生活造成了哪些影响。可以先在这个场景核对具体情况。',
      evidenceRefs: canonicalEvidenceRefs([carrier, ...analysis.keyFactors.flatMap((factor) => factor.evidenceRefs)]),
    },
    keyFactors: supportedImpacts ? analysis.keyFactors : [{
      text: '当前依据是家庭在本案提出的数字使用困扰，具体影响仍待核对。',
      evidenceRefs: [carrier],
    }],
    evidenceRefs: refs,
    unknowns: analysis.unknowns,
    conflicts: analysis.conflicts,
    sceneFit: 'DIGITAL_USE',
    alternativeExplanations: [{ text: alternative }],
    reassessmentConditions: [{
      text: '如果不同来源对日常影响的描述不一致，或发现情绪、家庭关系、学习压力或作息方面的新情况，应重新核对当前理解。',
    }],
    exitConditions: [{
      text: '如果确认主要困难需要在其他场景处理，或原来的困扰已经解决，可以停止当前数字使用场景并重新选择下一步。',
    }],
    dependencyRefs: [],
  };
  return content;
}

/** A current-Evidence draft for the 008 owner, NOT permission to write or
 * evidence of a PRESENT. The owner must supply current authorized transaction
 * scope, establish real correction lineage and evaluate all required sources
 * and mandatory dependencies before it may use this content. */
export function buildDigitalUseProblemFormulationRecheckDraft(
  sources: Extract<Awaited<ReturnType<typeof readDigitalUseProblemFormulationSources>>, { ok: true }>
): ProblemFormulationContent {
  return {
    ...constructDigitalUseProblemFormulationContent(sources),
    dependencyRefs: [{ type: 'PACKAGE', key: 'DIGITAL_USE', version: DIGITAL_USE_PACKAGE_VERSION }],
  };
}

export async function buildDigitalUseProblemFormulationCandidate(
  tx: pg.PoolClient,
  input: { actor: { accountId: string; personId: string }; familyId: string; caseId: string }
): Promise<ProblemFormulationCandidateDecision> {
  const sources = await readDigitalUseProblemFormulationSources(tx, input);
  if (!sources.ok) return sources;
  const content = constructDigitalUseProblemFormulationContent(sources);
  const prepared = await prepareProblemFormulationInTransaction(tx, {
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
    content,
  });

  return {
    ok: true,
    content: {
      ...content,
      dependencyRefs: canonicalDependencies([
        ...prepared.mandatoryDependencyRefs,
        {
          type: 'PACKAGE',
          key: 'DIGITAL_USE',
          version: DIGITAL_USE_PACKAGE_VERSION,
        },
      ]),
    },
  };
}

function formulationIdempotencyKey(input: {
  caseId: string;
  nodeCode: string;
  outerIdempotencyKey: string;
}): string {
  const digest = hashPayload(input);
  return `slice12-pf-${digest.slice(0, 48)}`;
}

interface DigitalUseFormulationHandoffInput {
  actor: { accountId: string; personId: string };
  familyId: string;
  caseId: string;
  nodeCode: string;
  expectedCaseVersion: number;
  outerIdempotencyKey: string;
}

function presentInput(input: DigitalUseFormulationHandoffInput) {
  return {
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
    expectedCaseVersion: input.expectedCaseVersion,
    idempotencyKey: formulationIdempotencyKey({
      caseId: input.caseId,
      nodeCode: input.nodeCode,
      outerIdempotencyKey: input.outerIdempotencyKey,
    }),
  };
}

/** Settle the exact existing 008 owner receipt, never rerun PRESENT. */
export function prepareDigitalUseAfterAdviceReceipt(
  tx: pg.PoolClient,
  input: DigitalUseFormulationHandoffInput & { targetPersonId: string }
) {
  return prepareAfterAdviceOriginalReceipt(tx, { ...presentInput(input), targetPersonId: input.targetPersonId });
}

export function prepareDigitalUseProblemFormulationHandoff(
  tx: pg.PoolClient,
  input: DigitalUseFormulationHandoffInput
): Promise<PreparedPresentProblemFormulation> {
  return preparePresentProblemFormulationInTransaction(tx, presentInput(input));
}

export async function presentDigitalUseProblemFormulationInTransaction(
  tx: pg.PoolClient,
  input: DigitalUseFormulationHandoffInput,
  prepared?: PreparedPresentProblemFormulation
): Promise<
  | { readonly kind: 'UNAVAILABLE'; readonly reasonCode: string }
  | { readonly kind: 'PRESENTED'; readonly caseVersion: number }
> {
  const candidate = await buildDigitalUseProblemFormulationCandidate(tx, {
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
  });
  if (!candidate.ok) {
    return { kind: 'UNAVAILABLE', reasonCode: candidate.reasonCode };
  }

  livePrimary.set(candidate.content, { tx, caseId:input.caseId, familyId:input.familyId,
    accountId:input.actor.accountId, personId:input.actor.personId, text:candidate.content.primaryProblem.text });
  const owner = await (async () => {
    try {
      return prepared ? await prepared.present(candidate.content)
        : await presentProblemFormulationInTransaction(tx, { ...presentInput(input), content:candidate.content });
    } finally { livePrimary.delete(candidate.content); }
  })();

  const caseVersion =
    typeof owner.body === 'object' && owner.body !== null
      ? (owner.body as { caseVersion?: unknown }).caseVersion
      : undefined;
  if (owner.status !== 200 || typeof caseVersion !== 'number') {
    throw Object.assign(new Error('PROBLEM_FORMULATION_HANDOFF_INVALID_OWNER_RESULT'), {
      code: 'INTERNAL_ERROR',
    });
  }
  return { kind: 'PRESENTED', caseVersion };
}
