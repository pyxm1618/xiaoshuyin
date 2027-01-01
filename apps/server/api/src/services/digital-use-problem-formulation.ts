/**
 * Slice 12 — Digital Use -> authoritative Slice 8 Problem Formulation handoff.
 *
 * This module only builds a deterministic candidate from current Evidence and
 * calls the merged Slice 8 caller-owned transaction seam. It never writes the
 * problem_formulations table directly.
 */
import type pg from 'pg';
import {parseEmotion, projectIntegratedTriageEvidence} from './digital-use-triage-evidence.js';
import { z } from 'zod';
import { A1001Response, A2001ChoiceResponse, Assessment01002Answer, Assessment01003Answer, DurationAnswer, UnresolvedState } from '@xiaoshuyin/contracts';
import {
  canonicalDependencies,
  canonicalEvidenceRefs,
  canonicalEvidenceKey,
  canonicalJson,
  digitalUseComparableReport,
  getSceneNodeState,
  hashPayload,
  listCurrentSceneEvidenceStatements,
  listDigitalUseRecheckStatementMetadata,
  listDigitalUseRecheckExactSourceMessageMetadata,
  getSceneEvidenceText,
  listSceneNodeStates,
  resolveConflictGroup,
  type DigitalUseRecheckStatementMetadata,
  type DigitalUseRecheckStatementScope,
  listFormulationAccessibleEvidenceRefs,
  readDigitalUseAssessmentTarget,
  resolveEvidenceRefs,
  resolveTraceableStatement,
  type EvidenceRef,
  type ProblemFormulationContent,
} from '@xiaoshuyin/domain';
import { DIGITAL_USE_PACKAGE_VERSION, evaluateIntegratedTriage } from '@xiaoshuyin/scenes/digital-use';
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

type RecheckFailure = Exclude<ProblemFormulationCandidateDecision, { ok: true }>;
type RecheckSources = {
  ok: true;
  carrier: EvidenceRef;
  refs: EvidenceRef[];
  analysis: Extract<CurrentEvidenceAnalysis,{ok:true}>;
};

/** The proof provider belongs to the current Core/Evidence authority, not the
 * request or this reader. A visible conflict group is NOT a complete group.
 * No provider (or an unprovable group) means stop before reading its bodies. */
export interface DigitalUseRecheckSourceInput extends DigitalUseRecheckStatementScope {
  readonly mode: 'read-only' | 'locked-read' | 'locked-write';
  /** Exact old automatic assessment sources actually identified by 008;
   * not arbitrary user-provided evidence or the manual amendment contents. */
  readonly originalAssessmentRefs: readonly EvidenceRef[];
  readonly proveCompleteConflictGroup?: (
    tx: pg.PoolClient, scope: DigitalUseRecheckStatementScope, groupId: string
  ) => Promise<readonly EvidenceRef[] | null>;
  /** Other actual source/subject persons must have their original applicable
   * processing authority established by the owner before any body is read.
   * Already-authorized actor/assessment-target scope is not a general grant. */
  readonly authorizeAdditionalProcessingPersons?: (
    tx: pg.PoolClient, personIds: readonly string[], scope: DigitalUseRecheckStatementScope
  ) => Promise<boolean>;
}

interface RecheckSourceSnapshot {
  readonly refs: EvidenceRef[];
  readonly selected: DigitalUseRecheckStatementMetadata[];
  readonly carrier: EvidenceRef;
  readonly fingerprint: string;
  readonly earliestChangeAt: Date | null;
  readonly messageIds: string[];
}

const RECHECK_SOURCE_NODE_CODES = new Set([
  'A1001','01002','01003','A2001','A2002','A2003','A2004','A2005','A2006','A2008','A2009',
]);
const recheckDenied = (): RecheckFailure => ({ok:false,reasonCode:'PROBLEM_FORMULATION_EVIDENCE_UNRESOLVED'});
const recheckInvalid = (): RecheckFailure => ({ok:false,reasonCode:'PROBLEM_FORMULATION_EVIDENCE_INVALID'});
const metadataRef = (row: DigitalUseRecheckStatementMetadata): EvidenceRef => ({type:'ASSERTION',id:row.id});

