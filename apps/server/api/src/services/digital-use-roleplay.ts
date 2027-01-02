/**
 * Slice 14 A4003 Phase-2 roleplay orchestration.
 * One transaction composes existing Authorization, RLS, Safety, Compliance,
 * Scene State/Artifact, idempotency, Case Event and Audit owners.
 */
import type pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  createServerFeatureDescriptor,
  evaluateComplianceAtTransactionTime,
  getComplianceProfileForUpdate,
  lockComplianceFeatureEvaluationBasis,
  type ComplianceEvaluationResult,
  type ComplianceObligation,
} from '@xiaoshuyin/compliance';
import {
  assertOrdinaryProgressionAllowedRaw,
  isSafetyHoldStatus,
  casCompleteSceneNodeState,
  casRecordSceneNodeProgress,
  casRecompleteSceneNodeState,
  ensureSceneNodeAvailable,
  getLatestSceneArtifact,
  getRoleplaySession,
  getRoleplayTurn,
  getSceneNodeState,
  getScenePackageBinding,
  hashPayload,
  hasOtherRoleplayPracticeRound,
  insertDigitalUseNodeCompletedAudit,
  insertDigitalUseNodeCompletedEvent,
  insertRoleplaySession,
  insertRoleplayTurn,
  insertSceneArtifact,
  lockFamilyForPrimaryDecision,
  lockSceneCase,
  nextRoleplayRound,
  rateRoleplayTurnCas,
  selectRoleplayTurnCas,
  type SceneNodeStateRow,
} from '@xiaoshuyin/domain';
import {
  DIGITAL_USE_PACKAGE_VERSION,
  DIGITAL_USE_SCENE_CODE,
  resolveDigitalUseRuntimeNode,
  routeDigitalUseTopology,
} from '@xiaoshuyin/scenes/digital-use';
import { withRlsTransaction } from '../db/tx.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { runIdempotentCommandInTransaction } from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';
import { assertNodeCasePreconditions, requireResolvedRoute } from './digital-use-node-response.js';
import {
  unavailableProductionRoleplayAdapter,
  type RoleplayAdapter,
  type RoleplayModelPromptAuthorityProvider,
  type RoleplayProfessionalContentAuthority,
} from './digital-use-roleplay-adapter.js';
import type { DigitalUseActor } from './digital-use-assessment.js';
import {
  assertCurrentDigitalUseProblemFormulation,
  assertRecordedDigitalUseSolutionStage,
} from './digital-use-case-lifecycle.js';

const ROLEPLAY_FEATURE=createServerFeatureDescriptor({
  featureCode:'DIGITAL_USE_ROLEPLAY_A4003',
  featureContractRevision:'v1',
  capabilityLabel:'Digital Use A4003 simulated-parent roleplay',
});
const SUPPORTED_ROLEPLAY_OBLIGATIONS=[
  'REQUIRE_GUARDIAN_CONSENT',
  'REQUIRE_MINOR_MODE',
  'REQUIRE_AI_DISCLOSURE',
  'REQUIRE_GENERATED_CONTENT_LABEL',
] as const satisfies readonly ComplianceObligation[];

