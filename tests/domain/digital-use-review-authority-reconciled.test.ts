import { describe, expect, it, vi } from 'vitest';
import {
  A5001FamilyAllianceReviewSubmission,
  A5002PhoneUseContractReviewSubmission,
} from '@xiaoshuyin/contracts';
import { hashPayload } from '@xiaoshuyin/domain';
import { resolveDigitalUseRuntimeNode } from '@xiaoshuyin/scenes/digital-use';
import {
  a5001CanonicalRequestFingerprint,
} from '../../apps/server/api/src/services/digital-use-family-alliance-review.js';
import {
  a5002CanonicalRequestFingerprint,
} from '../../apps/server/api/src/services/digital-use-phone-contract-review.js';
import {
  assertDigitalUseCaseLifecycle,
  minimumDigitalUseCasePhase,
} from '../../apps/server/api/src/services/digital-use-case-lifecycle.js';
import {
  requireProfessionalReviewPackage,
  unavailableProductionProfessionalReviewContentProvider,
  type ProfessionalReviewContentProvider,
  type ProfessionalReviewResolvedPackage,
} from '../../apps/server/api/src/services/digital-use-review-professional-content.js';
import {
  TEST_A5001_PACKAGE,
  TEST_A5002_PACKAGE,
  TestProfessionalReviewContentProvider,
  normalizedReviewResponse,
} from '../support/digital-use-review-professional-content.js';

const actor = {
  accountId: '00000000-0000-4000-8000-000000000010',
  personId: '00000000-0000-4000-8000-000000000011',
};

const a5001ExactSubject: Parameters<
  typeof a5001CanonicalRequestFingerprint
>[2] = {
  familyId: '00000000-0000-4000-8000-000000000020',
  caseId: '00000000-0000-4000-8000-000000000021',
  scenePackageVersion: 'v1',
  familyAllianceSubject: {
    selfAssessmentArtifactId: '00000000-0000-4000-8000-000000000022',
    selfAssessmentRevision: 2,
    targetSelectionNodeRevision: 3,
    selectionRevision: 3,
  },
  selectedTargets: [{
    id: '00000000-0000-4000-8000-000000000012',
    targetCode: 'SLEEP',
    revision: 4,
    selectionRevision: 3,
    concreteTargetText: null,
    feasibility: null,
    progress: null,
    progressEvidenceRefs: [],
    helpHistoryRefs: [],
    sourceRefs: [],
  }],
};

const a5002ExactSubject: Parameters<
  typeof a5002CanonicalRequestFingerprint
>[2] = {
  familyId: '00000000-0000-4000-8000-000000000030',
  caseId: '00000000-0000-4000-8000-000000000031',
  scenePackageVersion: 'v1',
  contractId: '00000000-0000-4000-8000-000000000013',
  contractVersion: 2,
  contractRevision: 7,
  contractStatus: 'ACTIVE',
  sourceTemplateVersion: 'v1',
  executionPeriod: { state: 'VALUE', value: 'Two weeks.' },
  adultPartyPersonId: actor.personId,
  childPartyPersonId: '00000000-0000-4000-8000-000000000014',
  childParticipationId: '00000000-0000-4000-8000-000000000015',
  contractTermsFingerprint: 'sha256:test-contract-terms',
  supersedesId: null,
  lineage: [{
    contractId: '00000000-0000-4000-8000-000000000013',
    version: 2,
    revision: 7,
    status: 'ACTIVE',
    supersedesId: null,
  }],
};

function a5001Response() {
  return {
    kind: 'FAMILY_ALLIANCE_REVIEW',
    subject: {
      selectionRevision: 3,
      selectedTargets: [{
        targetId: '00000000-0000-4000-8000-000000000012',
        targetCode: 'SLEEP',
        targetRevision: 4,
      }],
    },
    professionalPackage: TEST_A5001_PACKAGE,
    packageResponse: normalizedReviewResponse,
    evidenceRefs: [],
    provenance: [{
      kind: 'PARENT_AUTHORED_OBSERVATION',
      sourcePersonId: actor.personId,
    }],
  } as const;
}

