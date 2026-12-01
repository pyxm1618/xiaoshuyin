import { getScenePackageBinding, readDigitalUseAssessmentTarget } from '@xiaoshuyin/domain';
import { resolveDigitalUseProfessionalKnowledgeBinding } from '@xiaoshuyin/scenes/digital-use';
import { withVerifiedProfessionalKnowledgeConsumption } from '../../services/professional-knowledge-consumption.js';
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
  decide: (...args: Parameters<OwnerDecision>) => Promise<T>,
): Promise<T> {
  const { pool, actor, familyId, caseId, targetPersonId, dependencies = productionDependencies } = input;
  let checkedBinding: Extract<ReturnType<typeof dependencies.resolveSceneBinding>, { status: 'RESOLVED' }> | undefined;
  return withVerifiedProfessionalKnowledgeConsumption({
    pool, actor, familyId, caseId, targetPersonId,
    dependencies: {
      ...dependencies,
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
      return {
        targetPersonId: boundTarget,
        sceneCode: binding.sceneCode,
        scenePackageVersion,
        versionIds: await listExactSceneKnowledgeVersionIds(tx, refs),
      };
    },
  }, decide);
}