function roleplayError(code:string,message?:string):Error & {statusCode:number;code:string}{
  const mapped=toHttpError(code,message);
  return Object.assign(new Error(mapped.message),{statusCode:mapped.statusCode,code:mapped.code});
}
async function lockRoleplayAuthority(
  tx:pg.PoolClient,
  input:{actor:DigitalUseActor;familyId:string;caseId:string}
){
  try {
    await requireFamilyAction(tx,{
      accountId:input.actor.accountId,personId:input.actor.personId,familyId:input.familyId,caseId:input.caseId,
      action:'CASE_RESPOND_ASSESSMENT_SCENE',purpose:'FAMILY_MANAGEMENT',
      resource:{type:'CASE',familyId:input.familyId,caseId:input.caseId},
    });
  } catch (error) {
    if (isKnownAuthorizationDenial(error)) {
      throw roleplayError('CASE_NOT_FOUND');
    }
    throw error;
  }
  if(!(await lockFamilyForPrimaryDecision(tx,input.familyId))) throw roleplayError('CASE_NOT_FOUND');
  const caseRow=await lockSceneCase(tx,input.caseId);
  if(!caseRow) throw roleplayError('CASE_NOT_FOUND');
  return caseRow;
}
async function resolveRoleplayExecution(
  tx:pg.PoolClient,
  input:{caseId:string;expectedCaseVersion:number},
  caseRow:NonNullable<Awaited<ReturnType<typeof lockSceneCase>>>,
  allowCompleted=false
){
  const node=resolveDigitalUseRuntimeNode('A4003');
  assertNodeCasePreconditions(caseRow,node,input.expectedCaseVersion);
  await assertOrdinaryProgressionAllowedRaw(tx,{caseId:input.caseId});
  await assertCurrentDigitalUseProblemFormulation(tx,input.caseId);
  const binding=await getScenePackageBinding(tx,input.caseId);
  if(binding!==DIGITAL_USE_PACKAGE_VERSION) {
    throw roleplayError(binding===null?'SCENE_NODE_UNREACHABLE':'STALE_SCENE_PACKAGE');
  }
  await assertRecordedDigitalUseSolutionStage(tx, input.caseId, binding);
  const scene=await getSceneNodeState(tx,input.caseId,'A4003',true);
  if(!scene || scene.scene_package_version!==DIGITAL_USE_PACKAGE_VERSION) throw roleplayError('SCENE_NODE_UNREACHABLE');
  if(
    scene.status!=='AVAILABLE'
    && scene.status!=='IN_PROGRESS'
    && !(allowCompleted&&scene.status==='COMPLETED')
  ) throw roleplayError('SCENE_NODE_UNREACHABLE');
  return {caseRow,node,scene};
}
function requireRoleplayComplianceAllow(result:ComplianceEvaluationResult){
  if(result.gate!=='ALLOW') {
    if(result.reasonCode==='COMPLIANCE_FEATURE_BLOCKED') {
      throw roleplayError('FORBIDDEN','A4003_ADULT_ONLY');
    }
    if(result.reasonCode==='COMPLIANCE_AGE_UNKNOWN'||result.reasonCode==='COMPLIANCE_PROFILE_MISSING') {
      throw roleplayError('AGE_BAND_UNKNOWN');
    }
    throw roleplayError('COMPLIANCE_BLOCKED',result.reasonCode??'COMPLIANCE_BLOCKED');
  }
  return result;
}
async function evaluateRoleplayCompliance(
  tx: pg.PoolClient,
  personId: string,
  requiresAdultAudience: boolean
) {
  const profile = await getComplianceProfileForUpdate(tx, personId);
  if (requiresAdultAudience) {
    // The V1 audience is fixed for live training and stored simulation text.
    // A feature policy may impose additional restrictions.
    if (profile === null || profile.age_band === 'UNKNOWN') {
      throw roleplayError('AGE_BAND_UNKNOWN');
    }
    if (profile.age_band !== 'ADULT') {
      throw roleplayError('FORBIDDEN', 'A4003_ADULT_ONLY');
    }
  }
  await lockComplianceFeatureEvaluationBasis(tx,ROLEPLAY_FEATURE);
  return evaluateComplianceAtTransactionTime(drizzle(tx),tx,{
    descriptor:ROLEPLAY_FEATURE,actorPersonId:personId,targetPersonId:personId,supportedObligations:SUPPORTED_ROLEPLAY_OBLIGATIONS,
  });
}
async function assertRoleplayCompliance(tx:pg.PoolClient,personId:string){
  return requireRoleplayComplianceAllow(await evaluateRoleplayCompliance(tx,personId,true));
}
type RoleplaySessionScope = Pick<RoleplayCommandContext, 'actor' | 'familyId' | 'caseId'> & {
  readonly sessionId: string;
};

async function requireRoleplaySessionScope(
  tx: pg.PoolClient,
  input: RoleplaySessionScope,
  lock = false
) {
  const session = await getRoleplaySession(tx, input.sessionId, lock);
  if (
    session === null ||
    session.id !== input.sessionId.toLowerCase() ||
    session.case_id !== input.caseId ||
    session.family_id !== input.familyId ||
    session.actor_person_id !== input.actor.personId
  ) {
    throw roleplayError('PHONE_USE_CONTRACT_NOT_FOUND');
  }
  return session;
}

async function assertRoleplayReplayRelease(
  tx: pg.PoolClient,
  input: RoleplayCommandContext & { readonly sessionId?: string }
) {
  const { sessionId } = input;
  if (sessionId !== undefined) {
    await requireRoleplaySessionScope(tx, { ...input, sessionId });
  }
  const compliance = await evaluateRoleplayCompliance(tx, input.actor.personId, sessionId !== undefined);
  // Session command replays may release stored simulation text. Creation
  // receipts only contain session metadata or a recoverable hold reason.
  if (sessionId !== undefined || compliance.applicability === 'REQUIRED') {
    requireRoleplayComplianceAllow(compliance);
  }
}
function requireProfessionalContentAuthority(
  requestedVersion:string,
  authority:RoleplayProfessionalContentAuthority|undefined
):RoleplayProfessionalContentAuthority|null{
  if(
    authority===undefined ||
    authority.status!=='APPROVED_PUBLISHED' ||
    authority.version!==requestedVersion
  ) return null;
  return authority;
}

interface CurrentRoleplayModelPromptBinding {
 readonly modelRef:string;
 readonly promptVersionRef:string;
 readonly modelAuthorityRef:string;
 readonly promptAuthorityRef:string;
}

async function resolveCurrentRoleplayModelPromptAuthority(
 provider:RoleplayModelPromptAuthorityProvider|undefined
):Promise<CurrentRoleplayModelPromptBinding|null>{
 if(provider===undefined) return null;
 let authority:Awaited<ReturnType<RoleplayModelPromptAuthorityProvider>>;
 try {
  authority=await provider();
 } catch {
  return null;
 }
 if(
  authority===null
  || authority.model===null
  || authority.prompt===null
  || authority.model.status!=='CURRENT_APPROVED'
  || authority.prompt.status!=='CURRENT_APPROVED'
  || authority.model.modelRef.trim().length===0
  || authority.prompt.promptVersionRef.trim().length===0
  || authority.model.authorityRef.trim().length===0
  || authority.prompt.authorityRef.trim().length===0
 ) return null;
 return {
  modelRef:authority.model.modelRef,
  promptVersionRef:authority.prompt.promptVersionRef,
  modelAuthorityRef:authority.model.authorityRef,
  promptAuthorityRef:authority.prompt.authorityRef,
 };
}

