/**
 * Slice 14 authoritative phone-use Contract commands.
 *
 * Contract lifecycle truth lives only in digital_use_contract_versions.
 * Scene Artifact is a projection; Manifest/Router, Safety, Compliance,
 * Consent/Participation, Authorization, idempotency, Case Event and Audit
 * remain their existing owners.
 */
import { createHash, createHmac } from 'node:crypto';
import type { TokenPayload } from '../auth/session-token.js';
import { requireCurrentFamily } from '../family-context.js';
import type pg from 'pg';
import { z } from 'zod';
import {
  assertOrdinaryProgressionAllowedRaw,
  casCompleteSceneNodeState,
  casRecompleteSceneNodeState,
  ensureSceneNodeAvailable,
  canonicalEvidenceKey,
  getCaseById,
  getCurrentActivePhoneUseContract,
  getCurrentPhoneUseContract,
  getLatestSceneArtifact,
  getPhoneUseContractVersion,
  getSceneNodeState,
  getScenePackageBinding,
  hashPayload,
  insertDigitalUseNodeCompletedAudit,
  insertDigitalUseNodeCompletedEvent,
  insertPhoneUseBusinessAudit,
  insertPhoneUseContractDraft,
  insertSceneArtifact,
  isParticipationProcessingAllowed,
  isPhoneUseContractAuthoritativeExecutionBasis,
  listCurrentDigitalUseTargetItems,
  lockFamilyForPrimaryDecision,
  lockActivePhoneUseContractChildParticipation,
  lockParticipationById,
  lockCurrentProfessionalReviewAssignmentAtReview,
  lockSceneCase,
  nextPhoneUseContractVersion,
  readPhoneUseContractCurrentVersions,
  recordAdultContractConfirmationCas,
  recordChildContractConfirmationCas,
  revalidateStoredEvidenceDependencies,
  resolveEvidenceRefs,
  resolveSceneArtifactRefCurrentness,
  supersedePhoneUseContractCas,
  activatePhoneUseContractCas,
  updatePhoneUseContractDraftCas,
  type ContractTermPayload,
  type EvidenceRef,
  type PhoneUseContractConfirmation,
  type PhoneUseContractVersionRow,
  type StoredSceneRef,
  readDigitalUseAssessmentTarget,
  sampleDatabaseReleaseClock,
} from '@xiaoshuyin/domain';
import {
  DIGITAL_USE_PACKAGE_VERSION,
  DIGITAL_USE_SCENE_CODE,
  PHONE_USE_CONTRACT_CONTENT_VERSION,
  PHONE_USE_CONTRACT_FAQ,
  resolveDigitalUseRuntimeNode,
  resolvePhoneUseContractContent,
  routeDigitalUseTopology,
} from '@xiaoshuyin/scenes/digital-use';
import {
  A4011FeedbackQuery,
  A4011FeedbackRequest,
  A4011FeedbackView,
  PhoneUseContractExecutionBlockReason,
  PhoneUseContractExamplesResponse,
  PhoneUseContractFaqResponse,
  type PhoneUseContractExecutionType,
  type PhoneUseContractTermsType,
} from '@xiaoshuyin/contracts';
import { setFamilyContext, setProfessionalReleaseReviewerContext, withRlsTransaction } from '../db/tx.js';
import {
  decideFamilyAction,
  isKnownAuthorizationDenial,
  requireFamilyAction,
  requirePhoneUseContractChildConfirmation,
} from '../authz.js';
import { runIdempotentCommandInTransaction } from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';
import {
  DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT,
  getCurrentPurposeScopedConsentDecision,
} from '@xiaoshuyin/compliance';
import {
  assertBoundAssessmentCompliance,
  type DigitalUseActor,
} from './digital-use-assessment.js';
import { assertNodeCasePreconditions, requireResolvedRoute } from './digital-use-node-response.js';
import {
  assertCurrentDigitalUseProblemFormulation,
  assertRecordedDigitalUseSolutionStage,
} from './digital-use-case-lifecycle.js';

function contractError(code:string,message?:string):Error & {statusCode:number;code:string}{
 const mapped=toHttpError(code,message);
 return Object.assign(new Error(mapped.message),{statusCode:mapped.statusCode,code:mapped.code});
}
function rethrowKnownPhoneContractBusinessError(error:unknown):never{
 const code=typeof error==='object'&&error!==null?(error as {code?:unknown}).code:undefined;
 if(typeof code==='string'){
  const mapped=toHttpError(code);
  if(mapped.statusCode<500) throw contractError(code);
 }
 throw error;
}

const StaticProfessionalAssetReference = z.strictObject({
  asset: z.enum(['EXAMPLES', 'FAQ']),
  scenePackageVersion: z.string().min(1),
  templateVersion: z.string().min(1),
  contentVersion: z.string().min(1).refine((version) => version === version.trim()),
  sourceBlob: z.string().regex(/^[0-9a-f]{40}$/),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
});
type StaticProfessionalAssetReference = Readonly<z.infer<typeof StaticProfessionalAssetReference>>;
type StaticProfessionalAssetBinding = Omit<StaticProfessionalAssetReference, 'templateVersion'>;
type StaticProfessionalAssetScope = Pick<StaticProfessionalAssetReference,
  'asset' | 'scenePackageVersion' | 'templateVersion'>;

/** Server-owned source and reviewer authority. Unassigned by default. */
export interface PhoneUseStaticProfessionalContentAuthority {
  resolveCurrentAssetReferences(scope: StaticProfessionalAssetScope, signal: AbortSignal): Promise<unknown>;
  loadAssets(reference: StaticProfessionalAssetReference, signal: AbortSignal): Promise<unknown>;
  resolveCurrentPublication(binding: StaticProfessionalAssetBinding, signal: AbortSignal): Promise<unknown>;
  /** Reference selection and current publication proof from one authority snapshot. */
  resolveCurrentAssetRelease(scope: StaticProfessionalAssetScope, signal: AbortSignal): Promise<unknown>;
}

// The final lookup runs under Case and Staff locks.
const PUBLICATION_LOOKUP_TIMEOUT_MS = 1_000;

const PublicationProof = z.strictObject({
  asset: z.enum(['EXAMPLES', 'FAQ']),
  scenePackageVersion: z.string().min(1),
  contentVersion: z.string().min(1),
  sourceBlob: z.string().min(1),
  contentHash: z.string().min(1),
  packageId: z.string().trim().min(1),
  approvalProofRef: z.string().trim().min(1),
  reviewer: z.strictObject({
    accountId: z.string().uuid(),
    personId: z.string().uuid(),
    assignmentId: z.string().uuid(),
    qualificationRef: z.string().trim().min(1),
    qualificationStatus: z.literal('VALID'),
    qualificationScope: z.strictObject({
      asset: z.enum(['EXAMPLES', 'FAQ']),
      scenePackageVersion: z.string().min(1),
    }),
    qualificationValidFrom: z.iso.datetime({ offset: true }),
    qualificationValidTo: z.iso.datetime({ offset: true }).nullable(),
  }),
  reviewStatus: z.literal('APPROVED'),
  publicationStatus: z.literal('PUBLISHED'),
  lifecycleStatus: z.literal('CURRENT'),
  reviewedAt: z.iso.datetime({ offset: true }),
  publishedAt: z.iso.datetime({ offset: true }),
  effectiveFrom: z.iso.datetime({ offset: true }),
  effectiveTo: z.iso.datetime({ offset: true }).nullable(),
});

function staticProfessionalContentUnavailable(): never {
  throw contractError(
    'PHONE_USE_CONTRACT_CONTENT_STALE',
    'Professional Content authority unavailable'
  );
}

function validateStaticProfessionalPublication(
  resolved: unknown,
  binding: StaticProfessionalAssetBinding
): z.infer<typeof PublicationProof> {
  const proof = PublicationProof.safeParse(resolved);
  if (!proof.success) staticProfessionalContentUnavailable();

  const { data } = proof;
  const { reviewer } = data;
  const reviewedAt = Date.parse(data.reviewedAt);
  const publishedAt = Date.parse(data.publishedAt);
  const qualificationStart = Date.parse(reviewer.qualificationValidFrom);
  if (
    data.asset !== binding.asset ||
    data.scenePackageVersion !== binding.scenePackageVersion ||
    data.contentVersion !== binding.contentVersion ||
    data.sourceBlob !== binding.sourceBlob ||
    data.contentHash !== binding.contentHash ||
    reviewer.qualificationScope.asset !== binding.asset ||
    reviewer.qualificationScope.scenePackageVersion !== binding.scenePackageVersion ||
    qualificationStart > reviewedAt ||
    reviewedAt > publishedAt
  ) {
    staticProfessionalContentUnavailable();
  }
  return data;
}

function sameStaticProfessionalReference(
  left: StaticProfessionalAssetReference,
  right: StaticProfessionalAssetReference
): boolean {
  return left.asset === right.asset &&
    left.scenePackageVersion === right.scenePackageVersion &&
    left.templateVersion === right.templateVersion &&
    left.contentVersion === right.contentVersion &&
    left.sourceBlob === right.sourceBlob &&
    left.contentHash === right.contentHash;
}

