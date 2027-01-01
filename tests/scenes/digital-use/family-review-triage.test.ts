import {analyzeCurrentEvidence} from '../../../apps/server/api/src/services/digital-use-problem-formulation.js';
import {describe, expect, it} from 'vitest';
import {evaluateIntegratedTriage, type EmotionOption, type TriageEvidenceState} from '@xiaoshuyin/scenes/digital-use';
import {projectIntegratedTriageEvidence} from '../../../apps/server/api/src/services/digital-use-triage-evidence.js';
import type {SceneEvidenceStatementRow} from '@xiaoshuyin/domain';

const options: EmotionOption[] = ['A','B','C','D','E','F'];
const states: TriageEvidenceState<boolean>[] = [
  {kind:'VALUE',value:true}, {kind:'VALUE',value:false},
  {kind:'MISSING',reason:'NO_RECORD'}, {kind:'CONFLICT',reason:'CONTRADICTORY'},
];
const row = (selections: string[], source: string): SceneEvidenceStatementRow => ({
  id: source+'-assertion', family_id:'synthetic-family',case_id:'synthetic-case',subject_person_id:'synthetic-target',
  source_person_id: source, content:'DUA:v1:01002.emotion:'+JSON.stringify({state:'KNOWN',selections}),
  confirmation_status:'SOURCE_CONFIRMED',conflict_group_id:null,recorded_at:new Date(0),
});
describe('family review: retain collection meaning and unresolved reasons',()=>{
  it('preserves both original accounts while agreeing on all 15 unordered pairs, including F',()=>{
    for (const [i,a] of options.entries()) for (const b of options.slice(i+1)) {
      const rows = [row([a,b],'one'),row([b,a],'two')];
      const before=rows.map(r=>r.content);
      for(const ordering of [rows,[rows[1]!,rows[0]!]]) {
        const snapshot=projectIntegratedTriageEvidence(ordering);
        expect(snapshot.emotion01002.kind).toBe('VALUE');
        if(a==='F'||b==='F') expect(evaluateIntegratedTriage(snapshot).outcome).toBe('01005');
      }
      expect(rows.map(r=>r.content)).toEqual(before);
    }
  });
  it('keeps actual conflict, explicit dispute, and malformed duplicate selections as conflict',()=>{
    for(const rows of [[row(['B','F'],'one'),row(['C','F'],'two')],
      [{...row(['A','F'],'one'),confirmation_status:'DISPUTED'}],[row(['A','A'],'one')]]) {
      expect(projectIntegratedTriageEvidence(rows).emotion01002.kind).toBe('CONFLICT');
    }
  });
  it('carries equivalent unordered selections through the formulation handoff without changing source or hiding disputes',()=>{
    for(const a of ['A','B','C','D','E']) {
      const rows=[row([a,'F'],'one'),row(['F',a],'two')];
      const raw=rows.map(r=>r.content);
      expect(analyzeCurrentEvidence(rows)).toMatchObject({ok:true});
      expect(rows.map(r=>r.content)).toEqual(raw);
      expect(analyzeCurrentEvidence([rows[0]!,row(['F'],'two')])).toMatchObject({ok:false,reasonCode:'PROBLEM_FORMULATION_EVIDENCE_CONFLICT'});
      expect(analyzeCurrentEvidence([rows[0]!,{...rows[1]!,confirmation_status:'DISPUTED'}])).toMatchObject({ok:false});
    }
  });
  it('gives independent direct positive precedence, then conflict, then missing over all 64 combinations',()=>{
    for(const sleep of states) for(const studyOrNecessaryAffairs of states) for(const realWorldActivityDisplacement of states) {
      const triple=[sleep,studyOrNecessaryAffairs,realWorldActivityDisplacement];
      const expected=triple.some(x=>x.kind==='VALUE'&&x.value)?'A2003'
        :triple.some(x=>x.kind==='CONFLICT')?'BLOCKED':triple.some(x=>x.kind==='MISSING')?'INSUFFICIENT':'A2001';
      expect(evaluateIntegratedTriage({emotion01002:{kind:'VALUE',value:['A']},family01003:{kind:'VALUE',value:'A'},
        directImpact:{sleep,studyOrNecessaryAffairs,realWorldActivityDisplacement}}).outcome).toBe(expected);
    }
  });
});
