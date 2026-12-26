import { describe, expect, it } from 'vitest';
import * as schemas from '../../packages/contracts/src/case-recurrence-schemas.js';

describe('frozen case recurrence DTOs', () => {
  it('requires a standalone explicit recurrence intent', () => {
    expect(schemas.CreateCaseRecurrenceRequest.safeParse({ intent: 'CREATE_RECURRENCE' }).success).toBe(true);
    for (const body of [{}, { intent: 'REOPEN' }, { intent: 'CREATE_RECURRENCE', targetPersonId: 'other' }]) {
      expect(schemas.CreateCaseRecurrenceRequest.safeParse(body).success).toBe(false);
    }
  });

  it('limits the receipt to linked identities and creation-time values', () => {
    const receipt = {
      sourceCaseId: '1f3ff18d-5528-42f8-afc8-c820b8cda876',
      caseId: 'b6c42527-9c8b-47c8-bd31-4c4fe6fdc10d',
      caseVersionAtCreation: 1,
      primaryAtCreation: false,
    };
    expect(schemas.CreateCaseRecurrenceReceipt.parse(receipt)).toEqual(receipt);
    for (const body of [
      { ...receipt, sourceCaseId: 'bad' },
      { ...receipt, caseVersionAtCreation: 2 },
      { ...receipt, primaryAtCreation: 'false' },
      { ...receipt, phase: 'INTAKE' },
    ]) {
      expect(schemas.CreateCaseRecurrenceReceipt.safeParse(body).success).toBe(false);
    }
  });

  it('keeps masked resource errors bounded to the public DTO', () => {
    const masked = { code: 'CASE_NOT_FOUND', message: 'Case not found' };
    expect(schemas.CaseRecurrenceNotFound.parse(masked)).toEqual(masked);
    expect(schemas.CaseRecurrenceNotFound.safeParse({ ...masked, code: 'FORBIDDEN' }).success).toBe(false);
    expect(schemas.CaseRecurrenceError.safeParse({ ...masked, cause: 'storage' }).success).toBe(false);
  });
});

it('publishes exactly one POST and requires intent, source version and idempotency key', async () => {
  const { readFile } = await import('node:fs/promises');
  const spec = JSON.parse(await readFile(new URL('../../packages/generated/openapi.json', import.meta.url), 'utf8'));
  const route = spec.paths['/api/v1/cases/{id}/recurrences'];
  expect(Object.keys(route).sort()).toEqual(['get','post']);
  expect(route.get.operationId).toBe('getOwnCaseRecurrenceSource');
  expect(route.post.operationId).toBe('createCaseRecurrence');
  expect(route.post.security).toEqual([{ bearerAuth: [] }]);
  expect(route.post.parameters).toEqual([
    { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
    { name: 'If-Match', in: 'header', required: true, schema: { type: 'string', pattern: '^"case-v[1-9][0-9]{0,9}"$' } },
    { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 8, maxLength: 128 } },
  ]);
  expect(route.post.requestBody.required).toBe(true);
  expect(Object.keys(route.post.responses).sort()).toEqual(['201', '401', '404', '409', '422', '500', '503']);
  for (const response of Object.values(route.post.responses) as Array<{ headers: Record<string, unknown> }>) {
    expect(response.headers['Cache-Control']).toEqual({ required: true, schema: { type: 'string', const: 'no-store' } });
  }
});

it('limits the SOURCE read to precisely the caller-visible old-case reference', () => {
  const read = {view:'SOURCE',sourceCaseId:'1f3ff18d-5528-42f8-afc8-c820b8cda876'};
  expect(schemas.CaseRecurrenceSourceReceipt.parse(read)).toEqual(read);
  for (const value of [{...read,sourceCaseId:null},{...read,view:'FAMILY'},{...read,history:'text'}]) {
    expect(schemas.CaseRecurrenceSourceReceipt.safeParse(value).success).toBe(false);
  }
  expect(schemas.CaseRecurrenceSourceQuery.parse({view:'SOURCE'})).toEqual({view:'SOURCE'});
  for (const value of [{}, {view:['SOURCE','SOURCE']},{view:'SOURCE',familyId:read.sourceCaseId}]) {
    expect(schemas.CaseRecurrenceSourceQuery.safeParse(value).success).toBe(false);
  }
});
