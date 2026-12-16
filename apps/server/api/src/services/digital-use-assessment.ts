/**
 * Slice 12 — Digital Use Assessment start/resume application service.
 *
 * One caller-owned RLS transaction composes the existing Slice 8
 * StartAssessment owner with the Scene projection. No Assessment table or
 * second phase transition exists.
 */
import type pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE,
  createServerFeatureDescriptor,
  getComplianceProfileForUpdate,
  loadComplianceEvaluationSnapshot,
  lockComplianceFeatureEvaluationBasis,
  evaluateCompliance,
  assertComplianceObligationsSupported,
  type ComplianceObligation,
} from '@xiaoshuyin/compliance';
import {
  assertOrdinaryProgressionAllowedRaw,
  caseIdempotencyKeyBytes,
  casReactivateCompletedSceneNodeForRoutedEntry,
  getAccountById,
  getCaseById,
  readCurrentA2001FirstAnswerReceipt,
  hasA2001FirstAnswerLink,
  insertA2001FirstAnswerLink,
  isFamilyMember,
  lockFamilyAssessmentCandidateIds,
  readCurrentAssessmentCandidateNames,
  sampleDatabaseReleaseClock,
  readDigitalUseAssessmentTarget,
  readIntakeQuestionSceneSnapshot,
  insertDigitalUseAssessmentTarget,
  getScenePackageBinding,
  coherentCurrentSelectionRevision,
  listCurrentDigitalUseTargetItems,
  getReservedIdempotency,
  getSceneNodeState,
  hashPayload,
  isLegacyTextLookupSafe,
  listSceneArtifacts,
  listCurrentSceneEvidenceStatements,
  listSceneNodeStates,
  lockFamilyForPrimaryDecision,
  lockSceneCase,
  hashProfessionalKnowledgeContent,
  type EvidenceRef,
  ensureSceneNodeAvailable,
  type SceneArtifactRow,
  type SceneCaseRow,
  type SceneNodeStateRow,
  type DigitalUseTargetItemRow,
  type StoredSceneRef,
  type A2001FirstAnswerLinkInput,
} from '@xiaoshuyin/domain';
import {
  DIGITAL_USE_NODE_CONTENT_VERSION,
  DIGITAL_USE_PACKAGE_VERSION,
  DIGITAL_USE_PRODUCT_AUTHORITY,
  DIGITAL_USE_SCENE_CODE,
  DIGITAL_USE_TARGET_CATALOG_VERSION,
  DIGITAL_USE_TARGET_OPTIONS,
  FAMILY_PREPARATION_GUIDANCE,
  authorizeRoutedReactivation,
  buildSolutionSummaryArtifactData,
  evaluateIntegratedTriage,
  initialA1001Projection,
  resolveDigitalUseNodeContent,
  resolveDigitalUseRuntimeNode,
  digitalUseNodeManifest,
  type DigitalUseMissingContentItem,
  type DigitalUseNodeManifestEntry,
} from '@xiaoshuyin/scenes/digital-use';
import {
  A2001ChoiceResponse,
  DigitalUseContentQuestion,
  type CaseReturnActionsSummaryType,
  type CaseReturnAssessmentTargetChoicesType,
  type DigitalUseNodeContentResponseType,
  type DigitalUseNodeResponseType,
  type DigitalUseRecoveryType,
  type DigitalUseSceneResponseType,
  type DigitalUseTargetCatalogResponseType,
} from '@xiaoshuyin/contracts';
import { assertIdentityContextMatches, setFamilyContext, withRlsTransaction } from '../db/tx.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { withAuthorizedCaseRead, type AuthorizedCaseReadContext, type AuthorizedCaseReadInput } from '../auth/case-read-release.js';
import { verifyToken, type TokenPayload } from '../auth/session-token.js';
import { requireCurrentFamily } from '../family-context.js';
import { runIdempotentCommandInTransaction } from '../idempotency.js';
import { withIntakeQuestionPublicationTransaction } from './professional-knowledge.js';
import { toHttpError } from '../plugins/error-handler.js';
import {
  assertAssessmentCaseTargetCompliance,
  isAssessmentCaseComplianceDenial,
  isConfirmedAssessmentReceiptForCase,
  requireCurrentAssessmentStatement,
  requireReturnedAssessmentBasis,
  startAssessmentInTransaction,
  type CommandResult,
} from './problem-formulations.js';
import {
  familyAllianceTargetIdentity,
  legacyEr1ProgressAvailableSince,
  resolveMandatoryFamilyAllianceTargets,
} from './family-alliance-semantics.js';
import { loadIntegratedTriageEvidence, projectIntegratedTriageEvidence } from './digital-use-triage-evidence.js';
import {
  digitalUseSolutionStageBasis, historicalSolutionCorrectionNode,
  solutionSummaryUsesTimeline, assertDigitalUseCaseLifecycle,
} from './digital-use-case-lifecycle.js';

export interface DigitalUseActor {
  readonly accountId: string;
  readonly personId: string;
}

export interface StartDigitalUseAssessmentInput {
  readonly targetPersonId: string;
  readonly actor: DigitalUseActor;
  readonly familyId: string;
  readonly caseId: string;
  readonly expectedCaseVersion: number;
  readonly idempotencyKey: string;
  readonly initialStatementId?: string;
  readonly confirmedPriorStatement?: boolean;
}

const DIGITAL_USE_ASSESSMENT_FEATURE = createServerFeatureDescriptor({
  featureCode: 'DIGITAL_USE_ASSESSMENT_RUNTIME',
  featureContractRevision: 'v1',
  capabilityLabel: 'Digital Use Assessment Runtime',
});

const SUPPORTED_ASSESSMENT_OBLIGATIONS = [
  'REQUIRE_MINOR_MODE',
] as const satisfies readonly ComplianceObligation[];

function sceneError(code: string, message?: string): Error & { statusCode: number; code: string } {
  const mapped = toHttpError(code, message);
  return Object.assign(new Error(mapped.message), {
    statusCode: mapped.statusCode,
    code: mapped.code,
  });
}

/**
 * Map only a client-requested node identifier into the HTTP/application error
 * contract. Internal router-produced node codes are still allowed to surface
 * as invariants if the manifest/router ever drift.
 */
export function resolveRequestedDigitalUseNode(nodeCode: string) {
  try {
    return resolveDigitalUseRuntimeNode(nodeCode);
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === 'SCENE_NODE_NOT_FOUND') {
      throw sceneError('SCENE_NODE_NOT_FOUND');
    }
    throw error;
  }
}

export type AssessmentEntryDecision = 'START' | 'RESUME';

export function decideAssessmentEntry(
  row: Pick<SceneCaseRow, 'status' | 'phase' | 'is_primary' | 'version'>,
  expectedCaseVersion: number
): AssessmentEntryDecision {
  if (row.status === 'SAFETY_HOLD') throw sceneError('SAFETY_HOLD_BLOCKED');
  if (row.status === 'CLOSED') throw sceneError('CASE_CLOSED');
  if (row.status !== 'OPEN') throw sceneError('CASE_NOT_OPEN');
  if (!row.is_primary) throw sceneError('CASE_NOT_PRIMARY');
  if (row.version !== expectedCaseVersion) throw sceneError('STALE_CASE_VERSION');
  if (row.phase === 'INTAKE') return 'START';
  if (row.phase === 'ASSESSMENT') return 'RESUME';
  throw sceneError('CASE_PHASE_CONFLICT');
}

export async function assertAssessmentCompliance(
  tx: pg.PoolClient,
  actorPersonId: string,
  targetPersonId: string
): Promise<Date | null> {
  // Reused by Assessment, Phone Contract and other Digital Use consumers:
  // pin the mutable person + feature-policy authority before the multi-read
  // compliance evaluation instead of widening the whole business transaction.
  await getComplianceProfileForUpdate(tx, targetPersonId);
  await lockComplianceFeatureEvaluationBasis(tx, DIGITAL_USE_ASSESSMENT_FEATURE);
  return assertAssessmentComplianceRead(tx, actorPersonId, targetPersonId);
}

/** The existing processing decision without taking write-path authority locks. */
async function assertAssessmentComplianceRead(
  tx: pg.PoolClient, actorPersonId: string, targetPersonId: string
): Promise<Date | null> {
  const dialect = new PgDialect();
  const snapshot = await loadComplianceEvaluationSnapshot({
    execute(query) {
      const { sql, params } = dialect.sqlToQuery(query);
      return tx.query(sql, params);
    },
  }, tx, {
    descriptor: DIGITAL_USE_ASSESSMENT_FEATURE,
    processingCategory: 'ASSESSMENT',
    actorPersonId,
    targetPersonId,
    supportedObligations: SUPPORTED_ASSESSMENT_OBLIGATIONS,
  });
  if (snapshot.person?.ageBand === 'ADULT' || snapshot.person?.ageBand === 'UNKNOWN') {
    throw sceneError('COMPLIANCE_BLOCKED');
  }
  const result = assertComplianceObligationsSupported(
    evaluateCompliance(snapshot), SUPPORTED_ASSESSMENT_OBLIGATIONS
  );
  if (result.gate !== 'ALLOW') {
    throw sceneError('COMPLIANCE_BLOCKED', result.reasonCode ?? 'COMPLIANCE_BLOCKED');
  }
  return result.effectiveUntil === null ? null : new Date(result.effectiveUntil);
}

type AssessmentCandidate = {
  targetPersonId: string;
  names: readonly string[];
  policyExpiresAt: Date | null;
};

function hasErrorCode(error: unknown, ...codes: string[]): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    typeof error.code === 'string' && codes.includes(error.code);
}

function assessmentNameKey(name: string): string {
  // Keep the recorded spelling for display. Comparison ignores characters that
  // cannot distinguish one choice from another, including the blank Braille cell.
  return name.replace(/[\p{Default_Ignorable_Code_Point}\p{C}\u2800]/gu, '').normalize('NFKC').trim().toLowerCase();
}

async function readAssessmentCandidates(
  tx: pg.PoolClient,
  scope: { actor: DigitalUseActor; familyId: string },
  selectedPersonId?: string,
): Promise<AssessmentCandidate[]> {
  const { actor, familyId } = scope;
  await requireFamilyAction(tx, {
    ...actor, familyId, action: 'FAMILY_READ', purpose: 'FAMILY_MANAGEMENT',
    resource: { type: 'FAMILY', familyId },
  });
  const candidates = await lockFamilyAssessmentCandidateIds(tx, familyId, actor.personId);
  // Member profile corrections lock this same current processing row before
  // replacing a name. The Family fence also protects the Consent chain.
  for (const personId of [...new Set([actor.personId, ...candidates])].sort()) {
    await getComplianceProfileForUpdate(tx, personId);
  }
  await lockComplianceFeatureEvaluationBasis(tx, DIGITAL_USE_ASSESSMENT_FEATURE);

  const eligible: AssessmentCandidate[] = [];
  for (const personId of candidates) {
    try {
      await assertAssessmentCaseTargetCompliance(tx, personId);
      const policyExpiresAt = await assertAssessmentComplianceRead(tx, actor.personId, personId);
      const names = [...new Set((await readCurrentAssessmentCandidateNames(tx, personId))
        .filter((name) => /[\p{L}\p{N}\p{P}\p{S}]/u.test(assessmentNameKey(name))))];
      eligible.push({ targetPersonId: personId, names, policyExpiresAt });
    } catch (error) {
      if (personId === selectedPersonId ||
          !(isAssessmentCaseComplianceDenial(error) || hasErrorCode(error, 'COMPLIANCE_BLOCKED'))) throw error;
    }
  }
  return eligible;
}

