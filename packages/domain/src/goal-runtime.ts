/**
 * Common Core Goal / ConfirmGoal domain + persistence owner.
 *
 * Goal content is immutable after SAVE. A later SAVE creates a successor
 * version; CONFIRM only changes confirmation state and never mutates content.
 */
import type { PoolClient } from 'pg';
import {
  canonicalDependencies,
  canonicalEvidenceRefs,
  isDependencySubset,
  type DependencyRef,
  type EvidenceRef,
} from './problem-formulations.js';

export const GOAL_LIFECYCLE_STATUSES = ['ACTIVE', 'SUPERSEDED'] as const;
export const GOAL_CONFIRMATION_STATES = ['UNCONFIRMED', 'CONFIRMED'] as const;
export const GOAL_REVIEW_STATES = ['CURRENT', 'NEEDS_REVIEW'] as const;

export type GoalLifecycleStatus = (typeof GOAL_LIFECYCLE_STATUSES)[number];
export type GoalConfirmationState = (typeof GOAL_CONFIRMATION_STATES)[number];
export type GoalReviewState = (typeof GOAL_REVIEW_STATES)[number];

export type GoalDependencyRef = Extract<
  DependencyRef,
  { type: 'EVIDENCE' | 'CONSENT' | 'PACKAGE' }
>;

export interface GoalParticipantResponsibility {
  personId: string;
  responsibility: string;
  evidenceRefs: EvidenceRef[];
}

export type GoalProtection =
  | { kind:'CONDITION';index:number } // legacy draft only
  | { kind:'PROVIDED';index?:number|undefined;condition?:string|undefined;caregiverAction?:string|undefined;observation?:string|undefined }
  | { kind:'NOT_APPLICABLE';reason?:string|undefined }
  | { kind:'NONE'|'UNKNOWN' };
