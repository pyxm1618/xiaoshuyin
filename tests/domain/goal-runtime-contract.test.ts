import { describe, expect, it } from 'vitest';
import {
  assertGoalDependenciesCoverProblemFormulation,
  normalizedGoalContract,
  validateGoalContract,
  goalClarificationReady,
  goalObservationComparison,
  compareGoalObservationRecords,
  type GoalComparableObservationRecord,
  type GoalClarification,
  type DependencyRef,
  type GoalContractInput,
} from '@xiaoshuyin/domain';

const EVIDENCE_ID = '11111111-1111-4111-8111-111111111111';
const PERSON_ID = '22222222-2222-4222-8222-222222222222';
const PF_ID = '33333333-3333-4333-8333-333333333333';

function valid(): GoalContractInput {
  return {
    problemFormulationId: PF_ID,
    problemFormulationVersion: 1,
    baselineRefs: [{ type: 'ASSERTION', id: EVIDENCE_ID }],
    targetDescription: 'Reduce disruptive evening device use.',
    observationMethod: 'Record bedtime and conflict observations.',
    observationWindow: '14 days',
    protectiveConditions: ['Preserve required school contact.'],
    parentActions: ['Use the agreed transition prompt.'],
    reviewPoint: 'Review after 14 days.',
    dependencyRefs: [
      { type: 'EVIDENCE', evidence: { type: 'ASSERTION', id: EVIDENCE_ID } },
    ],
    participantResponsibilities: [],
  };
}

describe('Common Core Goal contract', () => {
  it('accepts the complete frozen minimum contract', () => {
    expect(() => validateGoalContract(valid())).not.toThrow();
  });

  it.each([
    ['baselineRefs', (x: GoalContractInput) => { x.baselineRefs = []; }],
    ['targetDescription', (x: GoalContractInput) => { x.targetDescription = ' '; }],
    ['observationMethod', (x: GoalContractInput) => { x.observationMethod = ''; }],
    ['observationWindow', (x: GoalContractInput) => { x.observationWindow = ''; }],
    ['protectiveConditions', (x: GoalContractInput) => { x.protectiveConditions = []; }],
    ['parentActions', (x: GoalContractInput) => { x.parentActions = []; }],
    ['reviewPoint', (x: GoalContractInput) => { x.reviewPoint = ''; }],
    ['dependencyRefs', (x: GoalContractInput) => { x.dependencyRefs = []; }],
  ] as const)('rejects incomplete %s', (_name, mutate) => {
    const input = valid();
    mutate(input);
    expect(() => validateGoalContract(input)).toThrow();
  });

  it.each([
    ['POLICY', { type: 'POLICY', key: 'policy', version: 'v1' }],
    ['CONTENT_VERSION', { type: 'CONTENT_VERSION', key: 'content', version: 'v1' }],
  ] as const)('rejects unsupported Goal %s dependency in the domain', (_type, dependency) => {
    const input = valid();
    (input.dependencyRefs as DependencyRef[]).push(dependency);
    expect(() => validateGoalContract(input)).toThrow(/only support EVIDENCE, CONSENT, or PACKAGE/);
  });

  it('accepts authorized PACKAGE dependency in Goal contract', () => {
    const input = valid();
    input.dependencyRefs.push({
      type: 'PACKAGE',
      key: 'DIGITAL_USE',
      version: 'v1',
    });
    expect(() => validateGoalContract(input)).not.toThrow();
  });

  it.each([
    ['empty key', { type: 'PACKAGE' as const, key: '', version: 'v1' }],
    ['empty version', { type: 'PACKAGE' as const, key: 'DIGITAL_USE', version: ' ' }],
  ])('rejects invalid PACKAGE dependency format: %s', (_name, dependency) => {
    const input = valid();
    input.dependencyRefs.push(dependency as any);
    expect(() => validateGoalContract(input)).toThrow(/invalid Package reference/);
  });

  it.each([
    ['POLICY', { type: 'POLICY', key: 'policy', version: 'v1' }],
    ['CONTENT_VERSION', { type: 'CONTENT_VERSION', key: 'content', version: 'v1' }],
  ] as const)(
    'fails closed when the current Problem Formulation requires unsupported %s',
    (_type, dependency) => {
      expect(() =>
        assertGoalDependenciesCoverProblemFormulation([dependency], valid().dependencyRefs)
      ).toThrow(/unsupported by Goal V1/);
    }
  );

  it('accepts Problem Formulation requiring PACKAGE:DIGITAL_USE:v1 and requires candidate to cover it', () => {
    const packageDep: DependencyRef = {
      type: 'PACKAGE',
      key: 'DIGITAL_USE',
      version: 'v1',
    };
    const base = valid();

    // Fails when Goal candidate does not cover the required PACKAGE dependency
    expect(() =>
      assertGoalDependenciesCoverProblemFormulation([packageDep], base.dependencyRefs)
    ).toThrow(/Goal dependencyRefs must include the current Problem Formulation dependencies/);

    // Passes when Goal candidate includes the required PACKAGE dependency
    const candidateWithPackage = [...base.dependencyRefs, packageDep];
    expect(() =>
      assertGoalDependenciesCoverProblemFormulation([packageDep], candidateWithPackage)
    ).not.toThrow();
  });

  it('requires traceable Evidence for represented participant responsibility', () => {
    const input = valid();
    input.participantResponsibilities = [{
      personId: PERSON_ID,
      responsibility: 'Follow the agreed device handoff.',
      evidenceRefs: [],
    }];
    expect(() => validateGoalContract(input)).toThrow(
      /participantResponsibilities\.evidenceRefs/
    );
  });

  it('canonicalizes identity refs for stable idempotency hashing', () => {
    const input = valid();
    input.problemFormulationId = PF_ID.toUpperCase();
    input.baselineRefs = [
      { type: 'ASSERTION', id: EVIDENCE_ID.toUpperCase() },
      { type: 'ASSERTION', id: EVIDENCE_ID },
    ];
    const normalized = normalizedGoalContract(input);
    expect(normalized.problemFormulationId).toBe(PF_ID);
    expect(normalized.baselineRefs).toEqual([
      { type: 'ASSERTION', id: EVIDENCE_ID },
    ]);
  });
});

