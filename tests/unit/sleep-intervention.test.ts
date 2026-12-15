import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { interventionSemantic } from '../support/intervention.js';

const dir = 'specs/phase5-d6-real-external-authority-content/contracts';
const source = dir + '/sleep-source-excerpts.json';
const excerpts = JSON.parse(readFileSync(source,'utf8'));
const run = (file = source, first = excerpts[0].path, ...extra:string[]) => JSON.parse(execFileSync(process.execPath,
  [dir + '/prepare-sleep-intervention.mjs', file, first, excerpts[1].path, ...extra], {encoding:'utf8',stdio:'pipe'}));

it('checks the original 24 + 6 paragraphs and accounts for every semantic field without issuing a definition', () => {
  const report = run();
  expect(report.status).toBe('INCOMPLETE');
  expect(report.sources).toEqual(excerpts);
  expect(report.sources.map((s: typeof excerpts[number]) => Object.keys(s.paragraphs).length)).toEqual([24,6]);
  expect(Object.keys(report.fields).sort()).toEqual(Object.keys(interventionSemantic()).sort());
  expect(report.fields.review_window_and_criteria.blocks).toContain('CANDIDATE');
  expect(report.maintenance.refs).toEqual(['B97','B100','B527','B529']);
  expect(report.fields.intervention_steps.refs).not.toContain('B97');
  expect(report).not.toHaveProperty('semantic');
});