function assertRoleplaySessionCurrent(
 session:{
  scene_package_version:string;
  professional_content_version:string;
 },
 authority:RoleplayProfessionalContentAuthority|undefined
):void{
  if(
    session.scene_package_version!==DIGITAL_USE_PACKAGE_VERSION
    || authority===undefined
    || authority.status!=='APPROVED_PUBLISHED'
    || session.professional_content_version!==authority.version
  ) throw roleplayError('PHONE_USE_CONTRACT_PACKAGE_DRIFT');
}

function modelPromptAuthorityHashBinding(
 binding:CurrentRoleplayModelPromptBinding|null
){
 return binding===null
  ? {status:'UNAVAILABLE' as const}
  : {status:'CURRENT_APPROVED' as const,...binding};
}

function sameModelPromptBinding(
 left:CurrentRoleplayModelPromptBinding,
 right:CurrentRoleplayModelPromptBinding
):boolean{
 return left.modelRef===right.modelRef
  && left.promptVersionRef===right.promptVersionRef
  && left.modelAuthorityRef===right.modelAuthorityRef
  && left.promptAuthorityRef===right.promptAuthorityRef;
}

async function adapterAvailable(
 adapter:RoleplayAdapter,
 professionalContentVersion:string,
 modelPromptAuthority:CurrentRoleplayModelPromptBinding
):Promise<boolean>{
 return adapter.isAvailable({
   scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
   professionalContentVersion,
   featureCode:'DIGITAL_USE_ROLEPLAY_A4003',
   expectedModelRef:modelPromptAuthority.modelRef,
   expectedPromptVersionRef:modelPromptAuthority.promptVersionRef,
   modelAuthorityRef:modelPromptAuthority.modelAuthorityRef,
   promptAuthorityRef:modelPromptAuthority.promptAuthorityRef,
 });
}

async function recordRoleplayHold(
 tx:pg.PoolClient,
 scene:SceneNodeStateRow,
 reasonCode:'PROFESSIONAL_CONTENT_UNAVAILABLE'|'DOWNSTREAM_AI_UNAVAILABLE'
){
 const progressed=await casRecordSceneNodeProgress(tx,{
   caseId:scene.case_id,
   nodeCode:'A4003',
   scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
   expectedRevision:scene.revision,
   branchReasonCodes:[reasonCode],
   inputRefs:scene.input_refs,
   outputRefs:[],
 });
 if(!progressed) throw roleplayError('STALE_NODE_REVISION');
 return {
   kind:'HOLD' as const,
   nodeCode:'A4003' as const,
   status:'IN_PROGRESS' as const,
   nodeRevision:progressed.revision,
   reasonCode,
 };
}

export interface RoleplayCommandContext {
  readonly actor:DigitalUseActor; readonly familyId:string; readonly caseId:string;
  readonly expectedCaseVersion:number; readonly idempotencyKey:string;
}

export async function createPhoneUseRoleplay(
 pool:pg.Pool,
 input:RoleplayCommandContext & {readonly professionalContentVersion:string},
 adapter:RoleplayAdapter=unavailableProductionRoleplayAdapter,
 professionalContentAuthority?:RoleplayProfessionalContentAuthority,
 modelPromptAuthorityProvider?:RoleplayModelPromptAuthorityProvider
){
 return withRlsTransaction(pool,{
  familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'
 },async tx=>{
   const caseRow=await lockRoleplayAuthority(tx,input);
   if(isSafetyHoldStatus(caseRow.status)) throw roleplayError('SAFETY_HOLD_BLOCKED');
   const professionalContent=requireProfessionalContentAuthority(
     input.professionalContentVersion,
     professionalContentAuthority
   );
   const authorityAtRequest=professionalContent===null
     ? null
     : await resolveCurrentRoleplayModelPromptAuthority(modelPromptAuthorityProvider);

   const requestHash=hashPayload({
     familyId:input.familyId,
     caseId:input.caseId,
     expectedCaseVersion:input.expectedCaseVersion,
     professionalContentVersion:input.professionalContentVersion,
     modelPromptAuthority:modelPromptAuthorityHashBinding(authorityAtRequest),
   });
   const outcome=await runIdempotentCommandInTransaction(tx,{
     accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT',
     commandType:'PHONE_USE_ROLEPLAY_CREATE',idempotencyKey:input.idempotencyKey,requestHash,
   },async()=>{
     const compliance=await assertRoleplayCompliance(tx,input.actor.personId);
     const {scene}=await resolveRoleplayExecution(tx,input,caseRow);
     if(professionalContent===null){
       return {
         status:200,
         body:await recordRoleplayHold(
           tx,
           scene,
           'PROFESSIONAL_CONTENT_UNAVAILABLE'
         ),
       };
     }
     const modelPromptAuthority=await resolveCurrentRoleplayModelPromptAuthority(
       modelPromptAuthorityProvider
     );
     if(
       authorityAtRequest===null
       || modelPromptAuthority===null
     ){
       return {
         status:200,
         body:await recordRoleplayHold(tx,scene,'DOWNSTREAM_AI_UNAVAILABLE'),
       };
     }
     if(!sameModelPromptBinding(authorityAtRequest,modelPromptAuthority)){
       throw roleplayError(
         'PHONE_USE_CONTRACT_PACKAGE_DRIFT',
         'Roleplay Model / Prompt authority changed during create'
       );
     }
     if(!(await adapterAvailable(
       adapter,
       professionalContent.version,
       modelPromptAuthority
     ))){
       return {
         status:200,
         body:await recordRoleplayHold(tx,scene,'DOWNSTREAM_AI_UNAVAILABLE'),
       };
     }

     const row=await insertRoleplaySession(tx,{
       familyId:input.familyId,caseId:input.caseId,actorPersonId:input.actor.personId,
       scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
       professionalContentVersion:professionalContent.version,
       compliancePolicyRef:`${compliance.featureCode}@${compliance.featureContractRevision}:policy-${compliance.policyVersion ?? 'none'}`,
       adapterRef:adapter.adapterRef,
     });
     return {status:201,body:roleplaySessionDto(row)};
   });
   if(outcome.action==='MISMATCH') throw roleplayError('IDEMPOTENCY_PAYLOAD_MISMATCH');
   if(outcome.action==='REPLAY') await assertRoleplayReplayRelease(tx, input);
   return outcome.body;
 });
}

