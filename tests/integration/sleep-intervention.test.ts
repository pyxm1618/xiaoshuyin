import { owners, registerCaregiverReviewCompleteFixture } from '../support/caregiver-review-complete-fixture.js';
import { runSafetyPrecheck } from '@xiaoshuyin/domain';
import { enterSafetyHold } from '../../apps/server/api/src/safety/enter-safety-hold.js';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { expect, it, vi } from 'vitest';
import { auth, login, createFamily } from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import { interventionSemantic, TEST_ONLY_QUALIFICATION_PROVIDER } from '../support/intervention.js';
import { publishProtectedIntervention } from '../support/protected-publication.js';
import { submitCompiledIntervention, createVerifiedInterventionLedger,
  type InterventionPublicationMapping } from '../../apps/server/api/src/services/intervention-release-verification.js';
import { runProtectedInterventionUse, withCaregiverProtectedUseTransaction } from '../../apps/server/api/src/services/intervention-professional-authority.js';
import { retireKnowledgeVersion } from '../../apps/server/api/src/services/professional-knowledge.js';

const probed: string[] = [];
const stages = ['select','propose','feasibility','confirm'];
let holdBefore: string | undefined;
const stopped = new Error('Safety rejection verified');
let operation = '';
const acquisitions: { caseId:string; operation:string }[] = [];
let mappingLeases = 0;
const verifiedLedger = createVerifiedInterventionLedger({
  async acquire(request) {
    const source = owners.cases.get(request.caseId);
    if (!source || source.familyId !== request.familyId || source.personId !== request.actor.personId) {
      return { status:'UNAVAILABLE' };
    }
    const p = source.publication;
    acquisitions.push({caseId:request.caseId,operation});
    mappingLeases++;
    return {
      status:'ACQUIRED',
      value:[{ version:p.snapshot, proof:p.proof, artifactIdentity:p.artifactIdentity, ...p.dependencies }],
      async release() { mappingLeases--; },
    };
  },
});

