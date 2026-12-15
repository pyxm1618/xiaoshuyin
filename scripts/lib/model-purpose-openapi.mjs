import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';

const { z } = createRequire(new URL('../../packages/contracts/package.json', import.meta.url))('zod');
const scalar = (schema) => {
  const { $schema, ...json } = z.toJSONSchema(schema, { target: 'draft-2020-12' });
  return json;
};

// Only expand frozen local references and the library's two standard scalar patterns.
function expand(spec, node) {
  if (Array.isArray(node)) return node.map((value) => expand(spec, value));
  if (!node || typeof node !== 'object') return node;
  if (node.$ref?.startsWith('./identity-family-api.openapi.yaml#'))
    return { $ref: node.$ref.slice(node.$ref.indexOf('#')) };
  if (node.$ref) return expand(spec, spec.components.schemas[node.$ref.split('/').at(-1)]);
  if (node.format === 'date-time' && node['x-utc-precision'] === 6)
    return scalar(z.iso.datetime({ precision: 6 }));
  if (node.format === 'date-time') return scalar(z.iso.datetime({ offset: true }));
  if (node.format === 'uuid' && node.type === 'string') return scalar(z.string().uuid());
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, expand(spec, value)]));
}

function requireEqual(actual, expected, part) {
  if (!isDeepStrictEqual(actual, expected)) throw new Error('A2001 model-purpose differs: ' + part);
}

// Validate both sides of each union before handing the untouched guardian side
// to the original full operation/status/schema checks.
export function checkModelConsent(generated, delta, guardian, discovery) {
  const path = '/api/v1/consents';
  const revokePath = path + '/{id}/revoke';
  const schema = (value) => value.content['application/json'].schema;
  requireEqual(generated.paths[path].post, expand(delta, delta.paths[path].post), 'choice');
  for (const [url, method] of [
    [path, 'get'],
    [revokePath, 'post'],
  ]) {
    const op = generated.paths[url][method];
    const expected = delta.paths[url][method];
    const legacy = guardian.paths[url][method];
    requireEqual(op.operationId, expected.operationId, method);
    requireEqual(op.security, expected.security, method + ' auth');
    if (method === 'get') {
      const history = discovery.paths[path].get;
      requireEqual(history.parameters.slice(0, 2), expected.parameters.slice(0, 2), 'case and purpose');
      requireEqual(op.description, history.description, 'query exclusivity');
      requireEqual(op.parameters, [...expected.parameters, history.parameters[2]], 'query');
      delete op.parameters;
    } else {
      const body = schema(op.requestBody);
      requireEqual(
        body,
        { oneOf: [schema(legacy.requestBody), expand(delta, schema(expected.requestBody))] },
        'withdrawal',
      );
      op.requestBody.content['application/json'].schema = body.oneOf[0];
    }
    for (const status of ['400', '404']) {
      requireEqual(op.responses[status], expand(delta, expected.responses[status]), method + ' ' + status);
      delete op.responses[status];
    }
    const result = schema(op.responses['200']);
    requireEqual(
      result,
      {
        oneOf: [
          schema(legacy.responses['200']),
          expand(delta, schema(expected.responses['200'])),
          ...(method === 'get'
            ? [expand(discovery, schema(discovery.paths[path].get.responses['200']))]
            : []),
        ],
      },
      method + ' view',
    );
    op.responses['200'].content['application/json'].schema = result.oneOf[0];
  }
}