it('distinguishes incomplete or contradictory authored drafts from a non-Digital Use goal without inventing three scene protections',()=>{
  const target='After the shared meal we can agree on one question and record what we each actually said.';
  const c:GoalClarification={statementVersion:'PERSONAL_GOAL_V2',intent:'OBSERVABLE_CHANGE',reduction:'NO',observableChange:target};
  expect(goalClarificationReady(c,['Preserve the usual family routine.'],false,target,valid())).toBe(true);
  expect(goalClarificationReady(c,['Preserve the usual family routine.'],true,target,valid())).toBe(false);
  expect(goalClarificationReady(c,[],false,'Different version',valid())).toBe(false);
  expect(goalClarificationReady({...c,statementVersion:undefined},[],false,target,valid())).toBe(false);
});

it('permits an explicitly structured empty protective draft only for SAVE, not legacy or formal validation',()=>{
  const blank={...valid(),protectiveConditions:[]};
  expect(()=>validateGoalContract(blank,'DRAFT_SAVE')).toThrow(/protectiveConditions/);
  for(const clarification of [{},{protections:{sleep:{kind:'UNKNOWN'} as const}}]){
    const draft={...blank,clarification};
    expect(()=>validateGoalContract(draft,'DRAFT_SAVE')).not.toThrow();
    expect(()=>validateGoalContract(draft)).toThrow(/protectiveConditions/);
  }
  const adopted={statementVersion:'PERSONAL_GOAL_V2',intent:'OBSERVABLE_CHANGE',reduction:'NO',observableChange:blank.targetDescription} as const;
  expect(goalClarificationReady(adopted,[],false,blank.targetDescription,blank)).toBe(false);
});


