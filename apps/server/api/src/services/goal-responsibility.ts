import { createHash, createHmac, randomUUID } from 'node:crypto';
import type pg from 'pg';
import {
  GoalResponsibilityParticipationReceipt,
  GoalResponsibilityParticipationRequest,
  type GoalResponsibilityParticipationRequestType,
} from '@xiaoshuyin/contracts';
import { getComplianceProfileForUpdate, getConsentRecordForGate } from '@xiaoshuyin/compliance';
import {
  assertCaseGuards,
  canonicalDependencies,
  getAccountById,
  getParticipationById,
  getScenePackageBinding,
  hashPayload,
  isParticipationProcessingAllowed,
  isProblemFormulationAuthoritativeExecutionBasis,
  lockActiveGoal,
  lockCaseForProblemFormulation,
  lockCurrentProblemFormulation,
  lockParticipationById,
  ProblemFormulationError,
  revalidateStoredEvidenceDependencies,
  type CaseRow,
  type DependencyRef,
} from '@xiaoshuyin/domain';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { verifyToken } from '../auth/session-token.js';
import { assertIdentityContextMatches, setFamilyContext, withIdentityTransaction } from '../db/tx.js';
import {
  lockIdempotentCommandInTransaction,
  runLockedIdempotentCommandInTransaction,
  type CommandOutcome,
  type IdempotentCommandConfig,
} from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';

const PURPOSE = 'PARTICIPATION';
const PROTOCOL = 'xiaoshuyin.goal-responsibility.commit.v1';
export const GOAL_CURRENT_READ_PROOF_PROTOCOL = 'xiaoshuyin.goal-current-read.proof.v1';
const MAX_ENVELOPE_BYTES = 16_384;

interface GoalResponsibilityCommandInput {
  actor: { accountId: string; personId: string };
  authorization?: string;
  sessionSecret: string;
  participationId: string;
  command: GoalResponsibilityParticipationRequestType;
  idempotencyKey: string;
}

interface CommitmentResult {
  assertion_id: string;
  goal_id: string;
  basis_goal_version: number;
  recorded_at: Date;
}

type CommitmentCommand = GoalResponsibilityParticipationRequestType['operation'] |
  'REVALIDATE_CONFIRMATION_RECEIPT';

function commandError(code: string, message?: string) {
  const error = toHttpError(code, message);
  return Object.assign(new Error(error.message), error);
}

function mapCommitFailure(error: unknown): unknown {
  if (!(error instanceof Error) || !('code' in error)) return error;
  if (error.code === '23514' && error.message === 'GOAL_RESPONSIBILITY_BASIS_CHANGED') {
    return commandError('CASE_PHASE_CONFLICT', 'Goal responsibility basis changed');
  }
  if (error.code !== '42501') return error;
  switch (error.message) {
    case 'GOAL_RESPONSIBILITY_NOT_FOUND':
      return commandError('PARTICIPATION_NOT_FOUND');
    case 'GOAL_RESPONSIBILITY_PROCESSING_DISALLOWED':
      return commandError('FORBIDDEN', 'Participation processing disallowed');
    case 'GOAL_RESPONSIBILITY_COMMIT_INVALID':
      return commandError('FORBIDDEN', 'Goal responsibility commit not authorized');
    default:
      return error;
  }
}

export function readGoalResponsibilitySigningKey(): { keyId: string; secretHex: string } | null {
  const keyId = process.env['GOAL_RESPONSIBILITY_COMMIT_KEY_ID'];
  const secretHex = process.env['GOAL_RESPONSIBILITY_COMMIT_KEY'];
  if (
    !keyId ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(keyId) ||
    !secretHex ||
    !/^[a-f0-9]{64}$/.test(secretHex)
  ) {
    return null;
  }
  return { keyId, secretHex };
}

