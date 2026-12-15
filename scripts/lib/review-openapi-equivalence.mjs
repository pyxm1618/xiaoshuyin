// T007/OR3: bounded comparison for the self-contained 3.1 Review attachment.
// Unlike the legacy normalizer, retain all validation bounds/patterns. Only
// the exact UUID/UTC generator patterns recorded by Audit 1 are acknowledged.
import { isDeepStrictEqual } from 'node:util';

const UUID_PATTERN = '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$';
const UTC_PATTERN = '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z))$';
const presentation = new Set(['description','title','$schema','examples','example']);
function resolve(node, root) {
  if (!node?.$ref) return node;
  if (!node.$ref.startsWith('#/')) throw new Error('Review contract requires local refs');
  const value=node.$ref.slice(2).split('/').reduce((value,key)=>value?.[key.replace(/~1/g,'/').replace(/~0/g,'~')],root);
  if (!value) throw new Error(`Unresolved Review reference: ${node.$ref}`);
  return resolve(value,root);
}
function sorted(values) { return [...values].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))); }

export function canonicalReviewSchema(input, root, differences = []) {
  const node=resolve(input,root);
  if (Array.isArray(node)) return node.map(value=>canonicalReviewSchema(value,root,differences));
  if (node===null || typeof node!=='object') return node;
  // The attachment uses exactly this Error + code intersection. Merge only
  // its code properties, retaining the base's strict object/required contract.
  if (node.allOf?.length===2) {
    const base=resolve(node.allOf[0],root), restriction=resolve(node.allOf[1],root);
    if (base.type==='object' && Object.keys(restriction).length===1 &&
      Object.keys(restriction.properties??{}).join(',')==='code') {
      return canonicalReviewSchema({...base,properties:{...base.properties,code:{...base.properties.code,...restriction.properties.code}}},root,differences);
    }
  }
  const result={};
  for(const [key,value] of Object.entries(node)) {
    if(presentation.has(key) || key.startsWith('x-')) continue;
    if(key==='pattern' && ((node.format==='uuid' && value===UUID_PATTERN) || (node.format==='date-time' && value===UTC_PATTERN))) {
      differences.push({format:node.format,pattern:value});continue;
    }
    result[key]=canonicalReviewSchema(value,root,differences);
  }
  if(Object.hasOwn(result,'const')) { result.enum=[result.const];delete result.const; }
  if(result.enum) {
    result.enum=sorted(result.enum);
    const matches=value=>result.type==='integer'?Number.isInteger(value):result.type==='number'?typeof value==='number'
      :result.type==='null'?value===null:typeof value===result.type;
    if(result.type && result.enum.every(matches)) delete result.type; // redundant, not relaxed
  }
  for(const keyword of ['anyOf','oneOf']) {
    const branches=result[keyword];
    if(!branches) continue;
    // enum + null is precisely a nullable enum, NOT a nullable literal type.
    const enumerations=branches.map(branch=>Object.keys(branch).join(',')==='type' && branch.type==='null'?{enum:[null]}:branch);
    if(enumerations.every(branch=>Object.keys(branch).join(',')==='enum')) {
      const values=enumerations.flatMap(branch=>branch.enum);
      if(keyword==='anyOf' || new Set(values.map(JSON.stringify)).size===values.length) {
        delete result[keyword];result.enum=sorted([...new Map(values.map(value=>[JSON.stringify(value),value])).values()]);
      }
    } else result[keyword]=sorted(branches);
  }
  if(Array.isArray(result.required)) result.required=sorted(result.required);
  if(result.propertyNames?.type==='string' && Object.keys(result.propertyNames).length===1) delete result.propertyNames;
  if(result.additionalProperties && typeof result.additionalProperties==='object' && Object.keys(result.additionalProperties).length===0)
    result.additionalProperties=true;
  return Object.fromEntries(Object.entries(result).sort(([a],[b])=>a.localeCompare(b)));
}

export const REVIEW_GENERATED_SCHEMAS=['CaregiverOpenReviewRequest','CaregiverReviewOpenView','CaregiverReviewCollection',
  'CaregiverReviewPlanSnapshot','CaregiverReviewSourceIndexEntry','CaregiverReviewNotFound','CaregiverReviewInvalid','CaregiverReviewConflict',
  'CaregiverReviewUnauthenticated','CaregiverReviewInternalError'];