async function resolveStaticProfessionalAsset<Payload>(
  authority: PhoneUseStaticProfessionalContentAuthority | undefined,
  scope: StaticProfessionalAssetScope,
  payloadSchema: z.ZodType<Payload>,
  expected?: StaticProfessionalAssetReference
) {
  if (typeof authority?.resolveCurrentAssetReferences !== 'function' ||
      typeof authority.loadAssets !== 'function' ||
      typeof authority.resolveCurrentPublication !== 'function' ||
      typeof authority.resolveCurrentAssetRelease !== 'function') {
    staticProfessionalContentUnavailable();
  }

  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function resolve(source: PhoneUseStaticProfessionalContentAuthority) {
    const selected = z.tuple([StaticProfessionalAssetReference]).safeParse(
      await source.resolveCurrentAssetReferences(Object.freeze(scope), signal)
    );
    signal.throwIfAborted();
    if (!selected.success) staticProfessionalContentUnavailable();
    const reference = Object.freeze(selected.data[0]);
    if (reference.asset !== scope.asset ||
        reference.scenePackageVersion !== scope.scenePackageVersion ||
        reference.templateVersion !== scope.templateVersion ||
        (expected && !sameStaticProfessionalReference(reference, expected))) {
      staticProfessionalContentUnavailable();
    }

    // Parse into a request-owned payload before passing control back to the source.
    const loaded = z.tuple([StaticProfessionalAssetReference.extend({ payload: payloadSchema })]).safeParse(
      await source.loadAssets(reference, signal)
    );
    signal.throwIfAborted();
    if (!loaded.success) staticProfessionalContentUnavailable();
    const { payload, ...identity } = loaded.data[0];
    if (!sameStaticProfessionalReference(reference, identity) ||
        hashPayload(payload) !== reference.contentHash) {
      staticProfessionalContentUnavailable();
    }

    const { templateVersion: _templateVersion, ...binding } = reference;
    let publication: unknown;
    if (expected) {
      const release = z.strictObject({
        references: z.tuple([StaticProfessionalAssetReference]),
        publication: PublicationProof,
      }).safeParse(await source.resolveCurrentAssetRelease(scope, signal));
      signal.throwIfAborted();
      if (!release.success || !sameStaticProfessionalReference(reference, release.data.references[0])) {
        staticProfessionalContentUnavailable();
      }
      publication = release.data.publication;
    } else {
      publication = await source.resolveCurrentPublication(Object.freeze(binding), signal);
      signal.throwIfAborted();
    }
    const proof = validateStaticProfessionalPublication(publication, binding);
    return { reference, payload, proof };
  }

  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('PROFESSIONAL_PUBLICATION_LOOKUP_TIMEOUT'));
        controller.abort();
      }, PUBLICATION_LOOKUP_TIMEOUT_MS);
      timer.unref();
    });
    return await Promise.race([resolve(authority), deadline]);
  } catch {
    staticProfessionalContentUnavailable();
  } finally {
    clearTimeout(timer);
  }
}

const ProfessionalFaqPayload = PhoneUseContractFaqResponse.pick({
  topics: true,
  sourceText: true,
}).refine(({ topics }) => {
  const identities = new Set(topics);
  return topics.length === PHONE_USE_CONTRACT_FAQ.topics.length &&
    PHONE_USE_CONTRACT_FAQ.topics.every((topic) => identities.has(topic));
});

async function assertCurrentStaticProfessionalPublication(
  tx: pg.PoolClient,
  proof: z.infer<typeof PublicationProof>,
  refreshPublication: () => Promise<z.infer<typeof PublicationProof>>,
): Promise<void> {
  const { reviewer } = proof;
  const { accountId, personId, assignmentId } = reviewer;
  const assignment = { assignmentId, accountId, personId, reviewedAt: proof.reviewedAt };
  await setProfessionalReleaseReviewerContext(tx, accountId);
  if (await lockCurrentProfessionalReviewAssignmentAtReview(tx, assignment) === null) {
    staticProfessionalContentUnavailable();
  }
  // The external authority can change while we wait for the local release locks.
  const current = await refreshPublication();
  if (hashPayload(current) !== hashPayload(proof)) staticProfessionalContentUnavailable();
  // The reviewer or proof can also expire while the provider is resolving.
  const checkedAt = await lockCurrentProfessionalReviewAssignmentAtReview(tx, assignment);
  if (checkedAt === null) staticProfessionalContentUnavailable();
  const now = checkedAt.getTime();
  if (
    Date.parse(proof.publishedAt) > now ||
    Date.parse(proof.effectiveFrom) > now ||
    (proof.effectiveTo !== null && Date.parse(proof.effectiveTo) <= now) ||
    (reviewer.qualificationValidTo !== null && Date.parse(reviewer.qualificationValidTo) <= now)
  ) {
    staticProfessionalContentUnavailable();
  }
}
function toStoredRefs(refs:readonly unknown[]):readonly StoredSceneRef[]{
  return refs as readonly StoredSceneRef[];
}
function term(value:PhoneUseContractTermsType[keyof PhoneUseContractTermsType]):ContractTermPayload{
  return value as ContractTermPayload;
}
function dto(row:PhoneUseContractVersionRow){
  return {
    id:row.id,familyId:row.family_id,caseId:row.case_id,version:row.version,draftRevision:row.draft_revision,status:row.status,reviewState:row.review_state,
    adultPartyPersonId:row.adult_party_person_id,childPartyPersonId:row.child_party_person_id,childParticipationId:row.child_participation_id,
    terms:{
      purpose:row.contract_purpose,phoneUseRules:row.phone_use_rules,executionPeriod:row.execution_period,
      parentSupportMeasures:row.parent_support_measures,supervisionMeasures:row.supervision_measures,
      incentives:row.incentives,breachResponsibilities:row.breach_responsibilities,
    },
    sourceTemplateVersion:row.source_template_version,dependencyRefs:row.dependency_refs,
    parentConfirmation:row.parent_confirmation,childConfirmation:row.child_confirmation,
    supersedesId:row.supersedes_id,updateReason:row.update_reason,updateTrigger:row.update_trigger,
    createdByPersonId:row.created_by_person_id,createdAt:new Date(row.created_at).toISOString(),updatedAt:new Date(row.updated_at).toISOString(),
    activatedAt:row.activated_at?new Date(row.activated_at).toISOString():null,
    supersededAt:row.superseded_at?new Date(row.superseded_at).toISOString():null,
    pausedAt:row.paused_at?new Date(row.paused_at).toISOString():null,
  };
}
async function authorizeManager(
 tx:pg.PoolClient,input:{actor:DigitalUseActor;familyId:string;caseId:string},action:'CASE_READ_ASSESSMENT_SCENE'|'CASE_RESPOND_ASSESSMENT_SCENE'
){
 try{
  await requireFamilyAction(tx,{
   accountId:input.actor.accountId,personId:input.actor.personId,familyId:input.familyId,caseId:input.caseId,
   action,purpose:'FAMILY_MANAGEMENT',resource:{type:'CASE',familyId:input.familyId,caseId:input.caseId},
  });
 }catch(error){
  if(!isKnownAuthorizationDenial(error)) throw error;
  throw contractError('CASE_NOT_FOUND');
 }
}
async function lockManagerContractCase(
 tx:pg.PoolClient,
 input:{actor:DigitalUseActor;familyId:string;caseId:string;expectedCaseVersion:number},
 nodeCode:'A4010'|'A4012'
){
 await authorizeManager(tx,input,'CASE_RESPOND_ASSESSMENT_SCENE');
 if(!(await lockFamilyForPrimaryDecision(tx,input.familyId))) throw contractError('CASE_NOT_FOUND');
 const caseRow=await lockSceneCase(tx,input.caseId);
 if(!caseRow) throw contractError('CASE_NOT_FOUND');
 const node=resolveDigitalUseRuntimeNode(nodeCode);
 assertNodeCasePreconditions(caseRow,node,input.expectedCaseVersion);
 await assertOrdinaryProgressionAllowedRaw(tx,{caseId:input.caseId});
 await assertCurrentDigitalUseProblemFormulation(tx,input.caseId);
 await assertBoundAssessmentCompliance(tx, input);
 const binding=await getScenePackageBinding(tx,input.caseId);
 if(binding!==DIGITAL_USE_PACKAGE_VERSION) throw contractError(binding===null?'SCENE_NODE_UNREACHABLE':'STALE_SCENE_PACKAGE');
 return {caseRow,node};
}
async function ensureContractNode(
 tx:pg.PoolClient,
 input:{familyId:string;caseId:string;nodeCode:'A4010'|'A4012';inputRefs:readonly StoredSceneRef[]}
){
 const manifest=resolveDigitalUseRuntimeNode(input.nodeCode);
 if(!(manifest.entryMode as readonly string[]).includes('USER_INITIATED')) throw contractError('SCENE_NODE_UNREACHABLE');
 let existing=await getSceneNodeState(tx,input.caseId,input.nodeCode,true);
 if(existing){
   if(existing.status!=='AVAILABLE'&&existing.status!=='IN_PROGRESS'&&existing.status!=='COMPLETED') throw contractError('SCENE_NODE_UNREACHABLE');
   return existing;
 }
 if(input.nodeCode==='A4010'){
   const catalog=await getSceneNodeState(tx,input.caseId,'A4004',true);
   if(!catalog||catalog.status!=='COMPLETED') throw contractError('PHONE_USE_CONTRACT_ILLEGAL_ENTRY');
 }
 return ensureSceneNodeAvailable(tx,{
   familyId:input.familyId,caseId:input.caseId,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
   nodeCode:manifest.nodeCode,sourceNodeCode:manifest.sourceNodeCode,
   branchReasonCodes:['USER_INITIATED_CONTRACT_ENTRY'],inputRefs:input.inputRefs,
 });
}
export async function assertPhoneUseContractDependencies(
 tx:pg.PoolClient,
 input:{
  actor:DigitalUseActor;
  familyId:string;
  caseId:string;
  dependencyRefs:readonly unknown[];
 }
){
 const refs=toStoredRefs(input.dependencyRefs);
 const evidenceRefs:EvidenceRef[]=[];
 const sceneArtifactIds:string[]=[];
 const consentIds:string[]=[];
 const targetItemIds:string[]=[];

 for(const rawRef of refs){
  const ref=rawRef as {type?:string;[key:string]:unknown};
  if(ref.type==='RECORD_MARKER'){
   const marker=rawRef as Extract<StoredSceneRef,{type:'RECORD_MARKER'}>;
   if(marker.markerCode!=='A200401'||marker.evidenceRefs.length===0){
    throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Record marker dependency is invalid');
   }
   evidenceRefs.push(...marker.evidenceRefs);
   continue;
  }
  if(ref.type==='DIALOGUE_MESSAGE'||ref.type==='ASSERTION'||ref.type==='OBSERVATION'){
   evidenceRefs.push(ref as unknown as EvidenceRef);
   continue;
  }
  if(ref.type==='EVIDENCE'&&typeof ref.evidence==='object'&&ref.evidence!==null&&((ref.evidence as {type?:string}).type==='ASSERTION'||(ref.evidence as {type?:string}).type==='OBSERVATION'||(ref.evidence as {type?:string}).type==='DIALOGUE_MESSAGE')){
   evidenceRefs.push(ref.evidence as EvidenceRef);
   continue;
  }
  if(ref.type==='SCENE_ARTIFACT'){
   sceneArtifactIds.push(ref.id as string);
   continue;
  }
  if(ref.type==='CONSENT'){
   consentIds.push(ref.id as string);
   continue;
  }
  if(ref.type==='TARGET_ITEM'){
   targetItemIds.push(ref.id as string);
   continue;
  }
  throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Unsupported Contract dependency ref');
 }

 if(evidenceRefs.length>0){
  const evidenceDependencies=evidenceRefs.map((evidence)=>({type:'EVIDENCE' as const,evidence}));
  try{
   await revalidateStoredEvidenceDependencies(tx,input.caseId,evidenceDependencies);
  }catch(error){
   const code=typeof error==='object'&&error!==null
    ? (error as {code?:unknown}).code
    : undefined;
   if(code==='PROBLEM_FORMULATION_DEPENDENCY_INVALID'){
    throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Evidence dependency is no longer current-valid');
   }
   throw error;
  }

  const resolution=await resolveEvidenceRefs(tx,input.caseId,evidenceRefs);
  if(resolution.missing.length>0){
   throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Evidence dependency is outside the authorized Case');
  }
  for(const ref of evidenceRefs){
   const member=resolution.members.get(canonicalEvidenceKey(ref));
   if(
    !member||
    member.familyId.toLowerCase()!==input.familyId.toLowerCase()||
    member.caseId.toLowerCase()!==input.caseId.toLowerCase()
   ){
    throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Evidence dependency is outside the authorized Case');
   }
   if(
    member.kind!=='DIALOGUE_MESSAGE'&&
    (member.conflictGroupId!==null||member.confirmationStatus==='DISPUTED')
   ){
    throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Evidence dependency requires conflict review');
   }
  }
 }

 for(const artifactId of sceneArtifactIds){
  const currentness=await resolveSceneArtifactRefCurrentness(tx,{
   artifactId,familyId:input.familyId,caseId:input.caseId,
  });
  if(currentness.status!=='CURRENT'){
   throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Scene Artifact dependency is no longer current');
  }
 }

 if(targetItemIds.length>0){
  const currentTargets=await listCurrentDigitalUseTargetItems(tx,input.caseId);
  const currentIds=new Set(
   currentTargets
    .filter((row)=>
      row.family_id.toLowerCase()===input.familyId.toLowerCase()&&
      row.case_id.toLowerCase()===input.caseId.toLowerCase()
    )
    .map((row)=>row.id.toLowerCase())
  );
  for(const targetItemId of targetItemIds){
   if(!currentIds.has(targetItemId.toLowerCase())){
    throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Target Item dependency is no longer current');
   }
  }
 }

 for(const consentId of consentIds){
  const currentConsent=await getCurrentPurposeScopedConsentDecision(tx,{
   familyId:input.familyId,
   caseId:input.caseId,
   actor:input.actor,
   purpose:DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT,
  });
  if(
   currentConsent===null||
   currentConsent.decision!=='GRANTED'||
   currentConsent.consentRecordId.toLowerCase()!==consentId.toLowerCase()
  ){
   throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Consent dependency is no longer current');
  }
 }

 return refs;
}
async function assertPhoneUseContractChildMatchesAssessmentTarget(
 tx:pg.PoolClient,caseId:string,childPersonId:string,
 errorCode:'PHONE_USE_CONTRACT_INVALID_PAYLOAD'|'TARGET_SCOPE_INVALID'|'PHONE_USE_CONTRACT_NOT_FOUND'
){
 if(await readDigitalUseAssessmentTarget(tx,caseId)!==childPersonId){
   throw contractError(errorCode,errorCode==='PHONE_USE_CONTRACT_NOT_FOUND'
     ? undefined : 'Contract child must match the assessment target');
 }
}
export async function assertPhoneUseContractChildParticipation(
 tx:pg.PoolClient,input:{familyId:string;caseId:string;childPersonId:string;participationId:string},
 targetMismatchCode:'PHONE_USE_CONTRACT_INVALID_PAYLOAD'|'TARGET_SCOPE_INVALID'='PHONE_USE_CONTRACT_INVALID_PAYLOAD'
){
 await assertPhoneUseContractChildMatchesAssessmentTarget(tx,input.caseId,input.childPersonId,targetMismatchCode);
 const p=await lockParticipationById(tx,input.participationId);
 if(!p||p.family_id!==input.familyId||p.case_id!==input.caseId||p.person_id!==input.childPersonId||p.state!=='ACTIVE'){
   throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Child participation is not current');
 }
 if(!(await isParticipationProcessingAllowed(tx,p.person_id))) throw contractError('PHONE_USE_CONTRACT_CONSENT_BLOCKED');
 return p;
}
async function resolvePhoneUseContractChildParticipationForConfirmation(
 tx:pg.PoolClient,input:{familyId:string;caseId:string;childPersonId:string;boundParticipationId:string|null}
){
 await assertPhoneUseContractChildMatchesAssessmentTarget(
  tx,input.caseId,input.childPersonId,'PHONE_USE_CONTRACT_NOT_FOUND'
 );
 const p=input.boundParticipationId
  ? await lockParticipationById(tx,input.boundParticipationId)
  : await lockActivePhoneUseContractChildParticipation(tx,{
      familyId:input.familyId,caseId:input.caseId,childPersonId:input.childPersonId,
    });
 if(!p||p.family_id!==input.familyId||p.case_id!==input.caseId||p.person_id!==input.childPersonId||p.state!=='ACTIVE'){
  throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Child participation is not current');
 }
 if(!(await isParticipationProcessingAllowed(tx,p.person_id))) throw contractError('PHONE_USE_CONTRACT_CONSENT_BLOCKED');
 return p;
}
function confirmation(input:{
 kind:'ADULT'|'CHILD';actor:DigitalUseActor;draftRevision:number;authorizationAction:string;participationId?:string
}):PhoneUseContractConfirmation{
 return {
  kind:input.kind,accountId:input.actor.accountId,personId:input.actor.personId,draftRevision:input.draftRevision,
  confirmedAt:new Date().toISOString(),authorizationAction:input.authorizationAction,
  ...(input.participationId?{participationId:input.participationId}:{}),
 };
}

