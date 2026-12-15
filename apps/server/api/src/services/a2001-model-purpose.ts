import type pg from 'pg';
import { readOwnA2001ModelDecisions } from '../../../../../packages/domain/src/repository.js';
import {
  getAccountById,
  getCaseForUpdate,
  hashPayload,
  lockFamilyForPrimaryDecision,
} from '@xiaoshuyin/domain';
import {
  ModelConsentReceipt,
  OwnModelDecisions,
  type OwnModelDecisionsQuery,
  ModelConsentView,
  type ModelConsentChoice,
  type ModelConsentQuery,
  type ModelConsentWithdrawal,
} from '@xiaoshuyin/contracts';
import { withTransactionClient, setFamilyContext, assertIdentityContextMatches } from '../db/tx.js';
import { requireCurrentFamily } from '../family-context.js';
import { isKnownAuthorizationDenial, requireFamilyAction } from '../authz.js';
import { hasAuthenticatedSessionAuthority } from '../auth/account-authority.js';
import { parseTokenPayload } from '../auth/session-token.js';
import { toHttpError } from '../plugins/error-handler.js';
import {
  readLockedA2001Prompt,
  type CurrentA2001FirstAnswerPrompt,
  lockCurrentA2001Slot,
  type A2001FirstAnswerScope,
} from './digital-use-assessment.js';

type Actor = { accountId: string; personId: string };
type Input =
  | { kind: 'read'; body: ReturnType<typeof ModelConsentQuery.parse | typeof OwnModelDecisionsQuery.parse> }
  | { kind: 'choose'; body: ReturnType<typeof ModelConsentChoice.parse>; key: string }
  | { kind: 'withdraw'; body: ReturnType<typeof ModelConsentWithdrawal.parse>; key: string; id: string };
const purpose = 'A2001_MODEL_PROCESSING' as const;
const unavailable = () =>
  Object.assign(new Error('Consent unavailable'), { statusCode: 404, code: 'CONSENT_NOT_FOUND' });
const stale = () =>
  Object.assign(new Error('Refresh consent'), { statusCode: 409, code: 'MODEL_CONSENT_STALE' });

async function authorize(tx: pg.PoolClient, actor: Actor, caseId: string, familyId: string) {
  try {
    await requireFamilyAction(tx, {
      ...actor,
      familyId,
      caseId,
      action: 'CASE_READ',
      purpose: 'FAMILY_MANAGEMENT',
      resource: { type: 'CASE', familyId, caseId },
    });
  } catch (error) {
    if (isKnownAuthorizationDenial(error)) throw unavailable();
    throw error;
  }
}

async function currentSlot(tx: pg.PoolClient, scope: A2001FirstAnswerScope, history: boolean) {
  try {
    const { link, node, effectiveUntil } = await lockCurrentA2001Slot(tx, scope);
    const { caregiverPersonId: _, familyId: __, ...slot } = link;
    return { scope: { ...slot, purpose, scenePackageVersion: node.scene_package_version }, effectiveUntil };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'A2001_FIRST_ANSWER_UNAVAILABLE' || code === 'CASE_NOT_FOUND') {
      if (history) return null;
      throw stale();
    }
    throw error;
  }
}