export function compareReviewOpenApi(frozen,generated) {
  const path='/api/v1/cases/{id}/reviews',fpath=frozen.paths?.[path],gpath=generated.paths?.[path];
  if(!fpath || !gpath) throw new Error('Missing Review path');
  const differences=[];
  const compare=(a,b,where)=>{
    const left=canonicalReviewSchema(a,frozen),right=canonicalReviewSchema(b,generated,differences);
    if(!isDeepStrictEqual(left,right)) throw new Error(`Review ${where} differs\nfrozen: ${JSON.stringify(left)}\ngenerated: ${JSON.stringify(right)}`);
  };
  for(const method of ['get','post']) {
    const f=fpath[method],g=gpath[method];
    if(!f || !g || f.operationId!==g.operationId) throw new Error(`Review ${method} operation differs`);
    compare(f.security??frozen.security,g.security??generated.security,`${method} security`);
    const params=(operation,pathItem,root)=>[...pathItem.parameters??[],...operation.parameters??[]].map(p=>resolve(p,root))
      .sort((a,b)=>`${a.in}:${a.name}`.localeCompare(`${b.in}:${b.name}`));
    compare(params(f,fpath,frozen),params(g,gpath,generated),`${method} parameters`);
    compare(f.requestBody??null,g.requestBody??null,`${method} request`);
    if(!isDeepStrictEqual(Object.keys(f.responses).sort(),Object.keys(g.responses).sort())) throw new Error(`Review ${method} status set differs`);
    for(const status of Object.keys(f.responses)) {
      const fr=resolve(f.responses[status],frozen),gr=resolve(g.responses[status],generated);
      compare(fr.content,gr.content,`${method} ${status} body`);
      if(status==='200') compare(fr.headers.ETag,gr.headers.ETag,`${method} ETag`);
    }
  }
  if(Object.keys(fpath).some(key=>['put','patch','delete'].includes(key)) || Object.keys(gpath).some(key=>['put','patch','delete'].includes(key)))
    throw new Error('Review Open/Read has an extra operation');
  return {operations:[`GET ${path}`,`POST ${path}`],schemas:REVIEW_GENERATED_SCHEMAS,
    acknowledgedPatterns:[...new Map(differences.map(value=>[value.format,value])).values()]};
}

// T007/RC3: finite projection of the two original YAMLs plus the exact delta
// frozen in caregiver-review-complete-http.md. This does not relax OPEN, the
// general normalizer, arbitrary patterns, status sets or unowned operations.
const REVIEW_COMPLETION_ACTIONS = ['CONTINUE','ADJUST_PLAN','REASSESS'];
const RFC3339_INSTANT_PATTERN = UTC_PATTERN.replace('(?:Z))$', '(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$');
const REVIEW_COMPLETION_SCHEMAS = [
  'CaregiverProtectionObservationRequest','CaregiverProtectionObservationReceipt','CaregiverProtectionObservationView',
  'CaregiverCompleteReviewRequest','CaregiverReviewMutationRequest',
  'CaregiverReviewHistoryQuery','CaregiverReviewCompletionBasis','CaregiverReviewCompletedView',
  'CaregiverReviewVersionView','CaregiverReviewFullHistoryCollection',
  'CaregiverPausePlanRequest','CaregiverResumePlanRequest','CaregiverPausePlanReceipt','CaregiverResumePlanReceipt',
  'CaregiverVoluntaryPlanView','CaregiverReviewMutationResponse','CaregiverReviewReadResponse'];

