import { createHash } from 'node:crypto';
import { getScenePackageBinding, readDigitalUseAssessmentTarget } from '@xiaoshuyin/domain';
import { resolveDigitalUseProfessionalKnowledgeBinding } from '@xiaoshuyin/scenes/digital-use';
import { assertProfessionalKnowledgeConsumptionInTransaction, withVerifiedProfessionalKnowledgeConsumption } from '../../services/professional-knowledge-consumption.js';
import {
  unavailableProductionProfessionalApprovalProvider,
  unavailableProductionProfessionalQualificationProvider,
} from '../../services/professional-knowledge.js';
import { listExactSceneKnowledgeVersionIds, normalizeSceneKnowledgeRefs } from './repository.js';

type OwnerAdmissionInput = Parameters<typeof withVerifiedProfessionalKnowledgeConsumption>[0];
type OwnerDecision = Parameters<typeof withVerifiedProfessionalKnowledgeConsumption>[1];
export type DenseRetrievalAdmissionInput = Omit<OwnerAdmissionInput, 'loadCandidates' | 'dependencies'> & {
  dependencies?: Pick<OwnerAdmissionInput['dependencies'],
    'resolveEligibilityFacts' | 'resolveSceneBinding' | 'approvalProvider' | 'qualificationProvider'>;
};

const productionDependencies: NonNullable<DenseRetrievalAdmissionInput['dependencies']> = {
  resolveSceneBinding: resolveDigitalUseProfessionalKnowledgeBinding,
  async resolveEligibilityFacts() {
    return {
      stage: 'UNKNOWN',
      ageBand: 'UNKNOWN',
      locale: null,
      applicabilityFacts: null,
      exclusionFacts: null,
      riskLevel: 'UNKNOWN',
    };
  },
  approvalProvider: unavailableProductionProfessionalApprovalProvider,
  qualificationProvider: unavailableProductionProfessionalQualificationProvider,
};

function missingAuthority(dependency: 'ASSESSMENT_TARGET' | 'SCENE_KNOWLEDGE_BINDING'): never {
  throw Object.assign(new Error(dependency), { code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503, dependency });
}

export function withDenseRetrievalAdmission<T>(
  input: DenseRetrievalAdmissionInput,
  decide: (...args: [...Parameters<OwnerDecision>, authorityFingerprint: string]) => Promise<T>,
): Promise<T> {
  const { pool, actor, familyId, caseId, targetPersonId, dependencies = productionDependencies } = input;
  const scope = { actor: { ...actor }, familyId, caseId, targetPersonId };
  const eligibilityFacts = new Map<string, unknown>();
  const approvalEvidence: unknown[] = [];
  const qualificationEvidence: unknown[] = [];
  let checkedBinding: Extract<ReturnType<typeof dependencies.resolveSceneBinding>, { status: 'RESOLVED' }> | undefined;
  return withVerifiedProfessionalKnowledgeConsumption({
    pool, actor, familyId, caseId, targetPersonId,
    dependencies: {
      ...dependencies,
      async resolveEligibilityFacts(tx, context) {
        const facts = await dependencies.resolveEligibilityFacts(tx, context);
        eligibilityFacts.set(context.version.id, structuredClone(facts));
        return facts;
      },
      approvalProvider: {
        async resolve(request) {
          const result = await dependencies.approvalProvider.resolve(request);
          approvalEvidence.push(structuredClone(result));
          return result;
        },
        revalidate: request => dependencies.approvalProvider.revalidate(request),
      },
      qualificationProvider: {
        async resolve(request) {
          const result = await dependencies.qualificationProvider.resolve(request);
          qualificationEvidence.push(structuredClone(result));
          return result;
        },
      },
      resolveSceneBinding(packageVersion) {
        if (checkedBinding?.scenePackageVersion !== packageVersion) missingAuthority('SCENE_KNOWLEDGE_BINDING');
        return checkedBinding;
      },
    },
    async loadCandidates(tx) {
      const boundTarget = await readDigitalUseAssessmentTarget(tx, caseId);
      if (!boundTarget) missingAuthority('ASSESSMENT_TARGET');
      if (boundTarget !== targetPersonId) {
        throw Object.assign(new Error('PROTECTED_RESOURCE_NOT_FOUND'), { code: 'RESOURCE_NOT_FOUND', statusCode: 404 });
      }

      const scenePackageVersion = await getScenePackageBinding(tx, caseId);
      if (!scenePackageVersion) missingAuthority('SCENE_KNOWLEDGE_BINDING');
      const binding = dependencies.resolveSceneBinding(scenePackageVersion);
      if (binding.status !== 'RESOLVED' || binding.sceneCode !== 'DIGITAL_USE' ||
          binding.scenePackageVersion !== scenePackageVersion) {
        missingAuthority('SCENE_KNOWLEDGE_BINDING');
      }
      // The owner calls discovery again in its fresh transaction. For this read,
      // lookup and per-version eligibility must share exactly the same binding.
      const refs = normalizeSceneKnowledgeRefs(binding.refs);
      checkedBinding = { ...binding, refs };
      eligibilityFacts.clear();
      return {
        targetPersonId: boundTarget,
        sceneCode: binding.sceneCode,
        scenePackageVersion,
        versionIds: await listExactSceneKnowledgeVersionIds(tx, refs),
      };
    },
  }, async (tx, admission) => {
    const gates = await assertProfessionalKnowledgeConsumptionInTransaction(tx, scope);
    const evidence = [scope, gates, checkedBinding, [...eligibilityFacts], approvalEvidence,
      qualificationEvidence, admission.validUntil];
    const fingerprint = createHash('sha256').update(JSON.stringify(evidence, (_key, value: unknown) => {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
      return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
    })).digest('hex');
    return decide(tx, admission, fingerprint);
  });
}