async function recheckDatabaseTime(tx: pg.PoolClient): Promise<Date> {
  // A SELECT-only clock is legal inside a physically read-only preview;
  // pg_current_xact_id() would try to allocate a write XID there.
  const {rows:[row]}=await tx.query<{ now:Date }>('SELECT clock_timestamp() AS now');
  if(!row || !(row.now instanceof Date) || !Number.isFinite(row.now.getTime())) {
    throw new Error('DIGITAL_USE_RECHECK_CLOCK_UNAVAILABLE');
  }
  return row.now;
}

function matchingReportLineage(a: DigitalUseRecheckStatementMetadata,b: DigitalUseRecheckStatementMetadata): boolean {
  return a.field_code===b.field_code && a.subject_kind===b.subject_kind &&
    a.subject_person_id===b.subject_person_id && a.source_kind===b.source_kind &&
    a.source_person_id===b.source_person_id && a.family_id===b.family_id && a.case_id===b.case_id;
}

function recheckTimeMs(value: Date | null): number | null {
  if(value===null) return null;
  if(!(value instanceof Date)||!Number.isFinite(value.getTime())) throw new Error('DIGITAL_USE_RECHECK_SOURCE_TIME_INVALID');
  return value.getTime();
}

/**
 * Source and currentness preflight (no statement body has been read yet).
 * Caller must already hold the normal Case/Family/processing gates. The read
 * mode is a preview; locked-write must be called in the 008 owner's transaction.
 * Both membership and rights checks use this exact physical connection.
 */