function signProtocolFrame(
  protocol: string,
  payload: string,
  key: { keyId: string; secretHex: string }
): { keyId: string; mac: Buffer } {
  const mac = createHmac('sha256', Buffer.from(key.secretHex, 'hex'));
  for (const field of [protocol, key.keyId, payload]) {
    const bytes = Buffer.from(field, 'utf8');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    mac.update(length).update(bytes);
  }
  return { keyId: key.keyId, mac: mac.digest() };
}

function signCommitment(payload: string) {
  const key = readGoalResponsibilitySigningKey();
  if (!key || Buffer.byteLength(payload, 'utf8') > MAX_ENVELOPE_BYTES) {
    throw commandError('FORBIDDEN', 'Goal responsibility signing unavailable');
  }
  return signProtocolFrame(PROTOCOL, payload, key);
}

export function signGoalCurrentReadProof(
  payload: string
): { keyId: string; mac: Buffer } | null {
  const key = readGoalResponsibilitySigningKey();
  if (!key || Buffer.byteLength(payload, 'utf8') > MAX_ENVELOPE_BYTES) {
    return null;
  }
  return signProtocolFrame(GOAL_CURRENT_READ_PROOF_PROTOCOL, payload, key);
}

function requireCurrentSession(exp: number, now: Date) {
  if (now.getTime() >= exp * 1000) throw commandError('UNAUTHENTICATED');
}

async function lockConfirmationBasis(
  tx: pg.PoolClient,
  caseRow: CaseRow,
  command: Extract<GoalResponsibilityParticipationRequestType, { operation: 'CONFIRM_GOAL_RESPONSIBILITY' }>
) {
  try {
    assertCaseGuards(caseRow, command.expectedCaseVersion, 'GOALS');
  } catch (error) {
    if (error instanceof ProblemFormulationError) throw commandError(error.code, error.message);
    throw error;
  }
  const formulation = await lockCurrentProblemFormulation(tx, caseRow.id);
  const goal = await lockActiveGoal(tx, caseRow.id);
  if (!formulation || !isProblemFormulationAuthoritativeExecutionBasis(formulation) ||
      !goal || goal.goal_id !== command.goalId.toLowerCase() || goal.version !== command.goalVersion ||
      goal.confirmation_state !== 'UNCONFIRMED' || goal.review_state !== 'CURRENT' ||
      goal.problem_formulation_id !== formulation.id ||
      goal.problem_formulation_version !== formulation.version) {
    throw commandError('CASE_PHASE_CONFLICT', 'Goal responsibility basis changed');
  }
  const goalSources = [
    ...goal.baseline_refs,
    ...goal.participant_responsibilities.flatMap(({ evidenceRefs }) => evidenceRefs),
  ];
  return {
    dependencies: canonicalDependencies([
      ...formulation.dependency_refs,
      ...goal.dependency_refs,
      ...goalSources.map((evidence) => ({ type: 'EVIDENCE' as const, evidence })),
    ]),
    proof: {
      basisGoalRowId: goal.id,
      basisGoalId: goal.goal_id,
      basisGoalVersion: goal.version,
      currentFormulationId: goal.problem_formulation_id,
      currentFormulationVersion: goal.problem_formulation_version,
      canonicalAction: command.responsibility,
    },
  };
}

async function requireCurrentBasisDependencies(
  tx: pg.PoolClient,
  caseId: string,
  dependencies: readonly DependencyRef[]
): Promise<void> {
  const stale = () => commandError('CASE_PHASE_CONFLICT', 'Goal responsibility basis changed');
  try {
    // Recheck the already-bound refs in the scoped transaction. This delivers
    // no Formulation, evidence content, or participant CASE_READ.
    await revalidateStoredEvidenceDependencies(tx, caseId, dependencies);
  } catch (error) {
    if (error instanceof ProblemFormulationError &&
        error.code === 'PROBLEM_FORMULATION_DEPENDENCY_INVALID') throw stale();
    throw error;
  }
  for (const dependency of dependencies) {
    if (dependency.type === 'CONSENT') {
      const consent = await getConsentRecordForGate(tx, dependency.id);
      if (consent?.decision !== 'GRANTED' || !consent.is_chain_head ||
          (dependency.version !== undefined && Number(consent.version) !== dependency.version)) {
        throw stale();
      }
    } else if (dependency.type === 'PACKAGE' &&
        (dependency.key !== 'DIGITAL_USE' ||
          await getScenePackageBinding(tx, caseId) !== dependency.version)) {
      throw stale();
    }
  }
}

