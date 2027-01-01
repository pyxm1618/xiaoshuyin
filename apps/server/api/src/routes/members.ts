/**
 * Member routes: POST /api/v1/families/:id/members, PATCH /api/v1/families/:id/members/:personId.
 * Per plan.md D-4: per-value provenance, source rules by path.
 * Data access via packages repository (guard R4).
 *
 * Frozen OpenAPI is the source of truth for request/response shapes and the
 * `Idempotency-Key` header.
 */

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { CreateMemberRequest, UpdateMemberRequest } from '@xiaoshuyin/contracts';
import { assertIdentityContextMatches, setFamilyContext, withIdentityTransaction } from '../db/tx.js';
import { lockIdempotentCommandInTransaction, peekIdempotentCommandInTransaction, readIdempotencyKey, runIdempotentCommand, sendCommandOutcome } from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';
import {
  hashPayload, getAccountById, lockPersonForRead, lockPersonForReadNowait, lockFamilyMemberForRead,
  resolveCurrentFamily, sampleDatabaseReleaseClock, insertIdempotencyKey,
  checkSourceAcceptability,
  resolveProvenanceProvider,
  insertFamilyMember,
  insertPerson,
  insertProfileValue,
  supersedeProfileValue,
  getProfileValuesBySource,
  getProfileValuesFull,
  insertAuditEvent,
  isFamilyMember,
  generateUuidv7,
  getPersonById,
  lockFamilyForPrimaryDecision,
} from '@xiaoshuyin/domain';
import { requireFamilyAction } from '../authz.js';
import {
  ageGatePublicReasonCode,
  assertMinorProcessingAllowed,
  CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  type AgeGateResult,
  getCurrentNoticeHash,
  getCurrentNoticeVersion,
  getConsentRecordById,
  getValidConsentForBinding,
  getComplianceProfileForUpdate, getComplianceProfileForCaseAuthorization, hasKnownAgeAuthority,
  getComplianceProfile,
  getConsentRecordForGate,
  bindConsentToPerson,
  insertComplianceProfile,
} from '@xiaoshuyin/compliance';
import {ownCreatedTeenRecords, hasOwnObservedNameHistory, insertOwnFirstObservedName, ownFirstNameCreationRef, lockOwnNameFamilyForRead, scanOwnNameCandidateIds, ownCurrentNameRow, ownNameOriginExists, replaceOneOwnObservedName} from '../../../../../packages/domain/src/repository.js';
import type pg from 'pg';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { verifyToken } from '../auth/session-token.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve + validate the provenance provider for one profile-value write.
 * Violations → 422 AGE_BAND_SOURCE_NOT_ALLOWED (frozen provenance contract).
 */
async function resolveProviderForValue(
  tx: pg.PoolClient,
  familyId: string,
  args: {
    sourceKind: 'SELF_STATEMENT' | 'GUARDIAN_OBSERVATION' | 'GUARDIAN_RELAY' | 'OTHER_MEMBER_RELAY' | 'MANUAL_DEVICE_DATA' | 'STAFF_RECORD' | 'AI_HYPOTHESIS' | 'SOURCE_CONFIRMED';
    subjectPersonId: string;
    actorPersonId: string;
    providedByPersonId?: string | null;
    pinnedProvider?: string | null;
  }
): Promise<string> {
  const resolution = resolveProvenanceProvider(args);
  if (resolution.kind === 'INVALID') {
    throw Object.assign(new Error('Provenance provider not allowed'), {
      statusCode: 422, code: 'AGE_BAND_SOURCE_NOT_ALLOWED',
    });
  }
  if (resolution.kind === 'CANDIDATE') {
    const inFamily = await isFamilyMember(tx, familyId, resolution.provider);
    if (!inFamily) {
      throw Object.assign(new Error('Provenance provider is not a family member'), {
        statusCode: 422, code: 'AGE_BAND_SOURCE_NOT_ALLOWED',
      });
    }
  }
  return resolution.provider;
}

