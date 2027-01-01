/**
 * Digital Use node content delivery — the minimum registered content surface.
 *
 * Only content that already exists in the frozen product Authority is served.
 * Nodes whose questions/options are professional questionnaire content are not
 * reconstructed here; they fail closed with the exact missing content list.
 */
import {
  A3000_SELF_ASSESSMENT_CONTENT_V2,
  FAMILY_ALLIANCE_CONTENT_NODE_CODES,
  FAMILY_ALLIANCE_CONTENT_VERSION,
  resolveFamilyAllianceContent,
  type FamilyAllianceContentNodeCode,
} from './family-alliance-content.js';

import {
  PHONE_USE_CONTRACT_CONTENT_VERSION,
  PHONE_USE_CONTRACT_QUIZ,
} from './phone-use-contract-content.js';

const CONTRACT_COMPREHENSION_QUIZ = Object.freeze({
  preparationSectionHeading: '## 制订手机使用合约的准备工作',
  items: Object.freeze(PHONE_USE_CONTRACT_QUIZ.map(({ id, statement }) =>
    Object.freeze({ id, statement })
  )),
  options: Object.freeze([
    Object.freeze({ value: true, label: '对' }),
    Object.freeze({ value: false, label: '错' }),
  ]),
});

const CONTRACT_COMPREHENSION_CONTENT: DigitalUseAvailableNodeContent = Object.freeze({
  nodeCode: 'A4001',
  contentVersion: PHONE_USE_CONTRACT_CONTENT_VERSION,
  availability: 'AVAILABLE',
  authorityKind: 'PRODUCT_FROZEN',
  provenance: Object.freeze({
    authorityDocument: 'Docs/V1产品需求.md',
    authorityDocumentVersion: 'v3.9',
    sourceBlob: '139cbe39153fcc5303b46a9d0f2b77e37a547030',
    sectionHeading: '### E. A4001 contract comprehension',
    contentVersion: PHONE_USE_CONTRACT_CONTENT_VERSION,
  }),
  body: [
    '如果你购买电话或者手机上网服务，你会和通信商签一份合约。当你允许孩子拥有第一部手机的时候，你应该和孩子签订一份手机使用合约。',
    '不同的是，你和通信商的合约里面所有的条款都是由通信商制订的，你能做的只是表达同意或者不同意',
    '而当你和孩子签订一份手机使用合约的时候，你完全可以邀请孩子一起来指定条款。',
    '如果你的孩子使用手机已经有一段时间了，甚至已经出现了一些不太好的行为，或者已经养成了一些不良习惯，你仍然可以和他一起签订一份手机使用合约，为时不晚。',
    '你需要做的就是和孩子一起来制订这份合约的条款。如果你有几个孩子，那么你需要和每一个孩子分别签订合约。',
    '如果你已经跟孩子签订过类似的“合同”，但是没有执行下去，那么大概率是因为你没有邀请孩子一起来制订合约的条款。',
    '接下来请回答 5 道正误判断题。',
  ].join('\n\n'),
  question: null,
  quiz: CONTRACT_COMPREHENSION_QUIZ,
});

export const DIGITAL_USE_NODE_CONTENT_VERSION = 'digital-use-node-content-v1' as const;
export const DIGITAL_USE_TARGET_CATALOG_VERSION = 'family-alliance-target-catalog-v1' as const;

export const DIGITAL_USE_PRODUCT_AUTHORITY = Object.freeze({
  authorityDocument: 'Docs/V1产品需求.md',
  authorityDocumentVersion: 'v3.9',
  // Registration snapshot; later Authority revisions must not re-point it silently.
  sourceBlob: '379cb8cfb377924cd21ccfe55baa5aecdf207f5e',
  sectionHeading: '## 目标清单',
});

