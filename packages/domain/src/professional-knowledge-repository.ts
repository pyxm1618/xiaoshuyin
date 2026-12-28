/**
 * Slice 17 Professional Knowledge persistence primitives.
 *
 * All Professional Knowledge SQL lives in @xiaoshuyin/domain. Callers own the
 * transaction, identity context, Staff authorization, external qualification
 * and approval resolution. This module never manufactures those authorities.
 */
import type { Tx } from './repository.js';
import {
  hashProfessionalKnowledgeApprovalBinding,
  hashProfessionalKnowledgeSourceSet,
  hasValidProfessionalQualificationTimestamps,
} from './professional-knowledge.js';
import type {
  ProfessionalKnowledgeSourceSnapshot,
  ProfessionalKnowledgeVersionSnapshot,
  ProfessionalKnowledgeScopeMetadata,
  StaffProfessionalReviewAuthorityResult,
  ProfessionalApprovalProof,
  ProfessionalQualificationResult,
} from './professional-knowledge.js';

interface KnowledgeVersionDbRow {
  id: string;
  knowledge_id: string;
  knowledge_key: string;
  semantic_version: string;
  revision: number;
  lifecycle_status: ProfessionalKnowledgeVersionSnapshot['lifecycleStatus'];
  review_state: ProfessionalKnowledgeVersionSnapshot['reviewState'];
  validity_state: ProfessionalKnowledgeVersionSnapshot['validityState'];
  content: Readonly<Record<string, unknown>>;
  content_hash: string;
  source_set_hash: string;
  scope_metadata: ProfessionalKnowledgeScopeMetadata;
  locale: string;
  released_at: Date | null;
  effective_from: Date | null;
  effective_to: Date | null;
}

interface KnowledgeSourceDbRow {
  source_ref: string;
  source_version: string;
  source_hash: string;
  locator: string | null;
  snapshot_metadata: Readonly<Record<string, string | number | boolean | null>>;
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

export async function setProfessionalKnowledgeAdminContext(
  tx: Tx,
  assignmentId: string
): Promise<void> {
  await tx.query('SELECT app.set_professional_review_context($1)', [assignmentId]);
}

export async function resolveProfessionalReviewStaffAuthority(
  tx: Tx,
  input: {
    assignmentRef: string;
    accountId: string;
    personId: string;
  }
): Promise<StaffProfessionalReviewAuthorityResult> {
  try {
    const { rows } = await tx.query<{ valid: boolean }>(
      `SELECT app.lock_professional_review_assignment_target($1,$2,$3) AS valid`,
      [input.assignmentRef, input.accountId, input.personId]
    );
    if (rows[0]?.valid !== true) {
      return { status: 'INVALID', reason: 'STAFF_ASSIGNMENT_INVALID' };
    }
    return {
      status: 'RESOLVED',
      assignmentRef: input.assignmentRef,
      accountId: input.accountId,
      personId: input.personId,
      capability: 'PROFESSIONAL_REVIEW',
      scope: 'GLOBAL',
    };
  } catch {
    // A database/owner seam failure is not proof invalidity. The surrounding
    // command will roll back and classify this as dependency unavailable.
    return { status: 'UNAVAILABLE', reason: 'STAFF_AUTHORITY_UNAVAILABLE' };
  }
}

export async function verifyProfessionalKnowledgeConsumption(
  tx: Tx,
  input: {
    caseId: string;
    version: ProfessionalKnowledgeVersionSnapshot;
    proof: ProfessionalApprovalProof;
    qualification: Extract<ProfessionalQualificationResult, { status: 'RESOLVED' }>;
  },
): Promise<{ valid: true; validUntil: Date | null } | { valid: false }> {
  const { caseId, version, proof, qualification } = input;
  if (
    proof.approvalStatus !== 'APPROVED' ||
    proof.publicationStatus !== 'EFFECTIVE' ||
    proof.knowledgeId !== version.knowledgeId ||
    proof.semanticVersion !== version.semanticVersion ||
    proof.contentHash !== version.contentHash ||
    proof.sourceSetHash !== version.sourceSetHash ||
    proof.semanticBindingHash !== hashProfessionalKnowledgeApprovalBinding(version) ||
    qualification.qualificationRef !== proof.qualificationRef ||
    qualification.reviewerIdentity !== proof.reviewerIdentity ||
    qualification.reviewerAccountId !== proof.reviewerAccountId ||
    qualification.reviewerPersonId !== proof.reviewerPersonId ||
    !hasValidProfessionalQualificationTimestamps(qualification)
  ) {
    return { valid: false };
  }
  const { rows } = await tx.query<{ valid: boolean; valid_until: Date | null }>(
    `SELECT valid, valid_until
       FROM app.verify_professional_knowledge_consumption(
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14
       )`,
    [
      caseId, version.id, version.revision, proof.proofId, proof.semanticBindingHash,
      proof.reviewerAccountId, proof.reviewerPersonId, proof.reviewerIdentity,
      proof.staffAssignmentRef, qualification.qualificationRef, qualification.scope,
      proof.scope, qualification.validFrom, qualification.validTo,
    ],
  );
  const decision = rows[0];
  if (!decision || rows.length !== 1) {
    throw new Error('Professional Knowledge consumption authority returned an invalid result');
  }
  return decision.valid ? { valid: true, validUntil: decision.valid_until } : { valid: false };
}

type PublishedApprovalBinding = {
  version: ProfessionalKnowledgeVersionSnapshot;
  proof: ProfessionalApprovalProof;
};

function publishedApprovalBindingParameters({ version, proof }: PublishedApprovalBinding) {
  return [
    version.id, version.revision, proof.proofId, proof.semanticBindingHash,
    proof.reviewerAccountId, proof.reviewerPersonId, proof.reviewerIdentity,
    proof.staffAssignmentRef, proof.qualificationRef, proof.qualificationScope, proof.scope,
  ];
}

export async function verifyProfessionalKnowledgePublicationBinding(
  tx: Tx,
  input: PublishedApprovalBinding & { caseId: string },
): Promise<{ valid: true; validUntil: Date | null } | { valid: false }> {
  const { rows } = await tx.query<{ valid: boolean; valid_until: Date | null }>(
    `SELECT valid, valid_until FROM app.verify_professional_knowledge_publication_binding(
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
    )`,
    [input.caseId, ...publishedApprovalBindingParameters(input)],
  );
  const decision = rows[0];
  if (!decision || rows.length !== 1) {
    throw new Error('Professional Knowledge publication binding returned an invalid result');
  }
  return decision.valid ? { valid: true, validUntil: decision.valid_until } : { valid: false };
}

export type ProfessionalKnowledgeAdminStaffWindow =
  | { status: 'RESOLVED'; checkedAt: Date; validUntil: Date | null }
  | { status: 'INVALID' }
  | { status: 'UNAVAILABLE' };

/** Run on the existing ADMIN transaction after verifying the exact published Approval. */
export async function readProfessionalKnowledgeAdminStaffWindow(
  tx: Tx,
  input: PublishedApprovalBinding,
): Promise<ProfessionalKnowledgeAdminStaffWindow> {
  try {
    const { rows } = await tx.query<{ valid: boolean; checked_at: Date | null; valid_until: Date | null }>(
      `SELECT valid, checked_at, valid_until FROM app.read_professional_knowledge_admin_staff_window(
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
      )`,
      publishedApprovalBindingParameters(input),
    );
    const decision = rows[0];
    if (!decision || rows.length !== 1) return { status: 'UNAVAILABLE' };
    if (decision.valid === false) return { status: 'INVALID' };
    if (decision.valid !== true || decision.checked_at === null || !Number.isFinite(decision.checked_at.getTime()) ||
        (decision.valid_until !== null && !Number.isFinite(decision.valid_until.getTime()))) {
      return { status: 'UNAVAILABLE' };
    }
    return { status: 'RESOLVED', checkedAt: decision.checked_at, validUntil: decision.valid_until };
  } catch {
    return { status: 'UNAVAILABLE' };
  }
}

export async function lockCurrentProfessionalReviewAssignmentAtReview(
  tx: Tx,
  input: { assignmentId: string; accountId: string; personId: string; reviewedAt: string }
): Promise<Date | null> {
  // Staff revocation and Account disable both use this account lock.
  await tx.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('AUTH_ACCOUNT:' || ($1::uuid)::text, 0))",
    [input.accountId]
  );
  const { rows } = await tx.query<{ checked_at: Date }>(
    `WITH decision_clock AS MATERIALIZED (SELECT clock_timestamp() AS checked_at)
     SELECT checked_at
       FROM staff_assignments CROSS JOIN decision_clock
      WHERE id = $1
        AND granted_at <= $4
        AND valid_from <= $4
        AND valid_from <= checked_at
        AND (valid_until IS NULL OR valid_until > checked_at)
        AND app.validate_professional_review_assignment($1, $2, $3)`,
    [input.assignmentId, input.accountId, input.personId, input.reviewedAt]
  );
  return rows[0]?.checked_at ?? null;
}