export async function addPhoneUseRoleplayTurn(
 pool:pg.Pool,
 input:RoleplayCommandContext & {readonly sessionId:string;readonly expectedSessionRevision:number;readonly simulatedChildInput:string},
 adapter:RoleplayAdapter=unavailableProductionRoleplayAdapter,
 professionalContentAuthority?:RoleplayProfessionalContentAuthority,
 modelPromptAuthorityProvider?:RoleplayModelPromptAuthorityProvider
){
 return withRlsTransaction(pool,{
  familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'
 },async tx=>{
   const caseRow=await lockRoleplayAuthority(tx,input);
   if(isSafetyHoldStatus(caseRow.status)) throw roleplayError('SAFETY_HOLD_BLOCKED');
   const authorityAtRequest=await resolveCurrentRoleplayModelPromptAuthority(
     modelPromptAuthorityProvider
   );
   const requestHash=hashPayload({
     sessionId:input.sessionId,
     expectedSessionRevision:input.expectedSessionRevision,
     simulatedChildInput:input.simulatedChildInput,
     modelPromptAuthority:modelPromptAuthorityHashBinding(authorityAtRequest),
   });
   const outcome=await runIdempotentCommandInTransaction(tx,{
     accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT',
     commandType:'PHONE_USE_ROLEPLAY_TURN',idempotencyKey:input.idempotencyKey,requestHash,
   },async()=>{
     await assertRoleplayCompliance(tx,input.actor.personId);
     const {scene}=await resolveRoleplayExecution(tx,input,caseRow);
     const session = await requireRoleplaySessionScope(tx, input, true);
     assertRoleplaySessionCurrent(session,professionalContentAuthority);
     if(session.status!=='OPEN'||session.revision!==input.expectedSessionRevision) throw roleplayError('PHONE_USE_CONTRACT_STALE_REVISION');
     const modelPromptAuthority=await resolveCurrentRoleplayModelPromptAuthority(
       modelPromptAuthorityProvider
     );
     if(authorityAtRequest===null||modelPromptAuthority===null) {
       return {
         status:200,
         body:await recordRoleplayHold(tx,scene,'DOWNSTREAM_AI_UNAVAILABLE'),
       };
     }
     if(!sameModelPromptBinding(authorityAtRequest,modelPromptAuthority)){
       throw roleplayError(
         'PHONE_USE_CONTRACT_PACKAGE_DRIFT',
         'Roleplay Model / Prompt authority changed before generation'
       );
     }
     if(!(await adapterAvailable(
       adapter,
       session.professional_content_version,
       modelPromptAuthority
     ))) {
       return {
         status:200,
         body:await recordRoleplayHold(tx,scene,'DOWNSTREAM_AI_UNAVAILABLE'),
       };
     }
     const roundNumber=await nextRoleplayRound(tx,session.id);
     const generated=await adapter.createTurn({
       sessionId:session.id,roundNumber,simulatedChildInput:input.simulatedChildInput,actorPersonId:input.actor.personId,
       scenePackageVersion:session.scene_package_version,professionalContentVersion:session.professional_content_version,
       expectedModelRef:modelPromptAuthority.modelRef,
       expectedPromptVersionRef:modelPromptAuthority.promptVersionRef,
       modelAuthorityRef:modelPromptAuthority.modelAuthorityRef,
       promptAuthorityRef:modelPromptAuthority.promptAuthorityRef,
     });
     const currentAfterGeneration=await resolveCurrentRoleplayModelPromptAuthority(
       modelPromptAuthorityProvider
     );
     if(currentAfterGeneration===null) {
       return {
         status:200,
         body:await recordRoleplayHold(tx,scene,'DOWNSTREAM_AI_UNAVAILABLE'),
       };
     }
     if(generated.adapterRef!==session.adapter_ref){
       throw roleplayError('PHONE_USE_CONTRACT_PACKAGE_DRIFT','Roleplay adapter provenance drift');
     }
     if(
       currentAfterGeneration.modelRef!==modelPromptAuthority.modelRef
       || currentAfterGeneration.promptVersionRef!==modelPromptAuthority.promptVersionRef
       || currentAfterGeneration.modelAuthorityRef!==modelPromptAuthority.modelAuthorityRef
       || currentAfterGeneration.promptAuthorityRef!==modelPromptAuthority.promptAuthorityRef
     ){
       throw roleplayError('PHONE_USE_CONTRACT_PACKAGE_DRIFT','Roleplay Model / Prompt authority rotated during generation');
     }
     if(generated.modelRef!==currentAfterGeneration.modelRef){
       throw roleplayError('PHONE_USE_CONTRACT_PACKAGE_DRIFT','Roleplay model provenance drift');
     }
     if(generated.promptVersionRef!==currentAfterGeneration.promptVersionRef){
       throw roleplayError('PHONE_USE_CONTRACT_PACKAGE_DRIFT','Roleplay prompt provenance drift');
     }
     const turn=await insertRoleplayTurn(tx,{
       familyId:input.familyId,caseId:input.caseId,sessionId:session.id,roundNumber,
       simulatedChildInput:input.simulatedChildInput,simulatedParentOutput:generated.simulatedParentOutput,
       modelRef:generated.modelRef,promptVersionRef:generated.promptVersionRef,
     });
     return {status:201,body:roleplayTurnDto(turn)};
   });
   if(outcome.action==='MISMATCH') throw roleplayError('IDEMPOTENCY_PAYLOAD_MISMATCH');
   if(outcome.action==='REPLAY') await assertRoleplayReplayRelease(tx, input);
   return outcome.body;
 });
}

