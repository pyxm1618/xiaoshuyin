import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { A2001_SEAM_VERSIONS, taskSourceRef, type TaskSourceRef } from './contracts.js';

const label = z.string().max(80).regex(/^[a-z][a-z0-9_]*$/);
const candidateEnvelope = z.strictObject({
  candidate: z.strictObject({
    candidate_action: label,
    risk: z.strictObject({ level: label, signals: z.array(label).max(32) }),
    missing_evidence: z.array(label).max(32),
    proposed_assertions: z.tuple([]),
    response_policy: z.strictObject({ mode: label, streaming_allowed: z.boolean() }),
  }),
  sourceRefs: z.array(taskSourceRef).max(64)
    .refine(refs => new Set(refs.map(ref => ref.id)).size === refs.length),
});

type CandidateVocabulary = {
  actions: readonly string[];
  riskLevels: readonly string[];
  signals: readonly string[];
  evidence: readonly string[];
  responseModes: readonly string[];
};

export function validateTaskCandidate(
  raw: unknown,
  vocabulary: CandidateVocabulary,
  authorizedRefs: readonly TaskSourceRef[],
  requiredRefs: readonly TaskSourceRef[],
) {
  const parsed = candidateEnvelope.safeParse(raw);
  const invalid = { status: 'INVALID' } as const;
  if (!parsed.success) return invalid;

  const { candidate, sourceRefs } = parsed.data;
  if (!vocabulary.actions.includes(candidate.candidate_action) ||
      !vocabulary.riskLevels.includes(candidate.risk.level) ||
      !vocabulary.responseModes.includes(candidate.response_policy.mode) ||
      candidate.risk.signals.some(signal => !vocabulary.signals.includes(signal)) ||
      candidate.missing_evidence.some(evidence => !vocabulary.evidence.includes(evidence))) {
    return invalid;
  }

  const allowedVersions = new Map(authorizedRefs.map(ref => [ref.id, ref.version]));
  const actualVersions = new Map(sourceRefs.map(ref => [ref.id, ref.version]));
  if (allowedVersions.size !== authorizedRefs.length ||
      sourceRefs.some(ref => allowedVersions.get(ref.id) !== ref.version) ||
      requiredRefs.some(ref => actualVersions.get(ref.id) !== ref.version)) return invalid;
  return { status: 'VALID' as const, candidate, sourceRefs };
}

export const A2001_CANDIDATE_VOCABULARY: CandidateVocabulary = Object.freeze({
  actions: Object.freeze(['general_advice', 'continue_digital_use', 'other_content', 'unclear', 'reply_declined']),
  riskLevels: Object.freeze(['not_assessed']),
  signals: Object.freeze([]),
  evidence: Object.freeze(['answer_intent']),
  responseModes: Object.freeze(['candidate_only']),
});

export const A2001_GENERATION_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:xiaoshuyin:extract_evidence:a2001-reply-intent:envelope:content-v3',
  title: 'extract_evidence A2001 reply intent acceptance content v3',
  type: 'object',
  additionalProperties: false,
  required: ['candidate', 'sourceRefs'],
  properties: {
    candidate: {
      type: 'object',
      additionalProperties: false,
      required: ['candidate_action', 'risk', 'missing_evidence', 'proposed_assertions', 'response_policy'],
      properties: {
        candidate_action: {
          type: 'string',
          enum: ['general_advice', 'continue_digital_use', 'other_content', 'unclear', 'reply_declined'],
        },
        risk: {
          type: 'object',
          additionalProperties: false,
          required: ['level', 'signals'],
          properties: {
            level: { type: 'string', const: 'not_assessed' },
            signals: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 0 },
          },
        },
        missing_evidence: {
          type: 'array',
          items: { type: 'string', enum: ['answer_intent'] },
          minItems: 0,
          maxItems: 1,
        },
        proposed_assertions: {
          type: 'array',
          items: { type: 'string' },
          minItems: 0,
          maxItems: 0,
        },
        response_policy: {
          type: 'object',
          additionalProperties: false,
          required: ['mode', 'streaming_allowed'],
          properties: {
            mode: { type: 'string', const: 'candidate_only' },
            streaming_allowed: { type: 'boolean', const: false },
          },
        },
      },
      allOf: [
        {
          if: {
            required: ['candidate_action'],
            properties: { candidate_action: { const: 'unclear' } },
          },
          then: { properties: { missing_evidence: { const: ['answer_intent'] } } },
          else: { properties: { missing_evidence: { const: [] } } },
        },
      ],
    },
    sourceRefs: {
      type: 'array',
      items: { $ref: '#/$defs/sourceRef' },
      minItems: 2,
      maxItems: 3,
    },
  },
  $defs: {
    sourceIdentity: {
      type: 'string',
      minLength: 1,
      maxLength: 128,
      pattern: '^[A-Za-z0-9][A-Za-z0-9._:/-]*$',
      not: {
        anyOf: [
          { pattern: '^[Uu][Nn][Kk][Nn][Oo][Ww][Nn]$' },
          { pattern: '^[Uu][Nn][Aa][Vv][Aa][Ii][Ll][Aa][Bb][Ll][Ee]$' },
          { pattern: '^[Nn][Oo][Tt]_[Aa][Pp][Pp][Ll][Ii][Cc][Aa][Bb][Ll][Ee]$' },
        ],
      },
    },
    sourceRef: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'version'],
      properties: {
        id: { $ref: '#/$defs/sourceIdentity' },
        version: { $ref: '#/$defs/sourceIdentity' },
      },
    },
  },
} as const;