export const DIGITAL_USE_TARGET_OPTIONS = Object.freeze([
  Object.freeze({ code: 'SLEEP', displayName: '改善睡眠', mandatoryBasis: '无（可选项）' }),
  Object.freeze({ code: 'EXERCISE', displayName: '运动', mandatoryBasis: '无（可选项）' }),
  Object.freeze({ code: 'HOBBIES', displayName: '兴趣爱好', mandatoryBasis: '无（可选项）' }),
  Object.freeze({ code: 'CHORES', displayName: '家务', mandatoryBasis: '无（可选项）' }),
  Object.freeze({ code: 'FAMILY_GATHERING', displayName: '家庭聚会', mandatoryBasis: '无（可选项）' }),
  Object.freeze({ code: 'OUTDOOR_ACTIVITY', displayName: '外出活动', mandatoryBasis: '无（可选项）' }),
  Object.freeze({
    code: 'EMOTION_REGULATION_1',
    displayName: '情绪调节技能1',
    mandatoryBasis: '01002B / 01002C 时必选',
  }),
  Object.freeze({
    code: 'TIME_MANAGEMENT',
    displayName: '时间管理技能',
    mandatoryBasis: '01003B / 01003C / 01003D / 01003E / 01003F 时必选（V1 保留）',
  }),
  Object.freeze({
    code: 'FAMILY_RELATIONSHIP',
    displayName: '家庭关系',
    mandatoryBasis: '01003D / 01003E / 01003F 时必选',
  }),
  Object.freeze({
    code: 'EMOTION_REGULATION_2',
    displayName: '情绪调节技能2',
    mandatoryBasis: '01002D / 01002E / 01002F 时必选',
  }),
] as const);

export type DigitalUseTargetOption = (typeof DIGITAL_USE_TARGET_OPTIONS)[number];
export type DigitalUseTargetOptionCode = DigitalUseTargetOption['code'];

export const DIGITAL_USE_TARGET_SELECTION_CONTENT = Object.freeze({
  nodeCode: 'A3002' as const,
  contentVersion: DIGITAL_USE_NODE_CONTENT_VERSION,
  availability: 'AVAILABLE' as const,
  authorityKind: 'PRODUCT_FROZEN' as const,
  provenance: Object.freeze({
    ...DIGITAL_USE_PRODUCT_AUTHORITY,
    contentVersion: FAMILY_ALLIANCE_CONTENT_VERSION,
  }),
  body: null,
  question: Object.freeze({
    text: '目标清单以选项的方式列举出来供用户选择，其中有一些是可选项，有一些是必选项，必选项的依据是用户前面的测评结果（用户标签）',
    selection: 'MULTI' as const,
    submissionKind: 'TARGET_SELECTION' as const,
    minSelections: 0,
    maxSelections: 10,
    options: Object.freeze(
      DIGITAL_USE_TARGET_OPTIONS.map((option) =>
        Object.freeze({ value: option.code, label: option.displayName })
      )
    ),
  }),
});

// The original purpose paragraph from the same registered product snapshot.
// Keep the exported v1 asset (and all target-selection command semantics) intact.
const A3002_CONTENT_VERSION = 'digital-use-a3002-content-v2' as const;
const A3002_TARGET_SELECTION_CONTENT_V2 = Object.freeze({
  ...DIGITAL_USE_TARGET_SELECTION_CONTENT,
  contentVersion: A3002_CONTENT_VERSION,
  provenance: Object.freeze({
    ...DIGITAL_USE_TARGET_SELECTION_CONTENT.provenance,
    contentVersion: A3002_CONTENT_VERSION,
  }),
  body: "目标清单的作用：\n\n分析孩子“过度使用手机”这一行为背后的心理需求、动机和获益，在满足心理需求的前提下进行“行为”的替代，简单来说就是如果孩子不用手机，那么家长希望他在多余出来的这些时间做些什么",
});

// Family-facing triage content is bound to the frozen V1 table at registration.
const TRIAGE_CONTENT_VERSION = 'digital-use-family-triage-content-v1';
const TRIAGE_PROVENANCE = Object.freeze({
  authorityDocument: 'Docs/V1产品需求.md',
  authorityDocumentVersion: 'v3.9',
  sourceBlob: '139cbe39153fcc5303b46a9d0f2b77e37a547030',
  contentVersion: TRIAGE_CONTENT_VERSION,
});