async function insertSources(
  tx: Tx,
  versionId: string,
  knowledgeRevision: number,
  sources: readonly ProfessionalKnowledgeSourceSnapshot[]
): Promise<void> {
  for (let index = 0; index < sources.length; index += 1) {
    const source = sources[index]!;
    await tx.query(
      `INSERT INTO professional_knowledge_sources
         (knowledge_version_id, knowledge_revision, ordinal, source_ref, source_version,
          source_hash, locator, snapshot_metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
      [
        versionId,
        knowledgeRevision,
        index + 1,
        source.sourceRef,
        source.sourceVersion,
        source.sourceHash,
        source.locator,
        JSON.stringify(source.metadata),
      ]
    );
  }
}

export async function createProfessionalKnowledgeCandidate(
  tx: Tx,
  input: {
    knowledgeKey: string;
    semanticVersion: string;
    content: Readonly<Record<string, unknown>>;
    contentHash: string;
    sourceSetHash: string;
    sources: readonly ProfessionalKnowledgeSourceSnapshot[];
    scope: ProfessionalKnowledgeScopeMetadata;
    accountId: string;
    personId: string;
  }
): Promise<{ knowledgeId: string; versionId: string; revision: number }> {
  const item = await tx.query<{ id: string }>(
    `INSERT INTO professional_knowledge_items
       (knowledge_key, created_by_account_id, created_by_person_id)
     VALUES ($1,$2,$3)
     RETURNING id`,
    [input.knowledgeKey, input.accountId, input.personId]
  );
  const knowledgeId = item.rows[0]!.id;
  const version = await tx.query<{ id: string; revision: number }>(
    `INSERT INTO professional_knowledge_versions
       (knowledge_id, semantic_version, content, content_hash, source_set_hash,
        scope_metadata, locale, created_by_account_id, created_by_person_id)
     VALUES ($1,$2,$3::jsonb,$4,$5,$6::jsonb,$7,$8,$9)
     RETURNING id, revision`,
    [
      knowledgeId,
      input.semanticVersion,
      JSON.stringify(input.content),
      input.contentHash,
      input.sourceSetHash,
      JSON.stringify(input.scope),
      input.scope.locale,
      input.accountId,
      input.personId,
    ]
  );
  const row = version.rows[0]!;
  await insertSources(tx, row.id, row.revision, input.sources);
  return { knowledgeId, versionId: row.id, revision: row.revision };
}

export async function createProfessionalKnowledgeSuccessor(
  tx: Tx,
  input: {
    knowledgeId: string;
    predecessorVersionId: string;
    expectedPredecessorRevision: number;
    semanticVersion: string;
    content: Readonly<Record<string, unknown>>;
    contentHash: string;
    sourceSetHash: string;
    sources: readonly ProfessionalKnowledgeSourceSnapshot[];
    scope: ProfessionalKnowledgeScopeMetadata;
    accountId: string;
    personId: string;
  }
): Promise<{ versionId: string; revision: number }> {
  const predecessor = await tx.query<{ lifecycle_status: string; revision: number }>(
    `SELECT lifecycle_status, revision
       FROM professional_knowledge_versions
      WHERE id = $1 AND knowledge_id = $2
      FOR UPDATE`,
    [input.predecessorVersionId, input.knowledgeId]
  );
  const current = predecessor.rows[0];
  if (current?.lifecycle_status !== 'PUBLISHED') {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_PREDECESSOR_NOT_PUBLISHED'), {
      code: 'PROFESSIONAL_KNOWLEDGE_STATE_CONFLICT',
    });
  }
  if (current.revision !== input.expectedPredecessorRevision) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_STALE_PREDECESSOR_REVISION'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONFLICT',
    });
  }

  // Reserve the predecessor chain head in the same transaction. This makes
  // successor-create vs retire a real CAS race: once a successor exists, a
  // stale retirement cannot also commit as if the chain were unchanged.
  const reserved = await tx.query<{ revision: number }>(
    `UPDATE professional_knowledge_versions
        SET revision = revision + 1
      WHERE id = $1
        AND revision = $2
        AND lifecycle_status = 'PUBLISHED'
      RETURNING revision`,
    [input.predecessorVersionId, input.expectedPredecessorRevision]
  );
  if (reserved.rowCount !== 1) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_SUCCESSOR_CHAIN_CONFLICT'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONFLICT',
    });
  }

  const version = await tx.query<{ id: string; revision: number }>(
    `INSERT INTO professional_knowledge_versions
       (knowledge_id, semantic_version, content, content_hash, source_set_hash,
        scope_metadata, locale, supersedes_version_id,
        created_by_account_id, created_by_person_id)
     VALUES ($1,$2,$3::jsonb,$4,$5,$6::jsonb,$7,$8,$9,$10)
     RETURNING id, revision`,
    [
      input.knowledgeId,
      input.semanticVersion,
      JSON.stringify(input.content),
      input.contentHash,
      input.sourceSetHash,
      JSON.stringify(input.scope),
      input.scope.locale,
      input.predecessorVersionId,
      input.accountId,
      input.personId,
    ]
  );
  const row = version.rows[0]!;
  await insertSources(tx, row.id, row.revision, input.sources);
  return { versionId: row.id, revision: row.revision };
}

export async function editProfessionalKnowledgeCandidate(
  tx: Tx,
  input: {
    versionId: string;
    expectedRevision: number;
    content: Readonly<Record<string, unknown>>;
    contentHash: string;
    sourceSetHash: string;
    sources: readonly ProfessionalKnowledgeSourceSnapshot[];
    scope: ProfessionalKnowledgeScopeMetadata;
  }
): Promise<number> {
  const locked = await tx.query<{ lifecycle_status: string; revision: number }>(
    `SELECT lifecycle_status, revision
       FROM professional_knowledge_versions
      WHERE id = $1
      FOR UPDATE`,
    [input.versionId]
  );
  const current = locked.rows[0];
  if (
    !current ||
    current.lifecycle_status !== 'CANDIDATE' ||
    current.revision !== input.expectedRevision
  ) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_STALE_REVISION'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONFLICT',
    });
  }

  const updated = await tx.query<{ revision: number }>(
    `UPDATE professional_knowledge_versions
        SET content = $2::jsonb,
            content_hash = $3,
            source_set_hash = $4,
            scope_metadata = $5::jsonb,
            locale = $6,
            review_state = 'PENDING',
            validity_state = 'UNKNOWN',
            revision = revision + 1
      WHERE id = $1 AND revision = $7 AND lifecycle_status = 'CANDIDATE'
      RETURNING revision`,
    [
      input.versionId,
      JSON.stringify(input.content),
      input.contentHash,
      input.sourceSetHash,
      JSON.stringify(input.scope),
      input.scope.locale,
      input.expectedRevision,
    ]
  );
  if (updated.rowCount !== 1) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_STALE_REVISION'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONFLICT',
    });
  }

  await insertSources(tx, input.versionId, updated.rows[0]!.revision, input.sources);
  return updated.rows[0]!.revision;
}

export async function lockProfessionalKnowledgeVersion(
  tx: Tx,
  versionId: string
): Promise<ProfessionalKnowledgeVersionSnapshot | null> {
  const version = await tx.query<KnowledgeVersionDbRow>(
    `SELECT
       v.id, v.knowledge_id, i.knowledge_key, v.semantic_version, v.revision,
       v.lifecycle_status, v.review_state, v.validity_state, v.content,
       v.content_hash, v.source_set_hash, v.scope_metadata, v.locale,
       v.released_at, v.effective_from, v.effective_to
     FROM professional_knowledge_versions v
     JOIN professional_knowledge_items i ON i.id = v.knowledge_id
     WHERE v.id = $1
     FOR UPDATE OF v`,
    [versionId]
  );
  const row = version.rows[0];
  if (!row) return null;

  const sources = await tx.query<KnowledgeSourceDbRow>(
    `SELECT source_ref, source_version, source_hash, locator, snapshot_metadata
       FROM professional_knowledge_sources
      WHERE knowledge_version_id = $1
        AND knowledge_revision = (
          SELECT max(snapshot.knowledge_revision)
            FROM professional_knowledge_sources snapshot
           WHERE snapshot.knowledge_version_id = $1
             AND snapshot.knowledge_revision <= $2
        )
      ORDER BY ordinal`,
    [versionId, row.revision]
  );

  return {
    id: row.id,
    knowledgeId: row.knowledge_id,
    knowledgeKey: row.knowledge_key,
    semanticVersion: row.semantic_version,
    revision: row.revision,
    lifecycleStatus: row.lifecycle_status,
    reviewState: row.review_state,
    validityState: row.validity_state,
    content: row.content,
    contentHash: row.content_hash,
    sourceSetHash: row.source_set_hash,
    sources: sources.rows.map((source) => ({
      sourceRef: source.source_ref,
      sourceVersion: source.source_version,
      sourceHash: source.source_hash,
      locator: source.locator,
      metadata: source.snapshot_metadata,
    })),
    scope: row.scope_metadata,
    releasedAt: iso(row.released_at),
    effectiveFrom: iso(row.effective_from),
    effectiveTo: iso(row.effective_to),
  };
}

export async function getProfessionalKnowledgeCreatorIdentity(
  tx: Tx,
  versionId: string
): Promise<{ accountId: string; personId: string } | null> {
  const { rows } = await tx.query<{
    created_by_account_id: string;
    created_by_person_id: string;
  }>(
    `SELECT created_by_account_id, created_by_person_id
       FROM professional_knowledge_versions
      WHERE id = $1`,
    [versionId]
  );
  const row = rows[0];
  return row
    ? { accountId: row.created_by_account_id, personId: row.created_by_person_id }
    : null;
}

interface ProfessionalCommitAuthorization {
  accountId: string;
  personId: string;
  assignmentId: string;
  idempotencyKeyHash: string;
  requestHash: string;
  authorityClockOffsetMs: number;
  qualificationValidFrom: string;
  qualificationValidTo: string | null;
  sign: (payload: string) => { keyId: string; mac: Buffer };
}

async function commitVerifiedProfessionalKnowledge(
  tx: Tx,
  operation:
    | 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD'
    | 'PROFESSIONAL_KNOWLEDGE_RELEASE'
    | 'DEFINITION_PREPARE'
    | 'DEFINITION_COMPLETE',
  version: ProfessionalKnowledgeVersionSnapshot,
  authorization: ProfessionalCommitAuthorization,
  evidence: object,
  publicationEffectiveFrom?: Date
): Promise<number | null> {
  const { sign, ...binding } = authorization;
  return submitSignedDecision(
    tx,
    {
      operation,
      ...binding,
      target: {
        versionId: version.id,
        revision: version.revision,
        knowledgeId: version.knowledgeId,
        knowledgeKey: version.knowledgeKey,
        semanticVersion: version.semanticVersion,
        contentHash: version.contentHash,
        sourceSetHash: version.sourceSetHash,
        scope: version.scope,
        semanticBindingHash: hashProfessionalKnowledgeApprovalBinding(version),
      },
      evidence,
      publicationEffectiveFrom,
    },
    sign
  );
}

async function submitSignedDecision(
  tx: Tx,
  command: object,
  sign: ProfessionalCommitAuthorization['sign']
) {
  const {
    rows: [transaction],
  } = await tx.query<{ id: string; issued_at: string }>(
    'SELECT pg_current_xact_id()::text AS id, clock_timestamp()::text AS issued_at'
  );
  if (!transaction) throw new Error('Professional knowledge commit transaction context missing');
  const payload = JSON.stringify({
    ...command,
    protocol: 'xiaoshuyin.professional-knowledge.commit.v1',
    transactionId: transaction.id,
    issuedAt: transaction.issued_at,
  });
  const { keyId, mac } = sign(payload);
  const committed = await tx.query<{ revision: number | null }>(
    'SELECT app.commit_professional_knowledge($1,$2,$3) AS revision',
    [keyId, payload, mac]
  );
  return committed.rows[0]?.revision ?? null;
}

export async function writeDefinitionCreation(
  tx: Tx,
  command: object,
  sign: ProfessionalCommitAuthorization['sign']
) {
  const revision = await submitSignedDecision(tx, command, sign);
  if (revision !== 1) throw new Error('DEFINITION_CREATION_FAILED');
}

export async function readDefinitionCreation(tx: Tx, versionId: string) {
  const {
    rows: [row],
  } = await tx.query<{
    creation: {
      accountId: string;
      personId: string;
      assignmentId: string;
      operation: string;
      target: object;
      evidence: { qualificationRef: string };
      requestHash: string;
      idempotencyKeyHash: string;
    } | null;
  }>('SELECT app.read_definition_creation($1) AS creation', [versionId]);
  return row?.creation ?? null;
}

export async function readDefinitionReview(tx: Tx, version: ProfessionalKnowledgeVersionSnapshot) {
  const result = await tx.query<{
    reviewId: string;
    accountId: string;
    personId: string;
    assignmentRef: string;
    reviewerIdentity: string;
    qualificationRef: string;
  }>(
    `SELECT r.id AS "reviewId", r.reviewer_account_id AS "accountId", r.reviewer_person_id AS "personId",
       r.staff_assignment_ref AS "assignmentRef",r.reviewer_identity AS "reviewerIdentity",
       r.qualification_ref AS "qualificationRef"
     FROM professional_knowledge_review_evidence r
    WHERE r.knowledge_version_id=$1 AND r.reviewed_revision+1=$2 AND r.review_outcome='REVIEWED'
      AND r.content_hash=$3 AND r.source_set_hash=$4 AND r.reviewed_at<=clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM professional_knowledge_review_evidence n
        WHERE n.knowledge_version_id=r.knowledge_version_id AND n.id<>r.id
          AND (n.reviewed_revision>=r.reviewed_revision OR n.recorded_at>=r.recorded_at))`,
    [version.id, version.revision, version.contentHash, version.sourceSetHash]
  );
  return result.rowCount === 1 ? result.rows[0]! : null;
}

export async function appendProfessionalKnowledgeReviewEvidence(
  tx: Tx,
  input: {
    version: ProfessionalKnowledgeVersionSnapshot;
    reviewerIdentity: string;
    qualificationRef: string;
    reviewOutcome: 'REVIEWED' | 'NEEDS_REVIEW' | 'NO_MATERIAL_IMPACT';
    reviewReasonCode?: string | null;
    reviewedAt: Date;
    nextReviewState: ProfessionalKnowledgeVersionSnapshot['reviewState'];
    nextValidityState: ProfessionalKnowledgeVersionSnapshot['validityState'];
    authorization: ProfessionalCommitAuthorization;
  }
): Promise<number> {
  const { version, authorization, ...evidence } = input;
  const revision = await commitVerifiedProfessionalKnowledge(
    tx, 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORD', version, authorization, evidence
  );
  if (revision === null) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_STALE_REVISION'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONFLICT',
    });
  }
  return revision;
}

export async function appendConsumedProfessionalApprovalEvidence(
  tx: Tx,
  versionId: string,
  proof: ProfessionalApprovalProof,
  sceneBindingRef: {
    readonly sceneCode: string;
    readonly scenePackageVersion: string;
    readonly knowledgeId: string;
    readonly semanticVersion: string;
    readonly contentHash: string;
    readonly sourceSetHash: string;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO professional_knowledge_approval_evidence
       (knowledge_version_id, approval_proof_ref, content_hash, source_set_hash,
        semantic_binding_hash, approval_scope, reviewer_identity, reviewer_account_id,
        reviewer_person_id, staff_assignment_ref, qualification_ref, qualification_scope,
        reviewed_at, effective_from, effective_to,
        professional_content_package_ref, scene_binding_ref)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16::jsonb,$17::jsonb)`,
    [
      versionId,
      proof.proofId,
      proof.contentHash,
      proof.sourceSetHash,
      proof.semanticBindingHash ?? null,
      JSON.stringify(proof.scope),
      proof.reviewerIdentity,
      proof.reviewerAccountId,
      proof.reviewerPersonId,
      proof.staffAssignmentRef,
      proof.qualificationRef,
      JSON.stringify(proof.qualificationScope),
      proof.reviewedAt,
      proof.effectiveFrom,
      proof.effectiveTo,
      proof.professionalContentPackageRef === undefined
        ? null
        : JSON.stringify(proof.professionalContentPackageRef),
      JSON.stringify(sceneBindingRef),
    ]
  );
}

