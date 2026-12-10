import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const openApi = JSON.parse(readFileSync('packages/generated/openapi.json', 'utf8'));

describe('Slice 36 Case closure contract', () => {
  it('publishes one authenticated closure operation with a strict request and limited receipt', () => {
    const operation = openApi.paths['/api/v1/cases/{id}/close']?.post;
    expect(operation?.operationId).toBe('closeCase');
    expect(operation.security).toEqual([{ bearerAuth: [] }]);
    expect(operation.parameters).toEqual([
      { $ref: '#/components/parameters/CaseId' },
      { $ref: '#/components/parameters/IfMatchCaseVersionHeader' },
      { $ref: '#/components/parameters/IdempotencyKeyHeader' },
    ]);
    expect(Object.keys(operation.responses).sort()).toEqual(['200', '401', '404', '409', '422', '500']);
    expect(Object.keys(operation.responses['200'].headers).sort()).toEqual(['Cache-Control', 'ETag']);
    expect(openApi.components.schemas.CloseCaseRequest).toMatchObject({
      required: ['reason'], additionalProperties: false,
      properties: { reason: { const: 'USER_WITHDREW' } },
    });
    const receipt = openApi.components.schemas.CloseCaseReceipt;
    expect(receipt.additionalProperties).toBe(false);
    expect(Object.keys(receipt.properties).sort()).toEqual([
      'caseId', 'caseVersion', 'closedAt', 'closureReason', 'phase', 'status',
    ]);
    expect(receipt.properties.phase.const).toBe('CLOSED');
    expect(receipt.properties.status.const).toBe('CLOSED');
  });
});