const A1001_CONTENT_VERSION = 'digital-use-a1001-product-facts-v1';
const A1001_PRODUCT_BINDING = Object.freeze({
  authorityDocument: 'Docs/V1产品需求.md',
  authorityDocumentVersion: 'v3.9',
  sourceBlob: '139cbe39153fcc5303b46a9d0f2b77e37a547030',
  sectionHeading: '原始需求正文镜像 / A1001',
  contentVersion: A1001_CONTENT_VERSION,
});
const A1001_PRODUCT_FACTS: DigitalUseAvailableNodeContent = Object.freeze({
  nodeCode: 'A1001',
  contentVersion: A1001_CONTENT_VERSION,
  availability: 'AVAILABLE',
  authorityKind: 'PRODUCT_FROZEN',
  provenance: A1001_PRODUCT_BINDING,
  body: '你好，我们先了解一下孩子的数字设备使用情况。请告诉我们孩子现在用哪些数字设备；也可以填写你了解的孩子年龄。请分别填写最近两周平均每天用于学习、查资料或作业，必要联系，以及娱乐、游戏、视频或社交等非学习活动的时间，并说明是否影响睡眠、学习或必要事务、日常线下活动。时长可以填估计值；不清楚或暂时不想回答的时长、影响项目，可以如实标明。若还不清楚用了哪些设备，可以先不提交，不必猜测。',
  question: null,
  missing: Object.freeze([]),
});

/** A finite product-source check, not a professional publication mechanism. */
function resolveA1001ProductFacts(binding: unknown): DigitalUseNodeContentDefinition {
  const value = typeof binding === 'object' && binding !== null && !Array.isArray(binding)
    ? binding as Record<string, unknown> : null;
  const keys = Object.keys(A1001_PRODUCT_BINDING);
  const sourceValid = value !== null && Object.keys(value).every(key => keys.includes(key)) &&
    keys.filter(key => key !== 'contentVersion').every(key =>
      value[key] === A1001_PRODUCT_BINDING[key as keyof typeof A1001_PRODUCT_BINDING]);
  const versionValid = value?.['contentVersion'] === A1001_CONTENT_VERSION &&
    A1001_PRODUCT_FACTS.contentVersion === A1001_CONTENT_VERSION;
  if (sourceValid && versionValid) return A1001_PRODUCT_FACTS;
  const authorityRef = 'Docs/V1产品需求.md 原始需求正文镜像 / A1001';
  const missing: DigitalUseMissingContentItem[] = [];
  if (!sourceValid) missing.push({
    contentKind: 'NODE_CONTENT_NOT_REGISTERED', authorityRef,
    reason: 'A1001产品事实的来源登记缺失、格式错误或与冻结出处不匹配。',
  });
  if (!versionValid) missing.push({
    contentKind: 'APPROVED_CONTENT_VERSION', authorityRef,
    reason: 'A1001产品事实内容版本缺失或与登记版本不匹配；这不是专业发布记录。',
  });
  return Object.freeze({
    nodeCode: 'A1001', contentVersion: A1001_CONTENT_VERSION,
    availability: 'UNAVAILABLE', authorityKind: null, provenance: null,
    body: null, question: null, missing: Object.freeze(missing),
  });
}

const GENERAL_ADVICE_INVITATION: DigitalUseAvailableNodeContent = Object.freeze({
  nodeCode: 'A2001',
  contentVersion: TRIAGE_CONTENT_VERSION,
  availability: 'AVAILABLE',
  authorityKind: 'PRODUCT_FROZEN',
  provenance: Object.freeze({ ...TRIAGE_PROVENANCE, sectionHeading: '原始需求正文镜像 / A2001' }),
  body: '综合考虑手机使用的用途、时长、功能影响、睡眠、情绪、家庭关系和冲突等信息，目前暂未发现需要干预手机使用的充分依据。您可以继续表达担忧，了解建议后仍然可以返回继续解决手机使用问题。',
  question: Object.freeze({
    text: '您想了解更多数字使用建议吗？',
    selection: 'SINGLE',
    submissionKind: 'CHOICE',
    minSelections: 1,
    maxSelections: 1,
    options: Object.freeze([Object.freeze({ value: 'GENERAL_ADVICE', label: '愿意去获得更多建议' })]),
  }),
  missing: Object.freeze([Object.freeze({
    contentKind: 'CLARIFICATION_STATE_UNAVAILABLE' as const,
    authorityRef: 'Docs/V1产品需求.md 原始需求正文镜像 / A2001',
    reason: '三个澄清选项仅在重问一次后仍无法判断意图时展示。当前没有可验证的重问记录。',
  })]),
});