async function view(tx: pg.PoolClient, scope: A2001FirstAnswerScope, id?: string) {
  const current = await currentSlot(tx, scope, !!id);
  const {
    rows: [record],
  } = await tx.query(`SELECT * FROM app.read_mp_decision($1,$2,$3,$4,$5,$6)`, [
    scope.caseId,
    id,
    current?.scope.nodeId,
    current?.scope.visitId,
    current?.scope.questionVersion,
    current?.scope.scenePackageVersion,
  ]);
  if (id && !record) throw unavailable();
  const {
    rows: [basis],
  } = await tx.query(
    `SELECT id,notice_version AS "noticeVersion",notice_hash AS "noticeHash",
    policy_version AS "policyVersion",notice_text AS "noticeText",purpose_text AS "purposeText",category,
    processor,destination,withdrawal_path AS "withdrawalPath",withdrawal_effect AS "withdrawalEffect",
    valid_from AS "validFrom",valid_until AS "validUntil",retired_at IS NULL AND valid_from<=clock_timestamp()
      AND valid_until>clock_timestamp() AND ($6::timestamptz IS NULL OR $6>clock_timestamp()) AS active
    FROM a2001_model_basis WHERE case_id=$1 AND (($2::uuid IS NOT NULL AND id=$2)
      OR ($2 IS NULL AND node_id=$3 AND visit_id=$4 AND question_version=$5 AND retired_at IS NULL))
    FOR SHARE NOWAIT`,
    [
      scope.caseId,
      id ? record.model_basis_id : null,
      current?.scope.nodeId,
      current?.scope.visitId,
      current?.scope.questionVersion,
      current?.effectiveUntil,
    ],
  );
  const original = record
    ? {
        purpose,
        caseId: scope.caseId,
        caseVersion: record.caseVersion,
        nodeId: record.nodeId,
        visitId: record.visitId,
        questionVersion: record.questionVersion,
        scenePackageVersion: record.scenePackageVersion,
      }
    : null;
  const canRevoke = record?.decision === 'GRANTED' && record.successor === null;
  const { id: basisId, active: wasActive, ...notice } = basis ?? {};
  const active =
    !!wasActive &&
    (
      await tx.query('SELECT clock_timestamp()<least($1::timestamptz,$2::timestamptz) AS valid', [
        basis.validUntil,
        current?.effectiveUntil,
      ])
    ).rows[0].valid;
  return ModelConsentView.parse({
    scope: id ? original : current?.scope,
    ...scope.actor,
    familyId: scope.familyId,
    record: record
      ? {
          ...original,
          decisionId: record.decisionId,
          decision: record.decision,
          version: record.version,
          decidedAt: record.decidedAt.toISOString(),
          noticeVersion: record.noticeVersion,
          noticeHash: record.noticeHash,
          policyVersion: record.policyVersion,
        }
      : null,
    notice:
      basis && (id || active)
        ? { ...notice, validFrom: basis.validFrom.toISOString(), validUntil: basis.validUntil.toISOString() }
        : null,
    canChoose: !id && !!active,
    canRevoke,
    revoked: record?.successor === 'REVOKED' || record?.decision === 'REVOKED',
    effective:
      canRevoke &&
      !!active &&
      basisId === record.model_basis_id &&
      !!current &&
      hashPayload(original) === hashPayload(current.scope),
  });
}

async function decide(
  tx: pg.PoolClient,
  scope: A2001FirstAnswerScope,
  input: Exclude<Input, { kind: 'read' }>,
) {
  const command = {
    ...input.body,
    key: input.key,
    hash: hashPayload({ ...input, ...scope.actor, familyId: scope.familyId }),
    ...(input.kind === 'withdraw' ? { decision: 'REVOKED', expectedDecisionId: input.id } : {}),
  };
  async function append(stage: 'REPLAY' | 'WRITE') {
    const {
      rows: [result],
    } = await tx.query('SELECT app.append_a2001_decision($1) AS receipt', [{ ...command, stage }]);
    if (result.receipt === 'NOT_FOUND') throw unavailable();
    if (result.receipt === 'STALE') throw stale();
    if (result.receipt === 'MISMATCH') {
      const conflict = toHttpError('IDEMPOTENCY_PAYLOAD_MISMATCH');
      throw Object.assign(new Error(conflict.message), conflict);
    }
    return result.receipt === null ? null : ModelConsentReceipt.parse(result.receipt);
  }
  const replay = await append('REPLAY');
  if (replay) return replay;
  if (input.kind !== 'choose') throw stale();
  const slot = await currentSlot(tx, scope, false);
  if (!slot || Object.entries(slot.scope).some(([k, v]) => input.body[k as keyof typeof slot.scope] !== v))
    throw stale();
  const result = await append('WRITE');
  if (!result) throw stale();
  if (slot.effectiveUntil) {
    const check = await tx.query('SELECT clock_timestamp()<$1 AS valid', [slot.effectiveUntil]);
    if (!check.rows[0].valid) throw stale();
  }
  return result;
}