const fixture = registerCaregiverReviewCompleteFixture(async (command, context, publication) => {
  const stage = command.url.split('/').at(-1)!;
  const {caseId,manager,messageId} = context;
  const options = () => fixture.request({url:'/api/v1/cases/'+caseId+'/interventions', headers:auth(manager.token)});
  operation = stage;
  if (holdBefore) {
    if (stage !== holdBefore) return;
    const {kase} = await fixture.effects(context);
    expect(kase).toMatchObject({status:'OPEN',phase:'PLANNING'});
    const trustedPolicyIdentity = {policyRef:'TEST_ONLY:D6:policy',policyVersion:'1',
      ruleRef:'TEST_ONLY:D6:rule',ruleVersion:'1'};
    // Only the evaluation is synthetic. The internal Safety command commits its
    // own transaction before the family retries through the production route.
    const held = await enterSafetyHold(fixture.pool, {
      accountId:manager.accountId,personId:manager.personId,caseId,expectedCaseVersion:kase.version,
      idempotencyKey:randomUUID(),trustedPolicyIdentity,decision:runSafetyPrecheck({
        case:{caseId,status:kase.status,version:kase.version},trustedPolicyIdentity,
        approvedEvaluation:{...trustedPolicyIdentity,outcome:'HOLD_REQUIRED',riskCategoryRef:'TEST_ONLY:D6:risk',
          evidenceRefs:[{kind:'EVIDENCE',ref:messageId}]},
      }),
    });
    expect(held).toMatchObject({status:200,body:{status:'SAFETY_HOLD'}});
    const before = await fixture.effects(context);
    expect(before.kase).toMatchObject({status:'SAFETY_HOLD',version:kase.version+1});
    expect(before.interventions).toHaveLength(stage === 'select' ? 0 : 1);
    expect(before.plans).toHaveLength(['select','propose'].includes(stage) ? 0 : 1);
    const catalog = await options();
    expect(catalog.statusCode,catalog.body).toBe(200);
    expect(catalog.json()).toMatchObject({availability:'UNAVAILABLE',reasonCode:'SAFETY_HOLD_BLOCKED',options:[]});
    for (const version of [kase.version,before.kase.version]) {
      const blocked = await fixture.request({...command,headers:{...command.headers,
        'idempotency-key':randomUUID(),'if-match':'"case-v'+version+'"'}});
      expect(blocked.statusCode,blocked.body).toBe(409);
      expect(blocked.json().code).toBe('SAFETY_HOLD_BLOCKED');
      expect(await fixture.effects(context)).toEqual(before);
    }
    expect(acquisitions.filter(item => item.caseId === caseId).map(item => item.operation))
      .toEqual(stages.slice(0, stages.indexOf(stage)));
    expect(before.tasks).toHaveLength(0);
    expect(before.schedules).toHaveLength(0);
    expect(before.jobs).toHaveLength(0);
    expect(publication.activeLeases()).toBe(0);
    expect(mappingLeases).toBe(0);
    throw stopped;
  }

  if (stage === 'select') {
    operation = 'catalog';
    const catalog = await options();
    expect(catalog.statusCode,catalog.body).toBe(200);
    expect(catalog.json()).toMatchObject({availability:'AVAILABLE',options:[publication.snapshot.scope.interventionDefinitionRef]});
    expect(acquisitions.at(-1)).toEqual({caseId,operation});
    expect(mappingLeases).toBe(0);
  }
  const deny = async () => {
    const before = await fixture.effects(context);
    const blocked = await fixture.request({ ...command, headers:{ ...command.headers, 'idempotency-key':randomUUID() } });
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().code).toBe('ELIGIBILITY_UNVERIFIED');
    const after = await fixture.effects(context);
    for (const key of ['kase','plans','interventions','tasks','schedules','receipts']) {
      expect(after[key],key).toEqual(before[key]);
    }
  };
  if (command.url.endsWith('/select') || command.url.endsWith('/propose')) {
    const saved = owners.releases.splice(0);
    try {
      operation = 'unlisted-'+stage;
      const catalog = await options();
      expect(catalog.statusCode, catalog.body).toBe(200);
      expect(catalog.json()).toMatchObject({availability:'UNAVAILABLE',reasonCode:'NO_RELEASED_INTERVENTION',options:[]});
      await deny();
    } finally {
      owners.releases.push(...saved);
    }
  }
  operation = 'withdrawn-'+stage;
  await publication.revokeApproval();
  try {
    await deny();
  } finally {
    publication.restoreApproval();
  }
  operation = stage;
  probed.push(stage);
}, verifiedLedger);

it.each(stages)('blocks %s after a committed Safety hold over TCP with both old and current Case versions', async stage => {
  holdBefore = stage;
  try {
    await expect(fixture.activeFixture()).rejects.toBe(stopped);
  } finally {
    holdBefore = undefined;
  }
});

it('denies empty inclusion and withdrawn approval over TCP at each U07 step, resumes only with the isolated release', async () => {
  const active = await fixture.activeFixture();
  // The two unlisted writes also acquire the exact mapping before checking
  // the independent scene inclusion. A valid publication alone is insufficient.
  expect(acquisitions.filter(item => item.caseId === active.caseId).map(item => item.operation)).toEqual([
    'catalog','unlisted-select','withdrawn-select','select','unlisted-propose','withdrawn-propose','propose',
    'withdrawn-feasibility','feasibility','withdrawn-confirm','confirm',
  ]);
  expect(mappingLeases).toBe(0);
  expect(active.authority.publication.activeLeases()).toBe(0);
  expect(probed).toEqual(['select','propose','feasibility','confirm']);
  const effects = await fixture.effects(active);
  expect(effects.kase.phase).toBe('EXECUTION');
  expect(effects.plans).toHaveLength(1);
  expect(effects.plans[0].id).toBe(active.plan.id);
});

