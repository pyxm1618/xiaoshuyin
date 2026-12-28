import type pg from 'pg';
import { createProductionSafetyResolutionAuthoritySource, type SafetyResolutionAuthorityResult } from '@xiaoshuyin/domain';
import {
  readCurrentHoldRegistration,
  readCurrentHoldReleaseAuthority,
} from '../../../../../packages/domain/src/safety/current-hold-read.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { verifyToken } from '../auth/session-token.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { assertIdentityContextMatches, withIdentityTransaction } from '../db/tx.js';
import { toHttpError } from '../plugins/error-handler.js';
import { staffCurrentHoldParams, staffCurrentHoldResponse, uuid, type StaffCurrentHoldResponse } from './schemas.js';

const purpose = 'SAFETY_RESOLUTION';
const knownNonHeld = new Set(['OPEN', 'WAITING', 'LOST_CONTACT', 'CLOSED']);
type Authority = Extract<SafetyResolutionAuthorityResult, { status: 'VERIFIED' }>;

const fail = (code: string): never => { throw Object.assign(new Error(code), toHttpError(code)); };
function sameAuthority(a: Authority, b: Authority): boolean {
  return a.authorityRef===b.authorityRef && a.assignmentId===b.assignmentId &&
    a.capabilityGrantId===b.capabilityGrantId && a.familyId===b.familyId &&
    a.caseId===b.caseId && a.accountId===b.accountId && a.personId===b.personId &&
    a.capability===b.capability;
}
function verified(a: SafetyResolutionAuthorityResult): Authority {
  if (a.status==='UNAVAILABLE') return fail('DEPENDENCY_UNAVAILABLE');
  if (a.status!=='VERIFIED') return fail('FORBIDDEN');
  return a;
}

interface CurrentHoldRelease {
  body: StaffCurrentHoldResponse;
  /** Internal only; checks the final real DB wall-clock deadline conservatively
   * on the local monotonic clock, including the physical commit and transport. */
  assertCurrent(): void;
}

/** SH01 read only. The old CASE_RESOLVE_RISK authorize fact is a necessary
 * permission test, not a ResolveRisk invocation or a clinical assertion.
 * No caller transaction, new source, command or household role is accepted.
 */
