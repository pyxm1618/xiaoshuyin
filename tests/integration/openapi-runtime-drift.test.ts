/**
 * MEDIUM-01 guard — runtime Fastify route response status set must equal the
 * generated OpenAPI status set for every Case operation.
 *
 * This captures real route schemas through the real `buildApp` registration
 * path (Fastify `onRoute`), not source-text search: any future runtime response
 * status added/removed without a matching generated contract change fails here.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp } from '../../apps/server/api/src/app.js';
import { buildOpenApiDocument } from '../../apps/server/api/src/openapi-spec.js';
import { CompleteDigitalUseNodeRecheckRequest } from '@xiaoshuyin/contracts';

const spec = JSON.parse(
  readFileSync(join(process.cwd(), 'packages/generated/openapi.json'), 'utf-8')
);

const CASE_OPERATIONS: Record<string, string> = {
  'POST /api/v1/cases': '/api/v1/cases',
  'GET /api/v1/cases': '/api/v1/cases',
  'GET /api/v1/cases/:id': '/api/v1/cases/{id}',
  'GET /api/v1/cases/:id/return-summary': '/api/v1/cases/{id}/return-summary',
  'POST /api/v1/cases/:id/messages': '/api/v1/cases/{id}/messages',
  'GET /api/v1/cases/:id/goals/current': '/api/v1/cases/{id}/goals/current',
  'POST /api/v1/cases/:id/goals': '/api/v1/cases/{id}/goals',
  'POST /api/v1/cases/:id/switch-primary': '/api/v1/cases/{id}/switch-primary',
  'GET /api/v1/cases/:id/digital-use/contract/current':
    '/api/v1/cases/{id}/digital-use/contract/current',
  'GET /api/v1/cases/:id/digital-use/contract/current/versions':
    '/api/v1/cases/{id}/digital-use/contract/current/versions',
  'POST /api/v1/cases/:id/scene/nodes/:nodeCode/responses':
    '/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses',
};

describe('Runtime route status == generated OpenAPI status (MEDIUM-01)', () => {
  it('B04-38-C publishes a non-any A1001 input component without narrowing generic responses', () => {
    const current = buildOpenApiDocument();
    const schema = current.components.schemas['A1001Response'] as any;
    expect(schema).toBeDefined();
    expect(schema).toEqual(spec.components.schemas.A1001Response);
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(['devices', 'purposeDurations', 'functionalImpact']);
    expect(schema.properties.devices).toMatchObject({ type: 'array', minItems: 1 });
    expect(schema.properties.devices.items.enum).toEqual([
      'PHONE', 'TABLET', 'COMPUTER', 'GAME_CONSOLE_OR_DEVICE', 'OTHER_RELATED_DIGITAL_DEVICE',
    ]);
    const duration = schema.properties.purposeDurations.properties.learningResearchHomework;
    expect(duration.anyOf[0]).toMatchObject({
      required: ['state', 'minutesPerDay', 'certainty'], additionalProperties: false,
      properties: { minutesPerDay: { minimum: 0, maximum: 1440 }, certainty: { enum: ['EXACT', 'ESTIMATE'] } },
    });
    expect(duration.anyOf[1]).toMatchObject({
      required: ['state'], additionalProperties: false,
      properties: { state: { enum: ['UNKNOWN', 'NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE'] } },
    });
    const body = (current.paths as any)['/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses']
      .post.requestBody.content['application/json'].schema;
    const published = spec.paths['/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses']
      .post.requestBody.content['application/json'].schema;
    expect(body).toEqual(published);
    expect(body.anyOf).toHaveLength(4);
    expect(body.anyOf[0].not).toEqual({
      properties: {
        response: { anyOf: [
          { required: ['action'], properties: { action: { enum: ['EXECUTION_FEEDBACK', 'CONTINUE_AFTER_ADVICE', 'RECHECK_PROBLEM_FORMULATION'] } } },
          { required: ['expectedFormulationId'] },
          { required: ['expectedFormulationVersion'] },
          { required: ['manualReviewAction'] },
        ] },
      },
    });
    const { $schema: _recheckDialect, ...recheck } = CompleteDigitalUseNodeRecheckRequest
      .toJSONSchema({ io: 'input', target: 'draft-2020-12', unrepresentable: 'any' });
    expect(body.anyOf[3]).toEqual(recheck);
    expect(body.anyOf[3].additionalProperties).toBe(false);
    expect(body.anyOf[3].properties.response.additionalProperties).toBe(false);
    expect(body.anyOf[1].properties.response).toEqual(spec.components.schemas.A4011FeedbackRequest);
    const generic = body.anyOf[0].properties.response;
    expect(generic).toEqual({ type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} });
    const afterAdvice = body.anyOf[2];
    expect(afterAdvice.type).toBe('object');
    expect(afterAdvice.required).toEqual([
      'targetPersonId', 'expectedCaseVersion', 'expectedNodeRevision',
      'expectedScenePackageVersion', 'response',
    ]);
    expect(afterAdvice.additionalProperties).toBe(false);
    expect(Object.keys(afterAdvice.properties).sort()).toEqual([
      'expectedCaseVersion', 'expectedNodeRevision', 'expectedScenePackageVersion',
      'response', 'targetPersonId',
    ]);
    expect(afterAdvice.properties.expectedScenePackageVersion).toEqual({ type: 'string', const: 'v1' });
    expect(afterAdvice.properties.response).toEqual({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'CONTINUE_AFTER_ADVICE' },
        choice: { type: 'string', const: 'CONTINUE_DIGITAL_USE' },
        expectedAdviceRevision: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
      required: ['action', 'choice', 'expectedAdviceRevision'],
      additionalProperties: false,
    });
  });
  it('aligns the child confirmation query and optional Case version with the live route schema', async () => {
    let versionsSchema: { querystring: { safeParse: (value: unknown) => { success: boolean } },
      response: Record<number, { toJSONSchema: (options: { target: 'draft-2020-12' }) => any }> } | undefined;
    const path = '/api/v1/cases/{id}/digital-use/contract/current/versions';
    const app = await buildApp({
      onRoute(route) {
        if (route.method === 'GET' && route.url === path.replace('{id}', ':id')) {
          versionsSchema = route.schema as typeof versionsSchema;
        }
      },
    });
    await app.ready();
    try {
      expect(versionsSchema).toBeDefined();
      const query = versionsSchema!.querystring;
      expect(query.safeParse({}).success).toBe(true);
      expect(query.safeParse({ include: 'CHILD_CONFIRMATION_CONTEXT' }).success).toBe(true);
      expect(query.safeParse({ include: ['CHILD_CONFIRMATION_CONTEXT', 'CHILD_CONFIRMATION_CONTEXT'] }).success).toBe(false);
      expect(query.safeParse({ include: 'INVALID' }).success).toBe(false);
      const runtime = versionsSchema!.response[200]!.toJSONSchema({ target: 'draft-2020-12' });
      const contract = spec.components.schemas.PhoneUseContractCurrentVersionsResponse;
      expect(runtime.required).toEqual(contract.required);
      expect(runtime.properties.expectedCaseVersion).toEqual(contract.properties.expectedCaseVersion);
    } finally {
      await app.close();
    }
  });

  it('Case operations stay mechanically aligned', async () => {
    const captured = new Map<string, string[]>();

    const app = await buildApp({
      onRoute: (route: any) => {
        const schema = route?.schema as { response?: Record<string, unknown> } | undefined;
        if (!schema?.response) return;
        const methods = Array.isArray(route.method)
          ? route.method
          : String(route.method).split(',');
        const statuses = Object.keys(schema.response).sort();
        for (const method of methods) {
          const normalized = String(method).trim().toUpperCase();
          if (normalized === 'HEAD') continue;
          captured.set(`${normalized} ${route.url}`, statuses);
        }
      },
    });

    await app.ready();
    try {
      const caseEntries = [...captured.entries()].filter(([key]) =>
        Object.hasOwn(CASE_OPERATIONS, key)
      );
      expect(caseEntries.map(([key]) => key).sort()).toEqual(
        Object.keys(CASE_OPERATIONS).sort()
      );

      for (const [routeKey, openapiPath] of Object.entries(CASE_OPERATIONS)) {
        const [method] = routeKey.split(' ');
        const operation = spec.paths[openapiPath]?.[method.toLowerCase()];
        expect(operation, `generated operation missing: ${routeKey}`).toBeDefined();
        expect(
          captured.get(routeKey),
          `response status drift: runtime ${routeKey} vs generated openapi.json`
        ).toEqual(Object.keys(operation.responses).sort());
      }
    } finally {
      await app.close();
    }
  });

  it('Participation operations stay mechanically aligned', async () => {
    const PARTICIPATION_OPERATIONS: Record<string, string> = {
      'POST /api/v1/participations/:id/responses':
        '/api/v1/participations/{id}/responses',
      'POST /api/v1/participations/:id/decline':
        '/api/v1/participations/{id}/decline',
      'POST /api/v1/participations/:id/withdraw':
        '/api/v1/participations/{id}/withdraw',
      'GET /api/v1/participations/self/active': '/api/v1/participations/self/active',
      'GET /api/v1/participations/:id': '/api/v1/participations/{id}',
    };

    const captured = new Map<string, string[]>();
    const app = await buildApp({
      onRoute: (route: any) => {
        const schema = route?.schema as { response?: Record<string, unknown> } | undefined;
        if (!schema?.response) return;
        const methods = Array.isArray(route.method)
          ? route.method
          : String(route.method).split(',');
        const statuses = Object.keys(schema.response).sort();
        for (const method of methods) {
          const normalized = String(method).trim().toUpperCase();
          if (normalized === 'HEAD') continue;
          captured.set(`${normalized} ${route.url}`, statuses);
        }
      },
    });

    await app.ready();
    try {
      const entries = [...captured.entries()].filter(([key]) =>
        Object.hasOwn(PARTICIPATION_OPERATIONS, key)
      );
      expect(entries.map(([key]) => key).sort()).toEqual(
        Object.keys(PARTICIPATION_OPERATIONS).sort()
      );

      for (const [routeKey, openapiPath] of Object.entries(PARTICIPATION_OPERATIONS)) {
        const [method] = routeKey.split(' ');
        const operation = spec.paths[openapiPath]?.[method.toLowerCase()];
        expect(operation, `generated operation missing: ${routeKey}`).toBeDefined();
        expect(
          captured.get(routeKey),
          `response status drift: runtime ${routeKey} vs generated openapi.json`
        ).toEqual(Object.keys(operation.responses).sort());
      }
    } finally {
      await app.close();
    }
  });
});