export const goalProtectionDomains = ['sleep','necessaryLearningOrContact','familyConflict'] as const;
export type ObservationKind='EVENT_COUNT'|'OCCURRENCE'|'TIME_OF_DAY'|'DURATION';
export type ObservationSpan={start:number;end:number};
export type GoalObservationDefinition={who?:'SELF'|'ASSESSMENT_TARGET'|'SELF_AND_TARGET'|undefined;context?:string|undefined;event?:string|undefined;recognizer?:string|undefined};
export type GoalObservationMeasurement={kind?:ObservationKind|undefined;episodeStart?:string|undefined;episodeEnd?:string|undefined;countUnit?:'TIMES'|'DAYS'|'ITEMS'|undefined;clockOriginMinute?:number|undefined;unit?:'SECOND'|'MINUTE'|undefined};
export type GoalObservationBaseline={
  ref?:EvidenceRef|undefined;recordedAt?:string|undefined;reportWindow?:string|undefined;
  reportClause?:ObservationSpan|undefined;windowSpan?:ObservationSpan|undefined;contextSpan?:ObservationSpan|undefined;eventSpan?:ObservationSpan|undefined;valueSpan?:ObservationSpan|undefined;
  value?:number|boolean|undefined;
};
export type GoalObservationComparison={direction?:'DECREASE'|'INCREASE'|'EARLIER'|'LATER'|'BECOME_PRESENT'|'BECOME_ABSENT'|'TARGET'|undefined;threshold?:number|boolean|undefined};
export type GoalObservationProvenance=Partial<Record<'context'|'event'|'recognizer'|'observationMethod'|'observationWindow'|'reviewPoint'|'originalExpectation'|'reportWindow'|'parentAction',{kind:'PRIOR_OWN_SOURCE';span:ObservationSpan}|{kind:'THIS_SAVE'}|undefined>>;
export type GoalRealityChange={definition?:GoalObservationDefinition|undefined;measurement?:GoalObservationMeasurement|undefined;baseline?:GoalObservationBaseline|undefined;comparison?:GoalObservationComparison|undefined;provenance?:GoalObservationProvenance|undefined};
export type CurrentObservationSelection={action:'ADOPT_PENDING'|'CARRY_PENDING'|'CARRY_ADOPTED'|'DISCARD_PENDING';goalId:string;goalVersion:number;expectedSelectionToken:string};
const spanValid=(s:ObservationSpan|undefined):boolean=>!!s&&Number.isInteger(s.start)&&Number.isInteger(s.end)&&s.start>=0&&s.end>s.start&&s.end<=8000;
const boundedInteger=(v:unknown,max=2147483647):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=max;
const obsKinds=['EVENT_COUNT','OCCURRENCE','TIME_OF_DAY','DURATION'] as const;
const directions=['DECREASE','INCREASE','EARLIER','LATER','BECOME_PRESENT','BECOME_ABSENT','TARGET'] as const;
function observationValueValid(kind:ObservationKind|undefined,value:number|boolean|undefined):boolean {
  return kind==='OCCURRENCE'?typeof value==='boolean':kind!==undefined&&boundedInteger(value,kind==='TIME_OF_DAY'?1439:2147483647);
}
function keysOnly(o:unknown,keys:readonly string[]):boolean {
  return !!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
}
function validRealityChange(r:GoalRealityChange):boolean {
  if(!keysOnly(r,['definition','measurement','baseline','comparison','provenance'])) return false;
  const {definition:d,measurement:m,baseline:b,comparison:c,provenance:p}=r;
  if(d!==undefined&&(!keysOnly(d,['who','context','event','recognizer'])||
    (d.who!==undefined&&!['SELF','ASSESSMENT_TARGET','SELF_AND_TARGET'].includes(d.who))||
    ![d.context,d.event,d.recognizer].every(v=>optionalGoalText(v)))) return false;
  if(m!==undefined&&(!keysOnly(m,['kind','episodeStart','episodeEnd','countUnit','clockOriginMinute','unit'])||
    (m.kind!==undefined&&!obsKinds.includes(m.kind))||
    ![m.episodeStart,m.episodeEnd].every(v=>optionalGoalText(v))||
    (m.countUnit!==undefined&&!['TIMES','DAYS','ITEMS'].includes(m.countUnit))||
    (m.clockOriginMinute!==undefined&&!boundedInteger(m.clockOriginMinute,1439))||
    (m.unit!==undefined&&!['MINUTE','SECOND'].includes(m.unit)))) return false;
  if(b!==undefined&&(!keysOnly(b,['ref','recordedAt','reportWindow','reportClause','windowSpan','contextSpan','eventSpan','valueSpan','value'])||
    (b.ref!==undefined&&(!keysOnly(b.ref,['type','id'])||b.ref.type!=='DIALOGUE_MESSAGE'||!UUID.test(b.ref.id)))||
    (b.recordedAt!==undefined&&(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(b.recordedAt)||!Number.isFinite(Date.parse(b.recordedAt))))||
    !optionalGoalText(b.reportWindow)||
    ![b.reportClause,b.windowSpan,b.contextSpan,b.eventSpan,b.valueSpan].every(v=>v===undefined||keysOnly(v,['start','end'])&&spanValid(v))||
    (b.value!==undefined&&!(typeof b.value==='boolean'||boundedInteger(b.value))))) return false;
  if(c!==undefined&&(!keysOnly(c,['direction','threshold'])||(c.direction!==undefined&&!directions.includes(c.direction))||
    (c.threshold!==undefined&&!(typeof c.threshold==='boolean'||boundedInteger(c.threshold))))) return false;
  if(p!==undefined&&(!keysOnly(p,['context','event','recognizer','observationMethod','observationWindow','reviewPoint','originalExpectation','reportWindow','parentAction'])||
    !Object.values(p).every(v=>!!v&&(v.kind==='THIS_SAVE'?keysOnly(v,['kind']):v.kind==='PRIOR_OWN_SOURCE'&&keysOnly(v,['kind','span'])&&spanValid(v.span))))) return false;
  return true;
}
/** Mechanical comparability only. Caller must use the same observation definition and window. */
export function goalObservationComparison(kind:ObservationKind,comparison:GoalObservationComparison,baseline:number|boolean,observed:number|boolean,clockOriginMinute=0):boolean {
  if(!observationValueValid(kind,baseline)||!observationValueValid(kind,observed)) return false;
  if(kind==='OCCURRENCE') return comparison.direction==='BECOME_PRESENT'?baseline===false&&observed===true:
    comparison.direction==='BECOME_ABSENT'&&baseline===true&&observed===false;
  const a=kind==='TIME_OF_DAY'?((baseline as number)-clockOriginMinute+1440)%1440:baseline as number;
  const b=kind==='TIME_OF_DAY'?((observed as number)-clockOriginMinute+1440)%1440:observed as number;
  if(comparison.direction==='TARGET') return observationValueValid(kind,comparison.threshold)&&observed===comparison.threshold;
  if(kind==='TIME_OF_DAY') return comparison.direction==='EARLIER'?b<a:comparison.direction==='LATER'&&b>a;
  return comparison.direction==='DECREASE'?b<a:comparison.direction==='INCREASE'&&b>a;
}
/** A concrete, comparable observation record template, not an implemented
 * future review workflow. Caller supplies actual observed facts under the
 * persisted definition; this pure comparison never decides who may record
 * or whether the user's report is true. */
