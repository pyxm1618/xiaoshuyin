import { execFileSync } from 'node:child_process';
import { it, expect } from 'vitest';

it('MP-T5 validates the independent extension, both choice heads and the unmodified guardian branches', () => {
  const report = execFileSync(
    'bun',
    [
      '-e',
      `
    import {checkModelConsent} from './scripts/lib/model-purpose-openapi.mjs';
    import {readFileSync} from 'node:fs';
    const spec=name=>Bun.YAML.parse(readFileSync('specs/001-family-identity-core/contracts/'+name+'.openapi.yaml','utf8'));
    const delta=spec('a2001-model-purpose');
    const history=spec('a2001-model-purpose-discovery');
    const legacy=spec('identity-family-api');
    const original=JSON.parse(readFileSync('packages/generated/openapi.json','utf8'));
    const schema=value=>value.content['application/json'].schema;
    checkModelConsent(structuredClone(original),delta,legacy,history);
    const cases=[
      (list)=>schema(list.post.requestBody).anyOf[0].additionalProperties=true,
      (list)=>schema(list.post.requestBody).anyOf[1].required.pop(),
      (list)=>schema(list.get.responses[200]).oneOf[0].required.pop(),
      (list)=>schema(list.get.responses[200]).oneOf[1].properties.effective.type='string',
      (list)=>list.get.parameters.pop(),
      (list)=>list.get.description='',
      (list)=>list.get.parameters[3].schema.enum.push('ALL'),
      (list)=>schema(list.get.responses[200]).oneOf[2].properties.items.items.required.pop(),
      (list)=>schema(list.get.responses[200]).oneOf[2].properties.items.items.additionalProperties=true,
      (list)=>delete schema(list.get.responses[200]).oneOf[2].properties.items.items.properties.decidedAt.pattern,
      (list)=>delete list.post.security,
      (_,revoke)=>schema(revoke.requestBody).oneOf[0].additionalProperties=true,
      (_,revoke)=>schema(revoke.requestBody).oneOf[1].required.pop(),
      (_,revoke)=>schema(revoke.responses[200]).oneOf.push({}),
    ];
    for(const change of cases){
      const copy=structuredClone(original);
      change(copy.paths['/api/v1/consents'],copy.paths['/api/v1/consents/{id}/revoke'].post);
      try{checkModelConsent(copy,delta,legacy,history);throw new Error('unexpectedly accepted');}
      catch(error){if(!error.message.startsWith('A2001 model-purpose differs:'))throw error;}
    }
    console.log(cases.length);
  `,
    ],
    { encoding: 'utf8' },
  );
  expect(report.trim()).toBe('14');
});