/**
 * Run the frozen processing gate against a Person.
 * `assertMinorProcessingAllowed` is a pure sync function; the profile/consent
 * rows are fetched first so the gate itself stays read-only.
 *
 * Concurrency (Round 2 CRITICAL): the profile row is read FOR UPDATE and the
 * lock is held until the command's transaction commits. That is the single
 * serialization primitive shared with consent revocation — revoke's pointer
 * advance (`UPDATE person_compliance_profiles`) must wait for it, so a PATCH
 * that already observed the old GRANTED state can never commit after a revoke
 * has returned. The consent row is read WITHOUT a lock on purpose: processing
 * commands must never block on `consent_records`, otherwise they would form an
 * opposite lock order with revoke (which locks consent first, then profile).
 */
async function runProcessingGate(
  tx: pg.PoolClient,
  personId: string
): Promise<AgeGateResult> {
  const row = await getComplianceProfileForUpdate(tx, personId);
  const profile = row
    ? {
        ageBand: row.age_band as 'ADULT' | 'MINOR_14_17' | 'UNDER_14' | 'UNKNOWN',
        minorMode: row.minor_mode as boolean,
        guardianPersonId: (row.guardian_person_id ?? null) as string | null,
        guardianConsentRecordId: (row.guardian_consent_record_id ?? null) as string | null,
        guardianConsentVersion: (row.guardian_consent_version ?? null) as number | null,
        verifiedSource: row.verified_source as string,
      }
    : null;

  let consent: {
    id: string;
    version: number;
    decision: 'GRANTED' | 'REVOKED';
    boundPersonId: string | null;
    noticeHash: string;
    noticeVersion: string | null;
    policyVersion: string | null;
    guardianPersonId: string;
    purpose: string;
    isChainHead: boolean;
    evidenceValid: boolean;
  } | null = null;
  if (profile?.guardianConsentRecordId) {
    const c = await getConsentRecordForGate(tx, profile.guardianConsentRecordId);
    consent = c
      ? {
          id: c.id,
          version: c.version,
          decision: c.decision,
          boundPersonId: c.bound_person_id,
          noticeHash: c.notice_hash,
          noticeVersion: c.notice_version ?? null,
          policyVersion: c.policy_version ?? null,
          guardianPersonId: c.guardian_person_id,
          purpose: c.purpose,
          isChainHead: c.is_chain_head === true,
          evidenceValid: c.evidence_valid === true,
        }
      : null;
  }

  return assertMinorProcessingAllowed(personId, 'MEMBER_PROFILE', {
    getProfile: () => profile,
    getConsentRecord: () => consent,
    getCurrentNoticeHash,
    getCurrentNoticeVersion,
    getCurrentPolicyVersion: () => CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  });
}

function profileValueDto(v: any) {
  return {
    id: v.id,
    attribute: v.attribute,
    value: v.value_text,
    source: v.source_kind,
    providedByPersonId: v.provided_by_person_id,
    observedAt: v.observed_at ? v.observed_at.toISOString() : null,
    recordedAt: v.recorded_at.toISOString(),
    status: v.status,
    supersedesId: v.supersedes_id,
  };
}

async function buildMemberResponse(
  tx: pg.PoolClient,
  personId: string,
  familyId: string
) {
  const profile = await getComplianceProfile(tx, personId);
  if (!profile) {
    throw Object.assign(new Error('Profile missing'), {
      statusCode: 500,
      code: 'INTERNAL_ERROR',
    });
  }
  const person = await getPersonById(tx, personId);
  const accountBound = person !== null && person.account_id !== null;
  const values = await getProfileValuesFull(tx, personId);
  return {
    personId,
    familyId,
    accountBound,
    profile: {
      ageBand: profile.age_band,
      minorMode: profile.minor_mode,
      guardianPersonId: profile.guardian_person_id,
      guardianConsentVersion: profile.guardian_consent_version,
      verifiedSource: profile.verified_source,
      effectiveAt: profile.effective_at.toISOString(),
    },
    values: values.map(profileValueDto),
  };
}


const CREATED_MODE='OWN_CREATED_UNNAMED_MEMBER_NAME_V1' as const;
const OWN_MODE = 'OWN_OBSERVED_MEMBER_NAME_CAS_V1' as const;
const ownValue = (value:string) => [{attribute:'DISPLAY_NAME',value,source:'GUARDIAN_OBSERVATION'}] as const;
const unavailable = () => ({state:'UNAVAILABLE'} as const);
function ownedError(statusCode:number,code:string):never {
  throw Object.assign(new Error(code),{statusCode,code});
}
type OwnWrite = {first?:boolean;target:string;expected:string;name:string;key:string};
type NameItem = {personId:string;valueId:string;displayName:string;source:'GUARDIAN_OBSERVATION';recordedAt:string};

