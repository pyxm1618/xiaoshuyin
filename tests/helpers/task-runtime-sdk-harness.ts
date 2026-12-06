/**
 * Shared harness for the A2 bounded SDK execution verification.
 *
 * Uses the real application bootstrap for family/case/message creation, the
 * real PostgreSQL run store through the app role, and the real AI SDK mock
 * transport (`ai/test`) strictly as a controlled non-personal test double.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
// Resolve through the API package's own dependency link so the test transport is
// the exact module instance the production executor loads, without adding a
// root-level dependency or hardcoding an isolated-linker hash.
import { MockLanguageModelV4 } from '../../apps/server/api/node_modules/ai/dist/test/index.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import type { AiTaskRequest } from '../../apps/server/api/src/ai/task-runtime/contracts.js';
import type {
  ModelRoute,
  OperationalBudget,
} from '../../apps/server/api/src/ai/task-model-registry/index.js';
import { commandHeaders, createFamily, loginWithLabel, type LoginResult } from '../setup/api.js';
import { createAdminPool } from '../setup/db.js';

export type RunScope = Readonly<{
  runId: string;
  messageId: string;
  caseId: string;
  familyId: string;
  accountId: string;
  personId: string;
  purpose: 'FAMILY_MANAGEMENT';
}>;

export type SeededRun = Readonly<{ run: RunScope; acceptedAtMs: number }>;

export const authorityBinding = {
  inputRevision: 1,
  contextRevision: 'context-v1',
  taskOwnerVersion: 'task-v1',
  authorizationVersion: 'auth-v1',
  policyVersion: 'policy-v1',
  scenePackageVersion: 'scene-v1',
  promptVersion: 'prompt-v1',
  modelRouteVersion: 'route-v1',
  consentVersion: 'consent-v1',
  safetyVersion: 'safety-v1',
  complianceVersion: 'compliance-v1',
  provider: 'synthetic',
  modelId: 'synthetic-model',
  modelRevision: 'r1',
  sources: [{ id: 'source-1', version: 'v1' }],
} as const;

const SESSION_EXPIRES_AT = new Date(Date.now() + 3_600_000).toISOString();

export function makeRequest(run: RunScope, overrides: Partial<AiTaskRequest> = {}): AiTaskRequest {
  return {
    runId: run.runId,
    messageId: run.messageId,
    actorAccountId: run.accountId,
    actorPersonId: run.personId,
    familyId: run.familyId,
    caseId: run.caseId,
    purpose: run.purpose,
    taskName: 'extract_evidence',
    taskRole: 'bounded_decision',
    sessionEpoch: 0,
    sessionExpiresAt: SESSION_EXPIRES_AT,
    caseVersion: 1,
    ...authorityBinding,
    ...overrides,
  };
}

export function makeRoute(overrides: Partial<ModelRoute> = {}): ModelRoute {
  return {
    taskRole: 'bounded_decision',
    provider: 'synthetic',
    modelId: 'synthetic-model',
    modelVersionOrRevision: 'r1',
    region: 'test',
    structuredOutput: true,
    streaming: false,
    toolCalling: false,
    timeoutMs: 1_000,
    maxTokens: 100,
    priceVersion: 'price-v1',
    evalVersion: 'eval-v1',
    routeVersion: 'route-v1',
    fallbackPolicy: 'NONE',
    contextBudget: {
      max_context_tokens: 500,
      reserved_output_tokens: 50,
      memory_budget: 0,
      rag_budget: 0,
      recent_conversation_budget: 0,
    },
    operationalBudget: {
      max_foreground_calls: 2,
      max_retries: 1,
      per_call_timeout_ms: 200,
      chain_deadline_ms: 500,
      max_input_tokens: 500,
      max_output_tokens: 100,
      estimated_cost_limit: { amount: 1, currency: 'CNY', unit: 'MICRO' },
    },
    evidenceRefs: [],
    alternateRouteVersions: [],
    ...overrides,
  };
}

export function makeChain(overrides: Partial<OperationalBudget> = {}): OperationalBudget {
  return { ...makeRoute().operationalBudget, ...overrides };
}

export const candidateVocabulary = {
  actions: ['continue_assessment'],
  riskLevels: ['normal'],
  signals: [],
  evidence: [],
  responseModes: ['ask_one_question'],
} as const;

export const requiredSourceRefs = [{ id: 'source-1', version: 'v1' }] as const;

export function validCandidateText(sourceRefs: { id: string; version: string }[] = [
  { id: 'source-1', version: 'v1' },
]): string {
  return JSON.stringify({
    candidate: {
      candidate_action: 'continue_assessment',
      risk: { level: 'normal', signals: [] },
      missing_evidence: [],
      proposed_assertions: [],
      response_policy: { mode: 'ask_one_question', streaming_allowed: true },
    },
    sourceRefs,
  });
}

export function textResult(
  text: string,
  usage: { input: number; output: number } = { input: 12, output: 5 },
  finish: 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'interrupted' | 'other' = 'stop',
) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: finish, raw: finish },
    usage: {
      inputTokens: { total: usage.input, noCache: usage.input, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: usage.output, text: usage.output, reasoning: 0 },
    },
    warnings: [],
  };
}

export function toolCallResult(
  usage: { input: number; output: number } = { input: 12, output: 5 },
) {
  return {
    content: [{ type: 'tool-call' as const, toolCallId: 'call-1', toolName: 'unsafe_tool', input: '{}' }],
    finishReason: { unified: 'tool-calls' as const, raw: 'tool-calls' },
    usage: {
      inputTokens: { total: usage.input, noCache: usage.input, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: usage.output, text: usage.output, reasoning: 0 },
    },
    warnings: [],
  };
}

export function makeModel(doGenerate: MockLanguageModelV4['doGenerate']): MockLanguageModelV4 {
  return new MockLanguageModelV4({ provider: 'synthetic', modelId: 'synthetic-model', doGenerate });
}

export async function buildHarness(tag: string) {
  const app = await buildApp();
  const admin = createAdminPool();
  const runtime = new Pool({ connectionString: process.env['DATABASE_URL'], max: 3 });
  const owner: LoginResult = await loginWithLabel(app, tag);
  const family = await createFamily(app, owner.token, tag);
  if (family.statusCode !== 201) throw new Error(`family create failed: ${family.statusCode}`);
  const familyId = family.json().id as string;
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/cases',
    headers: commandHeaders(owner.token, `${tag}-case`),
    payload: {},
  });
  if (created.statusCode !== 201) throw new Error(`case create failed: ${created.statusCode}`);
  const caseId = created.json().id as string;

  let sourceCounter = 0;

  async function seedRun(options: {
    deadlineMs?: number;
    costLimit?: number;
    inputLimit?: number;
    outputLimit?: number;
  } = {}): Promise<SeededRun> {
    const {
      deadlineMs = 60_000,
      costLimit = 0.5,
      inputLimit = 40,
      outputLimit = 20,
    } = options;
    const message = await app.inject({
      method: 'POST',
      url: `/api/v1/cases/${caseId}/messages`,
      headers: commandHeaders(owner.token, `${tag}-source-${sourceCounter += 1}`),
      payload: { content: 'Synthetic non-personal runtime source.' },
    });
    if (message.statusCode !== 201) throw new Error(`message create failed: ${message.statusCode}`);
    const messageId = message.json().id as string;
    const runId = randomUUID();
    const acceptedAtMs = Date.now();
    await admin.query(
      `INSERT INTO public.ai_runs (
        id, message_id, family_id, case_id, actor_account_id, actor_person_id, case_version,
        purpose, status, completed_at, task_name, task_role, task_binding, accepted_at,
        deadline_at, claim_generation, max_attempts, attempt_count, input_token_limit, output_token_limit,
        estimated_cost_limit, cost_currency, cost_unit, reserved_input_tokens, reserved_output_tokens, reserved_estimated_cost
      )
      SELECT $1, $2, $3, id, $4, $5, version, 'FAMILY_MANAGEMENT', 'PROCESSING', NULL,
        'extract_evidence', 'bounded_decision', $6, clock_timestamp(), clock_timestamp() + $8::integer * interval '1 millisecond',
        0, 2, 0, $10, $11, $9, 'CNY', 'MICRO', 0, 0, 0
      FROM public.cases WHERE id = $7`,
      [runId, messageId, familyId, owner.accountId, owner.personId, authorityBinding, caseId, deadlineMs,
        costLimit, inputLimit, outputLimit],
    );
    return {
      run: { runId, messageId, caseId, familyId, accountId: owner.accountId, personId: owner.personId, purpose: 'FAMILY_MANAGEMENT' },
      acceptedAtMs,
    };
  }

  function inspectRun(runId: string) {
    return admin.query(
      `SELECT status, attempt_count, attempt_state, send_state, outcome_reason, error_code,
        started_at, completed_at, measured_input_tokens, measured_output_tokens,
        reserved_input_tokens, reserved_output_tokens,
        (SELECT count(*)::int FROM public.dialogue_messages WHERE id = run.message_id) AS messages
       FROM public.ai_runs AS run WHERE id = $1`,
      [runId],
    );
  }

  async function close() {
    await Promise.all([admin.end(), runtime.end(), app.close()]);
  }

  return {
    app: app as FastifyInstance,
    admin,
    runtime,
    owner,
    familyId,
    caseId,
    seedRun,
    inspectRun,
    close,
  };
}