function identifiableAssessmentTargets(candidates: readonly AssessmentCandidate[]) {
  const counts = new Map<string, number>();
  for (const { names } of candidates) {
    for (const key of new Set(names.map(assessmentNameKey))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return candidates.flatMap(({ targetPersonId, names }) =>
    names.length === 1 && counts.get(assessmentNameKey(names[0]!)) === 1
      ? [{ targetPersonId, displayName: names[0]! }] : []);
}

function candidatesAt(candidates: readonly AssessmentCandidate[], when: Date) {
  return candidates.filter(({ policyExpiresAt }) => policyExpiresAt === null || when < policyExpiresAt);
}

async function assertUnstartedDigitalUseProjection(
  tx: pg.PoolClient, caseId: string
): Promise<void> {
  const target = await readDigitalUseAssessmentTarget(tx, caseId);
  const binding = await getScenePackageBinding(tx, caseId);
  if (Boolean(binding) !== Boolean(target)) {
    throw new Error('Inconsistent prior Assessment target and A1001 projection');
  }
  if (target || binding) throw sceneError('TRACEABLE_PROBLEM_STATEMENT_REQUIRED');
}

export async function readAssessmentStartDisclosure(
  context: AuthorizedCaseReadContext,
  versionBasis: 'CURRENT' | 'PRIOR',
  selectedPersonId?: string,
): Promise<{
  actions: CaseReturnActionsSummaryType;
  assessmentTargetChoices?: CaseReturnAssessmentTargetChoicesType;
  initialStatementId?: string;
  expiresAt: Date | null;
}> {
  const { tx, actor, familyId, caseRow } = context;
  const scope = { actor, familyId, caseId: caseRow.id };
  const unavailable = {
    actions: { state: 'UNKNOWN' as const },
    ...(selectedPersonId === undefined ? { assessmentTargetChoices: { state: 'UNAVAILABLE' as const } } : {}),
    expiresAt: null,
  };
  try {
    const assertUnstarted = () => assertUnstartedDigitalUseProjection(tx, caseRow.id);
    let initialStatementId: string | undefined;
    if (versionBasis === 'CURRENT') {
      initialStatementId = await requireCurrentAssessmentStatement(tx, scope, caseRow, assertUnstarted);
    } else {
      await requireReturnedAssessmentBasis(tx, scope, caseRow, assertUnstarted);
    }
    const candidates = await readAssessmentCandidates(tx, scope, selectedPersonId);
    const { releaseAt } = await context.sampleReleaseClock();
    const current = candidatesAt(candidates, releaseAt);
    const items = identifiableAssessmentTargets(current);
    const deadlines = current.flatMap(({ policyExpiresAt }) => policyExpiresAt === null ? [] : [policyExpiresAt]);
    const expiresAt = deadlines.sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    if (selectedPersonId !== undefined) {
      if (!items.some(({ targetPersonId }) => targetPersonId === selectedPersonId)) return unavailable;
      return {
        actions: {
          state: 'VERIFIED',
          items: [{
            actionCode: 'CASE_START_ASSESSMENT', decision: 'ALLOWED',
            target: {
              operationId: 'startDigitalUseAssessment', parameters: { id: caseRow.id },
              expectedCaseVersion: caseRow.version,
            },
          }],
        },
        expiresAt,
      };
    }

    const hasUnidentifiedChoices = items.length < current.length;
    const assessmentTargetChoices = items.length > 0
      ? { state: 'AVAILABLE' as const, items, hasUnidentifiedChoices }
      : hasUnidentifiedChoices ? { state: 'IDENTIFICATION_REQUIRED' as const } : { state: 'UNAVAILABLE' as const };
    return {
      actions: unavailable.actions, assessmentTargetChoices, expiresAt,
      ...(assessmentTargetChoices.state === 'AVAILABLE' && initialStatementId !== undefined ? { initialStatementId } : {}),
    };
  } catch (error) {
    if (isKnownAuthorizationDenial(error) || isAssessmentCaseComplianceDenial(error) ||
        hasErrorCode(error, 'CASE_NOT_FOUND', 'TRACEABLE_PROBLEM_STATEMENT_REQUIRED', 'COMPLIANCE_BLOCKED')) {
      return unavailable;
    }
    throw error;
  }
}

async function confirmReturnedAssessmentTarget(
  tx: pg.PoolClient, input: StartDigitalUseAssessmentInput
): Promise<void> {
  const candidates = await readAssessmentCandidates(tx, input, input.targetPersonId);
  const { releaseAt } = await sampleDatabaseReleaseClock(tx);
  const current = candidatesAt(candidates, releaseAt);
  if (candidates.some(({ targetPersonId }) => targetPersonId === input.targetPersonId) &&
      !current.some(({ targetPersonId }) => targetPersonId === input.targetPersonId)) {
    throw sceneError('COMPLIANCE_BLOCKED');
  }
  if (!identifiableAssessmentTargets(current).some(({ targetPersonId }) => targetPersonId === input.targetPersonId)) {
    throw sceneError('TARGET_SCOPE_INVALID');
  }
}

export async function requireDigitalUseAssessmentTarget(
  tx: pg.PoolClient, caseId: string, requestedTarget?: string
): Promise<string> {
  const target = await readDigitalUseAssessmentTarget(tx, caseId);
  if (!target || (requestedTarget !== undefined && requestedTarget !== target)) {
    throw sceneError('TARGET_SCOPE_INVALID');
  }
  return target;
}

export async function assertBoundAssessmentCompliance(
  tx: pg.PoolClient, input: { actor: DigitalUseActor; caseId: string; targetPersonId?: string }
): Promise<Date | null> {
  const target = await requireDigitalUseAssessmentTarget(tx, input.caseId, input.targetPersonId);
  return assertAssessmentCompliance(tx, input.actor.personId, target);
}

// W is a source-association capability, never an intent decision or model permit.
const A2001_FIRST_ANSWER_PURPOSE = 'a2001-first-answer/v1';
const A2001_QUESTION_VERSION = 'digital-use-family-triage-content-v1';
const FIRST_ANSWER_AUTHORITY = Symbol('A2001FirstAnswerAuthority');
const FIRST_ANSWER_SESSION = Symbol('A2001FirstAnswerSession');
const FIRST_ANSWER_PROMPT = Symbol('CurrentA2001FirstAnswerPrompt');

export interface A2001FirstAnswerAuthority { readonly [FIRST_ANSWER_AUTHORITY]: true }
export interface A2001FirstAnswerSession { readonly [FIRST_ANSWER_SESSION]: true }
export interface CurrentA2001FirstAnswerPrompt { readonly [FIRST_ANSWER_PROMPT]: true }

interface FirstAnswerAuthorityData { readonly sessionSecret: string; readonly key: Buffer }
interface FirstAnswerSessionData extends TokenPayload {
  readonly instanceDigest: string;
  readonly authority: FirstAnswerAuthorityData;
}
const firstAnswerAuthorities = new WeakMap<A2001FirstAnswerAuthority, FirstAnswerAuthorityData>();
const firstAnswerSessions = new WeakMap<A2001FirstAnswerSession, FirstAnswerSessionData>();
const firstAnswerPrompts = new WeakMap<CurrentA2001FirstAnswerPrompt, {
  readonly tx: pg.PoolClient;
  readonly transactionId: string;
  readonly link: Omit<A2001FirstAnswerLinkInput, 'messageId'>;
  readonly accountId: string; readonly deadline: number;
}>();

/** Application-composition dependency; the derived key never leaves this service. */
export function createA2001FirstAnswerAuthority(sessionSecret: string): A2001FirstAnswerAuthority {
  const authority = Object.freeze({ [FIRST_ANSWER_AUTHORITY]: true as const });
  firstAnswerAuthorities.set(authority, {
    sessionSecret,
    key: createHmac('sha256', sessionSecret).update(`${A2001_FIRST_ANSWER_PURPOSE}/key`).digest(),
  });
  return authority;
}

/** Reuse the exact authenticated Bearer instance, not a caller-provided scope. */
export function readA2001FirstAnswerSession(
  authorization: string | undefined, accountId: string, authority: A2001FirstAnswerAuthority
): A2001FirstAnswerSession {
  const dependency = firstAnswerAuthorities.get(authority);
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null;
  const claims = dependency && token ? verifyToken(token, dependency.sessionSecret, -1) : null;
  if (!claims || claims.accountId !== accountId) throw sceneError('UNAUTHENTICATED');
  const session = Object.freeze({ [FIRST_ANSWER_SESSION]: true as const });
  firstAnswerSessions.set(session, { ...claims, authority: dependency!,
    instanceDigest: createHash('sha256').update(token!).digest('hex') });
  return session;
}

function currentFirstAnswerSession(session: A2001FirstAnswerSession | undefined, accountId: string) {
  const verified = session && firstAnswerSessions.get(session);
  if (!verified || verified.accountId !== accountId || Date.now() / 1000 > verified.exp) {
    throw sceneError('UNAUTHENTICATED');
  }
  return verified;
}

function firstAnswerUnavailable(): never {
  throw Object.assign(new Error('First-answer submission is unavailable'), {
    statusCode: 409, code: 'A2001_FIRST_ANSWER_UNAVAILABLE',
  });
}

// Collapse only the existing finite business refusals, never SQL/transport failures.
const FIRST_ANSWER_UNAVAILABLE_CODES = new Set([
  'CASE_CLOSED', 'SAFETY_HOLD_BLOCKED', 'CASE_NOT_OPEN', 'CASE_NOT_PRIMARY',
  'STALE_CASE_VERSION', 'CASE_PHASE_CONFLICT', 'TARGET_SCOPE_INVALID', 'COMPLIANCE_BLOCKED',
  'SCENE_NODE_UNREACHABLE', 'SCENE_PACKAGE_MISMATCH', 'STALE_SCENE_PACKAGE',
]);
function knownFirstAnswerUnavailable(error: unknown): boolean {
  return typeof error === 'object' && error !== null &&
    FIRST_ANSWER_UNAVAILABLE_CODES.has(String((error as { code?: unknown }).code));
}

async function requireFirstAnswerResponseAuthority(
  tx: pg.PoolClient, input: ReadDigitalUseSceneInput
): Promise<void> {
  try {
    await requireFamilyAction(tx, {
      ...input.actor, familyId: input.familyId, caseId: input.caseId,
      action: 'CASE_RESPOND_ASSESSMENT_SCENE', purpose: 'FAMILY_MANAGEMENT',
      resource: { type: 'CASE', familyId: input.familyId, caseId: input.caseId },
    });
  } catch (error) {
    if (isKnownAuthorizationDenial(error)) throw sceneError('CASE_NOT_FOUND', 'Case not found');
    throw error;
  }
}

function hasCurrentFirstAnswerQuestion(node: SceneNodeStateRow): boolean {
  const content = resolveDigitalUseNodeContent('A2001');
  return node.node_code === 'A2001' && node.scene_package_version === DIGITAL_USE_PACKAGE_VERSION &&
    (node.status === 'AVAILABLE' || node.status === 'IN_PROGRESS') && typeof node.a2001_visit_id === 'string' &&
    content?.availability === 'AVAILABLE' && content.authorityKind === 'PRODUCT_FROZEN' &&
    content.contentVersion === A2001_QUESTION_VERSION && content.provenance?.contentVersion === A2001_QUESTION_VERSION &&
    content.question !== null;
}

function firstAnswerMac(
  session: FirstAnswerSessionData, input: ReadDigitalUseSceneInput,
  caseRow: SceneCaseRow, node: SceneNodeStateRow, expiry: number
): string {
  // Fixed-order array avoids ambiguous concatenation; no scope is sent to the client.
  const payload = [A2001_FIRST_ANSWER_PURPOSE, 'v1', expiry,
    session.accountId, session.epoch, session.exp, session.instanceDigest,
    input.actor.personId, input.familyId, caseRow.id, caseRow.version,
    DIGITAL_USE_SCENE_CODE, node.scene_package_version, node.id, node.a2001_visit_id,
    A2001_QUESTION_VERSION];
  return createHmac('sha256', session.authority.key).update(JSON.stringify(payload)).digest('base64url');
}

function firstAnswerSlot(input: ReadDigitalUseSceneInput, caseRow: Pick<SceneCaseRow, 'id' | 'version'>, node: SceneNodeStateRow) {
  return { nodeId: node.id, visitId: node.a2001_visit_id!, caregiverPersonId: input.actor.personId,
    familyId: input.familyId, caseId: caseRow.id, caseVersion: caseRow.version,
    questionVersion: A2001_QUESTION_VERSION };
}

export interface CurrentA2001FirstAnswerMetadata {
  readonly actorAccountId: string;
  readonly actorPersonId: string;
  readonly familyId: string;
  readonly caseId: string;
  readonly caseVersion: number;
  readonly sceneCode: typeof DIGITAL_USE_SCENE_CODE;
  readonly scenePackageVersion: typeof DIGITAL_USE_PACKAGE_VERSION;
  readonly nodeCode: 'A2001';
  readonly nodeId: string;
  readonly visitId: string;
  readonly caregiverPersonId: string;
  readonly questionVersion: typeof A2001_QUESTION_VERSION;
  readonly messageId: string;
  readonly recordedAt: string;
  readonly messageVersion: 'dialogue-message-immutable/v1';
}

/** Read only the current caregiver-owned slot and its exact NON_INITIAL receipt. */
export async function readCurrentA2001FirstAnswerMetadata(
  input: Omit<AuthorizedCaseReadInput<CurrentA2001FirstAnswerMetadata | null>, 'callback'>
): Promise<CurrentA2001FirstAnswerMetadata | null> {
  return withAuthorizedCaseRead({
    ...input,
    async callback({ tx, actor, familyId, caseRow, registerNonProtectedExpiry }) {
      const scope = { actor, familyId, caseId: caseRow.id };
      try {
        await authorizeSceneRead(tx, scope);
        await requireFirstAnswerResponseAuthority(tx, scope);
        assertDigitalUseCaseLifecycle(caseRow, resolveDigitalUseRuntimeNode('A2001'), caseRow.version);
        await assertOrdinaryProgressionAllowedRaw(tx, { caseId: scope.caseId });
        const target = await requireDigitalUseAssessmentTarget(tx, scope.caseId);
        await getComplianceProfileForUpdate(tx, target);
        await lockComplianceFeatureEvaluationBasis(tx, DIGITAL_USE_ASSESSMENT_FEATURE);
        const policyExpiresAt = await assertAssessmentComplianceRead(tx, actor.personId, target);
        const node = await getSceneNodeState(tx, scope.caseId, 'A2001', true);
        if (!node || node.family_id !== familyId || node.case_id !== scope.caseId ||
            !hasCurrentFirstAnswerQuestion(node)) return null;
        const slot = firstAnswerSlot(scope, caseRow, node);
        const receipt = await readCurrentA2001FirstAnswerReceipt(tx, slot, actor.accountId);
        if (!receipt) return null;
        const { rows } = await tx.query<{ allowed: boolean }>(
          'SELECT app.lock_own_message_for_use($1,$2,$3) AS allowed',
          [familyId, scope.caseId, receipt.messageId]
        );
        if (rows[0]?.allowed !== true) return null;
        registerNonProtectedExpiry(policyExpiresAt);
        return {
          ...slot,
          actorAccountId: actor.accountId,
          actorPersonId: actor.personId,
          sceneCode: DIGITAL_USE_SCENE_CODE,
          scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
          nodeCode: 'A2001',
          questionVersion: A2001_QUESTION_VERSION,
          messageId: receipt.messageId,
          recordedAt: receipt.recordedAt.toISOString(),
          messageVersion: 'dialogue-message-immutable/v1',
        } as const;
      } catch (error) {
        if (knownFirstAnswerUnavailable(error) || hasErrorCode(error, 'CASE_NOT_FOUND')) return null;
        throw error;
      }
    },
  });
}

export interface A2001FirstAnswerScope extends ReadDigitalUseSceneInput {
  /** The real row locked by 030, after its canonical Family/Case/session locks. */
  readonly caseRow: SceneCaseRow;
  readonly session?: A2001FirstAnswerSession;
}

export async function lockCurrentA2001Slot(tx: pg.PoolClient, scope: A2001FirstAnswerScope) {
  await requireFirstAnswerResponseAuthority(tx, scope);
  return lockAuthorizedSlot(tx, scope);
}

async function lockAuthorizedSlot(tx: pg.PoolClient, scope: A2001FirstAnswerScope) {
  let effectiveUntil: Date | null;
  const { caseRow } = scope;
  if (caseRow.id !== scope.caseId.toLowerCase() || caseRow.family_id !== scope.familyId) firstAnswerUnavailable();
  try {
    assertDigitalUseCaseLifecycle(caseRow, resolveDigitalUseRuntimeNode('A2001'), caseRow.version);
    await assertOrdinaryProgressionAllowedRaw(tx, { caseId: scope.caseId });
    effectiveUntil = await assertBoundAssessmentCompliance(tx, scope);
  } catch (error) {
    if (knownFirstAnswerUnavailable(error)) firstAnswerUnavailable();
    throw error;
  }
  if (await getScenePackageBinding(tx, scope.caseId) !== DIGITAL_USE_PACKAGE_VERSION) firstAnswerUnavailable();
  const node = await getSceneNodeState(tx, scope.caseId, 'A2001', true);
  if (!node || node.case_id !== caseRow.id || node.family_id !== scope.familyId ||
      !hasCurrentFirstAnswerQuestion(node)) firstAnswerUnavailable();
  const link = firstAnswerSlot(scope, caseRow, node);
  if (await hasA2001FirstAnswerLink(tx, link)) firstAnswerUnavailable();
  return { link: Object.freeze(link), node, effectiveUntil };
}

/** 012 same-transaction seam; only new 030 directed commands call it. */
export async function lockA2001FirstAnswerPrompt(
  tx: pg.PoolClient, scope: A2001FirstAnswerScope, challenge: string
): Promise<CurrentA2001FirstAnswerPrompt> {
  await requireFirstAnswerResponseAuthority(tx, scope);
  const session = currentFirstAnswerSession(scope.session, scope.actor.accountId);
  const { link, node, effectiveUntil } = await lockAuthorizedSlot(tx, scope);
  const { caseRow } = scope;
  const parts = /^v1\.([1-9]\d{0,15})\.([A-Za-z0-9_-]{43})$/.exec(challenge);
  const expiry = Number(parts?.[1]);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!parts || !Number.isSafeInteger(expiry) || nowSeconds >= expiry ||
      expiry > Math.floor(session.exp) || expiry > nowSeconds + 600) firstAnswerUnavailable();
  // Compare the canonical 43-byte encoding, so noncanonical base64 aliases fail too.
  const expected = Buffer.from(firstAnswerMac(session, scope, caseRow, node, expiry));
  const supplied = Buffer.from(parts[2]!);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) firstAnswerUnavailable();
  const { rows: [transaction] } = await tx.query<{ id: string }>('SELECT pg_current_xact_id()::text AS id');
  if (!transaction) throw new Error('First-answer transaction identity unavailable');
  const prompt = Object.freeze({ [FIRST_ANSWER_PROMPT]: true as const });
  firstAnswerPrompts.set(prompt, { tx, transactionId: transaction.id, link,
    accountId: scope.actor.accountId, deadline: Math.min(session.exp * 1000, expiry * 1000,
      effectiveUntil?.getTime() ?? Infinity) });
  return prompt;
}

