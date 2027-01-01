import { describe, expect, it } from 'vitest';
import { authorize } from '@xiaoshuyin/authorization';
import {
  CompleteDigitalUseNodeRequest,
  StartDigitalUseAssessmentRequest,
} from '@xiaoshuyin/contracts';
import { IDEMPOTENCY_COMMAND_TYPES } from '@xiaoshuyin/domain';

const familyId='00000000-0000-7000-8000-000000000001';
const caseId='00000000-0000-7000-8000-000000000002';
const personId='00000000-0000-7000-8000-000000000003';
const accountId='00000000-0000-7000-8000-000000000004';

function decide(action: 'CASE_READ_ASSESSMENT_SCENE'|'CASE_RESPOND_ASSESSMENT_SCENE', manager=true) {
  return authorize({
    actor:{accountId,personId}, product:'V1',
    family:{familyId}, case:{caseId},
    resource:{type:'CASE',familyId,caseId},
    action, purpose:'FAMILY_MANAGEMENT',
    facts:{
      membership:true,
      familyCreatedByPersonId: manager ? personId : '00000000-0000-7000-8000-000000000099',
      actorAgeBand:'ADULT',
      guardianPersonId:null,
      targetIsFamilyMember:false,
      familyId,
    },
  });
}

describe('T1204 Scene contracts and authorization', () => {
  it('authorizes only the existing family-manager Case dimension', () => {
    expect(decide('CASE_READ_ASSESSMENT_SCENE').decision).toBe('ALLOW');
    expect(decide('CASE_RESPOND_ASSESSMENT_SCENE').decision).toBe('ALLOW');
    expect(decide('CASE_READ_ASSESSMENT_SCENE', false)).toEqual({
      decision:'DENY', reason:'NOT_FAMILY_MANAGER',
    });
  });

  it('does not accept client-owned family/package/route authority', () => {
    expect(StartDigitalUseAssessmentRequest.safeParse({expectedCaseVersion:1,familyId}).success).toBe(false);
    expect(CompleteDigitalUseNodeRequest.safeParse({
      expectedCaseVersion:1,
      expectedNodeRevision:1,
      nextNode:'A2003',
      response:{answer:true},
    }).success).toBe(false);
  });

  it('registers resume/node-response identities in the one idempotency vocabulary', () => {
    expect(IDEMPOTENCY_COMMAND_TYPES).toContain('DIGITAL_USE_ASSESSMENT_RESUME');
    expect(IDEMPOTENCY_COMMAND_TYPES).toContain('DIGITAL_USE_NODE_RESPONSE');
  });
});

