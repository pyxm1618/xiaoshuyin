import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hashPayload, recordObservation } from '@xiaoshuyin/domain';
import { canProcessReviewObservation, resolveCaregiverFeedbackSources } from '../../../../../packages/domain/src/caregiver-action-plan.js';
import { CaregiverProtectionObservationView, CaregiverProtectionObservationReceipt,
  type CaregiverProtectionObservationRequest, type CaregiverReviewSnapshot } from '../../../../../packages/contracts/src/caregiver-action-plan-schemas.js';

export type ObservationCommand = z.infer<typeof CaregiverProtectionObservationRequest>;
type Available = Extract<z.infer<typeof CaregiverProtectionObservationView>, { state: 'AVAILABLE' }>;
type Condition = Available['conditions'][number];
type Choice = Condition['choices'][number];
type Scope = { familyId: string; accountId: string; personId: string; caseId: string };
type Purpose = 'COLLECT' | 'READ' | 'REVIEW' | 'HISTORY';
export type ObservationContext = Scope & { snapshot: CaregiverReviewSnapshot; caseVersion: number };
const text = z.string().regex(/\S/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const grant = z.strictObject({
  personId: z.uuid(), processing: z.literal(true), disclosure: z.literal(true),
  evidenceRef: text, chainHead: z.literal(true), consentVersion: z.number().int().positive(),
  evidenceValid: z.literal(true), validFrom: z.iso.datetime(), validUntil: z.iso.datetime().nullable(),
});
const definition = z.strictObject({
  conditionIndex: z.number().int().nonnegative(), subjectPersonId: z.uuid(), subjectIdentifiable: z.literal(true),
  definitionId: text, definitionVersion: z.number().int().positive(), contentHash: digest,
  policyKey: text, policyVersion: z.number().int().positive(), policyHash: digest,
  observationCode: z.string().regex(/^[a-z][a-z0-9_.-]{0,127}$/), confirmationStatus: z.enum(['UNCONFIRMED','SOURCE_CONFIRMED']),
  input: CaregiverProtectionObservationView.options[1].shape.conditions.element.shape.input,
  validFrom: z.iso.datetime(), validUntil: z.iso.datetime().nullable(),
});
const authorization = z.strictObject({ bindingDigest: digest, definition,
  source: grant, subject: grant, purpose: z.enum(['COLLECT','READ','REVIEW','HISTORY']) });
type Definition = z.infer<typeof definition>;
type DefinitionInput = ReturnType<typeof definitionInput>;
export interface ProtectionOwner {
  /** The owner locks both current consent chains and versioned definitions on
   * this connection. Absence of any purpose-specific grant yields no item. */
  readProtectionDefinitions?(tx: PoolClient, input: DefinitionInput): Promise<readonly unknown[]>;
}

function definitionInput({ familyId, accountId, personId, caseId, snapshot, caseVersion }: ObservationContext, purpose: Purpose) {
  return { familyId, accountId, personId, caseId, caseVersion, purpose, planVersionId: snapshot.planVersionId,
    planVersion: snapshot.planSnapshot.version, planHash: snapshot.planSnapshot.contentHash,
    release: snapshot.planSnapshot.release, review: { id: snapshot.id, version: 1 as const },
    goal: snapshot.goal.goal, conditions: snapshot.goal.protectiveConditions, observationMethod: snapshot.goal.observationMethod };
}

export function observationDenied(): never {
  throw Object.assign(new Error('CASE_NOT_FOUND'), { code: 'CASE_NOT_FOUND', statusCode: 404 });
}
export function invalidObservation(): never {
  throw Object.assign(new Error('REVIEW_EVIDENCE_UNVERIFIED'), { code: 'REVIEW_EVIDENCE_UNVERIFIED', statusCode: 409 });
}

type Access = { definition: Definition; definitionRef: string; deadline: number; authorityHash: string };
export async function protections(tx: PoolClient, ctx: ObservationContext, purpose: Purpose, owner?: ProtectionOwner) {
  const input = definitionInput(ctx, purpose);
  const entries = await owner?.readProtectionDefinitions?.(tx, structuredClone(input)) ?? [];
  const grants = entries.map(entry => authorization.safeParse(entry)).flatMap(result => result.success ? [result.data] : []);
  const access = new Map<number, Access>();
  const { rows: [clock] } = await tx.query('SELECT clock_timestamp() AS at');
  for (const item of grants.sort((a,b) => a.definition.subjectPersonId.localeCompare(b.definition.subjectPersonId))) {
    const d = item.definition;
    // Historical disclosure has a current permission window of its own.
    // 101 determines whether the original observation is naturally expired.
    const dates = purpose === 'HISTORY' ? [item.source, item.subject] : [d, item.source, item.subject];
    if (item.bindingDigest !== hashPayload(input) || item.purpose !== purpose || item.source.personId !== ctx.personId ||
        item.subject.personId !== d.subjectPersonId || !input.conditions[d.conditionIndex] ||
        grants.filter(entry => entry.definition.conditionIndex === d.conditionIndex).length !== 1 ||
        dates.some(term => Date.parse(term.validFrom) > clock.at.getTime() ||
          (term.validUntil && Date.parse(term.validUntil) <= clock.at.getTime())) ||
        !await canProcessReviewObservation(tx, ctx, d.subjectPersonId)) continue;
    const { purpose: _purpose, caseVersion: _version, ...target } = input;
    access.set(d.conditionIndex, { definition: d, definitionRef: hashPayload({ target, definition: d }),
      deadline: Math.min(...dates.map(term => term.validUntil ? Date.parse(term.validUntil) : Infinity)), authorityHash: hashPayload(item) });
  }
  return access;
}

const binding = z.strictObject({
  observationId: z.uuid(), accountId: z.uuid(), personId: z.uuid(), subjectPersonId: z.uuid(), familyId: z.uuid(),
  caseId: z.uuid(), caseVersion: z.number().int().positive(), planVersionId: z.uuid(),
  review: CaregiverProtectionObservationReceipt.shape.review, goal: CaregiverProtectionObservationReceipt.shape.goal,
  conditionIndex: z.number().int().nonnegative(), definitionRef: digest, definitionId: text,
  definitionVersion: z.number().int().positive(), policyKey: text, policyVersion: z.number().int().positive(),
  requestHash: digest, observation: z.record(z.string(), z.unknown()),
});
export type Binding = z.infer<typeof binding>;
export const bindings = z.array(binding);
export const protectionProtocol = 'xiaoshuyin.phase4.review-protection-observation.v1';
export type BindingQuery = { operation: 'BIND'; binding: Binding } | { operation: 'LIST' } |
  { operation: 'RESOLVE'; observationIds: string[] };

export function accessFor(ctx: ObservationContext, entry: Binding, grants: Map<number, Access>) {
  const access = grants.get(entry.conditionIndex);
  if (entry.accountId !== ctx.accountId || entry.personId !== ctx.personId || entry.familyId !== ctx.familyId ||
      entry.caseId !== ctx.caseId || entry.planVersionId !== ctx.snapshot.planVersionId ||
      entry.review.id !== ctx.snapshot.id || hashPayload(entry.goal) !== hashPayload(ctx.snapshot.goal.goal) ||
      !access || access.definitionRef !== entry.definitionRef || access.definition.subjectPersonId !== entry.subjectPersonId) return;
  return access;
}

export async function validateInput(tx: PoolClient, ctx: ObservationContext, body: ObservationCommand, grants: Map<number, Access>) {
  const access = grants.get(body.conditionIndex);
  if (!access || body.review.id !== ctx.snapshot.id || body.planVersionId !== ctx.snapshot.planVersionId ||
      hashPayload(body.goal) !== hashPayload(ctx.snapshot.goal.goal)) observationDenied();
  if (access.definitionRef !== body.definitionRef) invalidObservation();
  const input = access.definition.input;
  if (!input.valueStates.includes(body.value.state) || !input.occurredTimeStates.includes(body.occurredTimeState) ||
    (body.value.state === 'KNOWN' && (body.value.type !== input.valueType ||
      (body.value.type === 'NUMBER' && input.valueType === 'NUMBER' && body.value.unit !== input.unit))) ||
    (body.value.state === 'KNOWN' && body.value.type === 'TEXT' && !body.value.valueText.trim()) ||
    (body.occurredAt && /\.\d{3}\d*[1-9]\d*Z$/.test(body.occurredAt))) {
    throw Object.assign(new Error('VALIDATION_ERROR'), { statusCode: 422, code: 'VALIDATION_ERROR' });
  }
  if (body.occurredTimeState === 'KNOWN') {
    const { rows: [clock] } = await tx.query('SELECT $1::timestamptz <= clock_timestamp() AS occurred', [body.occurredAt]);
    if (!clock.occurred) throw Object.assign(new Error('VALIDATION_ERROR'), { statusCode: 422, code: 'VALIDATION_ERROR' });
  }
  return access;
}

export async function appendObservation(tx: PoolClient, ctx: ObservationContext, body: ObservationCommand,
  access: Access, requestHash: string) {
  const { definition: d } = access;
  const { familyId, accountId, personId, caseId, caseVersion } = ctx;
  const inserted = await recordObservation(tx, { familyId, actorAccountId: accountId, actorPersonId: personId, caseId,
    purpose: 'FAMILY_MANAGEMENT' }, { sourceKind: 'GUARDIAN_OBSERVATION', sourcePersonId: personId,
    subjectPersonId: d.subjectPersonId, observationCode: d.observationCode, confirmationStatus: d.confirmationStatus,
    occurredAt: body.occurredAt, occurredTimeState: body.occurredTimeState, validFrom: d.validFrom, validUntil: d.validUntil,
    content: ctx.snapshot.goal.protectiveConditions[body.conditionIndex]!, value: body.value.state === 'KNOWN' && body.value.type === 'NUMBER'
      ? { state: 'KNOWN', type: 'NUMBER', valueNumber: body.value.valueNumber,
          ...(body.value.unit === undefined ? {} : { unit: body.value.unit }) } : body.value });
  const { rows: [row] } = await tx.query('SELECT to_jsonb(o) AS observation FROM observations o WHERE id=$1', [inserted.id]);
  return binding.parse({ observationId: inserted.id, accountId, personId, familyId, caseId, caseVersion, requestHash,
    subjectPersonId: d.subjectPersonId, planVersionId: body.planVersionId, review: body.review, goal: body.goal,
    conditionIndex: body.conditionIndex, definitionRef: access.definitionRef, definitionId: d.definitionId,
    definitionVersion: d.definitionVersion, policyKey: d.policyKey, policyVersion: d.policyVersion, observation: row.observation });
}

export function observationReceipt(entry: Binding) {
  const { caseId, caseVersion, planVersionId, review, goal, conditionIndex, definitionRef } = entry;
  return CaregiverProtectionObservationReceipt.parse({ operation: 'RECORD_REVIEW_PROTECTION_OBSERVATION',
    caseId, caseVersion, planVersionId, review, goal, conditionIndex, definitionRef,
    sourceRef: { type: 'OBSERVATION', id: entry.observationId },
    recordedAt: new Date(String(entry.observation['recorded_at'])).toISOString() });
}

export async function lockObservations(tx: PoolClient, ctx: ObservationContext, entries: Binding[], history = false) {
  if (!entries.length) return new Set<string>();
  const rows = await tx.query(`SELECT o.id,to_jsonb(o) AS observation,
    (o.valid_from IS NULL OR o.valid_from<=clock_timestamp()) AND
    ($5::boolean OR o.valid_until IS NULL OR o.valid_until>clock_timestamp()) AND o.conflict_group_id IS NULL
    AND (o.occurred_time_state<>'KNOWN' OR o.occurred_at<=clock_timestamp())
    AND NOT o.rights_stopped AND o.confirmation_status<>'DISPUTED' AND NOT EXISTS(SELECT FROM observations newer WHERE newer.supersedes_id=o.id)
    AS usable FROM observations o WHERE o.id=ANY($1::uuid[]) AND family_id=$2 AND case_id=$3
    AND source_kind='GUARDIAN_OBSERVATION' AND source_person_id=$4 ORDER BY o.id FOR UPDATE`,
    [entries.map(e => e.observationId), ctx.familyId, ctx.caseId, ctx.personId, history]);
  const allowed = new Set<string>();
  for (const row of rows.rows) {
    if (!row.usable || (row.observation.value_type === 'TEXT' && !row.observation.value_text?.trim())) continue;
    const entry = entries.find(e => e.observationId === row.id);
    if (!entry || hashPayload(entry.observation) !== hashPayload(row.observation)) continue;
    try {
      await resolveCaregiverFeedbackSources(tx, { familyId: ctx.familyId, caseId: ctx.caseId, personId: ctx.personId,
        accountId: ctx.accountId, planVersionId: entry.planVersionId }, [{ type: 'OBSERVATION', id: row.id }], []);
      allowed.add(row.id);
    } catch (error) {
      if ((error as { code?: string })?.code !== 'CASE_NOT_FOUND') throw error;
    }
  }
  return allowed;
}

function project(entry: Binding): Choice {
  const row = entry.observation;
  const { sourceRef, recordedAt } = observationReceipt(entry);
  const time = row['occurred_time_state'] === 'KNOWN'
    ? { occurredTimeState: 'KNOWN' as const, occurredAt: new Date(String(row['occurred_at'])).toISOString() }
    : { occurredTimeState: 'UNKNOWN' as const, occurredAt: null };
  const type = row['value_type'];
  let value: Choice['value'];
  if (type === 'NUMBER' && typeof row['value_number'] === 'number') {
    value = { state: 'KNOWN', type, valueNumber: row['value_number'],
      ...(typeof row['unit'] === 'string' ? { unit: row['unit'] } : {}) };
  } else if (type === 'BOOLEAN' && typeof row['value_boolean'] === 'boolean') {
    value = { state: 'KNOWN', type, valueBoolean: row['value_boolean'] };
  } else if (type === 'TEXT' && typeof row['value_text'] === 'string') {
    value = { state: 'KNOWN', type, valueText: row['value_text'] };
  } else throw new Error('INVALID_PROTECTION_OBSERVATION');
  return { sourceRef, recordedAt, ...time, value };
}

export function observationView(ctx: ObservationContext, grants: Map<number, Access>, entries: Binding[], allowed: Set<string>) {
  const conditions: Condition[] = [];
  const { snapshot, caseId, caseVersion } = ctx;
  snapshot.goal.protectiveConditions.forEach((condition, conditionIndex) => {
    const access = grants.get(conditionIndex);
    if (!access) return;
    const candidates = entries.filter(e => e.conditionIndex === conditionIndex && allowed.has(e.observationId) &&
      accessFor(ctx, e, grants) && e.observation['value_state'] === 'KNOWN').map(project);
    const choices = distinguishableChoices(candidates);
    conditions.push({ conditionIndex, condition, observationMethod: snapshot.goal.observationMethod,
      definitionRef: access.definitionRef, input: access.definition.input, choices });
  });
  return CaregiverProtectionObservationView.parse({ view: 'REVIEW_PROTECTION_OBSERVATIONS', state: 'AVAILABLE',
    caseId, caseVersion, planVersionId: snapshot.planVersionId, review: { id: snapshot.id, version: 1 },
    goal: snapshot.goal.goal, conditions });
}

export function distinguishableChoices(candidates: Choice[]) {
  const counts = new Map<string, number>();
  const keyed = candidates.map(({ sourceRef, ...visible }) => {
    const key = hashPayload(visible);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { key, choice: { ...visible, sourceRef } };
  });
  return keyed.filter(item => counts.get(item.key) === 1).map(item => item.choice)
    .sort((a,b) => a.recordedAt.localeCompare(b.recordedAt) || a.sourceRef.id.localeCompare(b.sourceRef.id));
}

export type Selection = { conditionIndex: number; observation: Choice['sourceRef']; definitionRef: string;
  policyKey: string; policyVersion: number; policyHash: string };

export function selection(ctx: ObservationContext, selected: Binding[], entries: Binding[], allowed: Set<string>,
  grants: Map<number, Access>) {
  if (!grants.size) observationDenied();
  const view = observationView(ctx, grants, entries, allowed);
  if (view.state !== 'AVAILABLE' || selected.length !== ctx.snapshot.goal.protectiveConditions.length) invalidObservation();
  const mapping: Selection[] = [];
  let deadline = Infinity;
  for (const entry of selected.toSorted((a,b) => a.conditionIndex - b.conditionIndex)) {
    const access = accessFor(ctx, entry, grants);
    const conditionIndex = entry.conditionIndex;
    if (!access || conditionIndex !== mapping.length ||
        !view.conditions.find(c => c.conditionIndex === conditionIndex)?.choices.some(c => c.sourceRef.id === entry.observationId)) {
      invalidObservation();
    }
    deadline = Math.min(deadline, access.deadline);
    mapping.push({ conditionIndex, observation: { type: 'OBSERVATION', id: entry.observationId },
      definitionRef: entry.definitionRef, policyKey: entry.policyKey, policyVersion: entry.policyVersion,
      policyHash: access.definition.policyHash });
  }
  return { mapping, deadline, grants: mapping.map(entry => grants.get(entry.conditionIndex)!.authorityHash) };
}