export async function getPhoneUseContractCurrent(
 pool:pg.Pool,input:{actor:DigitalUseActor;familyId:string;caseId:string}
){
 const managerDecision=await withRlsTransaction(pool,{
  familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'
 },tx=>decideFamilyAction(tx,{
  accountId:input.actor.accountId,personId:input.actor.personId,familyId:input.familyId,caseId:input.caseId,
  action:'CASE_READ_ASSESSMENT_SCENE',purpose:'FAMILY_MANAGEMENT',resource:{type:'CASE',familyId:input.familyId,caseId:input.caseId},
 }));
 if(managerDecision.decision==='ALLOW'){
  return withRlsTransaction(pool,{
   familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'
  },async tx=>{
    await authorizeManager(tx,input,'CASE_READ_ASSESSMENT_SCENE');
    const row=await getCurrentPhoneUseContract(tx,input.caseId);
    if(!row) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
    await assertPhoneUseContractChildMatchesAssessmentTarget(
      tx,input.caseId,row.child_party_person_id,'PHONE_USE_CONTRACT_NOT_FOUND'
    );
    return dto(row);
  });
 }
 return withRlsTransaction(pool,{
  familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'PHONE_USE_CONTRACT'
 },async tx=>{
   const row=await getCurrentPhoneUseContract(tx,input.caseId);
   if(!row) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
   const p=await resolvePhoneUseContractChildParticipationForConfirmation(tx,{
     familyId:input.familyId,caseId:input.caseId,
     childPersonId:row.child_party_person_id,boundParticipationId:row.child_participation_id,
   });
   await requirePhoneUseContractChildConfirmation(tx,{
     accountId:input.actor.accountId,personId:input.actor.personId,
     familyId:input.familyId,caseId:input.caseId,
     contract:{...row,child_participation_id:p.id},participation:p,
   });
   await assertBoundAssessmentCompliance(tx, input);
   return dto(row);
 });
}

type PhoneUseContractReadScope = { actor: DigitalUseActor; familyId: string; caseId: string };

async function childCanReadContractVersion(
 tx: pg.PoolClient, input: PhoneUseContractReadScope, row: PhoneUseContractVersionRow,
): Promise<boolean> {
 try {
  const participation = await resolvePhoneUseContractChildParticipationForConfirmation(tx, {
   familyId: input.familyId, caseId: input.caseId, childPersonId: row.child_party_person_id,
   boundParticipationId: row.child_participation_id,
  });
  await requirePhoneUseContractChildConfirmation(tx, {
   accountId: input.actor.accountId, personId: input.actor.personId,
   familyId: input.familyId, caseId: input.caseId,
   contract: { ...row, child_participation_id: participation.id }, participation,
  });
  await assertBoundAssessmentCompliance(tx, input);
  return true;
 } catch (error) {
  if (isKnownAuthorizationDenial(error)) return false;
  if (error instanceof Error && 'code' in error && (
   error.code === 'PHONE_USE_CONTRACT_NOT_FOUND' ||
   error.code === 'PHONE_USE_CONTRACT_INVALID_PAYLOAD' ||
   error.code === 'PHONE_USE_CONTRACT_CONSENT_BLOCKED' ||
   error.code === 'COMPLIANCE_BLOCKED' ||
   error.code === 'TARGET_SCOPE_INVALID'
  )) return false;
  throw error;
 }
}

async function readActivePhoneUseContractExecution(
 tx: pg.PoolClient, input: PhoneUseContractReadScope,
 caseRow: NonNullable<Awaited<ReturnType<typeof lockSceneCase>>>,
 active: PhoneUseContractVersionRow, isManager: boolean,
): Promise<{ execution: PhoneUseContractExecutionType; effectiveUntil: Date | null }> {
 try {
  assertNodeCasePreconditions(caseRow, resolveDigitalUseRuntimeNode('A4011'), caseRow.version);
  if (!isPhoneUseContractAuthoritativeExecutionBasis(active)) {
   throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
  }
  await assertCurrentDigitalUseProblemFormulation(tx, input.caseId,
   isManager ? 'FAMILY_MANAGEMENT' : 'AUTHORIZED_CONTRACT_CONFIRMATION');
  const effectiveUntil = isManager ? await assertBoundAssessmentCompliance(tx, input) : null;
  const binding = await getScenePackageBinding(tx, input.caseId);
  if (binding !== DIGITAL_USE_PACKAGE_VERSION) {
   throw contractError(binding === null ? 'SCENE_NODE_UNREACHABLE' : 'STALE_SCENE_PACKAGE');
  }
  const node = await getSceneNodeState(tx, input.caseId, 'A4011');
  if (!node || (node.status !== 'AVAILABLE' && node.status !== 'IN_PROGRESS' && node.status !== 'COMPLETED')) {
   throw contractError('SCENE_NODE_UNREACHABLE');
  }
  if (node.scene_package_version !== binding) throw contractError('STALE_SCENE_PACKAGE');
  await assertRecordedDigitalUseSolutionStage(tx, input.caseId, binding);
  resolvePhoneUseContractContent(active.source_template_version);
  if (isManager) {
   const participation = active.child_participation_id
    ? await lockParticipationById(tx, active.child_participation_id) : null;
   if (!participation || participation.family_id !== input.familyId || participation.case_id !== input.caseId ||
       participation.person_id !== active.child_party_person_id || participation.state !== 'ACTIVE' ||
       !await isParticipationProcessingAllowed(tx, participation.person_id)) {
    throw contractError('PHONE_USE_CONTRACT_CONSENT_BLOCKED');
   }
  }
  await assertPhoneUseContractDependencies(tx, {
   actor: active.parent_confirmation
    ? { accountId: active.parent_confirmation.accountId, personId: active.parent_confirmation.personId }
    : input.actor,
   familyId: input.familyId, caseId: input.caseId, dependencyRefs: active.dependency_refs,
  });
  return { execution: { status: 'EXECUTABLE' }, effectiveUntil };
 } catch (error) {
  if (error instanceof Error && 'code' in error) {
   // The dependency validator reports an invalid stored reference using the input-error code.
   const reason = PhoneUseContractExecutionBlockReason.safeParse(
    error.code === 'PHONE_USE_CONTRACT_INVALID_PAYLOAD' ? 'PHONE_USE_CONTRACT_STALE_REVISION' : error.code,
   );
   if (reason.success) return { execution: { status: 'BLOCKED', reasonCode: reason.data }, effectiveUntil: null };
  }
  throw error;
 }
}

