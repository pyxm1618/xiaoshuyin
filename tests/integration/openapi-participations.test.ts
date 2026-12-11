import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const spec = JSON.parse(
  readFileSync(join(process.cwd(), 'packages/generated/openapi.json'), 'utf-8')
);

describe('Generated OpenAPI — Slice 4 participation surface', () => {
  it('exposes the eight approved participation operations', () => {
    const operations: string[] = [];
    for (const [path, item] of Object.entries(spec.paths as Record<string, any>)) {
      if (!path.includes('participation')) continue;
      for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
        if ((item as any)[method]) operations.push(`${method.toUpperCase()} ${path}`);
      }
    }
    expect(operations.sort()).toEqual([
      'GET /api/v1/participation-invites/{token}',
      'GET /api/v1/participations/self/active',
      'GET /api/v1/participations/{id}',
      'POST /api/v1/cases/{id}/participation-invites',
      'POST /api/v1/participation-invites/{token}/accept',
      'POST /api/v1/participations/{id}/decline',
      'POST /api/v1/participations/{id}/responses',
      'POST /api/v1/participations/{id}/withdraw',
    ]);
  });

  it('documents only authenticated own ACTIVE identifiers and private caching', () => {
    const operation = spec.paths['/api/v1/participations/self/active'].get;
    expect(operation.operationId).toBe('listOwnActiveParticipationIds');
    expect(operation.security).toEqual([{ bearerAuth: [] }]);
    expect(operation.parameters).toBeUndefined();
    expect(operation.requestBody).toBeUndefined();
    expect(Object.keys(operation.responses).sort()).toEqual(['200', '401', '500']);
    expect(operation.responses['200'].headers).toEqual({
      'Cache-Control': { required: true, schema: { type: 'string', const: 'private, no-store' } },
    });
    expect(operation.responses['200'].content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/OwnActiveParticipationIdsResponse',
    });
    expect(spec.components.schemas.OwnActiveParticipationIdsResponse).toMatchObject({
      type: 'object', additionalProperties: false, required: ['participationIds'],
      properties: { participationIds: { type: 'array', items: { type: 'string', format: 'uuid' } } },
    });
    expect(Object.keys(spec.components.schemas.OwnActiveParticipationIdsResponse.properties)).toEqual(['participationIds']);
  });

  it('formalizes each participant’s own response without widening authority', () => {
    const operation = (spec.paths as Record<string, any>)['/api/v1/participations/{id}/responses']?.post;
    expect(operation).toBeDefined();
    expect(operation.operationId).toBe('createParticipationResponse');
    expect(operation.security).toEqual([{ bearerAuth: [] }]);
    expect(operation.parameters).toEqual([
      { $ref: '#/components/parameters/ParticipationIdPath' },
      expect.objectContaining({
        name: 'Idempotency-Key',
        in: 'header',
        required: false,
        schema: { type: 'string', minLength: 8, maxLength: 128 },
      }),
    ]);
    expect(operation.description).toMatch(/Idempotency-Key.*idempotencyKey.*header takes precedence.*422/);
    expect(operation.responses['201'].description).toBe('Participant’s own response recorded');
    expect(spec.components.schemas.CreateParticipationResponseRequest.required).toEqual(['content']);
    expect(spec.components.schemas.CreateParticipationResponseRequest.properties.idempotencyKey)
      .toMatchObject({ type: 'string', minLength: 8, maxLength: 128 });
    expect(operation.requestBody.content['application/json'].schema).toEqual({
      oneOf: [
        { $ref: '#/components/schemas/CreateParticipationResponseRequest' },
        { $ref: '#/components/schemas/GoalResponsibilityParticipationRequest' },
      ],
    });
    expect(operation.responses['201'].content['application/json'].schema).toEqual({
      oneOf: [
        { $ref: '#/components/schemas/ParticipationResponseDto' },
        { $ref: '#/components/schemas/GoalResponsibilityParticipationReceipt' },
      ],
    });
    expect(Object.keys(operation.responses).sort()).toEqual([
      '201', '401', '403', '404', '409', '422',
    ]);
    expect(spec.components.schemas.CreateParticipationResponseRequest.additionalProperties).toBe(false);
    expect(spec.components.schemas.ParticipationResponseDto.additionalProperties).toBe(false);
    expect(Object.keys(spec.components.schemas.ParticipationResponseDto.properties).sort()).toEqual([
      'authorPersonId', 'caseId', 'content', 'createdAt', 'id', 'participationId',
    ]);
  });

  it('documents only the finite strict Goal responsibility requests and receipts', () => {
    const { schemas } = spec.components;
    const requestArms = schemas.GoalResponsibilityParticipationRequest.oneOf;
    const receiptArms = schemas.GoalResponsibilityParticipationReceipt.oneOf;
    const receiptFields = [
      'operation', 'participationId', 'goalId', 'basisGoalVersion', 'assertionId', 'recordedAt',
    ];

    expect(requestArms).toHaveLength(2);
    expect(receiptArms).toHaveLength(2);

    for (const [arm, operation, required, optional] of [
      [requestArms[0], 'CONFIRM_GOAL_RESPONSIBILITY',
        ['operation', 'goalId', 'goalVersion', 'expectedCaseVersion', 'responsibility'], ['idempotencyKey']],
      [requestArms[1], 'RETRACT_GOAL_RESPONSIBILITY', ['operation', 'assertionId'], ['idempotencyKey']],
      [receiptArms[0], 'CONFIRM_GOAL_RESPONSIBILITY', receiptFields, []],
      [receiptArms[1], 'RETRACT_GOAL_RESPONSIBILITY', [...receiptFields, 'retractedAssertionId'], []],
    ] as const) {
      expect(arm.additionalProperties).toBe(false);
      expect(arm.properties.operation.const).toBe(operation);
      expect([...arm.required].sort()).toEqual([...required].sort());
      expect(Object.keys(arm.properties).sort()).toEqual([...required, ...optional].sort());
    }
  });

  it('does not expose generic participant management routes', () => {
    const paths = Object.keys(spec.paths);
    expect(paths.some((p) => p.endsWith('/participants'))).toBe(false);
  });

  it('keeps the frozen state enum', () => {
    expect(spec.components.schemas.CaseParticipationState.enum).toEqual([
      'PENDING', 'ACTIVE', 'DECLINED', 'EXPIRED', 'WITHDRAWN',
    ]);
  });

  it('create/accept/decline/withdraw requests are strict', () => {
    for (const name of [
      'CreateParticipationInviteRequest',
      'AcceptParticipationRequest',
      'DeclineParticipationRequest',
      'WithdrawParticipationRequest',
    ]) {
      expect(spec.components.schemas[name].additionalProperties, name).toBe(false);
    }
  });

  it('public invite projection excludes private identifiers', () => {
    const schema = spec.components.schemas.ParticipationInvitePublicView;
    expect(Object.keys(schema.properties).sort()).toEqual([
      'expiresAt', 'notice', 'participationId', 'state',
    ]);
    for (const field of ['personId', 'caseId', 'familyId', 'guardianPersonId', 'ageBand', 'consent']) {
      expect(schema.properties[field]).toBeUndefined();
    }
  });
});