export async function readLockedA2001Prompt(tx: pg.PoolClient, prompt: CurrentA2001FirstAnswerPrompt) {
  const held = firstAnswerPrompts.get(prompt);
  if (!held || held.tx !== tx) return null;
  const { rows: [transaction] } = await tx.query('SELECT pg_current_xact_id()::text AS id');
  if (transaction?.id !== held.transactionId) return null;
  return Object.freeze({ ...held.link, accountId: held.accountId, deadline: held.deadline,
    transactionId: held.transactionId, scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION });
}

/** Bind only the original 003 writer-returned message in this exact transaction. */
export async function bindA2001FirstAnswer(
  tx: pg.PoolClient, prompt: CurrentA2001FirstAnswerPrompt, committedMessageId: string
): Promise<void> {
  const current = firstAnswerPrompts.get(prompt);
  if (!current || current.tx !== tx) throw new Error('First-answer transaction mismatch');
  const { rows: [transaction] } = await tx.query<{ id: string }>('SELECT pg_current_xact_id()::text AS id');
  if (transaction?.id !== current.transactionId) throw new Error('First-answer transaction mismatch');
  firstAnswerPrompts.delete(prompt);
  if (!await insertA2001FirstAnswerLink(tx, { ...current.link, messageId: committedMessageId })) {
    firstAnswerUnavailable();
  }
}

