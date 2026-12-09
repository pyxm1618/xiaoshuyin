import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import {
  commandHeaders,
  createFamily,
  createMember,
  loginWithLabel,
  type LoginResult,
} from '../setup/api.js';
import { createCase } from '../setup/participation.js';
import {
  publishDigitalUseAssessmentPolicy,
  publishFamilyMemoryTechnicalPolicy,
} from './family-memory-technical-scope.js';

export interface FamilyMemoryOwnerSource {
  readonly manager: LoginResult;
  readonly familyId: string;
  readonly caseId: string;
  readonly targetPersonId: string;
  readonly scene: Record<string, unknown>;
  readonly assertionId: string;
  readonly sourceContent: string;
  readonly eventId: string;
  readonly scenePackageVersion: string;
  readonly nodeRevision: number;
}

export interface CreateOwnerSourceOptions {
  readonly sleepImpacted?: boolean;
  readonly sleepState?: 'KNOWN' | 'UNKNOWN' | 'NOT_COLLECTED' | 'DECLINED' | 'NOT_APPLICABLE';
  readonly publishMemoryPolicy?: boolean;
}

function a1001Response(impact: boolean) {
  return {
    devices: ['PHONE'],
    purposeDurations: {
      learningResearchHomework: { state: 'KNOWN', minutesPerDay: 30, certainty: 'ESTIMATE' },
      necessaryContact: { state: 'KNOWN', minutesPerDay: 15, certainty: 'EXACT' },
      entertainmentGamingVideoSocialNonLearning: {
        state: 'KNOWN',
        minutesPerDay: 90,
        certainty: 'ESTIMATE',
      },
    },
    functionalImpact: {
      sleep: { state: 'KNOWN', impacted: impact },
      studyOrNecessaryAffairs: { state: 'KNOWN', impacted: false },
      realWorldActivityDisplacement: { state: 'KNOWN', impacted: false },
    },
  };
}

function unresolvedA1001Response(state: string) {
  const base = a1001Response(false);
  return {
    ...base,
    functionalImpact: {
      ...base.functionalImpact,
      sleep: { state },
    },
  };
}

export async function getScene(
  app: FastifyInstance,
  token: string,
  caseId: string
): Promise<any> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/v1/cases/${caseId}/scene`,
    headers: { authorization: `Bearer ${token}` },
  });
  if (response.statusCode !== 200) {
    throw new Error(`scene read failed: ${response.statusCode} ${response.body}`);
  }
  return response.json();
}

/**
 * Drive the real 012 A1001 owner: authenticated adult manager, fictional
 * MINOR_14_17 target, Case/initial message/Assessment, then the actual scene
 * response command. IDs are observed from the owner-created rows, never
 * fabricated.
 */
export async function createA1001OwnerSource(
  app: FastifyInstance,
  admin: pg.Pool,
  migrator: pg.Client | pg.Pool,
  label: string,
  options: CreateOwnerSourceOptions = {}
): Promise<FamilyMemoryOwnerSource> {
  await publishDigitalUseAssessmentPolicy(migrator);
  if (options.publishMemoryPolicy) {
    await publishFamilyMemoryTechnicalPolicy(migrator);
  }

  const manager = await loginWithLabel(app, `fm-${label}`);
  const family = await createFamily(app, manager.token, `fm-${label}`);
  if (family.statusCode !== 201) {
    throw new Error(`family create failed: ${family.statusCode} ${family.body}`);
  }
  const familyId = family.json().id as string;

  const child = await createMember(app, manager.token, familyId, `fm-target-${label}`, {
    ageBand: 'MINOR_14_17',
    ageBandSource: 'OTHER_MEMBER_RELAY',
  });
  if (child.statusCode !== 201) {
    throw new Error(`member create failed: ${child.statusCode} ${child.body}`);
  }
  const targetPersonId = child.json().personId as string;

  const kase = await createCase(app, manager.token, `fm-${label}`);
  if (kase.statusCode !== 201) {
    throw new Error(`case create failed: ${kase.statusCode} ${kase.body}`);
  }
  const caseId = kase.json().id as string;

  const message = await app.inject({
    method: 'POST',
    url: `/api/v1/cases/${caseId}/messages`,
    headers: commandHeaders(manager.token, `fm-msg-${label}`),
    payload: { content: 'Digital use is disrupting current family routines.' },
  });
  if (message.statusCode !== 201) {
    throw new Error(`message create failed: ${message.statusCode} ${message.body}`);
  }

  const start = await app.inject({
    method: 'POST',
    url: `/api/v1/cases/${caseId}/assessments`,
    headers: commandHeaders(manager.token, `fm-start-${label}`),
    payload: { expectedCaseVersion: kase.json().version, targetPersonId },
  });
  if (start.statusCode !== 200) {
    throw new Error(`assessment start failed: ${start.statusCode} ${start.body}`);
  }

  const scene = await getScene(app, manager.token, caseId);
  const node = (scene.nodes as any[]).find((item) => item.nodeCode === 'A1001');
  if (!node) throw new Error('A1001 node not materialized');

  const sleepState = options.sleepState ?? 'KNOWN';
  const response =
    sleepState === 'KNOWN'
      ? a1001Response(options.sleepImpacted ?? true)
      : unresolvedA1001Response(sleepState);

  const completed = await app.inject({
    method: 'POST',
    url: `/api/v1/cases/${caseId}/scene/nodes/A1001/responses`,
    headers: commandHeaders(manager.token, `fm-a1001-${label}`),
    payload: {
      targetPersonId,
      expectedCaseVersion: scene.caseVersion,
      expectedNodeRevision: node.revision,
      expectedScenePackageVersion: scene.scenePackageVersion,
      response,
    },
  });
  if (completed.statusCode !== 200) {
    throw new Error(`A1001 response failed: ${completed.statusCode} ${completed.body}`);
  }

  const { rows: assertions } = await admin.query<{ id: string; content: string }>(
    `SELECT a.id, a.content
       FROM assertions a
      WHERE a.case_id = $1
        AND a.subject_person_id = $2
        AND a.source_person_id = $3
        AND a.content LIKE 'DUA:v1:a1001.impact.sleep:%'
        AND NOT EXISTS (SELECT 1 FROM assertions successor WHERE successor.supersedes_id = a.id)
      ORDER BY a.recorded_at DESC, a.id DESC`,
    [caseId, targetPersonId, manager.personId]
  );
  if (assertions.length !== 1) {
    throw new Error(`expected exactly one current A1001 sleep assertion, got ${assertions.length}`);
  }
  const source = assertions[0]!;

  const { rows: events } = await admin.query<{ id: string; metadata: any }>(
    `SELECT e.id, e.metadata
       FROM case_events e
      WHERE e.family_id = $1
        AND e.case_id = $2
        AND e.event_type = 'CASE_DIGITAL_USE_NODE_COMPLETED'
        AND e.metadata->>'nodeCode' = 'A1001'
        AND e.metadata->'outputRefs' @> jsonb_build_array(
          jsonb_build_object('type', 'ASSERTION', 'id', $3::text)
        )
      ORDER BY e.occurred_at DESC, e.id DESC`,
    [familyId, caseId, source.id]
  );
  if (events.length !== 1) {
    throw new Error(`expected exactly one A1001 completion event, got ${events.length}`);
  }

  return {
    manager,
    familyId,
    caseId,
    targetPersonId,
    scene,
    assertionId: source.id,
    sourceContent: source.content,
    eventId: events[0]!.id,
    scenePackageVersion: String(events[0]!.metadata.scenePackageVersion),
    nodeRevision: Number(events[0]!.metadata.nodeRevision),
  };
}