export async function appendProfessionalKnowledgeAudit(
  tx: Tx,
  input: {
    actorAccountId: string;
    eventType:
      | 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_CREATED'
      | 'PROFESSIONAL_KNOWLEDGE_CANDIDATE_EDITED'
      | 'PROFESSIONAL_KNOWLEDGE_REVIEW_RECORDED'
      | 'PROFESSIONAL_KNOWLEDGE_RELEASED'
      | 'PROFESSIONAL_KNOWLEDGE_SUPERSEDED'
      | 'PROFESSIONAL_KNOWLEDGE_RETIRED'
      | 'PROFESSIONAL_KNOWLEDGE_VALIDITY_CHANGED';
    versionId: string;
    metadata: Readonly<Record<string, unknown>>;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO business_audit_events
       (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
     VALUES (NULL,$1,$2,'PROFESSIONAL_KNOWLEDGE',$3,$4::jsonb)`,
    [
      input.actorAccountId,
      input.eventType,
      input.versionId,
      JSON.stringify(input.metadata),
    ]
  );
}


export async function appendProfessionalKnowledgeAuthorityDenialReceipt(
  tx: Tx,
  input: {
    versionId: string;
    denialFingerprint: string;
    decisionCategory: 'INVALID' | 'UNAVAILABLE';
    reasonCode:
      | 'APPROVAL_INVALID'
      | 'APPROVAL_UNAVAILABLE'
      | 'APPROVAL_PROOF_ID_MISMATCH'
      | 'STAFF_AUTHORITY_INVALID'
      | 'STAFF_AUTHORITY_UNAVAILABLE'
      | 'PROFESSIONAL_QUALIFICATION_INVALID'
      | 'PROFESSIONAL_QUALIFICATION_UNAVAILABLE'
      | 'SCENE_PACKAGE_BINDING_INVALID'
      | 'SCENE_PACKAGE_BINDING_UNAVAILABLE'
      | 'INTERVENTION_DEFINITION_INVALID'
      | 'INTERVENTION_DEFINITION_UNAVAILABLE';
    dependencyCategory:
      | 'APPROVAL'
      | 'STAFF_AUTHORITY'
      | 'PROFESSIONAL_QUALIFICATION'
      | 'SCENE_PACKAGE_BINDING'
      | 'INTERVENTION_DEFINITION'
      | null;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO business_audit_events
       (family_id, actor_account_id, event_type, resource_type, resource_id, metadata)
     VALUES (
       NULL,
       app_account_id(),
       'PROFESSIONAL_KNOWLEDGE_AUTHORITY_DENIED',
       'PROFESSIONAL_KNOWLEDGE',
       $1,
       jsonb_build_object(
         'denialFingerprint', $2::text,
         'decisionCategory', $3::text,
         'reasonCode', $4::text,
         'dependencyCategory', $5::text
       )
     )
     ON CONFLICT DO NOTHING`,
    [
      input.versionId,
      input.denialFingerprint,
      input.decisionCategory,
      input.reasonCode,
      input.dependencyCategory,
    ]
  );
}


export async function releaseProfessionalKnowledgeVersion(
  tx: Tx,
  input: {
    versionId: string;
    expectedRevision: number;
    effectiveFrom: Date;
    effectiveTo?: Date | null;
  }
): Promise<number> {
  const updated = await tx.query<{ revision: number }>(
    `UPDATE professional_knowledge_versions
        SET lifecycle_status = 'PUBLISHED',
            released_at = clock_timestamp(),
            effective_from = $3,
            effective_to = $4,
            revision = revision + 1
      WHERE id = $1
        AND revision = $2
        AND lifecycle_status = 'CANDIDATE'
        AND review_state = 'CURRENT'
        AND validity_state = 'VALID'
      RETURNING revision`,
    [input.versionId, input.expectedRevision, input.effectiveFrom, input.effectiveTo ?? null]
  );
  if (updated.rowCount !== 1) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_RELEASE_CONFLICT'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONFLICT',
    });
  }
  return updated.rows[0]!.revision;
}


