import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../apps/server/api/src/app.js';
import {
  createKnowledgeCandidate,
  recordKnowledgeReview,
  releaseKnowledgeVersion,
} from '../../apps/server/api/src/services/professional-knowledge.js';
import { withProfessionalKnowledgeAdminTransaction } from '../../apps/server/api/src/db/tx.js';
import {
  evaluateCurrentInterventionEligibilityProtected,
  previewCurrentInterventionEligibilityProtected,
  type InterventionEligibilityOwnerAdapters,
} from '../../apps/server/api/src/services/intervention-eligibility.js';
import { createInterventionDefinitionCandidate } from '../../apps/server/api/src/services/intervention-definitions.js';
import {
  composeInterventionProtectedUseLedger,
  runProtectedInterventionUse,
  ProtectedInterventionUseDenied,
  type ProtectedInterventionApprovalGuarantee,
  type ProtectedInterventionQualificationGuarantee,
  type ProtectedInterventionUseLedger,
  type ProtectedInterventionUseRequest,
} from '../../apps/server/api/src/services/intervention-professional-authority.js';
import type { DigitalUseInterventionInclusionProvider } from '../../packages/scenes/digital-use/index.js';
import { getProfessionalKnowledgeVersion } from '../../packages/domain/src/professional-knowledge-repository.js';
import {
  hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  matchesCurrentProfessionalApprovalProof,
  type ProfessionalApprovalProof,
  type ProfessionalKnowledgeVersionSnapshot,
} from '../../packages/domain/src/professional-knowledge.js';
import { createAdminPool } from '../setup/db.js';
import { createSafetyFixture } from '../setup/safety.js';
import {
  TEST_ONLY_QUALIFICATION_PROVIDER,
  interventionSemantic,
} from '../support/intervention.js';

const admin = createAdminPool();
let app: Awaited<ReturnType<typeof buildApp>>;
let fixture: ReturnType<typeof createSafetyFixture>;
let family: { accountId: string; personId: string; familyId: string; token: string };
let caseId: string;
let definition: { id: string; version: number; contentHash: string; sceneId: string; interventionCode: string };
let version: ProfessionalKnowledgeVersionSnapshot;
let proof: ProfessionalApprovalProof;
let artifactIdentity: string;
let qualification: ProtectedInterventionQualificationGuarantee;
let approval: ProtectedInterventionApprovalGuarantee;
let request: ProtectedInterventionUseRequest;
let sourceRefs: string[];
let requiredFactRefs: string[];
let caseVersion: number;

const scope = {
  product: 'V1' as const,
  sceneCode: 'DIGITAL_USE',
  scenePackageVersion: 'v1',
  stages: ['GOALS' as const],
  ageBands: ['ADULT' as const],
  locale: 'zh-CN',
};

async function staff(label: string) {
  const actor = await fixture.login(label + crypto.randomUUID());
  const { rows: [assignment] } = await admin.query<{ id: string }>(
    `INSERT INTO staff_assignments (account_id, person_id, capability, scope_type, granted_by_account_id, valid_from)
     VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp() - interval '1 minute') RETURNING id`,
    [actor.accountId, actor.personId],
  );
  return { ...actor, assignmentId: assignment!.id };
}