export async function executeGoalResponsibilityCommand(
  pool: pg.Pool,
  input: GoalResponsibilityCommandInput
): Promise<CommandOutcome> {
  const { actor, idempotencyKey } = input;
  const token = input.authorization?.startsWith('Bearer ') ? input.authorization.slice(7) : '';
  const session = token ? verifyToken(token, input.sessionSecret, -1) : null;
  if (!session || session.accountId !== actor.accountId || !Number.isSafeInteger(session.exp)) {
    throw commandError('UNAUTHENTICATED');
  }
  const parsed = GoalResponsibilityParticipationRequest.safeParse(input.command);
  if (!parsed.success || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    throw commandError('VALIDATION_ERROR', 'Invalid Goal responsibility command');
  }
  const command = parsed.data;
  const participationId = input.participationId.toLowerCase();
  const confirming = command.operation === 'CONFIRM_GOAL_RESPONSIBILITY';
  const intent = confirming
    ? {
        goalId: command.goalId.toLowerCase(),
        goalVersion: command.goalVersion,
        expectedCaseVersion: command.expectedCaseVersion,
        responsibility: command.responsibility,
      }
    : { assertionId: command.assertionId.toLowerCase() };
  const cfg: IdempotentCommandConfig = {
    ...actor,
    purpose: PURPOSE,
    commandType: confirming ? 'GOAL_RESPONSIBILITY_CONFIRM' : 'GOAL_RESPONSIBILITY_RETRACT',
    idempotencyKey,
    requestHash: hashPayload({ participationId, operation: command.operation, ...intent }),
  };

  return withIdentityTransaction(pool, { accountId: actor.accountId, purpose: 'SELF_IDENTITY' }, async (tx): Promise<CommandOutcome> => {
    await assertIdentityContextMatches(tx, { ...actor, purpose: 'SELF_IDENTITY' });
    const account = await getAccountById(tx, actor.accountId, 'FOR SHARE');
    if (!account || !hasAuthenticatedSessionAuthority(
      { status: account.status, sessionEpoch: account.session_epoch }, session.epoch
    )) throw commandError('UNAUTHENTICATED');

    await tx.query('SELECT app.set_identity_context($1, $2)', [actor.accountId, PURPOSE]);
    await assertIdentityContextMatches(tx, cfg);
    const visible = await getParticipationById(tx, participationId);
    if (visible?.person_id !== actor.personId) throw commandError('PARTICIPATION_NOT_FOUND');
    await setFamilyContext(tx, visible.family_id, actor.personId, PURPOSE);
    await lockIdempotentCommandInTransaction(tx, cfg);
    await tx.query('SELECT app.lock_goal_responsibility_family($1::uuid)', [participationId]);

    const caseRow = await lockCaseForProblemFormulation(tx, visible.case_id);
    if (!caseRow || caseRow.family_id !== visible.family_id) throw commandError('PARTICIPATION_NOT_FOUND');
    const confirmationBasis = confirming ? await lockConfirmationBasis(tx, caseRow, command) : null;

    const participation = await lockParticipationById(tx, participationId);
    if (!participation || participation.person_id !== actor.personId ||
        participation.case_id !== caseRow.id || participation.family_id !== caseRow.family_id) {
      throw commandError('PARTICIPATION_NOT_FOUND');
    }
    if (confirming && participation.state !== 'ACTIVE') {
      return {
        action: 'EXECUTED', status: 409,
        body: {
          code: 'PARTICIPATION_STATE_CONFLICT',
          message: 'Participation is not active',
          currentState: participation.state,
        },
      };
    }
    if (confirming) {
      const profile = await getComplianceProfileForUpdate(tx, actor.personId);
      if (profile?.age_band !== 'MINOR_14_17' ||
          !await isParticipationProcessingAllowed(tx, actor.personId)) {
        throw commandError('FORBIDDEN', 'Participation processing disallowed');
      }
    }
    if (confirmationBasis) {
      await requireCurrentBasisDependencies(tx, caseRow.id, confirmationBasis.dependencies);
    }

    const { rows: [clock] } = await tx.query<{ transaction_id: string; current_time: Date }>(
      'SELECT pg_current_xact_id()::text AS transaction_id, clock_timestamp() AS current_time'
    );
    if (!clock) throw commandError('INTERNAL_ERROR');
    requireCurrentSession(session.exp, clock.current_time);

    const originalAssertionId = confirming ? null : command.assertionId.toLowerCase();
    const commit = async (operation: CommitmentCommand, assertionId: string) => {
      const payload = JSON.stringify({
        protocol: PROTOCOL,
        command: operation,
        ...actor,
        sessionEpoch: session.epoch,
        sessionExp: session.exp,
        familyId: participation.family_id,
        caseId: participation.case_id,
        participationId: participation.id,
        currentCaseVersion: caseRow.version,
        originalAssertionId,
        resultAssertionId: assertionId,
        requestHash: cfg.requestHash,
        idempotencyKeyHash: createHash('sha256').update(idempotencyKey, 'utf8').digest('hex'),
        transactionId: clock.transaction_id,
        issuedAt: clock.current_time.toISOString(),
        expiresAt: new Date(Math.min(clock.current_time.getTime() + 30_000, session.exp * 1000)).toISOString(),
        ...confirmationBasis?.proof,
      });
      const { keyId, mac } = signCommitment(payload);
      const { rows } = await tx.query<CommitmentResult>(
        'SELECT assertion_id, goal_id, basis_goal_version, recorded_at FROM app.commit_goal_responsibility($1::text, $2::text, $3::bytea)',
        [keyId, payload, mac]
      );
      if (rows.length !== 1 || !rows[0]) throw commandError('INTERNAL_ERROR');
      return rows[0];
    };

    const outcome = await runLockedIdempotentCommandInTransaction(tx, cfg, async () => {
      const result = await commit(command.operation, randomUUID());
      return {
        status: 201,
        body: GoalResponsibilityParticipationReceipt.parse({
          operation: command.operation,
          participationId: participation.id,
          goalId: result.goal_id,
          basisGoalVersion: result.basis_goal_version,
          assertionId: result.assertion_id,
          recordedAt: result.recorded_at.toISOString(),
          ...(originalAssertionId === null ? {} : { retractedAssertionId: originalAssertionId }),
        }),
      };
    });
    if (outcome.action !== 'REPLAY') return outcome;

    const receipt = GoalResponsibilityParticipationReceipt.safeParse(outcome.body);
    if (!receipt.success || outcome.status !== 201 ||
        receipt.data.operation !== command.operation ||
        receipt.data.participationId !== participation.id) {
      throw commandError('INTERNAL_ERROR');
    }
    if (receipt.data.operation === 'RETRACT_GOAL_RESPONSIBILITY') {
      if (receipt.data.retractedAssertionId !== originalAssertionId) throw commandError('INTERNAL_ERROR');
      return { ...outcome, body: receipt.data };
    }

    if (!confirming || receipt.data.goalId !== command.goalId.toLowerCase() ||
        receipt.data.basisGoalVersion !== command.goalVersion) {
      throw commandError('INTERNAL_ERROR');
    }
    const source = await commit('REVALIDATE_CONFIRMATION_RECEIPT', receipt.data.assertionId);
    if (source.assertion_id !== receipt.data.assertionId ||
        source.goal_id !== receipt.data.goalId ||
        source.basis_goal_version !== receipt.data.basisGoalVersion ||
        source.recorded_at.toISOString() !== receipt.data.recordedAt) {
      throw commandError('INTERNAL_ERROR');
    }
    return { ...outcome, body: receipt.data };
  }).catch((error: unknown) => {
    throw mapCommitFailure(error);
  });
}
