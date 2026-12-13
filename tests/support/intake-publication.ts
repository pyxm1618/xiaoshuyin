import { withProfessionalKnowledgeAdminTransaction } from '../../apps/server/api/src/db/tx.js';
import { createKnowledgeCandidate, recordKnowledgeReview, releaseKnowledgeVersion, retireKnowledgeVersion } from '../../apps/server/api/src/services/professional-knowledge.js';
import { getProfessionalKnowledgeVersion } from '../../packages/domain/src/professional-knowledge-repository.js';
import { hashProfessionalKnowledgeApprovalBinding, matchesCurrentProfessionalApprovalProof, hashProfessionalKnowledgeContent, hashProfessionalKnowledgeSourceSet, type ProfessionalApprovalProof } from '../../packages/domain/src/professional-knowledge.js';
import type { IntakeQuestionConsumer } from '../../apps/server/api/src/services/digital-use-assessment.js';
import { expect } from 'vitest';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { buildApp, type BuildAppOptions } from '../../apps/server/api/src/app.js';
import type { FastifyInstance } from 'fastify';
import { auth, loginWithLabel } from '../setup/api.js';

// These publications are shared for the whole suite, which can exceed five minutes in CI.
const INTAKE_SUITE_FIXTURE_VALIDITY_MS = 15 * 60_000;