function voluntaryPlanSchemas({ id, version, hash, time, nextReview, open, complete, originalHistory, originalVersion }) {
  const strict = properties => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) });
  const literal = value => ({ enum: [value] });
  const discriminator = (...variants) => ({ oneOf: variants });
  const union = (...variants) => ({ anyOf: variants });
  const readView = literal('VOLUNTARY_PAUSE');
  const pause = literal('PAUSE_PLAN'), resume = literal('RESUME_PLAN');
  const review = n => strict({ id, version: literal(n) });
  const plan = strict({ id, version, contentHash: hash });
  const base = { caseId: id, caseVersion: version, plan, review: review(2),
    review_scope: literal('CASE_OVERALL'), actorPersonId: id, decidedAt: time };
  const pauseRequest = strict({ operation: pause, planVersionId: id, review: review(1) });
  const resumeRequest = strict({ operation: resume, planVersionId: id, review: review(2), nextReview });
  const pauseReceipt = strict({ operation: pause, ...base, nextAction: literal('PAUSE'),
    basis: literal('CAREGIVER_CHOICE'), planStatus: literal('PAUSED') });
  const resumeReceipt = strict({ operation: resume, ...base, planStatus: literal('ACTIVE'),
    nextReview: strict({ id, revision: version, dueAt: time, timezone: nextReview.properties.timezone }) });
  const voluntaryHistory = discriminator(strict({ view: readView, state: literal('UNAVAILABLE') }),
    strict({ view: readView, state: literal('AVAILABLE'), review_scope: literal('CASE_OVERALL'), plan,
      planStatus: { enum: ['ACTIVE', 'PAUSED', 'SUPERSEDED'] },
      target: union(discriminator(strict({ operation: pause, review: review(1) }),
        strict({ operation: resume, review: review(2) })), { type: 'null' }),
      history: { type: 'array', items: strict({ pause: pauseReceipt, resume: union(resumeReceipt, { type: 'null' }) }) },
    }));
  return {
    CaregiverPausePlanRequest: pauseRequest, CaregiverResumePlanRequest: resumeRequest,
    CaregiverPausePlanReceipt: pauseReceipt, CaregiverResumePlanReceipt: resumeReceipt,
    CaregiverVoluntaryPlanView: voluntaryHistory,
    CaregiverReviewMutationRequest: union(open, complete, discriminator(pauseRequest, resumeRequest)),
    CaregiverReviewMutationResponse: union(originalVersion, discriminator(pauseReceipt, resumeReceipt)),
    CaregiverReviewReadResponse: union(originalHistory, voluntaryHistory),
    CaregiverReviewHistoryQuery: union(
      strict({ view: literal('FULL_HISTORY') }),
      { ...strict({ planVersionId: id, view: literal('FULL_HISTORY') }), required: ['planVersionId'] },
      { ...strict({ planVersionId: id, view: readView }), required: ['view'] },
    ),
  };
}

function reviewWaitSchemas({ id, version, time, text }) {
  const strict = (properties, required = Object.keys(properties)) =>
    ({ type: 'object', additionalProperties: false, properties, required });
  const literal = value => ({ enum: [value] });
  const tagged = (...variants) => ({ oneOf: variants });
  const union = (...variants) => ({ anyOf: variants });
  const array = items => ({ type: 'array', items });
  const waitText = { ...text, maxLength: 8000 };
  const observation = { enum: ['NO_CHANGE', 'UNKNOWN', 'NOT_OBSERVED'] };
  const observed = literal('OBSERVED_CHANGE');
  const wait = literal('WAIT'), report = literal('REPORT_WAIT_OBSERVATION'), resume = literal('RESUME_AFTER_INFORMATION');
  const view = literal('WAIT_FOR_OWN_OBSERVATION');
  const exactReview = { planVersionId: id, review: strict({ id, version: literal(1) }) };
  const selection = { taskId: id, checkinId: id, observationMethod: text };
  const answer = union(strict({ state: observed, statement: waitText }),
    strict({ state: observation, statement: waitText }, ['state']));
  const base = { caseId: id, caseVersion: version, waitId: id, actorPersonId: id, recordedAt: time };
  const result = union(strict({ state: { enum: ['OBSERVED_CHANGE', ...observation.enum] }, statement: waitText,
    sourceRef: strict({ type: literal('ASSERTION'), id }) }), strict({ state: observation }));
  const waitReceipt = strict({ ...selection, operation: wait, ...base, ...exactReview,
    reason: waitText, nextAction: wait, expectedInformation: literal('CAREGIVER_OBSERVATION_REPORT'),
    reentryCondition: literal('CAREGIVER_REPORT_AND_CONFIRM_RESUME') });
  const reportReceipt = strict({ operation: report, ...base, reportId: id, result });
  const resumeReceipt = strict({ operation: resume, ...base, ...exactReview, reportId: id });
  const history = array(strict({ wait: waitReceipt,
    report: union(strict({ state: { enum: ['NOT_REPORTED','UNAVAILABLE'] } }),
      strict({ state: literal('REPORTED'), receipt: reportReceipt })),
    resume: union(resumeReceipt, { type: 'null' }) }));
  const target = union(tagged(strict({ operation: wait, ...exactReview, items: { ...array(strict(selection)), minItems: 1 } }),
    strict({ operation: report, ...exactReview, waitId: id, taskId: id, observationMethod: text }),
    strict({ operation: resume, ...exactReview, waitId: id, reportId: id })), { type: 'null' });
  return {
    request: tagged(strict({ operation: wait, ...exactReview, taskId: id, checkinId: id, reason: waitText }),
      strict({ operation: report, waitId: id, answer }), strict({ operation: resume, waitId: id, reportId: id })),
    receipt: tagged(waitReceipt, reportReceipt, resumeReceipt),
    view: tagged(strict({ view, state: literal('UNAVAILABLE') }),
      strict({ view, state: literal('AVAILABLE'), review_scope: literal('CASE_OVERALL'), target, history })),
    query: strict({ view }),
  };
}