export interface GoalComparableObservationRecord {
  definition:GoalObservationDefinition;
  measurement:GoalObservationMeasurement;
  reporterPersonId:string;
  subjectPersonIds:readonly string[];
  window:{from:string;through:string};
  observedOn:string;
  context:string;
  event:string;
  observedCondition:string;
  value:number|boolean;
}
function canonicalObservationRule(r:GoalComparableObservationRecord):string {
  const d=r.definition,m=r.measurement;
  return JSON.stringify([d.who,d.context,d.event,d.recognizer,m.kind,m.episodeStart,m.episodeEnd,m.countUnit,m.clockOriginMinute,m.unit]);
}
function dayNumber(value:string):number|null {
  if(!/^\d{4}-\d\d-\d\d$/.test(value))return null;
  const ms=Date.parse(value+'T00:00:00.000Z');
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value?ms/86400000:null;
}
/** null means that the records cannot be compared, not that the goal failed. */
export function compareGoalObservationRecords(prior:GoalComparableObservationRecord,later:GoalComparableObservationRecord,comparison:GoalObservationComparison):boolean|null {
  const usable=(r:GoalComparableObservationRecord)=>{
    const from=dayNumber(r.window.from),through=dayNumber(r.window.through),date=dayNumber(r.observedOn);
    const persons=[...r.subjectPersonIds].map(s=>s.toLowerCase());
    const who=r.definition.who,reporter=r.reporterPersonId.toLowerCase();
    if(from===null||through===null||date===null||from>through||date<from||date>through||!UUID.test(reporter)
      ||persons.some(id=>!UUID.test(id))||new Set(persons).size!==persons.length
      ||!goalActualRequiredText(r.observedCondition)||!goalActualRequiredText(r.definition.recognizer)
      ||r.context!==r.definition.context||r.event!==r.definition.event
      ||!observationValueValid(r.measurement.kind,r.value))return null;
    if(who==='SELF'?(persons.length!==1||persons[0]!==reporter):
        who==='ASSESSMENT_TARGET'?(persons.length!==1||persons[0]===reporter):
        who==='SELF_AND_TARGET'?(persons.length!==2||!persons.includes(reporter)):true)return null;
    return {from,through,date,persons:persons.sort().join(',')};
  };
  const a=usable(prior),b=usable(later);
  if(!a||!b||!prior.measurement.kind||canonicalObservationRule(prior)!==canonicalObservationRule(later)
    ||prior.reporterPersonId.toLowerCase()!==later.reporterPersonId.toLowerCase()||a.persons!==b.persons
    ||a.through>=b.from||a.through-a.from!==b.through-b.from)return null;
  return goalObservationComparison(prior.measurement.kind,comparison,prior.value,later.value,prior.measurement.clockOriginMinute??0);
}
function observationReady(r:GoalRealityChange|undefined):boolean {
  if(!r||!validRealityChange(r)) return false;
  const {definition:d,measurement:m,baseline:b,comparison:c}=r;
  if(!d?.who||![d.context,d.event,d.recognizer].every(goalActualRequiredText)||d.event===d.recognizer||
    !m?.kind||!b?.ref||!b.recordedAt||!goalActualRequiredText(b.reportWindow)||!c?.direction||
    ![b.reportClause,b.windowSpan,b.contextSpan,b.eventSpan,b.valueSpan].every(spanValid)||
    !observationValueValid(m.kind,b.value)) return false;
  const clause=b.reportClause!;
  const pieces=[b.windowSpan!,b.contextSpan!,b.eventSpan!,b.valueSpan!].sort((a,b)=>a.start-b.start);
  if(pieces.some((v,i)=>v.start<clause.start||v.end>clause.end||(i>0&&v.start<pieces[i-1]!.end))) return false;
  if(m.kind==='EVENT_COUNT'||m.kind==='DURATION'){
    if(!goalActualRequiredText(m.episodeStart)||!goalActualRequiredText(m.episodeEnd)||m.episodeStart===m.episodeEnd) return false;
    if(m.kind==='DURATION'&&!m.unit) return false;
    if(m.kind==='EVENT_COUNT'&&!m.countUnit) return false;
  }
  if(m.kind==='TIME_OF_DAY'&&!boundedInteger(m.clockOriginMinute,1439)) return false;
  if(c.direction==='TARGET') return m.kind!=='OCCURRENCE'&&observationValueValid(m.kind,c.threshold)&&c.threshold!==b.value;
  if(c.threshold!==undefined) return false;
  if(m.kind==='OCCURRENCE') return c.direction==='BECOME_PRESENT'?b.value===false:c.direction==='BECOME_ABSENT'&&b.value===true;
  if(m.kind==='TIME_OF_DAY') return c.direction==='EARLIER'||c.direction==='LATER';
  return c.direction==='DECREASE'?(b.value as number)>0:c.direction==='INCREASE';
}
export type GoalClarification = {
  statementVersion?:'PERSONAL_GOAL_V2'|'PERSONAL_GOAL_V3'|undefined;
  adoption?:'DRAFT'|'ADOPTED'|undefined;
  realityChange?:GoalRealityChange|undefined;
  intent?:'OBSERVABLE_CHANGE'|'OBEDIENCE_ONLY'|'DURATION_ONLY'|'UNSURE'|undefined;
  reduction?:'YES'|'NO'|'UNSURE'|undefined;
  observableChange?:string|undefined;
  originalExpectation?:string|undefined;
  protections?: Partial<Record<typeof goalProtectionDomains[number], GoalProtection | undefined>> | undefined;
};
const optionalGoalText = (value:string|undefined,maximum=2000):boolean => value===undefined || (typeof value==='string' && value.length<=maximum);
function matchingCondition(index:number|undefined,condition:string|undefined,conditions:string[]):boolean {
  return index!==undefined && Number.isInteger(index) && index>=0 && index<conditions.length &&
    !!condition?.trim() && conditions[index]===condition;
}
export function validGoalClarification(c:GoalClarification, conditions:string[]):boolean {
  return (c.statementVersion==='PERSONAL_GOAL_V3' ?
      (c.adoption==='DRAFT'||c.adoption==='ADOPTED')&&(c.realityChange===undefined||validRealityChange(c.realityChange)) :
      (c.statementVersion===undefined||c.statementVersion==='PERSONAL_GOAL_V2')&&c.adoption===undefined&&c.realityChange===undefined)
    && (c.intent===undefined || ['OBSERVABLE_CHANGE','OBEDIENCE_ONLY','DURATION_ONLY','UNSURE'].includes(c.intent))
    && (c.reduction===undefined || ['YES','NO','UNSURE'].includes(c.reduction))
    && optionalGoalText(c.observableChange) && optionalGoalText(c.originalExpectation,4000)
    && Object.entries(c.protections ?? {}).every(([key,p]) => goalProtectionDomains.some(k=>k===key) && !!p &&
      (p.kind==='CONDITION' ? Number.isInteger(p.index) && p.index>=0 && !!conditions[p.index]?.trim() :
        p.kind==='PROVIDED' ? optionalGoalText(p.condition) && optionalGoalText(p.caregiverAction) && optionalGoalText(p.observation) &&
          (p.index===undefined || matchingCondition(p.index,p.condition,conditions)) :
        p.kind==='NOT_APPLICABLE' ? optionalGoalText(p.reason) : p.kind==='NONE'||p.kind==='UNKNOWN'));
}
// Eligibility projection only: preserve the person's exact stored/returned raw text.
// Unicode Default_Ignorable_Code_Point / Cc are invisible for this check; trim
// Unicode White_Space and Punctuation at the outer boundary. Interior content
// and actual persisted text stay exact; no natural-language classification.
function goalVisibleEligibilityText(value:string|undefined):string {
  return (value??'').replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}]/gu,'').replace(/^[\p{White_Space}\p{Punctuation}]+|[\p{White_Space}\p{Punctuation}]+$/gu,'');
}
function goalActualRequiredText(value:string|undefined):boolean {
  const visible=goalVisibleEligibilityText(value);
  // Product §2.6: a whole required answer stating no content is not an actual measure.
  return visible!==''&&visible!=='无';
}
type GoalFormalTextFields = Pick<GoalContractInput,'observationMethod'|'observationWindow'|'parentActions'|'reviewPoint'>;
export function goalClarificationReady(c:GoalClarification|null|undefined,conditions:string[],digitalUse:boolean,target:string,fields:GoalFormalTextFields):boolean {
  const base=conditions.length>0&&conditions.every(goalActualRequiredText)&&goalActualRequiredText(target)&&
    goalActualRequiredText(fields.observationMethod)&&goalActualRequiredText(fields.observationWindow)&&fields.parentActions.length>0&&fields.parentActions.every(goalActualRequiredText)&&goalActualRequiredText(fields.reviewPoint)&&
    !!c&&validGoalClarification(c,conditions)&&(c.reduction==='YES'||c.reduction==='NO')&&
    (!digitalUse||goalProtectionDomains.every(k=>{
      const p=c.protections?.[k];
      return p?.kind==='PROVIDED'?matchingCondition(p.index,p.condition,conditions)&&goalActualRequiredText(p.condition)&&goalActualRequiredText(p.caregiverAction)&&goalActualRequiredText(p.observation):
        p?.kind==='NOT_APPLICABLE'&&goalActualRequiredText(p.reason);
    }));
  if(!base||!c) return false;
  if(c.statementVersion==='PERSONAL_GOAL_V3') return c.adoption==='ADOPTED'&&observationReady(c.realityChange);
  return !digitalUse&&c.statementVersion==='PERSONAL_GOAL_V2'&&c.intent==='OBSERVABLE_CHANGE'&&
    goalVisibleEligibilityText(target)!=='让孩子听话'&&goalActualRequiredText(c.observableChange)&&c.observableChange===target;
}

