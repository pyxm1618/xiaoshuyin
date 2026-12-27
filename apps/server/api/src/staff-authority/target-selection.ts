import type pg from 'pg';
import { z } from 'zod';
import { verifyToken } from '../auth/session-token.js';
import { assertIdentityContextMatches, withTransactionClient } from '../db/tx.js';
import { toHttpError } from '../plugins/error-handler.js';
import { staffCapability, staffTargetChoice, staffTargetLabel, staffTargetSelectionResponse, uuid } from './schemas.js';

const LIMIT = 20;
const BUDGET_MS = 2000;
const purpose = 'STAFF_AUTHORITY_CONTROL';
const identity = { accountId: uuid, personId: uuid };
const date = z.iso.datetime({ offset: true });
const ref = z.string().min(1).max(128);
const validity = { validFrom: date, validUntil: date };
const actorSchema = z.strictObject({ ...identity, controlGrantId: uuid });
const caseScope = { familyId: uuid, caseId: uuid };
const targetScope = z.discriminatedUnion('scope', [
  z.strictObject({ ...identity, capability: staffCapability, scope: z.literal('GLOBAL') }),
  z.strictObject({ ...identity, capability: staffCapability, scope: z.literal('CASE'), ...caseScope, parentGrantId: uuid }),
]);
const affected = z.strictObject({ ...identity, ...caseScope, parentGrantId: uuid, grantId: uuid, capability: staffCapability, permissionRef: ref });
const proofSchema = z.strictObject({
  environmentId: ref, revision: ref, authorityReceipt: ref, complete: z.literal(true), actor: actorSchema, ...validity,
  // Separate deployment enrollment, exact current identity/status, approved
  // alias, Case tuple and permitted operation evidence. A proposed grant alone
  // is never evidence of any of these facts.
  people: z.array(z.strictObject({ ...identity, staffEnrollmentRef: ref, identityRef: ref, active: z.boolean(), ...validity })).max(LIMIT),
  caseProofs: z.array(z.strictObject({ ...caseScope, tupleRef: ref, ...validity })).max(LIMIT),
  labels: z.array(z.strictObject({ ...identity, id: ref, label: staffTargetLabel, approvalRef: ref,
    action: z.enum(['GRANT', 'REVOKE']), capability: staffCapability, scope: z.enum(['GLOBAL','CASE']), ...validity })).max(LIMIT),
  permissions: z.array(z.strictObject({ choice: staffTargetChoice, target: targetScope, aliasId: ref, permissionRef: ref,
    permitFrom: date, permitUntil: date.nullable(), affected: z.array(affected).max(LIMIT) })).max(LIMIT),
});
export type StaffTargetSelectionSnapshot = z.input<typeof proofSchema>;
export type StaffTargetSelectionActor = z.infer<typeof actorSchema>;
/** An injected trusted deployment authority, not a user-provided directory.
 * The adapter MUST independently authenticate the deployment and its immutable
 * enrollment/identity/Case/permission/alias receipts, hold the complete source
 * revision + current physical facts until release, and honour cancellation.
 * The acquisition signal remains valid through the lease lifetime. Aborting it
 * MUST independently cancel/reclaim any held resources even when release's
 * asynchronous acknowledgement fails or never settles. Release is called once;
 * it must be safe concurrent with that cancellation and acknowledge only after
 * actual cleanup. No production adapter is configured here. A static or unholdable source
 * cannot implement this contract. `isCurrent` is local/synchronous, never I/O.
 */
export interface StaffTargetSelectionLease {
  snapshot: unknown;
  isCurrent(): boolean;
  release(): Promise<void>;
}
export interface StaffTargetSelectionSource {
  readonly environmentId: string;
  acquire(actor: Readonly<StaffTargetSelectionActor>, signal: AbortSignal): Promise<StaffTargetSelectionLease | null>;
}

