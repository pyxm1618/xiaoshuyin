#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'case-prefix-test-'));
const task = 'specs/002-case-core/tasks.md';
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const write = (p,s) => { fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),s); };
const save = () => { git('add','-A');git('commit','--allow-empty','-qm','Isolated task evidence fixture');return git('rev-parse','HEAD'); };
let failed = 0, total = 0;
function test(name, change, expected, marker='') {
  git('reset','--hard',base);change();save();
  const result=spawnSync(process.execPath,['.specify/scripts/validate-change-governance.mjs','--base',base,'--head','HEAD'],{cwd:root,encoding:'utf8'});
  total++;const output=result.stdout+result.stderr;
  if(result.status!==expected||(marker&&!output.includes(marker))){failed++;console.error('FAIL '+name+'\n'+output);}else console.log('PASS '+name);
}
let base;
try {
  git('init','-q');git('config','user.name','Case prefix fixture');git('config','user.email','fixture@example.invalid');
  const common=execFileSync('git',['rev-parse','--git-common-dir'],{cwd:source,encoding:'utf8'}).trim();
  write('.git/objects/info/alternates',path.resolve(source,common,'objects')+'\n');
  const head=execFileSync('git',['rev-parse','HEAD'],{cwd:source,encoding:'utf8'}).trim();
  git('read-tree',head);git('checkout-index','-a');git('update-ref','HEAD',head);
  for(const p of ['.specify/scripts/validate-change-governance.mjs','.specify/scripts/validate-task-evidence-remote.mjs','.specify/scripts/case-task-legacy-prefix.mjs','.specify/scripts/evidence-target.mjs','scripts/ci-route.mjs'])
    if(fs.existsSync(path.join(source,p)))write(p,fs.readFileSync(path.join(source,p)));
  base=save();
  const old=fs.readFileSync(path.join(root,task),'utf8');
  const pending='\n\n## Proposed new tasks\n\n- [ ] T101 [REQ:FR-R2-01] Add read planning. [VERIFY:tests/domain/cases-read.test.ts]\n';
  test('append unchecked preserves the exact 100 historical tasks',()=>write(task,old+pending),0);
  test('new checked task without evidence stays rejected',()=>write(task,old+pending.replace('[ ]','[x]')),1,'completed tasks require');
  test('old text edit rejected',()=>write(task,old.replace('##','###')+pending),1);
  test('old prefix truncation rejected',()=>write(task,old.slice(1)+pending),1);
  test('old line ending replacement rejected',()=>write(task,old.replaceAll('\n','\r\n')+pending),1);
  test('duplicate old ID rejected',()=>write(task,old+pending+'- [ ] T001 [REQ:FR-R2-01] duplicate [VERIFY:tests/domain/cases-read.test.ts]\n'),1);
  test('duplicate new ID rejected',()=>write(task,old+pending+pending),1);
  test('no append retains original baseline behavior',()=>{},0);
  test('ordinary paragraph mentioning a checkbox is not a task',()=>write(task,old+'\nExample prose mentions + [ ] T001 without declaring a task.\n'),0);
  test('new checked task with exact task-specific mapping continues through local rules',()=>{
    const verification='tests/case-prefix-positive.test.ts';
    write(verification,'// isolated verification fixture; no remote PR or CI claim\n');
    const implementation=save();
    write(task,old+'- [x] T101 [REQ:FR-R2-01] new fixture task [VERIFY:'+verification+']\n');
    write('.specify/task-evidence/002-case-core.json',JSON.stringify({schemaVersion:3,featureId:'002-case-core',
      provenanceKind:'FEATURE_IMPLEMENTATION',taskFile:task,implementationPr:1,
      implementationHeadSha:implementation,mergeCommitSha:implementation,taskIds:['T101'],
      taskVerifications:[{taskId:'T101',reqContract:'FR-R2-01',verifyContract:verification,verificationPaths:[verification]}],
      artifactPaths:[verification],verificationPaths:[verification],
      ciRuns:[{name:'CI',runId:1,conclusion:'success',headSha:implementation}]}));
  },0);

  test('deleted historical task file rejected',()=>fs.rmSync(path.join(root,task)),1,'Case historical tasks');
  test('deleted entire historical feature rejected',()=>fs.rmSync(path.join(root,'specs/002-case-core'),{recursive:true}),1,'Case historical tasks');
  test('all historical completions unchecked rejected',()=>write(task,old.replaceAll('[x]','[ ]').replaceAll('[X]','[ ]')),1,'Case historical tasks');
  test('plus checkbox alias rejected',()=>write(task,old+'\n+ [ ] T001 [REQ:FR-R2-01] duplicate [VERIFY:tests/domain/cases-read.test.ts]\n'),1);
  test('ordered checkbox alias rejected',()=>write(task,old+'\n1. [ ] T001 [REQ:FR-R2-01] duplicate [VERIFY:tests/domain/cases-read.test.ts]\n'),1);
  test('indented checkbox alias rejected',()=>write(task,old+'\n  - [ ] T001 [REQ:FR-R2-01] duplicate [VERIFY:tests/domain/cases-read.test.ts]\n'),1);
  test('canonical record directly after the historical LF passes',()=>write(task,old+pending.split('\n').find(x=>x.startsWith('- [ ]'))+'\n'),0);

  test('reordered historical lines rejected',()=>{const lines=old.split('\n');[lines[2],lines[3]]=[lines[3],lines[2]];write(task,lines.join('\n')+pending);},1);
  test('append missing REQ rejected',()=>write(task,old+pending.replace('[REQ:FR-R2-01]','')),1);
  test('append noncanonical duplicate alias rejected',()=>write(task,old+pending+'- [ ] **T001** duplicate [REQ:FR-R2-01] [VERIFY:tests/domain/cases-read.test.ts]\n'),1);
  test('another slice does not inherit Case exemption',()=>write('specs/003-evidence-core/tasks.md',old+pending),1,'completed tasks require');
  const trusted=base;
  git('reset','--hard',base);
  const registryPath='.specify/legacy-task-completion-baseline.json';
  const registry=JSON.parse(fs.readFileSync(path.join(root,registryPath),'utf8'));
  registry.files=registry.files.filter(x=>x.path!==task);write(registryPath,JSON.stringify(registry));base=save();
  test('no trusted old registration cannot retain exemption',()=>write(task,old+pending),1,'completed tasks require');
  base=trusted;

} finally { fs.rmSync(root,{recursive:true,force:true}); }
console.log(`Case legacy-prefix tests: ${total-failed}/${total}`);
if(failed)process.exitCode=1;
