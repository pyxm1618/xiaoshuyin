import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DIGITAL_USE_NODE_CONTENT_VERSION,
  DIGITAL_USE_PRODUCT_AUTHORITY,
  DIGITAL_USE_TARGET_CATALOG_VERSION,
  DIGITAL_USE_TARGET_OPTIONS,
  DIGITAL_USE_TARGET_SELECTION_CONTENT,
  resolveDigitalUseNodeContent,
} from '@xiaoshuyin/scenes/digital-use';

const CANONICAL_TARGETS = [
  'SLEEP',
  'EXERCISE',
  'HOBBIES',
  'CHORES',
  'FAMILY_GATHERING',
  'OUTDOOR_ACTIVITY',
  'EMOTION_REGULATION_1',
  'TIME_MANAGEMENT',
  'FAMILY_RELATIONSHIP',
  'EMOTION_REGULATION_2',
] as const;

const FROZEN_AUTHORITY_SNAPSHOT = '379cb8cfb377924cd21ccfe55baa5aecdf207f5e';
const TARGET_PAGE_NODES = [
  'A3010',
  'A3020',
  'A3040',
  'A3050',
  'A3060',
  'A3070',
  'A3080',
  'A3090',
  'A3100',
  'A3110',
] as const;

function authorityText(): string {
  return readFileSync(resolve(process.cwd(), 'Docs/V1产品需求.md'), 'utf8');
}