type Principal = { accountId: string; personId: string; epoch: number; exp: number };
type Snapshot = z.infer<typeof proofSchema>;
const unavailable = () => toHttpError('DEPENDENCY_UNAVAILABLE');
const unauthenticated = () => toHttpError('UNAUTHENTICATED');
const forbidden = () => toHttpError('FORBIDDEN');
const identityKey = (p: { accountId:string; personId:string }) => `${p.accountId}/${p.personId}`;
const caseKey = (p: { familyId:string; caseId:string }) => `${p.familyId}/${p.caseId}`;
const capabilityOf = (c: z.infer<typeof staffTargetChoice>) => c.action === 'GRANT' ? c.grant.capability : c.capability;
const scopeOf = (c: z.infer<typeof staffTargetChoice>) => c.action === 'GRANT' ? c.grant.scope : c.scope;
const remaining = (deadline: number) => Math.min(BUDGET_MS, Math.floor(deadline - performance.now()));
function timeBudget(deadline: number): number {
  const ms = remaining(deadline);
  if(ms <= 0) throw unavailable();
  return ms;
}

// Bounded checkout only: a late checkout is released without starting a
// transaction. Avoid enqueuing a read when the existing pool is already full.
// The original shared lifecycle still owns BEGIN/COMMIT/ROLLBACK/release;
// the proxy changes just the checkout for this isolated C3 read, never pool options.
function readPool(pool: pg.Pool, deadline: number): pg.Pool {
  return new Proxy(pool, { get(target, property, receiver) {
    if(property !== 'connect') return Reflect.get(target,property,receiver);
    return async () => {
      const ms = timeBudget(deadline);
      if (target.waitingCount > 0 || (target.idleCount === 0 && target.totalCount >= (target.options.max ?? 10))) throw unavailable();
      let abandoned=false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const acquiring=target.connect().then(client=>{ if(abandoned){client.release();throw unavailable();}return client; });
      try { return await Promise.race([acquiring,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{abandoned=true;reject(unavailable());},ms);})]); }
      finally { if(timer) clearTimeout(timer); }
    };
  }});
}

async function boundedTx<T>(pool: pg.Pool, deadline: number, run: (tx:pg.PoolClient, step:()=>Promise<void>)=>Promise<T>):Promise<T>{
  // PG18 has a server-side transaction deadline, covering all inner queries
  // even if a callback stalls. Never use a JS-only race against a running query.
  return withTransactionClient(readPool(pool,deadline),async tx=>{
    const initial=timeBudget(deadline);
    await tx.query(`SET LOCAL transaction_timeout = ${initial}; SET LOCAL statement_timeout = ${initial}; SET LOCAL idle_in_transaction_session_timeout = ${initial}`);
    const step=async()=>{await tx.query(`SET LOCAL statement_timeout = ${timeBudget(deadline)}`);};
    const result=await run(tx,step); timeBudget(deadline); return result;
  });
}

async function tryLock(tx:pg.PoolClient,key:string,step:()=>Promise<void>){
  await step();
  const r=await tx.query<{ok:boolean}>('SELECT pg_try_advisory_xact_lock(hashtextextended($1::text,0)) AS ok',[key]);
  if(r.rows[0]?.ok!==true) throw unavailable();
}
async function prepareTx(tx:pg.PoolClient,actor:Principal,targets:readonly string[],step:()=>Promise<void>){
  await tryLock(tx,'STAFF_AUTHORITY_CONTROL_MUTATION',step);
  await tryLock(tx,`AUTH_ACCOUNT:${actor.accountId}`,step);
  if(targets.length){
    await step();
    const keys=await tx.query<{key:string}>(`SELECT DISTINCT hashtextextended('AUTH_ACCOUNT:' || id::text,0)::bigint AS key
      FROM unnest($1::uuid[]) AS a(id) WHERE id <> $2 ORDER BY key`,[targets,actor.accountId]);
    for(const {key} of keys.rows){
      await step(); const r=await tx.query<{ok:boolean}>('SELECT pg_try_advisory_xact_lock($1::bigint) AS ok',[key]);
      if(r.rows[0]?.ok!==true) throw unavailable();
    }
  }
  await step();await tx.query('SELECT app.set_identity_context($1,$2)',[actor.accountId,'SELF_IDENTITY']);
  await step();await assertIdentityContextMatches(tx,{...actor,purpose:'SELF_IDENTITY'}).catch((e:unknown)=>{if(e instanceof Error && e.message==='RLS_IDENTITY_CONTEXT_MISMATCH')throw unauthenticated();throw e;});
  await step();const row=await tx.query<{status:string;session_epoch:number}>(`SELECT a.status,a.session_epoch FROM accounts a JOIN persons p ON p.account_id=a.id
    WHERE a.id=$1 AND p.id=$2 FOR SHARE OF a,p NOWAIT`,[actor.accountId,actor.personId]);
  if(row.rows.length!==1||row.rows[0]?.status!=='ACTIVE'||row.rows[0]?.session_epoch!==actor.epoch||Date.now()/1000>actor.exp) throw unauthenticated();
  await step();await tx.query('SELECT app.set_identity_context($1,$2)',[actor.accountId,purpose]);
  await step();await assertIdentityContextMatches(tx,{...actor,purpose});
  // Existing authorization function takes the same actor advisory lock, now
  // already owned; it cannot wait on an independent writer at this point.
  await step();const current=await tx.query<{person_id:string}>('SELECT app.require_staff_authority_control($1,false) AS person_id',[actor.epoch]);
  if(current.rows[0]?.person_id!==actor.personId) throw forbidden();
}