export async function ratePhoneUseRoleplay(
 pool:pg.Pool,
 input:RoleplayCommandContext & {readonly sessionId:string;readonly turnId:string;readonly rating:number},
 professionalContentAuthority?:RoleplayProfessionalContentAuthority
){
 return withRlsTransaction(pool,{
  familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'
 },async tx=>{
   const caseRow=await lockRoleplayAuthority(tx,input);
   if(isSafetyHoldStatus(caseRow.status)) throw roleplayError('SAFETY_HOLD_BLOCKED');
   const requestHash=hashPayload({sessionId:input.sessionId,turnId:input.turnId,rating:input.rating});
   const outcome=await runIdempotentCommandInTransaction(tx,{
     accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT',
     commandType:'PHONE_USE_ROLEPLAY_RATE',idempotencyKey:input.idempotencyKey,requestHash,
   },async()=>{
     await assertRoleplayCompliance(tx,input.actor.personId);
     await resolveRoleplayExecution(tx,input,caseRow);
     const session = await requireRoleplaySessionScope(tx, input, true);
     assertRoleplaySessionCurrent(session,professionalContentAuthority);
     const turn=await rateRoleplayTurnCas(tx,{sessionId:session.id,turnId:input.turnId,rating:input.rating});
     if(!turn) throw roleplayError('PHONE_USE_CONTRACT_NOT_FOUND');
     return {status:200,body:roleplayTurnDto(turn)};
   });
   if(outcome.action==='MISMATCH') throw roleplayError('IDEMPOTENCY_PAYLOAD_MISMATCH');
   if(outcome.action==='REPLAY') await assertRoleplayReplayRelease(tx, input);
   return outcome.body;
 });
}