// PO1/3/4: independent projection of plan-review-protection-observation.md.
function protectionObservationSchemas({id, version, text, time}) {
  const strict = (properties, required = Object.keys(properties)) =>
    ({ type: 'object', additionalProperties: false, properties, required });
  const literal = value => ({ enum: [value] });
  const nonempty = items => ({ type: 'array', minItems: 1, items });
  const view = literal('REVIEW_PROTECTION_OBSERVATIONS');
  const target = { planVersionId: id, review: strict({id, version: literal(1)}), goal: strict({id, version}) };
  const condition = { conditionIndex: {type:'integer', minimum:0, maximum:Number.MAX_SAFE_INTEGER},
    definitionRef: {type:'string', pattern:'^[a-f0-9]{64}$'} };
  const command = { operation: literal('RECORD_REVIEW_PROTECTION_OBSERVATION'), ...target, ...condition };
  const context = { caseId: id, caseVersion: version };
  const identity = { sourceRef: strict({type:literal('OBSERVATION'), id}), recordedAt: time };
  const known = literal('KNOWN'), unit = {type:'string'};
  const knownValue = {oneOf:[
    strict({state:known, type:literal('TEXT'), valueText:{type:'string'}}),
    strict({state:known, type:literal('NUMBER'), valueNumber:{type:'number'}, unit}, ['state','type','valueNumber']),
    strict({state:known, type:literal('BOOLEAN'), valueBoolean:{type:'boolean'}}),
  ]};
  const otherStates = ['UNKNOWN','NOT_COLLECTED','DECLINED','NOT_APPLICABLE'];
  const timed = fields => ({oneOf:[
    strict({...fields, occurredTimeState:known, occurredAt:time}),
    strict({...fields, occurredTimeState:literal('UNKNOWN'), occurredAt:{type:'null'}}),
  ]});
  const states = { valueStates: nonempty({enum:['KNOWN',...otherStates]}),
    occurredTimeStates: nonempty({enum:['KNOWN','UNKNOWN']}) };
  const input = {anyOf:[
    strict({...states, valueType:literal('NUMBER'), unit}, [...Object.keys(states),'valueType']),
    strict({...states, valueType:{enum:['TEXT','BOOLEAN']}}),
  ]};
  const conditions = nonempty(strict({...condition, condition:text, observationMethod:text, input,
    choices:{type:'array', items:timed({...identity, value:knownValue})}}));
  return {
    query:strict({view}),
    request:timed({...command, value:{anyOf:[knownValue, strict({state:{enum:otherStates}})]}}),
    receipt:strict({...command, ...context, ...identity}),
    view:{oneOf:[strict({view,state:literal('UNAVAILABLE')}),
      strict({view,state:literal('AVAILABLE'), ...context, ...target, conditions})]},
  };
}