const CHILD_CONFIRMATION_PROJECTION_DENIALS: ReadonlySet<string> = new Set([
 'CASE_NOT_FOUND', 'CASE_CLOSED', 'CASE_NOT_OPEN', 'CASE_NOT_PRIMARY', 'CASE_PHASE_CONFLICT',
 'SAFETY_HOLD_BLOCKED', 'PROBLEM_FORMULATION_REQUIRED', 'PHONE_USE_CONTRACT_INVALID_PAYLOAD',
]);

/** Project from the already authorized open child revision and locked Case. */
async function readChildConfirmationCaseVersion(
 tx: pg.PoolClient,
 caseRow: NonNullable<Awaited<ReturnType<typeof lockSceneCase>>>,
 open: PhoneUseContractVersionRow,
): Promise<number | null> {
 if (open.review_state !== 'CURRENT' || open.child_confirmation !== null) return null;
 try {
  assertNodeCasePreconditions(caseRow, resolveDigitalUseRuntimeNode('A4010'), caseRow.version);
  await assertOrdinaryProgressionAllowedRaw(tx, { caseId: caseRow.id });
  await assertCurrentDigitalUseProblemFormulation(tx, caseRow.id, 'AUTHORIZED_CONTRACT_CONFIRMATION');
  await assertRecordedDigitalUseSolutionStage(tx, caseRow.id, DIGITAL_USE_PACKAGE_VERSION);
  assertConfirmableContractTerms(open, open.draft_revision);
  return caseRow.version;
 } catch (error) {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string' &&
      CHILD_CONFIRMATION_PROJECTION_DENIALS.has(error.code)) return null;
  throw error;
 }
}

export async function getPhoneUseContractCurrentVersions(
 pool: pg.Pool, input: PhoneUseContractReadScope & { includeChildConfirmationContext?: boolean },
) {
 try {
  return await withRlsTransaction(pool, {
   familyId: input.familyId, accountId: input.actor.accountId, personId: input.actor.personId,
   purpose: 'FAMILY_MANAGEMENT', isolationLevel: 'REPEATABLE READ',
  }, async tx => {
   const managerDecision = await decideFamilyAction(tx, {
    accountId: input.actor.accountId, personId: input.actor.personId,
    familyId: input.familyId, caseId: input.caseId,
    action: 'CASE_READ_ASSESSMENT_SCENE', purpose: 'FAMILY_MANAGEMENT',
    resource: { type: 'CASE', familyId: input.familyId, caseId: input.caseId },
   });
   const isManager = managerDecision.decision === 'ALLOW';
   if (!isManager) await setFamilyContext(tx, input.familyId, input.actor.personId, 'PHONE_USE_CONTRACT');

   const rows = await readPhoneUseContractCurrentVersions(tx, input);
   if (rows.length === 0 || !await lockFamilyForPrimaryDecision(tx, input.familyId)) {
    throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
   }
   const caseRow = await lockSceneCase(tx, input.caseId);
   if (!caseRow || caseRow.family_id !== input.familyId) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');

   const target = await readDigitalUseAssessmentTarget(tx, input.caseId);
   let active: PhoneUseContractVersionRow | null = null;
   let open: PhoneUseContractVersionRow | null = null;
   for (const row of rows) {
    if (row.child_party_person_id !== target || (!isManager && !await childCanReadContractVersion(tx, input, row))) continue;
    if (row.status === 'ACTIVE') active = row;
    else open = row;
   }
   if (!active && !open) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
   return {
    activeVersion: active ? {
     contract: dto(active),
     execution: (await readActivePhoneUseContractExecution(tx, input, caseRow, active, isManager)).execution,
    } : null,
    openRevision: open ? dto(open) : null,
    ...(input.includeChildConfirmationContext ? {
     expectedCaseVersion: !isManager && open ? await readChildConfirmationCaseVersion(tx, caseRow, open) : null,
    } : {}),
   };
  });
 } catch (error) {
  if (error instanceof Error && 'code' in error) {
   if (error.code === '40001') throw contractError('STALE_CASE_VERSION');
   if (error.code === '42501' && error.message === 'FAMILY_MEMBERSHIP_REQUIRED') {
    throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
   }
  }
  throw error;
 }
}

export async function createPhoneUseContractDraft(
 pool:pg.Pool,
 input:{
  actor:DigitalUseActor;familyId:string;caseId:string;expectedCaseVersion:number;idempotencyKey:string;
  adultPartyPersonId:string;childPartyPersonId:string;childParticipationId?:string|undefined;sourceTemplateVersion:string;
  dependencyRefs:readonly unknown[];terms:PhoneUseContractTermsType;
 }
){
 return withRlsTransaction(pool,{
  familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'
 },async tx=>{
  await authorizeManager(tx,input,'CASE_RESPOND_ASSESSMENT_SCENE');
  if(input.adultPartyPersonId!==input.actor.personId||input.childPartyPersonId===input.actor.personId) throw contractError('PHONE_USE_CONTRACT_UNAUTHORIZED');
  const requestHash=hashPayload({
   familyId:input.familyId,caseId:input.caseId,expectedCaseVersion:input.expectedCaseVersion,
   adultPartyPersonId:input.adultPartyPersonId,childPartyPersonId:input.childPartyPersonId,childParticipationId:input.childParticipationId??null,
   sourceTemplateVersion:input.sourceTemplateVersion,dependencyRefs:input.dependencyRefs,terms:input.terms,
  });
  const outcome=await runIdempotentCommandInTransaction(tx,{
   accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT',
   commandType:'PHONE_USE_CONTRACT_DRAFT_SAVE',idempotencyKey:input.idempotencyKey,requestHash,
  },async()=>{
   await lockManagerContractCase(tx,input,'A4010');
   await assertRecordedDigitalUseSolutionStage(tx, input.caseId, DIGITAL_USE_PACKAGE_VERSION);
   resolvePhoneUseContractContent(input.sourceTemplateVersion);
   const refs=await assertPhoneUseContractDependencies(tx,input);
   await assertPhoneUseContractChildMatchesAssessmentTarget(
    tx,input.caseId,input.childPartyPersonId,'PHONE_USE_CONTRACT_INVALID_PAYLOAD'
   );
   if(input.childParticipationId){
    await assertPhoneUseContractChildParticipation(tx,{
     familyId:input.familyId,caseId:input.caseId,
     childPersonId:input.childPartyPersonId,participationId:input.childParticipationId,
    });
   }
   await ensureContractNode(tx,{familyId:input.familyId,caseId:input.caseId,nodeCode:'A4010',inputRefs:refs});
   if(await getCurrentActivePhoneUseContract(tx,input.caseId,true)) throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Use A4012 revision for an active Contract');
   const current=await getCurrentPhoneUseContract(tx,input.caseId);
   if(current&&current.status!=='SUPERSEDED') throw contractError('PHONE_USE_CONTRACT_STALE_REVISION','Open draft already exists');
   const version=await nextPhoneUseContractVersion(tx,input.caseId);
   const row=await insertPhoneUseContractDraft(tx,{
    familyId:input.familyId,caseId:input.caseId,version,
    adultPartyPersonId:input.adultPartyPersonId,childPartyPersonId:input.childPartyPersonId,childParticipationId:input.childParticipationId??null,
    contractPurpose:term(input.terms.purpose),phoneUseRules:term(input.terms.phoneUseRules),executionPeriod:term(input.terms.executionPeriod),
    parentSupportMeasures:term(input.terms.parentSupportMeasures),supervisionMeasures:term(input.terms.supervisionMeasures),
    incentives:term(input.terms.incentives),breachResponsibilities:term(input.terms.breachResponsibilities),
    sourceTemplateVersion:input.sourceTemplateVersion,dependencyRefs:input.dependencyRefs,createdByPersonId:input.actor.personId,
   });
   await insertPhoneUseBusinessAudit(tx,{familyId:input.familyId,actorAccountId:input.actor.accountId,caseId:input.caseId,eventType:'PHONE_USE_CONTRACT_DRAFT_SAVED',metadata:{contractVersionId:row.id,version:row.version,draftRevision:row.draft_revision}});
   return {status:201,body:dto(row)};
  });
  if(outcome.action==='MISMATCH') throw contractError('IDEMPOTENCY_PAYLOAD_MISMATCH');
  return outcome.body;
 });
}