function a5002Response() {
  return {
    kind: 'PHONE_USE_CONTRACT_REVIEW',
    subject: {
      contractId: '00000000-0000-4000-8000-000000000013',
      contractVersion: 2,
      contractRevision: 7,
      contractStatus: 'ACTIVE',
    },
    professionalPackage: TEST_A5002_PACKAGE,
    packageResponse: normalizedReviewResponse,
    evidenceRefs: [],
    provenance: [{
      kind: 'PARENT_AUTHORED_OBSERVATION',
      sourcePersonId: actor.personId,
    }],
  } as const;
}

describe('Slice 15 authority-reconciled review contracts and fingerprints', () => {
  it('T1510 A5001 fingerprint binds actor, Case, server exact subject, package and normalized response', () => {
    const base = {
      actor,
      familyId: a5001ExactSubject.familyId,
      caseId: a5001ExactSubject.caseId,
      nodeCode: 'A5001',
      expectedCaseVersion: 5,
      expectedNodeRevision: 0,
      expectedScenePackageVersion: 'v1' as const,
      expectedSelectionRevision: 3,
      response: a5001Response(),
    };
    const fingerprint = (
      value: Parameters<typeof a5001CanonicalRequestFingerprint>[0],
      normalized = normalizedReviewResponse,
      subject = a5001ExactSubject
    ) => hashPayload(
      a5001CanonicalRequestFingerprint(value, normalized, subject).fingerprint
    );
    const original = fingerprint(base);
    expect(fingerprint(base)).toBe(original);

    expect(fingerprint({
      ...base,
      actor: { ...actor, personId: '00000000-0000-4000-8000-000000000099' },
    })).not.toBe(original);
    expect(fingerprint(
      base,
      normalizedReviewResponse,
      {
        ...a5001ExactSubject,
        familyAllianceSubject: {
          ...a5001ExactSubject.familyAllianceSubject,
          selectionRevision: 4,
        },
      }
    )).not.toBe(original);
    expect(fingerprint({
      ...base,
      response: {
        ...a5001Response(),
        professionalPackage: {
          ...TEST_A5001_PACKAGE,
          contentHash: 'sha256:different-a5001-package',
        },
      },
    })).not.toBe(original);
    expect(fingerprint(base, {
      outcome: 'SAME',
      note: 'Different normalized response.',
    })).not.toBe(original);
  });

  it('T1510 A5002 fingerprint binds server exact Contract revision and package identity', () => {
    const base = {
      actor,
      familyId: a5002ExactSubject.familyId,
      caseId: a5002ExactSubject.caseId,
      nodeCode: 'A5002',
      expectedCaseVersion: 5,
      expectedNodeRevision: 0,
      expectedScenePackageVersion: 'v1' as const,
      response: a5002Response(),
    };
    const fingerprint = (
      value: Parameters<typeof a5002CanonicalRequestFingerprint>[0],
      normalized = normalizedReviewResponse,
      subject = a5002ExactSubject
    ) => hashPayload(
      a5002CanonicalRequestFingerprint(value, normalized, subject).fingerprint
    );
    const original = fingerprint(base);
    expect(fingerprint(
      base,
      normalizedReviewResponse,
      { ...a5002ExactSubject, contractRevision: 8 }
    )).not.toBe(original);
    expect(fingerprint({
      ...base,
      response: {
        ...a5002Response(),
        professionalPackage: {
          ...TEST_A5002_PACKAGE,
          packageVersion: 'test-v2',
        },
      },
    })).not.toBe(original);
  });

  it('T1510 A5001 and A5002 canonical fingerprints cannot collide under the same actor/Family/Case/revisions', () => {
    const familyId = a5001ExactSubject.familyId;
    const caseId = a5001ExactSubject.caseId;
    const a5001 = hashPayload(
      a5001CanonicalRequestFingerprint(
        {
          actor,
          familyId,
          caseId,
          nodeCode: 'A5001',
          expectedCaseVersion: 5,
          expectedNodeRevision: 0,
          expectedScenePackageVersion: 'v1',
          response: a5001Response(),
        },
        normalizedReviewResponse,
        a5001ExactSubject
      ).fingerprint
    );
    const a5002 = hashPayload(
      a5002CanonicalRequestFingerprint(
        {
          actor,
          familyId,
          caseId,
          nodeCode: 'A5002',
          expectedCaseVersion: 5,
          expectedNodeRevision: 0,
          expectedScenePackageVersion: 'v1',
          response: a5002Response(),
        },
        normalizedReviewResponse,
        {
          ...a5002ExactSubject,
          familyId,
          caseId,
        }
      ).fingerprint
    );
    expect(a5002).not.toBe(a5001);
  });

  it('T1503 production provider has no valid Professional package by default', async () => {
    await expect(
      requireProfessionalReviewPackage(
        unavailableProductionProfessionalReviewContentProvider,
        {
          stream: 'FAMILY_ALLIANCE_REVIEW',
          scenePackageVersion: 'v1',
          ...TEST_A5001_PACKAGE,
        },
        'RESOLVE'
      )
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });

  it('T1504 provenance contracts require Evidence binding for child/transcribed claims', () => {
    expect(
      A5001FamilyAllianceReviewSubmission.safeParse({
        ...a5001Response(),
        provenance: [{
          kind: 'CHILD_AUTHORED_INPUT',
          sourcePersonId: '00000000-0000-4000-8000-000000000040',
        }],
      }).success
    ).toBe(false);

    expect(
      A5002PhoneUseContractReviewSubmission.safeParse({
        ...a5002Response(),
        provenance: [{
          kind: 'PARENT_TRANSCRIBED_CHILD_CLAIM',
          transcriberPersonId: actor.personId,
          childPersonId: '00000000-0000-4000-8000-000000000041',
        }],
      }).success
    ).toBe(false);
  });


  it('T1502 rejects every non-current Professional package proof state', async () => {
    const input = {
      stream: 'FAMILY_ALLIANCE_REVIEW' as const,
      scenePackageVersion: 'v1',
      ...TEST_A5001_PACKAGE,
    };
    const fixture = new TestProfessionalReviewContentProvider();
    const valid = await fixture.resolve(input);
    if (valid === null) throw new Error('missing test package fixture');

    const providerFor = (
      value: ProfessionalReviewResolvedPackage | null
    ): ProfessionalReviewContentProvider => ({
      async resolve() {
        return value;
      },
      async revalidate() {
        return value;
      },
    });

    const expectUnavailable = async (
      value: ProfessionalReviewResolvedPackage | null
    ) => {
      await expect(
        requireProfessionalReviewPackage(providerFor(value), input, 'RESOLVE')
      ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    };

    await expectUnavailable(null);
    await expectUnavailable({
      ...valid,
      proof: { ...valid.proof, reviewStatus: 'DRAFT' },
    });
    await expectUnavailable({
      ...valid,
      proof: { ...valid.proof, publicationStatus: 'UNPUBLISHED' },
    });
    await expectUnavailable({
      ...valid,
      proof: {
        ...valid.proof,
        effectiveTo: '2025-01-01T00:00:00.000Z',
      },
    });
    await expectUnavailable({
      ...valid,
      proof: { ...valid.proof, lifecycleStatus: 'RETIRED' },
    });
    await expectUnavailable({
      ...valid,
      proof: { ...valid.proof, lifecycleStatus: 'SUPERSEDED' },
    });
    await expectUnavailable({
      ...valid,
      proof: {
        ...valid.proof,
        scope: [{
          stream: 'PHONE_USE_CONTRACT_REVIEW',
          scenePackageVersion: 'v1',
        }],
      },
    });
    await expectUnavailable({
      ...valid,
      proof: { ...valid.proof, packageVersion: 'wrong-version' },
    });
    await expectUnavailable({
      ...valid,
      loadedContentHash: 'sha256:loaded-content-does-not-match-proof',
    });
    await expectUnavailable({
      ...valid,
      proof: { ...valid.proof, reviewerProofStatus: 'REVOKED' },
    });
    await expectUnavailable({
      ...valid,
      proof: {
        ...valid.proof,
        approvalBinding: {
          ...valid.proof.approvalBinding,
          contentHash: 'sha256:approval-bound-to-different-content',
        },
      },
    });
    await expectUnavailable({
      ...valid,
      proof: {
        ...valid.proof,
        effectiveFrom: '2099-01-01T00:00:00.000Z',
      },
    });
    await expectUnavailable({
      ...valid,
      proof: {
        ...valid.proof,
        publishedAt: '2099-01-01T00:00:00.000Z',
      },
    });

    await expect(
      requireProfessionalReviewPackage(providerFor(valid), input, 'RESOLVE')
    ).resolves.toEqual(valid);
  });

  it.each(['RESOLVE', 'REVALIDATE'] as const)(
    'T1502 requires every bound Professional source reference in %s',
    async (mode) => {
      const input = {
        stream: 'FAMILY_ALLIANCE_REVIEW' as const,
        scenePackageVersion: 'v1',
        ...TEST_A5001_PACKAGE,
      };
      const valid = await new TestProfessionalReviewContentProvider().resolve(input);
      if (valid === null) throw new Error('missing test package fixture');

      const providerForSources = (sourceRefs: readonly string[]): ProfessionalReviewContentProvider => {
        const value = { ...valid, proof: { ...valid.proof, sourceRefs } };
        return { resolve: async () => value, revalidate: async () => value };
      };
      const actualSources = valid.proof.sourceRefs;
      expect(actualSources).toHaveLength(1);
      await expect(requireProfessionalReviewPackage(
        providerForSources(actualSources), input, mode
      )).resolves.toEqual(valid);

      const sparseSources = [...actualSources];
      sparseSources.length += 1;
      for (const sources of [[], [' '], [...actualSources, '\t'], sparseSources]) {
        await expect(requireProfessionalReviewPackage(
          providerForSources(sources), input, mode
        )).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      }
    }
  );

  it.each(['RESOLVE', 'REVALIDATE'] as const)(
    'T1502 validates the full provider response shape in %s',
    async (mode) => {
      const input = {
        stream: 'FAMILY_ALLIANCE_REVIEW' as const,
        scenePackageVersion: 'v1',
        ...TEST_A5001_PACKAGE,
      };
      const valid = await new TestProfessionalReviewContentProvider().resolve(input);
      if (valid === null) throw new Error('missing test package fixture');
      const proof = valid.proof;
      const values: unknown[] = [
        undefined,
        [],
        {},
        { ...valid, proof: null },
        { ...valid, proof: { ...proof, approvalBinding: null } },
        { ...valid, proof: { ...proof, reviewedAt: 123 } },
        { ...valid, proof: { ...proof, effectiveFrom: undefined } },
        { ...valid, proof: { ...proof, effectiveTo: undefined } },
        { ...valid, proof: { ...proof, approvalProofRef: {} } },
        { ...valid, proof: { ...proof, reviewerIdentity: null } },
        { ...valid, proof: { ...proof, reviewerQualificationRef: undefined } },
        { ...valid, proof: { ...proof, scope: null } },
        { ...valid, proof: { ...proof, scope: [...proof.scope, null] } },
        { ...valid, proof: { ...proof, scope: [...proof.scope, { stream: 'UNKNOWN' }] } },
        { ...valid, validateAndNormalizeResponse: undefined },
      ];
      for (const raw of values) {
        const load = async () => raw as ProfessionalReviewResolvedPackage;
        await expect(requireProfessionalReviewPackage(
          { resolve: load, revalidate: load }, input, mode
        )).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
      }

      const explicitUnavailable = async () => {
        throw Object.assign(new Error('upstream release unavailable'), { code: 'DEPENDENCY_UNAVAILABLE' });
      };
      await expect(requireProfessionalReviewPackage(
        { resolve: explicitUnavailable, revalidate: explicitUnavailable }, input, mode
      )).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });

      const defect = new Error('unrelated provider defect');
      const broken = async () => { throw defect; };
      await expect(requireProfessionalReviewPackage(
        { resolve: broken, revalidate: broken }, input, mode
      )).rejects.toBe(defect);
    }
  );

  it.each(['RESOLVE', 'REVALIDATE'] as const)(
    'expires the Professional package at its exact effective end in %s',
    async (mode) => {
      const input = {
        stream: 'FAMILY_ALLIANCE_REVIEW' as const,
        scenePackageVersion: 'v1',
        ...TEST_A5001_PACKAGE,
      };
      const packageFixture = await new TestProfessionalReviewContentProvider().resolve(input);
      if (packageFixture === null) throw new Error('missing test package fixture');

      const now = Date.parse('2030-01-01T00:00:00.000Z');
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      const readPackage = (remainingMs: number) => {
        const value = {
          ...packageFixture,
          proof: { ...packageFixture.proof, effectiveTo: new Date(now + remainingMs).toISOString() },
        };
        const load = async () => value;
        return requireProfessionalReviewPackage({ resolve: load, revalidate: load }, input, mode);
      };
      try {
        await expect(readPackage(1)).resolves.toMatchObject({
          proof: { packageId: input.packageId, effectiveTo: new Date(now + 1).toISOString() },
        });
        await expect(readPackage(0)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
        await expect(readPackage(-1)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      } finally {
        clock.mockRestore();
      }
    }
  );

  it('Finding #33: maps Review streams to GOALS minimum Case phase and rejects ASSESSMENT/PROBLEM_FORMULATION', () => {
    // The lifecycle authority must recognise the real Manifest stream
    // identities. Passing a sibling stream (e.g. `{...node, stream:
    // 'FAMILY_ALLIANCE'}`) is the caller-side spoof this finding removed.
    const a5001Entry = resolveDigitalUseRuntimeNode('A5001');
    const a5002Entry = resolveDigitalUseRuntimeNode('A5002');
    expect(a5001Entry.stream).toBe('FAMILY_ALLIANCE_REVIEW');
    expect(a5002Entry.stream).toBe('PHONE_USE_CONTRACT_REVIEW');

    expect(minimumDigitalUseCasePhase(a5001Entry)).toBe('GOALS');
    expect(minimumDigitalUseCasePhase(a5002Entry)).toBe('GOALS');

    const baseCase = {
      status: 'OPEN' as const,
      is_primary: true,
      version: 1,
    };

    // Fails in ASSESSMENT
    expect(() =>
      assertDigitalUseCaseLifecycle({ ...baseCase, phase: 'ASSESSMENT' }, a5001Entry, 1)
    ).toThrowError(/CASE_PHASE_CONFLICT/);
    expect(() =>
      assertDigitalUseCaseLifecycle({ ...baseCase, phase: 'ASSESSMENT' }, a5002Entry, 1)
    ).toThrowError(/CASE_PHASE_CONFLICT/);

    // Fails in PROBLEM_FORMULATION
    expect(() =>
      assertDigitalUseCaseLifecycle({ ...baseCase, phase: 'PROBLEM_FORMULATION' }, a5001Entry, 1)
    ).toThrowError(/CASE_PHASE_CONFLICT/);
    expect(() =>
      assertDigitalUseCaseLifecycle({ ...baseCase, phase: 'PROBLEM_FORMULATION' }, a5002Entry, 1)
    ).toThrowError(/CASE_PHASE_CONFLICT/);

    // Allowed in GOALS and REVIEW
    expect(() =>
      assertDigitalUseCaseLifecycle({ ...baseCase, phase: 'GOALS' }, a5001Entry, 1)
    ).not.toThrow();
    expect(() =>
      assertDigitalUseCaseLifecycle({ ...baseCase, phase: 'REVIEW' }, a5002Entry, 1)
    ).not.toThrow();
  });

  it('Finding #33: minimumDigitalUseCasePhase keeps every other cohort unchanged', () => {
    // Authoritative stream cohorts, resolved from the Manifest itself.
    for (const nodeCode of ['A3010', 'A3011', 'A3012', 'A3013']) {
      expect(minimumDigitalUseCasePhase(resolveDigitalUseRuntimeNode(nodeCode)))
        .toBe('GOALS');
    }
    for (const nodeCode of ['A5001', 'A5002']) {
      expect(minimumDigitalUseCasePhase(resolveDigitalUseRuntimeNode(nodeCode)))
        .toBe('GOALS');
    }

    // Problem Formulation flow nodes are unchanged.
    for (const nodeCode of ['A2003', 'A2004', 'A2005', 'A2006', 'A2007', 'A2008', 'A2009', 'A2010']) {
      expect(minimumDigitalUseCasePhase(resolveDigitalUseRuntimeNode(nodeCode)))
        .toBe('PROBLEM_FORMULATION');
    }

    // Assessment cohort (no stream) is unchanged.
    for (const nodeCode of ['A1001', 'A2001', 'A2002']) {
      const node = resolveDigitalUseRuntimeNode(nodeCode);
      expect(node.stream).toBeUndefined();
      expect(minimumDigitalUseCasePhase(node)).toBe('ASSESSMENT');
    }
  });
});
