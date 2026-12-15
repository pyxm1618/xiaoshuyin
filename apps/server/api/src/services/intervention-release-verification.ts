import { isDeepStrictEqual } from 'node:util';
import type pg from 'pg';
import {
  INTERVENTION_DEFINITION_SEMANTIC_FIELDS,
  prepareInterventionDefinition,
  type InterventionDefinitionSemanticPayload,
} from '@xiaoshuyin/domain';
import { getExactInterventionDefinition } from '../../../../../packages/domain/src/intervention-definition-repository.js';
import { withIdentityTransaction } from '../db/tx.js';
import {
  createInterventionDefinitionCandidate,
  createInterventionDefinitionSuccessor,
} from './intervention-definitions.js';
import type { InterventionProfessionalQualificationProvider } from './intervention-professional-authority.js';

type Candidate = Parameters<typeof createInterventionDefinitionCandidate>[1];
type Successor = Parameters<typeof createInterventionDefinitionSuccessor>[1];
type Compilation = { status: 'INCOMPLETE' } | {
  status: 'COMPLETE';
  sceneId: string;
  interventionCode: string;
  version: number;
  sources: readonly {
    ref: string;
    kind: 'DEFINITION' | 'EXAMPLE';
    fields: Partial<InterventionDefinitionSemanticPayload>;
  }[];
};

function mismatch(): never {
  throw new Error('INTERVENTION_COMPILATION_MISMATCH');
}

// Internal only. Material is the independently curated source transcription,
// never a family request or a publication/qualification credential.
export async function submitCompiledIntervention(
  pool: pg.Pool,
  input: Omit<Candidate, 'approvalScope'> & { version: number; predecessor?: Successor['predecessor'] },
  material: Compilation,
  provider?: InterventionProfessionalQualificationProvider,
) {
  if (material.status !== 'COMPLETE') throw new Error('INTERVENTION_COMPILATION_INCOMPLETE');
  const { sceneId, interventionCode, version, semantic } = prepareInterventionDefinition(input);
  const predecessor = input.predecessor && { ...input.predecessor };
  const refs = material.sources.map(source => source.ref);
  if (sceneId !== 'DIGITAL_USE' || material.sceneId !== sceneId ||
      material.interventionCode !== interventionCode || material.version !== version ||
      version !== (predecessor?.version ?? 0) + 1 ||
      new Set(refs).size !== refs.length || !isDeepStrictEqual(refs, semantic.professional_source_refs)) mismatch();

  const covered = new Set<string>();
  for (const source of material.sources) {
    if (source.kind !== 'DEFINITION' || !Object.keys(source.fields).length) mismatch();
    for (const [field, value] of Object.entries(source.fields)) {
      const key = field as keyof InterventionDefinitionSemanticPayload;
      if (!INTERVENTION_DEFINITION_SEMANTIC_FIELDS.includes(key) ||
          !isDeepStrictEqual(value, semantic[key])) mismatch();
      covered.add(field);
    }
  }
  if (covered.size !== INTERVENTION_DEFINITION_SEMANTIC_FIELDS.length) mismatch();
  const command = {
    actor: { ...input.actor }, approvalScope: sceneId, semantic, idempotencyKey: input.idempotencyKey,
  };
  if (!predecessor) {
    return createInterventionDefinitionCandidate(pool, { ...command, sceneId, interventionCode }, provider);
  }
  // 016 re-locks this immutable identity and checks revision inside the mutation.
  const prior = await withIdentityTransaction(pool,
    { accountId: command.actor.accountId, purpose: 'SELF_IDENTITY' },
    tx => getExactInterventionDefinition(tx, predecessor));
  if (prior?.sceneId !== sceneId || prior.interventionCode !== interventionCode) mismatch();
  return createInterventionDefinitionSuccessor(pool, { ...command, predecessor }, provider);
}