it('formal Goal rejects the exact Authority example, whole no-content answers and Unicode-visible emptiness while preserving drafts and legitimate containing words',()=>{
 const target='不再只要求孩子听话，减少实际冲突并记录入睡时间';
 const input={...valid(),targetDescription:target,protectiveConditions:['维持原睡眠','必要学习联系可用','有冲突先暂停']};
 const protections=Object.fromEntries(['sleep','necessaryLearningOrContact','familyConflict'].map((key,i)=>[key,{kind:'PROVIDED' as const,index:i,condition:input.protectiveConditions[i],caregiverAction:'本人按约行动',observation:'本人观察实际情况'}]));
 const c:GoalClarification={statementVersion:'PERSONAL_GOAL_V2',intent:'OBSERVABLE_CHANGE',reduction:'YES',observableChange:target,protections};
 expect(goalClarificationReady(c,input.protectiveConditions,false,target,input)).toBe(true);
 const v3:GoalClarification={...c,statementVersion:'PERSONAL_GOAL_V3',adoption:'ADOPTED',realityChange:{
   definition:{who:'SELF_AND_TARGET',context:'睡前',event:'争执',recognizer:'双方提高音量打断'},
   measurement:{kind:'EVENT_COUNT',countUnit:'TIMES',episodeStart:'提高音量打断',episodeEnd:'恢复正常交流'},
   baseline:{ref:{type:'DIALOGUE_MESSAGE',id:EVIDENCE_ID},recordedAt:'2026-12-31T10:00:00.000Z',reportWindow:'本周',
     reportClause:{start:0,end:8},windowSpan:{start:0,end:2},contextSpan:{start:2,end:4},eventSpan:{start:4,end:6},valueSpan:{start:6,end:8},value:3},
   comparison:{direction:'DECREASE'},
 }};
 expect(goalClarificationReady(v3,input.protectiveConditions,true,target,input)).toBe(true);
 for(const raw of ['让孩子听话','\u200b让孩子听话\uFEFF','让孩子听话。','（让孩子听话！）','“让孩子听话”','……',' \u200b让孩子听话. \uFEFF','无','无。','（无！）','？！','\u200b','\u2060\uFE0F\u{E0100}','\u3000\u200b']){
  const draft={...input,targetDescription:raw,clarification:{...c,observableChange:raw}};
  expect(()=>validateGoalContract(draft,'DRAFT_SAVE')).not.toThrow();expect(goalClarificationReady(draft.clarification,draft.protectiveConditions,false,raw,draft)).toBe(false);
 }
 for(const value of ['无','无。','“无”','(无!)','　《 无。 》　','？！','\u200b','\u{E0100}\uFEFF']){
  for(const field of ['observationMethod','observationWindow','reviewPoint'] as const){const draft={...input,[field]:value};expect(goalClarificationReady(c,input.protectiveConditions,false,target,draft)).toBe(false);}
  expect(goalClarificationReady(c,input.protectiveConditions,false,target,{...input,parentActions:[value]})).toBe(false);
  expect(goalClarificationReady({...v3,protections:{...protections,sleep:{...protections.sleep!,caregiverAction:value}}},input.protectiveConditions,true,target,input)).toBe(false);
  expect(goalClarificationReady({...v3,protections:{...protections,sleep:{...protections.sleep!,observation:value}}},input.protectiveConditions,true,target,input)).toBe(false);
  expect(goalClarificationReady({...v3,protections:{...protections,sleep:{kind:'NOT_APPLICABLE',reason:value}}},input.protectiveConditions,true,target,input)).toBe(false);
 }
 // Do not ban Chinese words, valid numbers with actual protections, emoji sequences or inclusive Unicode shaping.
 for(const raw of ['每天少玩两个小时','不再只要求孩子听话','共同安排学习联系，无额外冲突','晚饭👩‍👧一起坐下','家庭 العربية 文字','不再只要求孩子听话。','无额外冲突，正常睡眠。','共同观察两小时（仅作量度）。','关注C++学习的实际安排。']){
  expect(goalClarificationReady({...c,observableChange:raw},input.protectiveConditions,false,raw,input)).toBe(true);
 }
});