export const A2001_ACCEPTANCE_SCHEMA = {
  ...A2001_GENERATION_SCHEMA,
  properties: {
    ...A2001_GENERATION_SCHEMA.properties,
    candidate: {
      ...A2001_GENERATION_SCHEMA.properties.candidate,
      properties: {
        ...A2001_GENERATION_SCHEMA.properties.candidate.properties,
        missing_evidence: {
          ...A2001_GENERATION_SCHEMA.properties.candidate.properties.missing_evidence,
          uniqueItems: true,
        },
      },
    },
    sourceRefs: {
      ...A2001_GENERATION_SCHEMA.properties.sourceRefs,
      uniqueItems: true,
    },
  },
} as const;

const generationDigest = createHash('sha256')
  .update(JSON.stringify(A2001_GENERATION_SCHEMA, null, 2) + '\n')
  .digest('hex');
if (generationDigest !== A2001_SEAM_VERSIONS.generationSchemaSha256) {
  throw new Error(`A2001 generation schema digest mismatch: ${generationDigest}`);
}

/** Reject JSON text with duplicate object property keys at any nesting level. */
export function hasDuplicateJsonProperty(jsonText: string): boolean {
  let index = 0;
  const length = jsonText.length;
  const skipWs = () => {
    while (index < length) {
      const ch = jsonText[index];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') index += 1;
      else break;
    }
  };
  const parseString = (): string => {
    if (jsonText[index] !== '"') throw new Error('Expected string');
    index += 1;
    let out = '';
    while (index < length) {
      const ch = jsonText[index++]!;
      if (ch === '"') return out;
      if (ch === '\\') {
        if (index >= length) throw new Error('Unterminated escape');
        const esc = jsonText[index++]!;
        if (esc === 'u') {
          const hex = jsonText.slice(index, index + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error('Bad unicode escape');
          out += String.fromCharCode(Number.parseInt(hex, 16));
          index += 4;
        } else if (esc === '"' || esc === '\\' || esc === '/' || esc === 'b' ||
                   esc === 'f' || esc === 'n' || esc === 'r' || esc === 't') {
          const map: Record<string, string> = {
            '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t',
          };
          out += map[esc]!;
        } else {
          throw new Error('Bad escape');
        }
      } else {
        if (ch.charCodeAt(0) < 0x20) throw new Error('Unescaped control char');
        out += ch;
      }
    }
    throw new Error('Unterminated string');
  };
  const parseValue = (): void => {
    skipWs();
    if (index >= length) throw new Error('Unexpected EOF');
    const ch = jsonText[index]!;
    if (ch === '{') {
      index += 1;
      skipWs();
      const keys = new Set<string>();
      if (jsonText[index] === '}') {
        index += 1;
        return;
      }
      while (true) {
        skipWs();
        const key = parseString();
        if (keys.has(key)) throw new Error('Duplicate JSON property');
        keys.add(key);
        skipWs();
        if (jsonText[index++] !== ':') throw new Error('Expected colon');
        parseValue();
        skipWs();
        if (jsonText[index] === '}') {
          index += 1;
          return;
        }
        if (jsonText[index++] !== ',') throw new Error('Expected comma');
      }
    }
    if (ch === '[') {
      index += 1;
      skipWs();
      if (jsonText[index] === ']') {
        index += 1;
        return;
      }
      while (true) {
        parseValue();
        skipWs();
        if (jsonText[index] === ']') {
          index += 1;
          return;
        }
        if (jsonText[index++] !== ',') throw new Error('Expected comma');
      }
    }
    if (ch === '"') {
      parseString();
      return;
    }
    if (jsonText.startsWith('true', index)) { index += 4; return; }
    if (jsonText.startsWith('false', index)) { index += 5; return; }
    if (jsonText.startsWith('null', index)) { index += 4; return; }
    const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(jsonText.slice(index));
    if (!numMatch) throw new Error('Invalid JSON token');
    index += numMatch[0].length;
  };
  try {
    parseValue();
    skipWs();
    return index !== length;
  } catch {
    return true;
  }
}

export function validateA2001Candidate(
  raw: unknown,
  authorizedRefs: readonly TaskSourceRef[],
  rawText: string | undefined,
) {
  const invalid = { status: 'INVALID' } as const;
  if (rawText === undefined || hasDuplicateJsonProperty(rawText)) return invalid;
  try {
    if (!isDeepStrictEqual(JSON.parse(rawText), raw)) return invalid;
  } catch {
    return invalid;
  }
  const base = validateTaskCandidate(raw, A2001_CANDIDATE_VOCABULARY, authorizedRefs, authorizedRefs);
  if (base.status !== 'VALID') return invalid;

  const { candidate, sourceRefs } = base;
  if (
    candidate.risk.level !== 'not_assessed' ||
    candidate.risk.signals.length !== 0 ||
    candidate.proposed_assertions.length !== 0 ||
    candidate.response_policy.mode !== 'candidate_only' ||
    candidate.response_policy.streaming_allowed !== false ||
    sourceRefs.length < 2 ||
    sourceRefs.length > 3 ||
    sourceRefs.length !== authorizedRefs.length
  ) {
    return invalid;
  }

  if (candidate.candidate_action === 'unclear') {
    if (candidate.missing_evidence.length !== 1 || candidate.missing_evidence[0] !== 'answer_intent') {
      return invalid;
    }
  } else if (candidate.missing_evidence.length !== 0) {
    return invalid;
  }

  return base;
}