describe('M1 exact review intent never falls into ordinary assessment submission', () => {
  const original = {
    targetPersonId: personId, expectedCaseVersion: 8, expectedNodeRevision: 3, expectedScenePackageVersion: 'v1',
    response: { action: 'RECHECK_PROBLEM_FORMULATION', expectedFormulationId: caseId,
      expectedFormulationVersion: 2, manualReviewAction: 'RECHECK_CURRENT_BASIS' },
  };
  it('accepts only the two actual explicit review intents, never an arbitrary decision', async () => {
    const {CompleteDigitalUseNodeRecheckRequest, DigitalUseSceneNodeSubmissionRequest} = await import('@xiaoshuyin/contracts');
    const {parseDigitalUseNodeSubmission} = await import('../../apps/server/api/src/routes/digital-use-assessment.js');
    for(const mode of ['RECHECK_CURRENT_BASIS','REVIEW_SEPARATELY']){
      const body={...original,response:{...original.response,manualReviewAction:mode}};
      expect(CompleteDigitalUseNodeRecheckRequest.safeParse(body).success).toBe(true);
      expect(DigitalUseSceneNodeSubmissionRequest.safeParse(body).success).toBe(true);
      expect(parseDigitalUseNodeSubmission('01003',body)).toEqual({kind:'RECHECK',body});
      for (const node of ['01002','A1001','A2001','A2010']) {
        expect(() => parseDigitalUseNodeSubmission(node,body)).toThrow(expect.objectContaining({statusCode:422}));
      }
    }
    for(const change of [
      {response:{...original.response,reviewDecision:'MATERIAL_CHANGE'}},
      {response:{...original.response,action:'RECHECK_ONLY'}},
      {response:{...original.response,expectedFormulationVersion:0}},
      {response:{...original.response,expectedFormulationVersion:2147483648}},
      {response:{...original.response,expectedFormulationId:personId+'INVALID'}},
      {response:{...original.response,manualReviewAction:'AUTO'}},
      {response:{...original.response,manualReviewAction:undefined}},
      {response:{...original.response,state:'KNOWN',selection:'B'}},
      {response:{...original.response,actor:{personId}}},
      {response:{...original.response,sourceRefs:[]}},
      {response:{...original.response,expectedFormulationVersion:'2'}},
      {expectedScenePackageVersion:undefined},
      {expectedScenePackageVersion:'v2'},
      {expectedIntakePublicationRef:'abcdef'},
      {expectedTargetRevision:2},
      {expectedSelectionRevision:0},
      {phase:'GOALS'},
      {expectedNodeRevision:-1},
    ]){
      const b={...original,...change};
      expect(CompleteDigitalUseNodeRecheckRequest.safeParse(b).success).toBe(false);
      expect(DigitalUseSceneNodeSubmissionRequest.safeParse(b).success).toBe(false);
      expect(() => parseDigitalUseNodeSubmission('01003',b)).toThrow(expect.objectContaining({statusCode:422}));
    }
    const unknown01003={...original,response:{action:'RECHECK_ANYTHING'}};
    expect(()=>parseDigitalUseNodeSubmission('01003',unknown01003)).toThrow(expect.objectContaining({statusCode:422}));
  });

  it('preserves old assessment/action and after-advice shape and exact validation', async () => {
    const {DigitalUseSceneNodeSubmissionRequest} = await import('@xiaoshuyin/contracts');
    const {parseDigitalUseNodeSubmission} = await import('../../apps/server/api/src/routes/digital-use-assessment.js');
    const base={targetPersonId:personId,expectedCaseVersion:8,expectedNodeRevision:3};
    for(const [n,response] of [
      ['01003',{state:'KNOWN',selection:'B'}],['01003',{state:'DECLINED'}],
      ['01002',{state:'KNOWN',selections:['A','F']}],['A2001',{action:'EXIT'}],
      ['A2010',{action:'GENERATE_SUMMARY'}],['A4011',{action:'EXECUTION_FEEDBACK',note:'fixture'}]
    ] as const){
      const b={...base,response};
      expect(DigitalUseSceneNodeSubmissionRequest.safeParse(b).success).toBe(true);
      expect(parseDigitalUseNodeSubmission(n,b)).toEqual({kind:'LEGACY',body:b});
    }
    const continuation={...base,expectedScenePackageVersion:'v1',response:{
      action:'CONTINUE_AFTER_ADVICE',choice:'CONTINUE_DIGITAL_USE',expectedAdviceRevision:2}};
    expect(parseDigitalUseNodeSubmission('A2001',continuation)).toEqual({kind:'LEGACY',body:continuation});
    expect(()=>parseDigitalUseNodeSubmission('01003',continuation)).toThrow(expect.objectContaining({statusCode:422}));
    expect(()=>parseDigitalUseNodeSubmission('A2001',{...continuation,expectedSelectionRevision:1})).toThrow(expect.objectContaining({statusCode:422}));
  });

  it('parses only a single literal opt-in on both raw URL and actual query, without replacing the legacy no-view branch', async () => {
    const {readDigitalUseSceneViewQuery} = await import('../../apps/server/api/src/routes/digital-use-assessment.js');
    expect(readDigitalUseSceneViewQuery({},'/scene')).toBeNull();
    expect(readDigitalUseSceneViewQuery({oldOptional:'x'},'/scene?oldOptional=x')).toBeNull();
    for(const view of ['PROBLEM_FORMULATION_RECHECK','A2001_AFTER_ADVICE']){
      expect(readDigitalUseSceneViewQuery({view},'/scene?view='+view)).toBe(view);
      expect(readDigitalUseSceneViewQuery({view},'/scene?v%69ew='+view)).toBe(view);
      for (const [query,raw] of [
        [{view},'/scene?view='+view+'&view='+view],
        [{view},'/scene?view='+view+'&v%69ew=A2001_AFTER_ADVICE'],
        [{view},'/scene?view='+view+'&%5F%5Fproto%5F%5F=x'],
        [{view},'/scene?view='+view+'&extra=x'],
        [{view:['PROBLEM_FORMULATION_RECHECK','A2001_AFTER_ADVICE']},'/scene?view='+view],
        [{},'/scene?view='+view],
        [{view},'/scene'],
      ] as const) expect(()=>readDigitalUseSceneViewQuery(query,raw)).toThrow(expect.objectContaining({statusCode:422}));
    }
    expect(()=>readDigitalUseSceneViewQuery({view:'other'},'/scene?view=other')).toThrow(expect.objectContaining({statusCode:422}));
    expect(()=>readDigitalUseSceneViewQuery({'view[]':'PROBLEM_FORMULATION_RECHECK'},'/scene?view%5B%5D=PROBLEM_FORMULATION_RECHECK')).toThrow(expect.objectContaining({statusCode:422}));
  });
});