async function issueA2001FirstAnswerChallenge(
  tx: pg.PoolClient, input: ReadDigitalUseSceneInput, caseRow: SceneCaseRow,
  node: SceneNodeStateRow | null, session: A2001FirstAnswerSession | undefined
): Promise<string | undefined> {
  if (!session || !node || !hasCurrentFirstAnswerQuestion(node)) return undefined;
  const verified = currentFirstAnswerSession(session, input.actor.accountId);
  // Recheck the same authenticated instance at the issuance point, then restore
  // the authorized Family context before inspecting any Scene/Compliance data.
  await tx.query("SELECT app.set_identity_context($1, 'SELF_IDENTITY')", [input.actor.accountId]);
  await assertIdentityContextMatches(tx, { ...input.actor, purpose: 'SELF_IDENTITY' });
  const account = await getAccountById(tx, input.actor.accountId);
  if (!account || !hasAuthenticatedSessionAuthority(
    { status: account.status, sessionEpoch: account.session_epoch }, verified.epoch
  )) throw sceneError('UNAUTHENTICATED');
  await setFamilyContext(tx, input.familyId, input.actor.personId, 'FAMILY_MANAGEMENT');
  if (await requireCurrentFamily(tx, input.actor.personId) !== input.familyId) throw sceneError('CASE_NOT_FOUND', 'Case not found');
  await requireFirstAnswerResponseAuthority(tx, input);
  try {
    assertDigitalUseCaseLifecycle(caseRow, resolveDigitalUseRuntimeNode('A2001'), caseRow.version);
    await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
    const target = await requireDigitalUseAssessmentTarget(tx, input.caseId);
    await assertAssessmentComplianceRead(tx, input.actor.personId, target);
  } catch (error) {
    if (knownFirstAnswerUnavailable(error)) return undefined;
    throw error;
  }
  if (await hasA2001FirstAnswerLink(tx, firstAnswerSlot(input, caseRow, node))) return undefined;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiry = Math.min(nowSeconds + 600, Math.floor(verified.exp));
  if (!Number.isSafeInteger(expiry) || nowSeconds >= expiry) return undefined;
  return `v1.${expiry}.${firstAnswerMac(verified, input, caseRow, node, expiry)}`;
}

export const ROUTED_REACTIVATION_REASON_PREFIX = 'REACTIVATED_';

/**
 * Finding #7 — routed materialization of a Scene node that may already exist.
 *
 * `ensureSceneNodeAvailable()` only ever inserts. When a legitimate routed
 * transition lands on a node that already COMPLETED, the historical projection
 * stayed COMPLETED and the node became unreachable — even though the Frozen
 * Manifest declares the edge (A2002 → 01004 and A2009 → 01004).
 *
 * Exactly one narrow decision lives here: if (and only if) the incoming
 * transition is a Manifest-declared routed edge into a ROUTED-only node, the
 * completed projection is reactivated through a controlled CAS. No node code is
 * special-cased, no Manifest / Authority document is modified, and a client can
 * never trigger it directly.
 */
export async function materializeRoutedSceneNode(
  tx: pg.PoolClient,
  input: {
    readonly familyId: string;
    readonly caseId: string;
    readonly scenePackageVersion: string;
    readonly nodeCode: string;
    readonly predecessorNodeCode: string;
    readonly targetSourceNodeCode: string;
    readonly reasonCode: string;
    readonly inputRefs?: readonly StoredSceneRef[];
  }
): Promise<SceneNodeStateRow> {
  const existing = await ensureSceneNodeAvailable(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    scenePackageVersion: input.scenePackageVersion,
    nodeCode: input.nodeCode,
    sourceNodeCode: input.targetSourceNodeCode,
    branchReasonCodes: [input.reasonCode],
    inputRefs: input.inputRefs ?? [],
  });

  if (existing.status !== 'COMPLETED') return existing;
  if (
    !authorizeRoutedReactivation({
      sourceNodeCode: input.predecessorNodeCode,
      targetNodeCode: input.nodeCode,
    })
  ) {
    return existing;
  }

  const reactivated = await casReactivateCompletedSceneNodeForRoutedEntry(tx, {
    caseId: input.caseId,
    nodeCode: input.nodeCode,
    scenePackageVersion: input.scenePackageVersion,
    expectedRevision: existing.revision,
    branchReasonCodes: [
      `${ROUTED_REACTIVATION_REASON_PREFIX}${input.reasonCode}`,
    ],
    inputRefs: input.inputRefs ?? [],
  });
  // A concurrent completion/reactivation already moved the row: fail closed.
  if (!reactivated) throw sceneError('STALE_NODE_REVISION');
  return reactivated;
}

type SceneNodeProjection = Omit<SceneNodeStateRow, 'id'>;

function nodeDto(row: SceneNodeProjection) {
  return {
    nodeCode: row.node_code,
    sourceNodeCode: row.source_node_code,
    status: row.status,
    revision: row.revision,
    branchReasonCodes: row.branch_reason_codes,
    inputRefs: row.input_refs,
    outputRefs: row.output_refs,
    enteredAt: new Date(row.entered_at).toISOString(),
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
  };
}

