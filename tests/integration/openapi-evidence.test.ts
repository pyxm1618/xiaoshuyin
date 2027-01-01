/**
 * T028 / T053 and W2 — generated OpenAPI must match the scoped operations.
 *
 * RED before the operation exists in the generated artifact.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CreateCaseMessageRequest } from '@xiaoshuyin/contracts';

const spec = JSON.parse(
  readFileSync(join(process.cwd(), 'packages/generated/openapi.json'), 'utf-8')
);

const PATH = '/api/v1/cases/{id}/messages';

function resolveRef(node: any): any {
  if (!node || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/components/schemas/')) {
    return spec.components.schemas[node.$ref.split('/').pop()!];
  }
  return node;
}

function resolveParameter(node: any): any {
  if (node && typeof node === 'object' && typeof node.$ref === 'string' &&
      node.$ref.startsWith('#/components/parameters/')) {
    return spec.components.parameters[node.$ref.split('/').pop()!];
  }
  return node;
}

function schemaOf(operation: any, status: string): any {
  return resolveRef(operation.responses?.[status]?.content?.['application/json']?.schema);
}

function literalCodes(schema: any): string[] {
  if (!schema) return [];
  if (typeof schema.const === 'string') return [schema.const];
  if (Array.isArray(schema.enum)) return schema.enum;
  const collected: string[] = [];
  for (const branch of schema.anyOf ?? schema.oneOf ?? []) {
    collected.push(...literalCodes(resolveRef(branch)));
  }
  if (schema.properties?.code) collected.push(...literalCodes(schema.properties.code));
  return collected;
}

describe('Generated OpenAPI — Message operation (T028)', () => {
  it('contains exactly the approved message path and operationId', () => {
    expect(spec.paths[PATH]).toBeDefined();
    const methods = Object.keys(spec.paths[PATH]);
    expect(methods).toEqual(['post']);
    expect(spec.paths[PATH].post.operationId).toBe('createCaseMessage');
    expect(spec.paths[PATH].post.security).toEqual([{ bearerAuth: [] }]);
  });

  it('declares the uuid path parameter and required 8..128 Idempotency-Key header', () => {
    const params = spec.paths[PATH].post.parameters.map(resolveParameter);
    const id = params.find((p: any) => p.name === 'id' && p.in === 'path');
    expect(id).toMatchObject({ required: true, schema: { type: 'string', format: 'uuid' } });
    const header = params.find((p: any) => p.name === 'Idempotency-Key' && p.in === 'header');
    expect(header.required).toBe(true);
    expect(header.schema).toMatchObject({ type: 'string', minLength: 8, maxLength: 128 });
  });

  it('keeps all three prior requests and adds only the explicit first Goal baseline', () => {
    const schema = resolveRef(spec.paths[PATH].post.requestBody.content['application/json'].schema);
    expect(schema.anyOf).toHaveLength(5);
    const [legacy, initial, dialogue, baseline, observation] = schema.anyOf;
    expect(baseline.additionalProperties).toBe(false);
    expect(baseline.required).toEqual(['mode','expectedCaseVersion','formulationId','formulationVersion','content']);
    expect(baseline.properties.mode.const).toBe('FIRST_GOAL_BASELINE');
    expect(legacy.additionalProperties).toBe(false);
    expect(Object.keys(legacy.properties)).toEqual(['content']);
    expect(legacy.required).toEqual(['content']);
    expect(initial.additionalProperties).toBe(false);
    expect(initial.required).toEqual(['content', 'mode', 'expectedCaseVersion', 'source', 'submission']);
    expect(initial.properties.mode.const).toBe('INITIAL_PROBLEM_STATEMENT');
    expect(initial.properties.submission.anyOf).toHaveLength(2);
    expect(dialogue.additionalProperties).toBe(false);
    expect(dialogue.required).toEqual(['mode', 'content']);
    expect(dialogue.properties.mode.const).toBe('DIALOGUE');
    expect(dialogue.properties.firstAnswerChallenge).toEqual({ type: 'string', minLength: 1, maxLength: 128 });
    expect(initial.properties.firstAnswerChallenge).toBeUndefined();
    expect(legacy.properties.firstAnswerChallenge).toBeUndefined();
    // The former first-only baseline is still its original exact member.
    // M1's separate current-Goal observation is a new strict opt-in, never
    // a legacy message, arbitrary source ID or general historical selector.
    const { $schema: _messageDialect, ...runtime } = CreateCaseMessageRequest
      .toJSONSchema({ io: 'input', target: 'draft-2020-12', unrepresentable: 'any' });
    expect(schema).toEqual(runtime);
    expect(observation.additionalProperties).toBe(false);
    expect(observation.required).toEqual([
      'mode', 'content', 'expectedCaseVersion', 'formulationId',
      'formulationVersion', 'goalId', 'goalVersion', 'selection',
    ]);
    expect(observation.properties.mode.const).toBe('CURRENT_GOAL_OBSERVATION');
    expect(observation.properties.selection.oneOf).toEqual([
      { type: 'object', properties: { action: { type: 'string', const: 'RECORD_IF_NONE' } },
        required: ['action'], additionalProperties: false },
      { type: 'object', properties: { action: { type: 'string', const: 'REPLACE_PENDING' },
        expectedSelectionToken: observation.properties.goalId },
        required: ['action', 'expectedSelectionToken'], additionalProperties: false },
    ]);
    const id = '6f2b76e1-8ef1-4c1f-9a54-3f14b6c6f0a2';
    const raw = {mode:'CURRENT_GOAL_OBSERVATION',content:'晚饭后一起散步十分钟',expectedCaseVersion:2,
      formulationId:id,formulationVersion:1,goalId:id,goalVersion:2};
    expect(CreateCaseMessageRequest.safeParse({...raw,selection:{action:'RECORD_IF_NONE'}}).success).toBe(true);
    expect(CreateCaseMessageRequest.safeParse({...raw,selection:{action:'REPLACE_PENDING',expectedSelectionToken:id}}).success).toBe(true);
    for (const bad of [
      raw, {...raw,selection:{action:'REPLACE_PENDING'}},
      {...raw,selection:{action:'RECORD_IF_NONE',expectedSelectionToken:id}},
      {...raw,selection:{action:'RECORD_IF_NONE'},sourceId:id},
      {...raw,selection:{action:'RECORD_IF_NONE'},mode:'FIRST_GOAL_BASELINE'},
      {...raw,selection:{action:'RECORD_IF_NONE'},content:'  '},
    ]) {
      expect(CreateCaseMessageRequest.safeParse(bad).success).toBe(false);
    }
  });

  it('provides exactly a read-only authenticated receipt projection and requires the original key', () => {
    const path = spec.paths[`${PATH}/initial-statement-receipt`];
    expect(Object.keys(path)).toEqual(['get']);
    expect(path.get.operationId).toBe('getInitialProblemStatementReceipt');
    expect(path.get.security).toEqual([{ bearerAuth: [] }]);
    expect(path.get.requestBody).toBeUndefined();
    expect(path.get.parameters.map(resolveParameter)).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Idempotency-Key', required: true, in: 'header' }),
    ]));
    const schema = schemaOf(path.get, '200');
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(['receipt']);
    expect(schema.properties.receipt.anyOf).toContainEqual({ type: 'null' });
    expect(Object.keys(schema.properties.receipt.anyOf[0].properties).sort()).toEqual(['caseId', 'id', 'recordedAt']);
  });

  it('preserves the exact legacy receipt and exposes a strict terminal dialogue receipt without content', () => {
    const operation = spec.paths[PATH].post;
    const schema = schemaOf(operation, '201');
    expect(schema.anyOf).toHaveLength(2);
    const [legacy, dialogue] = schema.anyOf.map(resolveRef);
    expect(legacy.additionalProperties).toBe(false);
    expect(Object.keys(legacy.properties ?? {}).sort()).toEqual(['caseId', 'id', 'recordedAt']);
    expect(dialogue.additionalProperties).toBe(false);
    expect(Object.keys(dialogue.properties ?? {}).sort()).toEqual([
      'error_code', 'message_id', 'persisted', 'run_id', 'state',
    ]);
    expect(dialogue.properties.state.const).toBe('FAILED');
    expect(dialogue.properties.error_code.const).toBe('DIALOGUE_RUNTIME_UNAVAILABLE');
    expect(JSON.stringify(schema)).not.toContain('content');
    expect(operation.responses['201'].headers.Location.schema.format).toBe('uri-reference');

    const runPath = spec.paths['/api/v1/ai-runs/{id}'];
    expect(Object.keys(runPath)).toEqual(['get']);
    expect(runPath.get.security).toEqual([{ bearerAuth: [] }]);
    expect(schemaOf(runPath.get, '200')).toEqual(dialogue);
  });

  it('mechanically fixes the error codes and the 404 / 409 oneOf sets', () => {
    const op = spec.paths[PATH].post;
    expect(literalCodes(schemaOf(op, '401'))).toEqual(['UNAUTHENTICATED']);
    expect(literalCodes(schemaOf(op, '409')).sort()).toEqual([
      'A2001_FIRST_ANSWER_UNAVAILABLE',
      'CASE_PHASE_CONFLICT',
      'CURRENT_FAMILY_AMBIGUOUS',
      'IDEMPOTENCY_PAYLOAD_MISMATCH',
      'INITIAL_STATEMENT_ALREADY_RECORDED',
      'INITIAL_STATEMENT_RECHECK_REQUIRED',
      'INITIAL_STATEMENT_START_NOT_CREATED',
    ]);
    expect(literalCodes(schemaOf(op, '422'))).toEqual(['VALIDATION_ERROR']);
    expect(literalCodes(schemaOf(op, '500'))).toEqual(['INTERNAL_ERROR']);
    expect(literalCodes(schemaOf(op, '404')).sort()).toEqual([
      'CASE_NOT_FOUND',
      'CURRENT_FAMILY_NOT_FOUND',
    ]);
    expect(Object.keys(op.responses).sort()).toEqual([
      '201', '401', '404', '409', '422', '500',
    ]);
  });

  it('exposes no generic Evidence / FACT route', () => {
    for (const forbidden of [
      '/api/v1/assertions',
      '/api/v1/observations',
      '/api/v1/evidence',
      '/api/v1/cases/{id}/assertions',
      '/api/v1/cases/{id}/observations',
      '/api/v1/cases/{id}/evidence',
      '/api/v1/cases/{id}/facts',
    ]) {
      expect(spec.paths[forbidden], forbidden).toBeUndefined();
    }
    for (const [path, item] of Object.entries<any>(spec.paths)) {
      expect(path.toLowerCase(), path).not.toMatch(
        /\/(?:facts?|evidence|assertions?|observations?)(?:\/|$)/
      );
      for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
        const operation = item[method];
        if (!operation) continue;
        const operationId = String(operation.operationId ?? '');
        expect(operationId, `${method} ${path}`).not.toMatch(
          /^(?:create|record|update|delete|list|get)(?:Fact|Evidence|Assertion|Observation)/
        );
      }
    }
  });
});