export async function readStaffCurrentHold(
  pool: pg.Pool, sessionSecret: string, session: string,
  actor: { accountId: string; personId: string }, caseId: string
): Promise<CurrentHoldRelease> {
  const token=verifyToken(session,sessionSecret,-1);
  const account=uuid.safeParse(token?.accountId);
  const person=uuid.safeParse(actor.personId);
  const params=staffCurrentHoldParams.safeParse({caseId});
  if(!token||!account.success||!person.success||account.data!==actor.accountId.toLowerCase()||
    Date.now()>=token.exp*1000) return fail('UNAUTHENTICATED');
  if(!params.success) return fail('VALIDATION_ERROR');
  const subject={accountId:account.data,personId:person.data,caseId:params.data.caseId};

  try {
    const released=await withIdentityTransaction(pool,{accountId:subject.accountId,purpose:'SELF_IDENTITY'},async tx=>{
      // Same finite physical bounds as existing protected reads. The original
      // Staff gate takes Case FOR UPDATE, so PostgreSQL READ ONLY is not used.
      await tx.query('SET LOCAL statement_timeout = 2000; SET LOCAL transaction_timeout = 4000');
      await assertIdentityContextMatches(tx,{...subject,purpose:'SELF_IDENTITY'});
      // Retain the original Account-first lock ordering. NOWAIT for the own
      // identity rows avoids waiting on a row-first status/session writer.
      const lock=await tx.query<{ok:boolean}>(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1::text,0)) AS ok',
        [`AUTH_ACCOUNT:${subject.accountId}`]
      );
      if(lock.rows[0]?.ok!==true) return fail('DEPENDENCY_UNAVAILABLE');
      const identity=await tx.query<{status:'ACTIVE'|'DISABLED';session_epoch:number}>(
        `SELECT a.status,a.session_epoch FROM accounts a JOIN persons p ON p.account_id=a.id
         WHERE a.id=$1 AND p.id=$2 FOR SHARE OF a,p NOWAIT`,
        [subject.accountId,subject.personId]
      );
      const row=identity.rows[0];
      if(identity.rows.length!==1||!row||!hasAuthenticatedSessionAuthority(
        {status:row.status,sessionEpoch:row.session_epoch},token.epoch
      )||Date.now()>=token.exp*1000) return fail('UNAUTHENTICATED');

      await tx.query('SELECT app.set_identity_context($1,$2)',[subject.accountId,purpose]);
      await assertIdentityContextMatches(tx,{...subject,purpose});
      const source=createProductionSafetyResolutionAuthoritySource({
        async query(text,values){return {rows:(await tx.query(text,values)).rows};}
      });
      // The original DB gate now owns the exact Account / grant / assignment /
      // Case locks and enforces its original same-case/family/unique authority.
      const authority=verified(await source.resolve(subject));
      try {
        await requireFamilyAction(tx,{
          accountId:subject.accountId,personId:subject.personId,familyId:authority.familyId,
          caseId:subject.caseId,action:'CASE_RESOLVE_RISK',purpose,
          resource:{type:'CASE',familyId:authority.familyId,caseId:subject.caseId},
          safetyResolution:{
            verified:true,authorityRef:authority.authorityRef,capability:authority.capability,
            capabilityGrantId:authority.capabilityGrantId,assignmentId:authority.assignmentId,
            familyId:authority.familyId,caseId:authority.caseId,
            accountId:authority.accountId,personId:authority.personId,
          },
        });
      } catch(error) {
        if(isKnownAuthorizationDenial(error)) return fail('FORBIDDEN');
        throw error;
      }

      const registration=await readCurrentHoldRegistration(tx,authority);
      if(!registration) return fail('FORBIDDEN'); // same denial for absent/inaccessible Case
      let result: StaffCurrentHoldResponse;
      if(registration.status==='SAFETY_HOLD'&&registration.pending.length===1) {
        const parsed=staffCurrentHoldResponse.safeParse({state:'REGISTERED',recordedAt:registration.pending[0]});
        if(!parsed.success) return fail('DEPENDENCY_UNAVAILABLE');
        result=parsed.data;
      } else if(knownNonHeld.has(registration.status)&&registration.pending.length===0) {
        result={state:'NOT_REGISTERED'};
      } else {
        result={state:'UNAVAILABLE'};
      }

      // Re-resolve the same exact authority (including ambiguity and Case lock)
      // and sample the real current Account epoch and both grant windows after
      // the fact read. No prior grant receipt or default TTL is a release proof.
      const current=verified(await source.resolve(subject));
      if(!sameAuthority(authority,current)) return fail('FORBIDDEN');
      // The clock is sampled by the database after this monotonic instant.
      // Using the earlier instant is conservative even if host clocks differ.
      const releaseQueryStarted=performance.now();
      const final=await readCurrentHoldReleaseAuthority(tx,current,token);
      if(final.session_ok!==true) return fail('UNAUTHENTICATED');
      if(final.authority_count!==1) return fail('FORBIDDEN');
      const expiry=final.expiry_ms===null?null:Number(final.expiry_ms);
      const decision=Number(final.decision_ms);
      if(!Number.isSafeInteger(decision)||(expiry!==null&&!Number.isSafeInteger(expiry)))return fail('DEPENDENCY_UNAVAILABLE');
      const sessionEnd=releaseQueryStarted+(token.exp*1000-decision);
      const authorityEnd=expiry===null?null:releaseQueryStarted+(expiry-decision);
      return {body:result,assertCurrent(){
        if(Date.now()>=token.exp*1000||performance.now()>=sessionEnd)return fail('UNAUTHENTICATED');
        if(expiry!==null&&(Date.now()>=expiry||performance.now()>=authorityEnd!))return fail('FORBIDDEN');
      }};
    });
    // withIdentityTransaction has returned only after genuine COMMIT. The
    // Account / grant / assignment / Case order defined the linearization;
    // elapsed time alone must still never disclose a stale registration, even
    // when the transport is delayed between the handler and actual onSend.
    released.assertCurrent();
    return released;
  } catch(error) {
    // Explicit known auth denials and dependency failures are generic. Unknown
    // errors preserve the existing redacted global handler's 500 envelope.
    if(error&&typeof error==='object'&&'code' in error) {
      if(error.code==='42501'&&'message' in error) {
        if(error.message==='RLS_IDENTITY_CONTEXT_MISMATCH')return fail('UNAUTHENTICATED');
        if(error.message==='STAFF_ASSIGNMENT_REQUIRED')return fail('FORBIDDEN');
      }
      if(typeof error.code==='string'&&(
        error.code==='55P03'||error.code==='57014'||error.code==='25P04'||
        error.code==='57P01'||error.code==='ECONNRESET'||error.code==='ETIMEDOUT'||/^08/.test(error.code)
      ))return fail('DEPENDENCY_UNAVAILABLE');
    }
    throw error;
  }
}