async function prepareRecheckSourceSnapshot(
  tx: pg.PoolClient,input: DigitalUseRecheckSourceInput, asOf: Date,
): Promise<{ok:true;snapshot:RecheckSourceSnapshot}|RecheckFailure> {
  const target=await readDigitalUseAssessmentTarget(tx,input.caseId);
  if(target!==input.targetPersonId)return recheckDenied();

  const nodes=await listSceneNodeStates(tx,input.caseId);
  const a1001=nodes.find(n=>n.node_code==='A1001');
  const emotion=nodes.find(n=>n.node_code==='01002');
  const relationship=nodes.find(n=>n.node_code==='01003');
  if(!a1001||!emotion||!relationship||
    [a1001,emotion,relationship].some(n=>n.family_id!==input.familyId ||
      n.case_id!==input.caseId || n.scene_package_version!==DIGITAL_USE_PACKAGE_VERSION)) return recheckDenied();

  const carrier=a1001.input_refs.find(
    (ref):ref is EvidenceRef=>ref.type==='DIALOGUE_MESSAGE'||ref.type==='ASSERTION'
  );
  // Do not silently replace a withdrawn original carrier with a different
  // historic statement. If the origin cannot be proven, this action stops.
  if(!carrier)return {ok:false,reasonCode:'PROBLEM_FORMULATION_CARRIER_UNAVAILABLE'};

  // Recorded scene outputs, including the A200401 marker's exact evidence,
  // are independent anchors. An RLS-filtered/empty source list cannot erase
  // an assertion which the real Scene previously depended on.
  const required=canonicalEvidenceRefs(nodes.filter(n=>RECHECK_SOURCE_NODE_CODES.has(n.node_code))
    .flatMap(n=>n.output_refs.flatMap(ref=>{
      if(ref.type==='ASSERTION')return [ref];
      if(ref.type==='RECORD_MARKER')return ref.evidenceRefs.filter(r=>r.type==='ASSERTION');
      return [];
    })).concat(input.originalAssessmentRefs.filter(ref=>ref.type==='ASSERTION' &&
      canonicalEvidenceKey(ref)!==canonicalEvidenceKey(carrier))));
  if(required.length===0)return recheckDenied();

  const metadata=await listDigitalUseRecheckStatementMetadata(tx,input);
  if(metadata.length===0)return recheckDenied();
  const byId=new Map(metadata.map(row=>[row.id,row]));
  if(byId.size!==metadata.length)return recheckInvalid();
  // The 008 owner supplies exact, actually proven old automatic refs. The
  // new Scene action is not generic "refresh a formulation": there must be
  // a real original 01003 dependency in the persisted supersession chain.
  const originalIds=new Set(input.originalAssessmentRefs.filter(r=>r.type==='ASSERTION').map(r=>r.id));
  if(!metadata.some(row=>row.field_code==='01003.family_relationship'&&
    originalIds.has(row.id)&&row.has_visible_successor))return recheckDenied();
  const children=new Map<string,DigitalUseRecheckStatementMetadata[]>();
  for(const row of metadata){
    if(row.case_id!==input.caseId||row.family_id!==input.familyId||
      row.subject_person_id!==(row.subject_kind==='TARGET'?input.targetPersonId:input.actorPersonId)||
      !row.source_person_id)return recheckInvalid();
    const start=recheckTimeMs(row.valid_from),finish=recheckTimeMs(row.valid_until);
    if(start!==null&&finish!==null&&start>=finish)return recheckInvalid();
    if(row.supersedes_id){
      const original=byId.get(row.supersedes_id);
      if(!original||!matchingReportLineage(original,row))return recheckDenied();
      const entries=children.get(original.id)??[];
      entries.push(row);children.set(original.id,entries);
    }
  }
  // A mixed-field, hidden, unbound or branched successor cannot stand in for
  // the original known assessment report. Do not select a "best" branch.
  if(metadata.some(r=>(children.get(r.id)?.length??0)>1 ||
      r.has_visible_successor!==children.has(r.id)))return recheckDenied();

  const now=asOf.getTime();
  const selected=metadata.filter(row=>!row.has_visible_successor &&
    (row.valid_from===null||row.valid_from.getTime()<=now) &&
    (row.valid_until===null||row.valid_until.getTime()>now));
  const activeIds=new Set(selected.map(row=>row.id));
  for(const ref of required){
    let row=byId.get(ref.id);
    const visited=new Set<string>();
    while(row?.has_visible_successor){
      if(visited.has(row.id))return recheckInvalid();
      visited.add(row.id);
      row=children.get(row.id)?.[0];
    }
    if(!row||!activeIds.has(row.id))return recheckDenied();
  }
  if(!['01002.emotion','01003.family_relationship'].every(code=>selected.some(row=>row.field_code===code)))return recheckDenied();

  // Future eligible reports are not read today. Their activation can change
  // the exact current candidate, so protect the earliest start as well as
  // current expiries and source availability.
  const future=metadata.filter(row=>!row.has_visible_successor &&
    row.valid_from!==null && row.valid_from.getTime()>now);
  const groupIds=new Set([...selected,...future].flatMap(r=>r.conflict_group_id?[r.conflict_group_id]:[]));
  const groupMembers: EvidenceRef[]=[];
  for(const groupId of groupIds){
    const proof=await input.proveCompleteConflictGroup?.(tx,input,groupId);
    if(!proof)return recheckDenied();
    const actual=await resolveConflictGroup(tx,input.caseId,groupId,asOf);
    const expected=canonicalEvidenceRefs(proof);
    if(expected.length<2 || canonicalJson(actual.refs)!==canonicalJson(expected) ||
      actual.members.length!==expected.length ||
      actual.members.some(m=>m.familyId!==input.familyId||!m.usable))return recheckDenied();
    groupMembers.push(...expected);
  }
  const authorizedRefs=canonicalEvidenceRefs([carrier,...selected.map(metadataRef),...future.map(metadataRef),...groupMembers]);
  const accessible=await listFormulationAccessibleEvidenceRefs(tx,input.caseId,authorizedRefs);
  if(canonicalJson(accessible)!==canonicalJson(authorizedRefs))return recheckDenied();
  const resolved=await resolveEvidenceRefs(tx,input.caseId,authorizedRefs,asOf);
  if(resolved.missing.length!==0)return recheckDenied();
  const currentRefs=canonicalEvidenceRefs([carrier,...selected.map(metadataRef),...groupMembers]);
  const futureIds=new Set(future.map(r=>r.id));
  for(const ref of authorizedRefs){
    const member=resolved.members.get(canonicalEvidenceKey(ref));
    if(!member||member.familyId!==input.familyId||member.caseId!==input.caseId||
      (ref.type==='ASSERTION'&&member.assertionKind!=='STATEMENT') ||
      (!futureIds.has(ref.id)&&!member.usable))return recheckDenied();
  }
  const carrierMember=resolved.members.get(canonicalEvidenceKey(carrier));
  if(!carrierMember?.usable||carrierMember.conflictGroupId!==null||
    carrierMember.confirmationStatus==='DISPUTED')return {ok:false,reasonCode:'PROBLEM_FORMULATION_CARRIER_UNAVAILABLE'};

  const additionalPersons=[...new Set([...resolved.members.values()].flatMap(m=>m.personIds)
    .filter(id=>id!==input.actorPersonId&&id!==input.targetPersonId))].sort();
  if(additionalPersons.length &&
    await input.authorizeAdditionalProcessingPersons?.(tx,additionalPersons,input)!==true)return recheckDenied();

  const exactStructured=authorizedRefs.filter(ref=>ref.type==='ASSERTION'||ref.type==='OBSERVATION');
  const messageMetadata=await listDigitalUseRecheckExactSourceMessageMetadata(tx,input,exactStructured);
  if(canonicalJson(canonicalEvidenceRefs(messageMetadata.map(m=>({type:m.ref_type,id:m.id}))))!==canonicalJson(exactStructured))return recheckDenied();
  for(const row of [...selected,...future]){
    if(messageMetadata.find(m=>m.ref_type==='ASSERTION'&&m.id===row.id)?.source_message_id!==row.source_message_id)return recheckDenied();
  }
  const messageIds=[...new Set([
    ...messageMetadata.flatMap(r=>r.source_message_id?[r.source_message_id]:[]),
    ...(carrier.type==='DIALOGUE_MESSAGE'?[carrier.id]:[]),
  ])].sort();
  // The parent write already serializes Family/Case/Evidence changes. A
  // referenced own original message additionally needs the existing use lock
  // which orders a true rights-stop against physical settlement.
  if(input.mode!=='read-only'){
    for(const id of messageIds){
      const {rows:[r]}=await tx.query<{allowed:boolean}>(
        'SELECT app.lock_own_message_for_use($1,$2,$3) AS allowed',[input.familyId,input.caseId,id]);
      if(r?.allowed!==true)return recheckDenied();
    }
  }
  const boundaries=[
    ...future.map(row=>row.valid_from!.getTime()),
    ...currentRefs.flatMap(ref=>{
      const validUntil=resolved.members.get(canonicalEvidenceKey(ref))?.validUntil;
      return validUntil?[validUntil.getTime()]:[];
    }),
  ];
  const earliestChangeAt=boundaries.length?new Date(Math.min(...boundaries)):null;
  const fingerprint=hashPayload({
    metadata:metadata.map(row=>({...row,recorded_at:row.recorded_at.toISOString(),
      valid_from:row.valid_from?.toISOString()??null,valid_until:row.valid_until?.toISOString()??null})),
    currentRefs,authorizedRefs, carrier, required, messageIds,
  });
  return {ok:true,snapshot:{refs:currentRefs,selected,carrier,fingerprint,earliestChangeAt,messageIds}};
}

