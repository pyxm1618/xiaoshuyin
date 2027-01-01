/** One real pre-126 Goal → current Selection compatibility test.
 * No production code is copied into source control, no network fetch, and no
 * Goal, origin, clock, role, Case stage or migration ledger is rewritten.
 */
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {constants, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {expect} from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const original = 'd83a6dce06918334ca1ad3ef7f89fe4a6790a9bf'; // exact #526
const testFile = 'tests/integration/digital-use-canonical-no-model.test.ts';
const newMigration = '126_common_core_goal_observable_life_change.sql';
type History = {caseId:string;familyId:string;targetPersonId:string;managerId:string;code:string};
type Basis = {admin:pg.Pool;pool:pg.Pool;env:NodeJS.ProcessEnv;cases:History[]};

export async function withPre126ChildGoal<T>(check:(basis:Basis)=>Promise<T>) {
  const scratch = mkdtempSync(join(tmpdir(),'xsy-m1-old-goal-'));
  const database = 'xsy_goal_upgrade_'+randomUUID().replaceAll('-','');
  const env = {...process.env};
  const maintenance = new pg.Client({connectionString:env.TEST_ADMIN_DATABASE_URL});
  for(const k of ['DATABASE_URL','MIGRATION_DATABASE_URL','TEST_ADMIN_DATABASE_URL']){
    const u = new URL(env[k]!); u.pathname='/'+database; env[k]=u.toString();
  }
  const run = (cwd:string,cmd:string,args:string[],e=env) =>
    execFileSync(cmd,args,{cwd,env:e,stdio:['ignore','pipe','pipe'],timeout:90_000,maxBuffer:6*1024*1024}).toString();
  const admin = new pg.Pool({connectionString:env.TEST_ADMIN_DATABASE_URL});
  const pool = new pg.Pool({connectionString:env.DATABASE_URL});
  let created=false;
  try {
    await maintenance.connect();
    await maintenance.query(`CREATE DATABASE "${database}" OWNER xiaoshuyin_migrator`);
    created=true;
    await maintenance.query(`ALTER DATABASE "${database}" SET jit TO off`);
    const tar = join(scratch,'old.tar');
    run(root,'git',['archive','--format=tar','--output='+tar,original,'apps','packages','tests','scripts','db','specs','Docs','vitest.config.ts','package.json','bun.lock','tsconfig.base.json']);
    run(scratch,'tar',['-xf',tar]);
    // Reuse the locked third-party install, preserving relative workspace
    // links so the old service cannot accidentally execute today's domain.
    expect(readFileSync(join(scratch,'bun.lock'))).toEqual(readFileSync(join(root,'bun.lock')));
    const workspaces = ['.', ...['apps/server','packages'].flatMap(dir=>readdirSync(join(scratch,dir)).map(d=>join(dir,d)))];
    for(const workspace of workspaces) {
      const nm=join(root,workspace,'node_modules');
      if(existsSync(nm)) cpSync(nm,join(scratch,workspace,'node_modules'),{recursive:true,verbatimSymlinks:true,mode:constants.COPYFILE_FICLONE,
        filter:p=>!['.vite','.vite-temp','.cache'].includes(basename(p))});
    }
    run(scratch,process.execPath,['scripts/db-migrate.mjs'],{...env,MIGRATIONS_DIR:join(scratch,'db/migrations')});
    for(const [file,key] of [['professional-knowledge','PROFESSIONAL_KNOWLEDGE'],['caregiver-draft','CAREGIVER_DRAFT']] as const)
      run(scratch,process.execPath,[`db/operations/provision-${file}-commit-key.mjs`,'install'],
        {...env,[key+'_COMMIT_PROVISIONING_DATABASE_URL']:env.TEST_ADMIN_DATABASE_URL});
    const ledger = async () => (await admin.query('SELECT filename,content_checksum FROM schema_migrations ORDER BY filename')).rows;
    const beforeLedger=await ledger();
    expect(beforeLedger.at(-1)?.filename).toBe('125_common_core_goal_explicit_clarification.sql');

    // Add a driver to a temporary copy of the original suite. Its helpers,
    // API/domain packages and original 125 confirmation gate are unmodified.
    const template=readFileSync(join(scratch,testFile),'utf8');
    const end=template.lastIndexOf('\n});');
    expect(template.slice(end).trim()).toBe('});');
    const seedCode=randomUUID();
    const receipt=join(scratch,'case-ids.json');
    const driver=`
  it('records both historical 125 Goal receipts for isolated upgrade',async()=>{
    const cases=[];
    for(const kind of ['CHILD_SELF_STATEMENT',null] as const){
      const code=process.env.XSY_125_CODE+(kind?'_child':'_control');
      const f=await prepareCatalogCase('125-goal-upgrade',kind?undefined:'I am willing to change my own evening response.',code,kind);
      cases.push({caseId:f.caseId,familyId:f.familyId,targetPersonId:f.targetPersonId,managerId:f.manager.personId,code});
    }
    (await import('node:fs')).writeFileSync(process.env.XSY_125_HANDOFF!,JSON.stringify(cases),{mode:0o600});
  });\n`;
    const isolatedTest='tests/integration/isolated-125-setup.test.ts';
    writeFileSync(join(scratch,isolatedTest),template.slice(0,end)+driver+template.slice(end));
    run(scratch,process.execPath,['node_modules/vitest/vitest.mjs','run','--maxWorkers=1','--no-file-parallelism',isolatedTest,
      '-t','records both historical 125 Goal receipts for isolated upgrade'],{...env,XSY_125_CODE:seedCode,XSY_125_HANDOFF:receipt});
    const cases=JSON.parse(readFileSync(receipt,'utf8')) as History[];
    expect(cases).toHaveLength(2);
    const evidence=async()=> (await admin.query(`SELECT g.id,g.case_id,g.goal_id,g.version,g.confirmation_state,g.confirmed_by_person_id,g.clarification,
      g.baseline_refs,c.phase,c.version AS case_version,a.id AS source_id,a.subject_person_id,a.source_person_id,a.source_kind
      FROM goals g JOIN cases c ON c.id=g.case_id LEFT JOIN assertions a ON a.case_id=g.case_id
        AND g.baseline_refs @> jsonb_build_array(jsonb_build_object('type','ASSERTION','id',a.id))
      WHERE g.case_id=ANY($1::uuid[]) ORDER BY g.case_id,a.id`,[cases.map(x=>x.caseId)])).rows;
    const historical=await evidence();
    for(const c of cases) expect(historical).toContainEqual(expect.objectContaining({case_id:c.caseId,phase:'PLANNING',version:1,
      clarification:expect.objectContaining({statementVersion:'PERSONAL_GOAL_V2'}),confirmation_state:'CONFIRMED',confirmed_by_person_id:c.managerId}));
    expect(historical).toContainEqual(expect.objectContaining({case_id:cases[0]!.caseId,source_id:expect.any(String),
      source_kind:'SELF_STATEMENT',subject_person_id:cases[0]!.targetPersonId,source_person_id:cases[0]!.targetPersonId}));
    // Apply the real current migration and compare both actual histories.
    cpSync(join(root,'db/migrations',newMigration), join(scratch,'db/migrations',newMigration), { errorOnExist:true, force:false });
    run(root,process.execPath,['scripts/db-migrate.mjs'],{...env,MIGRATIONS_DIR:join(scratch,'db/migrations')});
    const afterLedger=await ledger();
    expect(afterLedger.filter(row=>row.filename!==newMigration)).toEqual(beforeLedger);
    expect(afterLedger.filter(row=>row.filename===newMigration)).toHaveLength(1);
    expect(await evidence()).toEqual(historical);
    expect((await admin.query('SELECT count(*)::int AS n FROM app.goal_observation_selections')).rows).toEqual([{n:0}]);
    // The old suite closes its test policies at teardown. Re-establish current
    // test policy before BOTH selection requests, not just the negative one.
    const migrator = new pg.Client({connectionString:env.MIGRATION_DATABASE_URL});
    await migrator.connect();
    try {
      for(const feature of ['DIGITAL_USE_ASSESSMENT_RUNTIME','DIGITAL_USE_FAMILY_ALLIANCE_RUNTIME'])
        await migrator.query(`SELECT app.publish_compliance_feature_policy($1,'v1',NULL,1,'NOT_APPLICABLE','BASELINE','BASELINE','BASELINE','BASELINE',
          'TEST_ONLY historical Goal upgrade','test://m1/125/selection',now()-interval '1 minute','fixture:125-upgrade')`,[feature]);
    } finally { await migrator.end(); }
    return await check({admin,pool,env,cases});
  } finally {
    await Promise.all([pool.end(),admin.end()]);
    try { if(created) await maintenance.query(`DROP DATABASE "${database}"`); }
    finally { await maintenance.end(); rmSync(scratch,{force:true,recursive:true}); }
  }
}