function artifactDto(
  row: SceneArtifactRow,
  artifactsById: ReadonlyMap<string, SceneArtifactRow>
) {
  const timelineId = row.data.derivedFromTimelineArtifactId;
  const timeline = row.artifact_type === 'SOLUTION_SUMMARY' &&
    !Object.hasOwn(row.data, 'document') && typeof timelineId === 'string'
    ? artifactsById.get(timelineId)
    : undefined;
  const data = timeline && solutionSummaryUsesTimeline(row, timeline, DIGITAL_USE_PACKAGE_VERSION)
    ? {
        ...row.data,
        document: buildSolutionSummaryArtifactData({
          timelineArtifactId: timeline.id,
          timelineData: timeline.data,
        }).document,
      }
    : row.data;

  return {
    id: row.id,
    type: row.artifact_type,
    schemaVersion: row.schema_version,
    sourceNodeCode: row.source_node_code,
    revision: row.revision,
    data,
    sourceRefs: row.source_refs,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function targetDto(row: DigitalUseTargetItemRow) {
  return {
    id: row.id,
    targetCode: row.target_code,
    selectionRevision: row.selection_revision,
    revision: row.revision,
    selected: row.selected,
    concreteTargetText: row.concrete_target_text,
    feasibility: row.feasibility_payload,
    progress: row.progress_payload,
    progressEvidenceRefs: row.progress_evidence_refs
      .filter((ref) => 'id' in ref)
      .map((ref) => ({ type: ref.type, id: ref.id })),
    helpHistoryRefs: row.help_history_refs.map((entry) => ({
      nodeCode: entry.nodeCode,
      scenePackageVersion: entry.scenePackageVersion as 'v1',
      interactionRefs: [...entry.interactionRefs],
      helpOrReentryRefs: [...entry.helpOrReentryRefs],
      authorityRefs: [...(entry.authorityRefs ?? [])],
      evidenceRefs: entry.evidenceRefs
        .filter((ref) => 'id' in ref)
        .map((ref) => ({ type: ref.type, id: ref.id })),
    })),
    sourceRefs: row.source_refs,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function sceneNodeReachable(
  row: SceneNodeProjection,
  selectedTargets: ReadonlySet<string>,
  solutionHeld: boolean
): boolean {
  const manifest = (digitalUseNodeManifest as readonly DigitalUseNodeManifestEntry[])
    .find((entry) => entry.nodeCode === row.node_code);
  if (!manifest || row.node_code === 'A3081') return false;
  if (solutionHeld && (manifest.stream === 'FAMILY_ALLIANCE' || manifest.stream === 'PHONE_USE_CONTRACT')) {
    return false;
  }

  // Target-selection gating belongs only to FAMILY_ALLIANCE. Re-entry semantics
  // themselves are Manifest-owned across every Digital Use stream.
  if (manifest.stream === 'FAMILY_ALLIANCE') {
    const target = familyAllianceTargetIdentity(manifest);
    if (target !== null && !selectedTargets.has(target.targetCode)) return false;
  }

  if (row.status === 'AVAILABLE' || row.status === 'IN_PROGRESS') return true;

  // 01002/01003 are Evidence-derived decisions. A historical BLOCKED or
  // COMPLETED projection remains addressable so corrected/superseding current
  // Evidence can deterministically re-evaluate the route without deleting
  // history.
  if (
    (row.node_code === '01002' || row.node_code === '01003') &&
    (row.status === 'BLOCKED' || row.status === 'COMPLETED')
  ) {
    return true;
  }

  if (row.status !== 'COMPLETED') return false;
  return (
    row.node_code === 'A3000' ||
    manifest.entryMode.includes('USER_INITIATED') ||
    manifest.entryMode.includes('SCHEDULED') ||
    manifest.helpOrReentryRefs.length > 0
  );
}

export function buildSceneEnvelope(input: {
  targetPersonId: string;
  actorPersonId: string | null;
  caseRow: SceneCaseRow;
  nodes: SceneNodeStateRow[];
  artifacts: SceneArtifactRow[];
  targets?: DigitalUseTargetItemRow[];
  recovery?: DigitalUseRecoveryType | null;
}): DigitalUseSceneResponseType {
  const targets = input.targets ?? [];
  const recovery = input.recovery ?? null;
  const selectedTargets = new Set(
    targets.filter((target) => target.selected).map((target) => target.target_code)
  );
  const latest = (type: 'TIMELINE' | 'SOLUTION_SUMMARY') => input.artifacts
    .filter((artifact) => artifact.artifact_type === type)
    .sort((a, b) => b.revision - a.revision)[0] ?? null;
  const timeline = latest('TIMELINE');
  const summary = latest('SOLUTION_SUMMARY');
  const completion = input.nodes.find((node) => node.node_code === 'A2010') ?? null;
  const a3000 = input.nodes.find((node) => node.node_code === 'A3000');
  const a4001 = input.nodes.find((node) => node.node_code === 'A4001');
  const basis = digitalUseSolutionStageBasis(DIGITAL_USE_PACKAGE_VERSION, completion, timeline, summary);
  const solutionHeld = (basis.status === 'INVALID' || basis.status === 'INCOMPLETE') &&
    Boolean(a3000 || a4001 || summary);
  const correction = solutionHeld && input.caseRow.status === 'OPEN' && input.caseRow.is_primary
    ? historicalSolutionCorrectionNode(DIGITAL_USE_PACKAGE_VERSION, input.nodes, timeline, summary, input.actorPersonId)
    : null;
  // Keep Scene reads side-effect free. The first successful A3082 response
  // materializes this initial revision under the normal Family Alliance locks.
  const nodes: SceneNodeProjection[] = [...input.nodes];
  if (!solutionHeld && input.caseRow.status === 'OPEN' && input.caseRow.is_primary &&
      !nodes.some((node) => node.node_code === 'A3082')) {
    const legacyTarget = targets.find((target) => target.target_code === 'EMOTION_REGULATION_1');
    const availableSince = legacyEr1ProgressAvailableSince(
      input.nodes.find((node) => node.node_code === 'A3080'),
      input.nodes.find((node) => node.node_code === 'A3081'),
      legacyTarget
    );
    if (legacyTarget && availableSince) {
      const progress = resolveDigitalUseRuntimeNode('A3082');
      nodes.push({
        family_id: legacyTarget.family_id,
        case_id: legacyTarget.case_id,
        scene_package_version: DIGITAL_USE_PACKAGE_VERSION,
        node_code: progress.nodeCode,
        source_node_code: progress.sourceNodeCode,
        status: 'AVAILABLE',
        branch_reason_codes: ['TARGET_SELECTED'],
        input_refs: [{ type: 'TARGET_ITEM', id: legacyTarget.id }],
        output_refs: [],
        entered_at: availableSince,
        completed_at: null,
        revision: 1,
      });
    }
  }
  const projected = nodes.map(nodeDto);
  const correctionReason = 'SOLUTION_STAGE_CORRECTION_REQUIRED';
  // Mirror the R1 write gate without making completed A1001 generally re-enterable.
  const repairReason = recovery?.correctionTargetNodeCode === 'A1001' && hasHeldIntakeQuestion(input.nodes)
    ? recovery.reasonCode : null;
  const isRepairTarget = (row: SceneNodeProjection) =>
    row.node_code === 'A1001' && row.status === 'COMPLETED' && repairReason !== null;
  const reachableRows = nodes.filter((row) => {
    if (isRepairTarget(row)) return true;
    if (solutionHeld && (row.node_code === 'A2010' || row.node_code === 'A2007')) {
      return row.node_code === correction;
    }
    return sceneNodeReachable(row, selectedTargets, solutionHeld);
  });
  const reachableCodes = new Set(reachableRows.map((row) => row.node_code));
  const active = projected.filter(
    (node) =>
      (node.status === 'AVAILABLE' || node.status === 'IN_PROGRESS') &&
      reachableCodes.has(node.nodeCode)
  );
  // A previously completed summary remains historical while offering its owner a repair.
  const currentNode = projected.find((node) => node.nodeCode === correction) ??
    active[0] ?? (solutionHeld ? null : projected.findLast((node) => node.nodeCode !== 'A3081') ?? null);
  const latestReason = correction ? correctionReason : currentNode?.branchReasonCodes.at(-1) ?? null;
  const targetSelectionRevision = coherentCurrentSelectionRevision(targets);
  const artifactsById = new Map(input.artifacts.map((artifact) => [artifact.id, artifact]));

  return {
    caseId: input.caseRow.id,
    targetPersonId: input.targetPersonId,
    caseVersion: input.caseRow.version,
    sceneCode: DIGITAL_USE_SCENE_CODE,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    currentNode,
    activeNodes: active,
    reachableNodes: reachableRows.map((row) => {
      const manifest: DigitalUseNodeManifestEntry =
        resolveDigitalUseRuntimeNode(row.node_code);
      return {
        nodeCode: row.node_code,
        sourceNodeCode: row.source_node_code,
        entryModes: [...manifest.entryMode],
        interactionRefs: [...manifest.interactionRefs],
        outputRefs: [...manifest.outputRefs],
        helpOrReentryRefs: [...manifest.helpOrReentryRefs],
        reasonCode: isRepairTarget(row) && repairReason !== null ? repairReason :
          row.node_code === correction ? correctionReason :
          row.status === 'COMPLETED'
            ? 'MANIFEST_REENTRY_AVAILABLE'
            : row.branch_reason_codes.at(-1) ?? 'SCENE_NODE_AVAILABLE',
      };
    }),
    nodes: projected,
    artifacts: input.artifacts.map((artifact) => artifactDto(artifact, artifactsById)),
    targetSelectionRevision,
    targets: targets.map(targetDto),
    routeReasonCode: latestReason,
    recovery,
    downstream: solutionHeld
      ? { routeIntent: correction, available: false, reasonCode: correctionReason }
      : a3000 !== undefined && a4001 !== undefined
        ? {
            routeIntent: null,
            available: true,
            reasonCode: null,
          }
        : a3000 !== undefined
          ? {
              routeIntent: 'A4001',
              available: false,
              reasonCode: 'PARALLEL_LANE_CONVERGENCE_REQUIRED',
            }
          : summary
            ? {
                routeIntent: 'A3000',
                available: false,
                reasonCode: 'ENTRY_GATES_REVALIDATION_REQUIRED',
              }
            : {
                routeIntent: null,
                available: true,
                reasonCode: null,
              },
  };
}

function hasHeldIntakeQuestion(nodes: readonly SceneNodeStateRow[]): boolean {
  return nodes.some((node) =>
    (node.node_code === '01002' || node.node_code === '01003') &&
    node.status === 'IN_PROGRESS' &&
    node.branch_reason_codes.includes('INTEGRATED_TRIAGE_INSUFFICIENT')
  );
}

async function recoveryProjection(
  tx: pg.PoolClient,
  caseId: string,
  nodes: readonly SceneNodeStateRow[]
): Promise<DigitalUseRecoveryType | null> {
  if (!hasHeldIntakeQuestion(nodes)) return null;
  return projectRecovery(await loadIntegratedTriageEvidence(tx, caseId));
}

function projectRecovery(
  evidence: Awaited<ReturnType<typeof loadIntegratedTriageEvidence>>
): DigitalUseRecoveryType | null {
  const triage = evaluateIntegratedTriage(evidence);
  if (
    triage.outcome !== 'INSUFFICIENT' ||
    triage.correctionTargetNodeCode === null ||
    triage.missingRequirements.length === 0
  ) {
    return null;
  }

  return {
    reasonCode: triage.reasonCode,
    missingRequirements: [...triage.missingRequirements],
    correctionTargetNodeCode: triage.correctionTargetNodeCode,
  };
}

function hasLegacySolutionSummary(artifacts: readonly SceneArtifactRow[]): boolean {
  return artifacts.some((artifact) =>
    artifact.artifact_type === 'SOLUTION_SUMMARY' && !Object.hasOwn(artifact.data, 'document')
  );
}

export async function currentSceneEnvelope(
  tx: pg.PoolClient,
  caseId: string
): Promise<DigitalUseSceneResponseType> {
  const caseRow = await getCaseById(tx, caseId);
  if (!caseRow) throw sceneError('CASE_NOT_FOUND', 'Case not found');
  const [nodes, artifacts, targets] = await Promise.all([
    listSceneNodeStates(tx, caseId),
    listSceneArtifacts(tx, caseId),
    listCurrentDigitalUseTargetItems(tx, caseId),
  ]);
  const targetPersonId = await requireDigitalUseAssessmentTarget(tx, caseId);
  // Recovery is offered only to the original author in this RLS-bound transaction.
  const actorPersonId = hasLegacySolutionSummary(artifacts)
    ? (await tx.query<{ person_id: string | null }>('SELECT app_person_id() AS person_id')).rows[0]?.person_id ?? null
    : null;
  return buildSceneEnvelope({
    actorPersonId,
    caseRow,
    nodes,
    artifacts,
    targets,
    targetPersonId,
    recovery: await recoveryProjection(tx, caseId, nodes),
  });
}

async function ensureA1001(
  tx: pg.PoolClient,
  input: Pick<StartDigitalUseAssessmentInput, 'familyId' | 'caseId'>,
  carrier: EvidenceRef,
): Promise<void> {
  const initial = initialA1001Projection();
  const row = await ensureSceneNodeAvailable(tx, {
    familyId: input.familyId,
    caseId: input.caseId,
    scenePackageVersion: initial.scenePackageVersion,
    nodeCode: initial.nodeCode,
    sourceNodeCode: initial.sourceNodeCode,
    branchReasonCodes: ['LEGAL_DIGITAL_USE_SCENE_ENTRY'],
    inputRefs: [carrier],
  });
  const [source] = row.input_refs;
  if (row.input_refs.length !== 1 || !source || source.type !== carrier.type || source.id !== carrier.id) {
    throw sceneError('SCENE_PACKAGE_MISMATCH');
  }
}

function ownerCaseVersion(result: { status: number; body: unknown }): number {
  const value =
    typeof result.body === 'object' && result.body !== null
      ? (result.body as { caseVersion?: unknown }).caseVersion
      : undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw sceneError('INTERNAL_ERROR', 'Invalid StartAssessment owner response');
  }
  return value;
}

function stableInitialSceneEnvelope(
  a1001: SceneNodeStateRow,
  caseVersion: number,
  targetPersonId: string
): DigitalUseSceneResponseType {
  const initialRow: SceneNodeStateRow = {
    ...a1001,
    status: 'AVAILABLE',
    revision: 1,
    branch_reason_codes: ['LEGAL_DIGITAL_USE_SCENE_ENTRY'],
    input_refs: a1001.input_refs,
    output_refs: [],
    completed_at: null,
  };
  const projected = nodeDto(initialRow);
  return {
    caseId: a1001.case_id,
    targetPersonId,
    caseVersion,
    sceneCode: DIGITAL_USE_SCENE_CODE,
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    currentNode: projected,
    activeNodes: [projected],
    reachableNodes: [{
      nodeCode: projected.nodeCode,
      sourceNodeCode: projected.sourceNodeCode,
      entryModes: [...resolveDigitalUseRuntimeNode(projected.nodeCode).entryMode],
      interactionRefs: [...resolveDigitalUseRuntimeNode(projected.nodeCode).interactionRefs],
      outputRefs: [...resolveDigitalUseRuntimeNode(projected.nodeCode).outputRefs],
      helpOrReentryRefs: [...resolveDigitalUseRuntimeNode(projected.nodeCode).helpOrReentryRefs],
      reasonCode: 'LEGAL_DIGITAL_USE_SCENE_ENTRY',
    }],
    nodes: [projected],
    artifacts: [],
    targetSelectionRevision: 0,
    targets: [],
    routeReasonCode: null,
    recovery: null,
    downstream: { routeIntent: null, available: true, reasonCode: null },
  };
}

async function requireExistingA1001(
  tx: pg.PoolClient,
  caseId: string
): Promise<SceneNodeStateRow> {
  const row = await getSceneNodeState(tx, caseId, 'A1001');
  if (!row || row.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION) {
    throw sceneError('SCENE_PACKAGE_MISMATCH');
  }
  return row;
}

/**
 * Start or resume the one Digital Use Assessment Scene projection.
 *
 * INTAKE path delegates the phase bridge + owner idempotency to Slice 8.
 * ASSESSMENT path is an idempotent resume over the same shared idempotency
 * table. No later phase is reset by this command.
 */
export async function startOrResumeDigitalUseAssessment(
  pool: pg.Pool,
  input: StartDigitalUseAssessmentInput
): Promise<DigitalUseSceneResponseType | CommandResult> {
  return withRlsTransaction(
    pool,
    {
      familyId: input.familyId,
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      purpose: 'FAMILY_MANAGEMENT',
    },
    async (tx) => {
      try {
        await requireFamilyAction(tx, {
        accountId: input.actor.accountId,
        personId: input.actor.personId,
        familyId: input.familyId,
        caseId: input.caseId,
        action: 'CASE_START_ASSESSMENT',
        purpose: 'FAMILY_MANAGEMENT',
        resource: { type: 'CASE', familyId: input.familyId, caseId: input.caseId },
        });
      } catch (error) {
        if (!isKnownAuthorizationDenial(error)) throw error;
        throw sceneError('CASE_NOT_FOUND', 'Case not found');
      }

      const visibleCase = await getCaseById(tx, input.caseId);
      if (!visibleCase) throw sceneError('CASE_NOT_FOUND', 'Case not found');
      const existingTarget = await readDigitalUseAssessmentTarget(tx, input.caseId);
      const digitalUse = {
        targetPersonId: input.targetPersonId,
        ...(input.confirmedPriorStatement ? {
          returnConfirmation: {
            assertUnstartedProjection: assertUnstartedDigitalUseProjection,
            confirmTarget: (client: pg.PoolClient) => confirmReturnedAssessmentTarget(client, input),
          },
        } : {}),
        ...(input.initialStatementId === undefined ? {} : { initialStatementId: input.initialStatementId }),
        initializeScene: (client: pg.PoolClient, carrier: EvidenceRef) => ensureA1001(client, input, carrier),
        bindTarget: async (client: pg.PoolClient) => {
          if (!input.confirmedPriorStatement) {
            if (!(await isFamilyMember(client, input.familyId, input.targetPersonId)) ||
                input.targetPersonId === input.actor.personId) throw sceneError('TARGET_SCOPE_INVALID');
            await assertAssessmentCompliance(client, input.actor.personId, input.targetPersonId);
          }
          await insertDigitalUseAssessmentTarget(
            client, input.caseId, input.familyId, input.targetPersonId, input.actor.personId
          );
          await requireDigitalUseAssessmentTarget(client, input.caseId, input.targetPersonId);
        },
      };

      // Idempotent owner replay is a read-only business result. It is decided
      // before current Safety/Compliance state so same key + same payload stays
      // the original result; no ordinary progression is performed on replay.
      const keyBytes = caseIdempotencyKeyBytes(input.idempotencyKey);
      const ownerExisting = await getReservedIdempotency(tx, {
        actorAccountId: input.actor.accountId,
        commandType: 'CASE_START_ASSESSMENT',
        keyBytes,
        legacyKeyText: isLegacyTextLookupSafe(input.idempotencyKey)
          ? input.idempotencyKey
          : null,
      });

      if (!input.confirmedPriorStatement && existingTarget && existingTarget !== input.targetPersonId) {
        // Old receipts use the original target-first error. A confirmed receipt
        // on this Case keeps its payload-mismatch contract for current members.
        if (!isConfirmedAssessmentReceiptForCase(ownerExisting, { ...input, targetPersonId: existingTarget }) ||
            input.targetPersonId.toLowerCase() === input.actor.personId ||
            !(await isFamilyMember(tx, input.familyId, input.targetPersonId))) {
          throw sceneError('TARGET_SCOPE_INVALID');
        }
      }

      if (ownerExisting !== null) {
        const ownerResult = await startAssessmentInTransaction(tx, {
          actor: input.actor,
          familyId: input.familyId,
          caseId: input.caseId,
          expectedCaseVersion: input.expectedCaseVersion,
          idempotencyKey: input.idempotencyKey,
          digitalUse,
        });
        if (ownerResult.status !== 200) return ownerResult;
        const a1001 = await requireExistingA1001(tx, input.caseId);
        return stableInitialSceneEnvelope(a1001, ownerCaseVersion(ownerResult),
          await requireDigitalUseAssessmentTarget(tx, input.caseId, input.targetPersonId));
      }

      if (visibleCase.phase === 'INTAKE' || input.confirmedPriorStatement) {
        if (!input.confirmedPriorStatement) await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });

        const ownerResult = await startAssessmentInTransaction(tx, {
          actor: input.actor,
          familyId: input.familyId,
          caseId: input.caseId,
          expectedCaseVersion: input.expectedCaseVersion,
          idempotencyKey: input.idempotencyKey,
          digitalUse,
        });
        if (ownerResult.status !== 200) {
          const concurrentTarget = await readDigitalUseAssessmentTarget(tx, input.caseId);
          if (!input.confirmedPriorStatement && concurrentTarget && concurrentTarget !== input.targetPersonId) {
            throw sceneError('TARGET_SCOPE_INVALID');
          }
          // Preserve the Slice 8 owner's original idempotent 4xx result and do
          // not create A1001 for a failed StartAssessment.
          return ownerResult;
        }

        const a1001 = await requireExistingA1001(tx, input.caseId);
        return stableInitialSceneEnvelope(a1001, ownerCaseVersion(ownerResult),
          await requireDigitalUseAssessmentTarget(tx, input.caseId, input.targetPersonId));
      }

      if (input.initialStatementId !== undefined) throw sceneError('CASE_PHASE_CONFLICT');
      await assertBoundAssessmentCompliance(tx, input);
      const decision = decideAssessmentEntry(visibleCase, input.expectedCaseVersion);
      if (decision !== 'RESUME') {
        throw sceneError('CASE_PHASE_CONFLICT');
      }

      const binding = await getScenePackageBinding(tx, input.caseId);
      if (binding === null) {
        throw sceneError('SCENE_PACKAGE_MISMATCH');
      }
      if (binding !== DIGITAL_USE_PACKAGE_VERSION) {
        throw sceneError('STALE_SCENE_PACKAGE');
      }

      const requestHash = hashPayload({
        familyId: input.familyId,
        caseId: input.caseId,
        expectedCaseVersion: input.expectedCaseVersion,
        targetPersonId: input.targetPersonId,
      });
      const outcome = await runIdempotentCommandInTransaction(
        tx,
        {
          accountId: input.actor.accountId,
          personId: input.actor.personId,
          purpose: 'FAMILY_MANAGEMENT',
          commandType: 'DIGITAL_USE_ASSESSMENT_RESUME',
          idempotencyKey: input.idempotencyKey,
          requestHash,
        },
        async () => ({
          status: 200,
          body: await currentSceneEnvelope(tx, input.caseId),
        })
      );

      if (outcome.action === 'MISMATCH') {
        throw sceneError('IDEMPOTENCY_PAYLOAD_MISMATCH');
      }
      return outcome.body as DigitalUseSceneResponseType;
    }
  );
}


export interface ReadDigitalUseSceneInput {
  readonly actor: DigitalUseActor;
  readonly familyId: string;
  readonly caseId: string;
}

async function authorizeSceneRead(
  tx: pg.PoolClient,
  input: ReadDigitalUseSceneInput
): Promise<SceneCaseRow> {
  try {
    await requireFamilyAction(tx, {
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      familyId: input.familyId,
      caseId: input.caseId,
      action: 'CASE_READ_ASSESSMENT_SCENE',
      purpose: 'FAMILY_MANAGEMENT',
      resource: { type: 'CASE', familyId: input.familyId, caseId: input.caseId },
    });
  } catch (error) {
    if (!isKnownAuthorizationDenial(error)) throw error;
    throw sceneError('CASE_NOT_FOUND', 'Case not found');
  }
  const caseRow = await getCaseById(tx, input.caseId);
  if (!caseRow) throw sceneError('CASE_NOT_FOUND', 'Case not found');
  const binding = await getScenePackageBinding(tx, input.caseId);
  if (binding === null) throw sceneError('SCENE_NODE_UNREACHABLE', 'Scene has not started');
  if (binding !== DIGITAL_USE_PACKAGE_VERSION) throw sceneError('STALE_SCENE_PACKAGE');
  return caseRow;
}

export type AuthorizedSceneReadDisclosure =
  | {
      readonly state: 'AVAILABLE';
      readonly sceneCode: typeof DIGITAL_USE_SCENE_CODE;
      readonly scenePackageVersion: typeof DIGITAL_USE_PACKAGE_VERSION;
      readonly currentNodeCode: string | null;
      readonly activeNodeCodes: string[];
    }
  | { readonly state: 'UNAVAILABLE' };

/**
 * Intra-transaction 012 Scene read seam for authorized callers (e.g., FE-003 R2
 * Case return summary). Runs inside the caller's locked transaction, enforces
 * `CASE_READ_ASSESSMENT_SCENE` and current A1001 package binding, downgrades
 * only known 012 unavailable/unauthorized states to `UNAVAILABLE`, and always
 * propagates real SQL / lock / infrastructure failures.
 */
export async function readAuthorizedSceneInTransaction(
  tx: pg.PoolClient,
  input: ReadDigitalUseSceneInput
): Promise<AuthorizedSceneReadDisclosure> {
  try {
    await authorizeSceneRead(tx, input);
    const envelope = await currentSceneEnvelope(tx, input.caseId);
    return {
      state: 'AVAILABLE',
      sceneCode: envelope.sceneCode,
      scenePackageVersion: envelope.scenePackageVersion,
      currentNodeCode: envelope.currentNode?.nodeCode ?? null,
      activeNodeCodes: envelope.activeNodes.map((node) => node.nodeCode),
    };
  } catch (error) {
    if (isKnownAuthorizationDenial(error)) {
      return { state: 'UNAVAILABLE' };
    }
    const code =
      typeof error === 'object' && error !== null
        ? (error as { code?: unknown }).code
        : undefined;
    if (
      code === 'CASE_NOT_FOUND' ||
      code === 'SCENE_NODE_UNREACHABLE' ||
      code === 'STALE_SCENE_PACKAGE' ||
      // This read seam has no requested target: the owner's target error means
      // a missing bound source, including retained pre-context v1 Scene rows.
      // Keep legacy 012 GET/command target rejection and real SQL errors intact.
      code === 'TARGET_SCOPE_INVALID'
    ) {
      return { state: 'UNAVAILABLE' };
    }
    throw error;
  }
}

export async function runIntakePublicationTransaction<T>(
  ...args: Parameters<typeof withIntakeQuestionPublicationTransaction<T>>
): Promise<T> {
  const retryDelays = [10, 25, 60, 140, 300, 650];
  for (const retryDelay of [...retryDelays, null]) {
    try {
      return await withIntakeQuestionPublicationTransaction(...args);
    } catch (error) {
      const publicationBusy = hasErrorCode(error, '55P03') && error instanceof Error &&
        (error.message === 'Professional publication actor lock unavailable' ||
          error.message === 'Professional publication reviewer lock unavailable');
      if (publicationBusy && retryDelay !== null) {
        // The previous protected transaction has rolled back and released its
        // leases. Re-enter from fresh authorization without holding any lock.
        await delay(retryDelay);
        continue;
      }
      if (hasErrorCode(error, 'INTAKE_PUBLICATION_EXPECTED_MISMATCH')) {
        throw sceneError('STALE_NODE_REVISION', 'Refresh the published question before answering');
      }
      const publicationDenied = error instanceof Error &&
        (error.message === 'PROFESSIONAL_PUBLICATION_USE_DENIED' ||
          error.message === 'PROFESSIONAL_PUBLICATION_USE_EXPIRED');
      if (publicationBusy || publicationDenied || hasErrorCode(error,
        'INTAKE_PUBLICATION_SELECTION_INVALID', 'INTAKE_PUBLICATION_SELECTION_MISMATCH',
        'INTAKE_PUBLICATION_APPROVAL_MISMATCH', 'INTAKE_PUBLICATION_CURRENT_APPROVAL_MISMATCH',
        'INTAKE_PUBLICATION_QUALIFICATION_MISMATCH', 'INTAKE_PUBLICATION_INTERNAL_INVALID',
        'INTAKE_PUBLICATION_INELIGIBLE', 'INTAKE_PUBLICATION_TIME_INVALID', 'INTAKE_PUBLICATION_FACTS_INVALID')) {
        throw sceneError('DEPENDENCY_UNAVAILABLE', 'Current intake publication unavailable');
      }
      if (typeof error === 'object' && error !== null && 'code' in error &&
          typeof error.code === 'string' && error.code.startsWith('INTAKE_')) {
        throw Object.assign(toHttpError('INTERNAL_ERROR'), { cause: error });
      }
      throw error;
    }
  }
  throw new Error('Intake publication retry sequence exhausted');
}

export type UseIntakeQuestion = Parameters<Parameters<typeof withIntakeQuestionPublicationTransaction>[2]>[1];
type IntakePublicationIdentity = NonNullable<Parameters<UseIntakeQuestion>[0]['expectedPublication']>;
type IntakeQuestionNodeCode = IntakePublicationIdentity['nodeCode'];

export interface IntakeQuestionConsumer {
  readonly authority: NonNullable<Parameters<typeof withIntakeQuestionPublicationTransaction>[3]>;
  readonly resolveEligibilityFacts: Parameters<UseIntakeQuestion>[1];
}

export function isIntakeQuestionNode(nodeCode: string): nodeCode is IntakeQuestionNodeCode {
  return nodeCode === '01002' || nodeCode === '01003';
}

export function isRecoverableTriageProjection(nodeCode: string, status: SceneNodeStateRow['status']): boolean {
  return isIntakeQuestionNode(nodeCode) && (status === 'BLOCKED' || status === 'COMPLETED');
}

// Canonical professional-content hashes for the six ordered options and
// question text in V1 product Authority (blob 139cbe39153fcc5303b46a9d0f2b77e37a547030).
const INTAKE_CONTENT_HASH = {
  '01002': 'ab1f3c5922ecb9bc25bc9a0fab05b3365b113f92a4b0bd496092edb15c5f68b1',
  '01003': '6325d3aec83e07504256ba9143e2005d7b111f09581b332d331e8d7ffe3d2bf2',
} as const;

export function exactIntakeQuestion(
  nodeCode: IntakeQuestionNodeCode,
  content: Readonly<Record<string, unknown>>
) {
  const question = DigitalUseContentQuestion.safeParse(content);
  if (!question.success || hashProfessionalKnowledgeContent(question.data) !== INTAKE_CONTENT_HASH[nodeCode]) {
    throw sceneError('DEPENDENCY_UNAVAILABLE', 'Exact intake question content unavailable');
  }
  return question.data;
}

function intakePublicationKey(authority: A2001FirstAnswerAuthority) {
  const source = firstAnswerAuthorities.get(authority);
  if (!source) throw sceneError('DEPENDENCY_UNAVAILABLE');
  return createHmac('sha256', source.key).update('digital-use/intake-publication-ref/v1').digest();
}

function intakePublicationContext(input: ReadDigitalUseSceneInput, nodeCode: string, revision: number) {
  return Buffer.from(JSON.stringify([
    input.actor.accountId, input.actor.personId, input.familyId, input.caseId, nodeCode, revision,
  ]));
}

function sealIntakePublication(
  authority: A2001FirstAnswerAuthority,
  input: ReadDigitalUseSceneInput,
  revision: number,
  identity: IntakePublicationIdentity
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', intakePublicationKey(authority), iv);
  cipher.setAAD(intakePublicationContext(input, identity.nodeCode, revision));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(identity)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

export function openIntakePublication(
  authority: A2001FirstAnswerAuthority,
  input: ReadDigitalUseSceneInput,
  nodeCode: IntakeQuestionNodeCode,
  revision: number,
  reference: string
): IntakePublicationIdentity {
  const key = intakePublicationKey(authority);
  try {
    const payload = Buffer.from(reference, 'base64url');
    if (payload.toString('base64url') !== reference) throw new Error('Invalid encoding');
    const decipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, 12));
    decipher.setAuthTag(payload.subarray(12, 28));
    decipher.setAAD(intakePublicationContext(input, nodeCode, revision));
    const identity: IntakePublicationIdentity = JSON.parse(
      Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8')
    );
    if (identity.nodeCode !== nodeCode) throw new Error('Mismatched node');
    return identity;
  } catch {
    throw sceneError('STALE_NODE_REVISION', 'Refresh the published question before answering');
  }
}