const recheckTextAnswer=z.union([
  z.strictObject({state:z.literal('KNOWN'),text:z.string().min(1).max(2000)}),
  z.strictObject({state:UnresolvedState}),
]);
const recheckDecisionSchemas: Readonly<Record<string,z.ZodType>> = {
  'a1001.devices':A1001Response.shape.devices,
  'a1001.reported_age_years':z.strictObject({value:A1001Response.shape.reportedAgeYears.unwrap(),authority:z.literal('USER_REPORTED_EVIDENCE_ONLY')}),
  'a1001.duration.historical_band_auxiliary':z.strictObject({state:z.literal('KNOWN'),band:z.enum(['A','B','C','D'])}),
  '01002.emotion':Assessment01002Answer,'01003.family_relationship':Assessment01003Answer,
  'triage.other_needs':z.union([z.strictObject({state:z.literal('KNOWN'),present:z.boolean()}),z.strictObject({state:UnresolvedState})]),
  'a2001.user_choice':A2001ChoiceResponse,
  'a2002.user_choice':z.strictObject({choice:z.enum(['FURTHER_ASSESSMENT','CONTINUE_DIGITAL_USE','OTHER_CONTENT'])}),
  'a2003.expected_duration':DurationAnswer,
  'a2003.reason':recheckTextAnswer,'a2003.prior_methods':recheckTextAnswer,
  'a2003.difficulties':recheckTextAnswer,'a2003.observed_effect':recheckTextAnswer,
  'a2004.collaborative_duration':z.strictObject({decision:z.enum(['YES','NO','ASKED_WHY','TRIED_BEFORE_NOT_WORKED','UNKNOWN','UNDETERMINED','DECLINED'])}),
  'a2005.solution_willingness':z.strictObject({decision:z.enum(['WILLING','UNWILLING','TRIED_BEFORE_NOT_WORKED','QUESTIONS','UNKNOWN','UNDETERMINED','DECLINED'])}),
  'a2006.motivation_reconsider':z.strictObject({decision:z.enum(['WILLING','UNWILLING','UNKNOWN','DECLINED'])}),
  'a2008.family_alliance_agreement':z.strictObject({decision:z.enum(['AGREE','DISAGREE','UNKNOWN','DECLINED'])}),
  'a2009.relationship_assessment':z.strictObject({decision:z.enum(['AGREE','DISAGREE','UNKNOWN','DECLINED'])}),
};