export async function releaseProfessionalKnowledgeVersionWithApprovalEvidence(
  tx: Tx,
  input: {
    version: ProfessionalKnowledgeVersionSnapshot;
    authorization: ProfessionalCommitAuthorization;
    effectiveFrom: Date;
    proof: ProfessionalApprovalProof;
    conversion?: { decision: object; revision: number; reread: () => Promise<void> };
    sceneBindingRef: {
      readonly sceneCode: string;
      readonly scenePackageVersion: string;
      readonly knowledgeId: string;
      readonly semanticVersion: string;
      readonly contentHash: string;
      readonly sourceSetHash: string;
    };
  }
): Promise<number> {
  const evidence = {
    approvalProofRef: input.proof.proofId,
    contentHash: input.proof.contentHash,
    sourceSetHash: input.proof.sourceSetHash,
    semanticBindingHash: input.proof.semanticBindingHash ?? null,
    approvalScope: input.proof.scope,
    reviewerIdentity: input.proof.reviewerIdentity,
    reviewerAccountId: input.proof.reviewerAccountId,
    reviewerPersonId: input.proof.reviewerPersonId,
    staffAssignmentRef: input.proof.staffAssignmentRef,
    qualificationRef: input.proof.qualificationRef,
    qualificationScope: input.proof.qualificationScope,
    reviewedAt: input.proof.reviewedAt,
    effectiveFrom: input.proof.effectiveFrom,
    effectiveTo: input.proof.effectiveTo ?? null,
    professionalContentPackageRef: input.proof.professionalContentPackageRef ?? null,
    sceneBindingRef: input.sceneBindingRef,
  };
  const bound = input.conversion ? { ...evidence, conversion: input.conversion.decision } : evidence;
  if (input.conversion) {
    const prepared = await commitVerifiedProfessionalKnowledge(
      tx,
      'DEFINITION_PREPARE',
      input.version,
      input.authorization,
      bound,
      input.effectiveFrom
    );
    if (prepared !== input.conversion.revision + 1) throw new Error('DEFINITION_PREPARE_FAILED');
    await input.conversion.reread();
  }
  const revision = await commitVerifiedProfessionalKnowledge(
    tx,
    input.conversion ? 'DEFINITION_COMPLETE' : 'PROFESSIONAL_KNOWLEDGE_RELEASE',
    input.version,
    input.authorization,
    bound,
    input.effectiveFrom
  );
  if (revision === null) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_RELEASE_CONFLICT'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONFLICT',
    });
  }
  return revision;
}