export async function updatePhoneUseContractDraft(
 pool:pg.Pool,
 input:{
  actor:DigitalUseActor;familyId:string;caseId:string;version:number;expectedCaseVersion:number;expectedDraftRevision:number;idempotencyKey:string;
  dependencyRefs:readonly unknown[];terms:PhoneUseContractTermsType;
 }
){
 return withRlsTransaction(pool,{
  familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'
 },async tx=>{
  await lockManagerContractCase(tx,input,input.version===1?'A4010':'A4012');
  const current=await getPhoneUseContractVersion(tx,input.caseId,input.version,true);
  if(!current||current.adult_party_person_id!==input.actor.personId) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
  resolvePhoneUseContractContent(current.source_template_version);
  const refs=await assertPhoneUseContractDependencies(tx,input);
  await assertPhoneUseContractChildMatchesAssessmentTarget(
   tx,input.caseId,current.child_party_person_id,'PHONE_USE_CONTRACT_INVALID_PAYLOAD'
  );
  if(current.child_participation_id){
   await assertPhoneUseContractChildParticipation(tx,{
    familyId:input.familyId,caseId:input.caseId,
    childPersonId:current.child_party_person_id,participationId:current.child_participation_id,
   });
  }
  const requestHash=hashPayload({caseId:input.caseId,version:input.version,expectedCaseVersion:input.expectedCaseVersion,expectedDraftRevision:input.expectedDraftRevision,dependencyRefs:input.dependencyRefs,terms:input.terms});
  const outcome=await runIdempotentCommandInTransaction(tx,{
   accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT',
   commandType:'PHONE_USE_CONTRACT_DRAFT_SAVE',idempotencyKey:input.idempotencyKey,requestHash,
  },async()=>{
   await assertRecordedDigitalUseSolutionStage(tx, input.caseId, DIGITAL_USE_PACKAGE_VERSION);
   // Compare only the JSONB material written by the CAS; stale or closed versions keep its 409.
   if ((current.status === 'DRAFT' || current.status === 'PENDING_CONFIRMATION') &&
       current.draft_revision === input.expectedDraftRevision) {
     const { rows } = await tx.query<{ unchanged: boolean }>(
       `SELECT ROW(contract_purpose, phone_use_rules, execution_period, parent_support_measures,
                   supervision_measures, incentives, breach_responsibilities, dependency_refs)
                 IS NOT DISTINCT FROM ROW($4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb,
                                          $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb) AS unchanged
          FROM digital_use_contract_versions WHERE id = $1 AND case_id = $2 AND version = $3`,
       [current.id, input.caseId, input.version,
        JSON.stringify(term(input.terms.purpose)), JSON.stringify(term(input.terms.phoneUseRules)),
        JSON.stringify(term(input.terms.executionPeriod)), JSON.stringify(term(input.terms.parentSupportMeasures)),
        JSON.stringify(term(input.terms.supervisionMeasures)), JSON.stringify(term(input.terms.incentives)),
        JSON.stringify(term(input.terms.breachResponsibilities)), JSON.stringify(input.dependencyRefs)]
     );
     if (rows[0]?.unchanged === true) throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
   }
   const isRecovering = current.review_state === 'NEEDS_REVIEW';
   if (isRecovering) {
     await tx.query(`SELECT set_config('app.contract_draft_review_recovery', 'on', true)`);
   }
   const row=await updatePhoneUseContractDraftCas(tx,{
    caseId:input.caseId,version:input.version,expectedDraftRevision:input.expectedDraftRevision,
    contractPurpose:term(input.terms.purpose),phoneUseRules:term(input.terms.phoneUseRules),executionPeriod:term(input.terms.executionPeriod),
    parentSupportMeasures:term(input.terms.parentSupportMeasures),supervisionMeasures:term(input.terms.supervisionMeasures),
    incentives:term(input.terms.incentives),breachResponsibilities:term(input.terms.breachResponsibilities),dependencyRefs:input.dependencyRefs,
    ...(isRecovering ? { reviewState: 'CURRENT' as const } : {}),
   });
   if(!row) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
   await insertPhoneUseBusinessAudit(tx,{familyId:input.familyId,actorAccountId:input.actor.accountId,caseId:input.caseId,eventType:'PHONE_USE_CONTRACT_DRAFT_SAVED',metadata:{contractVersionId:row.id,version:row.version,draftRevision:row.draft_revision,correction:true}});
   if (isRecovering) {
     await insertPhoneUseBusinessAudit(tx,{
       familyId:input.familyId,actorAccountId:input.actor.accountId,caseId:input.caseId,
       eventType:'PHONE_USE_CONTRACT_REVIEW_STATE_CHANGED',
       resourceType:'PHONE_USE_CONTRACT',
       resourceId:row.id,
       metadata:{
         contractVersionId:row.id,
         version:row.version,
         draftRevision:row.draft_revision,
         fromReviewState:'NEEDS_REVIEW',
         toReviewState:'CURRENT',
         reason:'DRAFT_CORRECTED_DEPENDENCIES_REVALIDATED',
       },
     });
   }
   return {status:200,body:dto(row)};
  });
  if(outcome.action==='MISMATCH') throw contractError('IDEMPOTENCY_PAYLOAD_MISMATCH');
  return outcome.body;
 });
}

function assertConfirmableContractTerms(row:PhoneUseContractVersionRow,expectedDraftRevision:number):void {
 if(row.draft_revision!==expectedDraftRevision) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
 if(row.status!=='DRAFT'&&row.status!=='PENDING_CONFIRMATION') return;
 const actionTerms=[
   row.phone_use_rules,row.parent_support_measures,row.supervision_measures,row.incentives,row.breach_responsibilities,
 ];
 if(!actionTerms.some((term)=>term.state==='VALUE'&&typeof term.value==='string'&&term.value.trim().length>0)){
   throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD','Agree on at least one concrete action before confirming the Contract');
 }
}

async function activateConfirmedContract(
 tx:pg.PoolClient,
 input:{actor:DigitalUseActor;familyId:string;caseId:string;row:PhoneUseContractVersionRow}
):Promise<PhoneUseContractVersionRow>{
 const row=input.row;
 if(!row.parent_confirmation||!row.child_confirmation) return row;
 if(row.review_state==='NEEDS_REVIEW') throw contractError('PHONE_USE_CONTRACT_STALE_REVISION','Contract requires review due to modified upstream dependency');
 if(row.parent_confirmation.draftRevision!==row.draft_revision||row.child_confirmation.draftRevision!==row.draft_revision){
   throw contractError('PHONE_USE_CONTRACT_MISSING_CONFIRMATION');
 }
 resolvePhoneUseContractContent(row.source_template_version);
 const refs=await assertPhoneUseContractDependencies(tx,{
  actor:{accountId:row.parent_confirmation.accountId,personId:row.parent_confirmation.personId},
  familyId:input.familyId,caseId:input.caseId,dependencyRefs:row.dependency_refs,
 });
 if(!row.child_participation_id) throw contractError('PHONE_USE_CONTRACT_MISSING_CONFIRMATION');
 await assertPhoneUseContractChildParticipation(tx,{
  familyId:input.familyId,caseId:input.caseId,
  childPersonId:row.child_party_person_id,participationId:row.child_participation_id,
 });
 const nodeCode:'A4010'|'A4012'=row.supersedes_id?'A4012':'A4010';
 const scene=await ensureContractNode(tx,{familyId:input.familyId,caseId:input.caseId,nodeCode,inputRefs:refs});
 if(row.supersedes_id){
   const old=await getCurrentActivePhoneUseContract(tx,input.caseId,true);
   if(!old||old.id!==row.supersedes_id) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
   const superseded=await supersedePhoneUseContractCas(tx,{caseId:input.caseId,version:old.version});
   if(!superseded) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
   await insertPhoneUseBusinessAudit(tx,{familyId:input.familyId,actorAccountId:input.actor.accountId,caseId:input.caseId,eventType:'PHONE_USE_CONTRACT_SUPERSEDED',metadata:{contractVersionId:old.id,version:old.version,supersededBy:row.id}});
 }
 const active=await activatePhoneUseContractCas(tx,{caseId:input.caseId,version:row.version,expectedDraftRevision:row.draft_revision});
 if(!active) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
 const previous=await getLatestSceneArtifact(tx,input.caseId,'PHONE_USE_CONTRACT_DOCUMENT');
 const document=await insertSceneArtifact(tx,{
   familyId:input.familyId,caseId:input.caseId,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,
   artifactType:'PHONE_USE_CONTRACT_DOCUMENT',schemaVersion:'v1',sourceNodeCode:'A4010',
   data:{contractVersionId:active.id,version:active.version,draftRevision:active.draft_revision,status:'ACTIVE',projectionNodeCode:nodeCode,projection:dto(active)},
   ownerPersonId:active.adult_party_person_id,sourceRefs:refs,revision:previous===null?1:previous.revision+1,
   ...(previous?{supersedesId:previous.id}:{}),
 });
 const outputRefs=[{type:'SCENE_ARTIFACT' as const,id:document.id}];
 const completed=scene.status==='COMPLETED'
   ? await casRecompleteSceneNodeState(tx,{
       caseId:input.caseId,nodeCode,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,expectedRevision:scene.revision,
       branchReasonCodes:[nodeCode==='A4010'?'FORMAL_CONTRACT_CONFIRMED':'CONTRACT_VERSION_ACTIVATED'],
       inputRefs:refs,outputRefs,
     })
   : await casCompleteSceneNodeState(tx,{
       caseId:input.caseId,nodeCode,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,expectedRevision:scene.revision,status:'COMPLETED',
       branchReasonCodes:[nodeCode==='A4010'?'FORMAL_CONTRACT_CONFIRMED':'CONTRACT_VERSION_ACTIVATED'],
       inputRefs:refs,outputRefs,
     });
 if(!completed) throw contractError('STALE_NODE_REVISION');
 let nextNodeCode:string|null=null; let reasonCode='CONTRACT_VERSION_ACTIVATED';
 if(nodeCode==='A4010'){
   const routed=requireResolvedRoute(routeDigitalUseTopology({
    sceneCode:DIGITAL_USE_SCENE_CODE,packageVersion:DIGITAL_USE_PACKAGE_VERSION,currentNodeCode:'A4010',
    conditions:{FORMAL_CONTRACT_CONFIRMED:true},
   }));
   if(routed.kind!=='NODE'||routed.nextNodeCode!=='A4011') throw contractError('SCENE_ROUTE_UNRESOLVED');
   reasonCode=routed.reasonCode; nextNodeCode='A4011';
   const next=resolveDigitalUseRuntimeNode('A4011');
   await ensureSceneNodeAvailable(tx,{familyId:input.familyId,caseId:input.caseId,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,nodeCode:next.nodeCode,sourceNodeCode:next.sourceNodeCode,branchReasonCodes:[routed.reasonCode],inputRefs:outputRefs});
 }
 await insertDigitalUseNodeCompletedEvent(tx,{familyId:input.familyId,caseId:input.caseId,actorAccountId:input.actor.accountId,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,nodeCode,nodeRevision:completed.revision,routeReasonCode:reasonCode,inputRefs:refs,outputRefs,nextNodeCode,terminalCode:null});
 await insertDigitalUseNodeCompletedAudit(tx,{familyId:input.familyId,caseId:input.caseId,actorAccountId:input.actor.accountId,scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,nodeCode,nodeRevision:completed.revision,routeReasonCode:reasonCode,nextNodeCode,terminalCode:null});
 await insertPhoneUseBusinessAudit(tx,{familyId:input.familyId,actorAccountId:input.actor.accountId,caseId:input.caseId,eventType:'PHONE_USE_CONTRACT_ACTIVATED',metadata:{contractVersionId:active.id,version:active.version,draftRevision:active.draft_revision}});
 return active;
}

