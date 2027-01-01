/**
 * Common Core Goal transport.
 *
 * Exactly one public mutation endpoint. The strict operation discriminator is
 * the only SAVE/CONFIRM branch selector.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import {
  ErrorSchema,
  InternalError,
  UnauthenticatedError,
} from '@xiaoshuyin/contracts';
import { withIdentityTransaction } from '../db/tx.js';
import { requireCurrentFamily } from '../family-context.js';
import { readIdempotencyKey } from '../idempotency.js';
import { toHttpError } from '../plugins/error-handler.js';
import { confirmGoal, getCurrentGoalView, saveGoal } from '../services/goals.js';

const MAX_INT = 2147483647;
const UUID = z.string().uuid();
const POSITIVE_INT = z.number().int().min(1).max(MAX_INT);

const EvidenceRef = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('DIALOGUE_MESSAGE'), id: UUID }),
  z.strictObject({ type: z.literal('ASSERTION'), id: UUID }),
  z.strictObject({ type: z.literal('OBSERVATION'), id: UUID }),
]);

const GoalDependencyRef = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('EVIDENCE'), evidence: EvidenceRef }),
  z.strictObject({
    type: z.literal('CONSENT'),
    id: UUID,
    version: z.number().int().min(1).max(MAX_INT).optional(),
  }),
  z.strictObject({
    type: z.literal('PACKAGE'),
    key: z.string().min(1).max(200),
    version: z.string().min(1).max(50),
  }),
]);

const ParticipantResponsibility = z.strictObject({
  personId: UUID,
  responsibility: z.string().min(1).max(2000),
  evidenceRefs: z.array(EvidenceRef).min(1),
});

const partialGoalText=z.string().max(2000).optional();
const protection = z.discriminatedUnion('kind', [
  z.strictObject({kind:z.literal('CONDITION'),index:z.number().int().min(0).max(MAX_INT)}),
  z.strictObject({kind:z.literal('PROVIDED'),index:z.number().int().min(0).max(MAX_INT).optional(),condition:partialGoalText,caregiverAction:partialGoalText,observation:partialGoalText}),
  z.strictObject({kind:z.literal('NOT_APPLICABLE'),reason:partialGoalText}),
  z.strictObject({kind:z.literal('NONE')}),
  z.strictObject({kind:z.literal('UNKNOWN')}),
]);
const GoalExplicitClarificationV2 = z.strictObject({
  statementVersion:z.literal('PERSONAL_GOAL_V2').optional(),
  intent:z.enum(['OBSERVABLE_CHANGE','OBEDIENCE_ONLY','DURATION_ONLY','UNSURE']).optional(),
  observableChange:partialGoalText,
  originalExpectation:z.string().max(4000).optional(),
  reduction:z.enum(['YES','NO','UNSURE']).optional(),
  protections:z.strictObject({sleep:protection.optional(),necessaryLearningOrContact:protection.optional(),familyConflict:protection.optional()}).optional(),
});

const ObservationSpan=z.strictObject({start:z.number().int().min(0).max(8000),end:z.number().int().min(1).max(8000)});
const provenanceValue=z.discriminatedUnion('kind',[z.strictObject({kind:z.literal('PRIOR_OWN_SOURCE'),span:ObservationSpan}),z.strictObject({kind:z.literal('THIS_SAVE')})]);
const observationValue=z.union([z.number().int().min(0).max(MAX_INT),z.boolean()]);
const GoalExplicitClarificationV3=z.strictObject({
  statementVersion:z.literal('PERSONAL_GOAL_V3'),adoption:z.enum(['DRAFT','ADOPTED']),
  intent:z.enum(['OBSERVABLE_CHANGE','OBEDIENCE_ONLY','DURATION_ONLY','UNSURE']).optional(),
  originalExpectation:z.string().max(4000).optional(),observableChange:partialGoalText,reduction:z.enum(['YES','NO','UNSURE']).optional(),
  protections:z.strictObject({sleep:protection.optional(),necessaryLearningOrContact:protection.optional(),familyConflict:protection.optional()}).optional(),
  realityChange:z.strictObject({
    definition:z.strictObject({who:z.enum(['SELF','ASSESSMENT_TARGET','SELF_AND_TARGET']).optional(),context:partialGoalText,event:partialGoalText,recognizer:partialGoalText}).optional(),
    measurement:z.strictObject({kind:z.enum(['EVENT_COUNT','OCCURRENCE','TIME_OF_DAY','DURATION']).optional(),episodeStart:partialGoalText,episodeEnd:partialGoalText,countUnit:z.enum(['TIMES','DAYS','ITEMS']).optional(),clockOriginMinute:z.number().int().min(0).max(1439).optional(),unit:z.enum(['SECOND','MINUTE']).optional()}).optional(),
    baseline:z.strictObject({ref:EvidenceRef.optional(),recordedAt:z.iso.datetime({precision:3}).optional(),reportWindow:partialGoalText,reportClause:ObservationSpan.optional(),windowSpan:ObservationSpan.optional(),contextSpan:ObservationSpan.optional(),eventSpan:ObservationSpan.optional(),valueSpan:ObservationSpan.optional(),value:observationValue.optional()}).optional(),
    comparison:z.strictObject({direction:z.enum(['DECREASE','INCREASE','EARLIER','LATER','BECOME_PRESENT','BECOME_ABSENT','TARGET']).optional(),threshold:observationValue.optional()}).optional(),
    provenance:z.strictObject({context:provenanceValue.optional(),event:provenanceValue.optional(),recognizer:provenanceValue.optional(),observationMethod:provenanceValue.optional(),observationWindow:provenanceValue.optional(),reviewPoint:provenanceValue.optional(),originalExpectation:provenanceValue.optional(),reportWindow:provenanceValue.optional(),parentAction:provenanceValue.optional()}).optional(),
  }).optional(),
});
export const GoalExplicitClarification=z.union([GoalExplicitClarificationV2,GoalExplicitClarificationV3]);
const CurrentObservationSelection=z.strictObject({action:z.enum(['ADOPT_PENDING','CARRY_PENDING','CARRY_ADOPTED','DISCARD_PENDING']),goalId:UUID,goalVersion:POSITIVE_INT,expectedSelectionToken:UUID});

export const SaveGoalRequest = z.strictObject({
  operation: z.literal('SAVE'),
  currentObservationSelection:CurrentObservationSelection.optional(),
  problemFormulationId: UUID,
  problemFormulationVersion: z.number().int().min(1).max(MAX_INT),
  baselineRefs: z.array(EvidenceRef).min(1),
  clarification: GoalExplicitClarification.optional(),
  targetDescription: z.string().min(1).max(4000),
  observationMethod: z.string().max(4000),
  observationWindow: z.string().max(2000),
  protectiveConditions: z.array(z.string().min(1).max(2000)).min(0),
  parentActions: z.array(z.string().min(1).max(2000)),
  reviewPoint: z.string().max(2000),
  dependencyRefs: z.array(GoalDependencyRef).min(1),
  participantResponsibilities: z.array(ParticipantResponsibility),
});

export const ConfirmGoalRequest = z.strictObject({
  operation: z.literal('CONFIRM'),
  goalId: UUID,
  goalVersion: z.number().int().min(1).max(MAX_INT),
});

export const GoalMutationRequest = z.discriminatedUnion('operation', [
  SaveGoalRequest,
  ConfirmGoalRequest,
]);

const GoalSaveResponse = z.strictObject({
  operation: z.literal('SAVE'),
  goalId: UUID,
  goalVersion: z.number().int().min(1).max(MAX_INT),
  caseVersion: z.number().int().min(1).max(MAX_INT),
  phase: z.literal('GOALS'),
  confirmationState: z.literal('UNCONFIRMED'),
});

const GoalConfirmResponse = z.strictObject({
  operation: z.literal('CONFIRM'),
  goalId: UUID,
  goalVersion: z.number().int().min(1).max(MAX_INT),
  caseVersion: z.number().int().min(1).max(MAX_INT),
  phase: z.literal('PLANNING'),
  confirmationState: z.literal('CONFIRMED'),
  confirmedBy: UUID,
  confirmedAt: z.iso.datetime(),
});

const CurrentFormulationReadSummary = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('AVAILABLE'),
    formulationId: UUID,
    formulationVersion: POSITIVE_INT,
    status: z.enum(['DRAFT', 'PRESENTED', 'CONFIRMED', 'DISPUTED', 'SUPERSEDED']),
    reviewState: z.enum(['CURRENT', 'NEEDS_REVIEW']),
  }),
  z.strictObject({ state: z.literal('UNAVAILABLE') }),
]);

const BoundFormulationReadSummary = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('AVAILABLE'),
    formulationId: UUID,
    formulationVersion: POSITIVE_INT,
  }),
  z.strictObject({ state: z.literal('UNAVAILABLE') }),
]);

const ReadEvidenceRef = z.discriminatedUnion('type', [
  z.strictObject({ type: z.enum(['DIALOGUE_MESSAGE']), id: UUID }),
  z.strictObject({ type: z.enum(['ASSERTION']), id: UUID }),
  z.strictObject({ type: z.enum(['OBSERVATION']), id: UUID }),
]);

const ReadGoalDependencyRef = z.discriminatedUnion('type', [
  z.strictObject({ type: z.enum(['EVIDENCE']), evidence: ReadEvidenceRef }),
  z.strictObject({
    type: z.enum(['CONSENT']),
    id: UUID,
    version: POSITIVE_INT.optional(),
  }),
  z.strictObject({
    type: z.enum(['PACKAGE']),
    key: z.string().min(1).max(200),
    version: z.string().min(1).max(50),
  }),
]);

const ReadParticipantResponsibility = z.strictObject({
  personId: UUID,
  responsibility: z.string().min(1).max(2000),
  evidenceRefs: z.array(ReadEvidenceRef).min(1),
});

const GoalReadContent = z.strictObject({
  clarification: GoalExplicitClarification.optional(),
  targetDescription: z.string().min(1).max(4000),
  observationMethod: z.string().max(4000),
  observationWindow: z.string().max(2000),
  protectiveConditions: z.array(z.string().min(1).max(2000)).min(0),
  parentActions: z.array(z.string().min(1).max(2000)),
  reviewPoint: z.string().max(2000),
  baselineRefs: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('AVAILABLE'), value: z.array(ReadEvidenceRef).min(1) }),
    z.strictObject({ state: z.literal('MASKED') }),
  ]),
  dependencyRefs: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('AVAILABLE'), value: z.array(ReadGoalDependencyRef).min(1) }),
    z.strictObject({ state: z.literal('MASKED') }),
  ]),
  participantResponsibilities: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('AVAILABLE'), value: z.array(ReadParticipantResponsibility) }),
    z.strictObject({ state: z.literal('MASKED') }),
  ]),
});

const GoalConfirmationReadSummary = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('AVAILABLE'),
    confirmedBy: UUID,
    confirmedAt: z.iso.datetime(),
  }),
  z.strictObject({ state: z.literal('UNAVAILABLE') }),
]);

const GoalReadSummary = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('ABSENT') }),
  z.strictObject({ state: z.literal('MASKED') }),
  z.strictObject({
    state: z.literal('PRESENT'),
    goalId: UUID,
    goalVersion: POSITIVE_INT,
    lifecycleStatus: z.literal('ACTIVE'),
    confirmationState: z.enum(['UNCONFIRMED', 'CONFIRMED']),
    reviewState: z.enum(['CURRENT', 'NEEDS_REVIEW']),
    boundFormulation: BoundFormulationReadSummary,
    content: z.discriminatedUnion('state', [
      z.strictObject({ state: z.literal('AVAILABLE'), value: GoalReadContent }),
      z.strictObject({ state: z.literal('MASKED') }),
    ]),
    confirmation: GoalConfirmationReadSummary,
  }),
]);

const GoalSaveReadDecision = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('ALLOWED'),
    basis: z.strictObject({
      caseVersion: POSITIVE_INT,
      formulationId: UUID,
      formulationVersion: POSITIVE_INT,
    }),
  }),
  z.strictObject({ decision: z.literal('BLOCKED') }),
  z.strictObject({ decision: z.literal('UNKNOWN') }),
]);

const GoalConfirmReadDecision = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('ALLOWED'),
    basis: z.strictObject({
      caseVersion: POSITIVE_INT,
      goalId: UUID,
      goalVersion: POSITIVE_INT,
    }),
  }),
  z.strictObject({ decision: z.literal('BLOCKED') }),
  z.strictObject({ decision: z.literal('UNKNOWN') }),
]);

const OwnGoalSource = z.discriminatedUnion('state',[
  z.strictObject({state:z.literal('UNAVAILABLE')}),
  z.strictObject({state:z.literal('AVAILABLE'),caseId:UUID,caseVersion:POSITIVE_INT,goalId:UUID,goalVersion:POSITIVE_INT,
    formulationId:UUID,formulationVersion:POSITIVE_INT,messageId:UUID,recordedAt:z.string().datetime(),content:z.string()})
]);
const baselineVersion = z.string().regex(/^[1-9]\d{0,9}$/).refine(s => Number(s)<=MAX_INT);
const CurrentGoalQuery = z.union([z.strictObject({}),z.strictObject({baselineForGoalId:UUID,baselineForGoalVersion:baselineVersion}),
  z.strictObject({observationForGoalId:UUID,observationForGoalVersion:baselineVersion,observationKind:z.enum(['PENDING','ADOPTED'])})]);
const OwnCurrentObservation=z.discriminatedUnion('state',[
  z.strictObject({state:z.literal('UNAVAILABLE')}),
  z.strictObject({state:z.literal('AVAILABLE'),kind:z.enum(['PENDING','ADOPTED']),caseId:UUID,caseVersion:POSITIVE_INT,
    goalId:UUID,goalVersion:POSITIVE_INT,formulationId:UUID,formulationVersion:POSITIVE_INT,messageId:UUID,recordedAt:z.iso.datetime(),content:z.string(),
    proof:z.discriminatedUnion('kind',[z.strictObject({kind:z.literal('DIRECT'),selectionToken:UUID}),
      z.strictObject({kind:z.literal('RESPONSIBILITY_SUCCESSOR'),adoptedGoalVersion:POSITIVE_INT})])}),
]);
export const CurrentGoalResponse = z.strictObject({
  caseId: UUID,
  caseVersion: POSITIVE_INT,
  ownOriginalBaseline: OwnGoalSource.optional(),
  ownCurrentObservation:OwnCurrentObservation.optional(),
  currentFormulation: CurrentFormulationReadSummary,
  goal: GoalReadSummary,
  save: GoalSaveReadDecision,
  confirm: GoalConfirmReadDecision,
});

const CaseIdParams = z.object({ id: UUID });
const BEARER_SECURITY = [{ bearerAuth: [] }];
const CASE_TAG = ['case'];

function httpError(
  code: string,
  message?: string
): Error & { statusCode: number; code: string } {
  const base = toHttpError(code, message);
  return Object.assign(new Error(base.message), {
    statusCode: base.statusCode,
    code: base.code,
  });
}

function readIfMatch(req: { headers: Record<string, unknown> }): number {
  const raw = req.headers['if-match'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') {
    throw httpError('VALIDATION_ERROR', 'If-Match header is required');
  }
  const match = /^"case-v([1-9][0-9]{0,9})"$/.exec(value);
  if (!match) {
    throw httpError('VALIDATION_ERROR', 'If-Match header is malformed');
  }
  const parsed = Number(match[1]);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_INT) {
    throw httpError('VALIDATION_ERROR', 'If-Match version is out of range');
  }
  return parsed;
}

async function resolveFamily(
  pool: pg.Pool,
  accountId: string,
  personId: string
): Promise<string> {
  return withIdentityTransaction(
    pool,
    { accountId, purpose: 'FAMILY_MANAGEMENT' },
    (tx) => requireCurrentFamily(tx, personId)
  );
}

function send(
  reply: FastifyReply,
  result: { status: number; body: unknown; etag: string | null }
) {
  if (result.etag !== null) reply.header('ETag', result.etag);
  return reply.status(result.status).send(result.body);
}

export function registerGoalRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  sessionSecret: string
): void {
  app.get(
    '/api/v1/cases/:id/goals/current',
    {
      exposeHeadRoute: false,
      onRequest: app.authenticate,
      schema: {
        operationId: 'getCurrentGoal',
        querystring:CurrentGoalQuery,
        summary: 'Read the current Common Core Goal and SAVE/CONFIRM readiness',
        tags: CASE_TAG,
        security: BEARER_SECURITY,
        params: CaseIdParams,
        response: {
          200: CurrentGoalResponse,
          401: UnauthenticatedError,
          404: ErrorSchema,
          409: ErrorSchema,
          422: ErrorSchema,
          500: InternalError,
        },
      },
    },
    async (req, reply) => {
      const caseId = (req.params as { id: string }).id.toLowerCase();
      const query=CurrentGoalQuery.parse(req.query);
      const body = await getCurrentGoalView({
        ...('baselineForGoalId' in query ? {ownOriginalFor:{goalId:query.baselineForGoalId.toLowerCase(),goalVersion:Number(query.baselineForGoalVersion)}}:{}),
        ...('observationForGoalId' in query?{ownObservationFor:{goalId:query.observationForGoalId.toLowerCase(),goalVersion:Number(query.observationForGoalVersion),kind:query.observationKind}}:{}),
        pool,
        actor: req.actor,
        authorizationHeader: req.headers.authorization,
        sessionSecret,
        caseId,
      });
      reply.header('Cache-Control', 'no-store');
      return reply.status(200).send(body);
    }
  );
  app.post(
    '/api/v1/cases/:id/goals',
    {
      onRequest: app.authenticate,
      schema: {
        operationId: 'mutateGoal',
        summary: 'Save or confirm the Common Core Goal',
        tags: CASE_TAG,
        security: BEARER_SECURITY,
        params: CaseIdParams,
        body: GoalMutationRequest,
        response: {
          200: GoalConfirmResponse,
          201: GoalSaveResponse,
          401: UnauthenticatedError,
          404: ErrorSchema,
          409: ErrorSchema,
          422: ErrorSchema,
          500: InternalError,
        },
      },
    },
    async (req, reply) => {
      const actor = req.actor;
      if (!actor?.accountId || !actor.personId) {
        throw httpError('UNAUTHENTICATED');
      }

      const caseId = (req.params as { id: string }).id.toLowerCase();
      const expectedCaseVersion = readIfMatch(req);
      const idempotencyKey = readIdempotencyKey(req);
      const familyId = await resolveFamily(
        pool,
        actor.accountId,
        actor.personId
      );
      const body = req.body as z.infer<typeof GoalMutationRequest>;

      if (body.operation === 'SAVE') {
        return send(
          reply,
          await saveGoal(pool, {
            actor: {
              accountId: actor.accountId,
              personId: actor.personId,
            },
            familyId,
            caseId,
            expectedCaseVersion,
            idempotencyKey,
            markedSourceSession: {authorization:req.headers.authorization,secret:sessionSecret},
            ...(body.currentObservationSelection?{currentObservationSelection:body.currentObservationSelection}:{}),
            contract: {
              problemFormulationId: body.problemFormulationId,
              problemFormulationVersion: body.problemFormulationVersion,
              baselineRefs: body.baselineRefs,
              ...(body.clarification ? {clarification: body.clarification} : {}),
              targetDescription: body.targetDescription,
              observationMethod: body.observationMethod,
              observationWindow: body.observationWindow,
              protectiveConditions: body.protectiveConditions,
              parentActions: body.parentActions,
              reviewPoint: body.reviewPoint,
              dependencyRefs: body.dependencyRefs.map((ref) => {
                if (ref.type !== 'CONSENT') return ref;
                return ref.version === undefined
                  ? { type: 'CONSENT' as const, id: ref.id }
                  : {
                      type: 'CONSENT' as const,
                      id: ref.id,
                      version: ref.version,
                    };
              }),
              participantResponsibilities:
                body.participantResponsibilities,
            },
          })
        );
      }

      return send(
        reply,
        await confirmGoal(pool, {
          actor: {
            accountId: actor.accountId,
            personId: actor.personId,
          },
          familyId,
          caseId,
          expectedCaseVersion,
          idempotencyKey,
          markedSourceSession:{authorization:req.headers.authorization,secret:sessionSecret},
          goalId: body.goalId,
          goalVersion: body.goalVersion,
        })
      );
    }
  );
}
