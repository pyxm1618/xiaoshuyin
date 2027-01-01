/** Synthetic authored facts for tests of live Digital Use Goal eligibility.
 * This uses the same prospective 120 endpoint as the actual caregiver. No
 * administrator inserts a proof; ordinary application SAVE must adopt it.
 */
import type {FastifyInstance} from 'fastify';
import {expect} from 'vitest';
import {auth,commandHeaders} from '../setup/api.js';
import type {GoalClarification,GoalContractInput} from '@xiaoshuyin/domain';

export const goalFixtureRaw='本周睡前争执三次，希望下周减少争执；我会提前商量睡前安排，记录实际争执次数';
export function quoteSpan(raw:string,quoted:string) {
  const at=raw.indexOf(quoted);
  if(at<0)throw new Error('Missing authored observation span');
  const start=[...raw.slice(0,at)].length;
  return {start,end:start+[...quoted].length};
}
export async function recordGoalFixtureObservation(app:FastifyInstance,input:{token:string;caseId:string;caseVersion:number;formulationId:string;formulationVersion:number}){
  const path='/api/v1/cases/'+input.caseId+'/messages';
  const response=await app.inject({method:'POST',url:path,headers:commandHeaders(input.token,'v3-authored-observation'),payload:{
    mode:'FIRST_GOAL_BASELINE',expectedCaseVersion:input.caseVersion,formulationId:input.formulationId,formulationVersion:input.formulationVersion,content:goalFixtureRaw}});
  expect(response.statusCode,response.body).toBe(201);
  const row=response.json() as {id:string;recordedAt:string;caseId:string};
  expect(row.caseId).toBe(input.caseId);
  const receipt=await app.inject({method:'GET',url:path+'/first-goal-baseline-receipt',headers:auth(input.token)});
  expect(receipt.statusCode,receipt.body).toBe(200);
  expect(receipt.json()).toMatchObject({state:'AVAILABLE',messageId:row.id,content:goalFixtureRaw,
    caseVersion:input.caseVersion,formulationId:input.formulationId,formulationVersion:input.formulationVersion,recordedAt:row.recordedAt});
  return row;
}
type FixturePayload=Pick<GoalContractInput,'protectiveConditions'|'parentActions'|'observationMethod'|'baselineRefs'|'dependencyRefs'> & {clarification?:GoalClarification};
export function withGoalFixtureObservation<P extends FixturePayload>(base:P, receipt:{id:string;recordedAt:string}){
  const evidence={type:'DIALOGUE_MESSAGE' as const,id:receipt.id};
  const raw=goalFixtureRaw;
  const clarification:GoalClarification={...base.clarification,statementVersion:'PERSONAL_GOAL_V3',adoption:'ADOPTED',reduction:base.clarification?.reduction??'NO',
    realityChange:{definition:{who:'SELF_AND_TARGET',context:'睡前',event:'争执',recognizer:'双方提高音量打断对方'},
      measurement:{kind:'EVENT_COUNT',countUnit:'TIMES',episodeStart:'双方提高音量打断对方',episodeEnd:'恢复正常交流'},
      baseline:{ref:evidence,recordedAt:receipt.recordedAt,reportWindow:'本周',reportClause:quoteSpan(raw,'本周睡前争执三次'),
        windowSpan:quoteSpan(raw,'本周'),contextSpan:quoteSpan(raw,'睡前'),eventSpan:quoteSpan(raw,'争执'),valueSpan:quoteSpan(raw,'三次'),value:3},
      comparison:{direction:'DECREASE'},provenance:{context:{kind:'PRIOR_OWN_SOURCE',span:quoteSpan(raw,'睡前')},event:{kind:'PRIOR_OWN_SOURCE',span:quoteSpan(raw,'争执')},
        reportWindow:{kind:'PRIOR_OWN_SOURCE',span:quoteSpan(raw,'本周')},recognizer:{kind:'THIS_SAVE'},observationMethod:{kind:'THIS_SAVE'},parentAction:{kind:'THIS_SAVE'}}}};
  // Preserve the original fixture's evidence dependencies and behavior under
  // test. Record actual typed event occurrences in addition to the original
  // protection observations, not instead of them.
  return {...base,clarification,observationMethod:base.observationMethod+'；按定义记录睡前实际争执次数',
    baselineRefs:[...base.baselineRefs.filter(r=>r.type!=='DIALOGUE_MESSAGE'||r.id!==receipt.id),evidence],
    dependencyRefs:[...base.dependencyRefs.filter(r=>r.type!=='EVIDENCE'||r.evidence.id!==receipt.id),{type:'EVIDENCE' as const,evidence}]};
}
