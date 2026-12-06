import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../apps/server/api/src/app.js';
import { withIdentityTransaction, withRlsTransaction } from '../../apps/server/api/src/db/tx.js';
import {
  createInterventionDefinitionCandidate,
  retireInterventionDefinition,
  supersedeInterventionDefinition,
} from '../../apps/server/api/src/services/intervention-definitions.js';
import {
  evaluateCurrentInterventionEligibility,
  previewCurrentInterventionEligibilityProtected,
  productionInterventionOwnerAdapters,
  type InterventionEligibilityOwnerAdapters,
} from '../../apps/server/api/src/services/intervention-eligibility.js';
import {
  type ProtectedInterventionUseLedger,
} from '../../apps/server/api/src/services/intervention-professional-authority.js';
import {
  confirmProblemFormulation,
  presentProblemFormulation,
  startAssessment,
} from '../../apps/server/api/src/services/problem-formulations.js';
import type { DigitalUseInterventionInclusionProvider } from '../../packages/scenes/digital-use/index.js';
import {
  casRecordSceneNodeProgress,
  insertDigitalUseAssessmentTarget,
  recordStatement,
  withdrawParticipation as withdrawParticipationOwner,
  type InterventionDefinitionSemanticPayload,
} from '../../packages/domain/src/index.js';
import { createAdminPool } from '../setup/db.js';
import {
  commandHeaders,
  createFamily,
  loginWithLabel,
  type LoginResult,
} from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import {
  TEST_ONLY_QUALIFICATION_PROVIDER,
  interventionSemantic,
} from '../support/intervention.js';
import {
  publishProtectedIntervention,
  type ProtectedPublication,
} from '../support/protected-publication.js';

interface Fixture {
  manager: LoginResult;
  familyId: string;
  caseId: string;
  definitionId: string;
  version: number;
  contentHash: string;
  semantic: InterventionDefinitionSemanticPayload;
  publication: ProtectedPublication;
  evidenceAssertionId: string | null;
  participationId: string | null;
}