export interface GoalContractInput {
  clarification?:GoalClarification;
  problemFormulationId: string;
  problemFormulationVersion: number;
  baselineRefs: EvidenceRef[];
  targetDescription: string;
  observationMethod: string;
  observationWindow: string;
  protectiveConditions: string[];
  parentActions: string[];
  reviewPoint: string;
  dependencyRefs: GoalDependencyRef[];
  participantResponsibilities: GoalParticipantResponsibility[];
}

export interface GoalRow {
  clarification?:GoalClarification|null;
  id: string;
  goal_id: string;
  family_id: string;
  case_id: string;
  version: number;
  lifecycle_status: GoalLifecycleStatus;
  confirmation_state: GoalConfirmationState;
  review_state: GoalReviewState;
  problem_formulation_id: string;
  problem_formulation_version: number;
  baseline_refs: EvidenceRef[];
  target_description: string;
  observation_method: string;
  observation_window: string;
  protective_conditions: string[];
  parent_actions: string[];
  review_point: string;
  dependency_refs: GoalDependencyRef[];
  participant_responsibilities: GoalParticipantResponsibility[];
  saved_by_person_id: string;
  confirmed_by_person_id: string | null;
  confirmed_at: Date | null;
  supersedes_version: number | null;
  created_at: Date;
  updated_at: Date;
}