export async function getProfessionalKnowledgePredecessorId(
  tx: Tx,
  versionId: string
): Promise<string | null> {
  const { rows } = await tx.query<{ supersedes_version_id: string | null }>(
    `SELECT supersedes_version_id
       FROM professional_knowledge_versions
      WHERE id = $1`,
    [versionId]
  );
  return rows[0]?.supersedes_version_id ?? null;
}

export async function markProfessionalKnowledgeVersionSuperseded(
  tx: Tx,
  input: { versionId: string }
): Promise<void> {
  const updated = await tx.query(
    `UPDATE professional_knowledge_versions
        SET lifecycle_status = 'SUPERSEDED',
            revision = revision + 1
      WHERE id = $1 AND lifecycle_status = 'PUBLISHED'`,
    [input.versionId]
  );
  if (updated.rowCount !== 1) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_SUPERSEDE_CONFLICT'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONFLICT',
    });
  }
}

export async function retireProfessionalKnowledgeVersion(
  tx: Tx,
  input: { versionId: string; expectedRevision: number }
): Promise<number> {
  const updated = await tx.query<{ revision: number }>(
    `UPDATE professional_knowledge_versions
        SET lifecycle_status = 'RETIRED',
            revision = revision + 1
      WHERE id = $1
        AND revision = $2
        AND lifecycle_status IN ('CANDIDATE','PUBLISHED')
        AND NOT EXISTS (
          SELECT 1
            FROM professional_knowledge_versions successor
           WHERE successor.supersedes_version_id = professional_knowledge_versions.id
             AND successor.lifecycle_status = 'CANDIDATE'
        )
      RETURNING revision`,
    [input.versionId, input.expectedRevision]
  );
  if (updated.rowCount !== 1) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_RETIRE_CONFLICT'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONFLICT',
    });
  }
  return updated.rows[0]!.revision;
}

