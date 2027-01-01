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
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  CURRENT_GUARDIAN_CONSENT_POLICY_VERSION,
  CURRENT_SUPPLEMENTAL_ASSESSMENT_DISCLOSURE,
  createServerFeatureDescriptor,
  getComplianceProfileForUpdate,
  getCurrentNoticeHash,
  getCurrentNoticeVersion,
  loadComplianceEvaluationSnapshot,
  lockComplianceFeatureEvaluationBasis,
  evaluateCompliance,
  assertComplianceObligationsSupported,
  type ComplianceObligation,
} from '@xiaoshuyin/compliance';
import {
  assertOrdinaryProgressionAllowedRaw,
  canonicalJson,
  caseIdempotencyKeyBytes,
  casReactivateCompletedSceneNodeForRoutedEntry,
  getAccountById,
  getAssessmentInitialStatement,
  getCaseById,
  type ProblemFormulationRow,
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
  listA2001AfterAdviceEvents,
  listCurrentDigitalUseTargetStatements,
  getReservedIdempotency,
  getSceneNodeState,
  hashPayload,
  isLegacyTextLookupSafe,
  listFormulationAccessibleEvidenceRefs,
  listSceneArtifacts,
  listCurrentSceneEvidenceStatements,
  listSceneNodeStates,
  lockFamilyForPrimaryDecision,
  lockAssessmentCaseParticipantPersonIds,
  lockSceneCase,
  hashProfessionalKnowledgeContent,
  hashProfessionalKnowledgeSourceSet,
  hashProfessionalKnowledgeApprovalBinding,
  getProfessionalKnowledgeVersion,
  matchesCurrentProfessionalApprovalProof,
  validateProfessionalApproval,
  validateSceneRefs,
  evaluateProfessionalKnowledgeEligibility,
  validateProfessionalKnowledgeVersionContract,
  type ProfessionalApprovalProof,
  type ProfessionalApprovalProvider,
  type ProfessionalApprovalProviderResult,
  type ProfessionalQualificationProvider,
  type ProfessionalQualificationResult,
  type ProfessionalContentPackageRef,
  type ProfessionalKnowledgeVersionSnapshot,
  type ScenePackageKnowledgeBindingResult,
  type ScenePackageProfessionalKnowledgeRef,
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
  A1001Response,
  A2001ChoiceResponse,
  Assessment01002Answer,
  Assessment01003Answer,
  DigitalUseContentQuestion,
  DurationAnswer,
  SceneRef,
  UnresolvedState,
  type CaseReturnActionsSummaryType,
  type CaseReturnAssessmentTargetChoicesType,
  type DigitalUseAssessmentAfterAdviceViewResponseType,
  DigitalUseProblemFormulationRecheckManualItem,
  DigitalUseProblemFormulationRecheckViewResponse,
  type DigitalUseProblemFormulationRecheckViewResponseType,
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
import { withIntakeQuestionPublicationTransaction, withInternalPublicationUse } from './professional-knowledge.js';
import {
  assertProfessionalKnowledgeConsumptionInTransaction,
  withVerifiedProfessionalKnowledgeConsumption,
  type VerifiedKnowledgeEligibilityFacts,
} from './professional-knowledge-consumption.js';
import { toHttpError } from '../plugins/error-handler.js';
import {
  readDigitalUseRecheckFormulationMetadata,
  readDigitalUseManualReview,
  authorizeDigitalUseRecheckAdditionalPersons,
  isDigitalUseRecheckCurrentBasisDisclosable,
  assertAssessmentCaseTargetCompliance,
  assertAfterAdviceCandidateSubjects,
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
import { buildOwnedDigitalUseRecheckCandidate, readDigitalUseProblemFormulationSources } from './digital-use-problem-formulation.js';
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

const A1000_NODE_CODE = 'A1000';
const A1000_PURPOSE = 'GENERAL_ADVICE';
const A1000_SOURCE_REF = 'Docs/V1产品需求.md';
const A1000_SOURCE_VERSION = 'v3.9';
const A1000_SOURCE_BLOB = '41a04a12db3d3a6ce59141e136de968f8a4944ee';
const A1000_SECTION_HEADING = '使用手机的建议';
const A1000_SOURCE_LOCATOR = '1889–1935';
const A1000_BODY_SHA256 =
  'ba2c4d0c55a54e070f207fff2582a6fc7df632e276a73b1ce6e822cbbf86e1c7';
const A1000_AUTHORITY_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const A1000_SEMANTIC_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const A1000_SHA256_HEX = /^[0-9a-f]{64}$/;

export interface A1000PolicySelector {
  readonly product: 'V1';
  readonly sceneCode: 'DIGITAL_USE';
  readonly scenePackageVersion: string;
  readonly nodeCode: 'A1000';
  readonly purpose: 'GENERAL_ADVICE';
}

export interface A1000ApprovedPolicy {
  readonly product: 'V1';
  readonly sceneCode: 'DIGITAL_USE';
  readonly scenePackageVersion: string;
  readonly nodeCode: 'A1000';
  readonly purpose: 'GENERAL_ADVICE';
  readonly policyVersion: number;
  readonly status: 'CURRENT' | 'SUPERSEDED' | 'REVOKED' | 'WITHDRAWN';
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly professionalContentPackageRef: ProfessionalContentPackageRef;
  readonly versionId: string;
  readonly revision: number;
  readonly sceneRef: ScenePackageProfessionalKnowledgeRef;
}


export class A1000LocalUnavailable extends Error {
  constructor(message = 'A1000 local protection unavailable') {
    super(message);
    this.name = 'A1000LocalUnavailable';
  }
}

export interface A1000UseScope {
  readonly familyId: string;
  readonly caseId: string;
  readonly actorPersonId: string;
  readonly targetPersonId: string;
  readonly versionId: string;
  readonly revision: number;
}

export interface A1000ProtectedValue {
  readonly policy: unknown;
  readonly sceneBinding: unknown;
  readonly facts: unknown;
  readonly proof: unknown;
  readonly qualification: unknown;
}

export interface A1000LocalAcquisition<V> {
  readonly status: 'ACQUIRED';
  readonly scope: A1000UseScope;
  readonly value: V;
  readonly validFrom: Date;
  readonly validUntil: Date | null;
  stillCurrent(): boolean;
  release(): void;
}

export type A1000LocalAuthorityResult<V> =
  | { readonly status: 'UNAVAILABLE' }
  | A1000LocalAcquisition<V>;

export interface A1000LocalAuthority<V> {
  acquire(scope: A1000UseScope): A1000LocalAuthorityResult<V>;
}

const REQUIRED_VALUE_KEYS = [
  'policy',
  'sceneBinding',
  'facts',
  'proof',
  'qualification',
] as const;

const MAX_TIMEOUT_MS = 2_147_483_647;

function unavailable(message: string): never {
  throw new A1000LocalUnavailable(message);
}

function isPlainJsonObject(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.prototype.toString.call(value) !== '[object Object]') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype !== null && Object.getPrototypeOf(prototype) === null;
}

function assertJsonValue(value: unknown, visiting: Set<object>): void {
  if (value === null) return;
  if (typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) unavailable('A1000 protected value contains a non-JSON number');
    return;
  }
  if (typeof value !== 'object') {
    unavailable('A1000 protected value contains a non-JSON value');
  }
  if (visiting.has(value)) unavailable('A1000 protected value contains a cycle');
  if (Object.getOwnPropertySymbols(value).length > 0) {
    unavailable('A1000 protected value contains symbol keys');
  }

  visiting.add(value);
  try {
    if (Array.isArray(value)) {
      const keys = Object.keys(value);
      if (keys.length !== value.length) {
        unavailable('A1000 protected value contains a sparse or malformed array');
      }
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          unavailable('A1000 protected value contains a sparse array');
        }
        assertJsonValue(value[index], visiting);
      }
      return;
    }
    if (!isPlainJsonObject(value)) {
      unavailable('A1000 protected value contains a non-JSON object');
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      assertJsonValue(record[key], visiting);
    }
  } finally {
    visiting.delete(value);
  }
}

function assertValidProtectedValue(value: unknown): void {
  if (!isPlainJsonObject(value)) {
    unavailable('A1000 protected value must be a JSON object pack');
  }
  const record = value as Record<string, unknown>;
  if (Object.getOwnPropertySymbols(record).length > 0) {
    unavailable('A1000 protected value contains symbol keys');
  }
  if (Object.keys(record).length !== REQUIRED_VALUE_KEYS.length) {
    unavailable('A1000 protected value pack has missing or unexpected fields');
  }

  const visiting = new Set<object>([record]);
  try {
    for (const key of REQUIRED_VALUE_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) {
        unavailable(`A1000 protected value is missing ${key}`);
      }
      const field = record[key];
      if (!isPlainJsonObject(field)) {
        unavailable(`A1000 protected value field ${key} must be a JSON object`);
      }
      assertJsonValue(field, visiting);
    }
  } finally {
    visiting.delete(record);
  }
}

function snapshotProtectedValue<V>(value: V): V {
  assertValidProtectedValue(value);
  return structuredClone(value);
}

function matchesProtectedValue(actual: unknown, expectedSnapshot: unknown): boolean {
  assertValidProtectedValue(actual);
  return isDeepStrictEqual(structuredClone(actual), expectedSnapshot);
}

function isNonBlankIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value === value.trim();
}

function snapshotScope(scope: A1000UseScope): A1000UseScope {
  if (scope === null || typeof scope !== 'object') {
    unavailable('A1000 use scope is missing');
  }
  const {
    familyId,
    caseId,
    actorPersonId,
    targetPersonId,
    versionId,
    revision,
  } = scope;
  if (
    !isNonBlankIdentifier(familyId) ||
    !isNonBlankIdentifier(caseId) ||
    !isNonBlankIdentifier(actorPersonId) ||
    !isNonBlankIdentifier(targetPersonId) ||
    !isNonBlankIdentifier(versionId) ||
    !Number.isSafeInteger(revision) ||
    revision <= 0
  ) {
    unavailable('A1000 use scope is invalid');
  }
  return Object.freeze({
    familyId,
    caseId,
    actorPersonId,
    targetPersonId,
    versionId,
    revision,
  });
}

function matchesScope(actual: unknown, expected: A1000UseScope): boolean {
  if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return false;
  return isDeepStrictEqual({ ...(actual as Record<string, unknown>) }, expected);
}

function readDateMs(value: unknown, label: string): number {
  if (!(value instanceof Date)) unavailable(`${label} is not a valid date`);
  const ms = value.getTime();
  if (!Number.isFinite(ms)) unavailable(`${label} is not a valid date`);
  return ms;
}

function readOptionalDateMs(value: unknown, label: string): number | null {
  if (value === null) return null;
  return readDateMs(value, label);
}

function captureRequiredUntil(value: unknown): { readonly valid: boolean; readonly ms: number | null } {
  if (value === null) return { valid: true, ms: null };
  if (!(value instanceof Date)) return { valid: false, ms: null };
  const ms = value.getTime();
  return Number.isFinite(ms) ? { valid: true, ms } : { valid: false, ms: null };
}