async function managerConfirm(
 pool:pg.Pool,input:{actor:DigitalUseActor;familyId:string;caseId:string;version:number;expectedCaseVersion:number;expectedDraftRevision:number;idempotencyKey:string}
){
 return withRlsTransaction(pool,{familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'},async tx=>{
  // Immutable identity preview only; authoritative lock follows Family -> Case.
  const preview=await getPhoneUseContractVersion(tx,input.caseId,input.version,false);
  if(!preview) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
  await lockManagerContractCase(tx,input,preview.supersedes_id?'A4012':'A4010');
  const row=await getPhoneUseContractVersion(tx,input.caseId,input.version,true);
  if(!row||row.adult_party_person_id!==input.actor.personId) throw contractError('PHONE_USE_CONTRACT_UNAUTHORIZED');
  if(row.review_state==='NEEDS_REVIEW') throw contractError('PHONE_USE_CONTRACT_STALE_REVISION','Contract requires review due to modified upstream dependency');
  if((row.supersedes_id!==null)!==(preview.supersedes_id!==null)) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
  await assertPhoneUseContractChildMatchesAssessmentTarget(
   tx,input.caseId,row.child_party_person_id,'PHONE_USE_CONTRACT_NOT_FOUND'
  );
  if(row.child_participation_id){
   await assertPhoneUseContractChildParticipation(tx,{
    familyId:input.familyId,caseId:input.caseId,
    childPersonId:row.child_party_person_id,participationId:row.child_participation_id,
   });
  }
  const requestHash=hashPayload({caseId:input.caseId,version:input.version,expectedCaseVersion:input.expectedCaseVersion,expectedDraftRevision:input.expectedDraftRevision,party:'ADULT'});
  const outcome=await runIdempotentCommandInTransaction(tx,{
   accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT',commandType:'PHONE_USE_CONTRACT_CONFIRM',idempotencyKey:input.idempotencyKey,requestHash,
  },async()=>{
   if (row.status !== 'ACTIVE') {
    await assertRecordedDigitalUseSolutionStage(tx, input.caseId, DIGITAL_USE_PACKAGE_VERSION);
   }
   assertConfirmableContractTerms(row,input.expectedDraftRevision);
   let confirmed=await recordAdultContractConfirmationCas(tx,{
    caseId:input.caseId,version:input.version,expectedDraftRevision:input.expectedDraftRevision,
    confirmation:confirmation({kind:'ADULT',actor:input.actor,draftRevision:input.expectedDraftRevision,authorizationAction:'CASE_RESPOND_ASSESSMENT_SCENE'}),
   });
   let newlyRecorded=true;
   if(!confirmed){
    const existing=await getPhoneUseContractVersion(tx,input.caseId,input.version,true);
    const prior=existing?.parent_confirmation;
    if(
      !existing ||
      existing.draft_revision!==input.expectedDraftRevision ||
      !prior ||
      prior.kind!=='ADULT' ||
      prior.personId!==input.actor.personId ||
      prior.accountId!==input.actor.accountId ||
      prior.draftRevision!==input.expectedDraftRevision
    ) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
    confirmed=existing;
    newlyRecorded=false;
   }
   if(newlyRecorded){
    await insertPhoneUseBusinessAudit(tx,{familyId:input.familyId,actorAccountId:input.actor.accountId,caseId:input.caseId,eventType:'PHONE_USE_CONTRACT_CONFIRMED',metadata:{contractVersionId:confirmed.id,version:confirmed.version,draftRevision:confirmed.draft_revision,party:'ADULT'}});
   }
   if(confirmed.status==='ACTIVE') return {status:200,body:dto(confirmed)};
   if(confirmed.status==='SUPERSEDED'||confirmed.status==='PAUSED') throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
   const finalRow=await activateConfirmedContract(tx,{actor:input.actor,familyId:input.familyId,caseId:input.caseId,row:confirmed});
   return {status:200,body:dto(finalRow)};
  });
  if(outcome.action==='MISMATCH') throw contractError('IDEMPOTENCY_PAYLOAD_MISMATCH');
  return outcome.body;
 });
}

async function childConfirm(
 pool:pg.Pool,input:{actor:DigitalUseActor;familyId:string;caseId:string;version:number;expectedCaseVersion:number;expectedDraftRevision:number;idempotencyKey:string}
){
 return withRlsTransaction(pool,{familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'PHONE_USE_CONTRACT'},async tx=>{
  if(!(await lockFamilyForPrimaryDecision(tx,input.familyId))) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
  const caseRow=await lockSceneCase(tx,input.caseId);
  if(!caseRow||caseRow.version!==input.expectedCaseVersion) throw contractError(!caseRow?'PHONE_USE_CONTRACT_NOT_FOUND':'STALE_CASE_VERSION');
  assertNodeCasePreconditions(caseRow,resolveDigitalUseRuntimeNode('A4010'),input.expectedCaseVersion);
  const row=await getPhoneUseContractVersion(tx,input.caseId,input.version,true);
  if(!row) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
  if(row.review_state==='NEEDS_REVIEW') throw contractError('PHONE_USE_CONTRACT_STALE_REVISION','Contract requires review due to modified upstream dependency');
  await assertOrdinaryProgressionAllowedRaw(tx,{caseId:input.caseId});
  await assertBoundAssessmentCompliance(tx, input);
  const participation=await resolvePhoneUseContractChildParticipationForConfirmation(tx,{
   familyId:input.familyId,caseId:input.caseId,
   childPersonId:row.child_party_person_id,boundParticipationId:row.child_participation_id,
  });
  await requirePhoneUseContractChildConfirmation(tx,{
   accountId:input.actor.accountId,personId:input.actor.personId,
   familyId:input.familyId,caseId:input.caseId,
   contract:{...row,child_participation_id:participation.id},participation,
  });
  await assertCurrentDigitalUseProblemFormulation(tx,input.caseId,'AUTHORIZED_CONTRACT_CONFIRMATION');
  const requestHash=hashPayload({caseId:input.caseId,version:input.version,expectedCaseVersion:input.expectedCaseVersion,expectedDraftRevision:input.expectedDraftRevision,party:'CHILD'});
  const outcome=await runIdempotentCommandInTransaction(tx,{
   accountId:input.actor.accountId,personId:input.actor.personId,purpose:'PHONE_USE_CONTRACT',commandType:'PHONE_USE_CONTRACT_CONFIRM',idempotencyKey:input.idempotencyKey,requestHash,
  },async()=>{
   if (row.status !== 'ACTIVE') {
    await assertRecordedDigitalUseSolutionStage(tx, input.caseId, DIGITAL_USE_PACKAGE_VERSION);
   }
   assertConfirmableContractTerms(row,input.expectedDraftRevision);
   let confirmed=await recordChildContractConfirmationCas(tx,{
    caseId:input.caseId,version:input.version,expectedDraftRevision:input.expectedDraftRevision,
    participationId:participation.id,
    confirmation:confirmation({kind:'CHILD',actor:input.actor,draftRevision:input.expectedDraftRevision,authorizationAction:'PHONE_USE_CONTRACT_CONFIRM_SELF',participationId:participation.id}),
   });
   let newlyRecorded=true;
   if(!confirmed){
    const existing=await getPhoneUseContractVersion(tx,input.caseId,input.version,true);
    const prior=existing?.child_confirmation;
    if(
      !existing ||
      existing.draft_revision!==input.expectedDraftRevision ||
      !prior ||
      prior.kind!=='CHILD' ||
      prior.personId!==input.actor.personId ||
      prior.accountId!==input.actor.accountId ||
      prior.participationId!==participation.id ||
      prior.draftRevision!==input.expectedDraftRevision
    ) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
    confirmed=existing;
    newlyRecorded=false;
   }
   if(newlyRecorded){
    await insertPhoneUseBusinessAudit(tx,{familyId:input.familyId,actorAccountId:input.actor.accountId,caseId:input.caseId,eventType:'PHONE_USE_CONTRACT_CONFIRMED',metadata:{contractVersionId:confirmed.id,version:confirmed.version,draftRevision:confirmed.draft_revision,party:'CHILD',participationId:participation.id}});
   }
   if(confirmed.status==='ACTIVE') return {status:200,body:dto(confirmed)};
   if(confirmed.status==='SUPERSEDED'||confirmed.status==='PAUSED') throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
   const finalRow=await activateConfirmedContract(tx,{actor:input.actor,familyId:input.familyId,caseId:input.caseId,row:confirmed});
   return {status:200,body:dto(finalRow)};
  });
  if(outcome.action==='MISMATCH') throw contractError('IDEMPOTENCY_PAYLOAD_MISMATCH');
  return outcome.body;
 });
}

export async function confirmPhoneUseContract(
 pool:pg.Pool,input:{actor:DigitalUseActor;familyId:string;caseId:string;version:number;expectedCaseVersion:number;expectedDraftRevision:number;idempotencyKey:string}
){
 const decision=await withRlsTransaction(pool,{familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'},tx=>decideFamilyAction(tx,{
  accountId:input.actor.accountId,personId:input.actor.personId,familyId:input.familyId,caseId:input.caseId,
  action:'CASE_RESPOND_ASSESSMENT_SCENE',purpose:'FAMILY_MANAGEMENT',resource:{type:'CASE',familyId:input.familyId,caseId:input.caseId},
 }));
 return decision.decision==='ALLOW'?managerConfirm(pool,input):childConfirm(pool,input);
}