export async function applyProfessionalKnowledgeDependencyState(
  tx: Tx,
  input: {
    versionId: string;
    expectedRevision: number;
    reviewState: ProfessionalKnowledgeVersionSnapshot['reviewState'];
    validityState: ProfessionalKnowledgeVersionSnapshot['validityState'];
  }
): Promise<number> {
  const updated = await tx.query<{ revision: number }>(
    `UPDATE professional_knowledge_versions
        SET review_state = $3,
            validity_state = $4,
            revision = revision + 1
      WHERE id = $1 AND revision = $2
      RETURNING revision`,
    [
      input.versionId,
      input.expectedRevision,
      input.reviewState,
      input.validityState,
    ]
  );
  if (updated.rowCount !== 1) {
    throw Object.assign(new Error('PROFESSIONAL_KNOWLEDGE_DEPENDENCY_CONFLICT'), {
      code: 'PROFESSIONAL_KNOWLEDGE_CONFLICT',
    });
  }
  return updated.rows[0]!.revision;
}


export async function getProfessionalKnowledgeVersion(
  tx: Tx,
  versionId: string
): Promise<ProfessionalKnowledgeVersionSnapshot | null> {
  const version = await tx.query<KnowledgeVersionDbRow>(
    `SELECT
       v.id, v.knowledge_id, i.knowledge_key, v.semantic_version, v.revision,
       v.lifecycle_status, v.review_state, v.validity_state, v.content,
       v.content_hash, v.source_set_hash, v.scope_metadata, v.locale,
       v.released_at, v.effective_from, v.effective_to
     FROM professional_knowledge_versions v
     JOIN professional_knowledge_items i ON i.id = v.knowledge_id
     WHERE v.id = $1`,
    [versionId]
  );
  const row = version.rows[0];
  if (!row) return null;
  const sources = await tx.query<KnowledgeSourceDbRow>(
    `SELECT source_ref, source_version, source_hash, locator, snapshot_metadata
       FROM professional_knowledge_sources
      WHERE knowledge_version_id = $1
        AND knowledge_revision = (
          SELECT max(snapshot.knowledge_revision)
            FROM professional_knowledge_sources snapshot
           WHERE snapshot.knowledge_version_id = $1
             AND snapshot.knowledge_revision <= $2
        )
      ORDER BY ordinal`,
    [versionId, row.revision]
  );
  return {
    id: row.id,
    knowledgeId: row.knowledge_id,
    knowledgeKey: row.knowledge_key,
    semanticVersion: row.semantic_version,
    revision: row.revision,
    lifecycleStatus: row.lifecycle_status,
    reviewState: row.review_state,
    validityState: row.validity_state,
    content: row.content,
    contentHash: row.content_hash,
    sourceSetHash: row.source_set_hash,
    sources: sources.rows.map((source) => ({
      sourceRef: source.source_ref,
      sourceVersion: source.source_version,
      sourceHash: source.source_hash,
      locator: source.locator,
      metadata: source.snapshot_metadata,
    })),
    scope: row.scope_metadata,
    releasedAt: iso(row.released_at),
    effectiveFrom: iso(row.effective_from),
    effectiveTo: iso(row.effective_to),
  };
}

export interface ProfessionalKnowledgeAuditRow {
  id: string;
  actor_account_id: string;
  event_type: string;
  resource_id: string;
  metadata: Readonly<Record<string, unknown>>;
  occurred_at: Date;
}

export async function readProfessionalKnowledgeAuditHistory(
  tx: Tx,
  versionId: string
): Promise<ProfessionalKnowledgeAuditRow[]> {
  const { rows } = await tx.query<ProfessionalKnowledgeAuditRow>(
    `SELECT id, actor_account_id, event_type, resource_id, metadata, occurred_at
       FROM business_audit_events
      WHERE family_id IS NULL
        AND resource_type = 'PROFESSIONAL_KNOWLEDGE'
        AND resource_id = $1
      ORDER BY occurred_at, id`,
    [versionId]
  );
  return rows;
}

