import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { createAdminPool } from '../setup/db.js';
import { interventionSemantic, TEST_ONLY_QUALIFICATION_PROVIDER } from '../support/intervention.js';
import { submitCompiledIntervention } from '../../apps/server/api/src/services/intervention-release-verification.js';

it('refuses incomplete, misbound or example-only material before writing, then creates and revises a qualified synthetic candidate', async () => {
  const admin = createAdminPool();
  const pool = new pg.Pool({connectionString:process.env['DATABASE_URL']!});
  try {
    const {rows:[actor]} = await admin.query(
      'WITH a AS (INSERT INTO accounts(wechat_openid) VALUES($1) RETURNING id) ' +
      'INSERT INTO persons(account_id,created_by_account_id) SELECT id,id FROM a RETURNING account_id AS "accountId",id AS "personId"', [randomUUID()]);
    await admin.query("INSERT INTO staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id) VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)",[actor.accountId,actor.personId]);
    const semantic = interventionSemantic();
    const input = {actor,sceneId:'DIGITAL_USE',interventionCode:'TEST_'+randomUUID().slice(0,8).toUpperCase(),
      version:1,idempotencyKey:randomUUID(),semantic};
    const material = {status:'COMPLETE' as const,sceneId:input.sceneId,interventionCode:input.interventionCode,
      version:1,sources:[{ref:'TEST_SOURCE:v1',kind:'DEFINITION' as const,fields:semantic}]};
    const submit = submitCompiledIntervention;
    const provider = TEST_ONLY_QUALIFICATION_PROVIDER;
    const contracts = 'specs/phase5-d6-real-external-authority-content/contracts';
    const actual = JSON.parse(execFileSync(process.execPath, [contracts+'/prepare-sleep-intervention.mjs',
      contracts+'/sleep-source-excerpts.json', 'Docs/reference/沉迷手机_需求文档.docx',
      'Docs/reference/手机使用合约模版.docx'], {encoding:'utf8'}));
    expect(actual.candidateGaps).toContain('age_and_development_scope');
    await expect(submit(pool,input,actual,provider)).rejects.toThrow(/INCOMPLETE/);
    const source = material.sources[0]!;
    for (const changed of [
      {...material, version:2}, {...material,sceneId:'OTHER'},
      {...material,sources:[{...source,kind:'EXAMPLE' as const}]},
      {...material,sources:[{...source,ref:'OTHER'}]},
      {...material,sources:[{...source,fields:{...semantic,extra:true}}]},
      {...material,sources:[{...source,fields:{...semantic,rationale:'OTHER'}}]},
      {...material,sources:[{...source,fields:{rationale:semantic.rationale}}]},
    ]) await expect(submit(pool,input,changed,provider)).rejects.toThrow(/MISMATCH/);
    await expect(submit(pool,input,material)).rejects.toThrow();
    const rows = async () => (await admin.query('SELECT definition_state,rationale FROM intervention_definitions WHERE created_by_person_id=$1 ORDER BY version',[actor.personId])).rows;
    expect(await rows()).toEqual([]);
    const first = await submit(pool,input,material,provider);
    expect(first.state).toBe('CANDIDATE');
    expect((await submit(pool,input,material,provider)).id).toEqual(first.id);
    const revised = interventionSemantic({rationale:'TEST_REVISION'});
    const predecessor = {id:first.id,version:1,contentHash:first.contentHash,expectedRevision:first.revision};
    const change = {...input,predecessor,version:2,idempotencyKey:randomUUID(),semantic:revised};
    const next = {...material,version:2,sources:[{...source,fields:revised}]};
    await expect(submit(pool,{...change,interventionCode:'WRONG'},{...next,interventionCode:'WRONG'},provider)).rejects.toThrow(/MISMATCH/);
    const second = await submit(pool,change,next,provider);
    expect(second.supersedesId).toBe(first.id);
    expect(await rows()).toEqual([{definition_state:'SUPERSEDED',rationale:semantic.rationale},{definition_state:'CANDIDATE',rationale:'TEST_REVISION'}]);
  } finally {
    await Promise.all([admin.end(),pool.end()]);
  }
});