/** Authorized read-only Scene projection. Never creates or advances state. */
export async function getDigitalUseScene(
  pool: pg.Pool,
  input: ReadDigitalUseSceneInput
): Promise<DigitalUseSceneResponseType> {
  return withRlsTransaction(
    pool,
    {
      familyId: input.familyId,
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      purpose: 'FAMILY_MANAGEMENT',
    },
    async (tx) => {
      await authorizeSceneRead(tx, input);
      return currentSceneEnvelope(tx, input.caseId);
    }
  );
}

/**
 * Authorized read-only node view. Manifest identity is necessary but not
 * sufficient: a node without a stored or eligible legacy projection is unreachable.
 * A200401 is rejected by the canonical runtime-node resolver.
 */
export async function getDigitalUseNode(
  pool: pg.Pool,
  input: ReadDigitalUseSceneInput & {
    readonly nodeCode: string;
    readonly firstAnswerSession?: A2001FirstAnswerSession;
  },
  publication?: IntakeQuestionConsumer,
  referenceAuthority?: A2001FirstAnswerAuthority
): Promise<DigitalUseNodeResponseType> {
  const scope = {
    familyId: input.familyId,
    accountId: input.actor.accountId,
    personId: input.actor.personId,
  };
  const read = async (tx: pg.PoolClient, use?: UseIntakeQuestion): Promise<DigitalUseNodeResponseType> => {
    const authorizedCase = await authorizeSceneRead(tx, input);
    const manifestNode = resolveRequestedDigitalUseNode(input.nodeCode);
    const intakeQuestion = isIntakeQuestionNode(manifestNode.nodeCode);
    if (use && (!await lockFamilyForPrimaryDecision(tx, input.familyId) || !await lockSceneCase(tx, input.caseId))) {
      throw sceneError('CASE_NOT_FOUND');
    }
    if (use) {
      await authorizeSceneRead(tx, input);
      await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
      await assertBoundAssessmentCompliance(tx, input);
    }
    const project = async (publishedContent?: DigitalUseNodeContentResponseType): Promise<DigitalUseNodeResponseType> => {
      const snapshot = intakeQuestion ? await readIntakeQuestionSceneSnapshot(tx, input.caseId) : null;
      if (intakeQuestion && !snapshot) throw sceneError('CASE_NOT_FOUND', 'Case not found');
      const caseRow = snapshot?.caseRow ?? authorizedCase;
      const stored = snapshot
        ? snapshot.nodes.find((entry) => entry.node_code === manifestNode.nodeCode) ?? null
        : await getSceneNodeState(tx, input.caseId, manifestNode.nodeCode);
      if (!stored && manifestNode.nodeCode !== 'A3082') {
        throw sceneError('SCENE_NODE_UNREACHABLE');
      }
      if (stored && stored.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION) {
        throw sceneError('STALE_SCENE_PACKAGE');
      }
      if (snapshot && !snapshot.targetPersonId) throw sceneError('TARGET_SCOPE_INVALID');
      const envelope = snapshot && snapshot.targetPersonId
        ? buildSceneEnvelope({
            targetPersonId: snapshot.targetPersonId,
            actorPersonId: hasLegacySolutionSummary(snapshot.artifacts) ? snapshot.actorPersonId : null,
            caseRow,
            nodes: snapshot.nodes,
            artifacts: snapshot.artifacts,
            targets: snapshot.targets,
            recovery: hasHeldIntakeQuestion(snapshot.nodes)
              ? projectRecovery(projectIntegratedTriageEvidence(snapshot.evidence))
              : null,
          })
        : await currentSceneEnvelope(tx, input.caseId);
      const node = stored
        ? nodeDto(stored)
        : envelope.nodes.find((entry) => entry.nodeCode === manifestNode.nodeCode);
      if (!node) throw sceneError('SCENE_NODE_UNREACHABLE');
      const content = publishedContent ?? await buildDigitalUseNodeContent(tx, node, stored, input.actor, envelope, caseRow);
      const challenge = node.nodeCode === 'A2001'
        ? await issueA2001FirstAnswerChallenge(tx, input, caseRow, stored, input.firstAnswerSession)
        : undefined;
      return {
        caseId: caseRow.id,
        targetPersonId: envelope.targetPersonId,
        caseVersion: caseRow.version,
        sceneCode: DIGITAL_USE_SCENE_CODE,
        scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
        node,
        activeNodes: envelope.activeNodes,
        reachableNodes: envelope.reachableNodes,
        artifacts: envelope.artifacts.filter(
          (artifact) => artifact.sourceNodeCode === node.nodeCode
        ),
        targetSelectionRevision: envelope.targetSelectionRevision,
        targets: envelope.targets,
        routeReasonCode: node.branchReasonCodes.at(-1) ?? null,
        recovery: envelope.recovery,
        downstream: envelope.downstream,
        content: { ...content, ...(challenge === undefined ? {} : { firstAnswerChallenge: challenge }) },
        targetCatalog:
          manifestNode.nodeCode === 'A3002'
            ? await buildDigitalUseTargetCatalog(tx, envelope)
            : null,
      };
    };
    if (use && publication && referenceAuthority && isIntakeQuestionNode(manifestNode.nodeCode)) {
      const stored = await getSceneNodeState(tx, input.caseId, manifestNode.nodeCode, true);
      if (!stored || (stored.status !== 'AVAILABLE' && stored.status !== 'IN_PROGRESS' &&
          !isRecoverableTriageProjection(stored.node_code, stored.status))) {
        throw sceneError('SCENE_NODE_UNREACHABLE');
      }
      if (stored.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION) throw sceneError('STALE_SCENE_PACKAGE');
      return use({
        operation: 'READ',
        caseId: input.caseId,
        nodeCode: manifestNode.nodeCode,
        nodeVersion: stored.revision,
        sceneCode: DIGITAL_USE_SCENE_CODE,
        scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
      }, publication.resolveEligibilityFacts, async (protectedTx, published) => {
        const result = await project({
          nodeCode: published.identity.nodeCode,
          availability: 'AVAILABLE',
          authorityKind: 'PROFESSIONAL_PUBLISHED',
          contentVersion: published.identity.semanticVersion,
          provenance: null,
          body: null,
          question: exactIntakeQuestion(published.identity.nodeCode, published.content),
          missing: [],
          intakePublicationRef: sealIntakePublication(referenceAuthority, input, stored.revision, published.identity),
        });
        await authorizeSceneRead(protectedTx, input);
        return result;
      });
    }
    return project();
  };
  if (publication && referenceAuthority && isIntakeQuestionNode(input.nodeCode)) {
    return runIntakePublicationTransaction(pool, scope, read, publication.authority);
  }
  return withRlsTransaction(pool, {
    ...scope,
    purpose: 'FAMILY_MANAGEMENT',
    isolationLevel: 'REPEATABLE READ',
  }, read);
}

