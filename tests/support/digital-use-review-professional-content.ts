import { createHash } from 'node:crypto';
import type {
  ProfessionalReviewContentProvider,
  ProfessionalReviewPackageProof,
  ProfessionalReviewResolvedPackage,
  ProfessionalReviewStream,
} from '../../apps/server/api/src/services/digital-use-review-professional-content.js';

export const TEST_A5001_PACKAGE = Object.freeze({
  packageId: 'test:professional-review:a5001',
  packageVersion: 'test-v1',
  contentHash: 'sha256:test-a5001-authority-package-v1',
});

export const TEST_A5002_PACKAGE = Object.freeze({
  packageId: 'test:professional-review:a5002',
  packageVersion: 'test-v1',
  contentHash: 'sha256:test-a5002-authority-package-v1',
});

export const TEST_A5001_PACKAGE_V2 = Object.freeze({
  packageId: 'test:professional-review:a5001',
  packageVersion: 'test-v2',
  contentHash: 'sha256:test-a5001-authority-package-v2',
});

export const TEST_A5002_PACKAGE_V2 = Object.freeze({
  packageId: 'test:professional-review:a5002',
  packageVersion: 'test-v2',
  contentHash: 'sha256:test-a5002-authority-package-v2',
});

type TestPackageIdentity = Readonly<{
  packageId: string;
  packageVersion: string;
  contentHash: string;
}>;

function identitiesFor(
  stream: ProfessionalReviewStream
): readonly TestPackageIdentity[] {
  return stream === 'FAMILY_ALLIANCE_REVIEW'
    ? [TEST_A5001_PACKAGE, TEST_A5001_PACKAGE_V2]
    : [TEST_A5002_PACKAGE, TEST_A5002_PACKAGE_V2];
}

function proofFor(
  stream: ProfessionalReviewStream,
  identity: TestPackageIdentity
): ProfessionalReviewPackageProof {
  return Object.freeze({
    ...identity,
    scope: Object.freeze([{ stream, scenePackageVersion: 'v1' }]),
    sourceRefs: Object.freeze([
      `test://professional-authority/${stream.toLowerCase()}/${identity.packageVersion}`,
    ]),
    approvalProofRef:
      `test://professional-authority/${stream.toLowerCase()}/approval/${identity.packageVersion}`,
    approvalBinding: Object.freeze({
      packageId: identity.packageId,
      packageVersion: identity.packageVersion,
      contentHash: identity.contentHash,
    }),
    reviewerIdentity: 'test-only:synthetic-professional-reviewer',
    reviewerQualificationRef: 'test://qualification/synthetic-review-fixture',
    reviewerProofStatus: 'VALID',
    reviewStatus: 'APPROVED',
    publicationStatus: 'PUBLISHED',
    lifecycleStatus: 'CURRENT',
    reviewedAt: '2026-11-15T00:00:00.000Z',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    effectiveTo: null,
    publishedAt: '2026-11-15T00:00:00.000Z',
  });
}

function validateAndNormalizeResponse(
  response: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  const keys = Object.keys(response).sort();
  if (
    keys.length !== 2 ||
    keys[0] !== 'note' ||
    keys[1] !== 'outcome' ||
    typeof response['note'] !== 'string' ||
    !['BETTER', 'SAME', 'WORSE', 'UNCERTAIN'].includes(
      String(response['outcome'])
    )
  ) {
    throw new Error('TEST_PACKAGE_RESPONSE_INVALID');
  }
  return Object.freeze({
    outcome: String(response['outcome']),
    note: response['note'].trim(),
  });
}

function packageFor(
  stream: ProfessionalReviewStream,
  identity: TestPackageIdentity
): ProfessionalReviewResolvedPackage {
  const proof = proofFor(stream, identity);
  return {
    proof,
    loadedContentHash: proof.contentHash,
    validateAndNormalizeResponse,
  };
}

/**
 * Synthetic authority fixture for tests only. It proves that a future exact
 * approved/published package can drive the legal runtime path. It is not
 * Professional approval and is intentionally unreachable from production.
 */
export type TestProfessionalReviewRevalidationDrift =
  | 'VERSION'
  | 'HASH'
  | 'RETIRED'
  | 'SUPERSEDED'
  | 'SCOPE'
  | 'APPROVAL';