const FURTHER_ASSESSMENT_CONTENT: DigitalUseAvailableNodeContent = Object.freeze({
  nodeCode: 'A2002',
  contentVersion: TRIAGE_CONTENT_VERSION,
  availability: 'AVAILABLE',
  authorityKind: 'PRODUCT_FROZEN',
  provenance: Object.freeze({ ...TRIAGE_PROVENANCE, sectionHeading: '原始需求正文镜像 / A2002' }),
  body: null,
  question: Object.freeze({
    text: '当前信息不足以用数字使用时长单独说明问题性质；家长可能还需要关注孩子其它方面的需求，建议做进一步评估。',
    selection: 'SINGLE',
    submissionKind: 'CHOICE',
    minSelections: 1,
    maxSelections: 1,
    options: Object.freeze([
      Object.freeze({ value: 'FURTHER_ASSESSMENT', label: '愿意做进一步评估' }),
      Object.freeze({ value: 'OTHER_CONTENT', label: '希望了解一些其他内容' }),
      Object.freeze({ value: 'CONTINUE_DIGITAL_USE', label: '坚持认为孩子使用手机有问题' }),
    ]),
  }),
});

const FAMILY_EXPECTATION_FIELDS = Object.freeze([
  Object.freeze({ key: 'expectedDuration', kind: 'DURATION_MINUTES_PER_DAY', label: '期待孩子使用手机的时间长度是多长' }),
  Object.freeze({ key: 'reason', kind: 'TEXT', label: '理由是什么？' }),
  Object.freeze({ key: 'priorMethods', kind: 'TEXT', label: '之前采取过什么样的方式来试图解决这个问题？' }),
  Object.freeze({ key: 'observedEffect', kind: 'TEXT', label: '效果' }),
  Object.freeze({ key: 'difficulties', kind: 'TEXT', label: '有什么困难？' }),
] as const);
const FAMILY_EXPECTATIONS_INTERVIEW = Object.freeze({
  fields: FAMILY_EXPECTATION_FIELDS,
  unresolvedStates: Object.freeze(['UNKNOWN', 'NOT_COLLECTED', 'DECLINED', 'NOT_APPLICABLE'] as const),
});

const FAMILY_EXPECTATIONS_CONTENT: DigitalUseAvailableNodeContent = Object.freeze({
  nodeCode: 'A2003',
  contentVersion: TRIAGE_CONTENT_VERSION,
  availability: 'AVAILABLE',
  authorityKind: 'PRODUCT_FROZEN',
  provenance: Object.freeze({ ...TRIAGE_PROVENANCE, sectionHeading: '原始需求正文镜像 / A2003' }),
  body: FAMILY_EXPECTATION_FIELDS.map((field) => field.label).join('\n'),
  interview: FAMILY_EXPECTATIONS_INTERVIEW,
  question: null,
});

/**
 * Target-definition pages. Each target's A30x0 page text is transcribed
 * verbatim from the frozen product Authority section for that target; nodes
 * whose section has no narrative body keep `body: null` and still carry the
 * section provenance.
 */
const TARGET_PAGE_CONTENT: Readonly<
  Record<string, { readonly sectionHeading: string; readonly body: string | null }>