export type GoalRuntimeErrorCode =
  | 'VALIDATION_ERROR'
  | 'CASE_PHASE_CONFLICT'
  | 'CASE_NOT_FOUND';

export class GoalRuntimeError extends Error {
  readonly code: GoalRuntimeErrorCode;

  constructor(code: GoalRuntimeErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'GoalRuntimeError';
    this.code = code;
  }
}

export function goalError(
  code: GoalRuntimeErrorCode,
  message?: string
): GoalRuntimeError {
  return new GoalRuntimeError(code, message);
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function assertTextArray(value: readonly string[], name: string): void {
  if (value.length === 0 || value.some((item) => !nonBlank(item))) {
    throw goalError('VALIDATION_ERROR', name + ' must contain non-empty values');
  }
}

function assertEvidenceRefs(refs: readonly EvidenceRef[], name: string): void {
  if (refs.length === 0) {
    throw goalError('VALIDATION_ERROR', name + ' must not be empty');
  }
  for (const ref of refs) {
    if (
      !['DIALOGUE_MESSAGE', 'ASSERTION', 'OBSERVATION'].includes(ref.type) ||
      !UUID.test(ref.id)
    ) {
      throw goalError(
        'VALIDATION_ERROR',
        name + ' contains an invalid Evidence reference'
      );
    }
  }
}

function assertGoalDependencyRefs(
  refs: readonly DependencyRef[]
): asserts refs is readonly GoalDependencyRef[] {
  for (const ref of refs) {
    if (ref.type === 'EVIDENCE') {
      assertEvidenceRefs([ref.evidence], 'dependencyRefs');
      continue;
    }
    if (ref.type === 'CONSENT') {
      if (
        !UUID.test(ref.id) ||
        (ref.version !== undefined &&
          (!Number.isInteger(ref.version) ||
            ref.version < 1 ||
            ref.version > 2147483647))
      ) {
        throw goalError('VALIDATION_ERROR', 'dependencyRefs contains an invalid Consent reference');
      }
      continue;
    }
    if (ref.type === 'PACKAGE') {
      if (
        typeof ref.key !== 'string' ||
        ref.key.trim().length === 0 ||
        typeof ref.version !== 'string' ||
        ref.version.trim().length === 0
      ) {
        throw goalError('VALIDATION_ERROR', 'dependencyRefs contains an invalid Package reference');
      }
      continue;
    }
    throw goalError('VALIDATION_ERROR', 'Goal dependencyRefs only support EVIDENCE, CONSENT, or PACKAGE');
  }
}

export function assertGoalDependenciesCoverProblemFormulation(
  required: readonly DependencyRef[],
  candidate: readonly GoalDependencyRef[]
): void {
  assertGoalDependencyRefs(candidate);
  for (const dependency of required) {
    if (
      dependency.type !== 'EVIDENCE' &&
      dependency.type !== 'CONSENT' &&
      dependency.type !== 'PACKAGE'
    ) {
      throw goalError(
        'VALIDATION_ERROR',
        'Current Problem Formulation contains a dependency unsupported by Goal V1'
      );
    }
  }
  if (!isDependencySubset(required, candidate)) {
    throw goalError(
      'VALIDATION_ERROR',
      'Goal dependencyRefs must include the current Problem Formulation dependencies'
    );
  }
}

export function validateGoalContract(input: GoalContractInput, mode:'FORMAL'|'DRAFT_SAVE'='FORMAL'): void {
  if (!UUID.test(input.problemFormulationId)) {
    throw goalError('VALIDATION_ERROR', 'problemFormulationId is invalid');
  }
  if (
    !Number.isInteger(input.problemFormulationVersion) ||
    input.problemFormulationVersion < 1 ||
    input.problemFormulationVersion > 2147483647
  ) {
    throw goalError('VALIDATION_ERROR', 'problemFormulationVersion is invalid');
  }

  assertEvidenceRefs(input.baselineRefs, 'baselineRefs');
  if (!nonBlank(input.targetDescription)) {
    throw goalError('VALIDATION_ERROR', 'targetDescription is required');
  }
  const v3Draft=mode==='DRAFT_SAVE'&&input.clarification?.statementVersion==='PERSONAL_GOAL_V3'&&input.clarification.adoption==='DRAFT';
  if (!nonBlank(input.observationMethod)&&!(v3Draft&&input.observationMethod==='')) {
    throw goalError('VALIDATION_ERROR', 'observationMethod is required');
  }
  if (!nonBlank(input.observationWindow)&&!(v3Draft&&input.observationWindow==='')) {
    throw goalError('VALIDATION_ERROR', 'observationWindow is required');
  }
  const incompleteDraft=mode==='DRAFT_SAVE' && input.protectiveConditions.length===0
    && input.clarification!==undefined && input.clarification!==null;
  if (!incompleteDraft) assertTextArray(input.protectiveConditions, 'protectiveConditions');
  if(input.clarification && !validGoalClarification(input.clarification,input.protectiveConditions)) throw goalError('VALIDATION_ERROR','Goal clarification does not match this version');
  if(!(v3Draft&&input.parentActions.length===0)) assertTextArray(input.parentActions, 'parentActions');
  if (!nonBlank(input.reviewPoint)&&!(v3Draft&&input.reviewPoint==='')) {
    throw goalError('VALIDATION_ERROR', 'reviewPoint is required');
  }
  if (input.dependencyRefs.length === 0) {
    throw goalError('VALIDATION_ERROR', 'dependencyRefs must not be empty');
  }
  assertGoalDependencyRefs(input.dependencyRefs);

  for (const responsibility of input.participantResponsibilities) {
    if (
      !UUID.test(responsibility.personId) ||
      !nonBlank(responsibility.responsibility)
    ) {
      throw goalError('VALIDATION_ERROR', 'participant responsibility is invalid');
    }
    assertEvidenceRefs(
      responsibility.evidenceRefs,
      'participantResponsibilities.evidenceRefs'
    );
  }
}

export function normalizedGoalContract(
  input: GoalContractInput
): GoalContractInput {
  return {
    ...input,
    problemFormulationId: input.problemFormulationId.toLowerCase(),
    baselineRefs: canonicalEvidenceRefs(input.baselineRefs),
    dependencyRefs: canonicalDependencies(input.dependencyRefs) as GoalDependencyRef[],
    participantResponsibilities: [...input.participantResponsibilities]
      .map((item) => ({
        ...item,
        personId: item.personId.toLowerCase(),
        evidenceRefs: canonicalEvidenceRefs(item.evidenceRefs),
      }))
      .sort((a, b) =>
        (a.personId + ':' + a.responsibility).localeCompare(
          b.personId + ':' + b.responsibility
        )
      ),
  };
}

export function goalContractFromRow(row: GoalRow): GoalContractInput {
  return {
    problemFormulationId: row.problem_formulation_id,
    problemFormulationVersion: row.problem_formulation_version,
    baselineRefs: row.baseline_refs,
    ...(row.clarification ? {clarification:row.clarification} : {}),
    targetDescription: row.target_description,
    observationMethod: row.observation_method,
    observationWindow: row.observation_window,
    protectiveConditions: row.protective_conditions,
    parentActions: row.parent_actions,
    reviewPoint: row.review_point,
    dependencyRefs: row.dependency_refs,
    participantResponsibilities: row.participant_responsibilities,
  };
}

const GOAL_COLUMNS =
  'id, goal_id, family_id, case_id, version, lifecycle_status, ' +
  'confirmation_state, review_state, problem_formulation_id, ' +
  'problem_formulation_version, baseline_refs, target_description, ' +
  'observation_method, observation_window, protective_conditions, ' +
  'parent_actions, review_point, dependency_refs, ' +
  'participant_responsibilities, clarification, saved_by_person_id, ' +
  'confirmed_by_person_id, confirmed_at, supersedes_version, ' +
  'created_at, updated_at';

export async function lockActiveGoal(
  tx: PoolClient,
  caseId: string
): Promise<GoalRow | null> {
  const { rows } = await tx.query<GoalRow>(
    'SELECT ' +
      GOAL_COLUMNS +
      " FROM goals WHERE case_id=$1 AND lifecycle_status='ACTIVE' FOR UPDATE",
    [caseId]
  );
  if (rows.length > 1) throw new Error('GOAL_MULTIPLE_ACTIVE');
  return rows[0] ?? null;
}

export async function lockGoalVersion(
  tx: PoolClient,
  input: { caseId: string; goalId: string; goalVersion: number }
): Promise<GoalRow | null> {
  const { rows } = await tx.query<GoalRow>(
    'SELECT ' +
      GOAL_COLUMNS +
      ' FROM goals WHERE case_id=$1 AND goal_id=$2 AND version=$3 FOR UPDATE',
    [input.caseId, input.goalId, input.goalVersion]
  );
  return rows[0] ?? null;
}

export async function assertGoalResponsibilityEvidence(
  tx: PoolClient,
  caseId: string,
  responsibilities: readonly GoalParticipantResponsibility[]
): Promise<void> {
  if (responsibilities.length === 0) return;

  const { rows } = await tx.query<{ supported: boolean }>(
    'SELECT app.goal_responsibilities_supported($1,$2::jsonb) AS supported',
    [caseId, JSON.stringify(responsibilities)]
  );
  if (rows[0]?.supported !== true) {
    throw goalError(
      'VALIDATION_ERROR',
      'Participant responsibility requires the actor’s own current and action-specific evidence'
    );
  }
}

export async function insertGoalVersion(
  tx: PoolClient,
  input: {
    goalId: string | null;
    familyId: string;
    caseId: string;
    version: number;
    supersedesVersion: number | null;
    savedByPersonId: string;
    contract: GoalContractInput;
  }
): Promise<GoalRow> {
  const contract = normalizedGoalContract(input.contract);
  const sql =
    'INSERT INTO goals (' +
    'goal_id, family_id, case_id, version, ' +
    'problem_formulation_id, problem_formulation_version, ' +
    'baseline_refs, target_description, observation_method, observation_window, ' +
    'protective_conditions, parent_actions, review_point, dependency_refs, ' +
    'participant_responsibilities, saved_by_person_id, supersedes_version, clarification' +
    ') VALUES (' +
    'COALESCE($1::uuid, uuidv7()), $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, ' +
    '$11::jsonb, $12::jsonb, $13, $14::jsonb, $15::jsonb, $16, $17, $18::jsonb' +
    ') RETURNING ' +
    GOAL_COLUMNS;
  const { rows } = await tx.query<GoalRow>(sql, [
    input.goalId,
    input.familyId,
    input.caseId,
    input.version,
    contract.problemFormulationId,
    contract.problemFormulationVersion,
    JSON.stringify(contract.baselineRefs),
    contract.targetDescription,
    contract.observationMethod,
    contract.observationWindow,
    JSON.stringify(contract.protectiveConditions),
    JSON.stringify(contract.parentActions),
    contract.reviewPoint,
    JSON.stringify(contract.dependencyRefs),
    JSON.stringify(contract.participantResponsibilities),
    input.savedByPersonId,
    input.supersedesVersion,
    input.contract.clarification ? JSON.stringify(input.contract.clarification) : null,
  ]);
  const row = rows[0];
  if (!row) throw new Error('GOAL_INSERT_RETURNED_NO_ROW');
  return row;
}

export async function supersedeGoalVersion(
  tx: PoolClient,
  input: { goalId: string; goalVersion: number }
): Promise<void> {
  const result = await tx.query(
    "UPDATE goals " +
      "SET lifecycle_status='SUPERSEDED', updated_at=now() " +
      "WHERE goal_id=$1 AND version=$2 " +
      "AND lifecycle_status='ACTIVE' AND confirmation_state='UNCONFIRMED'",
    [input.goalId, input.goalVersion]
  );
  if (result.rowCount !== 1) {
    throw goalError('CASE_PHASE_CONFLICT', 'Goal version is not supersedable');
  }
}

export async function confirmGoalTransition(
  tx: PoolClient,
  input: {
    caseId: string;
    expectedCaseVersion: number;
    goalId: string;
    goalVersion: number;
    actorPersonId: string;
    fromPhase: 'GOALS';
    toPhase: 'PLANNING';
  }
): Promise<{ caseVersion: number; goal: GoalRow }> {
  const { rows } = await tx.query<{ case_version: number }>(
    'SELECT app.confirm_goal_transition($1,$2,$3,$4,$5) AS case_version',
    [input.caseId,input.expectedCaseVersion,input.goalId,input.goalVersion,input.actorPersonId]
  );
  const caseVersion=rows[0]?.case_version;
  if (typeof caseVersion !== 'number' || !Number.isInteger(caseVersion)) {
    throw goalError('CASE_PHASE_CONFLICT', 'Goal transition did not return a Case version');
  }
  const goal=await lockGoalVersion(tx,{caseId:input.caseId,goalId:input.goalId,goalVersion:input.goalVersion});
  if (!goal || goal.lifecycle_status!=='ACTIVE' || goal.review_state!=='CURRENT' ||
      goal.confirmation_state!=='CONFIRMED' ||
      goal.confirmed_by_person_id!==input.actorPersonId || goal.confirmed_at===null) {
    throw goalError('CASE_PHASE_CONFLICT', 'Goal transition did not confirm the target Goal');
  }
  return {caseVersion,goal};
}

export async function insertGoalAudit(
  tx: PoolClient,
  input: {
    familyId: string;
    actorAccountId: string;
    eventType: 'GOAL_SAVED';
    goalId: string;
    metadata: Record<string, unknown>;
  }
): Promise<void> {
  await tx.query(
    'INSERT INTO business_audit_events ' +
      '(family_id, actor_account_id, event_type, resource_type, resource_id, metadata) ' +
      "VALUES ($1,$2,$3,'GOAL',$4,$5::jsonb)",
    [
      input.familyId,
      input.actorAccountId,
      input.eventType,
      input.goalId,
      JSON.stringify(input.metadata),
    ]
  );
}