interface TestRevalidationBarrier {
  readonly reached: Promise<void>;
  reachedResolve: () => void;
  readonly released: Promise<void>;
  releaseResolve: () => void;
}

export class TestProfessionalReviewContentProvider
  implements ProfessionalReviewContentProvider
{
  private unavailable = new Set<ProfessionalReviewStream>();
  private failRevalidation = new Set<ProfessionalReviewStream>();
  private resolveBarriers = new Map<
    ProfessionalReviewStream,
    TestRevalidationBarrier
  >();
  private revalidationBarriers = new Map<
    ProfessionalReviewStream,
    TestRevalidationBarrier
  >();
  private revalidationDrift = new Map<
    ProfessionalReviewStream,
    TestProfessionalReviewRevalidationDrift
  >();

  retire(stream: ProfessionalReviewStream): void {
    this.unavailable.add(stream);
  }

  restore(stream: ProfessionalReviewStream): void {
    this.unavailable.delete(stream);
    this.failRevalidation.delete(stream);
    this.revalidationDrift.delete(stream);
    for (const barriers of [this.resolveBarriers, this.revalidationBarriers]) {
      const barrier = barriers.get(stream);
      if (barrier !== undefined) {
        barrier.releaseResolve();
        barriers.delete(stream);
      }
    }
  }

  failNextRevalidation(stream: ProfessionalReviewStream): void {
    this.failRevalidation.add(stream);
  }

  private armBarrier(
    barriers: Map<ProfessionalReviewStream, TestRevalidationBarrier>,
    stream: ProfessionalReviewStream,
    duplicateCode: string
  ): { readonly reached: Promise<void>; release(): void } {
    if (barriers.has(stream)) {
      throw new Error(`${duplicateCode}:${stream}`);
    }
    let reachedResolve!: () => void;
    let releaseResolve!: () => void;
    const barrier: TestRevalidationBarrier = {
      reached: new Promise<void>((resolve) => {
        reachedResolve = resolve;
      }),
      reachedResolve: () => reachedResolve(),
      released: new Promise<void>((resolve) => {
        releaseResolve = resolve;
      }),
      releaseResolve: () => releaseResolve(),
    };
    barriers.set(stream, barrier);
    return {
      reached: barrier.reached,
      release: () => barrier.releaseResolve(),
    };
  }

  pauseNextResolve(stream: ProfessionalReviewStream): {
    readonly reached: Promise<void>;
    release(): void;
  } {
    return this.armBarrier(
      this.resolveBarriers,
      stream,
      'TEST_RESOLVE_BARRIER_ALREADY_ARMED'
    );
  }

  pauseNextRevalidation(stream: ProfessionalReviewStream): {
    readonly reached: Promise<void>;
    release(): void;
  } {
    return this.armBarrier(
      this.revalidationBarriers,
      stream,
      'TEST_REVALIDATION_BARRIER_ALREADY_ARMED'
    );
  }

  setNextRevalidationDrift(
    stream: ProfessionalReviewStream,
    drift: TestProfessionalReviewRevalidationDrift
  ): void {
    this.revalidationDrift.set(stream, drift);
  }

  async resolve(input: {
    readonly stream: ProfessionalReviewStream;
    readonly scenePackageVersion: string;
    readonly packageId: string;
    readonly packageVersion: string;
    readonly contentHash: string;
  }): Promise<ProfessionalReviewResolvedPackage | null> {
    const barrier = this.resolveBarriers.get(input.stream);
    if (barrier !== undefined) {
      this.resolveBarriers.delete(input.stream);
      barrier.reachedResolve();
      await barrier.released;
    }
    if (this.unavailable.has(input.stream)) return null;
    if (input.scenePackageVersion !== 'v1') return null;
    const identity = identitiesFor(input.stream).find(
      (candidate) =>
        candidate.packageId === input.packageId &&
        candidate.packageVersion === input.packageVersion &&
        candidate.contentHash === input.contentHash
    );
    return identity === undefined ? null : packageFor(input.stream, identity);
  }

  async revalidate(input: {
    readonly stream: ProfessionalReviewStream;
    readonly scenePackageVersion: string;
    readonly packageId: string;
    readonly packageVersion: string;
    readonly contentHash: string;
  }): Promise<ProfessionalReviewResolvedPackage | null> {
    const barrier = this.revalidationBarriers.get(input.stream);
    if (barrier !== undefined) {
      this.revalidationBarriers.delete(input.stream);
      barrier.reachedResolve();
      await barrier.released;
    }

    if (this.failRevalidation.delete(input.stream)) return null;

    const resolved = await this.resolve(input);
    const drift = this.revalidationDrift.get(input.stream);
    this.revalidationDrift.delete(input.stream);
    if (resolved === null || drift === undefined) return resolved;

    if (drift === 'HASH') {
      return {
        ...resolved,
        loadedContentHash: `${resolved.loadedContentHash}:drifted`,
      };
    }

    if (drift === 'VERSION') {
      return {
        ...resolved,
        proof: {
          ...resolved.proof,
          packageVersion: `${resolved.proof.packageVersion}:drifted`,
        },
      };
    }

    if (drift === 'RETIRED' || drift === 'SUPERSEDED') {
      return {
        ...resolved,
        proof: {
          ...resolved.proof,
          lifecycleStatus: drift,
        },
      };
    }

    if (drift === 'SCOPE') {
      return {
        ...resolved,
        proof: {
          ...resolved.proof,
          scope: Object.freeze([
            {
              stream:
                input.stream === 'FAMILY_ALLIANCE_REVIEW'
                  ? 'PHONE_USE_CONTRACT_REVIEW'
                  : 'FAMILY_ALLIANCE_REVIEW',
              scenePackageVersion: input.scenePackageVersion,
            },
          ]),
        },
      };
    }

    return {
      ...resolved,
      proof: {
        ...resolved.proof,
        reviewerProofStatus: 'REVOKED',
      },
    };
  }
}