export async function revisePhoneUseContract(
 pool:pg.Pool,
 input:{actor:DigitalUseActor;familyId:string;caseId:string;expectedActiveVersion:number;expectedCaseVersion:number;expectedActiveDraftRevision:number;updateTrigger:'PERIOD_COMPLETE'|'NEW_PROBLEM';updateReason:string;idempotencyKey:string}
){
 return withRlsTransaction(pool,{familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'},async tx=>{
  await authorizeManager(tx,input,'CASE_RESPOND_ASSESSMENT_SCENE');
  const requestHash=hashPayload({
   caseId:input.caseId,
   expectedActiveVersion:input.expectedActiveVersion,
   expectedCaseVersion:input.expectedCaseVersion,
   expectedActiveDraftRevision:input.expectedActiveDraftRevision,
   updateTrigger:input.updateTrigger,
   updateReason:input.updateReason,
  });
  const outcome=await runIdempotentCommandInTransaction(tx,{
   accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT',commandType:'PHONE_USE_CONTRACT_REVISE',idempotencyKey:input.idempotencyKey,requestHash,
  },async()=>{
   await lockManagerContractCase(tx,input,'A4012');
   await assertRecordedDigitalUseSolutionStage(tx, input.caseId, DIGITAL_USE_PACKAGE_VERSION);
   const active=await getCurrentActivePhoneUseContract(tx,input.caseId,true);
   if(!active||active.adult_party_person_id!==input.actor.personId) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
   if(active.version!==input.expectedActiveVersion) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
   if(active.draft_revision!==input.expectedActiveDraftRevision) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
   const recoveringFromDependencyReview=active.review_state==='NEEDS_REVIEW';
   const current=await getCurrentPhoneUseContract(tx,input.caseId);
   if(current && (current.status==='DRAFT'||current.status==='PENDING_CONFIRMATION')){
     throw contractError('PHONE_USE_CONTRACT_STALE_REVISION','An open Contract revision already exists');
   }
   resolvePhoneUseContractContent(PHONE_USE_CONTRACT_CONTENT_VERSION);
   const activeDependencyRefs=recoveringFromDependencyReview
    ? toStoredRefs(active.dependency_refs)
    : await assertPhoneUseContractDependencies(tx,{
       actor:active.parent_confirmation
        ? {accountId:active.parent_confirmation.accountId,personId:active.parent_confirmation.personId}
        : input.actor,
       familyId:input.familyId,caseId:input.caseId,dependencyRefs:active.dependency_refs,
      });
   if(!active.child_participation_id) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
   await assertPhoneUseContractChildParticipation(tx,{
    familyId:input.familyId,caseId:input.caseId,
    childPersonId:active.child_party_person_id,participationId:active.child_participation_id,
   });
   if(!recoveringFromDependencyReview){
    await ensureContractNode(tx,{familyId:input.familyId,caseId:input.caseId,nodeCode:'A4012',inputRefs:activeDependencyRefs});
   }
   const version=await nextPhoneUseContractVersion(tx,input.caseId);
   const row=await insertPhoneUseContractDraft(tx,{
    familyId:input.familyId,caseId:input.caseId,version,
    adultPartyPersonId:active.adult_party_person_id,childPartyPersonId:active.child_party_person_id,childParticipationId:active.child_participation_id,
    contractPurpose:active.contract_purpose,phoneUseRules:active.phone_use_rules,executionPeriod:active.execution_period,
    parentSupportMeasures:active.parent_support_measures,supervisionMeasures:active.supervision_measures,
    incentives:active.incentives,breachResponsibilities:active.breach_responsibilities,
    sourceTemplateVersion:PHONE_USE_CONTRACT_CONTENT_VERSION,dependencyRefs:active.dependency_refs,
    supersedesId:active.id,updateReason:input.updateReason,updateTrigger:input.updateTrigger,createdByPersonId:input.actor.personId,
    ...(recoveringFromDependencyReview?{reviewState:'NEEDS_REVIEW' as const}:{}),
   });
   await insertPhoneUseBusinessAudit(tx,{familyId:input.familyId,actorAccountId:input.actor.accountId,caseId:input.caseId,eventType:'PHONE_USE_CONTRACT_DRAFT_SAVED',metadata:{contractVersionId:row.id,version:row.version,draftRevision:row.draft_revision,supersedesId:active.id,updateTrigger:input.updateTrigger,recoveryFromReviewState:recoveringFromDependencyReview}});
   return {status:201,body:dto(row)};
  });
  if(outcome.action==='MISMATCH') throw contractError('IDEMPOTENCY_PAYLOAD_MISMATCH');
  return outcome.body;
 });
}


async function readProfessionalAssetGate(
  pool: pg.Pool,
  input: { actor: DigitalUseActor; familyId: string; caseId: string; nodeCode: 'A4002' | 'A4011' },
  release?: {
    proof: z.infer<typeof PublicationProof>;
    refreshPublication: () => Promise<z.infer<typeof PublicationProof>>;
    activeContract?: Pick<PhoneUseContractVersionRow, 'id' | 'source_template_version'>;
  },
) {
  return withRlsTransaction(pool, {
    familyId: input.familyId,
    accountId: input.actor.accountId,
    personId: input.actor.personId,
    purpose: 'FAMILY_MANAGEMENT',
  }, async (tx) => {
    if (release) {
      if (!(await lockFamilyForPrimaryDecision(tx, input.familyId)) || !(await lockSceneCase(tx, input.caseId))) {
        throw contractError('CASE_NOT_FOUND');
      }
    }
    await authorizeManager(tx, input, 'CASE_READ_ASSESSMENT_SCENE');
    if (!release && !(await getCaseById(tx, input.caseId))) throw contractError('CASE_NOT_FOUND');
    try {
      await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
      await assertCurrentDigitalUseProblemFormulation(tx, input.caseId);
      await assertBoundAssessmentCompliance(tx, input);
    } catch (error) {
      rethrowKnownPhoneContractBusinessError(error);
    }
    const binding = await getScenePackageBinding(tx, input.caseId);
    if (binding !== DIGITAL_USE_PACKAGE_VERSION) {
      throw contractError(binding === null ? 'SCENE_NODE_UNREACHABLE' : 'STALE_SCENE_PACKAGE');
    }
    const node = await getSceneNodeState(tx, input.caseId, input.nodeCode);
    if (!node || (node.status !== 'AVAILABLE' && node.status !== 'IN_PROGRESS' && node.status !== 'COMPLETED')) {
      throw contractError('SCENE_NODE_UNREACHABLE');
    }
    let active: PhoneUseContractVersionRow | null = null;
    if (input.nodeCode === 'A4011') {
      active = await getCurrentActivePhoneUseContract(tx, input.caseId, true);
      if (!active) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
      if (release?.activeContract && (
        active.id !== release.activeContract.id ||
        active.source_template_version !== release.activeContract.source_template_version
      )) {
        throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
      }
      if (!isPhoneUseContractAuthoritativeExecutionBasis(active)) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
      resolvePhoneUseContractContent(active.source_template_version);
      await assertPhoneUseContractDependencies(tx,{
        actor:active.parent_confirmation
          ? {accountId:active.parent_confirmation.accountId,personId:active.parent_confirmation.personId}
          : input.actor,
        familyId:input.familyId,caseId:input.caseId,dependencyRefs:active.dependency_refs,
      });
      if(!active.child_participation_id) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
      await assertPhoneUseContractChildParticipation(tx, {
        familyId: input.familyId,
        caseId: input.caseId,
        childPersonId: active.child_party_person_id,
        participationId: active.child_participation_id,
      });
    }
    if (release) {
      await assertCurrentStaticProfessionalPublication(tx, release.proof, release.refreshPublication);
    }
    return { scenePackageVersion: binding, active };
  });
}

export async function getPhoneUseContractTemplate(
  pool: pg.Pool,
  input: { actor: DigitalUseActor; familyId: string; caseId: string }
) {
  await readProfessionalAssetGate(pool, { ...input, nodeCode: 'A4002' });
  const content = resolvePhoneUseContractContent(PHONE_USE_CONTRACT_CONTENT_VERSION);
  return { meta: content.meta, ...content.template };
}

export async function getPhoneUseContractExamples(
  pool: pg.Pool,
  input: { actor: DigitalUseActor; familyId: string; caseId: string },
  professionalContentAuthority?: PhoneUseStaticProfessionalContentAuthority
) {
  const gateInput = { ...input, nodeCode: 'A4002' as const };
  const { scenePackageVersion } = await readProfessionalAssetGate(pool, gateInput);
  const release = await selectProfessionalAssetForRelease(
    professionalContentAuthority,
    { asset: 'EXAMPLES', scenePackageVersion, templateVersion: PHONE_USE_CONTRACT_CONTENT_VERSION },
    PhoneUseContractExamplesResponse.shape.examples
  );
  await readProfessionalAssetGate(pool, gateInput, release);
  return { meta: release.meta, examples: release.payload };
}

export async function getPhoneUseContractFaq(
  pool: pg.Pool,
  input: { actor: DigitalUseActor; familyId: string; caseId: string },
  professionalContentAuthority?: PhoneUseStaticProfessionalContentAuthority
) {
  const gateInput = { ...input, nodeCode: 'A4011' as const };
  const { scenePackageVersion, active } = await readProfessionalAssetGate(pool, gateInput);
  if (!active) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
  const release = await selectProfessionalAssetForRelease(
    professionalContentAuthority,
    { asset: 'FAQ', scenePackageVersion, templateVersion: active.source_template_version },
    ProfessionalFaqPayload
  );
  const { active: current } = await readProfessionalAssetGate(
    pool, gateInput, { ...release, activeContract: active }
  );
  if (!current) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
  return {
    meta: release.meta,
    contract: { id: current.id, version: current.version, status: 'ACTIVE' as const },
    ...release.payload,
  };
}

async function selectProfessionalAssetForRelease<Payload>(
  authority: PhoneUseStaticProfessionalContentAuthority | undefined,
  scope: StaticProfessionalAssetScope,
  payloadSchema: z.ZodType<Payload>
) {
  const { reference, payload, proof } = await resolveStaticProfessionalAsset(authority, scope, payloadSchema);
  return {
    proof,
    async refreshPublication() {
      return (await resolveStaticProfessionalAsset(authority, scope, payloadSchema, reference)).proof;
    },
    payload,
    meta: { contentVersion: reference.contentVersion, sourceBlob: reference.sourceBlob, approved: true as const },
  };
}

