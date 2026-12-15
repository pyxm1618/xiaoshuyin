import { isDeepStrictEqual } from 'node:util';
import type pg from 'pg';
import {
  INTERVENTION_DEFINITION_SEMANTIC_FIELDS,
  prepareInterventionDefinition,
  type InterventionDefinitionSemanticPayload,
} from '@xiaoshuyin/domain';
import { getExactInterventionDefinition, lockInterventionDefinitionChain } from '../../../../../packages/domain/src/intervention-definition-repository.js';
import { withIdentityTransaction } from '../db/tx.js';
import {
  createInterventionDefinitionCandidate,
  createInterventionDefinitionSuccessor,
} from './intervention-definitions.js';
import {
  composeInterventionProtectedUseLedger,
  type InterventionProfessionalQualificationProvider,
  type ProtectedInterventionUseDependency,
  type ProtectedInterventionUseLedger,
} from './intervention-professional-authority.js';

type Candidate = Parameters<typeof createInterventionDefinitionCandidate>[1];
type Successor = Parameters<typeof createInterventionDefinitionSuccessor>[1];
type Compilation = { status: 'INCOMPLETE' | 'TRANSCRIBED'; candidateGaps: readonly string[] } | {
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
  if (material.status !== 'COMPLETE') {
    throw Object.assign(new Error('INTERVENTION_COMPILATION_INCOMPLETE'), {
      candidateGaps: material.candidateGaps,
    });
  }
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

type LedgerInput = Parameters<typeof composeInterventionProtectedUseLedger>[0];
export interface InterventionPublicationMapping {
  readonly version: LedgerInput['version'];
  readonly proof: LedgerInput['proof'];
  readonly artifactIdentity: string;
  readonly qualification: LedgerInput['qualification'] | null;
  readonly approval: LedgerInput['approval'] | null;
}

// Only the mapping owner may attest the complete set for an exact request.
// Its lease, then the two independent leases, belong to the 072 transaction.
export function createVerifiedInterventionLedger(
  mappings: ProtectedInterventionUseDependency<readonly InterventionPublicationMapping[]>,
): ProtectedInterventionUseLedger {
  const ledger: ProtectedInterventionUseLedger = {
    async protectCatalogSet(tx, requests, bindRelease) {
      const [request] = requests;
      if (!request || requests.length !== 1) return null;
      const acquisition = await ledger.acquire(tx, request, bindRelease);
      if (acquisition.status !== 'ACQUIRED') return null;
      return { members:[{ request, status:'ACQUIRED', acquisition }], validUntil:acquisition.finiteDeadline };
    },
    async acquire(tx, request, bindRelease) {
      const { definitionId:id, definitionVersion:version, contentHash, interventionCode, sceneId } = request.definition;
      // Serialize with the original 016 successor and retirement writers.
      await lockInterventionDefinitionChain(tx, sceneId, interventionCode);
      const actual = await getExactInterventionDefinition(tx, { id, version, contentHash });
      if (actual?.state !== 'CURRENT' || sceneId !== 'DIGITAL_USE' || actual.sceneId !== sceneId ||
          request.approvalScope !== sceneId || actual.interventionCode !== interventionCode ||
          !isDeepStrictEqual(actual.semantic, request.definitionSemantic) ||
          !isDeepStrictEqual(actual.semantic.professional_source_refs, request.sourceRefs)) {
        return { status:'UNAVAILABLE', reason:'PROTECTED_USE_DEFINITION_MISMATCH' };
      }
      const acquired = await mappings.acquire(request, tx);
      if (acquired.status !== 'ACQUIRED') {
        return { status:'UNAVAILABLE', reason:'PROTECTED_USE_SOURCE_UNAVAILABLE' };
      }
      bindRelease(() => acquired.release());
      const [row] = acquired.value;
      if (!row || acquired.value.length !== 1) {
        return { status:'UNAVAILABLE', reason:'PROTECTED_USE_MAPPING_MISSING' };
      }
      const { qualification, approval } = row;
      if (!qualification) return { status:'UNAVAILABLE', reason:'PROTECTED_USE_QUALIFICATION_UNAVAILABLE' };
      if (!approval) return { status:'UNAVAILABLE', reason:'PROTECTED_USE_APPROVAL_UNAVAILABLE' };
      // compose verifies the exact embedded payload, package and approval.
      // 072 then locks the persisted version, revision and reviewer authority.
      return composeInterventionProtectedUseLedger({
        version:row.version, proof:row.proof, artifactIdentity:row.artifactIdentity,
        qualification, approval,
      }).acquire(tx, request, bindRelease);
    },
  };
  return ledger;
}