async function publishExactKnowledge(
  definitionRef: NonNullable<ProfessionalKnowledgeVersionSnapshot['scope']['interventionDefinitionRef']>,
  definitionSemantic: ReturnType<typeof interventionSemantic>
) {
  const author = await staff('author');
  const reviewer = await staff('reviewer');
  const content = { interventionDefinition: definitionSemantic };
  const sources = sourceRefs.map((sourceRef, index) => ({
    sourceRef,
    sourceVersion: String(index + 1),
    sourceHash: String(index + 1).padStart(64, '0'),
    locator: null,
    metadata: {},
  }));
  const candidate = {
    knowledgeKey: 'g2-' + crypto.randomUUID(),
    semanticVersion: '1.0.0',
    content,
    sources,
    contentHash: hashProfessionalKnowledgeContent(content),
    sourceSetHash: hashProfessionalKnowledgeSourceSet(sources),
    scope: {
      ...scope,
      applicability: [],
      exclusions: [],
      riskLevels: ['LOW' as const],
      professionalContentPackageRef: null,
      interventionDefinitionRef: definitionRef,
    },
  };
  const created = await createKnowledgeCandidate({
    pool: fixture.pool,
    ...author,
    idempotencyKey: crypto.randomUUID(),
    candidate,
  });
  const now = Date.now();
  const qualificationResult = {
    status: 'RESOLVED' as const,
    qualificationRef: 'g2-qualification',
    reviewerIdentity: 'g2-reviewer',
    reviewerAccountId: reviewer.accountId,
    reviewerPersonId: reviewer.personId,
    scope,
    validFrom: new Date(now - 60_000).toISOString(),
    validTo: null,
  };
  const qualificationProvider = { async resolve() { return qualificationResult; } };
  await recordKnowledgeReview({
    pool: fixture.pool,
    ...reviewer,
    idempotencyKey: crypto.randomUUID(),
    versionId: created.versionId,
    expectedRevision: created.revision,
    outcome: 'REVIEWED',
    qualificationProvider,
    reviewerIdentity: qualificationResult.reviewerIdentity,
    qualificationRef: qualificationResult.qualificationRef,
  });
  const snapshot = await withProfessionalKnowledgeAdminTransaction(fixture.pool, reviewer,
    (tx) => getProfessionalKnowledgeVersion(tx, created.versionId));
  expect(snapshot).not.toBeNull();
  const builtProof: ProfessionalApprovalProof = {
    proofId: 'g2-proof-' + crypto.randomUUID(),
    knowledgeId: created.knowledgeId,
    semanticVersion: candidate.semanticVersion,
    contentHash: candidate.contentHash,
    sourceSetHash: candidate.sourceSetHash,
    semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(snapshot!),
    sourceRefs: sources.map(({ sourceRef }) => sourceRef),
    scope,
    professionalContentPackageRef: null,
    reviewerIdentity: qualificationResult.reviewerIdentity,
    reviewerAccountId: reviewer.accountId,
    reviewerPersonId: reviewer.personId,
    staffAssignmentRef: reviewer.assignmentId,
    staffCapability: 'PROFESSIONAL_REVIEW',
    qualificationRef: qualificationResult.qualificationRef,
    qualificationScope: scope,
    approvalStatus: 'APPROVED',
    publicationStatus: 'EFFECTIVE',
    reviewedAt: new Date(now - 1000).toISOString(),
    effectiveFrom: new Date(now - 1000).toISOString(),
    effectiveTo: null,
  };
  expect(matchesCurrentProfessionalApprovalProof(snapshot!, builtProof, new Date())).toBe(true);
  const release = await releaseKnowledgeVersion({
    pool: fixture.pool,
    ...reviewer,
    idempotencyKey: crypto.randomUUID(),
    versionId: created.versionId,
    expectedRevision: snapshot!.revision,
    approvalProofId: builtProof.proofId,
    qualificationProvider,
    approvalProvider: {
      async resolve() { return { status: 'RESOLVED', proof: builtProof }; },
      async revalidate() { return { status: 'RESOLVED', proof: builtProof }; },
    },
    sceneBindingResolver(scenePackageVersion) {
      return {
        status: 'RESOLVED',
        sceneCode: scope.sceneCode,
        scenePackageVersion,
        refs: [{
          knowledgeId: builtProof.knowledgeId,
          semanticVersion: builtProof.semanticVersion,
          contentHash: builtProof.contentHash,
          sourceSetHash: builtProof.sourceSetHash,
        }],
      };
    },
  });
  expect(release.lifecycleStatus).toBe('PUBLISHED');
  const published = await withProfessionalKnowledgeAdminTransaction(fixture.pool, reviewer,
    (tx) => getProfessionalKnowledgeVersion(tx, created.versionId));
  expect(published).not.toBeNull();
  return { snapshot: published!, proof: builtProof, qualificationResult };
}

