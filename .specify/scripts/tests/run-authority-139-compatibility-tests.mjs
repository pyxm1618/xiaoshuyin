#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TARGETS, digest, evaluate, checkContracts } from '../authority-139-compatibility.mjs';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const validator = path.join(source, '.specify/scripts/validate-change-governance.mjs');
const fixtureBaseline = '474839a08fec7f9be7d487a2d1943459ba6bf238';
const helperPath = '.specify/scripts/authority-139-compatibility.mjs';
const policyPath = '.specify/authority-139-compatibility.json';
const registryPath = '.specify/authority-unit-registry.json';
const wrapperPath = 'tests/domain/authority-139-contracts.test.ts';
const docPath = 'Docs/V1技术设计.md';
const manifestPath = '.specify/authority-impacts/auth139-fixture.json';
const evidencePath = 'tests/evidence/authority-139-compatibility.json';
const contractPaths = ['tests/authority-contracts/139-case-read.json', 'tests/authority-contracts/139-goal-read.json'];
const results = [];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xsy-auth139-rule-'));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd();
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const write = (p,v) => { fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true}); fs.writeFileSync(path.join(root,p),typeof v==='string'?v:JSON.stringify(v,null,2)+'\n'); };
const parse = p => JSON.parse(read(p));
const save = message => { git('add','-A'); git('commit','--allow-empty','-qm',message); return git('rev-parse','HEAD'); };
const blob = value => { const data=Buffer.from(value); return crypto.createHash('sha1').update(Buffer.from('blob '+data.length+'\0')).update(data).digest('hex'); };
function selected(text, heading, shallow=false) {
  const lines=text.split('\n'), start=lines.indexOf(heading); if(start<0)throw new Error('fixture selector absent');
  let end=lines.length; const level=heading.match(/^#+/)[0].length;
  for(let i=start+1;i<lines.length;i++){const match=lines[i].match(/^(#{1,6}) /);if(match&&(shallow||match[1].length<=level)){end=i;break;}}
  return lines.slice(start,end).join('\n');
}
function appendRequirement(text, line) {
  const start=text.indexOf('## Requirements\n'); const next=text.indexOf('\n## ',start+5);
  if(start<0||next<0)throw new Error('fixture requirements missing');
  return text.slice(0,next)+'\n'+line+'\n'+text.slice(next);
}
function run(base, expected, marker='') {
  const r=spawnSync(process.execPath,[validator,'--base',base,'--head','HEAD'],{cwd:root,encoding:'utf8'});
  const out=r.stdout+r.stderr;
  if(r.status!==expected||(marker&&!out.includes(marker)))throw new Error('expected '+expected+' / '+marker+'\n'+out);
  return out;
}
function test(name, fn) {
  try{fn();results.push({name,pass:true});console.log('PASS AUTH139 '+name);}
  catch(error){results.push({name,pass:false,error:error.message});console.error('FAIL AUTH139 '+name+'\n'+error.message);}
}
try {
  git('init','-q');git('config','user.email','auth139-fixture@example.invalid');git('config','user.name','Isolated governance fixture');
  const common=execFileSync('git',['rev-parse','--git-common-dir'],{cwd:source,encoding:'utf8'}).trim();
  const objects=path.resolve(source,common,'objects');
  fs.writeFileSync(path.join(root,'.git/objects/info/alternates'),objects+'\n');
  // Seed the synthetic transition from the audited tree before AUTH139 was consumed.
  git('read-tree',fixtureBaseline);git('checkout-index','-a');git('update-ref','HEAD',fixtureBaseline);
  // Copy only engineering files under test; never alter Source repository refs/files.
  for(const p of [helperPath,'.specify/scripts/validate-change-governance.mjs',wrapperPath])write(p,fs.readFileSync(path.join(source,p),'utf8'));
  const registry=parse(registryPath), unit=registry.documents.flatMap(d=>d.units).find(u=>u.id==='AUTH-V1T-139');
  // The missing-topology fixture must stay unregistered after the real unit is registered.
  unit.lifecycle='FUTURE_UNIMPLEMENTED';
  unit.downstreamBindings=[];
  unit.futureReason='Fixture intentionally omits the real topology.';
  write(registryPath,registry);
  const toolingBase=save('fixture: dormant tooling only; not an approved transition');
  test('actual baseline contracts run with Node only',()=>{if(checkContracts(root).length!==2)throw new Error('missing checks');});
  test('current checkout contracts run with Node only',()=>{if(checkContracts(source).length!==2)throw new Error('missing checks');});
  test('empty grants remain dormant without topology',()=>{try{evaluate(root,{base:toolingBase,head:toolingBase,impact:{}});}catch(error){if(error.message.includes('no separately reviewed'))return;throw error;}throw new Error('empty registry activated');});
  unit.lifecycle='IMPLEMENTED';delete unit.futureReason;
  for(const [feature,id,heading] of TARGETS){let binding=unit.downstreamBindings.find(b=>b.feature===feature);if(!binding){binding={feature,specPath:'specs/'+feature,requirements:[]};unit.downstreamBindings.push(binding);}const req={id,selector:{kind:'MARKDOWN_SECTION',heading},requiredArtifacts:['packages/generated/openapi.json']};if(id==='Requirements'&&['002-case-core','common-core-goal-confirmgoal-runtime'].includes(feature))req.authorityOnlyCompatibilityArtifacts=[contractPaths[feature==='002-case-core'?0:1]];binding.requirements.push(req);}
  write(registryPath,registry);const topologyBase=save('fixture only: full registered topology');
  const oldDoc=read(docPath), newDoc=oldDoc.replace('GET  /api/v1/cases/:id\nPOST /api/v1/cases/:id/messages','GET  /api/v1/cases/:id\nGET  /api/v1/cases/:id/return-summary\nPOST /api/v1/cases/:id/messages').replace('POST /api/v1/cases/:id/goals\nGET  /api/v1/cases/:id/interventions','POST /api/v1/cases/:id/goals\nGET  /api/v1/cases/:id/goals/current\nGET  /api/v1/cases/:id/interventions').replace('### 28.4 Plan / Execution / Review','两项投影首批仅服务当前已获目标Case管理权的账号；Case读取权限不自动授予各来源的内容、用途或披露许可；投影不写业务状态；后续所有写命令仍由原业务owner独立重验。默认请求保持既有七字段Case基本信息合同；显式请求获准的回访视图使用独立 GET /api/v1/cases/:id/return-summary。分别针对当前基础的SAVE尝试和精确已保存版本CONFIRM的服务端当前判定；SAVE尝试不证明尚未提交的正文有效。\n\n### 28.4 Plan / Execution / Review');
  const specs=['specs/002-case-core/spec.md','specs/common-core-goal-confirmgoal-runtime/spec.md'];
  const newSpecs=[appendRequirement(read(specs[0]),'FR-R2-01 — 仅已获准管理者可调用 `GET /api/v1/cases/:id/return-summary`，采用独立 operationId `getCaseReturnSummary`，checks source disclosure.\nFR-R2-06 — The default seven-field view stays unchanged; no read writes.'),appendRequirement(read(specs[1]),'- **GRR-001** Read the current exact Goal/version only with source disclosure.\n- **GRR-009** SAVE attempt and exact CONFIRM remain independently guarded; no runtime or release claim.')];
  const docDigest=digest(selected(newDoc,'### 28.3 Case / Scene / Problem Formulation',true));
  const newContracts=contractPaths.map((p,i)=>JSON.stringify({...parse(p),phase:'AUTHORITY_ONLY',...(i===0?{readEndpoint:'GET /api/v1/cases/:id/return-summary',readOperationId:'getCaseReturnSummary'}:{}),authorityUnitSha256:docDigest,requirementSha256:digest(selected(newSpecs[i],'## Requirements'))},null,2)+'\n');
  const grant={id:'fixture-finite-reads',previousDocBlobSha:git('rev-parse',topologyBase+':'+docPath),newDocBlobSha:blob(newDoc),topologySha256:digest(unit.downstreamBindings),ownerDecision:'Synthetic independently trusted fixture ONLY; no real Owner grant is created.',requirements:specs.map((p,i)=>({feature:i===0?'002-case-core':'common-core-goal-confirmgoal-runtime',requirementId:'Requirements',beforeSpecBlob:git('rev-parse',topologyBase+':'+p),afterSpecBlob:blob(newSpecs[i]),beforeRequirementSha256:digest(selected(read(p),'## Requirements')),afterRequirementSha256:digest(selected(newSpecs[i],'## Requirements'))})),reviewedTestBlobs:Object.fromEntries([helperPath,wrapperPath].map(p=>[p,git('rev-parse',topologyBase+':'+p)])),contractBlobs:Object.fromEntries(contractPaths.map((p,i)=>[p,blob(newContracts[i])]))};
  const policy={schemaVersion:1,authorityUnitId:'AUTH-V1T-139',transitions:[grant]};
  write(policyPath,policy);const base=save('fixture only: exact reviewed transition');
  test('separate nonempty transition admission validates real base',()=>run(topologyBase,0));
  const impact={authorityUnitId:'AUTH-V1T-139',classification:'AFFECTS_EXISTING_FEATURES',convergenceMode:'AUTHORITY_ONLY_COMPATIBILITY_V1',downstream:unit.downstreamBindings.flatMap(b=>b.requirements.map(q=>{const changed=grant.requirements.some(r=>r.feature===b.feature&&r.requirementId===q.id);return{feature:b.feature,specPath:b.specPath,requirementId:q.id,convergenceDisposition:changed?'CHANGED':'VERIFIED_COMPATIBLE',requiredArtifacts:changed?q.authorityOnlyCompatibilityArtifacts:q.requiredArtifacts};}))};
  write(docPath,newDoc);specs.forEach((p,i)=>write(p,newSpecs[i]));contractPaths.forEach((p,i)=>write(p,newContracts[i]));
  execFileSync(process.execPath,['.specify/scripts/refresh-authority-inputs.mjs'],{cwd:root,stdio:'pipe'});
  const manifest={schemaVersion:2,changeId:'auth139-fixture',status:'CONVERGED',authorityChanges:[{path:docPath,previousBlobSha:grant.previousDocBlobSha,newBlobSha:grant.newDocBlobSha}],unitImpacts:[impact]};
  write(manifestPath,manifest);const subject=save('fixture: actual reviewed Doc and two changed Specs');
  write(evidencePath,evaluate(root,{base,head:subject,impact},true));const positive=save('fixture: exact computed immutable evidence');
  test('2 actual changes and 11 exact compatible dependencies pass',()=>{run(base,0);const proof=parse(evidencePath);if(Object.keys(proof.compatibleRequirements).length!==11||Object.values(proof.compatibleRequirements).some(p=>!p.verified||!p.operations.length))throw new Error('per-consumer formal operation proof absent');});
  function negative(name, mutate, marker='') {test(name,()=>{git('reset','--hard',positive);mutate();save('fixture negative: '+name);run(base,1,marker);});}
  negative('reject missing consumer',()=>{const m=parse(manifestPath);m.unitImpacts[0].downstream.pop();write(manifestPath,m);});
  negative('reject duplicate consumer',()=>{const m=parse(manifestPath);m.unitImpacts[0].downstream[12]=m.unitImpacts[0].downstream[11];write(manifestPath,m);});
  negative('reject real change relabeled compatible',()=>{const m=parse(manifestPath);m.unitImpacts[0].downstream.find(t=>t.feature==='common-core-goal-confirmgoal-runtime').convergenceDisposition='VERIFIED_COMPATIBLE';write(manifestPath,m);});
  negative('reject changed stable selector',()=>write(specs[0],read(specs[0]).replace('## W1 普通开始（2026-11-30）','## W1 普通开始（2026-11-30）\nchanged stable source')));
  negative('reject production change',()=>write('apps/server/api/src/consumer-unapproved.ts','export const forbidden=true;\n'));
  negative('reject generated contract change',()=>write('packages/generated/openapi.json',read('packages/generated/openapi.json')+'\n'));
  negative('reject consumer-side policy grant',()=>write(policyPath,{...policy,transitions:[]}));
  test('reject arbitrary changed head runner without executing it',()=>{
    git('reset','--hard',positive);
    const marker=path.join(root,'untrusted-executed.txt');
    write(helperPath,read(helperPath)+'\nfs.writeFileSync('+JSON.stringify(marker)+', "must never execute");\n');
    save('fixture: untrusted runner substitution');
    run(base,1);
    if(fs.existsSync(marker))throw new Error('consumer runner was executed');
  });
  negative('reject changed test review source',()=>write(wrapperPath,read(wrapperPath)+'\n// unreviewed test\n'));
  negative('reject extra impact unit',()=>{const m=parse(manifestPath);m.unitImpacts.push({...impact,authorityUnitId:'AUTH-V1T-117'});write(manifestPath,m);});
  negative('reject old Doc identity substitution',()=>{const m=parse(manifestPath);m.authorityChanges[0].previousBlobSha='0'.repeat(40);write(manifestPath,m);});
  negative('reject stale compatibility evidence',()=>{const p=parse(evidencePath);p.base=topologyBase;write(evidencePath,p);});
  negative('reject forged normative results',()=>{const p=parse(evidencePath);p.normativeChecks=[];write(evidencePath,p);});
  negative('reject source permission weakening in contract',()=>{const d=parse(contractPaths[0]);d.managerOnly=false;write(contractPaths[0],d);});
  negative('reject missing actual selected requirement',()=>write(specs[1],read(specs[1]).replace('GRR-001','DEFERRED-001')));
  negative('reject path alias',()=>{const m=parse(manifestPath);m.unitImpacts[0].downstream[0].specPath='./'+m.unitImpacts[0].downstream[0].specPath;write(manifestPath,m);});
  test('normative checks reject weakened clauses even with matching forged hashes',()=>{
    git('reset','--hard',positive);
    const weakened=read(docPath).replace('首批仅服务当前已获目标Case管理权的账号','本测试故意移除管理主体限制');
    write(docPath,weakened);
    for(const path of contractPaths){const data=parse(path);data.authorityUnitSha256=digest(selected(weakened,'### 28.3 Case / Scene / Problem Formulation',true));write(path,data);}
    save('fixture: matching hashes cannot replace the normative clause');
    try{checkContracts(root);}catch(error){if(error.message.includes('missing finite read Authority clause'))return;throw error;}
    throw new Error('scope weakening accepted by normative test');
  });
  // MAJOR-01: exercise the actual fixed normative checks with freshly recomputed
  // subject digests. Rejections must be semantic, not an outdated hash or grant.
  const exactOldCaseLine = 'GET  /api/v1/cases/:id\n';
  const exactReturnCaseLine = 'GET  /api/v1/cases/:id/return-summary\n';
  for(const [name, mutate, marker] of [
    ['delete independent Case route and substitute original GET',()=>{
      write(docPath,read(docPath).replace(exactReturnCaseLine,'').replace('使用独立 GET /api/v1/cases/:id/return-summary','使用原 GET /api/v1/cases/:id 的可选视图'));
      write(specs[0],read(specs[0]).replace('`GET /api/v1/cases/:id/return-summary`','`GET /api/v1/cases/:id`').replace('独立 operationId `getCaseReturnSummary`','operationId `getCase`'));
    },'independent Case return GET Authority absent or ambiguous'],
    ['remove exact default route while retaining return prefix',()=>{
      write(docPath,read(docPath).replace(exactOldCaseLine,''));
    },'Case GET Authority absent or ambiguous'],
    ['substitute longer independent route prefix',()=>{
      write(docPath,read(docPath).replace(exactReturnCaseLine,'GET  /api/v1/cases/:id/return-summary-extra\n'));
    },'independent Case return GET Authority absent or ambiguous'],
    ['substitute Spec endpoint only',()=>{
      write(specs[0],read(specs[0]).replace('`GET /api/v1/cases/:id/return-summary`','`GET /api/v1/cases/:id`'));
    },'FR-R2-01 independent Case return endpoint/operationId binding changed'],
    ['substitute Spec operationId only',()=>{
      write(specs[0],read(specs[0]).replace('独立 operationId `getCaseReturnSummary`','独立 operationId `getCase`'));
    },'FR-R2-01 independent Case return endpoint/operationId binding changed'],
    ['substitute fixed contract endpoint',()=>{
      const data=parse(contractPaths[0]);data.readEndpoint='GET /api/v1/cases/:id';write(contractPaths[0],data);
    },'Case return read fixed contract binding changed'],
    ['substitute fixed contract operationId',()=>{
      const data=parse(contractPaths[0]);data.readOperationId='getCase';write(contractPaths[0],data);
    },'Case return read fixed contract binding changed'],
  ])test('normative checks reject '+name+' with recomputed subject hashes',()=>{
    git('reset','--hard',positive);
    mutate();
    for(let i=0;i<contractPaths.length;i++){
      const data=parse(contractPaths[i]);
      data.authorityUnitSha256=digest(selected(read(docPath),'### 28.3 Case / Scene / Problem Formulation',true));
      data.requirementSha256=digest(selected(read(specs[i]),'## Requirements'));
      write(contractPaths[i],data);
    }
    save('fixture MAJOR-01: '+name);
    try{checkContracts(root);}catch(error){if(error.message.includes(marker))return;throw error;}
    throw new Error('fixed normative check accepted '+name);
  });
  test('reject dirty caller impact that differs from head manifest',()=>{git('reset','--hard',positive);const altered=structuredClone(impact);altered.downstream.pop();try{evaluate(root,{base,head:positive,impact:altered});}catch(error){if(error.message.includes('request differs'))return;throw error;}throw new Error('dirty impact accepted');});
  for(const [name,modify] of [
    ['bad old Doc grant',g=>{g.previousDocBlobSha='1'.repeat(40);} ],
    ['bad old Spec grant',g=>{g.requirements[0].beforeSpecBlob='1'.repeat(40);} ],
    ['bad old selector grant',g=>{g.requirements[0].beforeRequirementSha256='1'.repeat(64);} ],
    ['bad topology grant',g=>{g.topologySha256='1'.repeat(64);} ],
    ['bad reviewed test grant',g=>{g.reviewedTestBlobs[helperPath]='1'.repeat(40);} ],
  ])test('admission rejects '+name,()=>{git('reset','--hard',topologyBase);const p=structuredClone(policy);modify(p.transitions[0]);write(policyPath,p);save('fixture invalid admission');run(topologyBase,1);});
  test('admission rejects missing real base topology',()=>{
    git('reset','--hard',toolingBase);
    write(policyPath,policy);
    save('fixture: cannot grant against unregistered topology');
    run(toolingBase,1);
  });
  // Regression for #338 discussion_r4776313752. Recompute the topology digest so
  // the negative is a real missing/misbound artifact registration, not stale hash.
  for(const [name, mutate] of [
    ['missing Authority-only artifact registration',q=>{delete q.authorityOnlyCompatibilityArtifacts;}],
    ['cross-feature Authority-only artifact registration',q=>{q.authorityOnlyCompatibilityArtifacts=[contractPaths[1]];}],
    ['ordinary artifact substituted as Authority-only',q=>{q.authorityOnlyCompatibilityArtifacts=['packages/generated/openapi.json'];}],
  ])test('admission and consumer reject '+name+' even with exact topology digest',()=>{
    git('reset','--hard',topologyBase);
    const reg=parse(registryPath),u=reg.documents.flatMap(d=>d.units).find(x=>x.id==='AUTH-V1T-139');
    const q=u.downstreamBindings.find(b=>b.feature==='002-case-core').requirements.find(x=>x.id==='Requirements');
    mutate(q);write(registryPath,reg);const badTopology=save('fixture invalid alternate registration');
    const p=structuredClone(policy);p.transitions[0].topologySha256=digest(u.downstreamBindings);
    write(policyPath,p);const badBase=save('fixture exact digest over invalid alternate registration');
    run(badTopology,1,'admission topology selector/artifact mismatch');
    git('cherry-pick',subject);
    try{evaluate(root,{base:badBase,head:git('rev-parse','HEAD'),impact},true);}
    catch(error){if(error.message.includes('topology selector/artifact alias or drift'))return;throw error;}
    throw new Error('consumer accepted unregistered/incorrect Authority-only artifact');
  });
  negative('reject consumer substitute for registered Authority-only artifact',()=>{const m=parse(manifestPath);m.unitImpacts[0].downstream.find(t=>t.feature==='002-case-core'&&t.requirementId==='Requirements').requiredArtifacts=['packages/generated/openapi.json'];write(manifestPath,m);},'real change relabeled or artifact substituted');
  test('ordinary unchanged repository remains on default gate',()=>{git('reset','--hard',topologyBase);write('.specify/README.md',read('.specify/README.md')+'\nfixture metadata\n');save('fixture default path');run(topologyBase,0);});
  test('ordinary substantive Authority change still requires all original convergence',()=>{git('reset','--hard',topologyBase);write(docPath,read(docPath).replace('### 28.4 Plan / Execution / Review','Substantive test change.\n\n### 28.4 Plan / Execution / Review'));execFileSync(process.execPath,['.specify/scripts/refresh-authority-inputs.mjs'],{cwd:root,stdio:'pipe'});write(manifestPath,{...manifest,authorityChanges:[{path:docPath,previousBlobSha:git('rev-parse',topologyBase+':'+docPath),newBlobSha:blob(read(docPath))}],unitImpacts:[{...impact,convergenceMode:undefined}]});save('fixture ordinary strict convergence');run(topologyBase,1,'linked downstream requirement did not change');});
} finally {
  fs.rmSync(root,{recursive:true,force:true});
}
const failed=results.filter(r=>!r.pass);
console.log(`AUTH139 compatibility self-tests: ${results.length-failed.length}/${results.length}`);
if(failed.length)process.exitCode=1;