const rawFacts=`SELECT (r->>'id')::uuid AS id,(r->>'account_id')::uuid AS account_id,(r->>'person_id')::uuid AS person_id,
  r->>'capability' AS capability,r->>'scope_type' AS scope,(r->>'family_id')::uuid AS family_id,(r->>'case_id')::uuid AS case_id,
  (r->>'capability_grant_id')::uuid AS parent_id,(r->>'valid_from')::timestamptz AS valid_from,(r->>'valid_until')::timestamptz AS valid_until,
  (r->>'revoked_at')::timestamptz AS revoked_at,r->>'status' AS projected_status`;
const controlPredicate=`f.account_id=$2::uuid AND f.person_id=$3::uuid AND f.capability='SERVICE_CONTROL' AND f.scope='GLOBAL'
  AND f.family_id IS NULL AND f.case_id IS NULL AND f.parent_id IS NULL AND f.revoked_at IS NULL AND f.valid_from <= d.t AND (f.valid_until IS NULL OR d.t < f.valid_until)`;

async function initialControl(pool:pg.Pool,actor:Principal,deadline:number):Promise<string>{
  return boundedTx(pool,deadline,async(tx,step)=>{
    await prepareTx(tx,actor,[],step);
    await step();const r=await tx.query<{session_ok:boolean;ids:string[]}>(`WITH facts AS MATERIALIZED (${rawFacts}
      FROM app.read_staff_authority($1,$2,$3,NULL) AS r), consumed AS MATERIALIZED (SELECT count(*) AS n FROM facts),
      decision AS MATERIALIZED (SELECT clock_timestamp() AS t FROM consumed WHERE n >= 0)
      SELECT d.t <= to_timestamp($4) AS session_ok, ARRAY(SELECT f.id FROM facts f WHERE ${controlPredicate}) AS ids FROM decision d`,[actor.epoch,actor.accountId,actor.personId,actor.exp]);
    const row=r.rows[0]; if(r.rows.length!==1||!row)throw unavailable();if(!row.session_ok)throw unauthenticated();
    if(row.ids.length===0)throw forbidden();if(row.ids.length!==1)throw unavailable();return uuid.parse(row.ids[0]);
  });
}