/** Exact internal publication witness from an already authorized server caller. */
export interface InternalPublicationUseBinding {
  readonly accountId: string;
  readonly personId: string;
  readonly familyId: string;
  readonly caseId: string;
  readonly purpose: 'FAMILY_MANAGEMENT' | 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION';
  readonly versionId: string;
  readonly revision: number;
  readonly proof: Pick<ProfessionalApprovalProof,
    | 'proofId' | 'knowledgeId' | 'semanticVersion' | 'contentHash' | 'sourceSetHash' | 'semanticBindingHash'
    | 'scope' | 'reviewerIdentity' | 'reviewerAccountId' | 'reviewerPersonId' | 'staffAssignmentRef'
    | 'qualificationRef' | 'qualificationScope' | 'reviewedAt' | 'effectiveFrom' | 'effectiveTo'
    | 'professionalContentPackageRef'
  >;
}

/** Locks and the decision exist only within this checked-out transaction. */
export async function runInternalPublicationUse<T>(
  tx: Tx,
  binding: InternalPublicationUseBinding,
  localUse: () => Promise<T>,
): Promise<T> {
  const { accountId, personId, familyId, caseId, purpose, versionId, revision, proof } = binding;
  const witness = JSON.stringify({ accountId, personId, familyId, caseId, purpose, versionId, revision, proof });
  const lock = await tx.query<{ locked: boolean }>(
    'SELECT app.lock_professional_publication_use($1) AS locked', [witness],
  );
  if (lock.rows[0]?.locked !== true) throw new Error('PROFESSIONAL_PUBLICATION_USE_DENIED');

  // This separate top-level statement gets a new READ COMMITTED snapshot
  // after all acquisition has completed. Keep it separate from the lock query.
  const validationStarted = performance.now();
  const validation = await tx.query<{ valid: boolean; valid_until: Date | null; remaining_ms: number | null }>(
    `SELECT valid, valid_until,
            extract(epoch FROM valid_until - clock_timestamp())::double precision * 1000 AS remaining_ms
       FROM app.validate_professional_publication_use($1)`, [witness],
  );
  const decision = validation.rows[0];
  if (decision?.valid !== true) throw new Error('PROFESSIONAL_PUBLICATION_USE_DENIED');
  // Anchor the database's remaining duration at request start, conservatively
  // charging the round trip and scheduling delay before entering the callback.
  if (decision.valid_until !== null && (
    decision.remaining_ms === null ||
    !Number.isFinite(decision.remaining_ms) ||
    performance.now() - validationStarted >= decision.remaining_ms
  )) {
    throw new Error('PROFESSIONAL_PUBLICATION_USE_EXPIRED');
  }
  const result = await localUse();
  const { rows: [fence] } = await tx.query<{ valid: boolean }>(
    'SELECT $1::timestamptz IS NULL OR clock_timestamp() < $1::timestamptz AS valid',
    [decision.valid_until],
  );
  if (fence?.valid !== true) throw new Error('PROFESSIONAL_PUBLICATION_USE_EXPIRED');
  return result;
}

/** Staff administrative metadata, not a review task or authorization to inspect content. */
export async function listProfessionalCandidateMetadata(tx: Tx, after: string | null) {
  const { rows } = await tx.query<{
    knowledge_id: string; id: string; semantic_version: string; revision: number;
    review_state: 'PENDING' | 'NEEDS_REVIEW'; updated_at: Date;
    source_count: number; declared_empty_sources: boolean; has_more: boolean;
  }>(`WITH candidates AS MATERIALIZED (
       SELECT knowledge_id, id, semantic_version, revision, review_state, updated_at,
              source_set_hash = $2::text AS declared_empty_sources
       FROM professional_knowledge_versions
       WHERE lifecycle_status = 'CANDIDATE' AND review_state IN ('PENDING','NEEDS_REVIEW')
         AND ($1::uuid IS NULL OR id > $1::uuid)
       ORDER BY id LIMIT 21
     ), page AS (SELECT * FROM candidates ORDER BY id LIMIT 20)
     SELECT p.*, (EXISTS (SELECT 1 FROM candidates OFFSET 20)) AS has_more,
       (SELECT count(*)::integer FROM professional_knowledge_sources s
         WHERE s.knowledge_version_id = p.id AND s.knowledge_revision =
            (SELECT max(snap.knowledge_revision) FROM professional_knowledge_sources snap
             WHERE snap.knowledge_version_id = p.id AND snap.knowledge_revision <= p.revision)) AS source_count
     FROM page p ORDER BY p.id`, [after, hashProfessionalKnowledgeSourceSet([])]);
  // The native 017 write contract verifies its source digest against the
  // effective revision snapshot. A known zero/nonzero contradiction is a data
  // failure, not a legitimately empty registration count. Compare only a
  // boolean inside this projection; no actual digest or source data is read
  // out of the query or disclosed as metadata.
  if (rows.some(r => r.declared_empty_sources !== (r.source_count === 0))) {
    throw new Error('PROFESSIONAL_KNOWLEDGE_SOURCE_COUNT_INCONSISTENT');
  }
  return {
    reviewEligibility: 'NOT_ASSESSED' as const,
    items: rows.map(r => ({
      knowledgeId: r.knowledge_id, versionId: r.id, semanticVersion: r.semantic_version,
      revision: r.revision, reviewState: r.review_state, updatedAt: r.updated_at.toISOString(),
      sourceCount: r.source_count,
    })),
    nextAfter: rows[0]?.has_more ? rows[rows.length - 1]!.id : null,
  };
}

/** Historical Staff metadata only. Prove the old controlled release locally;
 * do not evaluate current professional qualification or expose proof material.
 * Unknown scope/proof is a fault for the entire page, including its lookahead.
 */