describe('R07 Digital Use node content registry', () => {
  it.each(['A3093','A3103'])('does not publish placeholder help for %s', code => {
    expect(resolveDigitalUseNodeContent(code)).toMatchObject({availability:'UNAVAILABLE',body:null,question:null,provenance:null});
    expect(resolveDigitalUseNodeContent('A3013')).toMatchObject({availability:'AVAILABLE'});
  });

  it('R07-REG-01 catalog options are exactly the ten canonical target codes', () => {
    expect(DIGITAL_USE_TARGET_OPTIONS.map((option) => option.code)).toEqual([
      ...CANONICAL_TARGETS,
    ]);
    expect(new Set(DIGITAL_USE_TARGET_OPTIONS.map((option) => option.code)).size).toBe(10);
    for (const option of DIGITAL_USE_TARGET_OPTIONS) {
      expect(option.displayName.length).toBeGreaterThan(0);
      expect(option.mandatoryBasis.length).toBeGreaterThan(0);
    }
  });

  it('R07-REG-02 A3002 content version and provenance are internally consistent', () => {
    const content = resolveDigitalUseNodeContent('A3002');
    expect(content).not.toBeNull();
    if (content === null || content.availability !== 'AVAILABLE') throw new Error('unexpected');
    const legacy = DIGITAL_USE_TARGET_SELECTION_CONTENT;
    expect(legacy).toMatchObject({ contentVersion: DIGITAL_USE_NODE_CONTENT_VERSION, body: null,
      provenance: { contentVersion: 'family-alliance-product-v1', sourceBlob: FROZEN_AUTHORITY_SNAPSHOT } });
    const version = 'digital-use-a3002-content-v2';
    expect(content.contentVersion).toBe(version);
    expect(content.provenance).toEqual({ ...legacy.provenance, contentVersion: version });
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    expect(content.question).toBe(legacy.question);
    expect(sha(legacy.question.text)).toBe('64420c0b2ba49e64cc981213e092194b93f8d786c89903b021179e25b3ce331e');
    const section = authorityText().split('## 目标清单\n\n')[1]!;
    const purpose = section.slice(0, section.indexOf('\n\n目标清单以选项'));
    expect(content.body).toBe(purpose);
    expect(Buffer.byteLength(purpose)).toBe(287);
    expect(sha(purpose)).toBe('7dc853d006b7e15650c20410d57d198d4e9086ac10eb3ec9deb985ba6f8700b7');
    expect(content.question?.options.map((option) => option.value)).toEqual([
      ...CANONICAL_TARGETS,
    ]);
    expect(content.question?.options).toHaveLength(10);
    expect(content.question?.selection).toBe('MULTI');
    expect(content.question?.submissionKind).toBe('TARGET_SELECTION');
    expect(content.question?.minSelections).toBe(0);
    expect(content.question?.maxSelections).toBe(10);
  });

  it('R07-REG-03 registered provenance pins the frozen product Authority snapshot', () => {
    // Provenance pins the registration snapshot. Later Authority revisions
    // elsewhere in the document must not silently re-point it.
    expect(DIGITAL_USE_PRODUCT_AUTHORITY).toMatchObject({
      authorityDocument: 'Docs/V1产品需求.md',
      authorityDocumentVersion: 'v3.9',
      sourceBlob: FROZEN_AUTHORITY_SNAPSHOT,
      sectionHeading: '## 目标清单',
    });
    expect(DIGITAL_USE_TARGET_CATALOG_VERSION).toBe('family-alliance-target-catalog-v1');
    expect(DIGITAL_USE_NODE_CONTENT_VERSION).toBe('digital-use-node-content-v1');

    const doc = authorityText();
    expect(doc).toContain(DIGITAL_USE_PRODUCT_AUTHORITY.sectionHeading);

    for (const nodeCode of ['A3002', ...TARGET_PAGE_NODES]) {
      const content = resolveDigitalUseNodeContent(nodeCode);
      if (content === null || content.availability !== 'AVAILABLE') {
        throw new Error(`${nodeCode} must be AVAILABLE`);
      }
      expect(content.provenance.sourceBlob, nodeCode).toBe(FROZEN_AUTHORITY_SNAPSHOT);
      expect(content.authorityKind, nodeCode).toBe('PRODUCT_FROZEN');
      expect(doc, nodeCode).toContain(content.provenance.sectionHeading);
      if (content.body !== null) expect(doc, nodeCode).toContain(content.body);
      if (content.question !== null) expect(doc, nodeCode).toContain(content.question.text);
    }
  });

  it('binds family-facing A2002 choices and A2003 prompts to their exact Authority rows', () => {
    const doc = authorityText();
    for (const nodeCode of ['A2002', 'A2003']) {
      const content = resolveDigitalUseNodeContent(nodeCode);
      if (content?.availability !== 'AVAILABLE') throw new Error(`${nodeCode} content unavailable`);
      expect(content.provenance.sourceBlob).toBe('139cbe39153fcc5303b46a9d0f2b77e37a547030');
      expect(content.provenance.sectionHeading).toBe(`原始需求正文镜像 / ${nodeCode}`);
      const anchor = doc.indexOf(nodeCode === 'A2002' ? '<td rowspan="3">A2002</td>' : '<td>A2003</td>');
      expect(anchor).toBeGreaterThan(-1);
      const source = doc.slice(anchor, doc.indexOf(nodeCode === 'A2002' ? '<td>01002F</td>' : '<td rowspan="2">A2004</td>', anchor));
      const lines = [
        ...(content.body?.split('\n') ?? []),
        ...(content.question ? [content.question.text, ...content.question.options.map(option => option.label)] : []),
      ];
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(source).toContain(line);
    }
  });

  it('R07-REG-04 professional questionnaire nodes fail closed without fabricated content (B04-38-G)', () => {
    for (const nodeCode of ['01002', '01003', '01000']) {
      const content = resolveDigitalUseNodeContent(nodeCode);
      if (content === null || content.availability !== 'UNAVAILABLE') {
        throw new Error(`${nodeCode} must be UNAVAILABLE`);
      }
      expect(content.authorityKind, nodeCode).toBeNull();
      expect(content.provenance, nodeCode).toBeNull();
      expect(content.missing.map((item) => item.contentKind), nodeCode).toEqual([
        'PROFESSIONAL_APPROVED_CONTENT',
        'APPROVED_CONTENT_VERSION',
      ]);
    }
  });

  it('B04-38-A serves only the frozen A1001 product facts with exact provenance', () => {
    const content = resolveDigitalUseNodeContent('A1001');
    expect(content).toMatchObject({
      nodeCode: 'A1001', availability: 'AVAILABLE', authorityKind: 'PRODUCT_FROZEN',
      contentVersion: 'digital-use-a1001-product-facts-v1', question: null, missing: [],
      provenance: {
        authorityDocument: 'Docs/V1产品需求.md', authorityDocumentVersion: 'v3.9',
        sourceBlob: '139cbe39153fcc5303b46a9d0f2b77e37a547030',
        sectionHeading: '原始需求正文镜像 / A1001',
        contentVersion: 'digital-use-a1001-product-facts-v1',
      },
    });
    expect(content?.body).toBe('你好，我们先了解一下孩子的数字设备使用情况。请告诉我们孩子现在用哪些数字设备；也可以填写你了解的孩子年龄。请分别填写最近两周平均每天用于学习、查资料或作业，必要联系，以及娱乐、游戏、视频或社交等非学习活动的时间，并说明是否影响睡眠、学习或必要事务、日常线下活动。时长可以填估计值；不清楚或暂时不想回答的时长、影响项目，可以如实标明。若还不清楚用了哪些设备，可以先不提交，不必猜测。');
    expect(content?.body).not.toMatch(/Evidence|schema|阈值|诊断|评分|approved|purposeDurations/);
    expect(content).not.toHaveProperty('interview');
    expect(content).not.toHaveProperty('quiz');
    const source = authorityText().split('<td>A1001</td>')[1]!.split('<td>01002</td>')[0]!;
    for (const text of ['电脑', '游戏机', '最近两周', '平均每天', '必要联系', '功能影响', '估计']) {
      expect(source).toContain(text);
    }
  });

  const a1001Binding = {
    authorityDocument: 'Docs/V1产品需求.md', authorityDocumentVersion: 'v3.9',
    sourceBlob: '139cbe39153fcc5303b46a9d0f2b77e37a547030',
    sectionHeading: '原始需求正文镜像 / A1001',
    contentVersion: 'digital-use-a1001-product-facts-v1',
  };
  const registrationMissing = {
    contentKind: 'NODE_CONTENT_NOT_REGISTERED',
    authorityRef: 'Docs/V1产品需求.md 原始需求正文镜像 / A1001',
    reason: 'A1001产品事实的来源登记缺失、格式错误或与冻结出处不匹配。',
  };
  const versionMissing = {
    contentKind: 'APPROVED_CONTENT_VERSION',
    authorityRef: 'Docs/V1产品需求.md 原始需求正文镜像 / A1001',
    reason: 'A1001产品事实内容版本缺失或与登记版本不匹配；这不是专业发布记录。',
  };
  it.each([
    [null, [registrationMissing, versionMissing]],
    [{}, [registrationMissing, versionMissing]],
    ['bad', [registrationMissing, versionMissing]],
    [{ ...a1001Binding, authorityDocument: 'fake' }, [registrationMissing]],
    [{ ...a1001Binding, authorityDocumentVersion: 'fake' }, [registrationMissing]],
    [{ ...a1001Binding, sourceBlob: '0'.repeat(40) }, [registrationMissing]],
    [{ ...a1001Binding, sourceBlob: 'bad' }, [registrationMissing]],
    [{ ...a1001Binding, sectionHeading: '01002' }, [registrationMissing]],
    [{ ...a1001Binding, contentVersion: '' }, [versionMissing]],
    [{ ...a1001Binding, contentVersion: 'other' }, [versionMissing]],
    [{ ...a1001Binding, professionalApproved: true }, [registrationMissing]],
  ])('B04-38-B rejects invalid A1001 registration %j', (binding, missing) => {
    expect(resolveDigitalUseNodeContent('A1001', binding)).toEqual({
      nodeCode: 'A1001', contentVersion: 'digital-use-a1001-product-facts-v1',
      availability: 'UNAVAILABLE', authorityKind: null, provenance: null,
      body: null, question: null, missing,
    });
  });

  it('delivers the versioned A4001 product statements in the order accepted by the response', () => {
    const content = resolveDigitalUseNodeContent('A4001');
    if (content?.availability !== 'AVAILABLE') throw new Error('A4001 unavailable');
    expect(content.provenance).toMatchObject({
      sourceBlob: '139cbe39153fcc5303b46a9d0f2b77e37a547030',
      sectionHeading: '### E. A4001 contract comprehension',
      contentVersion: 'phone-use-contract-v1',
    });
    const doc = authorityText().split(content.provenance.sectionHeading)[1]!.split('Retry / completion')[0]!;
    const expected = [...doc.matchAll(/^\| (Q[1-5]) \| (.*?) \| [对错] \|/gm)]
      .map(([, id, statement]) => ({ id, statement }));
    expect(expected).toHaveLength(5);
    expect(content.quiz?.items).toEqual(expected);
  });

  it('R07-REG-05 structured and unregistered nodes return the explicit missing list', () => {
    for (const nodeCode of ['A3011', 'A3012', 'A4002', 'A4005']) {
      const content = resolveDigitalUseNodeContent(nodeCode);
      if (content === null || content.availability !== 'UNAVAILABLE') {
        throw new Error(`${nodeCode} must be UNAVAILABLE`);
      }
      expect(content.missing.map((item) => item.contentKind), nodeCode).toEqual([
        'NODE_CONTENT_NOT_REGISTERED',
      ]);
    }
  });
});