export async function selectPhoneUseRoleplay(
 pool:pg.Pool,
 input:RoleplayCommandContext & {readonly sessionId:string;readonly turnId:string;readonly expectedSessionRevision:number;readonly expectedNodeRevision:number},
 professionalContentAuthority?:RoleplayProfessionalContentAuthority,
 modelPromptAuthorityProvider?:RoleplayModelPromptAuthorityProvider
){
 return withRlsTransaction(pool,{
  familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'
 },async tx=>{
   // Current identity, tenant, authorization and Safety remain
   // mandatory on replay. Mutable execution preconditions belong below the
   // idempotency decision; preserve family/case lock order.
   const caseRow=await lockRoleplayAuthority(tx,input);
   // The RLS-visible Case is locked in this transaction. Only genuine Safety
   // Hold blocks a historical replay here. WAITING/CLOSED and other mutable
   // lifecycle eligibility are enforced by resolveRoleplayExecution on EXECUTE.
   if(isSafetyHoldStatus(caseRow.status)) throw roleplayError('SAFETY_HOLD_BLOCKED');
   const authorityAtRequest=await resolveCurrentRoleplayModelPromptAuthority(
     modelPromptAuthorityProvider
   );
   const requestHash=hashPayload({
     caseId:input.caseId,
     expectedCaseVersion:input.expectedCaseVersion,
     sessionId:input.sessionId,
     turnId:input.turnId,
     expectedSessionRevision:input.expectedSessionRevision,
     expectedNodeRevision:input.expectedNodeRevision,
     modelPromptAuthority:modelPromptAuthorityHashBinding(authorityAtRequest),
   });
   const outcome=await runIdempotentCommandInTransaction(tx,{
     accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT',
     commandType:'PHONE_USE_ROLEPLAY_SELECT',idempotencyKey:input.idempotencyKey,requestHash,
   },async()=>{
     await assertRoleplayCompliance(tx,input.actor.personId);
     const {scene}=await resolveRoleplayExecution(tx,input,caseRow,true);
     if(scene.revision!==input.expectedNodeRevision) throw roleplayError('STALE_NODE_REVISION');
     const correction=scene.status==='COMPLETED';
     const session = await requireRoleplaySessionScope(tx, input, true);
     assertRoleplaySessionCurrent(session,professionalContentAuthority);
     const modelPromptAuthority=await resolveCurrentRoleplayModelPromptAuthority(
       modelPromptAuthorityProvider
     );
     if(authorityAtRequest===null||modelPromptAuthority===null) {
       if(correction) {
         throw roleplayError('DOWNSTREAM_AI_UNAVAILABLE','Current roleplay Model / Prompt authority unavailable');
       }
       return {
         status:200,
         body:await recordRoleplayHold(tx,scene,'DOWNSTREAM_AI_UNAVAILABLE'),
       };
     }
     if(!sameModelPromptBinding(authorityAtRequest,modelPromptAuthority)){
       throw roleplayError(
         'PHONE_USE_CONTRACT_PACKAGE_DRIFT',
         'Roleplay Model / Prompt authority changed before selection'
       );
     }
     if(
       session.revision!==input.expectedSessionRevision
       || session.status!==(correction?'COMPLETED':'OPEN')
     ) throw roleplayError('PHONE_USE_CONTRACT_STALE_REVISION');
     const turn=await getRoleplayTurn(tx,session.id,input.turnId);
     if(!turn) throw roleplayError('PHONE_USE_CONTRACT_NOT_FOUND');
     if(
       turn.model_ref!==modelPromptAuthority.modelRef
       || turn.prompt_version_ref!==modelPromptAuthority.promptVersionRef
     ) {
       throw roleplayError('PHONE_USE_CONTRACT_PACKAGE_DRIFT','Selected roleplay turn is not current Model / Prompt provenance');
     }
     if(turn.user_rating===null||!(await hasOtherRoleplayPracticeRound(tx,{
       sessionId:session.id,roundNumber:turn.round_number,
     }))) {
       throw roleplayError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Complete multiple practice rounds and rate the turn you select');
     }
     const selected=await selectRoleplayTurnCas(tx,{
       sessionId:session.id,expectedRevision:input.expectedSessionRevision,turnId:turn.id
     });
     if(!selected) throw roleplayError('PHONE_USE_CONTRACT_STALE_REVISION');

     const previous=await getLatestSceneArtifact(tx,input.caseId,'PHONE_USE_ROLEPLAY_SELECTION');
     const artifact=await insertSceneArtifact(tx,{
       familyId:input.familyId,caseId:input.caseId,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
       artifactType:'PHONE_USE_ROLEPLAY_SELECTION',schemaVersion:'v1',sourceNodeCode:'A4003',
       data:{
         roleplaySessionId:selected.id,selectedTurnId:turn.id,roundNumber:turn.round_number,
         provenance:'SIMULATION',actorPersonId:input.actor.personId,
         professionalContentVersion:selected.professional_content_version,
         modelRef:turn.model_ref,
         promptVersionRef:turn.prompt_version_ref,
         modelAuthorityRef:modelPromptAuthority.modelAuthorityRef,
         promptAuthorityRef:modelPromptAuthority.promptAuthorityRef,
       },
       ownerPersonId:input.actor.personId,sourceRefs:scene.input_refs,revision:previous===null?1:previous.revision+1,
       ...(previous?{supersedesId:previous.id}:{}),
     });
     const outputRefs=[{type:'SCENE_ARTIFACT' as const,id:artifact.id}];
     let completed;
     let routeReasonCode:string;
     let nextNodeCode:string|null=null;
     if(correction){
       completed=await casRecompleteSceneNodeState(tx,{
         caseId:input.caseId,nodeCode:'A4003',scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
         expectedRevision:input.expectedNodeRevision,
         branchReasonCodes:['SIMULATION_SELECTION_CORRECTED'],inputRefs:scene.input_refs,outputRefs,
       });
       if(!completed) throw roleplayError('STALE_NODE_REVISION');
       routeReasonCode='SIMULATION_SELECTION_CORRECTED';
     }else{
       completed=await casCompleteSceneNodeState(tx,{
         caseId:input.caseId,nodeCode:'A4003',scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
         expectedRevision:input.expectedNodeRevision,status:'COMPLETED',
         branchReasonCodes:['SIMULATION_COMPLETE'],inputRefs:scene.input_refs,outputRefs,
       });
       if(!completed) throw roleplayError('STALE_NODE_REVISION');
       const routed=requireResolvedRoute(routeDigitalUseTopology({
         sceneCode:DIGITAL_USE_SCENE_CODE,packageVersion:DIGITAL_USE_PACKAGE_VERSION,currentNodeCode:'A4003',
         conditions:{SIMULATION_COMPLETE:true},
       }));
       if(routed.kind!=='NODE'||routed.nextNodeCode!=='A4004') throw roleplayError('SCENE_ROUTE_UNRESOLVED');
       routeReasonCode=routed.reasonCode;
       nextNodeCode='A4004';
       const next=resolveDigitalUseRuntimeNode(routed.nextNodeCode);
       await ensureSceneNodeAvailable(tx,{
         familyId:input.familyId,caseId:input.caseId,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
         nodeCode:next.nodeCode,sourceNodeCode:next.sourceNodeCode,branchReasonCodes:[routed.reasonCode],inputRefs:outputRefs,
       });
     }
     await insertDigitalUseNodeCompletedEvent(tx,{
       familyId:input.familyId,caseId:input.caseId,actorAccountId:input.actor.accountId,
       scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,nodeCode:'A4003',nodeRevision:completed.revision,
       routeReasonCode,inputRefs:scene.input_refs,outputRefs,nextNodeCode,terminalCode:null,
     });
     await insertDigitalUseNodeCompletedAudit(tx,{
       familyId:input.familyId,caseId:input.caseId,actorAccountId:input.actor.accountId,
       scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,nodeCode:'A4003',nodeRevision:completed.revision,
       routeReasonCode,nextNodeCode,terminalCode:null,
     });
     return {status:200,body:{session:roleplaySessionDto(selected),selectedTurn:roleplayTurnDto(turn)}};
   });
   if(outcome.action==='MISMATCH') throw roleplayError('IDEMPOTENCY_PAYLOAD_MISMATCH');
   if(outcome.action==='REPLAY') await assertRoleplayReplayRelease(tx, input);
   return outcome.body;
 });
}