type ProtectionWindow = {
  readonly validFromMs: number;
  readonly validUntilMs: number | null;
};

type CheckedProtectionWindow = ProtectionWindow & {
  readonly checkedAtMs: number;
};

type ProtectionGuard<V> = {
  readonly acquired: A1000LocalAcquisition<V>;
  readonly expectedScope: A1000UseScope;
  readonly expectedValue: V;
  readonly requiredUntilMs: number | null;
  readonly fixedWindow: ProtectionWindow;
};

function readAcquiredWindow(acquired: A1000LocalAcquisition<unknown>): ProtectionWindow {
  return {
    validFromMs: readDateMs(acquired.validFrom, 'A1000 local protection start'),
    validUntilMs: readOptionalDateMs(acquired.validUntil, 'A1000 local protection end'),
  };
}

function sameWindow(left: ProtectionWindow, right: ProtectionWindow): boolean {
  return (
    left.validFromMs === right.validFromMs &&
    left.validUntilMs === right.validUntilMs
  );
}

function checkProtection<V>(
  guard: ProtectionGuard<V>,
  now: unknown,
  previous: CheckedProtectionWindow | null,
): CheckedProtectionWindow {
  const nowMs = readDateMs(now, 'A1000 decision clock');
  const acquired = guard.acquired;

  if (acquired.status !== 'ACQUIRED') {
    unavailable('A1000 local protection status is not ACQUIRED');
  }
  if (!matchesScope(acquired.scope, guard.expectedScope)) {
    unavailable('A1000 local protection scope mismatch');
  }
  if (!matchesProtectedValue(acquired.value, guard.expectedValue)) {
    unavailable('A1000 local protection value mismatch');
  }

  const before = readAcquiredWindow(acquired);
  if (!sameWindow(before, guard.fixedWindow)) {
    unavailable('A1000 local protection window changed');
  }

  const stillCurrent = acquired.stillCurrent;
  if (typeof stillCurrent !== 'function') {
    unavailable('A1000 local protection binding status unavailable');
  }
  if (stillCurrent.call(acquired) !== true) {
    unavailable('A1000 local protection is no longer current');
  }

  // Compare against independent snapshots after stillCurrent may have run.
  if (acquired.status !== 'ACQUIRED') {
    unavailable('A1000 local protection status changed');
  }
  if (!matchesScope(acquired.scope, guard.expectedScope)) {
    unavailable('A1000 local protection scope changed');
  }
  if (!matchesProtectedValue(acquired.value, guard.expectedValue)) {
    unavailable('A1000 local protection value changed');
  }
  const after = readAcquiredWindow(acquired);
  if (!sameWindow(after, guard.fixedWindow)) {
    unavailable('A1000 local protection window changed during check');
  }

  if (previous !== null && nowMs < previous.checkedAtMs) {
    unavailable('A1000 decision clock moved backwards');
  }
  if (nowMs < after.validFromMs) {
    unavailable('A1000 local protection is not yet valid');
  }
  if (after.validUntilMs !== null && nowMs >= after.validUntilMs) {
    unavailable('A1000 local protection expired');
  }
  if (guard.requiredUntilMs !== null && nowMs >= guard.requiredUntilMs) {
    unavailable('A1000 decision validity bound expired');
  }

  return { ...after, checkedAtMs: nowMs };
}

export async function withA1000LocalProtection<V, T>(
  source: A1000LocalAuthority<V> | undefined,
  scope: A1000UseScope,
  expected: V,
  validUntil: Date | null,
  clock: () => Promise<Date>,
  decide: () => Promise<T>,
): Promise<T> {
  if (source === undefined || source === null) {
    unavailable('A1000 local authority is not configured');
  }

  // Freeze independent baselines before acquire or stillCurrent can mutate inputs.
  const expectedScope = snapshotScope(scope);
  const expectedValue = snapshotProtectedValue(expected);
  const requiredUntil = captureRequiredUntil(validUntil);
  const acquired = source.acquire({ ...expectedScope });

  if (
    acquired === null ||
    typeof acquired !== 'object' ||
    acquired.status !== 'ACQUIRED'
  ) {
    unavailable('A1000 local protection unavailable');
  }
  const release = acquired.release;
  if (typeof release !== 'function') {
    unavailable('A1000 local protection release unavailable');
  }

  let failed = false;
  let failure: unknown;
  let result: T | undefined;
  try {
    if (!requiredUntil.valid) {
      unavailable('A1000 use validity bound is not a valid date');
    }
    // Fix binding and window before the first await; release is already guarded.
    if (acquired.status !== 'ACQUIRED') {
      unavailable('A1000 local protection status is not ACQUIRED');
    }
    if (!matchesScope(acquired.scope, expectedScope)) {
      unavailable('A1000 local protection scope mismatch');
    }
    if (!matchesProtectedValue(acquired.value, expectedValue)) {
      unavailable('A1000 local protection value mismatch');
    }
    const fixedWindow = readAcquiredWindow(acquired);
    const guard: ProtectionGuard<V> = {
      acquired,
      expectedScope,
      expectedValue,
      requiredUntilMs: requiredUntil.ms,
      fixedWindow,
    };

    const enteredWindow = checkProtection(guard, await clock(), null);
    result = await decide();
    checkProtection(guard, await clock(), enteredWindow);
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    try {
      release.call(acquired);
    } catch (releaseError) {
      if (failed) {
        throw new AggregateError(
          [failure, releaseError],
          'A1000 protected decision and release both failed',
        );
      }
      throw releaseError;
    }
  }

  if (failed) throw failure;
  return result as T;
}

/**
 * Bound only a pure detached proof or local snapshot request. Pure calls may
 * occur from inside a database transaction callback, but must never perform
 * or retain database operations or accept a database client. Never race an
 * open transaction query here.
 */