it('rejects changed bytes, wrong paragraph attribution and omissions', () => {
  const temp = mkdtempSync(join(tmpdir(),'sleep-source-'));
  try {
    const file = join(temp,'edited.json');
    writeFileSync(file,'drift');
    expect(() => run(source,file)).toThrow(/blob/);
    const edited = structuredClone(excerpts);
    edited[0].paragraphs['1844'] = edited[1].paragraphs['97'];
    writeFileSync(file, JSON.stringify(edited));
    expect(() => run(file)).toThrow(/1844/);
    delete edited[0].paragraphs['1844'];
    writeFileSync(file, JSON.stringify(edited));
    expect(() => run(file)).toThrow(/1844/);
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
});

const supplement = dir + '/sleep-source-supplement.json';
const additions = JSON.parse(readFileSync(supplement,'utf8'));
const extended = (file = supplement) => run(source, excerpts[0].path, file);

it('preserves both editions and independently reconstructs 41 + 8 ordered references and the compilation digest', () => {
  const report = extended();
  expect(report.sources).toEqual(excerpts);
  expect(report.supplement).toEqual(additions);
  expect(report.supplementBlob).toBe('c947756860194afbc17aa84d0b32698e0e02aa37');
  const refs = excerpts.flatMap((original:typeof excerpts[number],i:number) => {
    const paragraphs = {...original.paragraphs,...additions[i].paragraphs};
    expect(Object.keys(paragraphs)).toHaveLength(i ? 8 : 41);
    return Object.keys(paragraphs).map(Number).sort((a,b) => a-b).map(paragraph => ({
      ref:(i ? 'B' : 'A') + paragraph, blob:original.blob, paragraph, text:paragraphs[paragraph],
    }));
  });
  expect(report.citations).toEqual(refs);
  expect(report.compilationSha256).toBe(createHash('sha256').update(JSON.stringify(refs),'utf8').digest('hex'));
  expect(report.fields.professional_source_refs.refs).toEqual(refs.map(({ref}:{ref:string}) => ref));
  expect(report.identity).toMatchObject({sceneId:'DIGITAL_USE',interventionCode:null,version:null,predecessor:null});
  expect(report.compilationId).toBeTruthy();
  expect(report.status).toBe('INCOMPLETE');
  expect(report.candidateGaps).toEqual(run().candidateGaps);
  for (const key of ['semantic','contentHash','sourceSetHash','approval']) expect(report).not.toHaveProperty(key);
});

it('attributes all 19 additions by field and separates family evidence, product constraints, missing rules and release', () => {
  const {fields,caseFacts,productConstraints,review,maintenance} = extended();
  const expected:Record<string,string[]> = {
    formulation_dependencies:['A1698','A1703','A1707','A1729'],
    supporting_evidence_requirements:['A1752','A1754'],
    applicable_conditions:['A1841'],
    participation_and_consent_requirements:['A1484','A1527','A1752','A1754'],
    burden_and_barriers:['A1739','A1740','A1745','A3036','A3038'],
    baseline_and_observation:['A1841','A2996','A2997','A2998'],
    expected_observable_change:['A2996','A2997','A2998'],
    review_window_and_criteria:['A3036','A3038'],
    adverse_or_worsening_signals:['B523','B525'],
  };
  for (const [name,refs] of Object.entries(expected)) {
    expect(fields[name].refs,name).toEqual(expect.arrayContaining(refs));
    expect(fields[name].missing,name).toBeTruthy();
  }
  expect(fields.formulation_dependencies.known).toMatch(/孩子.*家长/);
  expect(fields.supporting_evidence_requirements.known).toContain('不增加独立证据');
  expect(fields.participation_and_consent_requirements.known).toMatch(/暂缓.*AA6.*同意/);
  expect(fields.burden_and_barriers.known).toMatch(/心理.*现实.*逐项.*调整.*重评/);
  expect(fields.applicable_conditions.known).toMatch(/晚睡晚起.*学生.*早起.*周末.*补觉.*例外/);
  expect(fields.baseline_and_observation.known).toMatch(/目标.*实际基线.*执行观察.*次日主观感受/);
  expect(fields.review_window_and_criteria.known).toContain('不决定复盘窗口');
  expect(fields.adverse_or_worsening_signals.known).toContain('不推断本案动机');
  expect(productConstraints).toMatch(/平板.*电脑.*学习.*必要联系.*功能影响.*六岁.*总时长/);
  expect(caseFacts.missing).toMatch(/参与.*拒绝.*授权/);
  expect(review.missing).toMatch(/017.*资格.*批准.*Knowledge.*收录.*撤回/);
  expect(maintenance.refs).toEqual(expect.arrayContaining(['A1807','B523','B525','B527','B529']));
  expect(maintenance.known).toMatch(/本人选取.*CHECKIN.*未知.*恶化/);
  for (const key of ['age_and_development_scope','allowed_combinations','conflicting_interventions',
    'stop_reassess_safety_referral_conditions','exclusion_or_contraindication_conditions']) {
    expect(fields[key].known).toBeNull();
    expect(fields[key].blocks).toContain('CANDIDATE');
  }
});

it('rejects wrong editions, overlapping or duplicate keys, omissions, changed words, misattribution and truncated exceptions', () => {
  const temp = mkdtempSync(join(tmpdir(),'sleep-additions-'));
  try {
    const altered = join(temp,'supplement.json');
    const original = readFileSync(supplement,'utf8');
    for (const variant of [
      original.replace(additions[0].blob,'0'.repeat(40)),
      original.replace(additions[1].path,additions[0].path),
      original.replace('"1484":','"1685":"duplicate", "1484":'),
      original.replace('"1484":','"1484":"duplicate", "1484":'),
      original.replace(/^.*"1703":.*$/m,''),
      original.replace('完手机','玩手机'),
      original.replace('"1740":','"1741":'),
      original.replace('如果确实需要补觉的，可以例外',''),
      original+' ',
    ]) {
      expect(variant).not.toBe(original);
      writeFileSync(altered,variant);
      expect(() => extended(altered)).toThrow(/paragraph|blob|mismatch/);
    }
    // Repeated keys that leave the parsed value intact must fail on both inputs.
    const legacy = readFileSync(source,'utf8');
    const duplicated = legacy.replace('"1685":','"1685":"shadowed","1685":');
    expect(JSON.parse(duplicated)).toEqual(excerpts);
    writeFileSync(altered,duplicated);
    expect(() => run(altered,excerpts[0].path,supplement)).toThrow(/blob mismatch/);
    expect(() => extended(source)).toThrow();
    expect(() => run(source,excerpts[1].path,supplement)).toThrow(/blob/);
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
});
