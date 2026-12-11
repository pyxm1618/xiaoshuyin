import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
// @ts-expect-error - plain .mjs verification helper without type declarations
import { canonicalReviewSchema, compareReviewCompleteOpenApi } from '../../scripts/lib/review-openapi-equivalence.mjs';

const contracts = 'specs/phase4-caregiver-action-plan/contracts/';
// Zod belongs to the contracts workspace, not the root's devDependencies.
const { z } = createRequire(new URL('../../packages/contracts/package.json', import.meta.url))('zod');
const [opened, total] = JSON.parse(execFileSync('bun', ['-e',
  'console.log(JSON.stringify(await Promise.all(process.argv.slice(1).map(async path=>Bun.YAML.parse(await Bun.file(path).text())))))',
  contracts + 'caregiver-review-open-read.openapi.yaml', contracts + 'caregiver-action-plan.openapi.yaml'], { encoding: 'utf8' }));
const generated = JSON.parse(readFileSync('packages/generated/openapi.json', 'utf8'));
const path = '/api/v1/cases/{id}/reviews';

// T007/RC3, TC-AS06. The expected delta is the frozen HTTP/engineering MD,
// layered over both original YAMLs, not a second self-approved fixture contract.
describe('T007 Complete exact additive OpenAPI contract', () => {
  it('preserves the entire original OPEN contract and accepts only the frozen completion/history delta', () => {
    expect(compareReviewCompleteOpenApi(opened, total, generated).operations).toEqual([`GET ${path}`, `POST ${path}`]);
  });

  it.each([
    ['extra COMPLETE property', (s: any) => { s.CaregiverCompleteReviewRequest.oneOf[0].properties.owner = { type: 'string' }; }],
    ['missing required next node', (s: any) => { s.CaregiverCompleteReviewRequest.oneOf[0].required = s.CaregiverCompleteReviewRequest.oneOf[0].required.filter((key: string) => key !== 'nextReview'); }],
    ['next node on ADJUST', (s: any) => { s.CaregiverCompleteReviewRequest.oneOf[1].properties.nextReview = { type: 'object' }; }],
    ['extra action', (s: any) => { s.CaregiverCompleteReviewRequest.oneOf[2].properties.requestedNextAction.const = 'WAIT'; }],
    ['unbounded version', (s: any) => { delete s.CaregiverCompleteReviewRequest.oneOf[0].properties.review.properties.version.maximum; }],
    ['non-strict reason', (s: any) => { s.CaregiverReviewCompletionBasis.additionalProperties = true; }],
    ['missing completion time', (s: any) => { s.CaregiverReviewCompletedView.required = s.CaregiverReviewCompletedView.required.filter((key: string) => key !== 'completedAt'); }],
    ['wrong completion version', (s: any) => { s.CaregiverReviewCompletedView.properties.version.const = 3; }],
    ['weakened original OPEN', (s: any) => { delete s.CaregiverReviewOpenView.properties.benefits.maxItems; }],
    ['missing default collection', (s: any) => { delete s.CaregiverReviewCollection; }],
    ['arbitrary time pattern', (s: any) => { s.CaregiverCompleteReviewRequest.oneOf[0].properties.nextReview.properties.dueAt.pattern = '^forged$'; }],
    ['client supplied pause authority', (s: any) => { s.CaregiverPausePlanRequest.properties.actorPersonId = { type: 'string' }; }],
    ['wrong resume source revision', (s: any) => { s.CaregiverResumePlanRequest.properties.review.properties.version.const = 1; }],
    ['optional resume date', (s: any) => { s.CaregiverResumePlanRequest.required = s.CaregiverResumePlanRequest.required.filter((name: string) => name !== 'nextReview'); }],
  ])('rejects %s', (_name, weaken) => {
    const changed = structuredClone(generated);
    weaken(changed.components.schemas);
    expect(() => compareReviewCompleteOpenApi(opened, total, changed)).toThrow();
  });

  it('rejects route-level union, error, header, query and method drift', () => {
    for (const weaken of [
      (p: any) => { p.post.requestBody.content['application/json'].schema = { $ref: '#/components/schemas/CaregiverOpenReviewRequest' }; },
      (p: any) => { p.get.parameters.push({ in: 'query', name: 'owner', schema: { type: 'string' } }); },
      (p: any) => { p.get.parameters[1].required = true; },
      (p: any) => { delete p.post.responses['200'].headers.ETag; },
      (p: any) => { p.post.responses['201'] = p.post.responses['200']; },
      (p: any) => { p.patch = p.post; },
    ]) {
      const changed = structuredClone(generated); weaken(changed.paths[path]);
      expect(() => compareReviewCompleteOpenApi(opened, total, changed)).toThrow();
    }
  });

  it('compares actual registered Fastify Zod bodies/responses/query with the generated contract', async () => {
    const captured = new Map<string, any>();
    const app = await buildApp({ onRoute(route: any) {
      if (route.url === '/api/v1/cases/:id/reviews') captured.set(String(route.method), route.schema);
    } });
    try {
      await app.ready();
      for (const method of ['GET', 'POST']) {
        const actual = captured.get(method); expect(actual).toBeDefined();
        const published = generated.paths[path][method.toLowerCase()];
        expect(actual.operationId).toBe(published.operationId);
        expect(Object.keys(actual.response).sort()).toEqual(Object.keys(published.responses).sort());
        for (const status of Object.keys(actual.response)) {
          expect(canonicalReviewSchema(z.toJSONSchema(actual.response[status]), {})).toEqual(
            canonicalReviewSchema(published.responses[status].content['application/json'].schema, generated));
        }
      }
      expect(canonicalReviewSchema(z.toJSONSchema(captured.get('POST').body), {})).toEqual(
        canonicalReviewSchema(generated.paths[path].post.requestBody.content['application/json'].schema, generated));
      expect(canonicalReviewSchema(z.toJSONSchema(captured.get('GET').querystring), {})).toEqual(
        canonicalReviewSchema(generated.components.schemas.CaregiverReviewHistoryQuery, generated));
    } finally { await app.close(); }
  });
});