async function scopedObservedName(pool:pg.Pool, req:FastifyRequest, family:string, secret:string|undefined, after:string|null, edit?:OwnWrite,createdOnly=false) {
  const rawAccount=req.actor?.accountId, rawPerson=req.actor?.personId;
  const auth=req.headers.authorization;
  const token=secret && typeof auth==='string' && auth.startsWith('Bearer ') && verifyToken(auth.slice(7),secret,-1);
  if(!token||!rawAccount||!rawPerson||token.accountId!==rawAccount) return ownedError(401,'UNAUTHENTICATED');
  const account=rawAccount,person=rawPerson;
  const command=edit ? {accountId:account,commandType:'MEMBER_UPDATE' as const,idempotencyKey:edit.key,
    requestHash:hashPayload(edit.first?{mode:CREATED_MODE,familyId:family,targetPersonId:edit.target,creationRef:edit.expected,values:ownValue(edit.name)}:
      {mode:OWN_MODE,familyId:family,targetPersonId:edit.target,expectedValueId:edit.expected,values:ownValue(edit.name)})} : null;
  const res=await withIdentityTransaction(pool,{accountId:account,purpose:'SELF_IDENTITY'},async tx=>{
    if(command) await lockIdempotentCommandInTransaction(tx,command);
    const a=await getAccountById(tx,account,'FOR SHARE');
    if(!a||!hasAuthenticatedSessionAuthority({status:a.status,sessionEpoch:a.session_epoch},token.epoch)||
       (await lockPersonForRead(tx,person))?.account_id!==account) return ownedError(401,'UNAUTHENTICATED');
    await assertIdentityContextMatches(tx,{accountId:account,personId:person,purpose:'SELF_IDENTITY'});
    const current=()=>resolveCurrentFamily(tx,person);
    let f=await current();
    if(f.status!=='RESOLVED'||f.family.id!==family) return ownedError(403,'FORBIDDEN');
    await setFamilyContext(tx,family,person,'FAMILY_MANAGEMENT');
    await assertIdentityContextMatches(tx,{accountId:account,personId:person,purpose:'FAMILY_MANAGEMENT'});
    if(!await lockOwnNameFamilyForRead(tx,family)||!await lockFamilyMemberForRead(tx,family,person)) return ownedError(403,'FORBIDDEN');
    f=await current();
    if(f.status!=='RESOLVED'||f.family.id!==family||f.family.created_by_person_id!==person) return ownedError(403,'FORBIDDEN');
    await requireFamilyAction(tx,{accountId:account,personId:person,familyId:family,action:'FAMILY_READ',
      purpose:'FAMILY_MANAGEMENT',resource:{type:'FAMILY',familyId:family}});
    await getComplianceProfileForUpdate(tx,person);
    const adult=await getComplianceProfileForCaseAuthorization(tx,person);
    if(!adult?.is_effective||adult.age_band!=='ADULT'||adult.minor_mode||
       !hasKnownAgeAuthority({ageBand:adult.age_band,verifiedSource:adult.verified_source})) return ownedError(403,'FORBIDDEN');
    const release=async()=>{
      if((await sampleDatabaseReleaseClock(tx)).releaseAt.getTime()>=token.exp*1000) ownedError(401,'UNAUTHENTICATED');
    };
    await release();
    async function targetOK(id:string) {
      if(id===person||!await lockFamilyMemberForRead(tx,family,id)) return false;
      const subject=await lockPersonForReadNowait(tx,id);
      if(!subject||subject.account_id!==null) return false;
      const profile=await getComplianceProfileForUpdate(tx,id);
      const live=await getComplianceProfileForCaseAuthorization(tx,id);
      if(!live?.is_effective||live.age_band!=='MINOR_14_17'||!live.minor_mode||
        !hasKnownAgeAuthority({ageBand:live.age_band,verifiedSource:live.verified_source})||
        !profile||(profile.guardian_person_id!==null&&profile.guardian_person_id!==person)||
        profile.guardian_consent_record_id!==null||profile.guardian_consent_version!==null) return false;
      return (await runProcessingGate(tx,id)).decision!=='BLOCK';
    }
    async function origin(id:string,row:NonNullable<Awaited<ReturnType<typeof ownCurrentNameRow>>>) {
      const values=ownValue(row.name);
      const firstRef=!row.predecessor && await ownFirstNameCreationRef(tx,family,id,account,row.id);
      const first=firstRef && UUID_PATTERN.test(firstRef) && (await ownCreatedTeenRecords(tx,family,account,person,null,firstRef)).some(r=>r.person_id===id)
        ? {ref:firstRef,hash:hashPayload({mode:CREATED_MODE,familyId:family,targetPersonId:id,creationRef:firstRef,values})} : undefined;
      return ownNameOriginExists(tx,{family,target:id,account,person,id:row.id,name:row.name,predecessor:row.predecessor,
        ...(first?{first}:{}),warmHash:hashPayload({familyId:family,targetPersonId:id,values}),
        coldHash:row.predecessor?hashPayload({mode:OWN_MODE,familyId:family,targetPersonId:id,expectedValueId:row.predecessor,values}):null});
    }
    if(edit && command){
      const id=edit.target;
      if(!await targetOK(id)) return ownedError(403,'FORBIDDEN');
      await requireFamilyAction(tx,{accountId:account,personId:person,familyId:family,action:'MEMBER_UPDATE',purpose:'FAMILY_MANAGEMENT',
        targetPersonId:id,resource:{type:'MEMBER',familyId:family,personId:id}});
      if(edit.first) {
        const [creation]=await ownCreatedTeenRecords(tx,family,account,person,null,edit.expected);
        if(!creation || creation.person_id!==id) return ownedError(409,'MEMBER_NAME_CONFLICT');
        const previous=await peekIdempotentCommandInTransaction(tx,command);
        if(previous){
          if(previous.action==='MISMATCH')return ownedError(409,'IDEMPOTENCY_PAYLOAD_MISMATCH');
          const row=await ownCurrentNameRow(tx,id,account,person),b=previous.body as Record<string,unknown>|null;
          if(previous.status!==204||!row||!b||b.mode!==CREATED_MODE||b.familyId!==family||b.personId!==id||b.creationRef!==edit.expected||b.newValueId!==row.id||row.name!==edit.name||!await origin(id,row))
            return ownedError(409,'MEMBER_NAME_CONFLICT');
        }else {
          if(await hasOwnObservedNameHistory(tx,id,account,person))return ownedError(409,'MEMBER_NAME_CONFLICT');
          const valueId=await insertOwnFirstObservedName(tx,id,account,person,edit.name);
          if(!valueId)return ownedError(409,'MEMBER_NAME_CONFLICT');
          await insertAuditEvent(tx,family,account,'MEMBER_PROFILE_VALUE_RECORDED','PERSON',id);
          await insertIdempotencyKey(tx,account,'MEMBER_UPDATE',edit.key,command.requestHash,204,JSON.stringify({
            mode:CREATED_MODE,familyId:family,personId:id,creationRef:edit.expected,newValueId:valueId}));
        }
        await release();return null;
      }
      const row=await ownCurrentNameRow(tx,id,account,person);
      if(!row||!await origin(id,row)) return ownedError(409,'MEMBER_NAME_CONFLICT');
      const previous=await peekIdempotentCommandInTransaction(tx,command);
      if(previous) {
        if(previous.action==='MISMATCH') return ownedError(409,'IDEMPOTENCY_PAYLOAD_MISMATCH');
        const b=previous.body as Partial<{mode:string;familyId:string;personId:string;expectedValueId:string;newValueId:string}>|null;
        if(previous.status!==204||!b||Object.keys(b).length!==5||b.mode!==OWN_MODE||b.familyId!==family||b.personId!==id||
          b.expectedValueId!==edit.expected||b.newValueId!==row.id||row.predecessor!==edit.expected||row.name!==edit.name)
          return ownedError(409,'MEMBER_NAME_CONFLICT');
      } else {
        if(row.id!==edit.expected) return ownedError(409,'MEMBER_NAME_CONFLICT');
        const successor=await replaceOneOwnObservedName(tx,{target:id,expected:row.id,account,person,name:edit.name});
        if(!successor) return ownedError(409,'MEMBER_NAME_CONFLICT');
        await insertAuditEvent(tx,family,account,'MEMBER_PROFILE_VALUE_RECORDED','PERSON',id);
        await insertIdempotencyKey(tx,account,'MEMBER_UPDATE',edit.key,command.requestHash,204,
          JSON.stringify({mode:OWN_MODE,familyId:family,personId:id,expectedValueId:row.id,newValueId:successor}));
      }
      await release(); return null;
    }
    if(createdOnly){
      const list:{personId:string;creationRef:string;createdAt:string;ageBand:'MINOR_14_17'}[]=[];
      let cursor=after;
      while(list.length<21){
        const records=await ownCreatedTeenRecords(tx,family,account,person,cursor);
        if(!records.length)break;
        for(const r of records){
          cursor=r.receipt_ref;
          if(!await targetOK(r.person_id)||await hasOwnObservedNameHistory(tx,r.person_id,account,person))continue;
          list.push({personId:r.person_id,creationRef:r.receipt_ref,createdAt:r.created_at.toISOString(),ageBand:'MINOR_14_17'});
          if(list.length===21)break;
        }
        await release();if(records.length<32)break;
      }
      await release();
      return list.length?{state:'OWN_CREATED_UNNAMED' as const,items:list.slice(0,20),nextAfter:list.length>20?list[19]!.creationRef:null}:unavailable();
    }
    const items:NameItem[]=[];
    let cursor=after;
    while(items.length<21){
      const ids=await scanOwnNameCandidateIds(tx,family,account,person,cursor);
      if(!ids.length) break;
      for(const id of ids){
        cursor=id;
        if(!await targetOK(id)) continue;
        const row=await ownCurrentNameRow(tx,id,account,person);
        if(row&&await origin(id,row)) items.push({personId:id,valueId:row.id,displayName:row.name,source:'GUARDIAN_OBSERVATION',recordedAt:row.recorded_at.toISOString()});
        if(items.length===21) break;
      }
      await release();
      if(ids.length<32)break;
    }
    await release();
    return items.length?{state:'AVAILABLE' as const,items:items.slice(0,20),nextAfter:items.length>20?items[19]!.personId:null}:unavailable();
  });
  if(Date.now()>=token.exp*1000) return ownedError(401,'UNAUTHENTICATED');
  return res;
}
function sendOwnError(reply:FastifyReply,e:unknown) {
  if(e&&typeof e==='object'&&'statusCode' in e&&[401,403,409,422,400].includes(Number(e.statusCode))){
    const status=Number(e.statusCode), code=status===403?'FORBIDDEN':String('code' in e?e.code:'VALIDATION_ERROR');
    return reply.status(status).send({code,message:code});
  }
  return reply.status(503).send({code:'DEPENDENCY_UNAVAILABLE',message:'Service unavailable'});
}