export function compareReviewCompleteOpenApi(opened,total,generated) {
  const original=opened.components?.schemas, shared=total.components?.schemas;
  if(!original || !shared?.CompleteReviewRequest || !shared.ReviewCompletionBasis) throw new Error('Missing original Review contracts');
  const fromOpen=name=>canonicalReviewSchema(original[name],opened);
  const complete=canonicalReviewSchema(shared.CompleteReviewRequest,total);
  if(!isDeepStrictEqual(complete.required,sorted(['operation','planVersionId','review','requestedNextAction','rationale','sourceRefs'])) ||
    !isDeepStrictEqual(complete.properties.requestedNextAction.enum,sorted(REVIEW_COMPLETION_ACTIONS))) {
    throw new Error('Original Complete request changed outside the frozen transport delta');
  }
  const basis=canonicalReviewSchema(shared.ReviewCompletionBasis,total);
  const exactBasis={...basis,properties:{...basis.properties,rationale:fromOpen('Text'),sourceRefs:fromOpen('RefList')}};
  const common={...complete,properties:{...complete.properties,planVersionId:fromOpen('Id'),review:fromOpen('VersionRef'),
    rationale:fromOpen('Text'),sourceRefs:fromOpen('RefList')}};
  const nextReview={type:'object',additionalProperties:false,required:['dueAt','timezone'],properties:{
    dueAt:{type:'string',format:'date-time',pattern:RFC3339_INSTANT_PATTERN},timezone:fromOpen('Text')}};
  const completeRequest={oneOf:REVIEW_COMPLETION_ACTIONS.map(action=>({ ...common,
    required:[...common.required,...(action==='CONTINUE'?['nextReview']:[])],
    properties:{...common.properties,requestedNextAction:{enum:[action]},...(action==='CONTINUE'?{nextReview}:{})},
  }))};
  const openView=fromOpen('ReviewOpenView');
  const {assessmentStatus: _assessmentStatus,...retained}=openView.properties;
  const completed={...openView,required:[...openView.required.filter(name=>name!=='assessmentStatus'),'completedAt'],properties:{
    ...retained,version:{enum:[2]},nextAction:{enum:REVIEW_COMPLETION_ACTIONS},completedAt:fromOpen('Time'),
    completionBasis:{anyOf:[exactBasis,{type:'null'}]},benefits:fromOpen('RefList'),adverseObservations:fromOpen('RefList'),
    protectiveConditionObservations:fromOpen('RefList'),uncertainty:fromOpen('TextList'),
  }};
  const versionView={oneOf:[openView,completed]};
  const collection=fromOpen('ReviewCollection');
  const exact = properties => ({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
  const expiredHistory = exact({id:fromOpen('Id'),version:{enum:[2]},completedAt:fromOpen('Time'),
    state:{enum:['COMPLETED_BASIS_EXPIRED']}});
  const maintenanceHistory = {...completed,properties:{...completed.properties,nextAction:{enum:['MAINTENANCE']},completionBasis:{type:'null'}}};
  const fullHistory={...collection,properties:{...collection.properties,items:{...collection.properties.items,items:{anyOf:[versionView,maintenanceHistory,expiredHistory]}}}};
  const conflict=fromOpen('ConflictError');
  const extendedConflict={...conflict,properties:{...conflict.properties,code:{...conflict.properties.code,enum:[
    ...conflict.properties.code.enum,'REVIEW_EVIDENCE_UNVERIFIED','REVIEW_EVIDENCE_BLOCKED','PLAN_NOT_CURRENT','REVIEW_ALREADY_COMPLETE',
  ]}}};
  const expectedSchemas={
    CaregiverOpenReviewRequest:fromOpen('OpenReviewRequest'),CaregiverReviewOpenView:openView,CaregiverReviewCollection:collection,
    CaregiverReviewPlanSnapshot:fromOpen('PlanSnapshot'),CaregiverReviewSourceIndexEntry:fromOpen('SourceIndexEntry'),
    CaregiverReviewNotFound:fromOpen('NotFoundError'),CaregiverReviewInvalid:fromOpen('ValidationError'),
    CaregiverReviewUnauthenticated:fromOpen('UnauthenticatedError'),CaregiverReviewInternalError:fromOpen('InternalError'),
    CaregiverReviewConflict:extendedConflict,CaregiverCompleteReviewRequest:completeRequest,
    CaregiverReviewCompletionBasis:exactBasis,CaregiverReviewCompletedView:completed,
    CaregiverReviewVersionView:versionView,CaregiverReviewFullHistoryCollection:fullHistory,
    ...voluntaryPlanSchemas({ id: fromOpen('Id'), version: fromOpen('VersionRef').properties.version,
      hash: fromOpen('PlanSnapshot').properties.contentHash, time: fromOpen('Time'), nextReview,
      open: fromOpen('OpenReviewRequest'), complete: completeRequest, originalHistory: fullHistory, originalVersion: versionView }),
  };
  const wait = reviewWaitSchemas({ id: fromOpen('Id'), version: fromOpen('VersionRef').properties.version,
    time: fromOpen('Time'), text: fromOpen('Text') });
  expectedSchemas.CaregiverReviewMutationRequest.anyOf.push(wait.request);
  expectedSchemas.CaregiverReviewMutationResponse.anyOf.push(wait.receipt);
  expectedSchemas.CaregiverReviewReadResponse.anyOf.push(wait.view);
  expectedSchemas.CaregiverReviewHistoryQuery.anyOf.push(wait.query);
  const id=fromOpen('Id'), time=fromOpen('Time');
  const list={type:'array',items:fromOpen('Text'),minItems:1};
  const record=exact({id,version:{enum:[1]},review:exact({id,version:{enum:[2]}}),planVersionId:id,
    caseVersion:fromOpen('VersionRef').properties.version,enteredAt:time,stableConditions:list,retainedPractices:list,
    checkpoints:{type:'array',items:time,minItems:1},relapseSignals:list,reentryConditions:list});
  expectedSchemas.CaregiverReviewMutationRequest.anyOf.push(exact({operation:{enum:['ENTER_MAINTENANCE']},
    planVersionId:id,review:exact({id,version:{enum:[1]}}),sourceRefs:{...fromOpen('RefList'),minItems:1}}));
  expectedSchemas.CaregiverReviewMutationResponse.anyOf.push(record);
  expectedSchemas.CaregiverReviewReadResponse.anyOf.push(record);
  expectedSchemas.CaregiverReviewHistoryQuery.anyOf.push(exact({view:{enum:['MAINTENANCE']},planVersionId:id}));
  const protection = protectionObservationSchemas({id, time, version:fromOpen('VersionRef').properties.version, text:fromOpen('Text')});
  expectedSchemas.CaregiverProtectionObservationRequest = protection.request;
  expectedSchemas.CaregiverProtectionObservationReceipt = protection.receipt;
  expectedSchemas.CaregiverProtectionObservationView = protection.view;
  expectedSchemas.CaregiverReviewMutationRequest.anyOf.push(protection.request);
  expectedSchemas.CaregiverReviewMutationResponse.anyOf.push(protection.receipt);
  expectedSchemas.CaregiverReviewReadResponse.anyOf.push(protection.view);
  expectedSchemas.CaregiverReviewHistoryQuery.anyOf.push(protection.query);
  const expected=structuredClone(opened);
  Object.assign(expected.components.schemas,expectedSchemas);
  const path='/api/v1/cases/{id}/reviews', operation=expected.paths[path];
  expected.components.parameters.PlanVersionId.required = false;
  operation.get.parameters.push({name:'view',in:'query',required:false,schema:{enum:['FULL_HISTORY','VOLUNTARY_PAUSE','WAIT_FOR_OWN_OBSERVATION','MAINTENANCE','REVIEW_PROTECTION_OBSERVATIONS']}});
  operation.get.responses['200'].content['application/json'].schema={$ref:'#/components/schemas/CaregiverReviewReadResponse'};
  operation.post.requestBody.content['application/json'].schema={$ref:'#/components/schemas/CaregiverReviewMutationRequest'};
  operation.post.responses['200'].content['application/json'].schema={$ref:'#/components/schemas/CaregiverReviewMutationResponse'};
  expected.components.schemas.ConflictError=extendedConflict;
  const result=compareReviewOpenApi(expected,generated);
  for(const [name,schema] of Object.entries(expectedSchemas)) {
    const actual=generated.components?.schemas?.[name];
    if(!actual || !isDeepStrictEqual(canonicalReviewSchema(schema,expected),canonicalReviewSchema(actual,generated))) {
      throw new Error(`Review completion component ${name} differs`);
    }
  }
  const methods=Object.keys(generated.paths[path]).filter(key=>['get','post','put','patch','delete','head','options','trace'].includes(key)).sort();
  if(!isDeepStrictEqual(methods,['get','post'])) throw new Error('Review has an unapproved operation');
  return {...result,schemas:[...REVIEW_GENERATED_SCHEMAS,...REVIEW_COMPLETION_SCHEMAS]};
}
