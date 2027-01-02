import { createHash } from 'node:crypto';
import { getSystemErrorMap } from 'node:util';
import { z } from 'zod';
import { ProfessionalReviewPresentationFields, ProfessionalReviewPackageExpectation } from '@xiaoshuyin/contracts';
/**
 * Slice 15 narrow Professional Content consumer port.
 *
 * This module consumes proof for an already-approved package. It is not a CMS,
 * reviewer registry, credential platform, approval workflow, questionnaire
 * platform or scoring engine.
 */
export type ProfessionalReviewStream =
  | 'FAMILY_ALLIANCE_REVIEW'
  | 'PHONE_USE_CONTRACT_REVIEW';

export interface ProfessionalReviewPackageScope {
  readonly stream: ProfessionalReviewStream;
  readonly scenePackageVersion: string;
}

export type ProfessionalReviewStatus =
  | 'APPROVED'
  | 'DRAFT'
  | 'REJECTED'
  | 'REVOKED';

export type ProfessionalReviewPublicationStatus =
  | 'PUBLISHED'
  | 'UNPUBLISHED';

export type ProfessionalReviewPackageLifecycleStatus =
  | 'CURRENT'
  | 'RETIRED'
  | 'SUPERSEDED'
  | 'CANDIDATE';

export type ProfessionalReviewerProofStatus =
  | 'VALID'
  | 'REVOKED'
  | 'MISMATCHED'
  | 'UNVERIFIABLE';

export interface ProfessionalReviewPackageProof {
  readonly packageId: string;
  readonly packageVersion: string;
  readonly contentHash: string;
  readonly scope: readonly ProfessionalReviewPackageScope[];
  readonly sourceRefs: readonly string[];

  /** Immutable approval proof identity owned by the external authority. */
  readonly approvalProofRef: string;
  readonly approvalBinding: {
    readonly packageId: string;
    readonly packageVersion: string;
    readonly contentHash: string;
  };

  readonly reviewerIdentity: string;
  readonly reviewerQualificationRef: string;
  readonly reviewerProofStatus: ProfessionalReviewerProofStatus;

  readonly reviewStatus: ProfessionalReviewStatus;
  readonly publicationStatus: ProfessionalReviewPublicationStatus;
  readonly lifecycleStatus: ProfessionalReviewPackageLifecycleStatus;

  readonly reviewedAt: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly publishedAt: string;
}

export interface ProfessionalReviewResolvedPackage {
  readonly proof: ProfessionalReviewPackageProof;

  /**
   * Immutable identity of the content actually loaded by the provider.
   * It must equal proof.contentHash so the consumer never authorizes one
   * package while validating responses against different loaded content.
   */
  readonly loadedContentHash: string;
  /** Optional opt-in canonical UTF-8 manifest, never taken from client input. */
  readonly presentationBytes?: Uint8Array;

  /**
   * Package-owned validation + normalization. Slice 15 treats the submitted
   * response as opaque and never invents questionnaire fields, unresolved-state
   * semantics, scoring or interpretation. The returned value is the only
   * response form eligible for idempotency hashing and artifact persistence.
   */
  validateAndNormalizeResponse(
    response: Readonly<Record<string, unknown>>
  ): Readonly<Record<string, unknown>>;
}

type ReviewIdentity = z.infer<typeof ProfessionalReviewPackageExpectation>;
export interface ProfessionalReviewContentProvider {
  /** Only a unique selection made by the package owner; never a version scan. */
  selectCurrent?(scope:ProfessionalReviewPackageScope):Promise<ReviewIdentity|null>;
  resolve(input: {
    readonly stream: ProfessionalReviewStream;
    readonly scenePackageVersion: string;
    readonly packageId: string;
    readonly packageVersion: string;
    readonly contentHash: string;
  }): Promise<ProfessionalReviewResolvedPackage | null>;

  revalidate(input: {
    readonly stream: ProfessionalReviewStream;
    readonly scenePackageVersion: string;
    readonly packageId: string;
    readonly packageVersion: string;
    readonly contentHash: string;
  }): Promise<ProfessionalReviewResolvedPackage | null>;
}