/**
 * Personalize only from the exact, current marker assertions the viewer
 * reported about themselves. A stale marker or someone else's statement
 * leaves the registered explanation in place.
 */
async function readParentMotivationContext(
  tx: pg.PoolClient,
  node: SceneNodeStateRow,
  actor: DigitalUseActor
): Promise<string | null> {
  const markers = node.input_refs.filter((ref) =>
    ref.type === 'RECORD_MARKER' && ref.markerCode === 'A200401'
  );
  const marker = markers.length === 1 ? markers[0] : null;
  if (marker?.type !== 'RECORD_MARKER') return null;
  const ids = new Set(marker.evidenceRefs
    .filter((ref) => ref.type === 'ASSERTION')
    .map((ref) => ref.id));
  const rows = await listCurrentSceneEvidenceStatements(tx, node.case_id, 'DUA:v1:a2003.');
  const statements = rows.filter((row) =>
    ids.has(row.id) &&
    row.family_id === node.family_id &&
    row.source_person_id === actor.personId &&
    row.subject_person_id === actor.personId &&
    row.conflict_group_id === null &&
    row.confirmation_status !== 'DISPUTED'
  );
  for (const prefix of ['DUA:v1:a2003.difficulties:', 'DUA:v1:a2003.reason:']) {
    const matches = statements.filter((row) => row.content.startsWith(prefix));
    if (matches.length !== 1) continue;
    let answer: unknown;
    try {
      answer = JSON.parse(matches[0]!.content.slice(prefix.length));
    } catch (error) {
      // Unparseable legacy data cannot support personal guidance.
      if (!(error instanceof SyntaxError)) throw error;
      continue;
    }
    if (
      typeof answer === 'object' && answer !== null && 'state' in answer &&
      answer.state === 'KNOWN' && 'text' in answer &&
      typeof answer.text === 'string' && answer.text.trim().length > 0 &&
      answer.text.length <= 2000
    ) {
      return answer.text;
    }
  }
  return null;
}