function roleplaySessionDto(row:Awaited<ReturnType<typeof insertRoleplaySession>>){
 return {
  id:row.id,familyId:row.family_id,caseId:row.case_id,actorPersonId:row.actor_person_id,
  simulationRole:row.simulation_role,status:row.status,scenePackageVersion:row.scene_package_version,
  professionalContentVersion:row.professional_content_version,compliancePolicyRef:row.compliance_policy_ref,
  adapterRef:row.adapter_ref,selectedTurnId:row.selected_turn_id,revision:row.revision,
  createdAt:new Date(row.created_at).toISOString(),completedAt:row.completed_at?new Date(row.completed_at).toISOString():null,
 };
}
function roleplayTurnDto(row:Awaited<ReturnType<typeof insertRoleplayTurn>>){
 return {
  id:row.id,sessionId:row.session_id,roundNumber:row.round_number,
  simulatedChildInput:row.simulated_child_input,simulatedParentOutput:row.simulated_parent_output,
  provenance:row.provenance,modelRef:row.model_ref,promptVersionRef:row.prompt_version_ref,
  userRating:row.user_rating,createdAt:new Date(row.created_at).toISOString(),
 };
}

// PostgreSQL UTF8 text and JSONB cannot retain NUL or an unpaired
// surrogate. Check already-known resource identities without changing their
// spelling, or imposing a new naming/length convention.
function losslessRoleplayPgText(ref:unknown):ref is string {
 return typeof ref==='string'&&ref.isWellFormed()&&!ref.includes('\0');
}
// Migration 017 stores adapter_ref as PostgreSQL UTF8 text of 1–256
// characters. Count Unicode scalars, not UTF16 units or bytes.
function persistableRoleplayAdapterRef(ref:unknown):ref is string {
 if(!losslessRoleplayPgText(ref))return false;
 let characters=0;
 for(const _ of ref)if(++characters>256)return false;
 return characters>0;
}