export async function prepareIntakeFixture(app: FastifyInstance, admin: pg.Pool, appPool: pg.Pool) {
  async function staff(label: string) {
    const actor = await loginWithLabel(app, label + crypto.randomUUID());
    const { accountId, personId } = actor;
    const { rows: [assignment] } = await admin.query<{ id: string }>(
      `INSERT INTO staff_assignments (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
       VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp() - interval '1 minute') RETURNING id`,
      [accountId, personId],
    );
    return { ...actor, assignmentId: assignment!.id };
  }

  type Reviewer = Awaited<ReturnType<typeof staff>>;

  async function preparePublication(options: {
    reviewer?: Reviewer;
    approvalWindowMs?: number;
    bindContentPackage?: boolean;
    content?: Readonly<Record<string, unknown>>;
    stage?: string;
    applicability?: readonly string[];
    exclusions?: readonly string[];
  } = {}) {
    const author = await staff('author');
    const reviewer = options.reviewer ?? await staff('reviewer');
    const content = options.content ?? { body: 'Isolated publication-use mechanism fixture' };
    const sources = [{
      sourceRef: 'fixture:' + crypto.randomUUID(), sourceVersion: '1', sourceHash: 'a'.repeat(64),
      locator: null, metadata: {},
    }];
    const scope = {
      product: 'V1' as const, sceneCode: 'DIGITAL_USE', scenePackageVersion: 'v1',
      stages: options.stage ? [options.stage] : ['ASSESSMENT', 'PROBLEM_FORMULATION', 'GOALS'], ageBands: ['ADULT' as const], locale: 'zh-CN',
    };
    const professionalContentPackageRef = options.bindContentPackage
      ? { packageId: 'ipu-content', packageVersion: '1.0.0', contentHash: hashProfessionalKnowledgeContent(content) }
      : null;
    const candidate = {
      knowledgeKey: 'ipu-' + crypto.randomUUID(), semanticVersion: '1.0.0', content, sources,
      contentHash: hashProfessionalKnowledgeContent(content), sourceSetHash: hashProfessionalKnowledgeSourceSet(sources),
      scope: {
        ...scope, applicability: options.applicability ?? [], exclusions: options.exclusions ?? [],
        riskLevels: ['LOW' as const], professionalContentPackageRef,
      },
    };
    const createInput = { pool: appPool, ...author, idempotencyKey: crypto.randomUUID(), candidate };
    const created = await createKnowledgeCandidate(createInput);
    const now = Date.now();
    const qualification = {
      status: 'RESOLVED' as const, qualificationRef: 'ipu-fixture', reviewerIdentity: 'ipu-fixture-reviewer',
      reviewerAccountId: reviewer.accountId, reviewerPersonId: reviewer.personId, scope,
      validFrom: new Date(now - 60_000).toISOString(), validTo: new Date(now + INTAKE_SUITE_FIXTURE_VALIDITY_MS).toISOString(),
    };
    const qualificationProvider = { async resolve() { return qualification; } };
    await recordKnowledgeReview({
      pool: appPool, ...reviewer, idempotencyKey: crypto.randomUUID(), versionId: created.versionId,
      expectedRevision: created.revision, outcome: 'REVIEWED', qualificationProvider,
      reviewerIdentity: qualification.reviewerIdentity, qualificationRef: qualification.qualificationRef,
    });
    const version = await withProfessionalKnowledgeAdminTransaction(appPool, reviewer,
      (tx) => getProfessionalKnowledgeVersion(tx, created.versionId));
    expect(version).not.toBeNull();

    const proof: ProfessionalApprovalProof = {
      proofId: 'ipu-proof-' + crypto.randomUUID(), knowledgeId: created.knowledgeId,
      semanticVersion: candidate.semanticVersion, contentHash: candidate.contentHash, sourceSetHash: candidate.sourceSetHash,
      semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version!), sourceRefs: sources.map(({ sourceRef }) => sourceRef),
      scope, professionalContentPackageRef, reviewerIdentity: qualification.reviewerIdentity, reviewerAccountId: reviewer.accountId,
      reviewerPersonId: reviewer.personId, staffAssignmentRef: reviewer.assignmentId, staffCapability: 'PROFESSIONAL_REVIEW',
      qualificationRef: qualification.qualificationRef, qualificationScope: scope,
      approvalStatus: 'APPROVED', publicationStatus: 'EFFECTIVE',
      reviewedAt: new Date(now - 1000).toISOString(), effectiveFrom: new Date(now - 1000).toISOString(),
      effectiveTo: new Date(now + (options.approvalWindowMs ?? INTAKE_SUITE_FIXTURE_VALIDITY_MS)).toISOString(),
    };
    expect(matchesCurrentProfessionalApprovalProof(version!, proof, new Date())).toBe(true);
    const releaseKey = crypto.randomUUID();
    const release = () => releaseKnowledgeVersion({
      pool: appPool, ...reviewer, idempotencyKey: releaseKey, versionId: created.versionId,
      expectedRevision: version!.revision, approvalProofId: proof.proofId, qualificationProvider,
      approvalProvider: {
        async resolve() { return { status: 'RESOLVED', proof }; },
        async revalidate() { return { status: 'RESOLVED', proof }; },
      },
      sceneBindingResolver(scenePackageVersion) {
        return { status: 'RESOLVED', sceneCode: scope.sceneCode, scenePackageVersion, refs: [{
          knowledgeId: proof.knowledgeId, semanticVersion: proof.semanticVersion,
          contentHash: proof.contentHash, sourceSetHash: proof.sourceSetHash,
        }] };
      },
    });
    return { reviewer, release, proof, qualificationProvider, candidateVersionId: created.versionId, candidateRevision: version!.revision };
  }



  const document = readFileSync(
      new URL('../../Docs/V1产品需求.md', import.meta.url), 'utf8'
    );
    const inputs = (['01002', '01003'] as const).map(nodeCode => {
      const heading = nodeCode === '01002' ? '<td>01002</td>' : '<td>01003 亲子关系</td>';
      const row = document.split('</tr>').find(entry => entry.includes(heading));
      const text = row?.match(/<p>(最近[^<]+：)<\/p>/)?.[1];
      const options = [...(row ?? '').matchAll(/<p>([A-F]) ([^<]+)<\/p>/g)]
        .map(([, value, label]) => ({ value, label }));
      expect(text).toBeDefined();
      expect(options.map(option => option.value).join('')).toBe('ABCDEF');
      return { nodeCode, content: {
        text, options, minSelections: 1, maxSelections: nodeCode === '01002' ? 2 : 1,
        submissionKind: 'CHOICE', selection: nodeCode === '01002' ? 'MULTI' : 'SINGLE',
      } };
    });
    type SelectedPublication = Extract<Awaited<ReturnType<
      IntakeQuestionConsumer['authority']['selectCurrent']
    >>, { status: 'CURRENT' }>['candidate'];
    type QualifiedReviewer = Extract<Awaited<ReturnType<
      IntakeQuestionConsumer['authority']['acquireQualification']
    >>, { status: 'ACQUIRED' }>['value'];
    const map = new Map<string, {
      candidate: SelectedPublication;
      qualification: QualifiedReviewer;
      retire: () => ReturnType<typeof retireKnowledgeVersion>;
    }>();
    for (const question of inputs) {
      const item = await preparePublication({content: question.content});
      await item.release();
      const version = await withProfessionalKnowledgeAdminTransaction(appPool, item.reviewer,
        tx => getProfessionalKnowledgeVersion(tx, item.candidateVersionId));
      const qualification = await item.qualificationProvider.resolve();
      map.set(question.nodeCode, {
        candidate: { nodeCode: question.nodeCode, sceneCode: 'DIGITAL_USE', scenePackageVersion: 'v1',
          version: version!, proof: item.proof },
        qualification,
        retire: () => retireKnowledgeVersion({
          pool: appPool, ...item.reviewer, idempotencyKey: crypto.randomUUID(),
          versionId: version!.id, expectedRevision: version!.revision,
        }),
      });
    }
    const authority: IntakeQuestionConsumer['authority'] = {
      resolveSceneBinding: scenePackageVersion => ({status:'RESOLVED',sceneCode:'DIGITAL_USE',scenePackageVersion,
        refs:[...map.values()].map(({candidate:{version}})=>({
          knowledgeId:version.knowledgeId, semanticVersion:version.semanticVersion, contentHash:version.contentHash,sourceSetHash:version.sourceSetHash,
        }))}),
      async selectCurrent(request) {
        const candidate = map.get(request.nodeCode)?.candidate;
        return candidate ? { status: 'CURRENT', candidate } : { status: 'UNAVAILABLE', reason: 'TEST_CANDIDATE_MISSING' };
      },
      acquireQualification: async candidate => {
        const value = map.get(candidate.nodeCode)!.qualification;
        return {status:'ACQUIRED',value,validFrom:value.validFrom,validUntil:value.validTo,release:async()=>{}};
      },
      acquireApproval: async candidate => ({status:'ACQUIRED',value:candidate,
        validFrom:candidate.proof.effectiveFrom,validUntil:candidate.proof.effectiveTo,release:async()=>{}}),
    };
    return { inputs, authority, retire: (nodeCode: string) => map.get(nodeCode)!.retire() };
}