function validateRecheckReportBody(code:string,value:unknown):boolean {
  const schema=recheckDecisionSchemas[code] ??
    (durationLabels.has(code)?DurationAnswer:impactLabels.has(code)?A1001Response.shape.functionalImpact.shape.sleep:undefined);
  return schema!==undefined && schema.safeParse(value).success;
}

/** The same authorized exact family report snapshot drives both original pure
 * triage and new draft construction. No new professional publication use,
 * no first-PRESENT candidate preparation, and no ordinary broad Scene read. */
export async function readDigitalUseRecheckFamilyEvidence(
  tx:pg.PoolClient,input:DigitalUseRecheckSourceInput,
):Promise<
  | {ok:true;sources:RecheckSources;triage:ReturnType<typeof evaluateIntegratedTriage>;snapshot:RecheckSourceSnapshot}
  | RecheckFailure
>{
  const asOf=await recheckDatabaseTime(tx);
  const prepared=await prepareRecheckSourceSnapshot(tx,input,asOf);
  if(!prepared.ok)return prepared;
  const snapshot=prepared.snapshot;
  const rows:AssessmentRows=[];
  for(const metadata of snapshot.selected){
    if(snapshot.earliestChangeAt!==null &&
      snapshot.earliestChangeAt<=await recheckDatabaseTime(tx))return recheckDenied();
    const content=await getSceneEvidenceText(tx,{caseId:input.caseId,ref:{type:'ASSERTION',id:metadata.id}});
    if(content===null)return recheckDenied();
    const parsed=structuredPayload(content);
    if(!parsed||parsed.code!==metadata.field_code||!validateRecheckReportBody(parsed.code,parsed.value))return recheckInvalid();
    rows.push({
      id:metadata.id,family_id:metadata.family_id,case_id:metadata.case_id,
      subject_person_id:metadata.subject_person_id,source_person_id:metadata.source_person_id,
      confirmation_status:metadata.confirmation_status,conflict_group_id:metadata.conflict_group_id,
      recorded_at:metadata.recorded_at,content,
    });
  }
  const triage=evaluateIntegratedTriage(projectIntegratedTriageEvidence(rows.filter(row=>row.subject_person_id===input.targetPersonId)));
  const analysis=analyzeCurrentEvidence(rows);
  if(!analysis.ok)return analysis;
  if(!await revalidateDigitalUseRecheckFamilyEvidence(tx,input,snapshot))return recheckDenied();
  return {ok:true,triage,snapshot,sources:{ok:true,carrier:snapshot.carrier,refs:snapshot.refs,analysis}};
}