function dependency<T>(value: T, available = true) {
  let released = false;
  return {
    async acquire() {
      return available
        ? { status: 'ACQUIRED' as const, value, release: async () => { released = true; } }
        : { status: 'UNAVAILABLE' as const };
    },
    get released() { return released; },
  };
}

function ledger(
  overrides: {
    version?: ProfessionalKnowledgeVersionSnapshot;
    proof?: ProfessionalApprovalProof;
    artifact?: string;
    qualification?: ProtectedInterventionQualificationGuarantee;
    approval?: ProtectedInterventionApprovalGuarantee;
    qualificationAvailable?: boolean;
    approvalAvailable?: boolean;
    now?: () => number;
  } = {}
): ProtectedInterventionUseLedger {
  return composeInterventionProtectedUseLedger({
    version: overrides.version ?? version,
    proof: overrides.proof ?? proof,
    artifactIdentity: overrides.artifact ?? artifactIdentity,
    qualification: dependency(overrides.qualification ?? qualification, overrides.qualificationAvailable ?? true),
    approval: dependency(overrides.approval ?? approval, overrides.approvalAvailable ?? true),
    now: overrides.now,
  });
}

const exactPackage: DigitalUseInterventionInclusionProvider = {
  async resolve(input) {
    return { status: 'INCLUDED', inclusion: input };
  },
};

const passAdapters: InterventionEligibilityOwnerAdapters = {
  async resolveAgeDevelopment() { return { ageYears: 25, developmentStages: [], locale: 'zh-CN' }; },
  async resolveProtectedFacts() { return {}; },
  async resolveFactReadWindow() { return { validUntil: null }; },
  async resolveParticipation() { return {}; },
  async resolveConsent() { return {}; },
  async evaluateCompliance() { return 'PASS'; },
};