> = Object.freeze({
  A3010: Object.freeze({
    sectionHeading: '### 改善睡眠。',
    body:
      '如果孩子总是在深夜玩手机，或者是因为用手机造成写作业拖延，影响了入睡时间，那么家长应该在帮助孩子控制手机使用时间的同时帮助孩子改善睡眠。\n\n改善睡眠包括睡眠卫生教育和睡眠习惯养成两个部分。',
  }),
  A3020: Object.freeze({
    sectionHeading: '### 运动。',
    body:
      '对于成长中的孩子来说，建议每周进行中等强度的运动3-6次，每次30分钟以上。家长如果有时间，可以陪孩子一起运动。',
  }),
  A3040: Object.freeze({
    sectionHeading: '### 兴趣爱好。',
    body:
      '帮助孩子养成一些长期持续的兴趣爱好。使用手机不能作为一种兴趣爱好。有时候，兴趣爱好和运动可能重叠，那么把运动作为兴趣爱好也可以。可以让孩子上兴趣班，或者家长和孩子一起来培养兴趣爱好，如果孩子不愿意和家长一起，也可以让他独自探索自己的爱好。',
  }),
  A3050: Object.freeze({
    sectionHeading: '### 家务。',
    body: null,
  }),
  A3060: Object.freeze({
    sectionHeading: '### 家庭聚会。',
    body: '全家人一起参与的活动，座谈会、游戏等，可以每周一次或者每个月一次',
  }),
  A3070: Object.freeze({
    sectionHeading: '### 外出活动。',
    body:
      '旅游或者其他户外活动。旅游经常可以作为家长对孩子的奖励，其他的户外活动或者外出就餐，去游乐场或和电影院，可以是家长和孩子一起，或者孩子和他的同学或朋友一起',
  }),
  A3080: Object.freeze({
    sectionHeading: '**情绪调节1**',
    body:
      '这个任务要求家长和孩子配合一起来进行。适合家长和孩子之间偶尔有冲突，闹一些情绪，容易发脾气、冲动、不耐烦、焦虑等',
  }),
  A3090: Object.freeze({
    sectionHeading: '**时间管理。**',
    body: null,
  }),
  A3100: Object.freeze({
    sectionHeading: '### 家庭关系。',
    body: '这个任务要求家长和孩子配合一起来进行，适合由于手机的问题而导致亲子关系紧张的情形。',
  }),
  A3110: Object.freeze({
    sectionHeading: '### 情绪调节2. ',
    body:
      '这个任务要求家长和孩子配合一起来进行，适合比较严重的情绪问题，如焦虑、愤怒、压力、消沉，容易产生冲突或者冲动行为、破坏行为，言语攻击等',
  }),
});

const FAMILY_PREPARATION_CONTENT: Readonly<
  Record<string, { readonly sectionHeading: string; readonly body: string | null }>
> = Object.freeze({
  A2004: {
    sectionHeading: '## 原始需求正文镜像',
    body: '你愿意和孩子一起商量手机使用时间吗？孩子的期待可能和你不同，一起商量后的安排也可能和你原来的想法不同。',
  },
  A2005: {
    sectionHeading: '## 原始需求正文镜像',
    body: '家庭使用手机联盟是家人一起为孩子提供支持。手机使用合约是家长和孩子一起商量并写下双方同意的使用约定。你愿意和孩子一起尝试这两种做法吗？',
  },
  A2006: {
    sectionHeading: '## 内在动机',
    body: '让孩子参与决定使用时间，给孩子表达想法和选择的机会。可以先商量一个孩子做得到的小步骤，试一试，再回顾哪里需要调整。听孩子说出感受，也说说你担心什么。你愿意试试换一种处理方式吗？',
  },
  A2007: {
    sectionHeading: '## 时间线',
    body: '请填入一个计划日期，或至少一项任务预计需要的天数。建立家庭使用手机联盟与制订手机使用合约可以同时准备。\n\n例如，预计与家庭成员沟通需要 6 天，或者选一个日期回顾进展。你也可以记录合约准备需要几天。这些时间供你回顾计划，系统尚未安排提醒。',
  },
  A2008: {
    sectionHeading: '## 原始需求正文镜像',
    body: '建立家庭使用手机联盟，是请家人一起支持孩子，并和孩子商量清楚的手机使用边界。改变已经形成的习惯可能需要时间。可以请家人先各提一件愿意做的事，再和孩子试行一项大家商量好的约定，让孩子也能说出自己愿意尝试的做法。你愿意继续尝试吗？',
  },
  A2009: {
    sectionHeading: '## 亲子关系潜在问题',
    body: '如果每次谈到手机使用就容易争执，或者双方渐渐不愿谈，这些沟通方式也可能值得进一步了解。你愿意先看看亲子关系评估的说明，再决定是否参加吗？也可以先返回首页。',
  },
  A3001: {
    sectionHeading: '### 建立家庭手机使用联盟的原则和注意事项',
    body: '准备和家人商量怎样一起支持孩子。先想想哪些人需要参与，包括平时照顾孩子的家长和祖父母。听听大家的想法，家长可以先说一件自己愿意做的事，比如吃饭时也把自己的手机放在一旁。准备沟通的同时，也可以继续选择目标和评估目标是否做得到。',
  },
  A4010: {
    sectionHeading: '## A4001–A4012 详细子规格：《手机使用合约模版》忠实融合',
    body: '如果孩子不愿签约，可以先暂停讨论合约，继续家庭使用手机联盟。从家长能做的事开始，例如听听孩子的想法、和家人沟通。只有孩子和家长分别同意，合约才能进入执行。',
  },
});