/** Re-enter this same-source metadata/authority check from the 008 owner's
 * actual final release fence. False means rollback/retry from fresh state.
 * This helper checks current database time before and after the metadata
 * checks, but does not claim it can replace the caller's fencing/locks. */
export async function revalidateDigitalUseRecheckFamilyEvidence(
  tx:pg.PoolClient,input:DigitalUseRecheckSourceInput, prior:RecheckSourceSnapshot,
):Promise<boolean>{
  const asOf=await recheckDatabaseTime(tx);
  if(prior.earliestChangeAt!==null&&prior.earliestChangeAt<=asOf)return false;
  const current=await prepareRecheckSourceSnapshot(tx,input,asOf);
  if(!current.ok||current.snapshot.fingerprint!==prior.fingerprint)return false;
  const final=await recheckDatabaseTime(tx);
  return current.snapshot.earliestChangeAt===null||current.snapshot.earliestChangeAt>final;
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

const RECHECK_TRIAGE_FIELDS = new Set([
  '01002.emotion','01003.family_relationship','triage.other_needs',
  ...impactLabels.keys(), ...durationLabels.keys(),
]);

/** Actual fixed-source 012 supplier for the original central 008 lock owner.
 * It exposes only current authoritative target triage refs and the exact
 * 01003 subset. The same held snapshot feeds the deterministic draft, and
 * the final callback is deliberately bound to this connection. The caller
 * cannot derive a 01003 change from an unrelated target report. */
export async function buildOwnedDigitalUseRecheckCandidate(
  tx:pg.PoolClient,input:DigitalUseRecheckSourceInput,
):Promise<{
  content:ProblemFormulationContent;
  triageOutcome:ReturnType<typeof evaluateIntegratedTriage>['outcome'];
  authorizedTriageRefs:EvidenceRef[];
  current01003Refs:EvidenceRef[];
  nextSourceActivationAt:Date|null;
  assertCurrentSettlement:(currentTx:pg.PoolClient)=>Promise<boolean>;
}|null>{
  const current=await readDigitalUseRecheckFamilyEvidence(tx,input);
  if(!current.ok)return null;
  const triageMetadata=current.snapshot.selected.filter(row=>
    row.subject_kind==='TARGET'&&RECHECK_TRIAGE_FIELDS.has(row.field_code));
  return {
    content:buildDigitalUseProblemFormulationRecheckDraft(current.sources),
    triageOutcome:current.triage.outcome,
    authorizedTriageRefs:canonicalEvidenceRefs(triageMetadata.map(metadataRef)),
    current01003Refs:canonicalEvidenceRefs(triageMetadata.filter(r=>r.field_code==='01003.family_relationship').map(metadataRef)),
    // Includes natural expiries as well as the earliest pending activation:
    // the conservative earliest boundary is the real provider deadline.
    nextSourceActivationAt:current.snapshot.earliestChangeAt,
    assertCurrentSettlement:async currentTx=>currentTx===tx&&
      revalidateDigitalUseRecheckFamilyEvidence(tx,input,current.snapshot),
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