async function syntheticPublication() {
  const { pool, admin, api } = fixture;
  const actor = await login(api, randomUUID());
  await admin.query("INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id) VALUES($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)", [actor.accountId,actor.personId]);
  const semantic = interventionSemantic();
  const identity = { sceneId:'DIGITAL_USE', interventionCode:'TEST_D6_'+randomUUID().slice(0,8).toUpperCase(), version:1 };
  const candidate = await submitCompiledIntervention(pool, { ...identity, actor, semantic, idempotencyKey:randomUUID() },
    { ...identity, status:'COMPLETE', sources:[{ ref:'TEST_SOURCE:v1', kind:'DEFINITION', fields:semantic }] },
    TEST_ONLY_QUALIFICATION_PROVIDER);
  const deps = { pool, admin, login:(label:string) => login(api,label) };
  await expect(publishProtectedIntervention(deps, { definition:{
    definitionId:candidate.id, definitionVersion:candidate.version, contentHash:candidate.contentHash,
  }, semantic:candidate.semantic })).rejects.toThrow('INTERVENTION_DEFINITION_INVALID');
  // Only a separate synthetic retained CURRENT head can reach 017 on this baseline.
  const { rows:[current] } = await admin.query(`INSERT INTO intervention_definitions
    SELECT (jsonb_populate_record(NULL::intervention_definitions,to_jsonb(c) || jsonb_build_object(
      'id',uuidv7(),'intervention_code',c.intervention_code || '_CURRENT','definition_state','CURRENT'))).*
    FROM intervention_definitions c WHERE c.id=$1 RETURNING id,intervention_code`, [candidate.id]);
  const definition = { definitionId:current.id, definitionVersion:candidate.version, contentHash:candidate.contentHash };
  const publication = await publishProtectedIntervention(deps,
    { definition, semantic:candidate.semantic });
  const caregiver = await login(api, randomUUID());
  const family = await createFamily(api, caregiver.token, randomUUID());
  expect(family.statusCode, family.body).toBe(201);
  const kase = await createCase(api, caregiver.token, randomUUID());
  expect(kase.statusCode, kase.body).toBe(201);
  const base = publication.request(caregiver, family.json().id, kase.json().id, kase.json().version);
  const request = { ...base, actualUse:{ ...base.actualUse, stage:'ASSESSMENT' },
    definition:{ ...base.definition, interventionCode:current.intervention_code } };
  const mapping: InterventionPublicationMapping = {
    version:publication.snapshot, proof:publication.proof, artifactIdentity:publication.artifactIdentity,
    ...publication.dependencies,
  };
  const callback = vi.fn(async (tx:pg.PoolClient) => {
    expect(publication.activeLeases()).toBe(2);
    return (await tx.query('SELECT pg_current_xact_id()::text AS id')).rows[0].id;
  });
  const run = (rows = [mapping], use = callback, requested = request) => runProtectedInterventionUse({
    pool, scope:{ ...request.actor, familyId:request.familyId }, prepare:async () => requested,
    ledger:createVerifiedInterventionLedger({ async acquire() {
      return { status:'ACQUIRED', value:rows, async release() { releases++; } };
    } }), localUse:use,
  });
  let releases = 0;
  return { publication, mapping, request, callback, run, get releases() { return releases; } };
}

it('rejects the compiled candidate at 017 and uses an isolated CURRENT copy through 072, refuses non-unique and inconsistent evidence before local work', async () => {
  const f = await syntheticPublication();
  const { mapping:m, request:r, publication:p } = f;
  const bad = [
    [], [m,m], [{...m,qualification:null}], [{...m,approval:null}],
    [{...m,artifactIdentity:'wrong'}], [{...m,version:{...m.version,id:randomUUID()}}],
    [{...m,version:{...m.version,semanticVersion:'9.9.9'}}],
    [{...m,version:{...m.version,sourceSetHash:'0'.repeat(64)}}],
    [{...m,version:{...m.version,contentHash:'0'.repeat(64)}}],
    [{...m,proof:{...m.proof,reviewerPersonId:randomUUID()}}],
    [{...m,proof:{...m.proof,proofId:'OTHER'}}],
    [{...m,qualification:{async acquire() { return {status:'ACQUIRED' as const,
      value:{...p.qualification,validTo:'2001-01-01T00:00:00Z'},async release() {} }; }}}],
  ];
  for (const rows of bad) await expect(f.run(rows)).rejects.toMatchObject({code:'INTERVENTION_PROTECTED_USE_UNAVAILABLE'});
  const wrong = [
    {...r,scenePackageVersion:'v2'}, {...r,sourceRefs:['WRONG']},
    {...r,definitionSemantic:interventionSemantic({rationale:'OTHER'})},
    ...[{definitionId:randomUUID()},{definitionVersion:2},{contentHash:'0'.repeat(64)},{interventionCode:'OTHER'}]
      .map(change => ({...r,definition:{...r.definition,...change}})),
  ];
  for (const request of wrong) await expect(f.run([m],f.callback,request)).rejects.toMatchObject({code:'INTERVENTION_PROTECTED_USE_UNAVAILABLE'});
  expect(f.callback).not.toHaveBeenCalled();
  expect(p.activeLeases()).toBe(0);
  const tx = await f.run();
  expect((await fixture.admin.query('SELECT pg_xact_status($1) AS result',[tx])).rows[0].result).toBe('committed');
  expect(f.callback).toHaveBeenCalledTimes(1);
  expect(f.releases).toBeGreaterThanOrEqual(bad.length+1);
  expect(p.activeLeases()).toBe(0);
});