export const FAMILY_PREPARATION_GUIDANCE = Object.freeze({
  A2004: {
    A2004_DISCUSS_WITH_CHILD:
      '可以先问问孩子希望怎么安排手机使用时间，再说说你的期待和原因。听过彼此的理由后，可以回来回答。如果仍无法判断，也可以继续了解为什么要和孩子一起商量。',
    ASSESSMENT_RESPONSE_DECLINED: '已记录这次暂不回答。准备好后，可以回来继续。',
  },
  A2005: {
    A2005_LEARN_DURING_PRACTICE:
      '有些细节可以在尝试家庭使用手机联盟、和孩子制订合约的过程中再了解。准备好后，可以回来选择是否愿意尝试。如果仍无法判断，也可以继续了解家庭联盟能提供什么支持。',
    ASSESSMENT_RESPONSE_DECLINED: '已记录这次暂不回答。准备好后，可以回来继续。',
  },
} as const);

export interface DigitalUseMissingContentItem {
  readonly contentKind:
    | 'PROFESSIONAL_APPROVED_CONTENT'
    | 'APPROVED_CONTENT_VERSION'
    | 'CLARIFICATION_STATE_UNAVAILABLE'
    | 'INTEGRATED_TRIAGE_EVIDENCE'
    | 'NODE_CONTENT_NOT_REGISTERED';
  readonly authorityRef: string;
  readonly reason: string;
}

const PROFESSIONAL_CONTENT_MISSING: readonly DigitalUseMissingContentItem[] = Object.freeze([
  Object.freeze({
    contentKind: 'PROFESSIONAL_APPROVED_CONTENT',
    authorityRef:
      'Docs/V1产品需求.md 文档使用规则第5条（专业问卷题目/维度必须绑定真实批准的专业内容版本）',
    reason: '该节点的题目、选项与输入维度属于专业问卷内容，仓库内没有已批准的专业内容。',
  }),
  Object.freeze({
    contentKind: 'APPROVED_CONTENT_VERSION',
    authorityRef: 'Docs/V1技术设计.md Professional Reviewer / Professional Content authority',
    reason: '没有可引用的专业内容版本、批准身份与 provenance，运行时不得自行补造。',
  }),
]);

const UNAVAILABLE_CONTENT: Readonly<Record<string, readonly DigitalUseMissingContentItem[]>> =
  Object.freeze({
    '01002': PROFESSIONAL_CONTENT_MISSING,
    '01003': PROFESSIONAL_CONTENT_MISSING,
    '01000': PROFESSIONAL_CONTENT_MISSING,
  });

const UNREGISTERED_CONTENT: readonly DigitalUseMissingContentItem[] = Object.freeze([
  Object.freeze({
    contentKind: 'NODE_CONTENT_NOT_REGISTERED',
    authorityRef: 'Docs/V1产品需求.md / Docs/V1技术设计.md',
    reason: '该节点没有登记为已批准的可交付内容，运行时不得推测、拼接或补造。',
  }),
]);

export interface DigitalUseAvailableNodeContent {
  readonly quiz?: typeof CONTRACT_COMPREHENSION_QUIZ;
  readonly missing?: readonly DigitalUseMissingContentItem[];
  readonly interview?: typeof FAMILY_EXPECTATIONS_INTERVIEW;
  readonly nodeCode: string;
  readonly contentVersion: string;
  readonly availability: 'AVAILABLE';
  readonly authorityKind: 'PRODUCT_FROZEN';
  readonly provenance: {
    readonly authorityDocument: string;
    readonly authorityDocumentVersion: string;
    readonly sourceBlob: string;
    readonly sectionHeading: string;
    readonly contentVersion: string;
  };
  readonly body: string | null;
  readonly question: {
    readonly text: string;
    readonly selection: 'SINGLE' | 'MULTI';
    readonly submissionKind: 'TARGET_SELECTION' | 'CHOICE';
    readonly minSelections: number;
    readonly maxSelections: number;
    readonly options: readonly { readonly value: string; readonly label: string }[];
  } | null;
}