function protectedLockHeld(tx: pg.PoolClient) {
  return tx.query<{ held: number }>(
    `SELECT count(*)::int AS held FROM pg_locks
      WHERE pid = pg_backend_pid() AND locktype = 'relation'
        AND relation = 'professional_knowledge_versions'::regclass
        AND mode = 'RowShareLock' AND granted`
  );
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  fixture = createSafetyFixture({ app, admin, prefix: 'G2PU_' + crypto.randomUUID(), displayLabel: 'G2PU' });
  const owner = await fixture.login('owner');
  family = {
    accountId: owner.accountId,
    personId: owner.personId,
    familyId: await fixture.createFamily(owner, 'family'),
    token: owner.token,
  };
  caseId = (await fixture.createCase(owner, 'case')).id;

  const message = await app.inject({
    method: 'POST',
    url: `/api/v1/cases/${caseId}/messages`,
    headers: {
      authorization: `Bearer ${family.token}`,
      'idempotency-key': 'g2-message-' + crypto.randomUUID(),
    },
    payload: { content: 'G2 protected-use fixture evidence.' },
  });
  expect(message.statusCode, message.body).toBe(201);
  const messageId = message.json().id as string;

  await admin.query("UPDATE cases SET phase='GOALS' WHERE id=$1", [caseId]);
  await admin.query(
    `INSERT INTO problem_formulations
       (family_id,case_id,version,status,primary_problem,key_factors,evidence_refs,
        unknowns,conflicts,scene_fit,alternative_explanations,reassessment_conditions,
        exit_conditions,user_response,confirmed_by_person_id,confirmed_at,dependency_refs,
        supersedes_version) VALUES
       ($1,$2,1,'CONFIRMED',$3::jsonb,'[]'::jsonb,$4::jsonb,'[]'::jsonb,
        '[]'::jsonb,'DIGITAL_USE','[]'::jsonb,'[]'::jsonb,'[]'::jsonb,$5::jsonb,
        $6,now(),'[]'::jsonb,NULL)`,
    [
      family.familyId,
      caseId,
      JSON.stringify({ text: 'G2 current formulation.' }),
      JSON.stringify([{ type: 'DIALOGUE_MESSAGE', id: messageId }]),
      JSON.stringify({
        kind: 'CONFIRM',
        actorPersonId: family.personId,
        respondedAt: new Date().toISOString(),
      }),
      family.personId,
    ]
  );
  await admin.query(
    `INSERT INTO scene_node_states
       (family_id,case_id,scene_package_version,node_code,source_node_code,status,
        branch_reason_codes,input_refs,output_refs,revision) VALUES
       ($1,$2,'v1','A1001','A1001','AVAILABLE',ARRAY[]::text[],'[]'::jsonb,'[]'::jsonb,1)`,
    [family.familyId, caseId]
  );

  const definitionSemantic = interventionSemantic({
    formulation_dependencies: [],
    supporting_evidence_requirements: [],
    applicable_conditions: [{ fact_ref: 'test.ready', operator: 'EQUALS', value: true }],
    exclusion_or_contraindication_conditions: [],
    age_and_development_scope: {
      min_age_years: null,
      max_age_years: null,
      development_stages: [],
    },
    participation_and_consent_requirements: {
      required_participation_refs: [],
      required_consent_purposes: [],
    },
  });
  sourceRefs = [...definitionSemantic.professional_source_refs];
  requiredFactRefs = [...new Set([
    ...definitionSemantic.applicable_conditions,
    ...definitionSemantic.exclusion_or_contraindication_conditions,
  ].map(({ fact_ref }) => fact_ref))];
  caseVersion = (await admin.query<{ version: number }>(
    'SELECT version FROM cases WHERE id=$1', [caseId]
  )).rows[0]!.version;
  await admin.query(
    `INSERT INTO staff_assignments (account_id,person_id,capability,scope_type,granted_by_account_id)
     VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)`,
    [family.accountId, family.personId]
  );
  const candidate = await createInterventionDefinitionCandidate(
    fixture.pool,
    {
      actor: { accountId: family.accountId, personId: family.personId },
      sceneId: 'DIGITAL_USE',
      interventionCode: 'G2_PROTECTED_' + crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase(),
      semantic: definitionSemantic,
      approvalScope: 'DIGITAL_USE',
      idempotencyKey: 'g2-definition-' + crypto.randomUUID(),
    },
    TEST_ONLY_QUALIFICATION_PROVIDER
  );
  // Model a retained CURRENT chain head under the test admin role; current
  // application-role writes remain CANDIDATE-only.
  const current = await admin.query<{ id: string; intervention_code: string }>(
    `INSERT INTO intervention_definitions
     SELECT (jsonb_populate_record(NULL::intervention_definitions,
       to_jsonb(candidate) || jsonb_build_object(
         'id', uuidv7(), 'intervention_code', candidate.intervention_code || '_CURRENT',
         'definition_state', 'CURRENT'
       ))).*
     FROM intervention_definitions candidate WHERE candidate.id = $1
     RETURNING id, intervention_code`,
    [candidate.id]
  );
  definition = {
    id: current.rows[0]!.id,
    version: candidate.version,
    contentHash: candidate.contentHash,
    sceneId: 'DIGITAL_USE',
    interventionCode: current.rows[0]!.intervention_code,
  };

  const published = await publishExactKnowledge({
    definitionId: definition.id,
    definitionVersion: definition.version,
    contentHash: definition.contentHash,
  }, definitionSemantic);
  version = published.snapshot;
  proof = published.proof;
  artifactIdentity = 'g2-artifact:' + proof.proofId;
  const q = published.qualificationResult;
  qualification = {
    qualificationRef: q.qualificationRef,
    scopeRef: 'DIGITAL_USE',
    scope: proof.qualificationScope,
    reviewerIdentityRef: q.reviewerIdentity,
    reviewerAccountId: q.reviewerAccountId,
    reviewerPersonId: q.reviewerPersonId,
    staffAssignmentRef: proof.staffAssignmentRef,
    status: 'VALID',
    validFrom: q.validFrom,
    validTo: q.validTo,
  };
  approval = {
    proofId: proof.proofId,
    artifactIdentity,
    status: 'APPROVED',
    publicationStatus: 'EFFECTIVE',
    lifecycleStatus: 'CURRENT',
    reviewedAt: proof.reviewedAt,
    effectiveFrom: proof.effectiveFrom,
    effectiveTo: proof.effectiveTo,
  };
  request = {
    actor: { accountId: family.accountId, personId: family.personId },
    familyId: family.familyId,
    caseId,
    caseVersion,
    scenePackageVersion: 'v1',
    definition: {
      definitionId: definition.id,
      definitionVersion: definition.version,
      contentHash: definition.contentHash,
      sceneId: definition.sceneId,
      interventionCode: definition.interventionCode,
    },
    definitionSemantic,
    sourceRefs,
    approvalScope: 'DIGITAL_USE',
    actualUse: { stage: 'GOALS', ageBand: 'ADULT', locale: 'zh-CN' },
    requiredFactRefs,
  };
}, 60_000);