export async function modelConsent(
  pool: pg.Pool | undefined,
  actor: Actor,
  authorization: string | undefined,
  input: Input,
) {
  if (!pool) throw unavailable();
  // Authentication hook verified this exact Bearer. Recheck its epoch after locks.
  const encoded = authorization?.slice(7).split('.')[0];
  const session = encoded && parseTokenPayload(JSON.parse(Buffer.from(encoded, 'base64url').toString()));
  if (!session || session.accountId !== actor.accountId) throw toHttpError('UNAUTHENTICATED');
  const { caseId } = input.body;
  const { accountId, personId } = actor;
  for (let attempt = 0; ; attempt++) {
    try {
      return await withTransactionClient(pool, async (tx) => {
        await tx.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        await tx.query('SET LOCAL ROLE xsy_mp_consent');
        await tx.query("SELECT app.set_identity_context($1,'FAMILY_MANAGEMENT')", [accountId]);
        await assertIdentityContextMatches(tx, { ...actor, purpose: 'FAMILY_MANAGEMENT' });
        if (input.kind !== 'read')
          await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
            accountId + (input.kind === 'choose' ? 'A2001_MODEL_DECIDE' : 'A2001_MODEL_REVOKE') + input.key,
          ]);
        const familyId = await requireCurrentFamily(tx, personId);
        await setFamilyContext(tx, familyId, personId, 'FAMILY_MANAGEMENT');
        await authorize(tx, actor, caseId, familyId);
        if (!(await lockFamilyForPrimaryDecision(tx, familyId))) throw unavailable();
        const caseRow = await getCaseForUpdate(tx, caseId);
        if (!caseRow) throw unavailable();
        const account = await getAccountById(tx, accountId, 'FOR SHARE');
        if (
          !account ||
          !hasAuthenticatedSessionAuthority(
            { status: account.status, sessionEpoch: account.session_epoch },
            session.epoch,
          ) ||
          Date.now() / 1000 >= session.exp
        )
          throw toHttpError('UNAUTHENTICATED');
        const {
          rows: [status],
        } = await tx.query('SELECT app.mp_actor($1) AS allowed', [caseId]);
        if (!status.allowed || (await requireCurrentFamily(tx, personId)) !== familyId) throw unavailable();
        await authorize(tx, actor, caseId, familyId);
        const scope = { actor, caseId, familyId, caseRow };
        let result;
        if (input.kind !== 'read') {
          result = await decide(tx, scope, input);
        } else if ('view' in input.body) {
          const items = await readOwnA2001ModelDecisions(tx, { ...actor, familyId, caseId });
          result = OwnModelDecisions.parse({ items });
        } else {
          result = await view(tx, scope, input.body.decisionId);
        }
        if (Date.now() / 1000 >= session.exp) throw toHttpError('UNAUTHENTICATED');
        return result;
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'CURRENT_FAMILY_NOT_FOUND') throw unavailable();
      if (!['55P03', '40001', '40P01'].includes(code ?? '')) throw error;
      if (attempt >= 2) throw stale();
    }
  }
}

// MP5 only. No DTO, SQL digest or object reconstructed from JSON represents a permit.
type CheckInput = {
  prompt: CurrentA2001FirstAnswerPrompt;
  keyDigest: string;
  requestHash: string;
  source: 'UNKNOWN' | 'MIXED' | 'CONTROLLED_SELF';
  sourceDigest: string | null;
  processor: string | null;
  destination: string | null;
};
const marker = Symbol('locked model purpose');
type Reference = { readonly [marker]: true };
const checks = new WeakMap<Reference, { tx: pg.PoolClient; input: CheckInput; evidence: string }>();

async function checkPurpose(tx: pg.PoolClient, input: CheckInput) {
  const slot = await readLockedA2001Prompt(tx, input.prompt);
  if (
    !slot ||
    input.source !== 'CONTROLLED_SELF' ||
    !input.processor ||
    !input.destination ||
    !input.sourceDigest ||
    ![input.keyDigest, input.requestHash, input.sourceDigest].every((x) => /^[a-f0-9]{64}$/.test(x))
  )
    return null;
  const {
    rows: [decision],
  } = await tx.query(
    `SELECT id,version,basis_id,policy_version,
    least(deadline,$10::timestamptz) AS cutoff FROM app.lock_a2001_choice($1,$2,$3,$4,$5,$6,$7,$8,$9)
    WHERE app_account_id()=$11 AND app_person_id()=$12 AND app_family_id()=$13
      AND current_setting('transaction_isolation')='read committed'`,
    [
      slot.caseId,
      slot.nodeId,
      slot.visitId,
      slot.caseVersion,
      input.processor,
      input.destination,
      input.sourceDigest,
      input.requestHash,
      input.keyDigest,
      new Date(slot.deadline),
      slot.accountId,
      slot.caregiverPersonId,
      slot.familyId,
    ],
  );
  if (!decision) return null;
  const { prompt: _, ...command } = input;
  const facts = {
    slot,
    command,
    decisionId: decision.id,
    version: decision.version,
    basisId: decision.basis_id,
    policyVersion: decision.policy_version,
    cutoff: decision.cutoff.toISOString(),
  };
  const evidence = hashPayload(facts);
  const clock = await tx.query('SELECT clock_timestamp()<$1::timestamptz AS active', [decision.cutoff]);
  return clock.rows[0].active ? { facts, evidence } : null;
}

export async function lockA2001ModelPurpose(tx: pg.PoolClient, scope: CheckInput): Promise<Reference | null> {
  const input = Object.freeze({ ...scope });
  const current = await checkPurpose(tx, input);
  if (!current) return null;
  const ref = Object.freeze({ [marker]: true as const });
  checks.set(ref, { tx, input, ...current });
  return ref;
}

export async function recheckA2001ModelPurpose(tx: pg.PoolClient, reference: Reference): Promise<boolean> {
  const held = checks.get(reference);
  if (!held || held.tx !== tx) return false;
  return (await checkPurpose(tx, held.input))?.evidence === held.evidence;
}