/** Read capability only. No roleplay or progression command is executed here. */
export async function getPhoneUseRoleplayEntry(
 pool:pg.Pool,
 input:Pick<RoleplayCommandContext,'actor'|'familyId'|'caseId'>&{sessionId?:string},
 adapter:RoleplayAdapter=unavailableProductionRoleplayAdapter,
 professionalContentAuthority?:RoleplayProfessionalContentAuthority,
 modelPromptAuthorityProvider?:RoleplayModelPromptAuthorityProvider
){
 return withRlsTransaction(pool,{
  familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT',
 },async tx=>{
  const caseRow=await lockRoleplayAuthority(tx,input);
  if(isSafetyHoldStatus(caseRow.status))throw roleplayError('SAFETY_HOLD_BLOCKED');
  await assertRoleplayCompliance(tx,input.actor.personId);
  const exact={caseId:input.caseId,expectedCaseVersion:caseRow.version};
  const {scene}=await resolveRoleplayExecution(tx,exact,caseRow,true);
  const common={caseId:input.caseId,caseVersion:caseRow.version,nodeCode:'A4003' as const,
   nodeRevision:scene.revision,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION};
  const session=input.sessionId===undefined?null:await requireRoleplaySessionScope(tx,{...input,sessionId:input.sessionId},true);
  if(scene.status==='COMPLETED'){
   const artifact=await getLatestSceneArtifact(tx,input.caseId,'PHONE_USE_ROLEPLAY_SELECTION');
   const data=artifact?.data;
   if(!artifact||artifact.family_id!==input.familyId||artifact.case_id!==input.caseId||
      artifact.owner_person_id!==input.actor.personId||artifact.source_node_code!=='A4003'||
      artifact.scene_package_version!==DIGITAL_USE_PACKAGE_VERSION||artifact.schema_version!=='v1'||
      !scene.output_refs.some(ref=>ref.type==='SCENE_ARTIFACT'&&ref.id===artifact.id)||
      !data||data.provenance!=='SIMULATION'||data.actorPersonId!==input.actor.personId||
      typeof data.roleplaySessionId!=='string'||typeof data.selectedTurnId!=='string'||
      typeof data.roundNumber!=='number'||!Number.isSafeInteger(data.roundNumber)||data.roundNumber<1||
      typeof data.professionalContentVersion!=='string'||!data.professionalContentVersion.trim()||
      (session!==null&&session.id!==data.roleplaySessionId))throw roleplayError('SCENE_NODE_UNREACHABLE');
   const selected=await requireRoleplaySessionScope(tx,{...input,sessionId:data.roleplaySessionId});
   if(selected.status!=='COMPLETED'||selected.selected_turn_id!==data.selectedTurnId||
      selected.professional_content_version!==data.professionalContentVersion||
      selected.scene_package_version!==DIGITAL_USE_PACKAGE_VERSION)throw roleplayError('SCENE_NODE_UNREACHABLE');
   await assertRoleplayCompliance(tx,input.actor.personId);
   await resolveRoleplayExecution(tx,exact,caseRow,true);
   return {...common,kind:'HISTORY' as const,reference:{artifactId:artifact.id,revision:artifact.revision,
    roundNumber:data.roundNumber,professionalContentVersion:data.professionalContentVersion}};
  }
  if(session&&session.status!=='OPEN')throw roleplayError('PHONE_USE_CONTRACT_STALE_REVISION');
  const currentProfessional=()=>{
   const authority=professionalContentAuthority;
   if(authority?.status!=='APPROVED_PUBLISHED')return null;
   const {version,authorityRef}=authority;
   // The existing CREATE request has a 128 UTF16-unit bound; a new session
   // must also retain the exact version in PostgreSQL. OPEN still uses its
   // existing persisted version/authority drift rule, not a new start gate.
   if(typeof version!=='string'||!version.trim()||version.length>128||
      typeof authorityRef!=='string'||!authorityRef.trim()||
      (session===null&&!losslessRoleplayPgText(version)))return null;
   return {version,authorityRef};
  };
  const content=currentProfessional();
  const hold=(reasonCode:'PROFESSIONAL_CONTENT_UNAVAILABLE'|'DOWNSTREAM_AI_UNAVAILABLE')=>({...common,kind:'HOLD' as const,reasonCode});
  if(!content)return hold('PROFESSIONAL_CONTENT_UNAVAILABLE');
  if(session)assertRoleplaySessionCurrent(session,professionalContentAuthority);
  // A saved OPEN session is tied to the adapter provenance recorded at creation.
  // Capability reads cannot promise a resume that the existing write must reject.
  const assertResumeAdapter=()=>{
   if(session&&adapter.adapterRef!==session.adapter_ref)
    throw roleplayError('PHONE_USE_CONTRACT_PACKAGE_DRIFT','Roleplay adapter provenance drift');
  };
  assertResumeAdapter();
  // A new session has no persisted adapter identity yet. The availability
  // checks must describe the same durable registration we promise at release.
  const startAdapterRef=session===null?adapter.adapterRef:null;
  if(session===null&&!persistableRoleplayAdapterRef(startAdapterRef))return hold('DOWNSTREAM_AI_UNAVAILABLE');
  const sameStartAdapter=()=>session!==null||adapter.adapterRef===startAdapterRef;
  const binding=async()=>{
   try{
    const current=await resolveCurrentRoleplayModelPromptAuthority(modelPromptAuthorityProvider);
    // CREATE binds these four identities by hash. The existing TURN stores
    // model/prompt refs as PG text and SELECT stores all four in JSONB.
    // A known impossible identity is not a usable live practice capability.
    return current&&losslessRoleplayPgText(current.modelRef)&&losslessRoleplayPgText(current.promptVersionRef)&&
      losslessRoleplayPgText(current.modelAuthorityRef)&&losslessRoleplayPgText(current.promptAuthorityRef)?current:null;
   }catch{return null;}
  };
  const available=async(authority:CurrentRoleplayModelPromptBinding)=>{
   if(!sameStartAdapter())return false;
   try{return await adapterAvailable(adapter,content.version,authority)===true&&sameStartAdapter();}catch{return false;}
  };
  const first=await binding();
  if(!first||!await available(first))return hold('DOWNSTREAM_AI_UNAVAILABLE');
  // Resume/Start must still match the same authority after the availability await.
  const last=await binding();
  if(!last||!sameModelPromptBinding(first,last)||!await available(last))return hold('DOWNSTREAM_AI_UNAVAILABLE');
  await assertRoleplayCompliance(tx,input.actor.personId);
  await resolveRoleplayExecution(tx,exact,caseRow);
  const finalBinding=await binding();
  const finalContent=currentProfessional();
  if(!finalContent||finalContent.version!==content.version||finalContent.authorityRef!==content.authorityRef)return hold('PROFESSIONAL_CONTENT_UNAVAILABLE');
  if(!finalBinding||!sameModelPromptBinding(first,finalBinding))return hold('DOWNSTREAM_AI_UNAVAILABLE');
  // Availability/model checks may await an owner-controlled capability change.
  assertResumeAdapter();
  if(!sameStartAdapter())return hold('DOWNSTREAM_AI_UNAVAILABLE');
  return session
   ?{...common,kind:'READY' as const,mode:'RESUME' as const,professionalContentVersion:content.version,session:{id:session.id,revision:session.revision}}
   :{...common,kind:'READY' as const,mode:'START' as const,professionalContentVersion:content.version};
 });
}