export async function listProfessionalReleasedVersionMetadata(tx: Tx, after: string | null) {
  const { rows } = await tx.query<{
    id: string; semantic_version: string; revision: number;
    lifecycle_status: 'PUBLISHED' | 'SUPERSEDED' | 'RETIRED' | 'EXPIRED';
    review_state: 'PENDING' | 'CURRENT' | 'NEEDS_REVIEW'; validity_state: 'UNKNOWN' | 'VALID' | 'INVALID';
    released_at: Date; updated_at: Date; verified: boolean;
  }>(`WITH bounded AS MATERIALIZED (
    SELECT v.id, v.knowledge_id, v.semantic_version, v.revision, v.lifecycle_status,
           v.review_state, v.validity_state, v.released_at, v.updated_at,
           v.scope_metadata, v.content_hash, v.source_set_hash, shape.known_scope
      FROM professional_knowledge_versions v
      CROSS JOIN LATERAL (SELECT
        (v.scope_metadata->'product' = '"V1"'::jsonb
         AND jsonb_typeof(v.scope_metadata->'sceneCode')='string'
         AND (v.scope_metadata->>'sceneCode') ~ '^[^[:space:]](.*[^[:space:]])?$'
         AND jsonb_typeof(v.scope_metadata->'scenePackageVersion')='string'
         AND (v.scope_metadata->>'scenePackageVersion') ~ '^[^[:space:]](.*[^[:space:]])?$'
         AND jsonb_typeof(v.scope_metadata->'locale')='string'
         AND v.scope_metadata->>'locale'=v.locale
         AND jsonb_typeof(v.scope_metadata->'stages')='array'
         AND v.scope_metadata->'stages' <> '[]'::jsonb
         AND jsonb_typeof(v.scope_metadata->'ageBands')='array'
         AND v.scope_metadata->'ageBands' <> '[]'::jsonb
         AND jsonb_typeof(v.scope_metadata->'riskLevels')='array'
         AND v.scope_metadata->'riskLevels' <> '[]'::jsonb
         AND jsonb_typeof(v.scope_metadata->'applicability')='array'
         AND jsonb_typeof(v.scope_metadata->'exclusions')='array'
         AND NOT jsonb_path_exists(v.scope_metadata,'$.stages[*] ? (@.type() != "string")')
         AND NOT jsonb_path_exists(v.scope_metadata,'$.applicability[*] ? (@.type() != "string")')
         AND NOT jsonb_path_exists(v.scope_metadata,'$.exclusions[*] ? (@.type() != "string")')
         AND v.scope_metadata->'ageBands' <@ '["ADULT","MINOR_14_17","UNDER_14"]'::jsonb
         AND v.scope_metadata->'riskLevels' <@ '["LOW","MODERATE","ELEVATED"]'::jsonb) IS TRUE AS known_scope
      ) shape
     WHERE v.released_at IS NOT NULL
       AND v.lifecycle_status IN ('PUBLISHED','SUPERSEDED','RETIRED','EXPIRED')
       AND ($1::uuid IS NULL OR v.id > $1)
       -- Exclude *known* other scenes only. Bad/missing attribution must
       -- remain in the bounded window, not disappear as an empty result.
       AND (NOT shape.known_scope OR v.scope_metadata->>'sceneCode'='DIGITAL_USE')
     ORDER BY v.id LIMIT 21
  )
  SELECT v.id, v.semantic_version, v.revision, v.lifecycle_status, v.review_state, v.validity_state,
         v.released_at, v.updated_at,
         (v.known_scope AND v.scope_metadata->'sceneCode' = '"DIGITAL_USE"'::jsonb
          AND isfinite(v.released_at) AND isfinite(v.updated_at)
          AND v.released_at <= v.updated_at AND v.updated_at <= clock_timestamp()
          AND (WITH evidence AS MATERIALIZED (
              SELECT e.approval_proof_ref, e.content_hash, e.source_set_hash,
                     e.scene_binding_ref, e.approval_scope, e.semantic_binding_hash
                FROM professional_knowledge_approval_evidence e
               WHERE e.knowledge_version_id=v.id LIMIT 2
            ), release_log AS MATERIALIZED (
              SELECT a.metadata FROM business_audit_events a
               WHERE a.family_id IS NULL AND a.resource_type='PROFESSIONAL_KNOWLEDGE'
                 AND a.resource_id=v.id AND a.event_type='PROFESSIONAL_KNOWLEDGE_RELEASED' LIMIT 2
            )
            SELECT (SELECT count(*) FROM evidence)=1 AND (SELECT count(*) FROM release_log)=1
              AND EXISTS (SELECT 1 FROM evidence e CROSS JOIN release_log a
                WHERE e.content_hash=v.content_hash AND e.source_set_hash=v.source_set_hash
                  AND e.approval_scope->'product'=v.scope_metadata->'product'
                  AND e.approval_scope->'sceneCode'=v.scope_metadata->'sceneCode'
                  AND e.scene_binding_ref @> jsonb_build_object('knowledgeId',v.knowledge_id,
                    'semanticVersion',v.semantic_version,'contentHash',v.content_hash,'sourceSetHash',v.source_set_hash,
                    'sceneCode',v.scope_metadata->'sceneCode','scenePackageVersion',v.scope_metadata->'scenePackageVersion')
                  AND a.metadata @> jsonb_build_object('knowledgeId',v.knowledge_id,
                    'semanticVersion',v.semantic_version,'contentHash',v.content_hash,'sourceSetHash',v.source_set_hash,
                    'approvalProofRef',e.approval_proof_ref,'semanticBindingHash',e.semantic_binding_hash)
                  AND a.metadata->'sceneBindingRef'=e.scene_binding_ref
                  AND CASE WHEN jsonb_typeof(a.metadata->'revision')='number'
                             AND (a.metadata->>'revision') ~ '^[1-9][0-9]{0,9}$'
                           THEN (a.metadata->>'revision')::bigint <= v.revision ELSE false END))
          ) IS TRUE AS verified
    FROM bounded v ORDER BY v.id`, [after]);
  if (rows.some(row => row.verified !== true)) {
    throw new Error('PROFESSIONAL_RELEASE_HISTORY_UNVERIFIABLE');
  }
  const items = rows.slice(0, 20).map(r => ({
    versionId: r.id, semanticVersion: r.semantic_version, revision: r.revision,
    lifecycleStatus: r.lifecycle_status, reviewState: r.review_state, validityState: r.validity_state,
    releasedAt: r.released_at.toISOString(), updatedAt: r.updated_at.toISOString(),
  }));
  return { reviewEligibility: 'NOT_ASSESSED' as const, items,
    nextAfter: rows.length > 20 ? items[items.length - 1]!.versionId : null };
}