it('M1.4 preserves old text drafts but requires the actual V3 observation for new Digital Use confirmations',()=>{
 const target='让孩子更听话';
 const input={...valid(),targetDescription:target,protectiveConditions:['维持原睡眠','必要学习联系可用','有冲突先暂停']};
 const protections=Object.fromEntries(['sleep','necessaryLearningOrContact','familyConflict'].map((key,i)=>[key,{kind:'PROVIDED' as const,index:i,condition:input.protectiveConditions[i],caregiverAction:'本人按约行动',observation:'本人观察实际情况'}]));
 const old:GoalClarification={statementVersion:'PERSONAL_GOAL_V2',intent:'OBSERVABLE_CHANGE',reduction:'NO',observableChange:target,protections};
 expect(()=>validateGoalContract({...input,clarification:old},'DRAFT_SAVE')).not.toThrow();
 expect(goalClarificationReady(old,input.protectiveConditions,true,target,input)).toBe(false);
 expect(goalClarificationReady(old,input.protectiveConditions,false,target,input)).toBe(true);
});

it('M1.4 compares same-definition observations in four typed ways without assigning a clinical score',()=>{
 expect(goalObservationComparison('EVENT_COUNT',{direction:'DECREASE'},3,1)).toBe(true);
 expect(goalObservationComparison('EVENT_COUNT',{direction:'DECREASE'},3,3)).toBe(false);
 expect(goalObservationComparison('EVENT_COUNT',{direction:'DECREASE'},3,true)).toBe(false);
 expect(goalObservationComparison('OCCURRENCE',{direction:'BECOME_PRESENT'},false,true)).toBe(true);
 expect(goalObservationComparison('OCCURRENCE',{direction:'BECOME_PRESENT'},true,true)).toBe(false);
 expect(goalObservationComparison('TIME_OF_DAY',{direction:'EARLIER'},10,1430,720)).toBe(true); // 00:10 -> 23:50 within one night
 expect(goalObservationComparison('TIME_OF_DAY',{direction:'EARLIER'},10,1430,0)).toBe(false);
 expect(goalObservationComparison('DURATION',{direction:'DECREASE'},25,10)).toBe(true);
 expect(goalObservationComparison('DURATION',{direction:'TARGET',threshold:10},25,10)).toBe(true);
});

it('M1.4 only compares actual observation records with the same reporter, subjects, definition, measure and window length',()=>{
 const baseline:GoalComparableObservationRecord={
   definition:{who:'SELF',context:'睡前',event:'争执',recognizer:'本人提高音量打断对话'},
   measurement:{kind:'EVENT_COUNT',countUnit:'TIMES',episodeStart:'本人提高音量打断',episodeEnd:'恢复正常交流'},
   reporterPersonId:PERSON_ID,subjectPersonIds:[PERSON_ID],window:{from:'2026-12-21',through:'2026-12-27'},
   observedOn:'2026-12-27',context:'睡前',event:'争执',observedCondition:'本周记录三次本人提高音量打断后恢复交流',value:3};
 const later:GoalComparableObservationRecord={...baseline,window:{from:'2026-12-28',through:'2027-01-03'},observedOn:'2027-01-03',
   observedCondition:'同一记录口径下，期间只有一次本人提高音量打断后恢复交流',value:1};
 expect(compareGoalObservationRecords(baseline,later,{direction:'DECREASE'})).toBe(true);
 expect(compareGoalObservationRecords(baseline,{...later,value:3},{direction:'DECREASE'})).toBe(false);
 for(const changed of [
   {...later,definition:{...later.definition,recognizer:'另一项不同的生活变化'}},
   {...later,measurement:{...later.measurement,countUnit:'DAYS' as const}},
   {...later,reporterPersonId:PF_ID,subjectPersonIds:[PF_ID]},
   {...later,subjectPersonIds:[PF_ID]},
   {...later,window:{from:'2026-12-28',through:'2027-01-04'}},
   {...later,observedOn:'2027-01-04'},
   {...later,event:'另一项独立保护观察'},
   {...later,observedCondition:''},
 ])expect(compareGoalObservationRecords(baseline,changed,{direction:'DECREASE'})).toBeNull();
});