export function registerMemberRoutes(app: FastifyInstance, pool: pg.Pool, sessionSecret?:string) {
  app.get('/api/v1/families/:id/own-observed-member-names',{exposeHeadRoute:false,onRequest:async(_req,reply)=>{reply.header('Cache-Control','private, no-store');}},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {id} = req.params as {id:string};
    const q = req.query as {after?:string;view?:string};
    if(!UUID_PATTERN.test(id)||Object.keys(q).some(k=>k!=='after'&&k!=='view')||(q.view!==undefined&&q.view!=='OWN_CREATED_UNNAMED')||
      (q.after!==undefined&&(typeof q.after!=='string'||!UUID_PATTERN.test(q.after)))) {
      const err=toHttpError('VALIDATION_ERROR');return reply.status(err.statusCode).send(err);
    }
    try {return reply.send(await scopedObservedName(pool,req,id.toLowerCase(),sessionSecret,q.after??null,undefined,q.view==='OWN_CREATED_UNNAMED'));}
    catch(e){return sendOwnError(reply,e);}
  });


  // POST /api/v1/families/:id/members
  app.post('/api/v1/families/:id/members', async (req, reply) => {
    const actor = req.actor;
    const accountId = actor?.accountId;
    const personId = actor?.personId;
    if (!accountId || !personId) {
      const err = toHttpError('UNAUTHENTICATED');
      return reply.status(err.statusCode).send(err);
    }

    const familyId = (req.params as any).id;
    if (typeof familyId !== 'string' || !UUID_PATTERN.test(familyId)) {
      const err = toHttpError('VALIDATION_ERROR', 'Invalid family id');
      return reply.status(err.statusCode).send(err);
    }
    const parsed = CreateMemberRequest.safeParse(req.body);
    if (!parsed.success) {
      const err = toHttpError('VALIDATION_ERROR', 'Invalid request body');
      return reply.status(err.statusCode).send(err);
    }

    const { ageBand, ageBandSource, values, guardianConsentId } = parsed.data;
    const idempotencyKey = readIdempotencyKey(req);
    const requestHash = hashPayload({ familyId, ageBand, ageBandSource, values, guardianConsentId });

    try {
      const outcome = await runIdempotentCommand(
        pool,
        {
          accountId,
          personId,
          purpose: 'FAMILY_MANAGEMENT',
          commandType: 'MEMBER_CREATE',
          idempotencyKey,
          requestHash,
        },
        async (tx) => {
          // FR-011: member creation is decided by the unified authorize().
          await requireFamilyAction(tx, {
            accountId,
            personId,
            familyId,
            action: 'MEMBER_CREATE',
            purpose: 'FAMILY_MANAGEMENT',
            resource: { type: 'FAMILY', familyId },
          });

          // §4.4: establish family context before any family-scoped read/write.
          await setFamilyContext(tx, familyId, personId, 'FAMILY_MANAGEMENT');

          // UNKNOWN is an explicit unresolved age state, not an adult/non-minor
          // fallback. This formal onboarding endpoint must fail closed without
          // creating Person / Compliance Profile state until Authority defines
          // a dedicated UNKNOWN onboarding flow.
          if (ageBand === 'UNKNOWN') {
            const ageError = toHttpError('AGE_BAND_UNKNOWN');
            throw Object.assign(new Error(ageError.message), ageError);
          }

          // Source acceptability check
          const path = ageBand === 'UNDER_14' ? 'MEMBER_CREATE_UNDER_14' : 'MEMBER_CREATE_OTHER';
          const sourceError = checkSourceAcceptability(path, ageBand, ageBandSource);
          if (sourceError) {
            throw Object.assign(new Error(sourceError), {
              statusCode: toHttpError(sourceError).statusCode,
              code: sourceError,
            });
          }

          const isUnder14 = ageBand === 'UNDER_14';
          const minorMode = ageBand === 'MINOR_14_17' || ageBand === 'UNDER_14';

          // consent-first (quickstart §2.3 / D-3): lock + validate the consent
          // BEFORE any child Person or Compliance Profile is created.
          // F2/F6: only the current, still-valid chain head with a schema-valid
          // evidence object may be bound.
          let lockedConsentId: string | null = null;
          let lockedGuardianPersonId: string | null = null;
          if (isUnder14) {
            if (!guardianConsentId) {
              throw Object.assign(new Error('Consent required'), { statusCode: 403, code: 'GUARDIAN_CONSENT_REQUIRED' });
            }
            // T074: first binding must share revoke/consumer Family -> Consent
            // order. Its membership INSERT needs the Family FK lock as well;
            // taking Consent first would introduce the reverse wait again.
            if (!(await lockFamilyForPrimaryDecision(tx, familyId))) {
              const err = toHttpError('NOT_FAMILY_MEMBER');
              throw Object.assign(new Error(err.message), err);
            }
            await requireFamilyAction(tx, {
              accountId,
              personId,
              familyId,
              action: 'MEMBER_CREATE',
              purpose: 'FAMILY_MANAGEMENT',
              resource: { type: 'FAMILY', familyId },
            });

            const consent = await getConsentRecordById(tx, guardianConsentId);
            if (!consent) {
              throw Object.assign(new Error('Invalid consent'), { statusCode: 403, code: 'GUARDIAN_CONSENT_REQUIRED' });
            }
            if (consent.guardian_person_id !== personId) {
              throw Object.assign(new Error('Not the guardian of this consent'), {
                statusCode: 403, code: 'NOT_GUARDIAN',
              });
            }
            if (consent.bound_person_id !== null) {
              throw Object.assign(new Error('Already bound'), { statusCode: 409, code: 'GUARDIAN_CONSENT_ALREADY_BOUND' });
            }
            const valid = await getValidConsentForBinding(tx, guardianConsentId, {
              familyId,
              guardianPersonId: personId,
              guardianAccountId: accountId,
              currentNoticeHash: getCurrentNoticeHash(),
            });
            if (!valid) {
              throw Object.assign(new Error('Invalid consent'), {
                statusCode: 403, code: 'GUARDIAN_CONSENT_REQUIRED',
              });
            }
            lockedConsentId = guardianConsentId;
            lockedGuardianPersonId = consent.guardian_person_id;
          }

          // UUIDv7 comes from PostgreSQL 18, never from crypto.randomUUID().
          const newPersonId = await generateUuidv7(tx);

          // Insert membership (deferrable FK)
          await insertFamilyMember(tx, familyId, newPersonId);

          // Insert person (account_id = NULL for members)
          await insertPerson(tx, newPersonId, null, accountId);

          if (lockedConsentId && lockedGuardianPersonId) {
            // Bind consent AFTER the Person exists (immediate FK on bound_person_id)
            await bindConsentToPerson(tx, lockedConsentId, newPersonId);

            await insertComplianceProfile(
              tx, newPersonId, ageBand, minorMode, ageBandSource,
              lockedGuardianPersonId, lockedConsentId, 1
            );
          } else {
            await insertComplianceProfile(tx, newPersonId, ageBand, minorMode, ageBandSource);
          }

          // Insert profile values with provenance.
          // UNDER_14: provider is PINNED to consent.guardian_person_id.
          for (const pv of values ?? []) {
            const provider = await resolveProviderForValue(tx, familyId, {
              sourceKind: pv.source,
              subjectPersonId: newPersonId,
              actorPersonId: personId,
              providedByPersonId: pv.providedByPersonId ?? null,
              pinnedProvider: lockedGuardianPersonId,
            });

            // F9: at most one RECORDED per (person, attribute, source).
            const existing = await getProfileValuesBySource(
              tx, newPersonId, pv.attribute, pv.source
            );
            for (const ex of existing) {
              await supersedeProfileValue(tx, ex.id);
            }

            await insertProfileValue(
              tx,
              newPersonId,
              pv.attribute,
              pv.value,
              pv.source,
              provider,
              accountId,
              existing[0]?.id ?? null,
              pv.observedAt ? new Date(pv.observedAt) : null
            );
          }

          // Audit
          await insertAuditEvent(tx, familyId, accountId, 'MEMBER_CREATED', 'PERSON', newPersonId);

          return {
            status: 201,
            body: await buildMemberResponse(tx, newPersonId, familyId),
          };
        }
      );

      return sendCommandOutcome(reply, outcome);
    } catch (err: any) {
      if (err.statusCode) {
        return reply.status(err.statusCode).send({ code: err.code, message: err.message });
      }
      if (err.code === '23505') {
        const e = toHttpError('MEMBER_ALREADY_EXISTS');
        return reply.status(e.statusCode).send(e);
      }
      if (err.code === '42501' && err.message?.includes('FAMILY_MEMBERSHIP_REQUIRED')) {
        const e = toHttpError('NOT_FAMILY_MEMBER');
        return reply.status(e.statusCode).send(e);
      }
      throw err;
    }
  });

  // PATCH /api/v1/families/:id/members/:personId
  app.patch('/api/v1/families/:id/members/:personId', {onRequest:async(req,reply)=>{if(Object.hasOwn(req.headers,'if-match'))reply.header('Cache-Control','private, no-store');}}, async (req, reply) => {
    const actor = req.actor;
    const accountId = actor?.accountId;
    const personId = actor?.personId;
    if (!accountId || !personId) {
      const err = toHttpError('UNAUTHENTICATED');
      return reply.status(err.statusCode).send(err);
    }

    const familyId = (req.params as any).id;
    const targetPersonId = (req.params as any).personId;
    if (
      typeof familyId !== 'string' ||
      !UUID_PATTERN.test(familyId) ||
      typeof targetPersonId !== 'string' ||
      !UUID_PATTERN.test(targetPersonId)
    ) {
      const err = toHttpError('VALIDATION_ERROR', 'Invalid path parameter');
      return reply.status(err.statusCode).send(err);
    }
    const parsed = UpdateMemberRequest.safeParse(req.body);
    if (!parsed.success) {
      const err = toHttpError('VALIDATION_ERROR', 'Invalid request body');
      return reply.status(err.statusCode).send(err);
    }

    const { values } = parsed.data;
    if(Object.hasOwn(req.headers,'if-match')){
      reply.header('Cache-Control','private, no-store');
      try {
        const header=req.headers['if-match'];
        const tag=typeof header==='string'&&/^"(ppv|created)-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})"$/.exec(header);
        const v=values[0];
        if(!tag||!v||values.length!==1||v.attribute!=='DISPLAY_NAME'||v.source!=='GUARDIAN_OBSERVATION'||
          Object.keys(v).some(k=>!['attribute','value','source'].includes(k))) {
          const err=toHttpError('VALIDATION_ERROR');return reply.status(err.statusCode).send(err);
        }
        await scopedObservedName(pool,req,familyId.toLowerCase(),sessionSecret,null,
          {target:targetPersonId.toLowerCase(),expected:tag[2]!,first:tag[1]==='created',name:v.value,key:readIdempotencyKey(req)});
        return reply.status(204).send();
      }catch(e){return sendOwnError(reply,e);}
    }


    const idempotencyKey = readIdempotencyKey(req);
    const requestHash = hashPayload({ familyId, targetPersonId, values });

    try {
      const outcome = await runIdempotentCommand(
        pool,
        {
          accountId,
          personId,
          purpose: 'FAMILY_MANAGEMENT',
          commandType: 'MEMBER_UPDATE',
          idempotencyKey,
          requestHash,
        },
        async (tx) => {
          // §4.4 / C2: the first authorization only proves membership, which is
          // readable from the actor's own self branch. The target-membership
          // fact used by MEMBER_UPDATE is family-scoped and only readable after
          // `set_family_context`, so the second authorize() runs there.
          await requireFamilyAction(tx, {
            accountId,
            personId,
            familyId,
            action: 'FAMILY_READ',
            purpose: 'FAMILY_MANAGEMENT',
            resource: { type: 'FAMILY', familyId },
          });

          await setFamilyContext(tx, familyId, personId, 'FAMILY_MANAGEMENT');

          // FR-011: manager + target-membership are decided by authorize().
          // A target person outside this family is a denial, not a new context.
          await requireFamilyAction(tx, {
            accountId,
            personId,
            familyId,
            action: 'MEMBER_UPDATE',
            purpose: 'FAMILY_MANAGEMENT',
            resource: { type: 'MEMBER', familyId, personId: targetPersonId },
            targetPersonId,
          });


          // Processing gate (contracts/consent-onboarding.md §7): must run BEFORE
          // any profile-value write. An UNDER_14 Person whose current consent
          // pointer is no longer GRANTED must not be processed any further.
          const gateResult = await runProcessingGate(tx, targetPersonId);
          if (gateResult.decision === 'BLOCK') {
            const code = ageGatePublicReasonCode(gateResult.reason);
            throw Object.assign(new Error(gateResult.reason), {
              statusCode: toHttpError(code).statusCode,
              code,
            });
          }

          // Update profile values (append with supersede)
          for (const pv of values) {
            const existing = await getProfileValuesBySource(tx, targetPersonId, pv.attribute, pv.source);

            const provider = await resolveProviderForValue(tx, familyId, {
              sourceKind: pv.source,
              subjectPersonId: targetPersonId,
              actorPersonId: personId,
              providedByPersonId: pv.providedByPersonId ?? null,
            });

            // Supersede old values
            for (const ex of existing) {
              await supersedeProfileValue(tx, ex.id);
            }

            // Insert new value (F8 keeps observedAt exactly when supplied)
            await insertProfileValue(
              tx,
              targetPersonId,
              pv.attribute,
              pv.value,
              pv.source,
              provider,
              accountId,
              existing[0]?.id ?? null,
              pv.observedAt ? new Date(pv.observedAt) : null
            );
          }

          // Audit
          await insertAuditEvent(tx, familyId, accountId, 'MEMBER_PROFILE_VALUE_RECORDED', 'PERSON', targetPersonId);

          return {
            status: 200,
            body: await buildMemberResponse(tx, targetPersonId, familyId),
          };
        }
      );

      return sendCommandOutcome(reply, outcome);
    } catch (err: any) {
      if (err.statusCode) {
        return reply.status(err.statusCode).send({ code: err.code, message: err.message });
      }
      if (err.code === '42501' && err.message?.includes('FAMILY_MEMBERSHIP_REQUIRED')) {
        const e = toHttpError('NOT_FAMILY_MEMBER');
        return reply.status(e.statusCode).send(e);
      }
      throw err;
    }
  });
}
