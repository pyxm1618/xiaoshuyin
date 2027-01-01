/** Versioned migration proof: actual 121 -> 124 -> 125 -> 126, including
 * ordinary role V2 SAVE and formal SQL CONFIRM committed under 125 before
 * 126 exists. No historic confirmation is inserted directly by a test admin. */
import {randomUUID,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readdirSync,copyFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {expect,it} from 'vitest';
import {insertGoalVersion,insertGoalAudit,bumpCaseVersionWithoutPhaseChange,confirmGoalTransition,hashPayload,normalizedGoalContract,type GoalContractInput} from '@xiaoshuyin/domain';
import {withRlsTransaction} from '../../apps/server/api/src/db/tx.js';
import {runIdempotentCommandInTransaction} from '../../apps/server/api/src/idempotency.js';
import {saveGoal,confirmGoal,getCurrentGoalView} from '../../apps/server/api/src/services/goals.js';
import {signToken} from '../../apps/server/api/src/auth/session-token.js';
import {withGoalFixtureObservation,goalFixtureRaw} from '../support/goal-v3-observation-fixture.js';

const root=new URL('../..',import.meta.url).pathname;
const migDir=join(root,'db','migrations');
const at=(base:string,db:string)=>{const u=new URL(base);u.pathname='/'+db;return u.toString();};
const names=readdirSync(migDir).filter(f=>f.endsWith('.sql')).sort();
const filename126='126_common_core_goal_observable_life_change.sql';
const secret=randomBytes(32).toString('hex');

it('keeps actual V2 history, source and old command receipt intact across forward 126; old draft needs a new actual adoption', async()=>{
 const baseAdmin=process.env.TEST_ADMIN_DATABASE_URL!,baseApp=process.env.DATABASE_URL!,baseMigrator=process.env.MIGRATION_DATABASE_URL!;
 const db='xsy_m1_goal_history_'+randomUUID().replaceAll('-','');
 const adminServer=new pg.Client({connectionString:at(baseAdmin,'postgres')});await adminServer.connect();
 const dir=mkdtempSync(join(tmpdir(),'xsy-m1-goal-history-'));
 let admin:pg.Pool|undefined;let pool:pg.Pool|undefined;
 try{
  await adminServer.query('CREATE DATABASE "'+db+'" OWNER xiaoshuyin_migrator');
  admin=new pg.Pool({connectionString:at(baseAdmin,db)});pool=new pg.Pool({connectionString:at(baseApp,db)});
  const install=(files:string[])=>{for(const f of files)copyFileSync(join(migDir,f),join(dir,f));
    return execFileSync(process.execPath,['scripts/db-migrate.mjs'],{cwd:root,encoding:'utf8',env:{...process.env,MIGRATION_DATABASE_URL:at(baseMigrator,db),MIGRATIONS_DIR:dir}});};
  const ledger=async()=> (await admin!.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
  const pre121=names.filter(n=>n.slice(0,3)<='121');
  expect(install(pre121)).toContain('Migration complete: '+pre121.length+' new');
  const oldLedger=await ledger();
  expect(install(names.filter(n=>n.startsWith('124_')))).toContain('Migration complete: 1 new, '+oldLedger.length+' previously applied.');
  const ledger124=await ledger();expect(ledger124.slice(0,oldLedger.length)).toEqual(oldLedger);
  expect(install(names.filter(n=>n.startsWith('125_')))).toContain('Migration complete: 1 new, '+ledger124.length+' previously applied.');
  const ledger125=await ledger();expect(ledger125.slice(0,ledger124.length)).toEqual(ledger124);
  expect((await admin.query("SELECT to_regclass('app.goal_observation_selections') AS absent")).rows[0].absent).toBeNull();

  async function oldFamily(label:string,confirm:boolean){
    const accountId=(await admin!.query("INSERT INTO accounts(wechat_openid) VALUES($1) RETURNING id",['m1-old-'+label+randomUUID()])).rows[0].id as string;
    const personId=(await admin!.query('INSERT INTO persons(account_id,created_by_account_id) VALUES($1,$1) RETURNING id',[accountId])).rows[0].id as string;
    const familyId=(await admin!.query('INSERT INTO families(display_name,created_by_person_id) VALUES($1,$2) RETURNING id',[label,personId])).rows[0].id as string;
    await admin!.query('INSERT INTO family_members(family_id,person_id) VALUES($1,$2)',[familyId,personId]);
    await admin!.query("INSERT INTO person_compliance_profiles(person_id,age_band,minor_mode,verified_source) VALUES($1,'ADULT',false,'SELF_STATEMENT')",[personId]);
    const caseId=(await admin!.query("INSERT INTO cases(family_id,created_by_person_id,status,phase,is_primary,version) VALUES($1,$2,'OPEN','GOALS',true,7) RETURNING id",[familyId,personId])).rows[0].id as string;
    const evidenceId=(await admin!.query(`INSERT INTO assertions(family_id,case_id,subject_person_id,source_kind,source_person_id,occurred_time_state,confirmation_status,kind,content)
      VALUES($1,$2,$3,'SELF_STATEMENT',$3,'UNKNOWN','SOURCE_CONFIRMED','STATEMENT','历史实际本人生活资料') RETURNING id`,[familyId,caseId,personId])).rows[0].id as string;
    const e={type:'ASSERTION' as const,id:evidenceId};
    const initialDep={type:'EVIDENCE' as const,evidence:e};
    const f=(await admin!.query(`INSERT INTO problem_formulations(family_id,case_id,version,status,review_state,primary_problem,key_factors,evidence_refs,unknowns,conflicts,scene_fit,alternative_explanations,reassessment_conditions,exit_conditions,user_response,confirmed_by_person_id,confirmed_at,dependency_refs,supersedes_version)
      VALUES($1,$2,1,'CONFIRMED','CURRENT',jsonb_build_object('text','本人基线','evidenceRefs',$3::jsonb),'[]',$3::jsonb,'[]','[]','digital-use','[]','[]','[]',
      jsonb_build_object('kind','CONFIRM','actorPersonId',$4::uuid::text,'respondedAt',now()::text),$4,now(),$5::jsonb,NULL) RETURNING id`,
      [familyId,caseId,JSON.stringify([e]),personId,JSON.stringify([initialDep])])).rows[0].id as string;
    await admin!.query(`INSERT INTO scene_node_states(family_id,case_id,scene_package_version,node_code,source_node_code,status,completed_at)
      VALUES($1,$2,'v1','A1001','A1001','COMPLETED',now()),($1,$2,'v1','A2010','A2007','COMPLETED',now())`,[familyId,caseId]);
    const actor={accountId,personId}, scope={...actor,familyId,purpose:'FAMILY_MANAGEMENT' as const};
    const record=await withRlsTransaction(pool!,scope,tx=>tx.query('SELECT * FROM app.record_first_goal_baseline($1,7,$2,1,$3)',[caseId,f,goalFixtureRaw]));
    expect(record.rowCount).toBe(1);
    const receipt={id:record.rows[0].id as string,recordedAt:(record.rows[0].recorded_at as Date).toISOString()};
    const source={type:'DIALOGUE_MESSAGE' as const,id:receipt.id};
    const protectiveConditions=['保障睡眠','保持必要联系','发生争执先暂停'];
    const contract:GoalContractInput={
      problemFormulationId:f,problemFormulationVersion:1,baselineRefs:[e,source],dependencyRefs:[initialDep,{type:'EVIDENCE',evidence:source}],
      targetDescription:'本人希望减少睡前争执',observationMethod:'本人记录实际争执次数',observationWindow:'七天',parentActions:['本人先商量睡前安排'],reviewPoint:'周日复盘',
      protectiveConditions,participantResponsibilities:[],
      clarification:{statementVersion:'PERSONAL_GOAL_V2',intent:'OBSERVABLE_CHANGE',observableChange:'本人希望减少睡前争执',reduction:'NO',
        protections:Object.fromEntries(['sleep','necessaryLearningOrContact','familyConflict'].map((k,i)=>[k,{kind:'PROVIDED',index:i,condition:protectiveConditions[i],caregiverAction:'本人依约保护',observation:'本人核对实际情况'}]))},
    };
    const saveKey='historic-m1-save-'+randomUUID(),confirmKey='historic-m1-confirm-'+randomUUID();
    const oldSave=await withRlsTransaction(pool!,scope,tx=>runIdempotentCommandInTransaction(tx,{...scope,commandType:'GOAL_SAVE',idempotencyKey:saveKey,
      requestHash:hashPayload({familyId,caseId,expectedCaseVersion:7,operation:'SAVE',contract:normalizedGoalContract(contract)})},async()=>{
      const g=await insertGoalVersion(tx,{goalId:null,familyId,caseId,version:1,supersedesVersion:null,savedByPersonId:personId,contract});
      const c=await bumpCaseVersionWithoutPhaseChange(tx,{caseId,expectedVersion:7});
      await insertGoalAudit(tx,{familyId,actorAccountId:accountId,eventType:'GOAL_SAVED',goalId:g.goal_id,metadata:{goalVersion:1,caseId,caseVersion:c.version,problemFormulationId:f,problemFormulationVersion:1}});
      return {status:201,body:{operation:'SAVE',goalId:g.goal_id,goalVersion:1,caseVersion:c.version,phase:'GOALS',confirmationState:'UNCONFIRMED'}};
    }));
    expect(oldSave.status).toBe(201);
    const saved=oldSave.body as {goalId:string;goalVersion:number;caseVersion:number};
    let historicalConfirm:unknown=null;
    if(confirm){
      const oldConfirm=await withRlsTransaction(pool!,scope,tx=>runIdempotentCommandInTransaction(tx,{...scope,commandType:'GOAL_CONFIRM',idempotencyKey:confirmKey,
        requestHash:hashPayload({familyId,caseId,expectedCaseVersion:saved.caseVersion,operation:'CONFIRM',goalId:saved.goalId,goalVersion:1})},async()=>{
        const result=await confirmGoalTransition(tx,{caseId,expectedCaseVersion:saved.caseVersion,goalId:saved.goalId,goalVersion:1,actorPersonId:personId,fromPhase:'GOALS',toPhase:'PLANNING'});
        return {status:200,body:{operation:'CONFIRM',goalId:saved.goalId,goalVersion:1,caseVersion:result.caseVersion,phase:'PLANNING',confirmationState:'CONFIRMED',
          confirmedBy:result.goal.confirmed_by_person_id,confirmedAt:result.goal.confirmed_at?.toISOString()??null}};
      }));
      expect(oldConfirm.status).toBe(200);historicalConfirm=oldConfirm.body;
    }
    const epoch=(await admin!.query('SELECT session_epoch FROM accounts WHERE id=$1',[accountId])).rows[0].session_epoch;
    const session={secret,authorization:'Bearer '+signToken({accountId,epoch:Number(epoch),exp:Math.floor(Date.now()/1000)+120},secret)};
    return {actor,scope,session,familyId,caseId,f,receipt,contract,saveKey,confirmKey,saved,oldSave:oldSave.body,historicalConfirm};
  }

  const history=await oldFamily('历史已确认',true),draft=await oldFamily('历史草稿',false);
  const ids=[history.caseId,draft.caseId], accounts=[history.actor.accountId,draft.actor.accountId], families=[history.familyId,draft.familyId];
  const snapshot=async()=>({
    goals:(await admin!.query('SELECT to_jsonb(g) AS row FROM goals g WHERE case_id=ANY($1::uuid[]) ORDER BY id',[ids])).rows,
    cases:(await admin!.query('SELECT to_jsonb(c) AS row FROM cases c WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows,
    messages:(await admin!.query('SELECT to_jsonb(m) AS row FROM dialogue_messages m WHERE case_id=ANY($1::uuid[]) ORDER BY id',[ids])).rows,
    markers:(await admin!.query('SELECT to_jsonb(i) AS row FROM app.goal_baseline_message_intents i WHERE case_id=ANY($1::uuid[]) ORDER BY intent_id',[ids])).rows,
    commands:(await admin!.query('SELECT to_jsonb(i) AS row FROM idempotency_keys i WHERE actor_account_id=ANY($1::uuid[]) ORDER BY id',[accounts])).rows,
    audits:(await admin!.query('SELECT to_jsonb(a) AS row FROM business_audit_events a WHERE family_id=ANY($1::uuid[]) ORDER BY id',[families])).rows,
    events:(await admin!.query('SELECT to_jsonb(e) AS row FROM case_events e WHERE case_id=ANY($1::uuid[]) ORDER BY id',[ids])).rows,
  });
  const before=await snapshot();
  expect(install([filename126])).toContain('Migration complete: 1 new, '+ledger125.length+' previously applied.');
  const ledger126=await ledger();expect(ledger126.slice(0,ledger125.length)).toEqual(ledger125);
  expect(await snapshot()).toEqual(before);
  expect(install([])).toContain('Migration complete: 0 new, '+ledger126.length+' previously applied.');
  expect(await snapshot()).toEqual(before);
  const replaySave=await saveGoal(pool!,{actor:history.actor,familyId:history.familyId,caseId:history.caseId,expectedCaseVersion:7,idempotencyKey:history.saveKey,contract:history.contract});
  expect(replaySave.body).toEqual(history.oldSave);
  const replayConfirm=await confirmGoal(pool!,{actor:history.actor,familyId:history.familyId,caseId:history.caseId,expectedCaseVersion:history.saved.caseVersion,goalId:history.saved.goalId,goalVersion:1,idempotencyKey:history.confirmKey,markedSourceSession:history.session});
  expect(replayConfirm.body).toEqual(history.historicalConfirm);
  expect(await snapshot()).toEqual(before);

  const view=await getCurrentGoalView({pool:pool!,actor:draft.actor,caseId:draft.caseId,authorizationHeader:draft.session.authorization,sessionSecret:secret,
    ownOriginalFor:{goalId:draft.saved.goalId,goalVersion:1}});
  expect(view.confirm.decision).toBe('BLOCKED');
  expect(view.ownOriginalBaseline).toMatchObject({state:'AVAILABLE',content:goalFixtureRaw,messageId:draft.receipt.id});
  await expect(withRlsTransaction(pool!,draft.scope,tx=>tx.query('SELECT app.confirm_goal_transition($1,$2,$3,1,$4)',[draft.caseId,draft.saved.caseVersion,draft.saved.goalId,draft.actor.personId])))
    .rejects.toMatchObject({code:'23514',message:'GOAL_CONFIRM_TRANSITION_CONTRACT_INVALID'});
  expect(await snapshot()).toEqual(before);
  const v3=withGoalFixtureObservation(draft.contract,draft.receipt);
  // This original DB scope has no bound target context; only the parent's own
  // recorded event can be adopted, not an invented child's identity.
  v3.clarification.realityChange!.definition!.who='SELF';
  const next=await saveGoal(pool!,{actor:draft.actor,familyId:draft.familyId,caseId:draft.caseId,expectedCaseVersion:draft.saved.caseVersion,idempotencyKey:'m1-upgrade-adoption-'+randomUUID(),
    markedSourceSession:draft.session,contract:v3});
  expect(next.status).toBe(201);
  const newRow=next.body as {goalId:string;goalVersion:number;caseVersion:number};expect(newRow.goalVersion).toBe(2);
  // The historical DB fixture provides the exact original A2010 DB gate,
  // not a synthetic service-side timeline. Exercise the same final ordinary
  // PostgreSQL writer here; the independent real-HTTP fixture covers actual
  // A2003/A2004/A2005/A2007/A2010 end-to-end and is not substituted by this row.
  const adopted=await withRlsTransaction(pool!,draft.scope,tx=>confirmGoalTransition(tx,{caseId:draft.caseId,expectedCaseVersion:newRow.caseVersion,
     goalId:newRow.goalId,goalVersion:2,actorPersonId:draft.actor.personId,fromPhase:'GOALS',toPhase:'PLANNING'}));
  expect(adopted.goal.confirmation_state).toBe('CONFIRMED');
  expect((await admin.query('SELECT phase FROM cases WHERE id=$1',[draft.caseId])).rows[0].phase).toBe('PLANNING');
  const oldSnapshot=(await admin.query('SELECT to_jsonb(g) AS row FROM goals g WHERE goal_id=$1 AND version=1',[draft.saved.goalId])).rows[0].row;
  const oldBefore=before.goals.find(x=>x.row.goal_id===draft.saved.goalId)!.row;
  expect({...oldSnapshot,lifecycle_status:oldBefore.lifecycle_status,updated_at:oldBefore.updated_at}).toEqual(oldBefore);
 }finally{
  await pool?.end();await admin?.end();
  await adminServer.query('DROP DATABASE IF EXISTS "'+db+'"');await adminServer.end();
  rmSync(dir,{recursive:true,force:true});
 }
},120000);