export interface DigitalUseUnavailableNodeContent {
  readonly nodeCode: string;
  readonly contentVersion: string;
  readonly availability: 'UNAVAILABLE';
  readonly authorityKind: null;
  readonly provenance: null;
  readonly body: null;
  readonly question: null;
  readonly missing: readonly DigitalUseMissingContentItem[];
}

export type DigitalUseNodeContentDefinition =
  | DigitalUseAvailableNodeContent
  | DigitalUseUnavailableNodeContent;

function helpContent(
  nodeCode: FamilyAllianceContentNodeCode
): DigitalUseAvailableNodeContent {
  const asset = nodeCode === 'A3000' ? A3000_SELF_ASSESSMENT_CONTENT_V2 : resolveFamilyAllianceContent(nodeCode);
  const contentVersion = asset.contentVersion === FAMILY_ALLIANCE_CONTENT_VERSION
    ? DIGITAL_USE_NODE_CONTENT_VERSION : asset.contentVersion;
  return Object.freeze({
    nodeCode: asset.nodeCode,
    contentVersion,
    availability: 'AVAILABLE' as const,
    authorityKind: 'PRODUCT_FROZEN' as const,
    provenance: Object.freeze({
      authorityDocument: asset.authorityDocument,
      authorityDocumentVersion: asset.authorityDocumentVersion,
      sourceBlob: asset.sourceBlob,
      sectionHeading: asset.sectionHeading,
      contentVersion,
    }),
    body: asset.body,
    question: null,
  });
}

/**
 * Resolve registered node content. `null` means the node is not part of the
 * Digital Use manifest at all; known nodes without approved content return an
 * explicit `UNAVAILABLE` projection instead.
 */
export function resolveDigitalUseNodeContent(
  nodeCode: string,
  a1001Binding: unknown = A1001_PRODUCT_BINDING
): DigitalUseNodeContentDefinition | null {
  if (nodeCode === 'A1001') return resolveA1001ProductFacts(a1001Binding);
  if (nodeCode === 'A4001') return CONTRACT_COMPREHENSION_CONTENT;
  if (nodeCode === 'A3002') return A3002_TARGET_SELECTION_CONTENT_V2;
  if (nodeCode === 'A2001') return GENERAL_ADVICE_INVITATION;
  if (nodeCode === 'A2002') return FURTHER_ASSESSMENT_CONTENT;
  if (nodeCode === 'A2003') return FAMILY_EXPECTATIONS_CONTENT;
  const page = TARGET_PAGE_CONTENT[nodeCode] ?? FAMILY_PREPARATION_CONTENT[nodeCode];
  if (page !== undefined) {
    return Object.freeze({
      nodeCode,
      contentVersion: DIGITAL_USE_NODE_CONTENT_VERSION,
      availability: 'AVAILABLE' as const,
      authorityKind: 'PRODUCT_FROZEN' as const,
      provenance: Object.freeze({
        ...DIGITAL_USE_PRODUCT_AUTHORITY,
        sectionHeading: page.sectionHeading,
        contentVersion: DIGITAL_USE_NODE_CONTENT_VERSION,
      }),
      body: page.body,
      question: null,
    });
  }
  if (
    // The frozen source for these two entries is an editorial placeholder,
    // not an answer. Preserve the source asset for historical receipts but
    // never publish it to a family as completed guidance.
    nodeCode !== 'A3093' && nodeCode !== 'A3103' &&
    FAMILY_ALLIANCE_CONTENT_NODE_CODES.includes(nodeCode as FamilyAllianceContentNodeCode)
  ) {
    return helpContent(nodeCode as FamilyAllianceContentNodeCode);
  }
  const missing = UNAVAILABLE_CONTENT[nodeCode];
  if (missing) {
    return Object.freeze({
      nodeCode,
      contentVersion: DIGITAL_USE_NODE_CONTENT_VERSION,
      availability: 'UNAVAILABLE' as const,
      authorityKind: null,
      provenance: null,
      body: null,
      question: null,
      missing,
    });
  }
  return Object.freeze({
    nodeCode,
    contentVersion: DIGITAL_USE_NODE_CONTENT_VERSION,
    availability: 'UNAVAILABLE' as const,
    authorityKind: null,
    provenance: null,
    body: null,
    question: null,
    missing: UNREGISTERED_CONTENT,
  });
}