// The fixture publishes exact payloads using synthetic review inputs. HTTP
// callers obtain the resulting opaque reference through the normal GET.
export async function readIntakePublicationRef(
  app: Pick<FastifyInstance, 'inject'>, token: string, caseId: string, nodeCode: string
) {
  if (nodeCode !== '01002' && nodeCode !== '01003') return {};
  const prompt = await app.inject({
    method: 'GET',
    url: `/api/v1/cases/${caseId}/scene/nodes/${nodeCode}`,
    headers: auth(token),
  });
  expect(prompt.statusCode, prompt.body).toBe(200);
  const expectedIntakePublicationRef: unknown = prompt.json().content.intakePublicationRef;
  expect(typeof expectedIntakePublicationRef).toBe('string');
  return { expectedIntakePublicationRef };
}

export function intakeTestConsumer(
  getFixture: () => Awaited<ReturnType<typeof prepareIntakeFixture>>
): IntakeQuestionConsumer {
  return {
    authority: {
      resolveSceneBinding: (...args) => getFixture().authority.resolveSceneBinding(...args),
      selectCurrent: (...args) => getFixture().authority.selectCurrent(...args),
      acquireQualification: (...args) => getFixture().authority.acquireQualification(...args),
      acquireApproval: (...args) => getFixture().authority.acquireApproval(...args),
    },
    async resolveEligibilityFacts(tx, input) {
      const { rows } = await tx.query<{ phase: string }>(
        'SELECT phase FROM cases WHERE id=$1 AND family_id=$2', [input.caseId, input.familyId]
      );
      return { stage: rows[0]!.phase, ageBand: 'ADULT', locale: 'zh-CN', riskLevel: 'LOW',
        applicabilityFacts: [], exclusionFacts: [] };
    },
  };
}

// Integration fixtures supply a real published row through the existing
// services. The production app and HTTP request handling stay unchanged.
export async function buildIntakeFixtureApp(options: BuildAppOptions = {}) {
  const env = options.env ?? process.env;
  if (!env['DATABASE_URL'] || !env['TEST_ADMIN_DATABASE_URL']) {
    throw new Error('Intake integration fixture requires explicit app and test admin database URLs');
  }
  let fixture: Awaited<ReturnType<typeof prepareIntakeFixture>>;
  const app = await buildApp({ ...options, intakePublication: intakeTestConsumer(() => fixture) });
  const admin = new pg.Pool({ connectionString: env['TEST_ADMIN_DATABASE_URL'] });
  const pool = new pg.Pool({ connectionString: env['DATABASE_URL'] });
  try {
    fixture = await prepareIntakeFixture(app, admin, pool);
    return app;
  } catch (error) {
    await app.close();
    throw error;
  } finally {
    await Promise.all([admin.end(), pool.end()]);
  }
}