it('M1 prefilter distinguishes affected, possible presentation and ineligible without treating any as authority', async () => {
  const {classifyDigitalUseRecheckPhase}=await import('../../apps/server/api/src/services/digital-use-assessment.js');
  const goals={status:'OPEN',phase:'GOALS',is_primary:true} as const;
  const affected={status:'CONFIRMED',review_state:'NEEDS_REVIEW'} as const;
  expect(classifyDigitalUseRecheckPhase(goals,affected)).toBe('AFFECTED_CURRENT');
  expect(classifyDigitalUseRecheckPhase(goals,{status:'CONFIRMED',review_state:'CURRENT'})).toBe('POSSIBLE_RECHECK_PRESENTATION');
  expect(classifyDigitalUseRecheckPhase({...goals,phase:'PROBLEM_FORMULATION'},{status:'PRESENTED',review_state:'CURRENT'})).toBe('POSSIBLE_RECHECK_PRESENTATION');
  for(const phase of ['ASSESSMENT','PLANNING','EXECUTION','REVIEW','CLOSED'] as const){
    expect(classifyDigitalUseRecheckPhase({...goals,phase},affected)).toBeNull();
  }
  expect(classifyDigitalUseRecheckPhase({...goals,status:'SAFETY_HOLD'},affected)).toBeNull();
  expect(classifyDigitalUseRecheckPhase({...goals,is_primary:false},affected)).toBeNull();
  expect(classifyDigitalUseRecheckPhase(goals,{status:'DISPUTED',review_state:'CURRENT'})).toBeNull();
  expect(classifyDigitalUseRecheckPhase(goals,null)).toBeNull();
});

it('M1 private review view has strict disjoint available/presented shapes and never returns unverifiable historical text',async()=>{
  const {DigitalUseProblemFormulationRecheckViewResponse} = await import('@xiaoshuyin/contracts');
  const base={caseId,caseVersion:8,targetPersonId:personId,scenePackageVersion:'v1',nodeRevision:3,
    formulationId:familyId,formulationVersion:2,manualReview:'AUTOMATIC_ONLY',items:[]};
  const available={...base,status:'AVAILABLE',allowedActions:['RECHECK_PROBLEM_FORMULATION'],
    currentBasis:{primaryProblem:'当前自动理解',alternativeExplanations:['当前待核解释']}};
  const presented={...base,status:'PRESENTED_RECHECK'};
  expect(DigitalUseProblemFormulationRecheckViewResponse.safeParse(available).success).toBe(true);
  expect(DigitalUseProblemFormulationRecheckViewResponse.safeParse(presented).success).toBe(true);
  expect(DigitalUseProblemFormulationRecheckViewResponse.safeParse({status:'UNAVAILABLE'}).success).toBe(true);
  const earlier='2026-12-17T10:15:30.000Z';
  expect(DigitalUseProblemFormulationRecheckViewResponse.safeParse({
    ...presented,manualReview:'PRESERVABLE_APPEND',items:[{kind:'RETAINED_APPEND',text:'本人过去的实际补充',originalRecordedAt:earlier,attribution:'SELF'}],
  }).success).toBe(true);
  expect(DigitalUseProblemFormulationRecheckViewResponse.safeParse({
    ...available,manualReview:'SEPARATE_REVIEW_REQUIRED',items:[{kind:'SEPARATE_REVIEW',text:'本人曾改过的文字',originalRecordedAt:earlier,attribution:'SELF'},{kind:'UNAVAILABLE'}]
  }).success).toBe(true);
  for(const bad of [
    {...presented,allowedActions:['RECHECK_PROBLEM_FORMULATION']},
    {...available,allowedActions:[]},
    {...available,currentBasis:{...available.currentBasis,sourceMessage:'raw'}},
    {...available,allowedActions:['REVIEW_SEPARATELY']},
    {...presented,manualReview:'ANY'},
    {...available,formulationVersion:0},
    {...available,items:[{kind:'UNAVAILABLE',text:'private leak'}]},
    {...available,items:[{kind:'RETAINED_APPEND',text:'unverified'}]},
    {...available,items:[{kind:'SEPARATE_REVIEW',text:'public text',originalRecordedAt:earlier,attribution:'OTHER'}]},
    {...available,items:[{kind:'RETAINED_APPEND',text:'old text',originalRecordedAt:earlier,attribution:'SELF',accountId}]},
    {status:'UNAVAILABLE',caseId},
    {...presented,rawAudit:{metadata:'private'}},
    {...available,manualReview:'AUTOMATIC_ONLY',items:[{kind:'RETAINED_APPEND',text:'old text',originalRecordedAt:earlier,attribution:'SELF'}]},
  ]) expect(DigitalUseProblemFormulationRecheckViewResponse.safeParse(bad).success).toBe(false);
});