describe('Slice 16 current eligibility snapshot / audit integration', () => {
  let app: FastifyInstance;
  let admin: pg.Pool;
  let appDb: pg.Pool;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    admin = createAdminPool();
    appDb = new pg.Pool({ connectionString: process.env['DATABASE_URL']!, max: 5 });
  });

  afterAll(async () => {
    await appDb.end().catch(() => undefined);
    await admin.end().catch(() => undefined);
    await app.close().catch(() => undefined);
  });

  async function confirmAssessmentWithConflict(input: {
    actor: LoginResult;
    familyId: string;
    caseId: string;
    caseVersion: number;
    messageId: string;
  }) {
    const { actor, familyId, caseId, caseVersion, messageId } = input;
    const started = await startAssessment(appDb, {
      actor, familyId, caseId, expectedCaseVersion: caseVersion,
      idempotencyKey: 's16-conflict-start-' + crypto.randomUUID(),
    });
    expect(started.status).toBe(200);
    const [sleepImpact, noSleepImpact, studyImpact] = await withRlsTransaction(
      appDb, { ...actor, familyId, purpose: 'FAMILY_MANAGEMENT' },
      async (tx) => {
        await insertDigitalUseAssessmentTarget(tx, caseId, familyId, actor.personId, actor.personId);
        const report = async (dimension: string, impacted: boolean) => {
          const statement = await recordStatement(tx, {
            familyId, caseId, actorAccountId: actor.accountId, actorPersonId: actor.personId,
            purpose: 'FAMILY_MANAGEMENT',
          }, {
            subjectPersonId: actor.personId,
            sourcePersonId: actor.personId,
            sourceKind: 'SELF_STATEMENT',
            confirmationStatus: 'UNCONFIRMED',
            occurredTimeState: 'UNKNOWN',
            content: `DUA:v1:a1001.impact.${dimension}:${JSON.stringify({ state: 'KNOWN', impacted })}`,
          });
          return { type: 'ASSERTION' as const, id: statement.id };
        };
        return [
          await report('sleep', true), await report('sleep', false),
          await report('study_or_necessary_affairs', true),
        ] as const;
      }
    );
    const refs = [{ type: 'DIALOGUE_MESSAGE' as const, id: messageId }, sleepImpact, noSleepImpact, studyImpact];
    const presented = await presentProblemFormulation(appDb, {
      actor, familyId, caseId, expectedCaseVersion: started.body.caseVersion,
      idempotencyKey: 's16-conflict-present-' + crypto.randomUUID(),
      content: {
        sceneFit: 'DIGITAL_USE',
        primaryProblem: { text: 'Study is affected.', evidenceRefs: [studyImpact] },
        keyFactors: [{ text: 'Reported impact on study.', evidenceRefs: [studyImpact] }],
        evidenceRefs: refs,
        unknowns: [],
        conflicts: [{ topic: 'Reports on sleep differ.', evidenceRefs: [sleepImpact, noSleepImpact] }],
        alternativeExplanations: [{ text: 'Examine the competing demands on study time.' }],
        reassessmentConditions: [{ text: 'Reassess if the reported study impact changes.' }],
        exitConditions: [{ text: 'Exit when the difficulty has resolved.' }],
        dependencyRefs: refs.map((evidence) => ({ type: 'EVIDENCE', evidence })),
      },
    });
    expect(presented.status).toBe(200);
    const confirmed = await confirmProblemFormulation(appDb, {
      actor, familyId, caseId,
      expectedCaseVersion: presented.body.caseVersion, formulationVersion: 1,
      idempotencyKey: 's16-conflict-confirm-' + crypto.randomUUID(), body: {},
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.current?.status).toBe('CONFIRMED');
    expect(confirmed.body.current?.conflicts).toEqual([
      { topic: 'Reports on sleep differ.', evidenceRefs: [sleepImpact, noSleepImpact] },
    ]);
    const actual = await admin.query(
      'SELECT conflict_group_id FROM assertions WHERE id = ANY($1::uuid[])',
      [[sleepImpact.id, noSleepImpact.id]]
    );
    expect(actual.rows).toEqual([{ conflict_group_id: null }, { conflict_group_id: null }]);
    return { sleepImpact, noSleepImpact, studyImpact };
  }

  async function fixture(
    label: string,
    options: {
      requiredAssertion?: boolean;
      requiredAssessmentReport?: keyof Awaited<ReturnType<typeof confirmAssessmentWithConflict>>;
      nonStaffFamilyActor?: boolean;
      requiredParticipation?: boolean;
      requiredConsentPurposes?: readonly string[];
      applicableConditions?: ReturnType<typeof interventionSemantic>['applicable_conditions'];
      exclusionConditions?: ReturnType<typeof interventionSemantic>['exclusion_or_contraindication_conditions'];
      /** Persist a real finite approval validity window ending this many ms from now. */
      approvalEffectiveToMs?: number;
    } = {}
  ): Promise<Fixture> {
    const manager = await loginWithLabel(app, 's16-snapshot-' + label);
    const family = await createFamily(app, manager.token, 's16-' + label.slice(0, 20));
    expect(family.statusCode, family.body).toBe(201);
    const familyId = family.json().id as string;

    const kase = await createCase(app, manager.token, 's16-snapshot-' + label);
    expect(kase.statusCode, kase.body).toBe(201);
    const caseId = kase.json().id as string;

    const message = await app.inject({
      method: 'POST',
      url: '/api/v1/cases/' + caseId + '/messages',
      headers: commandHeaders(manager.token, 's16-snapshot-message-' + crypto.randomUUID()),
      payload: { content: 'Slice 16 snapshot fixture.' },
    });
    expect(message.statusCode, message.body).toBe(201);
    const messageId = message.json().id as string;
    const requiredAssessmentReport = options.requiredAssessmentReport;
    let evidenceAssertionId: string | null = null;
    if (requiredAssessmentReport) {
      const reports = await confirmAssessmentWithConflict({
        actor: manager, familyId, caseId, caseVersion: kase.json().version, messageId,
      });
      evidenceAssertionId = reports[requiredAssessmentReport].id;
    }
    const participationId =
      options.requiredParticipation === true ? crypto.randomUUID() : null;

    await admin.query('BEGIN');
    try {
      if (options.requiredAssertion === true) {
        const assertion = await admin.query<{ id: string }>(
          "INSERT INTO assertions " +
            "(family_id,case_id,subject_person_id,source_kind,source_person_id," +
            "source_message_id,occurred_time_state,confirmation_status,kind,content) " +
            "VALUES ($1,$2,$3,'SELF_STATEMENT',$3,$4,'UNKNOWN','UNCONFIRMED'," +
            "'STATEMENT',$5) RETURNING id",
          [
            familyId,
            caseId,
            manager.personId,
            messageId,
            'Slice 16 authoritative evidence fixture.',
          ]
        );
        evidenceAssertionId = assertion.rows[0]!.id;
      }
      if (!requiredAssessmentReport) {
        await admin.query("UPDATE cases SET phase='GOALS' WHERE id=$1", [caseId]);
        await admin.query(
          "INSERT INTO problem_formulations " +
            "(family_id,case_id,version,status,primary_problem,key_factors,evidence_refs," +
            "unknowns,conflicts,scene_fit,alternative_explanations,reassessment_conditions," +
            "exit_conditions,user_response,confirmed_by_person_id,confirmed_at,dependency_refs," +
            "supersedes_version) VALUES " +
            "($1,$2,1,'CONFIRMED',$3::jsonb,'[]'::jsonb,$4::jsonb,'[]'::jsonb," +
            "'[]'::jsonb,'DIGITAL_USE','[]'::jsonb,'[]'::jsonb,'[]'::jsonb,$5::jsonb," +
            "$6,now(),$7::jsonb,NULL)",
          [
            familyId,
            caseId,
            JSON.stringify({ text: 'Current Slice 16 formulation.' }),
            JSON.stringify(
              evidenceAssertionId === null
                ? [{ type: 'DIALOGUE_MESSAGE', id: messageId }]
                : [{ type: 'ASSERTION', id: evidenceAssertionId }]
            ),
            JSON.stringify({
              kind: 'CONFIRM',
              actorPersonId: manager.personId,
              respondedAt: new Date().toISOString(),
            }),
            manager.personId,
            JSON.stringify(
              evidenceAssertionId === null
                ? []
                : [
                    {
                      type: 'EVIDENCE',
                      evidence: { type: 'ASSERTION', id: evidenceAssertionId },
                    },
                  ]
            ),
          ]
        );
      }
      await admin.query(
        "INSERT INTO scene_node_states " +
          "(family_id,case_id,scene_package_version,node_code,source_node_code,status," +
          "branch_reason_codes,input_refs,output_refs,revision) VALUES " +
          "($1,$2,'v1','A1001','A1001','AVAILABLE',ARRAY[]::text[]," +
          "'[]'::jsonb,'[]'::jsonb,1)",
        [familyId, caseId]
      );
      if (participationId !== null) {
        const inviteTokenHash = crypto
          .createHash('sha256')
          .update('s16-participation-' + participationId)
          .digest('hex');
        await admin.query(
          "INSERT INTO case_participants " +
            "(id,family_id,case_id,person_id,state,invite_token_hash,invite_expires_at," +
            "created_by_person_id,accepted_at) " +
            "VALUES ($1,$2,$3,$4,'ACTIVE',$5,now()+interval '1 day',$4,now())",
          [
            participationId,
            familyId,
            caseId,
            manager.personId,
            inviteTokenHash,
          ]
        );
      }
      await admin.query('COMMIT');
    } catch (error) {
      await admin.query('ROLLBACK');
      throw error;
    }

    const semantic = interventionSemantic({
      formulation_dependencies: [],
      supporting_evidence_requirements:
        evidenceAssertionId === null
          ? []
          : ['ASSERTION:' + evidenceAssertionId.toLowerCase()],
      applicable_conditions: options.applicableConditions ?? [],
      exclusion_or_contraindication_conditions: options.exclusionConditions ?? [],
      age_and_development_scope: {
        min_age_years: null,
        max_age_years: null,
        development_stages: [],
      },
      participation_and_consent_requirements: {
        required_participation_refs:
          participationId === null ? [] : [participationId],
        required_consent_purposes: options.requiredConsentPurposes ?? [],
      },
    });
    const definitionActor =
      options.nonStaffFamilyActor === true
        ? await loginWithLabel(app, 's16-reviewer-' + label)
        : manager;
    await admin.query(
      "INSERT INTO staff_assignments " +
        "(account_id,person_id,capability,scope_type,granted_by_account_id) " +
        "VALUES ($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1)",
      [definitionActor.accountId, definitionActor.personId]
    );
    const created = await createInterventionDefinitionCandidate(
      appDb,
      {
        actor: {
          accountId: definitionActor.accountId,
          personId: definitionActor.personId,
        },
        sceneId: 'DIGITAL_USE',
        interventionCode:
          'TEST_SNAPSHOT_' +
          crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase(),
        semantic,
        approvalScope: 'DIGITAL_USE',
        idempotencyKey: 's16-snapshot-definition-' + crypto.randomUUID(),
      },
      TEST_ONLY_QUALIFICATION_PROVIDER
    );
    // A real professional publication can only reference a retained CURRENT
    // definition; current application-role writes remain CANDIDATE-only, so the
    // retained chain head is modelled under the test admin role.
    const definitionId = (await admin.query<{ id: string }>(
      `INSERT INTO intervention_definitions
       SELECT (jsonb_populate_record(NULL::intervention_definitions,
         to_jsonb(candidate) || jsonb_build_object(
           'id', uuidv7(), 'intervention_code', candidate.intervention_code || '_CURRENT',
           'definition_state', 'CURRENT'
         ))).*
       FROM intervention_definitions candidate WHERE candidate.id = $1
       RETURNING id`,
      [created.id]
    )).rows[0]!.id;
    const definitionIdentity = {
      definitionId,
      definitionVersion: created.version,
      contentHash: created.contentHash,
    };
    const publication = await publishProtectedIntervention(
      {
        admin,
        pool: appDb,
        login: (label) => loginWithLabel(app, label),
      },
      {
        definition: definitionIdentity,
        semantic,
        approval:
          options.approvalEffectiveToMs === undefined
            ? undefined
            : { effectiveTo: new Date(Date.now() + options.approvalEffectiveToMs).toISOString() },
      }
    );
    return {
      manager,
      familyId,
      caseId,
      definitionId,
      version: created.version,
      contentHash: created.contentHash,
      semantic,
      publication,
      evidenceAssertionId,
      participationId,
    };
  }

  const passAdapters: InterventionEligibilityOwnerAdapters = {
    async resolveAgeDevelopment() { return { ageYears: 25, developmentStages: [], locale: 'zh-CN' }; },
    async resolveProtectedFacts() { return {}; },
  async resolveFactReadWindow() { return { validUntil: null }; },
    async resolveParticipation() { return {}; },
    async resolveConsent() { return {}; },
    async evaluateCompliance() { return 'PASS'; },
  };

  const exactPackage: DigitalUseInterventionInclusionProvider = {
    async resolve(input) {
      return { status: 'INCLUDED', inclusion: input };
    },
  };

  function ledgerFor(f: Fixture): ProtectedInterventionUseLedger {
    return f.publication.createLedger();
  }

  async function expectEligibilityStillWaiting(
    promise: Promise<unknown>,
    milliseconds = 50
  ): Promise<void> {
    let settled = false;
    void promise.finally(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
    expect(settled).toBe(false);
  }

  it(
    'reads exactly the approved condition keys once for a retained CURRENT definition in the authorized Case transaction',
    async () => {
      const f = await fixture('scoped-facts-' + crypto.randomUUID(), {
        applicableConditions: [
          { fact_ref: 'test.sourceA', operator: 'EQUALS', value: 0 },
          { fact_ref: 'test.sourceA', operator: 'EXISTS' },
        ],
        exclusionConditions: [{ fact_ref: 'test.sourceB', operator: 'EQUALS', value: true }],
      });
      const actor = { accountId: f.manager.accountId, personId: f.manager.personId };
      const definition = { id: f.definitionId, version: f.version, contentHash: f.contentHash };
      const caseResult = await admin.query<{ version: number }>(
        'SELECT version FROM cases WHERE id = $1', [f.caseId]
      );
      const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
        async (tx) => {
          const currentCase = await tx.query(
            'SELECT family_id FROM cases WHERE id = $1', [f.caseId]
          );
          expect(currentCase.rows).toEqual([{ family_id: f.familyId }]);
          return { 'test.sourceA': 0, 'test.sourceB': false };
        }
      );

      const result = await evaluateCurrentInterventionEligibility(
        appDb,
        { actor, definition, familyId: f.familyId, caseId: f.caseId },
        { ...passAdapters, resolveProtectedFacts },
        ledgerFor(f),
        exactPackage
      );

      expect(result.allowed).toBe(true);
      expect(resolveProtectedFacts).toHaveBeenCalledTimes(1);
      expect(resolveProtectedFacts.mock.calls[0]?.[1]).toMatchObject({
        actor,
        definition,
        familyId: f.familyId,
        caseId: f.caseId,
        caseVersion: caseResult.rows[0]?.version,
        scenePackageVersion: 'v1',
        requiredFactRefs: ['test.sourceA', 'test.sourceB'],
      });
    }
  );

  it('does not read requested facts before current release and family gates are satisfied', async () => {
    const f = await fixture('blocked-facts-' + crypto.randomUUID(), {
      applicableConditions: [{ fact_ref: 'test.source', operator: 'EXISTS' }],
    });
    const input = {
      actor: { accountId: f.manager.accountId, personId: f.manager.personId },
      familyId: f.familyId,
      caseId: f.caseId,
      definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
    };
    const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
      async () => ({ 'test.source': true })
    );
    const adapters = { ...passAdapters, resolveProtectedFacts };
    const ledger = ledgerFor(f);
    const excluded: DigitalUseInterventionInclusionProvider = {
      async resolve() { return { status: 'NOT_INCLUDED' }; },
    };
    const differentContent: DigitalUseInterventionInclusionProvider = {
      async resolve(inclusion) {
        return { status: 'INCLUDED', inclusion: { ...inclusion, contentHash: 'different' } };
      },
    };

    for (const inclusion of [excluded, differentContent] as const) {
      const result = await evaluateCurrentInterventionEligibility(
        appDb, input, adapters, ledger, inclusion
      );
      expect(result.allowed).toBe(false);
      expect(resolveProtectedFacts.mock.calls.length).toBe(0);
    }

    // A withdrawn approval guarantee denies before any protected owner read.
    const withdrawnApproval = f.publication.createLedger({
      approval: { ...f.publication.approval, publicationStatus: 'WITHDRAWN' },
    });
    await expect(evaluateCurrentInterventionEligibility(
      appDb, input, adapters, withdrawnApproval, exactPackage
    )).rejects.toMatchObject({ code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE' });
    expect(resolveProtectedFacts.mock.calls.length).toBe(0);

    const unknownCompliance = await evaluateCurrentInterventionEligibility(
      appDb,
      input,
      { ...adapters, async evaluateCompliance() { return 'UNKNOWN' as const; } },
      ledger,
      exactPackage
    );
    expect(unknownCompliance.allowed).toBe(false);
    expect(resolveProtectedFacts.mock.calls.length).toBe(0);

    let policyWithdrawn = false;
    const blockedBeforeRead = await evaluateCurrentInterventionEligibility(
      appDb,
      input,
      {
        ...adapters,
        async evaluateCompliance() { return policyWithdrawn ? 'BLOCK' : 'PASS'; },
      },
      ledger,
      {
        async resolve(inclusion) {
          policyWithdrawn = true;
          return { status: 'INCLUDED', inclusion };
        },
      }
    );
    expect(blockedBeforeRead.complianceResult).toBe('BLOCK');
    expect(resolveProtectedFacts.mock.calls.length).toBe(0);

    const outsider = await loginWithLabel(app, 's16-facts-outsider-' + crypto.randomUUID());
    await expect(evaluateCurrentInterventionEligibility(
      appDb,
      { ...input, actor: { accountId: outsider.accountId, personId: outsider.personId } },
      adapters,
      ledger,
      exactPackage
    )).rejects.toBeTruthy();
    expect(resolveProtectedFacts.mock.calls.length).toBe(0);

    await admin.query("UPDATE cases SET phase = 'ASSESSMENT' WHERE id = $1", [f.caseId]);
    expect((await evaluateCurrentInterventionEligibility(
      appDb, input, adapters, ledger, exactPackage
    )).reasonCodes).toContain('CASE_NOT_CURRENT');
    expect(resolveProtectedFacts.mock.calls.length).toBe(0);

    const noConditions = await fixture('no-facts-' + crypto.randomUUID());
    const noConditionsResult = await evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: noConditions.manager.accountId, personId: noConditions.manager.personId },
        familyId: noConditions.familyId,
        caseId: noConditions.caseId,
        definition: { id: noConditions.definitionId, version: noConditions.version, contentHash: noConditions.contentHash },
      },
      adapters,
      ledgerFor(noConditions),
      exactPackage
    );
    expect(noConditionsResult.allowed).toBe(true);
    expect(resolveProtectedFacts.mock.calls.length).toBe(0);
  });

  it('freezes an in-flight read against withdrawal: the independent source waits for settlement and every later attempt denies', async () => {
    const factRef = 'test.withdrawn';
    const f = await fixture('withdrawn-facts-' + crypto.randomUUID(), {
      applicableConditions: [{ fact_ref: factRef, operator: 'EXISTS' }],
    });
    let entered!: () => void;
    let release!: () => void;
    const enteredRead = new Promise<void>((resolve) => { entered = resolve; });
    const releaseRead = new Promise<void>((resolve) => { release = resolve; });
    const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
      async () => {
        entered();
        await releaseRead;
        return { [factRef]: true };
      }
    );
    const input = {
      actor: { accountId: f.manager.accountId, personId: f.manager.personId },
      familyId: f.familyId,
      caseId: f.caseId,
      definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
    };

    const pending = evaluateCurrentInterventionEligibility(
      appDb,
      input,
      { ...passAdapters, resolveProtectedFacts },
      f.publication.createLedger(),
      exactPackage
    );
    await enteredRead;

    let withdrawSettled = false;
    const withdrawal = f.publication.revokeApproval().finally(() => { withdrawSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(withdrawSettled).toBe(false);
    expect(f.publication.activeLeases()).toBeGreaterThan(0);

    release();
    const result = await pending;
    expect(result.allowed).toBe(true);
    expect(result.approvalStatus).toBe('VALID');
    await withdrawal;
    expect(withdrawSettled).toBe(true);

    await expect(evaluateCurrentInterventionEligibility(
      appDb, input, { ...passAdapters, resolveProtectedFacts }, f.publication.createLedger(), exactPackage
    )).rejects.toMatchObject({ code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE' });
    expect(resolveProtectedFacts).toHaveBeenCalledTimes(1);

    f.publication.restoreApproval();
    const restored = await evaluateCurrentInterventionEligibility(
      appDb, input, { ...passAdapters, resolveProtectedFacts }, f.publication.createLedger(), exactPackage
    );
    expect(restored.allowed).toBe(true);
    expect(resolveProtectedFacts).toHaveBeenCalledTimes(2);
  });

  it.each(['consent', 'compliance'] as const)(
    'discards facts when %s becomes blocked during the owner read',
    async (withdrawnGate) => {
      const factRef = 'test.changed-control';
      const requiredConsentPurpose = 'DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT';
      const f = await fixture('changed-control-' + crypto.randomUUID(), {
        applicableConditions: [{ fact_ref: factRef, operator: 'EXISTS' }],
        requiredConsentPurposes: [requiredConsentPurpose],
      });
      let revoked = false;
      const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
        async () => {
          revoked = true;
          return { [factRef]: false };
        }
      );
      const result = await evaluateCurrentInterventionEligibility(
        appDb,
        {
          actor: { accountId: f.manager.accountId, personId: f.manager.personId },
          familyId: f.familyId,
          caseId: f.caseId,
          definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
        },
        {
          ...passAdapters,
          resolveProtectedFacts,
          async resolveConsent() {
            return { [requiredConsentPurpose]: revoked && withdrawnGate === 'consent' ? 'BLOCK' : 'PASS' };
          },
          async evaluateCompliance() {
            return revoked && withdrawnGate === 'compliance' ? 'BLOCK' : 'PASS';
          },
        },
        ledgerFor(f),
        exactPackage
      );
      expect(resolveProtectedFacts).toHaveBeenCalledTimes(1);
      expect(result.allowed).toBe(false);
      expect(result[withdrawnGate === 'consent' ? 'consentResult' : 'complianceResult']).toBe('BLOCK');
      expect(result.applicableConditionResult).toBe('UNKNOWN');
    }
  );

  it('keeps a malformed owner fact unknown through the current eligibility snapshot', async () => {
    const factRef = 'TEST_ONLY_OWNER_FACT';
    const f = await fixture('malformed-fact-' + crypto.randomUUID(), {
      applicableConditions: [{ fact_ref: factRef, operator: 'NOT_EQUALS', value: true }],
    });

    const command = {
      actor: { accountId: f.manager.accountId, personId: f.manager.personId },
      familyId: f.familyId,
      caseId: f.caseId,
      definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
      consideredDefinitions: [],
    };
    const checkAgainstOwnerFact = (value: number | null) => evaluateCurrentInterventionEligibility(
      appDb,
      command,
      {
        ...passAdapters,
        async resolveProtectedFacts() {
          return { [factRef]: value } as Awaited<ReturnType<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>>;
        },
      },
      ledgerFor(f),
      exactPackage
    );

    expect((await checkAgainstOwnerFact(0)).allowed).toBe(true);
    const unknown = await checkAgainstOwnerFact(null);
    expect(unknown.allowed).toBe(false);
    expect(unknown.applicableConditionResult).toBe('UNKNOWN');
    expect(unknown.blockers).toContainEqual(expect.objectContaining({
      gate: 'applicability', state: 'UNKNOWN', ref: factRef,
    }));
  });

  it('allows an authorized non-staff Family manager to evaluate exact eligibility while mutation stays blocked', async () => {
    const f = await fixture('non-staff-' + crypto.randomUUID(), {
      nonStaffFamilyActor: true,
    });

    const staff = await admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM staff_assignments " +
        "WHERE account_id=$1 AND person_id=$2 AND capability='PROFESSIONAL_REVIEW' " +
        "AND scope_type='GLOBAL' AND revoked_at IS NULL",
      [f.manager.accountId, f.manager.personId]
    );
    expect(staff.rows[0]!.count).toBe('0');

    const result = await evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        familyId: f.familyId,
        caseId: f.caseId,
        definition: {
          id: f.definitionId,
          version: f.version,
          contentHash: f.contentHash,
        },
        consideredDefinitions: [],
      },
      passAdapters,
      ledgerFor(f),
      exactPackage
    );

    expect(result.allowed).toBe(true);
    expect(result.reasonCodes).not.toContain('DEFINITION_NOT_EXACT');

    await withIdentityTransaction(
      appDb,
      { accountId: f.manager.accountId, purpose: 'SELF_IDENTITY' },
      async (tx) => {
        const visible = await tx.query<{ id: string }>(
          'SELECT id FROM intervention_definitions WHERE id=$1',
          [f.definitionId]
        );
        expect(visible.rows).toEqual([{ id: f.definitionId }]);

        const attemptedUpdate = await tx.query<{ id: string }>(
          "UPDATE intervention_definitions SET definition_state='RETIRED', " +
            "revision=revision+1, retired_at=clock_timestamp() WHERE id=$1 RETURNING id",
          [f.definitionId]
        );
        expect(attemptedUpdate.rowCount).toBe(0);
      }
    );

    await expect(
      retireInterventionDefinition(
        appDb,
        {
          actor: {
            accountId: f.manager.accountId,
            personId: f.manager.personId,
          },
          definition: {
            id: f.definitionId,
            version: f.version,
            contentHash: f.contentHash,
            expectedRevision: 1,
          },
          approvalScope: 'DIGITAL_USE',
          idempotencyKey: 's16-non-staff-retire-' + crypto.randomUUID(),
        },
        TEST_ONLY_QUALIFICATION_PROVIDER
      )
    ).rejects.toMatchObject({ code: 'INTERVENTION_STAFF_AUTHORITY_INVALID' });
  });

  let previewFixture: Promise<Fixture> | undefined;
  it.each([1, 21, 41, 61, 81])(
    'allows repeated read previews of eligible released content without adding eligibility history (first read %s of 100)',
    async firstRead => {
      // Every batch exercises the same retained release and checks its cumulative history.
      const f = await (previewFixture ??= fixture('catalog-preview-' + crypto.randomUUID(), { nonStaffFamilyActor: true }));
      const actor = { accountId: f.manager.accountId, personId: f.manager.personId };
      const input = {
        actor,
        familyId: f.familyId,
        caseId: f.caseId,
        definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
      };

      for (let read = firstRead; read < firstRead + 20; read++) {
        const result = await previewCurrentInterventionEligibilityProtected(
          appDb,
          input,
          passAdapters,
          f.publication.createLedger(),
          exactPackage
        );
        expect(result.allowed, `read ${read}`).toBe(true);
        expect(result.definitionId).toBe(f.definitionId);
      }
      const history = await admin.query(
        `SELECT count(*)::int AS n FROM business_audit_events
          WHERE family_id=$1 AND resource_id=$2
            AND event_type IN ('INTERVENTION_ELIGIBILITY_EVALUATED','INTERVENTION_ELIGIBILITY_BLOCKED')`,
        [f.familyId, f.definitionId],
      );
      expect(history.rows).toEqual([{ n: 0 }]);
    },
  );

  it('reads one current snapshot and audits exact provenance without writing Case phase', async () => {
    const f = await fixture('exact-' + crypto.randomUUID());
    const proof = f.publication.proof;
    const before = await admin.query<{ phase: string; version: number }>(
      'SELECT phase,version FROM cases WHERE id=$1',
      [f.caseId]
    );

    const result = await evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        familyId: f.familyId,
        caseId: f.caseId,
        definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
        consideredDefinitions: [],
      },
      passAdapters,
      f.publication.createLedger()
    );

    expect(result.allowed).toBe(false);
    expect(result.reasonCodes).toContain('PACKAGE_NOT_INCLUDED');
    expect(result.scenePackageVersion).toBe('v1');
    expect(result.caseRevision).toBe(before.rows[0]!.version);
    expect(result.formulationVersion).toBe(1);
    expect(result.definitionId).toBe(f.definitionId);
    expect(result.definitionVersion).toBe(f.version);
    expect(result.definitionContentHash).toBe(f.contentHash);
    expect(result.approvalProofRef).toBe(proof.proofId);
    expect(result.approvalArtifactIdentity).toBe(f.publication.artifactIdentity);
    expect(result.approvalProvenance).toMatchObject({
      approvalProofRef: proof.proofId,
      artifactIdentity: f.publication.artifactIdentity,
      reviewerIdentityRef: proof.reviewerIdentity,
      staffAssignmentRef: proof.staffAssignmentRef,
      qualificationRef: proof.qualificationRef,
      sourceRefs: [...f.publication.sourceRefs],
      approvalScope: 'DIGITAL_USE',
      publicationStatus: 'PUBLISHED',
    });
    expect(result.dependencyRevisionRefs).toContain('PACKAGE:v1');

    const after = await admin.query<{ phase: string; version: number }>(
      'SELECT phase,version FROM cases WHERE id=$1',
      [f.caseId]
    );
    expect(after.rows[0]).toEqual(before.rows[0]);

    const audit = await admin.query<{
      family_id: string;
      event_type: string;
      resource_id: string;
      metadata: Record<string, unknown>;
    }>(
      "SELECT family_id,event_type,resource_id,metadata FROM business_audit_events " +
        "WHERE family_id=$1 AND resource_type='INTERVENTION_DEFINITION' " +
        "AND resource_id=$2 ORDER BY occurred_at DESC,id DESC LIMIT 1",
      [f.familyId, f.definitionId]
    );
    expect(audit.rows[0]).toMatchObject({
      family_id: f.familyId,
      event_type: 'INTERVENTION_ELIGIBILITY_BLOCKED',
      resource_id: f.definitionId,
    });
    expect(audit.rows[0]!.metadata).toMatchObject({
      definitionVersion: f.version,
      contentHash: f.contentHash,
      sceneId: 'DIGITAL_USE',
      scenePackageVersion: 'v1',
      approvalProofRef: proof.proofId,
      approvalArtifactIdentity: f.publication.artifactIdentity,
      approvalProvenance: {
        approvalProofRef: proof.proofId,
        artifactIdentity: f.publication.artifactIdentity,
        reviewerIdentityRef: proof.reviewerIdentity,
        staffAssignmentRef: proof.staffAssignmentRef,
        staffAuthorityScopeRef: 'GLOBAL',
        qualificationRef: proof.qualificationRef,
        qualificationScopeRef: 'DIGITAL_USE',
        sourceRefs: [...f.publication.sourceRefs],
        approvalScope: 'DIGITAL_USE',
        reviewedAt: proof.reviewedAt,
        effectiveFrom: proof.effectiveFrom,
        effectiveTo: proof.effectiveTo,
        publicationStatus: 'PUBLISHED',
        publishedAt: f.publication.snapshot.releasedAt ?? proof.effectiveFrom,
      },
      approvalStatus: 'VALID',
      allowed: false,
      caseRevision: before.rows[0]!.version,
      formulationVersion: 1,
    });
  });

  it('authorizes before protected reads and wrong-family context creates no eligibility audit', async () => {
    const f = await fixture('auth-' + crypto.randomUUID());
    const wrongFamily = crypto.randomUUID();
    const before = await admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM business_audit_events " +
        "WHERE resource_type='INTERVENTION_DEFINITION' AND resource_id=$1",
      [f.definitionId]
    );
    await expect(
      evaluateCurrentInterventionEligibility(
        appDb,
        {
          actor: { accountId: f.manager.accountId, personId: f.manager.personId },
          familyId: wrongFamily,
          caseId: f.caseId,
          definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
          consideredDefinitions: [],
        },
        passAdapters,
        f.publication.createLedger()
      )
    ).rejects.toBeTruthy();
    const after = await admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM business_audit_events " +
        "WHERE resource_type='INTERVENTION_DEFINITION' AND resource_id=$1",
      [f.definitionId]
    );
    expect(after.rows[0]!.count).toBe(before.rows[0]!.count);
  });

  it('denies a real reviewer Staff-assignment revocation before the protected decision with zero facts', async () => {
    const f = await fixture('proof-drift-' + crypto.randomUUID());
    const facts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
      async () => ({ 'test.ready': true })
    );
    await admin.query(
      'UPDATE staff_assignments SET revoked_at = clock_timestamp(), revoked_by_account_id = $2 WHERE id = $1',
      [f.publication.reviewer.assignmentId, f.publication.reviewer.accountId]
    );

    await expect(evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        familyId: f.familyId,
        caseId: f.caseId,
        definition: {
          id: f.definitionId,
          version: f.version,
          contentHash: f.contentHash,
        },
        consideredDefinitions: [],
      },
      { ...passAdapters, resolveProtectedFacts: facts },
      f.publication.createLedger(),
      exactPackage
    )).rejects.toThrow('PROFESSIONAL_PUBLICATION_USE_DENIED');
    expect(facts).not.toHaveBeenCalled();

    const positiveAudit = await admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM business_audit_events " +
        "WHERE family_id=$1 AND resource_type='INTERVENTION_DEFINITION' " +
        "AND resource_id=$2 AND metadata->>'allowed'='true'",
      [f.familyId, f.definitionId]
    );
    expect(positiveAudit.rows[0]!.count).toBe('0');
  });

  it('blocks the same proof identity under a different final reviewer Staff binding', async () => {
    const f = await fixture('staff-binding-drift-' + crypto.randomUUID());
    const facts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
      async () => ({ 'test.ready': true })
    );
    const rebound = f.publication.createLedger({
      qualification: {
        ...f.publication.qualification,
        staffAssignmentRef: crypto.randomUUID(),
      },
    });

    await expect(evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        familyId: f.familyId,
        caseId: f.caseId,
        definition: {
          id: f.definitionId,
          version: f.version,
          contentHash: f.contentHash,
        },
        consideredDefinitions: [],
      },
      { ...passAdapters, resolveProtectedFacts: facts },
      rebound,
      exactPackage
    )).rejects.toMatchObject({
      code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
      reason: 'PROTECTED_USE_QUALIFICATION_MISMATCH',
    });
    expect(facts).not.toHaveBeenCalled();
  });

  it('FR-049 blocks Case -> SAFETY_HOLD committed while eligibility is waiting on current Case authority', async () => {
    const f = await fixture('case-race-' + crypto.randomUUID());
    const writer = await admin.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(
        "UPDATE cases SET status='SAFETY_HOLD', version=version+1, updated_at=now() WHERE id=$1",
        [f.caseId]
      );

      const eligibility = evaluateCurrentInterventionEligibility(
        appDb,
        {
          actor: { accountId: f.manager.accountId, personId: f.manager.personId },
          familyId: f.familyId,
          caseId: f.caseId,
          definition: {
            id: f.definitionId,
            version: f.version,
            contentHash: f.contentHash,
          },
          consideredDefinitions: [],
        },
        passAdapters,
        ledgerFor(f),
        exactPackage
      );
      await expectEligibilityStillWaiting(eligibility);
      await writer.query('COMMIT');

      const result = await eligibility;
      expect(result.allowed).toBe(false);
      expect(result.reasonCodes).toContain('CASE_NOT_CURRENT');
      expect(result.safetyResult).toBe('BLOCK');
      expect(result.caseRevision).toBeGreaterThan(1);
    } catch (error) {
      await writer.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      writer.release();
    }
  });

  it('AS-031 material Formulation correction/supersession cannot leave old eligibility authoritative', async () => {
    const f = await fixture('formulation-race-' + crypto.randomUUID());
    const writer = await admin.connect();
    try {
      await writer.query('BEGIN');
      const current = await writer.query<{ id: string }>(
        "SELECT id FROM problem_formulations WHERE case_id=$1 AND status<>'SUPERSEDED' FOR UPDATE",
        [f.caseId]
      );
      const currentId = current.rows[0]!.id;
      await writer.query(
        "UPDATE problem_formulations SET status='SUPERSEDED', updated_at=now() WHERE id=$1",
        [currentId]
      );
      await writer.query(
        "INSERT INTO problem_formulations " +
          "(family_id,case_id,version,status,primary_problem,key_factors,evidence_refs," +
          "unknowns,conflicts,scene_fit,alternative_explanations,reassessment_conditions," +
          "exit_conditions,user_response,confirmed_by_person_id,confirmed_at,dependency_refs," +
          "supersedes_version) " +
          "SELECT family_id,case_id,version+1,'PRESENTED'," +
          "jsonb_build_object('text','Materially corrected formulation'),key_factors," +
          "evidence_refs,unknowns,conflicts,scene_fit,alternative_explanations," +
          "reassessment_conditions,exit_conditions,NULL,NULL,NULL,dependency_refs,version " +
          "FROM problem_formulations WHERE id=$1",
        [currentId]
      );

      const eligibility = evaluateCurrentInterventionEligibility(
        appDb,
        {
          actor: { accountId: f.manager.accountId, personId: f.manager.personId },
          familyId: f.familyId,
          caseId: f.caseId,
          definition: {
            id: f.definitionId,
            version: f.version,
            contentHash: f.contentHash,
          },
          consideredDefinitions: [],
        },
        passAdapters,
        ledgerFor(f),
        exactPackage
      );
      await expectEligibilityStillWaiting(eligibility);
      await writer.query('COMMIT');

      const result = await eligibility;
      expect(result.allowed).toBe(false);
      expect(result.reasonCodes).toContain('FORMULATION_MISSING_OR_STALE');
      expect(result.formulationVersion === null || result.formulationVersion === 2).toBe(true);
    } catch (error) {
      await writer.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      writer.release();
    }
  });

  it.each([
    ['sleepImpact', false],
    ['noSleepImpact', false],
    ['studyImpact', true],
  ] as const)('uses only undisputed evidence from a confirmed assessment for %s', async (ref, allowed) => {
    const f = await fixture('report-conflict-' + crypto.randomUUID(), {
      requiredAssessmentReport: ref,
    });
    const result = await evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        familyId: f.familyId,
        caseId: f.caseId,
        definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
        consideredDefinitions: [],
      },
      passAdapters,
      ledgerFor(f),
      exactPackage
    );
    expect(result.reasonCodes).not.toContain('FORMULATION_MISSING_OR_STALE');
    expect(result.allowed).toBe(allowed);
    if (!allowed) expect(result.reasonCodes).toContain('EVIDENCE_MISSING_OR_UNKNOWN');
  });

  it('FR-049 required Evidence supersession commit cannot cross a positive eligibility decision', async () => {
    const f = await fixture('evidence-race-' + crypto.randomUUID(), {
      requiredAssertion: true,
    });
    expect(f.evidenceAssertionId).not.toBeNull();
    const evidenceId = f.evidenceAssertionId!;
    const writer = await admin.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(
        "INSERT INTO assertions " +
          "(family_id,case_id,subject_person_id,source_kind,source_person_id," +
          "source_message_id,occurred_time_state,occurred_at,valid_from,valid_until," +
          "confirmation_status,supersedes_id,kind,content) " +
          "SELECT family_id,case_id,subject_person_id,source_kind,source_person_id," +
          "source_message_id,occurred_time_state,occurred_at,valid_from,valid_until," +
          "confirmation_status,id,kind,'Corrected authoritative evidence' " +
          "FROM assertions WHERE id=$1",
        [evidenceId]
      );
      await writer.query(
        "UPDATE problem_formulations SET review_state='NEEDS_REVIEW', updated_at=now() " +
          "WHERE case_id=$1 AND status<>'SUPERSEDED' AND review_state='CURRENT' " +
          "AND dependency_refs @> $2::jsonb",
        [
          f.caseId,
          JSON.stringify([
            {
              type: 'EVIDENCE',
              evidence: { type: 'ASSERTION', id: evidenceId.toLowerCase() },
            },
          ]),
        ]
      );

      const eligibility = evaluateCurrentInterventionEligibility(
        appDb,
        {
          actor: { accountId: f.manager.accountId, personId: f.manager.personId },
          familyId: f.familyId,
          caseId: f.caseId,
          definition: {
            id: f.definitionId,
            version: f.version,
            contentHash: f.contentHash,
          },
          consideredDefinitions: [],
        },
        passAdapters,
        ledgerFor(f),
        exactPackage
      );
      await expectEligibilityStillWaiting(eligibility);
      await writer.query('COMMIT');

      const result = await eligibility;
      expect(result.allowed).toBe(false);
      expect(result.reasonCodes).toContain('FORMULATION_MISSING_OR_STALE');
      expect(result.reasonCodes).toContain('EVIDENCE_MISSING_OR_UNKNOWN');
    } catch (error) {
      await writer.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      writer.release();
    }
  });

  it('FR-049 Scene package binding revision committed during eligibility is re-read before decision', async () => {
    const f = await fixture('package-race-' + crypto.randomUUID());
    const writer = await admin.connect();
    try {
      await writer.query('BEGIN');
      const revised = await casRecordSceneNodeProgress(writer, {
        caseId: f.caseId,
        nodeCode: 'A1001',
        scenePackageVersion: 'v1',
        expectedRevision: 1,
        branchReasonCodes: [],
        inputRefs: [],
        outputRefs: [],
      });
      expect(revised?.revision).toBe(2);

      const eligibility = evaluateCurrentInterventionEligibility(
        appDb,
        {
          actor: { accountId: f.manager.accountId, personId: f.manager.personId },
          familyId: f.familyId,
          caseId: f.caseId,
          definition: {
            id: f.definitionId,
            version: f.version,
            contentHash: f.contentHash,
          },
          consideredDefinitions: [],
        },
        passAdapters,
        ledgerFor(f),
        exactPackage
      );
      await expectEligibilityStillWaiting(eligibility);
      await writer.query('COMMIT');

      const result = await eligibility;
      expect(result.allowed).toBe(true);
      expect(result.scenePackageVersion).toBe('v1');
      expect(result.dependencyRevisionRefs).toContain('PACKAGE:v1:r2');
      expect(result.dependencyRevisionRefs).not.toContain('PACKAGE:v1:r1');
    } catch (error) {
      await writer.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      writer.release();
    }
  });

  it('serializes exact package inclusion consumption before concurrent supersession and blocks every later use', async () => {
    const f = await fixture('package-supersede-' + crypto.randomUUID());
    let enteredResolve!: () => void;
    let releaseResolve!: () => void;
    const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
    const release = new Promise<void>((resolve) => { releaseResolve = resolve; });
    const blockingPackage: DigitalUseInterventionInclusionProvider = {
      async resolve(input) {
        enteredResolve();
        await release;
        return { status: 'INCLUDED', inclusion: input };
      },
    };

    const eligibilityPromise = evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        familyId: f.familyId,
        caseId: f.caseId,
        definition: {
          id: f.definitionId,
          version: f.version,
          contentHash: f.contentHash,
        },
        consideredDefinitions: [],
      },
      passAdapters,
      ledgerFor(f),
      blockingPackage
    );

    await entered;

    let supersessionSettled = false;
    const supersessionPromise = supersedeInterventionDefinition(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        definition: {
          id: f.definitionId,
          version: f.version,
          contentHash: f.contentHash,
          expectedRevision: 1,
        },
        approvalScope: 'DIGITAL_USE',
        idempotencyKey: 's16-package-supersede-' + crypto.randomUUID(),
      },
      TEST_ONLY_QUALIFICATION_PROVIDER
    ).finally(() => {
      supersessionSettled = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(supersessionSettled).toBe(false);

    releaseResolve();
    const [beforeSupersede, superseded] = await Promise.all([
      eligibilityPromise,
      supersessionPromise,
    ]);
    expect(beforeSupersede.allowed).toBe(true);
    expect(superseded.state).toBe('SUPERSEDED');

    const afterSupersede = await evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        familyId: f.familyId,
        caseId: f.caseId,
        definition: {
          id: f.definitionId,
          version: f.version,
          contentHash: f.contentHash,
        },
        consideredDefinitions: [],
      },
      passAdapters,
      ledgerFor(f),
      exactPackage
    );
    expect(afterSupersede.allowed).toBe(false);
    expect(afterSupersede.reasonCodes).toContain('DEFINITION_SUPERSEDED');
  });

  it('serializes exact package inclusion consumption before concurrent retirement and blocks every later use', async () => {
    const f = await fixture('package-retire-' + crypto.randomUUID());
    let enteredResolve!: () => void;
    let releaseResolve!: () => void;
    const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
    const release = new Promise<void>((resolve) => { releaseResolve = resolve; });
    const blockingPackage: DigitalUseInterventionInclusionProvider = {
      async resolve(input) {
        enteredResolve();
        await release;
        return { status: 'INCLUDED', inclusion: input };
      },
    };
    const exactPackage: DigitalUseInterventionInclusionProvider = {
      async resolve(input) {
        return { status: 'INCLUDED', inclusion: input };
      },
    };
    const authority = f.publication.createLedger();

    const eligibilityPromise = evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        familyId: f.familyId,
        caseId: f.caseId,
        definition: {
          id: f.definitionId,
          version: f.version,
          contentHash: f.contentHash,
        },
        consideredDefinitions: [],
      },
      passAdapters,
      authority,
      blockingPackage
    );

    await entered;

    let retirementSettled = false;
    const retirementPromise = retireInterventionDefinition(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        definition: {
          id: f.definitionId,
          version: f.version,
          contentHash: f.contentHash,
          expectedRevision: 1,
        },
        approvalScope: 'DIGITAL_USE',
        idempotencyKey: 's16-package-retire-' + crypto.randomUUID(),
      },
      TEST_ONLY_QUALIFICATION_PROVIDER
    ).finally(() => {
      retirementSettled = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(retirementSettled).toBe(false);

    releaseResolve();
    const [beforeRetire, retired] = await Promise.all([
      eligibilityPromise,
      retirementPromise,
    ]);
    expect(beforeRetire.allowed).toBe(true);
    expect(retired.state).toBe('RETIRED');

    const afterRetire = await evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        familyId: f.familyId,
        caseId: f.caseId,
        definition: {
          id: f.definitionId,
          version: f.version,
          contentHash: f.contentHash,
        },
        consideredDefinitions: [],
      },
      passAdapters,
      authority,
      exactPackage
    );
    expect(afterRetire.allowed).toBe(false);
    expect(afterRetire.reasonCodes).toContain('DEFINITION_RETIRED');
  });


  it('commits a finite authorization window and rolls it back entirely when it expires during owner work', async () => {
    const f = await fixture('approval-expiry-race-' + crypto.randomUUID(), {
      applicableConditions: [{ fact_ref: 'test.expired', operator: 'EXISTS' }],
    });
    const positiveAuditCount = async () => {
      const { rows: [row] } = await admin.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM business_audit_events " +
          "WHERE family_id=$1 AND resource_type='INTERVENTION_DEFINITION' " +
          "AND resource_id=$2 AND metadata->>'allowed'='true'",
        [f.familyId, f.definitionId]
      );
      return row!.count;
    };
    const input = {
      actor: { accountId: f.manager.accountId, personId: f.manager.personId },
      familyId: f.familyId,
      caseId: f.caseId,
      definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
      consideredDefinitions: [],
    };

    const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
      async () => ({ 'test.expired': true })
    );
    const committed = await evaluateCurrentInterventionEligibility(
      appDb,
      input,
      { ...passAdapters, resolveProtectedFacts },
      f.publication.createLedger({
        qualification: { ...f.publication.qualification, validTo: new Date(Date.now() + 60_000).toISOString() },
      }),
      exactPackage
    );
    expect(committed.allowed).toBe(true);
    expect(resolveProtectedFacts).toHaveBeenCalledTimes(1);
    expect(await positiveAuditCount()).toBe('1');

    const expiredFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return { 'test.expired': true };
    });
    await expect(evaluateCurrentInterventionEligibility(
      appDb,
      input,
      { ...passAdapters, resolveProtectedFacts: expiredFacts },
      f.publication.createLedger({
        qualification: { ...f.publication.qualification, validTo: new Date(Date.now() + 4_000).toISOString() },
      }),
      exactPackage
    )).rejects.toMatchObject({
      code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
      reason: 'PROTECTED_USE_TIME_INVALID',
    });
    expect(expiredFacts).toHaveBeenCalledTimes(1);
    expect(await positiveAuditCount()).toBe('1');
  }, 30_000);

  it.each([true, false])('binds empty or unneeded facts to the control Owner window (refs=%s)', async hasRefs => {
    const f = await fixture('control-window-' + crypto.randomUUID(), {
      applicableConditions: hasRefs ? [{ fact_ref: 'test.missing', operator: 'EXISTS' }] : [],
    });
    const input = {
      actor: { accountId: f.manager.accountId, personId: f.manager.personId },
      familyId: f.familyId,
      caseId: f.caseId,
      definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
    };
    const countAudit = async () => (await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM business_audit_events
        WHERE family_id=$1 AND resource_id=$2
          AND event_type IN ('INTERVENTION_ELIGIBILITY_EVALUATED', 'INTERVENTION_ELIGIBILITY_BLOCKED')`,
      [f.familyId, f.definitionId],
    )).rows[0]!.n;
    const { rows: [clock] } = await admin.query<{ live: Date; expired: Date }>(
      "SELECT clock_timestamp()+interval '60 seconds' AS live, clock_timestamp()-interval '1 second' AS expired",
    );
    const readFacts = vi.fn(async () => ({}));
    const evaluate = (deadline: Date) => evaluateCurrentInterventionEligibility(
      appDb, input,
      { ...passAdapters, resolveProtectedFacts: readFacts,
        async resolveFactReadWindow() { return { validUntil: deadline.toISOString() }; } },
      f.publication.createLedger(), exactPackage,
    );
    expect(await countAudit()).toBe(0);
    expect((await evaluate(clock!.live)).allowed).toBe(!hasRefs);
    expect(await countAudit()).toBe(1);
    expect(readFacts).toHaveBeenCalledTimes(hasRefs ? 1 : 0);
    await expect(evaluate(clock!.expired)).rejects.toMatchObject({ reason: 'PROTECTED_USE_TIME_INVALID' });
    expect(await countAudit()).toBe(1);
    expect(readFacts).toHaveBeenCalledTimes(hasRefs ? 2 : 0);
    if (!hasRefs) {
      const evaluateWindow = (resolveFactReadWindow: InterventionEligibilityOwnerAdapters['resolveFactReadWindow']) =>
        evaluateCurrentInterventionEligibility(
          appDb, input, { ...passAdapters, resolveProtectedFacts: readFacts, resolveFactReadWindow },
          f.publication.createLedger(), exactPackage,
        );
      expect((await evaluateWindow(async () => ({ validUntil: null }))).allowed).toBe(true);
      expect(await countAudit()).toBe(2);
      await expect(evaluateWindow(undefined)).rejects.toMatchObject({ reason: 'PROTECTED_USE_SOURCE_UNAVAILABLE' });
      await expect(evaluateWindow(async () => null)).rejects.toMatchObject({ reason: 'PROTECTED_USE_SOURCE_UNAVAILABLE' });
      await expect(evaluateWindow(async () => ({ validUntil: 'invalid' })))
        .rejects.toMatchObject({ reason: 'PROTECTED_USE_TIME_INVALID' });
      expect(await countAudit()).toBe(2);
      expect(readFacts).not.toHaveBeenCalled();
    }
  });

  it('blocks when exact Approval expires during package await before the final decision boundary', async () => {
    // A real persisted approval validity window (evidence effective_to) is
    // finite: it authorizes work while live, and expiry during an awaited
    // owner step rolls the entire transaction back before a positive commits.
    const f = await fixture('approval-finish-' + crypto.randomUUID(), {
      applicableConditions: [{ fact_ref: 'test.approval', operator: 'EXISTS' }],
      approvalEffectiveToMs: 6_000,
    });
    const resolveProtectedFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
      async () => ({ 'test.approval': true })
    );
    const committed = await evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: f.manager.accountId, personId: f.manager.personId },
        familyId: f.familyId,
        caseId: f.caseId,
        definition: { id: f.definitionId, version: f.version, contentHash: f.contentHash },
        consideredDefinitions: [],
      },
      { ...passAdapters, resolveProtectedFacts },
      f.publication.createLedger(),
      exactPackage
    );
    expect(committed.allowed).toBe(true);
    expect(resolveProtectedFacts).toHaveBeenCalledTimes(1);

    const expiring = await fixture('approval-expire-' + crypto.randomUUID(), {
      applicableConditions: [{ fact_ref: 'test.approval', operator: 'EXISTS' }],
      approvalEffectiveToMs: 3_000,
    });
    const expiringFacts = vi.fn<NonNullable<InterventionEligibilityOwnerAdapters['resolveProtectedFacts']>>(
      async () => ({ 'test.approval': true })
    );
    const packageAwait = vi.fn<DigitalUseInterventionInclusionProvider['resolve']>(async (query) => {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return exactPackage.resolve(query);
    });

    await expect(evaluateCurrentInterventionEligibility(
      appDb,
      {
        actor: { accountId: expiring.manager.accountId, personId: expiring.manager.personId },
        familyId: expiring.familyId,
        caseId: expiring.caseId,
        definition: {
          id: expiring.definitionId,
          version: expiring.version,
          contentHash: expiring.contentHash,
        },
        consideredDefinitions: [],
      },
      { ...passAdapters, resolveProtectedFacts: expiringFacts },
      expiring.publication.createLedger(),
      { resolve: packageAwait }
    )).rejects.toMatchObject({
      code: 'INTERVENTION_PROTECTED_USE_UNAVAILABLE',
      reason: 'PROTECTED_USE_TIME_INVALID',
    });
    expect(packageAwait).toHaveBeenCalledTimes(1);

    const positiveAudit = await admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM business_audit_events " +
        "WHERE family_id=$1 AND resource_type='INTERVENTION_DEFINITION' " +
        "AND resource_id=$2 AND metadata->>'allowed'='true'",
      [expiring.familyId, expiring.definitionId]
    );
    expect(positiveAudit.rows[0]!.count).toBe('0');
  }, 30_000);

  it('waits for the existing Participation owner withdrawal and never emits a stale-positive eligibility audit', async () => {
    const f = await fixture('participation-withdraw-race-' + crypto.randomUUID(), {
      requiredParticipation: true,
    });
    expect(f.participationId).not.toBeNull();

    const ownerAwareAdapters: InterventionEligibilityOwnerAdapters = {
      ...passAdapters,
      resolveParticipation: productionInterventionOwnerAdapters.resolveParticipation,
    };

    const writer = await admin.connect();
    let committed = false;
    try {
      await writer.query('BEGIN');
      const withdrawn = await withdrawParticipationOwner(writer, f.participationId!);
      expect(withdrawn?.state).toBe('WITHDRAWN');

      const eligibility = evaluateCurrentInterventionEligibility(
        appDb,
        {
          actor: { accountId: f.manager.accountId, personId: f.manager.personId },
          familyId: f.familyId,
          caseId: f.caseId,
          definition: {
            id: f.definitionId,
            version: f.version,
            contentHash: f.contentHash,
          },
          consideredDefinitions: [],
        },
        ownerAwareAdapters,
        ledgerFor(f),
        exactPackage
      );

      // A stale plain SELECT would observe the old ACTIVE row and finish here.
      // The authoritative owner lock must instead wait for the withdrawal.
      await expectEligibilityStillWaiting(eligibility);
      await writer.query('COMMIT');
      committed = true;

      const result = await eligibility;
      expect(result.allowed).toBe(false);
      expect(result.reasonCodes).toContain('PARTICIPATION_BLOCK');

      const positiveAudit = await admin.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM business_audit_events " +
          "WHERE family_id=$1 AND resource_type='INTERVENTION_DEFINITION' " +
          "AND resource_id=$2 AND metadata->>'allowed'='true'",
        [f.familyId, f.definitionId]
      );
      expect(positiveAudit.rows[0]!.count).toBe('0');

      const blockedAudit = await admin.query<{
        event_type: string;
        metadata: Record<string, unknown>;
      }>(
        "SELECT event_type,metadata FROM business_audit_events " +
          "WHERE family_id=$1 AND resource_type='INTERVENTION_DEFINITION' " +
          "AND resource_id=$2 ORDER BY occurred_at DESC,id DESC LIMIT 1",
        [f.familyId, f.definitionId]
      );
      expect(blockedAudit.rows[0]!.event_type).toBe('INTERVENTION_ELIGIBILITY_BLOCKED');
      expect(blockedAudit.rows[0]!.metadata).toMatchObject({ allowed: false });
    } finally {
      if (!committed) await writer.query('ROLLBACK').catch(() => undefined);
      writer.release();
    }
  });

});