export const normalizedReviewResponse = Object.freeze({
  outcome: 'BETTER',
  note: 'Synthetic package-owned normalized test response.',
});

// Opt-in M2 technology-only provider. This is independent of the legacy opaque
// fixtures above. Its immutable definition owns the technical response grammar.
export function testPresentationPackage(stream: ProfessionalReviewStream, version = 'test-readable-v1') {
  const packageId = stream === 'FAMILY_ALLIANCE_REVIEW' ? 'test:readable-alliance' : 'test:readable-contract';
  const sourceRefs = ['test://m2-technical-presentation/' + stream + '/' + version];
  const manifest = {
    packageId, packageVersion: version, stream, scenePackageVersion: 'v1', audience: 'AUTHORIZED_PARENT',
    sourceRefs,
    fields: [
      { key: 'outcome', label: '隔离技术测试：选择一个回答', required: true, kind: 'SINGLE_CHOICE',
        options: ['BETTER', 'SAME', 'WORSE', 'UNCERTAIN'].map(value => ({value, label: value})) },
      { key: 'note', label: '隔离技术测试：填写记录', required: true, kind: 'TEXT', maxLength: 8000 },
    ],
    responseContract: { kind: 'DECLARED_FIELDS_V1', textNormalization: 'TRIM' },
  };
  const presentationBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const contentHash = 'sha256:' + createHash('sha256').update(presentationBytes).digest('hex');
  const identity = {packageId, packageVersion:version, contentHash};
  const proof: ProfessionalReviewPackageProof = {...proofFor(stream,identity), sourceRefs};
  return {identity,manifest, resolved: {proof, loadedContentHash: contentHash, presentationBytes,
    validateAndNormalizeResponse }};
}
export class TestPresentationProfessionalReviewProvider implements ProfessionalReviewContentProvider {
  readonly packages = new Map<ProfessionalReviewStream, ReturnType<typeof testPresentationPackage>>([
    ['FAMILY_ALLIANCE_REVIEW',testPresentationPackage('FAMILY_ALLIANCE_REVIEW')],
    ['PHONE_USE_CONTRACT_REVIEW',testPresentationPackage('PHONE_USE_CONTRACT_REVIEW')],
  ]);
  async selectCurrent({stream}: {stream:ProfessionalReviewStream,scenePackageVersion:string}) {
    return this.packages.get(stream)?.identity ?? null;
  }
  async resolve(input: Parameters<ProfessionalReviewContentProvider['resolve']>[0]) {
    const value=this.packages.get(input.stream);
    return value && value.identity.packageId===input.packageId && value.identity.packageVersion===input.packageVersion && value.identity.contentHash===input.contentHash
      ? value.resolved : null;
  }
  async revalidate(input: Parameters<ProfessionalReviewContentProvider['revalidate']>[0]) { return this.resolve(input); }
}