/**
 * Production default. There is currently no assigned Professional Reviewer and
 * no APPROVED + PUBLISHED A5001/A5002 package. No environment flag can turn
 * this into an approved provider.
 */
export const unavailableProductionProfessionalReviewContentProvider:
  ProfessionalReviewContentProvider = Object.freeze({
    async resolve() {
      return null;
    },
    async revalidate() {
      return null;
    },
  });

function unavailable(): never {
  throw Object.assign(new Error('Professional Content package unavailable'), {
    statusCode: 503,
    code: 'DEPENDENCY_UNAVAILABLE',
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPackageScope(value: unknown): value is ProfessionalReviewPackageScope {
  return (
    isRecord(value) &&
    (value.stream === 'FAMILY_ALLIANCE_REVIEW' || value.stream === 'PHONE_USE_CONTRACT_REVIEW') &&
    isNonBlankString(value.scenePackageVersion)
  );
}

function validTimestamp(value: unknown): number | null {
  if (!isNonBlankString(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function packageMatches(
  value: unknown,
  input: {
    readonly stream: ProfessionalReviewStream;
    readonly scenePackageVersion: string;
    readonly packageId: string;
    readonly packageVersion: string;
    readonly contentHash: string;
  }
): value is ProfessionalReviewResolvedPackage {
  if (!isRecord(value) || typeof value.validateAndNormalizeResponse !== 'function') {
    return false;
  }
  const proof = value.proof;
  if (!isRecord(proof) || !isRecord(proof.approvalBinding) || !Array.isArray(proof.scope)) {
    return false;
  }
  const scope: readonly unknown[] = Array.from(proof.scope);
  if (!scope.every(isPackageScope)) return false;

  const reviewedAt = validTimestamp(proof.reviewedAt);
  const effectiveFrom = validTimestamp(proof.effectiveFrom);
  const effectiveTo =
    proof.effectiveTo === null ? null : validTimestamp(proof.effectiveTo);
  const publishedAt = validTimestamp(proof.publishedAt);
  const now = Date.now();

  return (
    proof.packageId === input.packageId &&
    proof.packageVersion === input.packageVersion &&
    proof.contentHash === input.contentHash &&
    value.loadedContentHash === proof.contentHash &&

    proof.approvalBinding.packageId === proof.packageId &&
    proof.approvalBinding.packageVersion === proof.packageVersion &&
    proof.approvalBinding.contentHash === proof.contentHash &&
    isNonBlankString(proof.approvalProofRef) &&

    proof.reviewStatus === 'APPROVED' &&
    proof.publicationStatus === 'PUBLISHED' &&
    proof.lifecycleStatus === 'CURRENT' &&

    isNonBlankString(proof.reviewerIdentity) &&
    isNonBlankString(proof.reviewerQualificationRef) &&
    proof.reviewerProofStatus === 'VALID' &&

    Array.isArray(proof.sourceRefs) &&
    proof.sourceRefs.length > 0 &&
    Array.from(proof.sourceRefs).every(isNonBlankString) &&
    reviewedAt !== null &&
    effectiveFrom !== null &&
    publishedAt !== null &&
    reviewedAt <= now &&
    effectiveFrom <= now &&
    publishedAt <= now &&
    (proof.effectiveTo === null ||
      (effectiveTo !== null && effectiveTo > now)) &&

    scope.some((entry) =>
      entry.stream === input.stream && entry.scenePackageVersion === input.scenePackageVersion
    )
  );
}

const readableIdentity=ProfessionalReviewPackageExpectation.extend({
  contentHash:z.string().regex(/^sha256:[a-f0-9]{64}$/),
});
const manifestSchema=z.strictObject({
  packageId:z.string().min(1).max(200),packageVersion:z.string().min(1).max(200),
  stream:z.enum(['FAMILY_ALLIANCE_REVIEW','PHONE_USE_CONTRACT_REVIEW']),
  scenePackageVersion:z.literal('v1'),audience:z.literal('AUTHORIZED_PARENT'),
  sourceRefs:z.array(z.string().min(1).max(800)).min(1).max(100),
  fields:ProfessionalReviewPresentationFields,
  responseContract:z.strictObject({kind:z.literal('DECLARED_FIELDS_V1'),textNormalization:z.enum(['TRIM','PRESERVE'])}),
});
function sameJSON(left:unknown,right:unknown):boolean {
  return JSON.stringify(left)===JSON.stringify(right);
}
// Fixed, provider-owned JSON must be representable by the original JSONB
// artifact without replacing a Unicode scalar or silently changing a value.
// This is not a restriction on the family's free text or a new naming rule.
function fixedPgJsonCompatible(value:unknown,ancestors=new Set<object>()):boolean {
  if(typeof value==='string')return value.isWellFormed()&&!value.includes('\0');
  if(value===null||typeof value==='boolean')return true;
  if(typeof value==='number')return Number.isFinite(value);
  if(typeof value!=='object'||ancestors.has(value))return false;
  ancestors.add(value);
  try{
    if(Array.isArray(value))return Array.from(value).every(item=>fixedPgJsonCompatible(item,ancestors));
    const prototype=Object.getPrototypeOf(value);
    return (prototype===Object.prototype||prototype===null)&&
      Object.entries(value).every(([key,item])=>fixedPgJsonCompatible(key)&&fixedPgJsonCompatible(item,ancestors));
  }finally{ancestors.delete(value);}
}
// Selection mode is capability wiring, not a mutable request flag. A provider
// observed in presentation mode cannot fall through to opaque legacy validation
// merely because its selector later disappears.
const presentationProviders=new WeakSet<ProfessionalReviewContentProvider>();
function presentationMode(provider:ProfessionalReviewContentProvider):boolean{
  if(provider.selectCurrent!==undefined)presentationProviders.add(provider);
  return presentationProviders.has(provider);
}
// Identify a transport-level connection refusal by the runtime's system error
// mapping, not a message, claimed name or a platform-specific errno value.
function isNativeConnectionRefusal(error:unknown):boolean{
  return error instanceof Error&&isRecord(error)&&error.code==='ECONNREFUSED'&&
    error.syscall==='connect'&&typeof error.errno==='number'&&getSystemErrorMap().get(error.errno)?.[0]==='ECONNREFUSED';
}
function isConnectionRefusal(error:unknown):boolean{
  if(isNativeConnectionRefusal(error))return true;
  // Node's multi-address connect reports all attempted native errors. An empty
  // or mixed failure is not evidence that the source was simply unavailable.
  return error instanceof AggregateError&&isRecord(error)&&error.code==='ECONNREFUSED'&&
    Array.isArray(error.errors)&&error.errors.length>0&&Array.from(error.errors).every(isNativeConnectionRefusal);
}
/** Only explicit temporary dependency failures are normalized. Unexpected
 * programming faults remain genuine 500s; no legacy opaque contract is widened. */
function isPresentationDependencyFailure(error:unknown):boolean{
  return isRecord(error)&&(error.code==='DEPENDENCY_UNAVAILABLE'||error.code==='ETIMEDOUT'||
    // Node's AbortSignal.timeout() throws this native DOMException. An ordinary
    // AbortError or a self-named Error is not evidence of a dependency deadline.
    (error instanceof DOMException&&error.name==='TimeoutError'&&error.code===DOMException.TIMEOUT_ERR)||
    isConnectionRefusal(error)||
    // Native HTTP fetch wraps a network failure in a TypeError with its actual
    // cause. A bare TypeError or a code-only cause remains an unknown fault.
    (error instanceof TypeError&&isConnectionRefusal(error.cause)));
}
async function selectedIdentity(provider:ProfessionalReviewContentProvider,scope:ProfessionalReviewPackageScope):Promise<ReviewIdentity>{
  if(!presentationMode(provider)||typeof provider.selectCurrent!=='function') unavailable();
  let selected:ReviewIdentity|null;
  try {
    selected=await provider.selectCurrent({
      stream:scope.stream,scenePackageVersion:scope.scenePackageVersion,
    });
  }catch(error){
    if(isPresentationDependencyFailure(error))unavailable();
    throw error;
  }
  const value=readableIdentity.safeParse(selected);
  // The legacy request DTO trims IDs. A provider's actual chosen identity
  // must be usable verbatim, not reinterpreted as a different release.
  if(value.success&&selected!==null&&selected.packageId===value.data.packageId&&
     selected.packageVersion===value.data.packageVersion&&selected.contentHash===value.data.contentHash&&
     fixedPgJsonCompatible(value.data))return value.data;
  return unavailable();
}
function identityOf(input:ReviewIdentity):ReviewIdentity {
  return {packageId:input.packageId,packageVersion:input.packageVersion,contentHash:input.contentHash};
}
function loadedPresentation(value:ProfessionalReviewResolvedPackage,input:ProfessionalReviewPackageScope&ReviewIdentity){
  const bytes=value.presentationBytes;
  if(!(bytes instanceof Uint8Array)||bytes.byteLength===0||bytes.byteLength>128000)unavailable();
  // Take an owned snapshot, so a mutable provider cannot swap the payload after verification.
  const copy=Buffer.from(bytes);
  if('sha256:'+createHash('sha256').update(copy).digest('hex')!==input.contentHash)unavailable();
  let decoded:string;let manifest:z.infer<typeof manifestSchema>;
  try{
    decoded=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(copy);
    manifest=manifestSchema.parse(JSON.parse(decoded));
  }catch{ return unavailable(); }
  // A canonical strict encoding rejects duplicate keys, hidden fields and alternate encodings.
  if(JSON.stringify(manifest)!==decoded||manifest.packageId!==input.packageId||
     manifest.packageVersion!==input.packageVersion||manifest.stream!==input.stream||
     manifest.scenePackageVersion!==input.scenePackageVersion||
     !sameJSON(manifest.sourceRefs,value.proof.sourceRefs)||!fixedPgJsonCompatible(manifest))unavailable();
  return manifest;
}
// Check an owned copy of the exact proof projection used by both old writers.
// Revalidate the copy after the await as well: neither a mutable proof nor a
// compatible display paired with a bad approval/reference may escape release.
function checkedReadablePackage(value:ProfessionalReviewResolvedPackage,input:ProfessionalReviewPackageScope&ReviewIdentity){
  const bytes=value.presentationBytes;
  if(!(bytes instanceof Uint8Array)||bytes.byteLength===0||bytes.byteLength>128000)unavailable();
  let snapshot:ProfessionalReviewResolvedPackage;
  try{snapshot={...value,proof:structuredClone(value.proof),presentationBytes:Buffer.from(bytes)};}
  catch{return unavailable();}
  if(!packageMatches(snapshot,input))unavailable();
  const manifest=loadedPresentation(snapshot,input);
  const identity=professionalReviewPackageProofIdentity(snapshot.proof);
  try{
    if(!fixedPgJsonCompatible(identity))unavailable();
    return {snapshot,manifest,proofIdentity:JSON.stringify(identity)};
  }catch{return unavailable();}
}
function compileResponse(manifest:z.infer<typeof manifestSchema>){
  return (response:Readonly<Record<string,unknown>>):Readonly<Record<string,unknown>>=>{
    if(!isRecord(response)||Object.keys(response).some(key=>!manifest.fields.some(field=>field.key===key)))throw new Error('PROFESSIONAL_RESPONSE_INVALID');
    const output:Record<string,unknown>={};
    for(const field of manifest.fields){
      if(!Object.hasOwn(response,field.key)){if(field.required)throw new Error('PROFESSIONAL_RESPONSE_INVALID');continue;}
      const v=response[field.key];
      if(typeof v!=='string')throw new Error('PROFESSIONAL_RESPONSE_INVALID');
      if(field.kind==='SINGLE_CHOICE'){
        if(!field.options.some(option=>option.value===v))throw new Error('PROFESSIONAL_RESPONSE_INVALID');
        output[field.key]=v;
      }else{
        // Presence is not a normalization or a judgment of the answer.
        // Reject whitespace-only required input; preserve the package's chosen
        // normalization for real input and leave optional presence unchanged.
        if(v.length>field.maxLength||(field.required&&/^[\s\p{White_Space}]*$/u.test(v)))throw new Error('PROFESSIONAL_RESPONSE_INVALID');
        output[field.key]=manifest.responseContract.textNormalization==='TRIM'?v.trim():v;
      }
    }
    return Object.freeze(output);
  };
}

export async function requireProfessionalReviewPackage(
  provider: ProfessionalReviewContentProvider,
  input: {
    readonly stream: ProfessionalReviewStream;
    readonly scenePackageVersion: string;
    readonly packageId: string;
    readonly packageVersion: string;
    readonly contentHash: string;
  },
  mode: 'RESOLVE' | 'REVALIDATE'
): Promise<ProfessionalReviewResolvedPackage> {
  const optedIn=presentationMode(provider);
  if(optedIn&&!sameJSON(await selectedIdentity(provider,input),identityOf(input)))unavailable();
  let value: unknown;
  try {
    value = mode === 'RESOLVE' ? await provider.resolve(input) : await provider.revalidate(input);
  } catch (error) {
    if ((isRecord(error) && error.code === 'DEPENDENCY_UNAVAILABLE')||
        (optedIn&&isPresentationDependencyFailure(error))) unavailable();
    throw error;
  }
  if (!packageMatches(value, input)) unavailable();
  if(!optedIn){
    if(value.presentationBytes!==undefined||presentationMode(provider)){
      presentationProviders.add(provider);
      unavailable();
    }
    return value;
  }
  const first=checkedReadablePackage(value,input);
  if(!sameJSON(await selectedIdentity(provider,input),identityOf(input)))unavailable();
  const current=checkedReadablePackage(value,input);
  if(current.proofIdentity!==first.proofIdentity||!sameJSON(current.manifest,first.manifest))unavailable();
  // The existing writer consumes the same compiled grammar, never an unrelated
  // callable supplied alongside the authenticated presentation.
  return {...current.snapshot,validateAndNormalizeResponse:compileResponse(current.manifest)};
}

export function professionalReviewPackageProofIdentity(
  proof: ProfessionalReviewPackageProof
) {
  return {
    packageId: proof.packageId,
    packageVersion: proof.packageVersion,
    contentHash: proof.contentHash,
    scope: proof.scope.map((scope) => ({
      stream: scope.stream,
      scenePackageVersion: scope.scenePackageVersion,
    })),
    sourceRefs: [...proof.sourceRefs],
    approvalProofRef: proof.approvalProofRef,
    approvalBinding: { ...proof.approvalBinding },
    reviewerIdentity: proof.reviewerIdentity,
    reviewerQualificationRef: proof.reviewerQualificationRef,
    reviewerProofStatus: proof.reviewerProofStatus,
    reviewStatus: proof.reviewStatus,
    publicationStatus: proof.publicationStatus,
    lifecycleStatus: proof.lifecycleStatus,
    reviewedAt: proof.reviewedAt,
    effectiveFrom: proof.effectiveFrom,
    effectiveTo: proof.effectiveTo,
    publishedAt: proof.publishedAt,
  };
}

/** Current display selection is made by the owner and revalidated before release. */
export async function readCurrentProfessionalReviewPresentation(provider:ProfessionalReviewContentProvider,scope:ProfessionalReviewPackageScope){
  const professionalPackage=await selectedIdentity(provider,scope);
  const input={...scope,...professionalPackage};
  const first=await requireProfessionalReviewPackage(provider,input,'RESOLVE');
  const current=await requireProfessionalReviewPackage(provider,input,'REVALIDATE');
  if(!sameJSON(professionalReviewPackageProofIdentity(first.proof),professionalReviewPackageProofIdentity(current.proof))||
     !sameJSON(await selectedIdentity(provider,scope),professionalPackage)||!packageMatches(current,input))unavailable();
  return {professionalPackage,fields:loadedPresentation(current,input).fields};
}