function invalid():never { throw unavailable(); }
function validateSnapshot(source:StaffTargetSelectionSource,lease:StaffTargetSelectionLease,actor:StaffTargetSelectionActor):Snapshot{
  const parsed=proofSchema.safeParse(structuredClone(lease.snapshot));if(!parsed.success)invalid();const s=parsed.data;
  if(s.environmentId!==source.environmentId || s.actor.controlGrantId!==actor.controlGrantId || identityKey(s.actor)!==identityKey(actor) || !lease.isCurrent())invalid();
  const people=new Map(s.people.map(x=>[identityKey(x),x]));
  if(people.size!==s.people.length || new Set(s.people.map(x=>x.accountId)).size!==s.people.length || new Set(s.people.map(x=>x.personId)).size!==s.people.length)invalid();
  const cases=new Set(s.caseProofs.map(caseKey));if(cases.size!==s.caseProofs.length||new Set(s.caseProofs.map(x=>x.caseId)).size!==s.caseProofs.length)invalid();
  const labels=new Map(s.labels.map(x=>[x.id,x]));if(labels.size!==s.labels.length)invalid();
  const options=new Set<string>(), visible=new Set<string>();
  if(s.permissions.reduce((n,x)=>n+x.affected.length,0)>LIMIT)invalid();
  for(const p of s.permissions){
    const c=p.choice,t=p.target,l=labels.get(p.aliasId);
    if(!people.has(identityKey(t))||!l||identityKey(l)!==identityKey(t)||l.action!==c.action||l.capability!==capabilityOf(c)||l.scope!==scopeOf(c)||l.label!==c.displayLabel||t.capability!==capabilityOf(c)||t.scope!==scopeOf(c))invalid();
    if(c.displayLabel!==c.displayLabel.normalize('NFKC').trim())invalid();
    const displayKey=[c.action,t.capability,t.scope,c.displayLabel].join('/');if(visible.has(displayKey))invalid();visible.add(displayKey);
    if(t.scope==='CASE'&&!cases.has(caseKey(t)))invalid();
    if(c.action==='GRANT'){
      if(identityKey(c.grant)!==identityKey(t)||(c.grant.scope==='CASE'&&(t.scope!=='CASE'||caseKey(t)!==caseKey(c.grant)||t.parentGrantId!==c.grant.parentGrantId))||p.affected.length!==0)invalid();
      const k=JSON.stringify(c.grant);if(options.has(`G:${k}`))invalid();options.add(`G:${k}`);
    }else{
      if(options.has(`R:${c.grantId}`))invalid();options.add(`R:${c.grantId}`);
      if(t.scope!=='GLOBAL'&&p.affected.length)invalid();
      if(new Set(p.affected.map(x=>x.grantId)).size!==p.affected.length)invalid();
      for(const a of p.affected)if(identityKey(a)!==identityKey(t)||a.capability!==t.capability||a.parentGrantId!==c.grantId||!cases.has(caseKey(a)))invalid();
    }
  }
  // A source-provided self target is a known ineligible choice, not authority.
  // Never enumerate an unrelated account merely because it was queried by a client.
  s.permissions=s.permissions.filter(p=>p.target.accountId!==actor.accountId&&p.target.personId!==actor.personId);
  return s;
}

async function acquire(source:StaffTargetSelectionSource,actor:StaffTargetSelectionActor,deadline:number,controller:AbortController):Promise<StaffTargetSelectionLease>{
  const budget=timeBudget(deadline);
  let abandoned=false;let timer: ReturnType<typeof setTimeout> | undefined;
  const pending=Promise.resolve().then(()=>source.acquire(Object.freeze({...actor}),controller.signal)).then(async lease=>{
    if(abandoned){if(lease)await lease.release();throw unavailable();}return lease;
  });
  try{
    const lease=await Promise.race([pending,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{abandoned=true;controller.abort();reject(unavailable());},budget);})]);
    if(!lease)throw unavailable();return lease;
  }catch(e){controller.abort();throw e;}finally{if(timer)clearTimeout(timer);}
}

async function releaseBefore(lease:StaffTargetSelectionLease,controller:AbortController,deadline:number):Promise<void>{
  // Always initiate exactly one release, including after a failed decision or
  // an already-exhausted deadline. The same lifetime signal cancels physical
  // resources independently of release acknowledgement. Observe both late
  // completion and late rejection; neither can restore a discarded result.
  const completion=Promise.resolve().then(()=>lease.release()).then(()=>true,()=>false);
  const ms=Math.floor(deadline-performance.now());
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const confirmed=ms>0&&await Promise.race([completion,new Promise<false>(resolve=>{timer=setTimeout(()=>resolve(false),ms);})]);
    if(!confirmed||performance.now()>=deadline){controller.abort();throw unavailable();}
  }finally{if(timer)clearTimeout(timer);}
}