afterAll(async () => {
  await fixture?.close();
  await app?.close();
  await admin.end();
});

async function run(
  requestOverride: ProtectedInterventionUseRequest,
  chosen: ProtectedInterventionUseLedger,
  callback = vi.fn(async (tx: pg.PoolClient) => {
    const { rows: [row] } = await tx.query<{ role: string }>('SELECT current_user AS role');
    return row!.role;
  })
) {
  return {
    callback,
    result: await runProtectedInterventionUse({
      pool: fixture.pool,
      scope: { familyId: family.familyId, accountId: family.accountId, personId: family.personId },
      prepare: async () => requestOverride,
      ledger: chosen,
      localUse: callback,
    }),
  };
}

describe('G2 protected InterventionDefinition use', () => {
  it('runs the protected callback once, inside G1, for the exact mapping', async () => {
    const { callback, result } = await run(request, ledger());
    expect(result).toBe('xiaoshuyin_app');
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('releases independent guarantees only after transaction settlement', async () => {
    const q = dependency(qualification);
    const a = dependency(approval);
    const chosen = composeInterventionProtectedUseLedger({
      version,
      proof,
      artifactIdentity,
      qualification: q,
      approval: a,
    });
    let sawReleasedInside = true;
    const { result } = await run(request, chosen, async () => {
      sawReleasedInside = q.released || a.released;
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(sawReleasedInside).toBe(false);
    expect(q.released).toBe(true);
    expect(a.released).toBe(true);
  });

  it('releases an acquired qualification when approval acquisition throws', async () => {
    const q = dependency(qualification);
    const failure = new Error('approval source failure');
    const chosen = composeInterventionProtectedUseLedger({
      version, proof, artifactIdentity, qualification: q,
      approval: { async acquire() { throw failure; } },
    });
    const callback = vi.fn(async () => 'never');
    await expect(run(request, chosen, callback)).rejects.toBe(failure);
    expect(q.released).toBe(true);
    expect(callback).not.toHaveBeenCalled();
  });

  it('releases qualification even if releasing approval fails', async () => {
    const q = dependency(qualification);
    const chosen = composeInterventionProtectedUseLedger({
      version, proof, artifactIdentity, qualification: q,
      approval: {
        async acquire() {
          return { status: 'ACQUIRED', value: approval, async release() { throw new Error('release failed'); } };
        },
      },
    });
    await expect(run(request, chosen)).rejects.toThrow('PROTECTED_USE_RELEASE_FAILED');
    expect(q.released).toBe(true);
  });

  it.each([
    ['definition hash', (r: ProtectedInterventionUseRequest) => ({ ...r, definition: { ...r.definition, contentHash: 'b'.repeat(64) } }), 'PROTECTED_USE_DEFINITION_MISMATCH'],
    ['scene package', (r: ProtectedInterventionUseRequest) => ({ ...r, scenePackageVersion: 'other' }), 'PROTECTED_USE_SCENE_MISMATCH'],
    ['scene code', (r: ProtectedInterventionUseRequest) => ({ ...r, definition: { ...r.definition, sceneId: 'OTHER' } }), 'PROTECTED_USE_SCENE_MISMATCH'],
    ['source refs', (r: ProtectedInterventionUseRequest) => ({ ...r, sourceRefs: ['other:ref'] }), 'PROTECTED_USE_SOURCE_MISMATCH'],
    ['unapproved planning stage', (r: ProtectedInterventionUseRequest) => ({ ...r, actualUse: { ...r.actualUse, stage: 'PLANNING' } }), 'PROTECTED_USE_APPROVAL_MISMATCH'],
    ['unapproved execution stage', (r: ProtectedInterventionUseRequest) => ({ ...r, actualUse: { ...r.actualUse, stage: 'EXECUTION' } }), 'PROTECTED_USE_APPROVAL_MISMATCH'],
    ['unapproved age band', (r: ProtectedInterventionUseRequest) => ({ ...r, actualUse: { ...r.actualUse, ageBand: 'UNDER_14' as const } }), 'PROTECTED_USE_APPROVAL_MISMATCH'],
    ['unapproved locale', (r: ProtectedInterventionUseRequest) => ({ ...r, actualUse: { ...r.actualUse, locale: 'en-US' } }), 'PROTECTED_USE_APPROVAL_MISMATCH'],
    ['approval scope', (r: ProtectedInterventionUseRequest) => ({ ...r, approvalScope: 'OTHER' }), 'PROTECTED_USE_QUALIFICATION_MISMATCH'],
  ] as const)('denies %s with zero protected callback', async (_label, patch, reason) => {
    const callback = vi.fn(async () => 'never');
    await expect(run(patch(request), ledger(), callback))
      .rejects.toMatchObject({ code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE', reason });
    expect(callback).not.toHaveBeenCalled();
  });

  it.each([
    ['proof content hash', () => ledger({ proof: { ...proof, contentHash: 'b'.repeat(64) } }), 'PROTECTED_USE_APPROVAL_MISMATCH'],
    ['empty artifact identity', () => ledger({ artifact: '' }), 'PROTECTED_USE_ARTIFACT_IDENTITY_MISSING'],
    ['revoked qualification', () => ledger({ qualification: { ...qualification, status: 'REVOKED' as const } }), 'PROTECTED_USE_QUALIFICATION_UNAVAILABLE'],
    ['qualification package', () => ledger({ qualification: { ...qualification, scope: { ...qualification.scope, scenePackageVersion: 'v2' } } }), 'PROTECTED_USE_QUALIFICATION_MISMATCH'],
    ['qualification stage', () => ledger({ qualification: { ...qualification, scope: { ...qualification.scope, stages: ['PLANNING'] } } }), 'PROTECTED_USE_QUALIFICATION_MISMATCH'],
    ['qualification age', () => ledger({ qualification: { ...qualification, scope: { ...qualification.scope, ageBands: ['UNDER_14'] } } }), 'PROTECTED_USE_QUALIFICATION_MISMATCH'],
    ['qualification locale', () => ledger({ qualification: { ...qualification, scope: { ...qualification.scope, locale: 'en-US' } } }), 'PROTECTED_USE_QUALIFICATION_MISMATCH'],
    ['qualification reviewer', () => ledger({ qualification: { ...qualification, reviewerPersonId: crypto.randomUUID() } }), 'PROTECTED_USE_QUALIFICATION_MISMATCH'],
    ['withdrawn approval', () => ledger({ approval: { ...approval, publicationStatus: 'WITHDRAWN' as const } }), 'PROTECTED_USE_APPROVAL_MISMATCH'],
    ['retired approval lifecycle', () => ledger({ approval: { ...approval, lifecycleStatus: 'RETIRED' as const } }), 'PROTECTED_USE_APPROVAL_MISMATCH'],
    ['expired approval time', () => ledger({ approval: { ...approval, effectiveTo: new Date(Date.now() - 1_000).toISOString() } }), 'PROTECTED_USE_APPROVAL_MISMATCH'],
  ] as const)('denies %s with zero protected callback', async (_label, makeLedger, reason) => {
    const callback = vi.fn(async () => 'never');
    await expect(run(request, makeLedger(), callback))
      .rejects.toMatchObject({ code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE', reason });
    expect(callback).not.toHaveBeenCalled();
  });

  it('commits a finite qualification window and keeps it live through protected work', async () => {
    const callback = vi.fn(async () => 'positive');
    const { result } = await run(request, ledger({
      qualification: { ...qualification, validTo: new Date(Date.now() + 60_000).toISOString() },
    }), callback);
    expect(result).toBe('positive');
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('rolls the whole protected transaction back when a finite window expires during work', async () => {
    const auditCount = async () => {
      const { rows: [row] } = await admin.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM business_audit_events WHERE resource_id=$1 AND event_type='INTERVENTION_ELIGIBILITY_EVALUATED'",
        [definition.id]
      );
      return row!.n;
    };
    const before = await auditCount();
    await expect(evaluateCurrentInterventionEligibilityProtected(
      fixture.pool,
      {
        actor: { accountId: family.accountId, personId: family.personId },
        familyId: family.familyId,
        caseId,
        definition: { id: definition.id, version: definition.version, contentHash: definition.contentHash },
      },
      {
        ...passAdapters,
        resolveProtectedFacts: async () => {
          await new Promise((resolve) => setTimeout(resolve, 5_000));
          return { 'test.ready': true };
        },
      },
      ledger({ qualification: { ...qualification, validTo: new Date(Date.now() + 4_000).toISOString() } }),
      exactPackage
    )).rejects.toMatchObject({
      code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
      reason: 'PROTECTED_USE_TIME_INVALID',
    });
    expect(await auditCount()).toBe(before);
  });

  it('denies when either independent source is unavailable, with zero callback', async () => {
    for (const patch of [
      { qualificationAvailable: false },
      { approvalAvailable: false },
    ] as const) {
      const callback = vi.fn(async () => 'never');
      await expect(run(request, ledger(patch), callback))
        .rejects.toMatchObject({ code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE' });
      expect(callback).not.toHaveBeenCalled();
    }
  });

  it('denies an expired publication witness through G1, with zero callback', async () => {
    const tampered: ProtectedInterventionUseLedger = {
      async acquire(tx, requested, bindRelease) {
        const acquired = await ledger().acquire(tx, requested, bindRelease);
        if (acquired.status !== 'ACQUIRED') return acquired;
        return {
          ...acquired,
          witness: {
            ...acquired.witness,
            publication: { ...acquired.witness.publication, revision: acquired.witness.publication.revision + 1 },
          },
        };
      },
    };
    const callback = vi.fn(async () => 'never');
    await expect(run(request, tampered, callback)).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
    expect(callback).not.toHaveBeenCalled();
  });

  it('reads facts and writes the command audit inside the protected interval', async () => {
    const facts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(async (tx) => {
      const { rows: [locked] } = await protectedLockHeld(tx);
      expect(locked!.held).toBeGreaterThan(0);
      return { 'test.ready': true };
    });
    const definitionsBefore = await admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM business_audit_events WHERE resource_id=$1 AND event_type='INTERVENTION_ELIGIBILITY_EVALUATED'",
      [definition.id]
    );
    const result = await evaluateCurrentInterventionEligibilityProtected(
      fixture.pool,
      {
        actor: { accountId: family.accountId, personId: family.personId },
        familyId: family.familyId,
        caseId,
        definition: { id: definition.id, version: definition.version, contentHash: definition.contentHash },
      },
      { ...passAdapters, resolveProtectedFacts: facts },
      ledger(),
      exactPackage
    );
    expect(result.allowed).toBe(true);
    expect(facts).toHaveBeenCalledTimes(1);
    const definitionsAfter = await admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM business_audit_events WHERE resource_id=$1 AND event_type='INTERVENTION_ELIGIBILITY_EVALUATED'",
      [definition.id]
    );
    expect(definitionsAfter.rows[0]!.n).toBe(definitionsBefore.rows[0]!.n + 1);
  });

  it('never starts the exact fact lookup when the independent control deadline has elapsed', async () => {
    const { rows: [clock] } = await admin.query<{ expired_at: Date }>(
      "SELECT clock_timestamp() - interval '1 second' AS expired_at",
    );
    const cutoff = clock!.expired_at.toISOString();
    const readProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
      async (tx, input) => {
        expect(input).toMatchObject({ purpose: 'FAMILY_MANAGEMENT', caseId, caseVersion, validUntil: cutoff,
          definition: { id: definition.id, version: definition.version, contentHash: definition.contentHash },
          requiredFactRefs: ['test.ready'] });
        const { rows: [plan] } = await tx.query(
          `EXPLAIN (ANALYZE, FORMAT JSON) WITH authorized AS MATERIALIZED (
             SELECT $2::uuid AS case_id, $3::uuid AS family_id
              WHERE clock_timestamp() < $1::timestamptz
                AND app_current_purpose() = $4 AND app_family_id() = $3
           )
           SELECT exact_case.ready FROM authorized
           CROSS JOIN LATERAL (
             SELECT c.status='OPEN' AS ready FROM cases c
             WHERE c.id=authorized.case_id AND c.family_id=authorized.family_id AND c.version=$5
             OFFSET 0
           ) exact_case`,
          [input.validUntil, input.caseId, input.familyId, input.purpose, input.caseVersion],
        );
        expect(JSON.stringify(plan?.['QUERY PLAN'])).toMatch(/"Relation Name":"cases"[^}]*"Actual Loops":0/);
        return {};
      },
    );
    await expect(previewCurrentInterventionEligibilityProtected(
      fixture.pool,
      { actor: request.actor, familyId: request.familyId, caseId,
        definition: { id: definition.id, version: definition.version, contentHash: definition.contentHash } },
      { ...passAdapters, resolveProtectedFacts: readProtectedFacts,
        async resolveFactReadWindow() { return { validUntil: cutoff }; } },
      ledger(), exactPackage,
    )).rejects.toMatchObject({ reason: 'PROTECTED_USE_TIME_INVALID' });
    expect(readProtectedFacts).toHaveBeenCalledTimes(1);
  });

  it('preview reads facts inside protection without a command audit', async () => {
    const facts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(async (tx) => {
      const { rows: [locked] } = await protectedLockHeld(tx);
      expect(locked!.held).toBeGreaterThan(0);
      return { 'test.ready': true };
    });
    const before = await admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM business_audit_events WHERE resource_id=$1',
      [definition.id]
    );
    const result = await previewCurrentInterventionEligibilityProtected(
      fixture.pool,
      {
        actor: { accountId: family.accountId, personId: family.personId },
        familyId: family.familyId,
        caseId,
        definition: { id: definition.id, version: definition.version, contentHash: definition.contentHash },
      },
      { ...passAdapters, resolveProtectedFacts: facts },
      ledger(),
      exactPackage
    );
    expect(result.allowed).toBe(true);
    expect(facts).toHaveBeenCalledTimes(1);
    const after = await admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM business_audit_events WHERE resource_id=$1',
      [definition.id]
    );
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
  });

  it('fails closed by default: no production ledger and no protected facts read', async () => {
    const facts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(async () => ({ 'test.ready': true }));
    await expect(evaluateCurrentInterventionEligibilityProtected(
      fixture.pool,
      {
        actor: { accountId: family.accountId, personId: family.personId },
        familyId: family.familyId,
        caseId,
        definition: { id: definition.id, version: definition.version, contentHash: definition.contentHash },
      },
      { ...passAdapters, resolveProtectedFacts: facts },
      undefined,
      exactPackage
    )).rejects.toBeInstanceOf(ProtectedInterventionUseDenied);
    expect(facts).not.toHaveBeenCalled();
  });
});