export async function boundedA1000Proof<T>(
  resolve: () => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > MAX_TIMEOUT_MS
  ) {
    unavailable('A1000 proof timeout must be a valid integer millisecond delay');
  }

  const proof = resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new A1000LocalUnavailable('A1000 proof request timed out'));
    }, timeoutMs);
  });

  try {
    return await Promise.race([proof, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface A1000ProfessionalContentSource {
  readonly localAuthority?: A1000LocalAuthority<Pick<A1000AdmittedUse, 'policy' | 'sceneBinding' | 'facts' | 'proof' | 'qualification'>>;
  readonly loadApprovedPolicies: (
    selector: A1000PolicySelector
  ) => Promise<readonly A1000ApprovedPolicy[]>;
  readonly resolveEligibilityFacts: (
    input: {
      readonly familyId: string;
      readonly caseId: string;
      readonly actorPersonId: string;
      readonly targetPersonId: string;
      readonly versionId: string;
      readonly revision: number;
    }
  ) => Promise<VerifiedKnowledgeEligibilityFacts>;
  readonly approvalProvider: ProfessionalApprovalProvider;
  readonly qualificationProvider: ProfessionalQualificationProvider;
  readonly resolveSceneBinding: (scenePackageVersion: string) => ScenePackageKnowledgeBindingResult;
}

interface A1000AdmittedUse {
  readonly version: ProfessionalKnowledgeVersionSnapshot;
  readonly body: string;
  readonly policy: A1000ApprovedPolicy;
  readonly proof: ProfessionalApprovalProof;
  readonly qualification: Extract<ProfessionalQualificationResult, { status: 'RESOLVED' }>;
  readonly facts: VerifiedKnowledgeEligibilityFacts;
  readonly sceneBinding: ScenePackageKnowledgeBindingResult;
  readonly validUntil: Date | null;
}

interface A1000ExpectedOriginal {
  readonly targetPersonId: string;
  readonly caseVersion: number;
  readonly nodeRevision: number;
  readonly targetSelectionRevision: number;
}

class A1000ProfessionalUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'A1000ProfessionalUnavailableError';
  }
}

function a1000Fail(reason: string): never {
  throw new A1000ProfessionalUnavailableError(reason);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseA1000Timestamp(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim().length === 0 || value !== value.trim()) return null;
  if (!A1000_AUTHORITY_TIMESTAMP.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const hour = Number(value.slice(11, 13));
  const minute = Number(value.slice(14, 16));
  const second = Number(value.slice(17, 19));
  if (month < 1 || month > 12) return null;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
  if (day < 1 || day > daysInMonth) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (!value.endsWith('Z')) {
    const offsetSign = value[value.length - 6];
    const offsetHour = Number(value.slice(-5, -3));
    const offsetMinute = Number(value.slice(-2));
    if ((offsetSign !== '+' && offsetSign !== '-') || offsetHour > 23 || offsetMinute > 59) return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isA1000WindowOpen(effectiveFrom: unknown, effectiveTo: unknown, nowMs: number): boolean {
  const from = parseA1000Timestamp(effectiveFrom);
  if (from === null || from > nowMs) return false;
  if (effectiveTo === null) return true;
  const to = parseA1000Timestamp(effectiveTo);
  return to !== null && nowMs < to;
}

function isValidA1000PackageRef(value: unknown): value is ProfessionalContentPackageRef {
  return isRecord(value) &&
    typeof value.packageId === 'string' && value.packageId.length > 0 && value.packageId === value.packageId.trim() &&
    typeof value.packageVersion === 'string' && value.packageVersion.length > 0 &&
    value.packageVersion === value.packageVersion.trim() &&
    typeof value.contentHash === 'string' && A1000_SHA256_HEX.test(value.contentHash);
}

function sameA1000PackageRef(left: unknown, right: unknown): boolean {
  return isValidA1000PackageRef(left) && isValidA1000PackageRef(right) &&
    left.packageId === right.packageId &&
    left.packageVersion === right.packageVersion &&
    left.contentHash === right.contentHash;
}

function isValidA1000SceneRef(value: unknown): value is ScenePackageProfessionalKnowledgeRef {
  return isRecord(value) &&
    typeof value.knowledgeId === 'string' && value.knowledgeId.length > 0 &&
    value.knowledgeId === value.knowledgeId.trim() &&
    typeof value.semanticVersion === 'string' && A1000_SEMANTIC_VERSION.test(value.semanticVersion) &&
    typeof value.contentHash === 'string' && A1000_SHA256_HEX.test(value.contentHash) &&
    typeof value.sourceSetHash === 'string' && A1000_SHA256_HEX.test(value.sourceSetHash);
}

function sameA1000SceneRef(ref: unknown, expected: ScenePackageProfessionalKnowledgeRef): boolean {
  return isRecord(ref) &&
    ref.knowledgeId === expected.knowledgeId &&
    ref.semanticVersion === expected.semanticVersion &&
    ref.contentHash === expected.contentHash &&
    ref.sourceSetHash === expected.sourceSetHash;
}

function isCurrentA1000PolicyCandidate(
  value: unknown,
  selector: A1000PolicySelector,
  nowMs: number
): value is A1000ApprovedPolicy {
  return isRecord(value) &&
    value.product === selector.product &&
    value.sceneCode === selector.sceneCode &&
    value.scenePackageVersion === selector.scenePackageVersion &&
    value.nodeCode === selector.nodeCode &&
    value.purpose === selector.purpose &&
    value.status === 'CURRENT' &&
    isA1000WindowOpen(value.effectiveFrom, value.effectiveTo, nowMs);
}

function validateA1000Policy(value: unknown): A1000ApprovedPolicy {
  if (!isRecord(value) || value.status !== 'CURRENT') a1000Fail('A1000_POLICY_INVALID');
  if (!Number.isSafeInteger(value.policyVersion) || (value.policyVersion as number) < 1) {
    a1000Fail('A1000_POLICY_VERSION_INVALID');
  }
  if (typeof value.versionId !== 'string' || value.versionId.length === 0 ||
      value.versionId !== value.versionId.trim()) {
    a1000Fail('A1000_POLICY_VERSION_ID_INVALID');
  }
  if (!Number.isSafeInteger(value.revision) || (value.revision as number) < 1) {
    a1000Fail('A1000_POLICY_REVISION_INVALID');
  }
  if (!isValidA1000PackageRef(value.professionalContentPackageRef)) {
    a1000Fail('A1000_POLICY_PACKAGE_INVALID');
  }
  if (!isValidA1000SceneRef(value.sceneRef)) {
    a1000Fail('A1000_POLICY_SCENE_REF_INVALID');
  }
  if (parseA1000Timestamp(value.effectiveFrom) === null ||
      (value.effectiveTo !== null && parseA1000Timestamp(value.effectiveTo) === null)) {
    a1000Fail('A1000_POLICY_WINDOW_INVALID');
  }
  return value as unknown as A1000ApprovedPolicy;
}

async function readA1000DatabaseNow(tx: pg.PoolClient): Promise<Date> {
  const { rows: [clock] } = await tx.query<{ now: Date }>('SELECT clock_timestamp() AS now');
  if (!clock || !(clock.now instanceof Date) || !Number.isFinite(clock.now.getTime())) {
    throw new Error('A1000 policy authority clock unavailable');
  }
  return clock.now;
}

async function readA1000CurrentPolicy(
  tx: pg.PoolClient,
  source: A1000ProfessionalContentSource,
  selector: A1000PolicySelector,
  resolveSceneBinding: (scenePackageVersion: string) => ScenePackageKnowledgeBindingResult
): Promise<{
  readonly policy: A1000ApprovedPolicy;
  readonly binding: ScenePackageKnowledgeBindingResult;
  readonly now: Date;
}> {
  const detachedSelector = Object.freeze<A1000PolicySelector>({
    product: selector.product,
    sceneCode: selector.sceneCode,
    scenePackageVersion: selector.scenePackageVersion,
    nodeCode: selector.nodeCode,
    purpose: selector.purpose,
  });
  const records = await boundedA1000Proof(
    () => source.loadApprovedPolicies(detachedSelector),
    2000
  );
  const now = await readA1000DatabaseNow(tx);
  if (!Array.isArray(records)) a1000Fail('A1000_POLICY_INVALID');
  const nowMs = now.getTime();
  const selected = records.filter((record) =>
    isCurrentA1000PolicyCandidate(record, selector, nowMs)
  );
  if (selected.length !== 1) {
    a1000Fail(selected.length === 0 ? 'A1000_POLICY_MISSING' : 'A1000_POLICY_AMBIGUOUS');
  }
  const policy = validateA1000Policy(selected[0]);
  const binding = resolveSceneBinding(selector.scenePackageVersion);
  if (!binding || binding.status !== 'RESOLVED' ||
      binding.sceneCode !== selector.sceneCode ||
      binding.scenePackageVersion !== selector.scenePackageVersion ||
      !Array.isArray(binding.refs)) {
    a1000Fail('A1000_SCENE_BINDING_INVALID');
  }
  const matches = binding.refs.filter((ref) => sameA1000SceneRef(ref, policy.sceneRef)).length;
  if (matches !== 1) a1000Fail('A1000_SCENE_BINDING_UNIQUE_MISMATCH');
  return { policy, binding, now };
}

function validateA1000Sources(version: ProfessionalKnowledgeVersionSnapshot): void {
  if (version.sources.length !== 1) a1000Fail('A1000_SOURCE_SET_INVALID');
  const source = version.sources[0]!;
  if (source.sourceRef !== A1000_SOURCE_REF ||
      source.sourceVersion !== A1000_SOURCE_VERSION ||
      source.sourceHash !== A1000_BODY_SHA256 ||
      source.locator !== A1000_SOURCE_LOCATOR) {
    a1000Fail('A1000_SOURCE_BINDING_INVALID');
  }
  const metadata = source.metadata as unknown;
  if (!isRecord(metadata) ||
      metadata.sourceBlob !== A1000_SOURCE_BLOB ||
      metadata.sectionHeading !== A1000_SECTION_HEADING) {
    a1000Fail('A1000_SOURCE_METADATA_INVALID');
  }
  if (version.sourceSetHash !== hashProfessionalKnowledgeSourceSet(version.sources)) {
    a1000Fail('A1000_SOURCE_SET_HASH_INVALID');
  }
}

function validateA1000VersionContent(
  version: ProfessionalKnowledgeVersionSnapshot,
  policy: A1000ApprovedPolicy
): { readonly body: string } {
  const content = version.content;
  if (!isRecord(content)) a1000Fail('A1000_CONTENT_INVALID');
  const keys = Object.keys(content).sort();
  if (keys.length !== 3 || keys[0] !== 'body' || keys[1] !== 'nodeCode' || keys[2] !== 'policyVersion') {
    a1000Fail('A1000_CONTENT_SHAPE_INVALID');
  }
  if (content.nodeCode !== A1000_NODE_CODE ||
      !Number.isSafeInteger(content.policyVersion) ||
      content.policyVersion !== policy.policyVersion) {
    a1000Fail('A1000_CONTENT_PAYLOAD_INVALID');
  }
  const rawBody = content.body;
  if (typeof rawBody !== 'string' || rawBody.length === 0) {
    a1000Fail('A1000_CONTENT_PAYLOAD_INVALID');
  }
  const body = rawBody;
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex');
  if (bodyHash !== A1000_BODY_SHA256) a1000Fail('A1000_BODY_HASH_INVALID');
  if (version.contentHash !== hashProfessionalKnowledgeContent(content)) {
    a1000Fail('A1000_CONTENT_HASH_INVALID');
  }
  if (version.contentHash !== policy.sceneRef.contentHash) {
    a1000Fail('A1000_POLICY_CONTENT_HASH_MISMATCH');
  }
  return { body };
}

function isSameA1000SceneBinding(
  binding: ScenePackageKnowledgeBindingResult,
  selector: A1000PolicySelector,
  policy: A1000ApprovedPolicy
): boolean {
  return binding.status === 'RESOLVED' &&
    binding.sceneCode === selector.sceneCode &&
    binding.scenePackageVersion === selector.scenePackageVersion &&
    Array.isArray(binding.refs) &&
    binding.refs.filter((ref) => sameA1000SceneRef(ref, policy.sceneRef)).length === 1;
}

function validateA1000ProfessionalUse(input: {
  readonly version: ProfessionalKnowledgeVersionSnapshot;
  readonly policy: A1000ApprovedPolicy;
  readonly proof: ProfessionalApprovalProof;
  readonly qualification: ProfessionalQualificationResult;
  readonly facts: VerifiedKnowledgeEligibilityFacts;
  readonly sceneBinding: ScenePackageKnowledgeBindingResult;
  readonly selector: A1000PolicySelector;
  readonly now: Date;
}): { readonly body: string } {
  const { version, policy, proof, qualification, facts, sceneBinding, selector, now } = input;
  if (policy.status !== 'CURRENT' ||
      !isA1000WindowOpen(policy.effectiveFrom, policy.effectiveTo, now.getTime())) {
    a1000Fail('A1000_POLICY_NOT_CURRENT');
  }
  if (validateProfessionalKnowledgeVersionContract(version).length > 0) {
    a1000Fail('A1000_VERSION_CONTRACT_INVALID');
  }
  if (version.id !== policy.versionId || version.revision !== policy.revision) {
    a1000Fail('A1000_POLICY_VERSION_MISMATCH');
  }
  if (version.scope.product !== 'V1' ||
      version.scope.sceneCode !== selector.sceneCode ||
      version.scope.scenePackageVersion !== selector.scenePackageVersion ||
      (version.scope.interventionDefinitionRef ?? null) !== null) {
    a1000Fail('A1000_VERSION_SCOPE_MISMATCH');
  }
  if (version.knowledgeId !== policy.sceneRef.knowledgeId ||
      version.semanticVersion !== policy.sceneRef.semanticVersion ||
      version.contentHash !== policy.sceneRef.contentHash ||
      version.sourceSetHash !== policy.sceneRef.sourceSetHash) {
    a1000Fail('A1000_VERSION_IDENTITY_MISMATCH');
  }
  if (!sameA1000PackageRef(version.scope.professionalContentPackageRef, policy.professionalContentPackageRef) ||
      !sameA1000PackageRef(proof.professionalContentPackageRef, policy.professionalContentPackageRef) ||
      policy.professionalContentPackageRef.contentHash !== version.contentHash) {
    a1000Fail('A1000_PACKAGE_BINDING_MISMATCH');
  }
  const { body } = validateA1000VersionContent(version, policy);
  validateA1000Sources(version);
  if (version.sourceSetHash !== policy.sceneRef.sourceSetHash) {
    a1000Fail('A1000_POLICY_SOURCE_SET_HASH_MISMATCH');
  }
  if (!isSameA1000SceneBinding(sceneBinding, selector, policy)) {
    a1000Fail('A1000_SCENE_BINDING_MISMATCH');
  }
  if (!matchesCurrentProfessionalApprovalProof(version, proof, now)) {
    a1000Fail('A1000_APPROVAL_PROOF_INVALID');
  }
  if (qualification.status !== 'RESOLVED') a1000Fail('A1000_QUALIFICATION_INVALID');
  const approval = validateProfessionalApproval({
    version,
    provider: { status: 'RESOLVED', proof },
    staffAuthority: {
      status: 'RESOLVED',
      assignmentRef: proof.staffAssignmentRef,
      accountId: proof.reviewerAccountId,
      personId: proof.reviewerPersonId,
      capability: 'PROFESSIONAL_REVIEW',
      scope: 'GLOBAL',
    },
    qualification,
    now,
  });
  if (approval.status !== 'VALID') a1000Fail('A1000_APPROVAL_INVALID');
  const eligibility = evaluateProfessionalKnowledgeEligibility({
    version,
    approval,
    sceneBinding,
    ...facts,
    intervention: { status: 'NOT_REQUIRED' },
    now,
  });
  if (eligibility.status !== 'ELIGIBLE') a1000Fail('A1000_ELIGIBILITY_INVALID');
  return { body };
}

function projectA1000ProfessionalContent(
  version: ProfessionalKnowledgeVersionSnapshot,
  body: string
): DigitalUseNodeContentResponseType {
  return {
    nodeCode: A1000_NODE_CODE,
    contentVersion: version.semanticVersion,
    availability: 'AVAILABLE',
    authorityKind: 'PROFESSIONAL_PUBLISHED',
    provenance: {
      authorityDocument: A1000_SOURCE_REF,
      authorityDocumentVersion: A1000_SOURCE_VERSION,
      sourceBlob: A1000_SOURCE_BLOB,
      sectionHeading: A1000_SECTION_HEADING,
      contentVersion: version.semanticVersion,
    },
    body,
    question: null,
    missing: [],
  };
}

function assertA1000ProfessionalOutput(
  actual: DigitalUseNodeContentResponseType,
  expected: DigitalUseNodeContentResponseType
): void {
  if (!isDeepStrictEqual(actual, expected)) a1000Fail('A1000_OUTPUT_MISMATCH');
}

function a1000PublicationProof(proof: ProfessionalApprovalProof) {
  return {
    proofId: proof.proofId,
    knowledgeId: proof.knowledgeId,
    semanticVersion: proof.semanticVersion,
    contentHash: proof.contentHash,
    sourceSetHash: proof.sourceSetHash,
    ...(proof.semanticBindingHash === undefined
      ? {}
      : { semanticBindingHash: proof.semanticBindingHash }),
    scope: proof.scope,
    reviewerIdentity: proof.reviewerIdentity,
    reviewerAccountId: proof.reviewerAccountId,
    reviewerPersonId: proof.reviewerPersonId,
    staffAssignmentRef: proof.staffAssignmentRef,
    qualificationRef: proof.qualificationRef,
    qualificationScope: proof.qualificationScope,
    reviewedAt: proof.reviewedAt,
    effectiveFrom: proof.effectiveFrom,
    effectiveTo: proof.effectiveTo,
    ...(proof.professionalContentPackageRef === undefined
      ? {}
      : { professionalContentPackageRef: proof.professionalContentPackageRef }),
  };
}

function isA1000ProfessionalFallbackError(error: unknown): boolean {
  if (error instanceof A1000ProfessionalUnavailableError || error instanceof A1000LocalUnavailable) return true;
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; statusCode?: unknown; message?: unknown };
  if (candidate.statusCode === 404 && candidate.code === 'RESOURCE_NOT_FOUND') return true;
  if (candidate.statusCode === 503 && candidate.code === 'DEPENDENCY_UNAVAILABLE') return true;
  return candidate.message === 'PROFESSIONAL_PUBLICATION_USE_DENIED' ||
    candidate.message === 'PROFESSIONAL_PUBLICATION_USE_EXPIRED';
}

async function assertA1000ProfessionalConsumption(
  pool: pg.Pool,
  input: ReadDigitalUseSceneInput,
  targetPersonId: string
): Promise<void> {
  await withRlsTransaction(pool, {
    familyId: input.familyId,
    accountId: input.actor.accountId,
    personId: input.actor.personId,
    purpose: 'PROFESSIONAL_KNOWLEDGE_CONSUMPTION',
  }, async (tx) => {
    await assertProfessionalKnowledgeConsumptionInTransaction(tx, {
      actor: input.actor,
      familyId: input.familyId,
      caseId: input.caseId,
      targetPersonId,
    });
  });
}

async function readA1000WithVerifiedConsumption(
  pool: pg.Pool,
  input: ReadDigitalUseSceneInput,
  source: A1000ProfessionalContentSource,
  selector: A1000PolicySelector,
  targetPersonId: string
): Promise<A1000AdmittedUse> {
  let capturedPolicy: A1000ApprovedPolicy | undefined;
  let capturedFacts: VerifiedKnowledgeEligibilityFacts | undefined;
  let capturedSceneBinding: ScenePackageKnowledgeBindingResult | undefined;
  let capturedProof: ProfessionalApprovalProof | undefined;
  let capturedQualification: Extract<ProfessionalQualificationResult, { status: 'RESOLVED' }> | undefined;

  const observePolicy = (policy: A1000ApprovedPolicy) => {
    if (capturedPolicy !== undefined && !isDeepStrictEqual(capturedPolicy, policy)) {
      a1000Fail('A1000_POLICY_CHANGED');
    }
    capturedPolicy ??= structuredClone(policy);
  };
  const observeSceneBinding = (scenePackageVersion: string): ScenePackageKnowledgeBindingResult => {
    const binding = source.resolveSceneBinding(scenePackageVersion);
    if (capturedSceneBinding !== undefined && !isDeepStrictEqual(capturedSceneBinding, binding)) {
      a1000Fail('A1000_SCENE_BINDING_CHANGED');
    }
    capturedSceneBinding ??= structuredClone(binding);
    return binding;
  };
  const readCurrentPolicy = async (tx: pg.PoolClient) => {
    const result = await readA1000CurrentPolicy(tx, source, selector, observeSceneBinding);
    observePolicy(result.policy);
    return result;
  };
  const observeFacts = async (
    version: ProfessionalKnowledgeVersionSnapshot
  ): Promise<VerifiedKnowledgeEligibilityFacts> => {
    const detachedInput = Object.freeze({
      familyId: input.familyId,
      caseId: input.caseId,
      actorPersonId: input.actor.personId,
      targetPersonId,
      versionId: version.id,
      revision: version.revision,
    });
    const facts = await boundedA1000Proof(
      () => source.resolveEligibilityFacts(detachedInput),
      2000
    );
    if (capturedFacts !== undefined && !isDeepStrictEqual(capturedFacts, facts)) {
      a1000Fail('A1000_ELIGIBILITY_CHANGED');
    }
    capturedFacts ??= structuredClone(facts);
    return facts;
  };
  const observeProof = (proof: ProfessionalApprovalProof) => {
    if (capturedProof !== undefined && !isDeepStrictEqual(capturedProof, proof)) {
      a1000Fail('A1000_APPROVAL_CHANGED');
    }
    capturedProof ??= structuredClone(proof);
  };
  const observeQualification = (
    qualification: Extract<ProfessionalQualificationResult, { status: 'RESOLVED' }>
  ) => {
    if (capturedQualification !== undefined &&
        !isDeepStrictEqual(capturedQualification, qualification)) {
      a1000Fail('A1000_QUALIFICATION_CHANGED');
    }
    capturedQualification ??= structuredClone(qualification);
  };
  const approvalProvider: ProfessionalApprovalProvider = {
    async resolve(request): Promise<ProfessionalApprovalProviderResult> {
      const result = await boundedA1000Proof(() => source.approvalProvider.resolve(request), 2000);
      if (result.status === 'RESOLVED') observeProof(result.proof);
      return result;
    },
    async revalidate(request): Promise<ProfessionalApprovalProviderResult> {
      const result = await boundedA1000Proof(() => source.approvalProvider.revalidate(request), 2000);
      if (result.status === 'RESOLVED') observeProof(result.proof);
      return result;
    },
  };
  const qualificationProvider: ProfessionalQualificationProvider = {
    async resolve(request): Promise<ProfessionalQualificationResult> {
      const result = await boundedA1000Proof(() => source.qualificationProvider.resolve(request), 2000);
      if (result.status === 'RESOLVED') observeQualification(result);
      return result;
    },
  };

  const admitted = await withVerifiedProfessionalKnowledgeConsumption({
    pool,
    actor: input.actor,
    familyId: input.familyId,
    caseId: input.caseId,
    targetPersonId,
    loadCandidates: async (tx) => {
      const { policy } = await readCurrentPolicy(tx);
      return {
        targetPersonId,
        sceneCode: selector.sceneCode,
        scenePackageVersion: selector.scenePackageVersion,
        versionIds: [policy.versionId],
      };
    },
    dependencies: {
      approvalProvider,
      qualificationProvider,
      resolveEligibilityFacts: (_tx, dependencyInput) => observeFacts(dependencyInput.version),
      resolveSceneBinding: observeSceneBinding,
    },
  }, async (tx, admission) => {
    if (admission.versions.length !== 1) a1000Fail('A1000_ADMISSION_NOT_UNIQUE');
    const admittedVersion = admission.versions[0]!;
    const { policy } = await readCurrentPolicy(tx);
    if (policy.versionId !== admittedVersion.id) a1000Fail('A1000_POLICY_VERSION_MISMATCH');
    const version = await getProfessionalKnowledgeVersion(tx, admittedVersion.id);
    if (!version || !isDeepStrictEqual(version, admittedVersion)) {
      a1000Fail('A1000_VERSION_CHANGED');
    }
    const proof = capturedProof;
    const qualification = capturedQualification;
    const facts = capturedFacts;
    const sceneBinding = capturedSceneBinding;
    if (!proof || !qualification || !facts || !sceneBinding) {
      a1000Fail('A1000_AUTHORITY_MISSING');
    }
    const now = await readA1000DatabaseNow(tx);
    const validated = validateA1000ProfessionalUse({
      version, policy, proof, qualification, facts, sceneBinding, selector, now,
    });
    if (admission.validUntil !== null && now.getTime() >= admission.validUntil.getTime()) {
      a1000Fail('A1000_AUTHORITY_EXPIRED');
    }
    return {
      version: structuredClone(version),
      body: validated.body,
      policy: structuredClone(policy),
      proof: structuredClone(proof),
      qualification: structuredClone(qualification),
      facts: structuredClone(facts),
      sceneBinding: structuredClone(sceneBinding),
      validUntil: admission.validUntil,
    };
  });
  return admitted;
}

const A1000_POLICY_SELECTOR: A1000PolicySelector = Object.freeze({
  product: 'V1' as const,
  sceneCode: 'DIGITAL_USE' as const,
  scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
  nodeCode: 'A1000' as const,
  purpose: A1000_PURPOSE,
});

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

/** Reuse the same trusted runtime signing authority, not the A2001 slot,
 * first-PRESENT permission or a client-provided epoch/expiry. */
export interface DigitalUseRecheckAccess {
  readonly authorizationHeader: string | undefined;
  readonly authority: A2001FirstAnswerAuthority | undefined;
}

function recheckSigningSecret(access: DigitalUseRecheckAccess): string {
  const dependency=access.authority && firstAnswerAuthorities.get(access.authority);
  if(!dependency)throw sceneError('DEPENDENCY_UNAVAILABLE');
  return dependency.sessionSecret;
}

export function readDigitalUseRecheckSession(
  access: DigitalUseRecheckAccess, accountId: string,
):TokenPayload {
  const authorization=access.authorizationHeader;
  const token=authorization?.startsWith('Bearer ')?authorization.slice(7):null;
  const session=token?verifyToken(token,recheckSigningSecret(access),-1):null;
  if(!session||session.accountId!==accountId)throw sceneError('UNAUTHENTICATED');
  return session;
}

/** All potentially revealing recheck reads go through the existing case-read
 * release fence with actual session/Family/Case locks and a final clock. A
 * preflight read is never a permission to release source content. */
export async function withDigitalUseRecheckAuthorizedRead<T>(
  pool:pg.Pool, input:ReadDigitalUseSceneInput, access:DigitalUseRecheckAccess,
  callback:(ctx:AuthorizedCaseReadContext)=>Promise<T>,
):Promise<T>{
  return withAuthorizedCaseRead({
    pool,actor:input.actor,caseId:input.caseId,
    authorizationHeader:access.authorizationHeader,sessionSecret:recheckSigningSecret(access),
    async callback(ctx){
      if(ctx.familyId!==input.familyId)throw sceneError('CASE_NOT_FOUND','Case not found');
      await authorizeSceneRead(ctx.tx,input);
      return callback(ctx);
    },
  });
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

type RecheckPhaseCandidate = 'AFFECTED_CURRENT' | 'POSSIBLE_RECHECK_PRESENTATION';

/** Coarse phase compatibility is only a prefilter. It never proves actual
 * correction lineage or that an existing PRESENTED row came from a recheck.
 * The 008 owner supplies those independently verified facts. */
export function classifyDigitalUseRecheckPhase(
  caseRow: Pick<SceneCaseRow,'status'|'is_primary'|'phase'>,
  formulation: Pick<ProblemFormulationRow,'status'|'review_state'> | null,
): RecheckPhaseCandidate | null {
  if (caseRow.status !== 'OPEN' || !caseRow.is_primary || !formulation) return null;
  if (caseRow.phase === 'GOALS' && formulation.status === 'CONFIRMED') {
    if (formulation.review_state === 'NEEDS_REVIEW') return 'AFFECTED_CURRENT';
    if (formulation.review_state === 'CURRENT') return 'POSSIBLE_RECHECK_PRESENTATION';
  }
  if (caseRow.phase === 'PROBLEM_FORMULATION' &&
      formulation.status === 'PRESENTED' && formulation.review_state === 'CURRENT') {
    return 'POSSIBLE_RECHECK_PRESENTATION';
  }
  return null;
}

/** Read-only, existing Scene eligibility layer. Raw owner row fragments never
 * become a public response; caller must resolve 008 provenance and disclosure
 * separately under its authorized read contract. */
export async function readDigitalUseRecheckSceneBasis(
  tx: pg.PoolClient, input: ReadDigitalUseSceneInput
) {
  try {
    const caseRow = await authorizeSceneRead(tx, input);
    if (caseRow.family_id !== input.familyId) throw sceneError('CASE_NOT_FOUND', 'Case not found');
    if (caseRow.status !== 'OPEN' || !caseRow.is_primary ||
        !['GOALS','PROBLEM_FORMULATION'].includes(caseRow.phase)) return null;
    // The later exact 008 owner seam supplies Core metadata (not a whole
    // formulation row) for classifyDigitalUseRecheckPhase and disclosure.
    // CASE_READ_ASSESSMENT_SCENE alone is not authority to fetch private
    // old understanding or manual amendment contents.
    const node = await getSceneNodeState(tx, input.caseId, '01003');
    if (!node || node.family_id !== input.familyId || node.case_id !== input.caseId ||
        node.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION || node.status !== 'COMPLETED') return null;
    const targetPersonId = await readDigitalUseAssessmentTarget(tx, input.caseId);
    if (!targetPersonId) return null;
    await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
    const complianceUntil = await assertAssessmentComplianceRead(tx, input.actor.personId, targetPersonId);
    const { rows: [clock] } = await tx.query<{ release_at: Date }>('SELECT clock_timestamp() AS release_at');
    if (!clock || !(clock.release_at instanceof Date) || !Number.isFinite(clock.release_at.getTime())) {
      throw new Error('DIGITAL_USE_RECHECK_CLOCK_UNAVAILABLE');
    }
    const releaseAt = clock.release_at;
    if (complianceUntil !== null && complianceUntil <= releaseAt) return null;
    return { caseRow, node, targetPersonId, complianceUntil, releaseAt };
  } catch (error) {
    if (hasErrorCode(error, 'SCENE_NODE_UNREACHABLE','STALE_SCENE_PACKAGE',
      'CASE_NOT_OPEN','CASE_NOT_PRIMARY','CASE_CLOSED','CASE_PHASE_CONFLICT',
      'SAFETY_HOLD_BLOCKED','CONSENT_BLOCKED','COMPLIANCE_BLOCKED','TARGET_SCOPE_INVALID')) return null;
    throw error;
  }
}

function safeRecheckManualItems(items:readonly unknown[]) {
  return items.map(item=>{
    const parsed=DigitalUseProblemFormulationRecheckManualItem.safeParse(item);
    return parsed.success?parsed.data:{kind:'UNAVAILABLE' as const};
  });
}

async function canOfferRecheckWrite(tx:pg.PoolClient,input:ReadDigitalUseSceneInput):Promise<boolean>{
  try{
    for(const action of ['CASE_RESPOND_ASSESSMENT_SCENE','CASE_CORRECT_PROBLEM_FORMULATION'] as const){
      await requireFamilyAction(tx,{
        accountId:input.actor.accountId,personId:input.actor.personId,familyId:input.familyId,
        caseId:input.caseId,action,purpose:'FAMILY_MANAGEMENT',
        resource:{type:'CASE',familyId:input.familyId,caseId:input.caseId},
      });
    }
    return true;
  }catch(error){
    if(isKnownAuthorizationDenial(error))return false;
    throw error;
  }
}

/** Read-only eligibility gate first: no statement body, old formulation row,
 * slot or provisional write. Potentially disclosable cases then use the
 * canonical authorized release transaction, including actual row locks,
 * current epoch, source rights and deadline. Never use the preliminary
 * snapshot to release a field or grant the new mutation. */
export async function getDigitalUseProblemFormulationRecheckView(
  pool: pg.Pool,input: ReadDigitalUseSceneInput,access:DigitalUseRecheckAccess,
): Promise<DigitalUseProblemFormulationRecheckViewResponseType> {
  const unavailable={status:'UNAVAILABLE'} as const;
  const possible=await withRlsTransaction(pool,{
    familyId:input.familyId,accountId:input.actor.accountId,personId:input.actor.personId,
    purpose:'FAMILY_MANAGEMENT',isolationLevel:'REPEATABLE READ',
  },async tx=>{
    await tx.query('SET TRANSACTION READ ONLY');
    return await readDigitalUseRecheckSceneBasis(tx,input)!==null;
  });
  if(!possible)return unavailable;
  return withDigitalUseRecheckAuthorizedRead(pool,input,access,async ctx=>{
    const scope={...input,actor:ctx.actor,familyId:ctx.familyId};
    const basis=await readDigitalUseRecheckSceneBasis(ctx.tx,scope);
    if(!basis)return unavailable;
    const metadata=await readDigitalUseRecheckFormulationMetadata(ctx.tx,scope);
    if(!metadata||metadata.familyId!==scope.familyId||metadata.caseId!==scope.caseId||
      metadata.sceneFit!=='DIGITAL_USE')return unavailable;
    const phase=classifyDigitalUseRecheckPhase(basis.caseRow,{
      status:metadata.status,review_state:metadata.reviewState,
    });
    if(!phase)return unavailable;
    // Take the existing current Compliance protection within the real
    // authorized transaction. Preflight's earlier read did not grant it.
    let policyUntil:Date|null;
    try{
      const participants=await lockAssessmentCaseParticipantPersonIds(ctx.tx,scope.caseId);
      if(!await authorizeDigitalUseRecheckAdditionalPersons(ctx.tx,[
        scope.actor.personId,ctx.caseRow.created_by_person_id,basis.targetPersonId,...participants,
      ]))return unavailable;
      policyUntil=await assertAssessmentCompliance(ctx.tx,scope.actor.personId,basis.targetPersonId);
    }catch(error){
      if(hasErrorCode(error,'COMPLIANCE_BLOCKED'))return unavailable;
      throw error;
    }
    ctx.registerNonProtectedExpiry(policyUntil);
    const rawIdentity={
      caseId:scope.caseId,targetPersonId:basis.targetPersonId,caseVersion:basis.caseRow.version,
      scenePackageVersion:DIGITAL_USE_PACKAGE_VERSION,nodeRevision:basis.node.revision,
      formulationId:metadata.id,formulationVersion:metadata.version,
    };
    if(phase==='AFFECTED_CURRENT'){
      if(!await canOfferRecheckWrite(ctx.tx,scope))return unavailable;
      const supplied=await buildOwnedDigitalUseRecheckCandidate(ctx.tx,{
        familyId:scope.familyId,caseId:scope.caseId,targetPersonId:basis.targetPersonId,
        actorAccountId:scope.actor.accountId,actorPersonId:scope.actor.personId,mode:'locked-read',
        originalAssessmentRefs:metadata.originalAssessmentRefs,
        authorizeAdditionalProcessingPersons:async(client,ids)=>
          client===ctx.tx&&authorizeDigitalUseRecheckAdditionalPersons(client,ids),
      });
      if(!supplied||supplied.triageOutcome!=='A2003')return unavailable;
      ctx.registerNonProtectedExpiry(supplied.nextSourceActivationAt);
      const {rows:[clock]}=await ctx.tx.query<{now:Date}>('SELECT clock_timestamp() AS now');
      if(!clock||!(clock.now instanceof Date)||!Number.isFinite(clock.now.getTime()))throw new Error('DIGITAL_USE_RECHECK_CLOCK_UNAVAILABLE');
      const manual=await readDigitalUseManualReview(ctx.tx,{
        ...scope,formulationId:metadata.id,formulationVersion:metadata.version,releaseAt:clock.now,
        candidate:supplied.content,registerExpiry:ctx.registerNonProtectedExpiry,
      });
      if(!manual||manual.presentedRecheck||!await supplied.assertCurrentSettlement(ctx.tx))return unavailable;
      const response=DigitalUseProblemFormulationRecheckViewResponse.parse({
        ...rawIdentity,status:'AVAILABLE',allowedActions:['RECHECK_PROBLEM_FORMULATION'],
        manualReview:manual.manualReview,items:safeRecheckManualItems(manual.items),
        currentBasis:{
          primaryProblem:supplied.content.primaryProblem.text,
          alternativeExplanations:supplied.content.alternativeExplanations.map(x=>x.text),
        },
      });
      return response;
    }
    // A legitimate current PRESENTED or subsequently CONFIRMED successor
    // may retain old material as a separate reference; never re-run or
    // offer a new mutation based on the current version merely being present.
    const {rows:[clock]}=await ctx.tx.query<{now:Date}>('SELECT clock_timestamp() AS now');
    if(!clock||!(clock.now instanceof Date)||!Number.isFinite(clock.now.getTime()))throw new Error('DIGITAL_USE_RECHECK_CLOCK_UNAVAILABLE');
    const manual=await readDigitalUseManualReview(ctx.tx,{
      ...scope,formulationId:metadata.id,formulationVersion:metadata.version,releaseAt:clock.now,
      registerExpiry:ctx.registerNonProtectedExpiry,
    });
    if(!manual?.presentedRecheck)return unavailable;
    return DigitalUseProblemFormulationRecheckViewResponse.parse({
      ...rawIdentity,status:'PRESENTED_RECHECK',manualReview:manual.manualReview,items:safeRecheckManualItems(manual.items),
    });
  });
}

/** Fresh, authorized response following the already settled minimal 008
 * receipt (including replay). Do not return cached body content or call the
 * ordinary held-intake wide source reader. The last operation of the current
 * response-read fence still checks the actual current session/expiry. */
export async function readDigitalUseRecheckSceneResponse(
  pool:pg.Pool,input:ReadDigitalUseSceneInput,access:DigitalUseRecheckAccess,
):Promise<DigitalUseSceneResponseType>{
  return withDigitalUseRecheckAuthorizedRead(pool,input,access,async ctx=>{
    const scope={...input,actor:ctx.actor,familyId:ctx.familyId};
    const targetPersonId=await requireDigitalUseAssessmentTarget(ctx.tx,input.caseId);
    await assertOrdinaryProgressionAllowedRaw(ctx.tx,{caseId:input.caseId});
    const participants=await lockAssessmentCaseParticipantPersonIds(ctx.tx,scope.caseId);
    if(!await authorizeDigitalUseRecheckAdditionalPersons(ctx.tx,[
      scope.actor.personId,ctx.caseRow.created_by_person_id,targetPersonId,...participants,
    ]))throw sceneError('COMPLIANCE_BLOCKED');
    const policyUntil=await assertAssessmentCompliance(ctx.tx,scope.actor.personId,targetPersonId);
    ctx.registerNonProtectedExpiry(policyUntil);
    const metadata=await readDigitalUseRecheckFormulationMetadata(ctx.tx,scope);
    const {rows:[clock]}=await ctx.tx.query<{now:Date}>('SELECT clock_timestamp() AS now');
    if(!clock||!(clock.now instanceof Date)||!Number.isFinite(clock.now.getTime()))throw new Error('DIGITAL_USE_RECHECK_CLOCK_UNAVAILABLE');
    if(!metadata||!await isDigitalUseRecheckCurrentBasisDisclosable(ctx.tx,{
      ...scope,formulationId:metadata.id,formulationVersion:metadata.version,
      releaseAt:clock.now,registerExpiry:ctx.registerNonProtectedExpiry,
    }))throw sceneError('PROBLEM_FORMULATION_REQUIRED');
    const [nodes,artifacts,targets]=await Promise.all([
      listSceneNodeStates(ctx.tx,input.caseId),listSceneArtifacts(ctx.tx,input.caseId),
      listCurrentDigitalUseTargetItems(ctx.tx,input.caseId),
    ]);
    // A later correction may have made the old idempotent success unavailable.
    // Never pretend a missing/held source is an ordinary ready recovery, and
    // never resume a question using the new recheck receipt. The original
    // Scene read remains the correct current recovery entry for that case.
    if(hasHeldIntakeQuestion(nodes))throw sceneError('PROBLEM_FORMULATION_REQUIRED');
    return buildSceneEnvelope({
      actorPersonId:hasLegacySolutionSummary(artifacts)?scope.actor.personId:null,
      caseRow:ctx.caseRow,nodes,artifacts,targets,targetPersonId,recovery:null,
    });
  });
}

export interface A2001AfterAdviceEligibilityInput {
  readonly actor: DigitalUseActor;
  readonly familyId: string;
  readonly caseId: string;
  readonly targetPersonId?: string;
}

export type A2001AfterAdviceEligibility =
  | {
      readonly status: 'AVAILABLE';
      readonly caseId: string;
      readonly targetPersonId: string;
      readonly originalMessageId: string;
      readonly originalInputRefs: readonly EvidenceRef[];
      readonly caseVersion: number;
      readonly scenePackageVersion: 'v1';
      readonly a2001NodeRevision: number;
      readonly a1000NodeRevision: number;
    }
  | { readonly status: 'UNAVAILABLE' };

const AFTER_ADVICE_QUALIFICATION_DENIAL_CODES = new Set([
  'CASE_NOT_OPEN',
  'CASE_NOT_PRIMARY',
  'CASE_CLOSED',
  'CASE_PHASE_CONFLICT',
  'SAFETY_HOLD_BLOCKED',
  'CONSENT_BLOCKED',
  'COMPLIANCE_BLOCKED',
  'TARGET_SCOPE_INVALID',
  'SUPPLEMENTAL_ASSESSMENT_CONSENT_REQUIRED',
  'SUPPLEMENTAL_ASSESSMENT_CONSENT_DECLINED',
]);

function afterAdviceErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

function isAfterAdviceQualificationDenial(error: unknown): boolean {
  const code = afterAdviceErrorCode(error);
  return code !== null && AFTER_ADVICE_QUALIFICATION_DENIAL_CODES.has(code);
}

function isAfterAdviceRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseAfterAdviceSceneRefs(value: unknown): StoredSceneRef[] | null {
  if (!Array.isArray(value)) return null;
  const refs: StoredSceneRef[] = [];
  for (const rawRef of value) {
    const parsed = SceneRef.safeParse(rawRef);
    if (!parsed.success) return null;
    refs.push(parsed.data);
  }
  return refs;
}

function afterAdviceSceneRefKey(ref: StoredSceneRef): string {
  return ref.type === 'RECORD_MARKER'
    ? `RECORD_MARKER:${ref.markerCode}:${ref.evidenceRefs.map((item) => item.id).join(',')}`
    : `${ref.type}:${ref.id}`;
}

function dedupeAfterAdviceSceneRefs(refs: readonly StoredSceneRef[]): StoredSceneRef[] {
  const seen = new Set<string>();
  const result: StoredSceneRef[] = [];
  for (const ref of refs) {
    const key = afterAdviceSceneRefKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ref);
  }
  return result;
}

interface AfterAdviceStatementContent {
  readonly code: string;
  readonly payloadText: string;
  readonly payload: unknown;
}

function parseAfterAdviceStatementContent(content: string): AfterAdviceStatementContent | null {
  const root = 'DUA:v1:';
  if (!content.startsWith(root)) return null;
  const codeEnd = content.indexOf(':', root.length);
  if (codeEnd <= root.length) return null;
  const payloadText = content.slice(codeEnd + 1);
  let payload: unknown;
  try {
    payload = JSON.parse(payloadText);
  } catch {
    return null;
  }
  return { code: content.slice(root.length, codeEnd), payloadText, payload };
}

const AFTER_ADVICE_DURATION_CODES = new Set([
  'a1001.duration.learning_research_homework',
  'a1001.duration.necessary_contact',
  'a1001.duration.entertainment_gaming_video_social_non_learning',
  'a1001.duration.total_auxiliary',
]);

const AFTER_ADVICE_IMPACT_CODES = new Set([
  'a1001.impact.sleep',
  'a1001.impact.study_or_necessary_affairs',
  'a1001.impact.real_world_activity_displacement',
]);

const AfterAdviceOtherNeedsAnswer = z.union([
  z.strictObject({ state: z.literal('KNOWN'), present: z.boolean() }),
  z.strictObject({ state: UnresolvedState }),
]);

const AfterAdviceReportedAgeYearsAnswer = z.strictObject({
  value: A1001Response.shape.reportedAgeYears.unwrap(),
  authority: z.literal('USER_REPORTED_EVIDENCE_ONLY'),
});

const AfterAdviceHistoricalBandAnswer = z.strictObject({
  state: z.literal('KNOWN'),
  band: A1001Response.shape.historicalDurationBand.unwrap(),
});

function matchesCanonicalAfterAdvicePayload(
  result: { readonly success: boolean; readonly data?: unknown },
  payloadText: string
): boolean {
  return result.success && canonicalJson(result.data) === payloadText;
}

function hasCanonicalAfterAdviceStatementContent(content: string): boolean {
  const parsed = parseAfterAdviceStatementContent(content);
  if (!parsed) return false;
  if (parsed.code === 'a1001.devices') {
    return matchesCanonicalAfterAdvicePayload(
      A1001Response.shape.devices.safeParse(parsed.payload),
      parsed.payloadText
    );
  }
  if (AFTER_ADVICE_DURATION_CODES.has(parsed.code)) {
    return matchesCanonicalAfterAdvicePayload(
      DurationAnswer.safeParse(parsed.payload),
      parsed.payloadText
    );
  }
  if (AFTER_ADVICE_IMPACT_CODES.has(parsed.code)) {
    return matchesCanonicalAfterAdvicePayload(
      A1001Response.shape.functionalImpact.shape.sleep.safeParse(parsed.payload),
      parsed.payloadText
    );
  }
  if (parsed.code === '01002.emotion') {
    return matchesCanonicalAfterAdvicePayload(
      Assessment01002Answer.safeParse(parsed.payload),
      parsed.payloadText
    );
  }
  if (parsed.code === '01003.family_relationship') {
    return matchesCanonicalAfterAdvicePayload(
      Assessment01003Answer.safeParse(parsed.payload),
      parsed.payloadText
    );
  }
  if (parsed.code === 'a1001.reported_age_years') {
    return matchesCanonicalAfterAdvicePayload(
      AfterAdviceReportedAgeYearsAnswer.safeParse(parsed.payload),
      parsed.payloadText
    );
  }
  if (parsed.code === 'a1001.duration.historical_band_auxiliary') {
    return matchesCanonicalAfterAdvicePayload(
      AfterAdviceHistoricalBandAnswer.safeParse(parsed.payload),
      parsed.payloadText
    );
  }
  if (parsed.code === 'triage.other_needs') {
    return matchesCanonicalAfterAdvicePayload(
      AfterAdviceOtherNeedsAnswer.safeParse(parsed.payload),
      parsed.payloadText
    );
  }
  return false;
}

function parseA2001AfterAdviceChoice(
  content: string
): 'GENERAL_ADVICE' | 'CONTINUE_DIGITAL_USE' | 'OTHER_CONTENT' | null {
  const prefix = 'DUA:v1:a2001.user_choice:';
  if (!content.startsWith(prefix)) return null;
  const payloadText = content.slice(prefix.length);
  let payload: unknown;
  try {
    payload = JSON.parse(payloadText);
  } catch {
    return null;
  }
  const parsed = A2001ChoiceResponse.safeParse(payload);
  if (!parsed.success || canonicalJson(parsed.data) !== payloadText) return null;
  return parsed.data.choice;
}

interface AfterAdviceCompletionRefs {
  readonly inputRefs: readonly StoredSceneRef[];
  readonly outputRefs: readonly StoredSceneRef[];
}

const AFTER_ADVICE_EVENT_METADATA_KEYS = [
  'scenePackageVersion',
  'nodeCode',
  'nodeRevision',
  'routeReasonCode',
  'inputRefs',
  'outputRefs',
  'nextNodeCode',
  'terminalCode',
] as const;

function readAfterAdviceEventMetadataRecord(raw: unknown): Record<string, unknown> | null {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!isAfterAdviceRecord(value)) return null;
  const keys = Object.keys(value);
  if (
    keys.length !== AFTER_ADVICE_EVENT_METADATA_KEYS.length ||
    !AFTER_ADVICE_EVENT_METADATA_KEYS.every((key) => Object.hasOwn(value, key))
  ) {
    return null;
  }
  return value;
}

function hasSingleAfterAdviceBranchReason(
  reasons: readonly string[],
  expected: string
): boolean {
  return reasons.length === 1 && reasons[0] === expected;
}

async function readAfterAdviceCompletionChain(
  tx: pg.PoolClient,
  input: A2001AfterAdviceEligibilityInput,
  a2001: SceneNodeStateRow,
  a1000: SceneNodeStateRow
): Promise<AfterAdviceCompletionRefs | null> {
  const a2001InputRefs = parseAfterAdviceSceneRefs(a2001.input_refs);
  const a2001OutputRefs = parseAfterAdviceSceneRefs(a2001.output_refs);
  const a1000InputRefs = parseAfterAdviceSceneRefs(a1000.input_refs);
  const a1000OutputRefs = parseAfterAdviceSceneRefs(a1000.output_refs);
  if (!a2001InputRefs || !a2001OutputRefs || !a1000InputRefs || !a1000OutputRefs) {
    return null;
  }
  if (
    a2001.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION ||
    a1000.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION ||
    !hasSingleAfterAdviceBranchReason(a2001.branch_reason_codes, 'USER_WANTS_GENERAL_ADVICE') ||
    !hasSingleAfterAdviceBranchReason(a1000.branch_reason_codes, 'RETURN_MAIN') ||
    a2001OutputRefs.length !== 1 ||
    a2001OutputRefs[0]?.type !== 'ASSERTION' ||
    a1000OutputRefs.length !== 0
  ) {
    return null;
  }
  const expectedA1000InputRefs = dedupeAfterAdviceSceneRefs([
    ...a2001InputRefs,
    ...a2001OutputRefs,
  ]);
  if (!isDeepStrictEqual(a1000InputRefs, expectedA1000InputRefs)) return null;

  const expectedA2001Metadata = {
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: 'A2001',
    nodeRevision: a2001.revision,
    routeReasonCode: 'USER_WANTS_GENERAL_ADVICE',
    inputRefs: a2001InputRefs,
    outputRefs: a2001OutputRefs,
    nextNodeCode: 'A1000',
    terminalCode: null,
  };
  const expectedA1000Metadata = {
    scenePackageVersion: DIGITAL_USE_PACKAGE_VERSION,
    nodeCode: 'A1000',
    nodeRevision: a1000.revision,
    routeReasonCode: 'RETURN_MAIN',
    inputRefs: a1000InputRefs,
    outputRefs: a1000OutputRefs,
    nextNodeCode: null,
    terminalCode: 'MAIN',
  };

  const rows = await listA2001AfterAdviceEvents(tx, input.familyId, input.caseId);
  let a2001Count = 0;
  let a1000Count = 0;
  for (const row of rows) {
    if (row.actor_account_id !== input.actor.accountId) return null;
    const record = readAfterAdviceEventMetadataRecord(row.metadata);
    if (!record) return null;
    const nodeCode = record['nodeCode'];
    if (nodeCode !== 'A2001' && nodeCode !== 'A1000') return null;
    const inputRefs = parseAfterAdviceSceneRefs(record['inputRefs']);
    const outputRefs = parseAfterAdviceSceneRefs(record['outputRefs']);
    if (!inputRefs || !outputRefs) return null;
    const metadata = {
      scenePackageVersion: record['scenePackageVersion'],
      nodeCode: record['nodeCode'],
      nodeRevision: record['nodeRevision'],
      routeReasonCode: record['routeReasonCode'],
      inputRefs,
      outputRefs,
      nextNodeCode: record['nextNodeCode'],
      terminalCode: record['terminalCode'],
    };
    if (nodeCode === 'A2001') {
      a2001Count += 1;
      if (a2001Count > 1 || !isDeepStrictEqual(metadata, expectedA2001Metadata)) {
        return null;
      }
    } else {
      a1000Count += 1;
      if (a1000Count > 1 || !isDeepStrictEqual(metadata, expectedA1000Metadata)) {
        return null;
      }
    }
  }
  if (a2001Count !== 1 || a1000Count !== 1) return null;
  return { inputRefs: a2001InputRefs, outputRefs: a2001OutputRefs };
}

function matchesA2001AfterAdviceInputRefs(
  inputRefs: readonly StoredSceneRef[],
  initialStatementId: string,
  currentTargetRows: readonly { readonly id: string }[]
): boolean {
  const currentTargetIds = new Set(currentTargetRows.map((row) => row.id));
  if (currentTargetIds.size !== currentTargetRows.length) return false;
  const seen = new Set<string>();
  let dialogueMessageId: string | null = null;
  const assertionIds = new Set<string>();
  for (const ref of inputRefs) {
    const key = afterAdviceSceneRefKey(ref);
    if (seen.has(key)) return false;
    seen.add(key);
    if (ref.type === 'DIALOGUE_MESSAGE') {
      if (dialogueMessageId !== null || ref.id !== initialStatementId) return false;
      dialogueMessageId = ref.id;
      continue;
    }
    if (ref.type !== 'ASSERTION' || !currentTargetIds.has(ref.id)) return false;
    assertionIds.add(ref.id);
  }
  return dialogueMessageId !== null && assertionIds.size === currentTargetIds.size;
}

async function hasCurrentOriginalAfterAdviceSelection(
  tx: pg.PoolClient,
  input: A2001AfterAdviceEligibilityInput,
  outputRefs: readonly StoredSceneRef[]
): Promise<boolean> {
  const selectionRef = outputRefs[0];
  if (!selectionRef || selectionRef.type !== 'ASSERTION') return false;
  const rows = await listCurrentSceneEvidenceStatements(
    tx,
    input.caseId,
    'DUA:v1:a2001.user_choice:'
  );
  if (rows.length !== 1) return false;
  const originalChoice = rows[0]!;
  return (
    originalChoice.id === selectionRef.id &&
    originalChoice.subject_person_id === input.actor.personId &&
    originalChoice.source_person_id === input.actor.personId &&
    originalChoice.conflict_group_id === null &&
    originalChoice.confirmation_status !== 'DISPUTED' &&
    parseA2001AfterAdviceChoice(originalChoice.content) === 'GENERAL_ADVICE'
  );
}

async function readAfterAdviceInitialStatement(
  tx: pg.PoolClient,
  input: A2001AfterAdviceEligibilityInput
) {
  const initialStatement = await getAssessmentInitialStatement(
    tx,
    input.familyId,
    input.caseId
  );
  if (!initialStatement) return null;
  if (
    initialStatement.actor_account_id !== input.actor.accountId ||
    initialStatement.source_person_id !== input.actor.personId
  ) {
    return null;
  }
  return initialStatement;
}

async function hasValidAfterAdviceSources(
  tx: pg.PoolClient,
  input: A2001AfterAdviceEligibilityInput,
  targetPersonId: string,
  initialStatementId: string,
  a2001InputRefs: readonly StoredSceneRef[]
): Promise<boolean> {
  const currentTargetRows = await listCurrentDigitalUseTargetStatements(
    tx,
    input.caseId,
    targetPersonId
  );
  for (const row of currentTargetRows) {
    if (
      row.conflict_group_id !== null ||
      row.confirmation_status === 'DISPUTED' ||
      !hasCanonicalAfterAdviceStatementContent(row.content)
    ) {
      return false;
    }
  }
  if (!matchesA2001AfterAdviceInputRefs(a2001InputRefs, initialStatementId, currentTargetRows)) {
    return false;
  }
  let evidence: Awaited<ReturnType<typeof loadIntegratedTriageEvidence>>;
  try {
    evidence = await loadIntegratedTriageEvidence(tx, input.caseId);
  } catch (error) {
    if (afterAdviceErrorCode(error) === 'TARGET_SCOPE_INVALID') return false;
    throw error;
  }
  return evaluateIntegratedTriage(evidence).outcome === 'A2001';
}

export async function evaluateA2001AfterAdviceEligibility(
  tx: pg.PoolClient,
  input: A2001AfterAdviceEligibilityInput,
  mode: 'write-recheck' | 'read-only' = 'write-recheck'
): Promise<A2001AfterAdviceEligibility> {
  const unavailable: A2001AfterAdviceEligibility = { status: 'UNAVAILABLE' };
  let caseRow: SceneCaseRow;
  try {
    caseRow = await authorizeSceneRead(tx, input);
  } catch (error) {
    const code = afterAdviceErrorCode(error);
    if (code === 'SCENE_NODE_UNREACHABLE' || code === 'STALE_SCENE_PACKAGE') {
      return unavailable;
    }
    throw error;
  }
  if (caseRow.family_id !== input.familyId) {
    throw sceneError('CASE_NOT_FOUND', 'Case not found');
  }
  if (
    caseRow.status !== 'OPEN' ||
    !caseRow.is_primary ||
    caseRow.phase !== 'ASSESSMENT'
  ) {
    return unavailable;
  }

  const targetPersonId = await readDigitalUseAssessmentTarget(tx, input.caseId);
  if (!targetPersonId) return unavailable;
  if (input.targetPersonId !== undefined && input.targetPersonId !== targetPersonId) {
    return unavailable;
  }

  try {
    await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
  } catch (error) {
    if (isAfterAdviceQualificationDenial(error)) return unavailable;
    throw error;
  }

  const a2001 = await getSceneNodeState(tx, input.caseId, 'A2001');
  const a1000 = await getSceneNodeState(tx, input.caseId, 'A1000');
  if (!a2001 || !a1000) return unavailable;
  if (
    a2001.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION ||
    a1000.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION ||
    a2001.status !== 'COMPLETED' ||
    a1000.status !== 'COMPLETED'
  ) {
    return unavailable;
  }

  const nodeStates = await listSceneNodeStates(tx, input.caseId);
  const manifestEntries = digitalUseNodeManifest as readonly DigitalUseNodeManifestEntry[];
  const requiredCompletedNodeCodes = new Set([
    'A1001',
    '01002',
    '01003',
    'A2001',
    'A1000',
  ]);
  const completedRequiredNodeCodes = new Set<string>();
  for (const state of nodeStates) {
    const manifestEntry = manifestEntries.find((entry) => entry.nodeCode === state.node_code);
    if (
      !manifestEntry ||
      state.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION ||
      state.source_node_code !== manifestEntry.sourceNodeCode
    ) {
      return unavailable;
    }
    if (state.node_code === 'A2003') return unavailable;
    if (requiredCompletedNodeCodes.has(state.node_code)) {
      if (state.status !== 'COMPLETED') return unavailable;
      completedRequiredNodeCodes.add(state.node_code);
      continue;
    }
    if (state.status === 'LOCKED') {
      if (state.completed_at !== null || state.output_refs.length !== 0) return unavailable;
      continue;
    }
    if (
      state.status === 'SKIPPED' &&
      state.branch_reason_codes.length === 1 &&
      state.branch_reason_codes[0] === 'UPSTREAM_ROUTE_SUPERSEDED' &&
      state.output_refs.length === 0 &&
      state.revision >= 2 &&
      state.completed_at !== null
    ) {
      continue;
    }
    return unavailable;
  }
  if (completedRequiredNodeCodes.size !== requiredCompletedNodeCodes.size) return unavailable;

  const initialStatement = await readAfterAdviceInitialStatement(tx, input);
  if (!initialStatement) return unavailable;

  const completion = await readAfterAdviceCompletionChain(tx, input, a2001, a1000);
  if (!completion) return unavailable;

  const allRefs = dedupeAfterAdviceSceneRefs([
    ...completion.inputRefs,
    ...completion.outputRefs,
  ]);
  if (
    !(await validateSceneRefs(tx, {
      familyId: input.familyId,
      caseId: input.caseId,
      refs: allRefs,
    }))
  ) {
    return unavailable;
  }

  // Qualify the same carrier that 008 would use, never its generic fallback.
  const projected = nodeStates.find(state => state.node_code === 'A1001')?.input_refs
    .filter(ref => ref.type === 'DIALOGUE_MESSAGE' || ref.type === 'ASSERTION');
  if (projected?.[0]?.type !== 'DIALOGUE_MESSAGE' || projected[0].id !== initialStatement.id) return unavailable;
  const originalInputRefs = completion.inputRefs.filter((ref): ref is EvidenceRef =>
    ref.type === 'DIALOGUE_MESSAGE' || ref.type === 'ASSERTION');
  const requiredEvidence = allRefs.filter((ref): ref is EvidenceRef =>
    ref.type === 'DIALOGUE_MESSAGE' || ref.type === 'ASSERTION');
  if (requiredEvidence.length !== allRefs.length ||
      (await listFormulationAccessibleEvidenceRefs(tx, input.caseId, requiredEvidence)).length !== requiredEvidence.length) {
    return unavailable;
  }
  if (!(await hasCurrentOriginalAfterAdviceSelection(tx, input, completion.outputRefs))) {
    return unavailable;
  }
  if (!(await hasValidAfterAdviceSources(
    tx,
    input,
    targetPersonId,
    initialStatement.id,
    completion.inputRefs
  ))) {
    return unavailable;
  }

  const sources = await readDigitalUseProblemFormulationSources(tx, input);
  if (!sources.ok || sources.carrier.type !== 'DIALOGUE_MESSAGE' ||
      sources.carrier.id !== initialStatement.id) return unavailable;
  try {
    await assertAfterAdviceCandidateSubjects(tx, { ...input, targetPersonId }, {
      evidenceRefs: sources.refs, conflicts: sources.analysis.conflicts,
    }, mode === 'read-only');
    if (mode === 'read-only') {
      await assertAssessmentComplianceRead(tx, input.actor.personId, targetPersonId);
    } else {
      await assertBoundAssessmentCompliance(tx, { ...input, targetPersonId });
    }
  } catch (error) {
    if (isAfterAdviceQualificationDenial(error)) return unavailable;
    throw error;
  }

  return {
    status: 'AVAILABLE',
    caseId: input.caseId,
    originalMessageId: initialStatement.id,
    originalInputRefs,
    targetPersonId,
    caseVersion: caseRow.version,
    scenePackageVersion: 'v1',
    a2001NodeRevision: a2001.revision,
    a1000NodeRevision: a1000.revision,
  };
}

export async function getDigitalUseAssessmentAfterAdviceView(
  pool: pg.Pool,
  input: ReadDigitalUseSceneInput
): Promise<DigitalUseAssessmentAfterAdviceViewResponseType> {
  return withRlsTransaction(
    pool,
    {
      familyId: input.familyId,
      accountId: input.actor.accountId,
      personId: input.actor.personId,
      purpose: 'FAMILY_MANAGEMENT',
      isolationLevel: 'REPEATABLE READ',
    },
    async (tx) => {
      // RLS setup above only reads identity and sets transaction-local context.
      // Enforce read-only in PostgreSQL before examining any assessment rows.
      await tx.query('SET TRANSACTION READ ONLY');
      const eligibility = await evaluateA2001AfterAdviceEligibility(tx, input, 'read-only');
      if (eligibility.status === 'UNAVAILABLE') {
        const response: DigitalUseAssessmentAfterAdviceViewResponseType = { status: 'UNAVAILABLE' };
        return response;
      }
      const response: DigitalUseAssessmentAfterAdviceViewResponseType = {
        status: 'AVAILABLE',
        caseId: eligibility.caseId,
        targetPersonId: eligibility.targetPersonId,
        caseVersion: eligibility.caseVersion,
        scenePackageVersion: eligibility.scenePackageVersion,
        a2001NodeRevision: eligibility.a2001NodeRevision,
        a1000NodeRevision: eligibility.a1000NodeRevision,
        allowedChoices: ['CONTINUE_DIGITAL_USE'],
      };
      return response;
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
  referenceAuthority?: A2001FirstAnswerAuthority,
  a1000Source?: A1000ProfessionalContentSource
): Promise<DigitalUseNodeResponseType> {
  const scope = {
    familyId: input.familyId,
    accountId: input.actor.accountId,
    personId: input.actor.personId,
  };
  const read = async (
    tx: pg.PoolClient,
    use?: UseIntakeQuestion,
    protectedA1000?: {
      readonly source: A1000ProfessionalContentSource;
      readonly admitted: A1000AdmittedUse;
      readonly expected: A1000ExpectedOriginal;
      readonly selector: A1000PolicySelector;
    }
  ): Promise<DigitalUseNodeResponseType> => {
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
    let complianceUntil: Date | null = null;
    if (protectedA1000) {
      if (manifestNode.nodeCode !== A1000_NODE_CODE) a1000Fail('A1000_NODE_MISMATCH');
      if (!await lockFamilyForPrimaryDecision(tx, input.familyId) || !await lockSceneCase(tx, input.caseId)) {
        throw sceneError('CASE_NOT_FOUND');
      }
      const lockedNode = await getSceneNodeState(tx, input.caseId, manifestNode.nodeCode, true);
      if (!lockedNode) throw sceneError('SCENE_NODE_UNREACHABLE');
      if (lockedNode.scene_package_version !== DIGITAL_USE_PACKAGE_VERSION) {
        throw sceneError('STALE_SCENE_PACKAGE');
      }
      if (lockedNode.node_code !== A1000_NODE_CODE ||
          lockedNode.revision !== protectedA1000.expected.nodeRevision) {
        a1000Fail('A1000_NODE_VERSION_CHANGED');
      }
      const lockedCase = await authorizeSceneRead(tx, input);
      if (lockedCase.id !== input.caseId ||
          lockedCase.version !== protectedA1000.expected.caseVersion) {
        a1000Fail('A1000_CASE_VERSION_CHANGED');
      }
      await assertOrdinaryProgressionAllowedRaw(tx, { caseId: input.caseId });
      complianceUntil = await assertBoundAssessmentCompliance(tx, input);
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
    if (protectedA1000) {
      const { source, admitted, expected, selector } = protectedA1000;
      return withInternalPublicationUse(tx, {
        accountId: input.actor.accountId,
        personId: input.actor.personId,
        familyId: input.familyId,
        caseId: input.caseId,
        purpose: 'FAMILY_MANAGEMENT',
        versionId: admitted.version.id,
        revision: admitted.version.revision,
        proof: a1000PublicationProof(admitted.proof),
      }, async (protectedTx) => {
        const { policy, sceneBinding, facts, proof, qualification, version, validUntil, body } = admitted;
        return withA1000LocalProtection(source.localAuthority, {
          familyId: input.familyId, caseId: input.caseId, actorPersonId: input.actor.personId,
          targetPersonId: expected.targetPersonId, versionId: version.id, revision: version.revision,
        }, { policy, sceneBinding, facts, proof, qualification }, validUntil,
        () => readA1000DatabaseNow(protectedTx), async () => {
        const expectedContent = projectA1000ProfessionalContent(admitted.version, body);
        const result = await project(expectedContent);
        if (result.caseId !== input.caseId ||
            result.targetPersonId !== expected.targetPersonId ||
            result.caseVersion !== expected.caseVersion ||
            result.scenePackageVersion !== DIGITAL_USE_PACKAGE_VERSION ||
            result.targetSelectionRevision !== expected.targetSelectionRevision ||
            result.node.nodeCode !== A1000_NODE_CODE ||
            result.node.revision !== expected.nodeRevision) {
          a1000Fail('A1000_OUTPUT_BINDING_MISMATCH');
        }
        assertA1000ProfessionalOutput(result.content, expectedContent);
        const decisionNow = await readA1000DatabaseNow(protectedTx);
        if (admitted.validUntil !== null && decisionNow.getTime() >= admitted.validUntil.getTime()) {
          a1000Fail('A1000_AUTHORITY_EXPIRED');
        }
        if (complianceUntil !== null && decisionNow.getTime() >= complianceUntil.getTime()) {
          a1000Fail('A1000_COMPLIANCE_EXPIRED');
        }
        validateA1000ProfessionalUse({
          version: admitted.version,
          policy: admitted.policy,
          proof: admitted.proof,
          qualification: admitted.qualification,
          facts: admitted.facts,
          sceneBinding: admitted.sceneBinding,
          selector,
          now: decisionNow,
        });
          return result;
        });
      });
    }
    return project();
  };
  if (publication && referenceAuthority && isIntakeQuestionNode(input.nodeCode)) {
    return runIntakePublicationTransaction(pool, scope, read, publication.authority);
  }
  const readOriginalNode = (): Promise<DigitalUseNodeResponseType> =>
    withRlsTransaction(pool, {
      ...scope,
      purpose: 'FAMILY_MANAGEMENT',
      isolationLevel: 'REPEATABLE READ',
    }, (tx) => read(tx));
  const original = await readOriginalNode();
  if (a1000Source === undefined || original.node.nodeCode !== A1000_NODE_CODE) return original;
  const selector = A1000_POLICY_SELECTOR;
  const expected: A1000ExpectedOriginal = {
    targetPersonId: original.targetPersonId,
    caseVersion: original.caseVersion,
    nodeRevision: original.node.revision,
    targetSelectionRevision: original.targetSelectionRevision,
  };
  await assertA1000ProfessionalConsumption(pool, input, expected.targetPersonId);
  let admitted: A1000AdmittedUse;
  try {
    admitted = await readA1000WithVerifiedConsumption(
      pool, input, a1000Source, selector, expected.targetPersonId
    );
  } catch (error) {
    if (!isA1000ProfessionalFallbackError(error)) throw error;
    const fresh = await readOriginalNode();
    await assertA1000ProfessionalConsumption(pool, input, fresh.targetPersonId);
    return fresh;
  }
  try {
    return await withRlsTransaction(pool, {
      ...scope,
      purpose: 'FAMILY_MANAGEMENT',
    }, (tx) => read(tx, undefined, {
      source: a1000Source,
      admitted,
      expected,
      selector,
    }));
  } catch (error) {
    if (!isA1000ProfessionalFallbackError(error)) throw error;
    const fresh = await readOriginalNode();
    await assertA1000ProfessionalConsumption(pool, input, fresh.targetPersonId);
    return fresh;
  }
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