function preparationGuidance(node: SceneNodeStateRow): string | null {
  if (node.status !== 'IN_PROGRESS') return null;
  const reason = node.branch_reason_codes.at(-1);
  if (node.node_code === 'A2004') {
    if (reason === 'A2004_DISCUSS_WITH_CHILD' || reason === 'ASSESSMENT_RESPONSE_DECLINED') {
      return FAMILY_PREPARATION_GUIDANCE.A2004[reason];
    }
  }
  if (node.node_code === 'A2005') {
    if (reason === 'A2005_LEARN_DURING_PRACTICE' || reason === 'ASSESSMENT_RESPONSE_DECLINED') {
      return FAMILY_PREPARATION_GUIDANCE.A2005[reason];
    }
  }
  return null;
}

/**
 * The Case-dependent parts use the same authorized read transaction as the
 * node envelope. Navigation selects an already reachable node and never
 * records a decision or changes either lane.
 */
async function buildDigitalUseNodeContent(
  tx: pg.PoolClient,
  node: DigitalUseNodeResponseType['node'],
  stored: SceneNodeStateRow | null,
  actor: DigitalUseActor,
  envelope: DigitalUseSceneResponseType,
  caseRow: SceneCaseRow
): Promise<DigitalUseNodeContentResponseType> {
  if (node.nodeCode === '01004') {
    const { body, reference, version, hash } = CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE;
    return {
      nodeCode: node.nodeCode,
      availability: 'AVAILABLE',
      authorityKind: 'PRODUCT_FROZEN',
      contentVersion: DIGITAL_USE_NODE_CONTENT_VERSION,
      provenance: {
        ...DIGITAL_USE_PRODUCT_AUTHORITY,
        sectionHeading: '### 01004 Supplemental Assessment Disclosure V1（产品冻结 Authority）',
        contentVersion: version,
      },
      body,
      question: null,
      missing: [],
      disclosure: { reference, version, hash },
    };
  }
  const definition = resolveDigitalUseNodeContent(node.nodeCode);
  if (definition === null) throw sceneError('SCENE_NODE_NOT_FOUND');
  let body = definition.body;
  let navigation: DigitalUseNodeContentResponseType['navigation'];
  if (stored && definition.availability === 'AVAILABLE') {
    if (node.nodeCode === 'A2006' || node.nodeCode === 'A2008') {
      const context = await readParentMotivationContext(tx, stored, actor);
      if (context !== null) {
        const suggestion = node.nodeCode === 'A2006'
          ? '可以从这件事开始，问问孩子希望怎样安排，并一起商量一个能试行的办法。'
          : '可以从这件事开始，和家人商量谁能提供支持、遇到困难时怎么调整。';
        body = `你之前提到：“${context}”。${suggestion}\n\n${body}`;
      }
    }
    const guidance = preparationGuidance(stored);
    if (guidance !== null) body = [body, guidance].filter(Boolean).join('\n\n');
  }
  const registryNode: DigitalUseNodeManifestEntry = resolveDigitalUseRuntimeNode(node.nodeCode);
  const beforeSigning = registryNode.stream === 'PHONE_USE_CONTRACT' &&
    node.nodeCode !== 'A4011' && node.nodeCode !== 'A4012';
  if (beforeSigning && (node.status === 'AVAILABLE' || node.status === 'IN_PROGRESS') &&
      caseRow.status === 'OPEN' && caseRow.is_primary) {
    const destination = [...envelope.activeNodes, ...envelope.reachableNodes].find((entry) => {
      const candidate: DigitalUseNodeManifestEntry = resolveDigitalUseRuntimeNode(entry.nodeCode);
      return candidate.stream === 'FAMILY_ALLIANCE';
    });
    if (destination) {
      navigation = {
        nodeCode: destination.nodeCode,
        label: node.nodeCode === 'A4010' ? '继续家庭使用手机联盟' : '暂不签约，继续家庭使用手机联盟',
      };
    }
  }
  return {
    ...(definition.nodeCode === 'A2001' && definition.availability === 'AVAILABLE'
      ? { explicitIntentSubmission: {
          when: 'USER_EXPLICITLY_STATES_INTENT' as const,
          field: 'choice' as const,
          acceptedValues: [...A2001ChoiceResponse.shape.choice.options],
        } }
      : {}),
    ...(definition.availability === 'AVAILABLE' && definition.interview
      ? { interview: {
          fields: [...definition.interview.fields],
          unresolvedStates: [...definition.interview.unresolvedStates],
        } }
      : {}),
    ...(definition.availability === 'AVAILABLE' && definition.quiz
      ? { quiz: {
          preparationSectionHeading: definition.quiz.preparationSectionHeading,
          items: [...definition.quiz.items],
          options: [...definition.quiz.options],
        } }
      : {}),
    nodeCode: definition.nodeCode,
    contentVersion: definition.contentVersion,
    availability: definition.availability,
    authorityKind: definition.authorityKind,
    provenance:
      definition.provenance === null ? null : { ...definition.provenance },
    body,
    question:
      definition.question === null
        ? null
        : {
            ...definition.question,
            options: definition.question.options.map((option) => ({
              ...option,
            })),
          },
    missing: (definition.missing ?? []).map((item) => ({ ...item })),
    ...(navigation === undefined ? {} : { navigation }),
  };
}

/**
 * Case-specific target catalog. The ten target definitions and the mandatory
 * judgment are backend-owned; the frontend only renders this projection.
 * `mandatoryStatus: UNAVAILABLE` is reported when the integrated triage
 * evidence required by the frozen rule is unavailable — a normal empty
 * selection is never an error.
 */
async function buildDigitalUseTargetCatalog(
  tx: pg.PoolClient,
  envelope: DigitalUseSceneResponseType
): Promise<DigitalUseTargetCatalogResponseType> {
  const currentByCode = new Map(
    envelope.targets.map((target) => [String(target.targetCode), target] as const)
  );

  let mandatory: ReadonlySet<string> | null = null;
  const missing: DigitalUseMissingContentItem[] = [];
  try {
    mandatory = await resolveMandatoryFamilyAllianceTargets(tx, envelope.caseId);
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null
        ? (error as { code?: unknown }).code
        : undefined;
    if (code !== 'DEPENDENCY_UNAVAILABLE') throw error;
    missing.push({
      contentKind: 'INTEGRATED_TRIAGE_EVIDENCE',
      authorityRef:
        'Docs/V1产品需求.md 目标清单（必选项的依据是用户前面的测评结果）',
      reason: '本 Case 的 01002 / 01003 整合测评证据不可用，无法判定必选目标。',
    });
  }

  const targets = DIGITAL_USE_TARGET_OPTIONS.map((option) => {
    const row = currentByCode.get(option.code);
    return {
      code: option.code,
      displayName: option.displayName,
      mandatoryBasis: option.mandatoryBasis,
      mandatory: mandatory === null ? null : mandatory.has(option.code),
      selected: row?.selected ?? false,
      targetRevision: row?.revision ?? null,
    };
  });

  const unselectedMandatory =
    mandatory === null
      ? []
      : [...mandatory].filter(
          (code) => !(currentByCode.get(code)?.selected ?? false)
        );

  return {
    sceneCode: envelope.sceneCode,
    scenePackageVersion: envelope.scenePackageVersion,
    catalogVersion: DIGITAL_USE_TARGET_CATALOG_VERSION,
    authority: {
      ...DIGITAL_USE_PRODUCT_AUTHORITY,
      contentVersion: DIGITAL_USE_TARGET_CATALOG_VERSION,
    },
    selectionRevision: envelope.targetSelectionRevision,
    mandatoryStatus: mandatory === null ? 'UNAVAILABLE' : 'RESOLVED',
    targets,
    guidance:
      unselectedMandatory.length === 0
        ? null
        : {
            code: 'MANDATORY_TARGETS_UNSELECTED',
            message:
              'This case has mandatory targets that are not selected yet. Select every missing mandatory target before submitting.',
            missingMandatoryTargets: unselectedMandatory,
            requiredSelection: 'MULTI',
          },
    missing,
  };
}