it('keeps both leases until rollback, then refuses the revoked guarantees and retired publication', async () => {
  const f = await syntheticPublication();
  const p = f.publication;
  let revoke: Promise<void[]> | undefined;
  let txId: string | undefined;
  await expect(f.run([f.mapping],vi.fn(async (tx:pg.PoolClient) => {
    txId = await f.callback(tx);
    revoke = Promise.all([p.revokeApproval(),p.revokeQualification()]);
    expect(p.activeLeases()).toBe(2);
    throw Error('TEST_ROLLBACK');
  }))).rejects.toThrow('TEST_ROLLBACK');
  await revoke;
  expect(p.activeLeases()).toBe(0);
  expect((await fixture.admin.query('SELECT pg_xact_status($1) AS result',[txId])).rows[0].result).toBe('aborted');
  await expect(f.run()).rejects.toMatchObject({reason:'PROTECTED_USE_QUALIFICATION_UNAVAILABLE'});
  p.restoreQualification();
  await expect(f.run()).rejects.toMatchObject({reason:'PROTECTED_USE_APPROVAL_UNAVAILABLE'});
  p.restoreApproval();
  await retireKnowledgeVersion({pool:fixture.pool,...p.reviewer,idempotencyKey:randomUUID(),
    versionId:p.versionId,expectedRevision:p.snapshot.revision});
  expect((await p.refresh()).lifecycleStatus).toBe('RETIRED');
  await expect(f.run()).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
  expect(f.callback).toHaveBeenCalledTimes(1);
});

it('checks real Staff authority under 072 even with a previously valid snapshot', async () => {
  const f = await syntheticPublication();
  const {assignmentId, accountId} = f.publication.reviewer;
  await fixture.admin.query('UPDATE staff_assignments SET revoked_at=clock_timestamp(),revoked_by_account_id=$2 WHERE id=$1',[assignmentId,accountId]);
  await expect(f.run()).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
  expect(f.callback).not.toHaveBeenCalled();
  expect(f.publication.activeLeases()).toBe(0);
});

it('pins the single D6 mapping for the original catalog transaction and releases after settlement', async () => {
  const f = await syntheticPublication();
  let released = false;
  const ledger = createVerifiedInterventionLedger({ async acquire() {
    return { status:'ACQUIRED', value:[f.mapping], async release() { released = true; } };
  } });
  const use = vi.fn();
  await withCaregiverProtectedUseTransaction(fixture.pool, f.request.actor, async (_tx, client, scope) => {
    await client.query('SELECT app.set_family_context($1,$2,$3)', [
      f.request.familyId, f.request.actor.personId, 'FAMILY_MANAGEMENT',
    ]);
    await scope.acquireSet([f.request], async set => {
      expect(set.items[0]?.status).toBe('ACQUIRED');
      expect(released).toBe(false);
      expect(f.publication.activeLeases()).toBe(2);
      const chain = 'INTERVENTION_DEFINITION:DIGITAL_USE:' + f.request.definition.interventionCode;
      const other = await fixture.admin.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS available',[chain]);
      expect(other.rows[0].available).toBe(false);
      use(await client.query('SELECT current_user'));
    });
  },ledger);
  expect(use).toHaveBeenCalledTimes(1);
  expect(released).toBe(true);
  expect(f.publication.activeLeases()).toBe(0);
});