/** Same-version review changes only independent validity, never confirmed terms. */
export async function reviewPhoneUseContract(
 pool:pg.Pool,
 input:{actor:DigitalUseActor;familyId:string;caseId:string;version:number;
 expectedCaseVersion:number;expectedDraftRevision:number;expectedUpdatedAt:string;
 outcome:'NO_MATERIAL_CHANGE';idempotencyKey:string}
){
 return withRlsTransaction(pool,{
  familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT'
 },async tx=>{
  await authorizeManager(tx,input,'CASE_RESPOND_ASSESSMENT_SCENE');
  const visible=await getCaseById(tx,input.caseId);
  if(!visible||visible.family_id!==input.familyId) throw contractError('CASE_NOT_FOUND');
  const requestHash=hashPayload({caseId:input.caseId,version:input.version,
   expectedCaseVersion:input.expectedCaseVersion,expectedDraftRevision:input.expectedDraftRevision,
   expectedUpdatedAt:input.expectedUpdatedAt,outcome:input.outcome});
  const outcome=await runIdempotentCommandInTransaction(tx,{
   accountId:input.actor.accountId,personId:input.actor.personId,purpose:'FAMILY_MANAGEMENT',
   // Review is the no-material-change branch of the existing Contract revision command.
   commandType:'PHONE_USE_CONTRACT_REVISE',idempotencyKey:input.idempotencyKey,requestHash,
  },async()=>{
   await lockManagerContractCase(tx,input,'A4012');
   await assertRecordedDigitalUseSolutionStage(tx, input.caseId, DIGITAL_USE_PACKAGE_VERSION);
   const row=await getPhoneUseContractVersion(tx,input.caseId,input.version,true);
   if(!row||row.adult_party_person_id!==input.actor.personId) throw contractError('PHONE_USE_CONTRACT_NOT_FOUND');
   if(row.status!=='ACTIVE'||row.review_state!=='NEEDS_REVIEW'
      ||row.draft_revision!==input.expectedDraftRevision
      ||new Date(row.updated_at).toISOString()!==input.expectedUpdatedAt){
    throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
   }
   resolvePhoneUseContractContent(row.source_template_version);
   await assertPhoneUseContractDependencies(tx,{...input,dependencyRefs:row.dependency_refs});
   if(!row.child_participation_id) throw contractError('PHONE_USE_CONTRACT_INVALID_PAYLOAD');
   await assertPhoneUseContractChildParticipation(tx,{
    familyId:input.familyId,caseId:input.caseId,childPersonId:row.child_party_person_id,
    participationId:row.child_participation_id,
   });
   await tx.query("SELECT set_config('app.contract_active_review_recovery','on',true)");
   const updated=await tx.query<PhoneUseContractVersionRow>(
    `UPDATE digital_use_contract_versions SET review_state='CURRENT'
      WHERE id=$1 AND status='ACTIVE' AND review_state='NEEDS_REVIEW'
        AND draft_revision=$2 AND date_trunc('milliseconds',updated_at)=$3::timestamptz RETURNING *`,
    [row.id,input.expectedDraftRevision,input.expectedUpdatedAt]);
   const reviewed=updated.rows[0];
   if(!reviewed) throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
   await insertPhoneUseBusinessAudit(tx,{
    familyId:input.familyId,actorAccountId:input.actor.accountId,caseId:input.caseId,
    eventType:'PHONE_USE_CONTRACT_REVIEW_STATE_CHANGED',resourceType:'PHONE_USE_CONTRACT',resourceId:row.id,
    metadata:{contractVersionId:row.id,version:row.version,draftRevision:row.draft_revision,
     fromReviewState:'NEEDS_REVIEW',toReviewState:'CURRENT',reason:'NO_MATERIAL_CHANGE_DEPENDENCIES_REVALIDATED'},
   });
   return {status:200,body:dto(reviewed)};
  });
  if(outcome.action==='MISMATCH') throw contractError('IDEMPOTENCY_PAYLOAD_MISMATCH');
  return outcome.body;
 });
}

type FeedbackVersion = Pick<z.infer<typeof A4011FeedbackRequest>, 'contractVersionId' | 'contractVersion'>;
type FeedbackCommand = PhoneUseContractReadScope & {
  expectedCaseVersion: number;
  expectedNodeRevision: number;
  response: unknown;
  idempotencyKey: string;
};

async function authorizeFeedbackVersion(
  tx: pg.PoolClient,
  input: PhoneUseContractReadScope,
  ref: FeedbackVersion,
  command?: FeedbackCommand,
) {
  await authorizeManager(tx, input, command ? 'CASE_RESPOND_ASSESSMENT_SCENE' : 'CASE_READ_ASSESSMENT_SCENE');
  if (!await lockFamilyForPrimaryDecision(tx, input.familyId)
      || await requireCurrentFamily(tx, input.actor.personId) !== input.familyId) {
    throw contractError('CASE_NOT_FOUND');
  }
  const kase = await lockSceneCase(tx, input.caseId);
  if (!kase || kase.family_id !== input.familyId) throw contractError('CASE_NOT_FOUND');
  if (command && kase.version !== command.expectedCaseVersion) throw contractError('STALE_CASE_VERSION');
  await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
  const node = await getSceneNodeState(tx, input.caseId, 'A4011', true);
  if (!node) throw contractError('SCENE_NODE_UNREACHABLE');
  if (command && node.revision !== command.expectedNodeRevision) throw contractError('STALE_NODE_REVISION');
  const active = await getCurrentActivePhoneUseContract(tx, input.caseId, true);
  if (!active || active.id !== ref.contractVersionId || active.version !== ref.contractVersion) {
    throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
  }
  if (active.parent_confirmation?.personId !== input.actor.personId
      || active.parent_confirmation.accountId !== input.actor.accountId) throw contractError('CASE_NOT_FOUND');
  const { execution, effectiveUntil } = await readActivePhoneUseContractExecution(tx, input, kase, active, true);
  if (execution.status !== 'EXECUTABLE') throw contractError(execution.reasonCode);
  return { caseVersion: kase.version, effectiveUntil };
}

function checkFeedbackDeadline(clock: Date, sessionExpires: number, policyExpires: Date | null) {
  if (!(clock.getTime() < sessionExpires * 1000)) throw contractError('UNAUTHENTICATED');
  if (policyExpires && !(clock < policyExpires)) throw contractError('COMPLIANCE_BLOCKED');
}

// The deferred receipt guard can fail at COMMIT, outside the access function.
export function rethrowFeedbackFailure(error: unknown): never {
  if (error instanceof Error && 'code' in error) {
    if (error.code === 'P4F01') throw contractError('UNAUTHENTICATED');
    if (error.code === 'P4F02') throw contractError('PHONE_USE_CONTRACT_STALE_REVISION');
    if (error.code === 'P4F03') throw contractError('IDEMPOTENCY_PAYLOAD_MISMATCH');
    if (error.code === 'P4F04') throw contractError('COMPLIANCE_BLOCKED');
  }
  rethrowKnownPhoneContractBusinessError(error);
}

async function accessOwnFeedback(
  tx: pg.PoolClient,
  input: PhoneUseContractReadScope,
  ref: FeedbackVersion,
  session: TokenPayload | undefined,
  mutation?: { command: FeedbackCommand; note: string; replay: boolean },
) {
  if (!session || session.accountId !== input.actor.accountId) throw contractError('UNAUTHENTICATED');
  const { caseVersion, effectiveUntil } = await authorizeFeedbackVersion(tx, input, ref, mutation?.command);
  const keyId = process.env['CAREGIVER_DRAFT_COMMIT_KEY_ID'];
  const root = process.env['CAREGIVER_DRAFT_COMMIT_KEY'];
  if (!keyId || !/^[a-zA-Z0-9_-]{1,64}$/.test(keyId) || !root || !/^[a-f0-9]{64}$/.test(root)) {
    throw contractError('DEPENDENCY_UNAVAILABLE');
  }

  // DIGITAL_USE_NODE_RESPONSE uses a text idempotency key. Bind the exact UTF-8
  // bytes of that key and only a digest of the private body to the intent.
  const key = mutation ? Buffer.from(mutation.command.idempotencyKey, 'utf8') : null;
  const clock = await sampleDatabaseReleaseClock(tx);
  checkFeedbackDeadline(clock.releaseAt, session.exp, effectiveUntil);
  const intent = JSON.stringify({
    tx: clock.transactionId, policyExpires: effectiveUntil,
    account: session.accountId, person: input.actor.personId, epoch: session.epoch, exp: session.exp,
    family: input.familyId, caseId: input.caseId, caseVersion, contractId: ref.contractVersionId,
    version: ref.contractVersion, action: mutation ? (mutation.replay ? 'REPLAY' : 'WRITE') : 'READ',
    key: key?.toString('hex') ?? null, noteHash: mutation ? createHash('sha256').update(mutation.note).digest('hex') : null,
  });
  const protocol = 'xiaoshuyin.012.a4011-feedback.v1';
  const signingKey = createHmac('sha256', Buffer.from(root, 'hex')).update(`${protocol}:signing-key`).digest();
  const mac = createHmac('sha256', signingKey).update(`${protocol}:${keyId}:${intent}`).digest();
  const result = await tx.query<{ entry_id: string; body: string; created_at: Date }>(
    'SELECT * FROM app.a4011_access_own_feedback($1,$2,$3,$4,$5)',
    [keyId, intent, mac, key, mutation?.note ?? null],
  );
  return { rows: result.rows, effectiveUntil, sessionExpires: session.exp };
}

export async function settleOwnFeedback(
  tx: pg.PoolClient, command: FeedbackCommand, session: TokenPayload | undefined, replay: boolean,
) {
  const parsed = A4011FeedbackRequest.safeParse(command.response);
  if (!parsed.success) throw contractError('SCENE_RESPONSE_INVALID');
  const access = await accessOwnFeedback(tx, command, parsed.data, session, { command, replay, note: parsed.data.note });
  const clock = await sampleDatabaseReleaseClock(tx);
  checkFeedbackDeadline(clock.releaseAt, access.sessionExpires, access.effectiveUntil);
}

export async function readOwnFeedback(
  pool: pg.Pool, input: PhoneUseContractReadScope, query: unknown, session: TokenPayload | undefined,
) {
  const parsed = A4011FeedbackQuery.safeParse(query);
  if (!parsed.success) throw contractError('SCENE_RESPONSE_INVALID');
  const { contractVersionId, contractVersion } = parsed.data;
  return withRlsTransaction(pool, { familyId: input.familyId, ...input.actor, purpose: 'FAMILY_MANAGEMENT' }, async tx => {
    const { rows, effectiveUntil, sessionExpires } = await accessOwnFeedback(tx, input, parsed.data, session);
    const view = A4011FeedbackView.parse({
      contractVersionId, contractVersion,
      items: rows.map(r => ({ id: r.entry_id, note: r.body, recordedAt: r.created_at.toISOString() })),
    });
    const release = await sampleDatabaseReleaseClock(tx);
    checkFeedbackDeadline(release.releaseAt, sessionExpires, effectiveUntil);
    return view;
  }).catch(rethrowFeedbackFailure);
}