// Facts are consumed in the database. Only the finite selected DTO and
// aggregate guard booleans/expiry leave the query. No historical row inventory
// is returned to application code. Raw window checks use one common DB clock t.
const finalSql=`WITH pairs AS MATERIALIZED (
    SELECT $2::uuid AS account_id,$3::uuid AS person_id
    UNION SELECT (p->'target'->>'accountId')::uuid,(p->'target'->>'personId')::uuid FROM jsonb_array_elements($5::jsonb->'permissions') p
  ), facts AS MATERIALIZED (${rawFacts}
    FROM pairs p CROSS JOIN LATERAL app.read_staff_authority($1,p.account_id,p.person_id,NULL) AS r),
  consumed AS MATERIALIZED (SELECT count(*) AS n FROM facts),
  decision AS MATERIALIZED (SELECT clock_timestamp() AS t FROM consumed WHERE n >= 0),
  peoples AS MATERIALIZED (SELECT (p->>'accountId')::uuid AS account_id,(p->>'personId')::uuid AS person_id,(p->>'active')::boolean AS active
    FROM jsonb_array_elements($5::jsonb->'people') p),
  proof_windows AS MATERIALIZED (SELECT $5::jsonb AS proof UNION ALL SELECT p FROM jsonb_array_elements($5::jsonb->'people') p
    UNION ALL SELECT p FROM jsonb_array_elements($5::jsonb->'caseProofs') p UNION ALL SELECT p FROM jsonb_array_elements($5::jsonb->'labels') p),
  opts AS MATERIALIZED (SELECT o,idx, o->'choice' AS c,o->'target' AS subject, (o->'target'->>'accountId')::uuid AS account_id,
    (o->'target'->>'personId')::uuid AS person_id,o->'target'->>'capability' AS capability,o->'target'->>'scope' AS scope,
    (o->'target'->>'familyId')::uuid AS family_id,(o->'target'->>'caseId')::uuid AS case_id,(o->'target'->>'parentGrantId')::uuid AS parent_id,
    (o->'choice'->>'grantId')::uuid AS grant_id,o->'choice'->>'action' AS action,
    (o->'choice'->'grant'->>'validFrom')::timestamptz AS starts,(o->'choice'->'grant'->>'validUntil')::timestamptz AS ends,
    (o->>'permitFrom')::timestamptz AS permit_from,(o->>'permitUntil')::timestamptz AS permit_until
    FROM jsonb_array_elements($5::jsonb->'permissions') WITH ORDINALITY a(o,idx)),
  active AS MATERIALIZED (SELECT f.* FROM facts f CROSS JOIN decision d WHERE f.revoked_at IS NULL AND f.valid_from<=d.t
    AND (f.valid_until IS NULL OR d.t<f.valid_until) AND f.projected_status <> 'DISABLED'),
  eligible AS MATERIALIZED (SELECT x.* FROM opts x JOIN peoples p USING(account_id,person_id) CROSS JOIN decision d WHERE p.active
    AND x.permit_from<=d.t AND (x.permit_until IS NULL OR d.t<x.permit_until)
    AND ((x.action='GRANT' AND (x.ends IS NULL OR (x.ends>x.starts AND x.ends>d.t))
      AND x.starts>=x.permit_from AND (x.permit_until IS NULL OR (x.ends IS NOT NULL AND x.ends<=x.permit_until))
      AND (x.scope='GLOBAL' OR EXISTS (SELECT 1 FROM active par WHERE par.id=x.parent_id AND par.account_id=x.account_id AND par.person_id=x.person_id
        AND par.capability=x.capability AND par.scope='GLOBAL' AND par.valid_from<=x.starts AND (par.valid_until IS NULL OR (x.ends IS NOT NULL AND x.ends<=par.valid_until))))
      AND NOT EXISTS (SELECT 1 FROM facts f WHERE f.account_id=x.account_id AND f.person_id=x.person_id AND f.capability=x.capability
        AND f.scope=x.scope AND f.case_id IS NOT DISTINCT FROM x.case_id AND f.revoked_at IS NULL
        AND (x.ends IS NULL OR f.valid_from<x.ends) AND (f.valid_until IS NULL OR x.starts<f.valid_until)
        AND (f.scope='GLOBAL' OR EXISTS(SELECT 1 FROM facts par WHERE par.id=f.parent_id AND par.revoked_at IS NULL AND (par.valid_until IS NULL OR x.starts<par.valid_until)))))
    OR (x.action='REVOKE' AND EXISTS (SELECT 1 FROM active f WHERE f.id=x.grant_id AND f.account_id=x.account_id AND f.person_id=x.person_id
      AND f.capability=x.capability AND f.scope=x.scope AND f.family_id IS NOT DISTINCT FROM x.family_id AND f.case_id IS NOT DISTINCT FROM x.case_id AND f.parent_id IS NOT DISTINCT FROM x.parent_id
      AND (f.scope='CASE' AND EXISTS(SELECT 1 FROM active par WHERE par.id=f.parent_id AND par.scope='GLOBAL' AND par.account_id=f.account_id AND par.person_id=f.person_id AND par.capability=f.capability)
      OR f.scope='GLOBAL' AND NOT EXISTS(SELECT 1 FROM facts child WHERE child.parent_id=f.id AND child.scope='CASE' AND child.revoked_at IS NULL
        AND (child.valid_until IS NULL OR d.t<child.valid_until) AND (f.valid_until IS NULL OR child.valid_from<f.valid_until)
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(x.o->'affected') a WHERE (a->>'grantId')::uuid=child.id AND (a->>'accountId')::uuid=child.account_id
          AND (a->>'personId')::uuid=child.person_id AND a->>'capability'=child.capability AND (a->>'familyId')::uuid=child.family_id AND (a->>'caseId')::uuid=child.case_id AND (a->>'parentGrantId')::uuid=child.parent_id))))))),
  selected AS MATERIALIZED (SELECT idx,CASE WHEN action='REVOKE' THEN c ELSE jsonb_set(jsonb_set(c,'{grant,validFrom}',to_jsonb(to_char(starts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))),'{grant,validUntil}',COALESCE(to_jsonb(to_char(ends AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')),'null'::jsonb)) END AS choice FROM eligible)
  SELECT d.t<=to_timestamp($4) AS session_ok,
    ARRAY(SELECT f.id FROM facts f WHERE ${controlPredicate}) AS actor_ids,
    (SELECT EXTRACT(EPOCH FROM min(f.valid_until))*1000 FROM facts f WHERE ${controlPredicate}) AS actor_until_ms,
    NOT EXISTS(SELECT 1 FROM proof_windows p WHERE NOT ((p.proof->>'validFrom')::timestamptz<=d.t AND d.t<(p.proof->>'validUntil')::timestamptz)) AS source_current,
    NOT EXISTS(SELECT 1 FROM facts f JOIN peoples p USING(account_id,person_id) WHERE f.revoked_at IS NULL AND ((f.projected_status='DISABLED')=p.active)) AS identity_consistent,
    NOT EXISTS(SELECT 1 FROM opts x GROUP BY x.action,x.account_id,x.person_id,x.capability,x.scope,x.family_id,x.case_id,x.parent_id,x.grant_id,x.starts,x.ends HAVING count(*)>1) AS intents_unique,
    NOT EXISTS(SELECT 1 FROM opts x CROSS JOIN LATERAL jsonb_array_elements(x.o->'affected') a WHERE NOT EXISTS(SELECT 1 FROM facts f WHERE f.id=(a->>'grantId')::uuid AND f.account_id=(a->>'accountId')::uuid AND f.person_id=(a->>'personId')::uuid AND f.capability=a->>'capability' AND f.scope='CASE' AND f.family_id=(a->>'familyId')::uuid AND f.case_id=(a->>'caseId')::uuid AND f.parent_id=(a->>'parentGrantId')::uuid)) AS affected_consistent,
    NOT EXISTS(SELECT 1 FROM opts x WHERE x.action='REVOKE'  AND NOT EXISTS(SELECT 1 FROM facts f WHERE f.id=x.grant_id AND f.account_id=x.account_id AND f.person_id=x.person_id AND f.capability=x.capability AND f.scope=x.scope AND f.family_id IS NOT DISTINCT FROM x.family_id AND f.case_id IS NOT DISTINCT FROM x.case_id AND f.parent_id IS NOT DISTINCT FROM x.parent_id)) AS revoke_consistent,
    COALESCE((SELECT jsonb_agg(choice ORDER BY idx) FROM selected),'[]'::jsonb) AS items
  FROM decision d`;

