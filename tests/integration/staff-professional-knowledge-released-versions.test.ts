import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withProfessionalKnowledgeAdminTransaction } from '../../apps/server/api/src/db/tx.js';
import { createKnowledgeCandidate, createKnowledgeSuccessor, recordKnowledgeReview, releaseKnowledgeVersion, retireKnowledgeVersion, propagateKnowledgeDependencyImpact } from '../../apps/server/api/src/services/professional-knowledge.js';
import { getProfessionalKnowledgeVersion } from '../../packages/domain/src/professional-knowledge-repository.js';
import { hashProfessionalKnowledgeApprovalBinding, hashProfessionalKnowledgeContent, hashProfessionalKnowledgeSourceSet, type ProfessionalApprovalProof } from '../../packages/domain/src/professional-knowledge.js';
import { createAdminPool } from '../setup/db.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';

const path = '/api/v1/staff/professional-knowledge/released-versions';
const sent = 'PRIVATE-NOT-FOR-DISCLOSURE';
let pool: pg.Pool, admin: pg.Pool, app: Awaited<ReturnType<typeof buildApp>>, base: string;
let closeDatabase: (() => Promise<void>) | undefined;
async function login() {
    const r = await fetch(base + '/api/v1/auth/wechat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'ops17_' + randomUUID() }) });
    expect(r.status).toBe(200);
    const b = await r.json() as {
        sessionToken: string;
        accountId: string;
        person: {
            id: string;
        };
    };
    return { token: b.sessionToken, accountId: b.accountId, personId: b.person.id };
}
type Actor = Awaited<ReturnType<typeof login>>;

async function waitForBlocked(blocker: number) {
    for (let i = 0; i < 180; i++) {
        const r = await admin.query('select pid from pg_stat_activity where $1=ANY(pg_blocking_pids(pid))', [blocker]);
        if (r.rows.length)
            return Number(r.rows[0].pid);
        await new Promise(r => setTimeout(r, 15));
    }
    throw new Error('Expected a real database wait before proceeding');
}
async function revoke(id: string, by: string) {
    await admin.query('update staff_assignments set revoked_at=clock_timestamp(),revoked_by_account_id=$2 where id=$1', [id, by]);
}
async function rejected(code: number, t?: string, q = '') {
    const r = await get(t, q);
    expect(r.status).toBe(code);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const json = await r.json();
    expect(json).not.toHaveProperty('items');
    expect(JSON.stringify(json)).not.toContain(sent);
}
async function grant(a: Actor, cap = 'PROFESSIONAL_REVIEW', until: Date | null = null) {
    const r = await admin.query("insert into staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id,valid_from,valid_until) values($1,$2,$3,'GLOBAL',$1,clock_timestamp() - interval '2 minutes',$4) returning id", [a.accountId, a.personId, cap, until]);
    return r.rows[0].id as string;
}
const get = (token?: string, q = '') => fetch(base + path + q, { headers: token ? { authorization: 'Bearer ' + token } : {} });

let a: Actor, reviewer: Actor, ag: string, rg: string;
beforeAll(async () => {
  closeDatabase = await createGoalResponsibilityTestDatabase();
  admin = createAdminPool(); pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
  const {rows:[role]} = await pool.query('select current_user as name, rolbypassrls, rolsuper from pg_roles where rolname=current_user');
  expect(role).toEqual({name:'xiaoshuyin_app',rolbypassrls:false,rolsuper:false});
  app = await buildApp(); base = await app.listen({host:'127.0.0.1',port:0});
  a = await login(); ag = await grant(a); reviewer = await login(); rg = await grant(reviewer);
}, 120_000);
afterAll(async () => { await app?.close(); await pool?.end(); await admin?.end(); await closeDatabase?.(); },120_000);

function payload(sceneCode='DIGITAL_USE',semanticVersion='1.0.0') {
  const content = {body:sent}, sources=[{sourceRef:sent,sourceVersion:'1',sourceHash:'c'.repeat(64),locator:null,metadata:{}}];
  const scope = {product:'V1' as const,sceneCode,scenePackageVersion:'v-test',stages:['ASSESSMENT'],ageBands:['MINOR_14_17'] as const,
    applicability:['sleep-impact'],exclusions:['acute-risk'],riskLevels:['LOW'] as const,locale:'zh-CN'};
  return {content,sources,contentHash:hashProfessionalKnowledgeContent(content),sourceSetHash:hashProfessionalKnowledgeSourceSet(sources),
    semanticVersion,scope};
}
const creator = () => ({pool,accountId:a.accountId,personId:a.personId,assignmentId:ag,idempotencyKey:randomUUID()});
async function candidate(sceneCode='DIGITAL_USE'){
  return createKnowledgeCandidate({...creator(),candidate:{...payload(sceneCode),knowledgeKey:'rel-'+randomUUID()}});
}
async function publish(id:string, remainingWindowMs = 600_000) {
    const version = await withProfessionalKnowledgeAdminTransaction(pool, {accountId:reviewer.accountId,assignmentId:rg},
      tx=>getProfessionalKnowledgeVersion(tx,id));
    expect(version).not.toBeNull();
    const scope = {
      product: version!.scope.product, sceneCode: version!.scope.sceneCode,
      scenePackageVersion: version!.scope.scenePackageVersion, stages: version!.scope.stages,
      ageBands: version!.scope.ageBands, locale: version!.scope.locale,
    };
    const now = Date.now();
    const qualification = {
      status: 'RESOLVED' as const,
      qualificationRef: 'synthetic-consumption-qualification',
      reviewerIdentity: 'synthetic-consumption-reviewer',
      reviewerAccountId: reviewer.accountId,
      reviewerPersonId: reviewer.personId,
      scope,
      validFrom: new Date(now - 120_000).toISOString(),
      validTo: new Date(now + 300_000).toISOString(),
    };
    await recordKnowledgeReview({ pool, accountId: reviewer.accountId, personId: reviewer.personId,
      assignmentId: rg, versionId: version!.id, expectedRevision: version!.revision, idempotencyKey: randomUUID(),
      reviewerIdentity: qualification.reviewerIdentity, qualificationRef: qualification.qualificationRef,
      qualificationProvider: { async resolve() { return qualification; } }, outcome: 'REVIEWED' });
    const reviewed = await withProfessionalKnowledgeAdminTransaction(pool, { accountId: reviewer.accountId, assignmentId: rg },
      tx => getProfessionalKnowledgeVersion(tx, version!.id));
    expect(reviewed?.reviewState).toBe('CURRENT');
    const proof: ProfessionalApprovalProof = {
      proofId: `consumption-proof-${crypto.randomUUID()}`,
      knowledgeId: version!.knowledgeId,
      semanticVersion: version!.semanticVersion,
      contentHash: version!.contentHash,
      sourceSetHash: version!.sourceSetHash,
      semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(reviewed!),
      sourceRefs: version!.sources.map(({ sourceRef }) => sourceRef),
      scope,
      reviewerIdentity: qualification.reviewerIdentity,
      reviewerAccountId: reviewer.accountId,
      reviewerPersonId: reviewer.personId,
      staffAssignmentRef: rg,
      staffCapability: 'PROFESSIONAL_REVIEW',
      qualificationRef: qualification.qualificationRef,
      qualificationScope: qualification.scope,
      approvalStatus: 'APPROVED',
      publicationStatus: 'EFFECTIVE',
      reviewedAt: new Date(now - 60_000).toISOString(),
      effectiveFrom: new Date(now - 30_000).toISOString(),
      effectiveTo: new Date(now + remainingWindowMs).toISOString(),
    };
    const release = await releaseKnowledgeVersion({
      pool: pool,
      accountId: reviewer.accountId,
      personId: reviewer.personId,
      assignmentId: rg,
      idempotencyKey: `release-${proof.proofId}`,
      versionId: version!.id,
      expectedRevision: reviewed!.revision,
      approvalProofId: proof.proofId,
      approvalProvider: {
        async resolve() { return { status: 'RESOLVED', proof }; },
        async revalidate() { return { status: 'RESOLVED', proof }; },
      },
      qualificationProvider: { async resolve() { return qualification; } },
      sceneBindingResolver(scenePackageVersion) {
        return {
          status: 'RESOLVED',
          sceneCode: scope.sceneCode,
          scenePackageVersion,
          refs: [{
            knowledgeId: version!.knowledgeId, semanticVersion: proof.semanticVersion,
            contentHash: proof.contentHash, sourceSetHash: proof.sourceSetHash,
          }],
        };
      },
    });

    expect(release.lifecycleStatus).toBe('PUBLISHED');
    return release;
}
async function retire(versionId:string, expectedRevision:number) {
  return retireKnowledgeVersion({...creator(), versionId, expectedRevision});
}
type Item = {versionId:string; semanticVersion:string; revision:number; lifecycleStatus:string;
  reviewState:string; validityState:string; releasedAt:string; updatedAt:string};
type Page = {reviewEligibility:'NOT_ASSESSED';items:Item[];nextAfter:string|null};
async function page(q=''): Promise<Page> {
  const r=await get(a.token,q);
  expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toBe('private, no-store');expect(r.headers.get('etag')).toBeNull();
  const b=await r.json() as Page;
  expect(Object.keys(b).sort()).toEqual(['items','nextAfter','reviewEligibility']);
  expect(b.reviewEligibility).toBe('NOT_ASSESSED');
  for(const row of b.items) expect(Object.keys(row).sort()).toEqual(
    ['versionId','semanticVersion','revision','lifecycleStatus','reviewState','validityState','releasedAt','updatedAt'].sort());
  expect(JSON.stringify(b)).not.toContain(sent);
  return b;
}
async function snapshot() {
        const tables = ['professional_knowledge_versions', 'professional_knowledge_sources', 'professional_knowledge_items', 'professional_knowledge_review_evidence', 'professional_knowledge_approval_evidence', 'staff_assignments', 'business_audit_events', 'idempotency_keys'];
        return Promise.all(tables.map(async (table) => (await admin.query(`select count(*)::text as n, md5(coalesce(string_agg(md5(to_jsonb(t)::text),',' order by md5(to_jsonb(t)::text)),'')) as fingerprint from ${table} t`)).rows[0]));

}
describe.sequential('Staff previously released version metadata (isolated original commands)',()=>{
  it('requires current global authority and strict cursor; rejects writes and HEAD',async()=>{
    expect(await page()).toEqual({items:[],reviewEligibility:'NOT_ASSESSED',nextAfter:null});
    await rejected(401); const none=await login();await rejected(403,none.token);
    await grant(none,'SERVICE_CONTROL');await rejected(403,none.token);
    const family = await fetch(base+'/api/v1/families',{method:'POST',headers:{authorization:'Bearer '+none.token,
      'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({displayName:'synthetic family',creator:{ageBand:'ADULT',ageBandSource:'SELF_STATEMENT'}})});
    expect(family.status).toBe(201); await rejected(403,none.token);
    const familyId=(await family.json()).id, caseCreation=await fetch(base+'/api/v1/cases',{method:'POST',
      headers:{authorization:'Bearer '+none.token,'content-type':'application/json','idempotency-key':randomUUID()},body:'{}'});
    expect(caseCreation.status).toBe(201); const caseId=(await caseCreation.json()).id;
    const scoped=await login(), parent=await grant(scoped);
    await admin.query("insert into staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id,family_id,case_id,capability_grant_id) values($1,$2,'PROFESSIONAL_REVIEW','CASE',$1,$3,$4,$5)",[scoped.accountId,scoped.personId,familyId,caseId,parent]);
    await revoke(parent,a.accountId);await rejected(403,scoped.token);
    const disabled=await login();await grant(disabled);
    await admin.query("update accounts set status='DISABLED' where id=$1",[disabled.accountId]);await rejected(401,disabled.token);
    const stale=await login();await grant(stale);
    await admin.query('update accounts set session_epoch=session_epoch+1 where id=$1',[stale.accountId]);await rejected(401,stale.token);
    for(const q of ['?after=','?after=no','?after='+rg+'&after='+ag,'?limit=1','?actor='+a.accountId,'?scope=GLOBAL'])
      await rejected(422,a.token,q);
    for(const method of ['HEAD','POST','PUT','DELETE','PATCH']){
      const r=await fetch(base+path,{method,headers:{authorization:'Bearer '+a.token}});expect(r.status).toBe(404);
    }
  });
  it('retains real releases through successor, retirement and permission changes; never lists unissued retirement',async()=>{
    const first=await candidate(), pub=await publish(first.versionId);
    const next=await createKnowledgeSuccessor({...creator(),knowledgeId:first.knowledgeId,predecessorVersionId:first.versionId,
      expectedPredecessorRevision:pub.revision,candidate:payload('DIGITAL_USE','2.0.0')});
    const p2=await publish(next.versionId);
    const changed=await propagateKnowledgeDependencyImpact({...creator(),versionId:next.versionId,expectedRevision:p2.revision,
      impact:'SOURCE_WITHDRAWAL',exactDependent:true});
    expect(changed.changed).toBe(true);
    await retire(next.versionId,changed.revision);
    const unissued=await candidate();await retire(unissued.versionId,unissued.revision);
    const other=await candidate('OTHER_TEST_SCENE');await publish(other.versionId);
    const before=await snapshot();
    const b=await page();expect(b.items.map(x=>x.versionId).sort()).toEqual([first.versionId,next.versionId].sort());
    for(const [id,status] of [[first.versionId,'SUPERSEDED'],[next.versionId,'RETIRED']] as const){
      const {rows:[r]}=await admin.query('select released_at,updated_at,revision,review_state,validity_state from professional_knowledge_versions where id=$1',[id]);
      expect(b.items.find(x=>x.versionId===id)).toMatchObject({lifecycleStatus:status,revision:r.revision,reviewState:r.review_state,
        validityState:r.validity_state,releasedAt:r.released_at.toISOString(),updatedAt:r.updated_at.toISOString()});
    }
    expect(b.items.find(x=>x.versionId===next.versionId)).toMatchObject({lifecycleStatus:'RETIRED',reviewState:'NEEDS_REVIEW',validityState:'INVALID'});
    const also=await get(reviewer.token);expect(also.status).toBe(200);expect(await also.json()).toEqual(b);
    // The existing candidate list must still exclude these genuinely released versions.
    const candidates=await fetch(base+'/api/v1/staff/professional-knowledge/candidates',{headers:{authorization:'Bearer '+a.token}});
    expect(candidates.status).toBe(200);
    expect((await candidates.json()).items.some((r:{versionId:string})=>[first.versionId,next.versionId].includes(r.versionId))).toBe(false);
    expect(await snapshot()).toEqual(before);
  },120_000);
  it('pages UUID ties without projecting identifiers other than versionId; rejects a revoked cursor read',async()=>{
    for(let i=0;i<21;i++){const c=await candidate();await publish(c.versionId);}
    let p=await page();expect(p.items).toHaveLength(20);expect(p.nextAfter).toBe(p.items.at(-1)?.versionId);
    const ids=p.items.map(x=>x.versionId);p=await page('?after='+p.nextAfter);
    expect(p.nextAfter).toBeNull();expect(p.items.length).toBeGreaterThan(0);
    ids.push(...p.items.map(x=>x.versionId));
    expect(ids).toEqual([...new Set(ids)].sort());
    expect(await page('?after='+ids.at(-1))).toEqual({items:[],nextAfter:null,reviewEligibility:'NOT_ASSESSED'});
    const once=await login(), grantId=await grant(once);expect((await get(once.token)).status).toBe(200);
    await revoke(grantId,a.accountId);await rejected(403,once.token,'?after='+ids[0]);
  },120_000);
    it('uses real locks: revocation already holding the authority lock wins before disclosure', async () => {
        const reader = await login();
        const id = await grant(reader), block = await admin.connect();
        try {
            await block.query('begin');
            const { rows } = await block.query("select pg_backend_pid() as pid");
            await block.query('update staff_assignments set revoked_at=clock_timestamp(),revoked_by_account_id=$2 where id=$1', [id, a.accountId]);
            const pending = get(reader.token);
            await waitForBlocked(rows[0].pid);
            await block.query('commit');
            expect((await pending).status).toBe(403);
        }
        finally {
            await block.query('rollback');
            block.release();
        }
    });
    it('checks session and grant clocks again after a blocked read, and holds authority during the accepted read', async () => {
        // The table lock is a synthetic scheduling barrier only, not a change to grants or rows.
        for (const expiry of ['grant', 'session', 'neither']) {
            const reader = await login();
            const expiryMs = Date.now() + 1500;
            const id = await grant(reader, 'PROFESSIONAL_REVIEW', expiry === 'grant' ? new Date(expiryMs) : null);
            const token = expiry === 'session' ? signToken({ accountId: reader.accountId, epoch: (await admin.query('select session_epoch from accounts where id=$1', [reader.accountId])).rows[0].session_epoch, exp: expiryMs / 1000 }, process.env['SESSION_SECRET']!) : reader.token;
            const block = await admin.connect();
            try {
                await block.query('begin');
                const { rows } = await block.query('select pg_backend_pid() as pid');
                await block.query('lock table professional_knowledge_approval_evidence in access exclusive mode');
                const pending = get(token);
                const readerPid = await waitForBlocked(rows[0].pid);
                const revocation = expiry === 'neither' ? revoke(id, a.accountId) : null;
                if (revocation)
                    await waitForBlocked(readerPid);
                else
                    await new Promise(r => setTimeout(r, Math.max(0, expiryMs - Date.now() + 15)));
                await block.query('commit');
                expect((await pending).status).toBe(expiry === 'grant' ? 403 : expiry === 'session' ? 401 : 200);
                if (revocation) {
                    await revocation;
                    await rejected(403, token);
                }
            }
            finally {
                await block.query('rollback');
                block.release();
            }
        }
    });
    it('reports a real database timeout as an error, never an authorized empty page', async () => {
        // Same ordinary DB role and app: only this additional loopback test pool has a short lock timeout.
        const db = new URL(process.env['DATABASE_URL']!);
        db.searchParams.set('options', '-c lock_timeout=150ms');
        const short = await buildApp({ env: { ...process.env, DATABASE_URL: db.href } }), other = await short.listen({ host: '127.0.0.1', port: 0 });
        const blocker = await admin.connect();
        try {
            await blocker.query('begin');
            await blocker.query('lock table professional_knowledge_approval_evidence in access exclusive mode');
            const r = await fetch(other + path, { headers: { authorization: 'Bearer ' + a.token } });
            expect(r.status).toBe(500);
            expect(r.headers.get('cache-control')).toBe('private, no-store');
            const b = await r.json();
            expect(b).not.toHaveProperty('items');
            expect(JSON.stringify(b)).not.toMatch(/lock_timeout|professional_knowledge|PRIVATE-NOT-FOR-DISCLOSURE/);
        }
        finally {
            await blocker.query('rollback');
            blocker.release();
            await short.close();
        }
    });

  it('keeps the original PUBLISHED lifecycle when its real window and publisher grant lapse',async()=>{
    const c=await candidate(), version=await publish(c.versionId,8_000);
    expect(version.lifecycleStatus).toBe('PUBLISHED');
    const {rows:[m]}=await admin.query(
      `select effective_to,
        (select count(*)::int from professional_knowledge_approval_evidence where knowledge_version_id=v.id) as approvals,
        (select count(*)::int from business_audit_events where family_id is null and resource_type='PROFESSIONAL_KNOWLEDGE'
          and resource_id=v.id and event_type='PROFESSIONAL_KNOWLEDGE_RELEASED') as releases,
        (select p.id from professional_knowledge_versions p where p.id<v.id order by p.id desc limit 1) as predecessor
       from professional_knowledge_versions v where id=$1`,[c.versionId]);
    expect(m.approvals).toBe(1);expect(m.releases).toBe(1);expect(m.predecessor).toBeTruthy();
    // Observe the existing finite window in database time; do not manufacture EXPIRED or alter the stored version.
    await admin.query('select pg_sleep(greatest(0,extract(epoch from $1::timestamptz-clock_timestamp()))+0.02)',[m.effective_to]);
    await revoke(rg,a.accountId);
    const before=await snapshot(), p=await page('?after='+m.predecessor);
    expect(p.items.find(row=>row.versionId===c.versionId)?.lifecycleStatus).toBe('PUBLISHED');
    await rejected(403,reviewer.token);
    expect(await snapshot()).toEqual(before);
  },60_000);
  it('fails the complete response and cursor on status-only publication, including lookahead',async()=>{
    const c=await candidate();
    // As in the old consumption fixture, deliberately inconsistent isolated diagnostic data. This is NOT a release.
    await admin.query("update professional_knowledge_versions set lifecycle_status='PUBLISHED',released_at=clock_timestamp(),effective_from=clock_timestamp(),revision=revision+1 where id=$1",[c.versionId]);
    const {rows}=await admin.query(`select id from professional_knowledge_versions where id<$1 and released_at is not null
       and scope_metadata->>'sceneCode'='DIGITAL_USE' order by id desc limit 21`,[c.versionId]);
    expect(rows.length).toBe(21);
    const before=await snapshot();
    for(const after of [rows[20]!.id,rows[0]!.id]){
      const r=await get(a.token,'?after='+after);expect(r.status).toBe(500);
      expect(r.headers.get('cache-control')).toBe('private, no-store');const b=await r.json();
      expect(b).not.toHaveProperty('items');expect(b).not.toHaveProperty('nextAfter');
      expect(JSON.stringify(b)).not.toContain(c.versionId);
    }
    expect(await snapshot()).toEqual(before);
  });
  it('fails closed on a physically contradictory retained release time, a mismatched or nonunique audit, and unknown scope',async()=>{
    reviewer=await login();rg=await grant(reviewer);
    // These are explicitly contradictory test-only rows in the fresh isolated database; no fabricated approved release.
    // Start each proof perturbation from a real successful 017 transaction and inspect it before the diagnostic change.
    for(const kind of ['future-time','mismatch','duplicate'] as const){
      const c=await candidate();await publish(c.versionId);
      const {rows:[prior]}=await admin.query('select id from professional_knowledge_versions where id<$1 order by id desc limit 1',[c.versionId]);
      const q='?after='+prior.id;expect((await page(q)).items.find(row=>row.versionId===c.versionId)).toBeTruthy();
      if(kind==='future-time'){
        await admin.query("update professional_knowledge_versions set released_at=clock_timestamp()+interval '1 day',revision=revision+1 where id=$1",[c.versionId]);
      }else if(kind==='mismatch'){
        // This only contradicts an already genuinely committed synthetic receipt. It is not a publication.
        const r=await admin.query("update business_audit_events set metadata=jsonb_set(metadata,'{approvalProofRef}','\"diagnostic-mismatch\"') where resource_id=$1 and resource_type='PROFESSIONAL_KNOWLEDGE' and event_type='PROFESSIONAL_KNOWLEDGE_RELEASED'",[c.versionId]);
        expect(r.rowCount).toBe(1);
      }else{
        const r=await admin.query("insert into business_audit_events(family_id,actor_account_id,event_type,resource_type,resource_id,metadata) select family_id,actor_account_id,event_type,resource_type,resource_id,metadata from business_audit_events where resource_id=$1 and resource_type='PROFESSIONAL_KNOWLEDGE' and event_type='PROFESSIONAL_KNOWLEDGE_RELEASED'",[c.versionId]);
        expect(r.rowCount).toBe(1);
      }
      const before=await snapshot();
      const bad=await get(a.token,q);expect(bad.status).toBe(500);expect(bad.headers.get('cache-control')).toBe('private, no-store');
      expect(await bad.json()).not.toHaveProperty('items');expect(await snapshot()).toEqual(before);
    }
    const c=await candidate(), {rows:[prior]}=await admin.query('select id from professional_knowledge_versions where id<$1 order by id desc limit 1',[c.versionId]);
    // Old fixture's status-only shape, plus genuinely unknown scope; it must not disappear as other-scene zero.
    await admin.query("update professional_knowledge_versions set scope_metadata=scope_metadata-'sceneCode',lifecycle_status='PUBLISHED',released_at=clock_timestamp(),effective_from=clock_timestamp(),revision=revision+1 where id=$1",[c.versionId]);
    await rejected(500,a.token,'?after='+prior.id);
  });
});
