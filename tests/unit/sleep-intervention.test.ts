import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { interventionSemantic } from '../support/intervention.js';

const dir = 'specs/phase5-d6-real-external-authority-content/contracts';
const source = dir + '/sleep-source-excerpts.json';
const excerpts = JSON.parse(readFileSync(source,'utf8'));
const run = (file = source, first = excerpts[0].path) => JSON.parse(execFileSync(process.execPath,
  [dir + '/prepare-sleep-intervention.mjs', file, first, excerpts[1].path], {encoding:'utf8',stdio:'pipe'}));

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