export async function listStaffTargets(pool:pg.Pool,secret:string,session:string,personId:string,source?:StaffTargetSelectionSource){
  const token=verifyToken(session,secret,-1);if(!token)throw unauthenticated();
  const a=uuid.safeParse(token.accountId),person=uuid.safeParse(personId);if(!a.success||!person.success)throw unauthenticated();
  const actor={accountId:a.data,personId:person.data,epoch:token.epoch,exp:token.exp};
  let lease:StaffTargetSelectionLease|undefined;
  const controller=new AbortController();
  let finalResult:z.infer<typeof staffTargetSelectionResponse>|undefined;
  let sourceExpiry=0,actorExpiry:number|null=null;
  const requestStart=performance.now();
  const overallDeadline=requestStart+2*BUDGET_MS;
  const tokenRemaining=()=>actor.exp*1000-Date.now();
  try{
    const guardDeadline=Math.min(overallDeadline,requestStart+BUDGET_MS,requestStart+tokenRemaining());
    const grant=await initialControl(pool,actor,guardDeadline);
    const guardElapsed=performance.now()-requestStart;
    if(!source)throw unavailable();
    const expected={accountId:actor.accountId,personId:actor.personId,controlGrantId:grant};
    lease=await acquire(source,expected,Math.min(overallDeadline,performance.now()+BUDGET_MS),controller);
    const snapshot=validateSnapshot(source,lease,expected);
    // Hold only approved, bounded facts. The final transaction never needs a network read.
    const targets=[...new Set(snapshot.permissions.map(p=>p.target.accountId))];
    const expiry=Math.min(...[snapshot,...snapshot.people,...snapshot.caseProofs,...snapshot.labels].map(p=>Date.parse(p.validUntil))),limit=Math.min(BUDGET_MS-guardElapsed,overallDeadline-performance.now(),expiry-Date.now(),tokenRemaining());
    if(limit<=0){if(Date.now()/1000>actor.exp)throw unauthenticated();throw unavailable();}
    const result=await boundedTx(pool,performance.now()+limit,async(tx,step)=>{
      await prepareTx(tx,actor,targets,step);
      if(!lease!.isCurrent())throw unavailable();
      // The bounded source has at most 20 permissions, but PostgreSQL's generic
      // set-returning-function estimates inflate the batched query's cost. LLVM
      // compilation alone can exhaust this read's physical deadline, even for
      // an empty authorized scope. Disable only JIT in this final transaction:
      // retain the exact SQL, common decision clock, locks and original limits.
      // SET LOCAL is restored by the shared COMMIT/ROLLBACK lifecycle.
      await step();await tx.query('SET LOCAL jit = off');
      await step();const q=await tx.query<{session_ok:boolean;actor_ids:string[];actor_until_ms:string|null;source_current:boolean;identity_consistent:boolean;revoke_consistent:boolean;affected_consistent:boolean;intents_unique:boolean;items:unknown}>(finalSql,[actor.epoch,actor.accountId,actor.personId,actor.exp,JSON.stringify(snapshot)]);
      const r=q.rows[0];if(q.rows.length!==1||!r)throw unavailable();if(!r.session_ok)throw unauthenticated();
      if(r.actor_ids.length===0||!r.actor_ids.includes(grant))throw forbidden();if(r.actor_ids.length!==1||!r.source_current||!r.identity_consistent||!r.revoke_consistent||!r.affected_consistent||!r.intents_unique||!lease!.isCurrent())throw unavailable();
      actorExpiry=r.actor_until_ms===null?null:Number(r.actor_until_ms);
      return staffTargetSelectionResponse.parse({items:r.items});
    });
    if(Date.now()/1000>actor.exp)throw unauthenticated();
    if(Date.now()>=expiry||!lease.isCurrent())throw unavailable();
    finalResult=result;sourceExpiry=expiry;
  }catch(e){
    if(Date.now()/1000>actor.exp)throw unauthenticated();
    if(e && typeof e==='object' && 'code' in e){
      if(e.code==='UNAUTHENTICATED')throw unauthenticated();
      if(e.code==='FORBIDDEN'||(e.code==='42501'&&'message' in e&&e.message==='STAFF_AUTHORITY_CONTROL_DENIED'))throw forbidden();
    }
    throw unavailable();
  }finally{if(lease)await releaseBefore(lease,controller,overallDeadline);}
  if(Date.now()/1000>actor.exp)throw unauthenticated();
  if(actorExpiry!==null&&Date.now()>=actorExpiry)throw forbidden();
  if(!finalResult||Date.now()>=sourceExpiry||performance.now()>=overallDeadline)throw unavailable();
  return finalResult;
}
