import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FAMILY_ALLIANCE_AUTHORITY_DOCUMENT,
  FAMILY_ALLIANCE_AUTHORITY_DOCUMENT_VERSION,
  FAMILY_ALLIANCE_AUTHORITY_SOURCE_BLOB,
  FAMILY_ALLIANCE_CONTENT_NODE_CODES,
  FAMILY_ALLIANCE_CONTENT_VERSION,
  resolveFamilyAllianceContent,
  resolveDigitalUseNodeContent,
} from '@xiaoshuyin/scenes/digital-use';

describe('Family Alliance product-authority content', () => {
  it('resolves every A3000/help content reference to a real frozen authority body', () => {
    expect(FAMILY_ALLIANCE_CONTENT_VERSION).toBe('family-alliance-product-v1');
    expect(FAMILY_ALLIANCE_AUTHORITY_DOCUMENT).toBe('Docs/V1产品需求.md');
    expect(FAMILY_ALLIANCE_AUTHORITY_DOCUMENT_VERSION).toBe('v3.9');
    expect(FAMILY_ALLIANCE_AUTHORITY_SOURCE_BLOB)
      .toBe('8eb660cd905d8fba4b52fe0f74bbc214b3113117');
    expect(FAMILY_ALLIANCE_CONTENT_NODE_CODES).toEqual([
      'A3000','A3013','A3033','A3043','A3053','A3063',
      'A3073','A3083','A3093','A3103','A3113',
    ]);

    for (const nodeCode of FAMILY_ALLIANCE_CONTENT_NODE_CODES) {
      const asset = resolveFamilyAllianceContent(nodeCode);
      expect(asset.nodeCode).toBe(nodeCode);
      expect(asset.contentVersion).toBe(FAMILY_ALLIANCE_CONTENT_VERSION);
      expect(asset.sourceBlob).toBe(FAMILY_ALLIANCE_AUTHORITY_SOURCE_BLOB);
      expect(asset.sectionHeading.length).toBeGreaterThan(0);
      expect(asset.body.trim().length).toBeGreaterThan(0);
    }
  });

  it('retains verbatim authority text rather than metadata-only placeholder content', () => {
    expect(resolveFamilyAllianceContent('A3000').body).toContain(
      '达成“一致”意见比选择“正确”的意见更重要'
    );
    expect(resolveFamilyAllianceContent('A3013').body).toContain(
      '睡眠质量主要以第二天的主观感觉来判断'
    );
    expect(resolveFamilyAllianceContent('A3113').body).toContain(
      '我和你站在同一战线'
    );
  });

  it('delivers the six original explanations only on the current A3000 projection, preserving v1 and every other help node', () => {
    const legacy = resolveFamilyAllianceContent('A3000', FAMILY_ALLIANCE_CONTENT_VERSION);
    const content = resolveDigitalUseNodeContent('A3000');
    const version = 'digital-use-a3000-content-v2';
    expect(content).toMatchObject({ nodeCode: 'A3000', availability: 'AVAILABLE', authorityKind: 'PRODUCT_FROZEN',
      contentVersion: version, provenance: { authorityDocument: FAMILY_ALLIANCE_AUTHORITY_DOCUMENT,
        authorityDocumentVersion: 'v3.9', sourceBlob: FAMILY_ALLIANCE_AUTHORITY_SOURCE_BLOB,
        sectionHeading: '家庭手机使用联盟', contentVersion: version }, question: null });
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    expect(sha(legacy.body)).toBe('a67f6272c9a0040c93a53f513b15d555a11d7d4c38da3ec0976589d34256f723');
    const doc = readFileSync(FAMILY_ALLIANCE_AUTHORITY_DOCUMENT, 'utf8');
    const start = doc.indexOf('解释：每一个项目给出提示：（浮窗形式？？）');
    expect(start).toBeGreaterThan(0);
    const original = doc.slice(start).split('\n\n').slice(1, 11).join('\n\n');
    expect(sha(original)).toBe('d6aebc6303bc3cc938e8e92491b43c108809b2bcee4055a1629edf8086ebb279');
    expect(content?.body).toBe(legacy.body + '\n\n自我评估提示：\n\n' + original);
    expect(sha(content!.body!)).toBe('4a7393e8f38c7e23c24d4290c9f10bf106d7b8412c4751ce7063c2e6dfd24075');
    for (const code of FAMILY_ALLIANCE_CONTENT_NODE_CODES.filter(n => n !== 'A3000')) {
      const old = resolveFamilyAllianceContent(code);
      if (code === 'A3093' || code === 'A3103') {
        // These two frozen sections contain an editorial placeholder, not a
        // deliverable answer. Keep the historical source exact without
        // publishing it or assigning a provenance to a missing answer.
        const heading = code === 'A3093' ? '帮助选项（时间管理）' : '帮助选项（家庭关系）';
        expect(old).toMatchObject({ sectionHeading: heading, body: '对常见的问题进行解答',
          contentVersion: FAMILY_ALLIANCE_CONTENT_VERSION, sourceBlob: FAMILY_ALLIANCE_AUTHORITY_SOURCE_BLOB });
        const section = doc.split(`\n#### ${heading}\n`);
        expect(section).toHaveLength(2);
        expect(section[1].split(/\n#{1,4} /, 1)[0].trim()).toBe(old.body);
        expect(resolveDigitalUseNodeContent(code)).toMatchObject({ nodeCode: code,
          availability: 'UNAVAILABLE', authorityKind: null, body: null, question: null, provenance: null,
          contentVersion: 'digital-use-node-content-v1',
          missing: expect.arrayContaining([expect.objectContaining({ contentKind: 'NODE_CONTENT_NOT_REGISTERED' })]) });
      } else {
        expect(resolveDigitalUseNodeContent(code)).toMatchObject({ availability: 'AVAILABLE', body: old.body,
          contentVersion: 'digital-use-node-content-v1',
          provenance: { contentVersion: 'digital-use-node-content-v1', sectionHeading: old.sectionHeading, sourceBlob: old.sourceBlob } });
      }
    }
  });

  it('fails closed for stale versions or nodes without an authoritative body', () => {
    expect(() => resolveFamilyAllianceContent('A3000', 'stale-version'))
      .toThrow('FAMILY_ALLIANCE_CONTENT_STALE');
    expect(() => resolveFamilyAllianceContent('A3023'))
      .toThrow('FAMILY_ALLIANCE_CONTENT_NOT_FOUND');
  });

  describe('Finding #4: Family Alliance compliance gate binds to target child', () => {
    it('requires target child resolution and fails closed when target is missing', async () => {
      const { pinAndAssertFamilyAllianceGates } = await import(
        '../../apps/server/api/src/services/digital-use-family-alliance.js'
      );
      const mockTx = {
        query: async () => ({ rows: [] }),
      } as any;

      // When target is not supplied and readDigitalUseAssessmentTarget returns null
      await expect(
        pinAndAssertFamilyAllianceGates(
          mockTx,
          '00000000-0000-7000-8000-000000000001',
          '00000000-0000-7000-8000-000000000002'
        )
      ).rejects.toThrow('TARGET_SCOPE_INVALID');
    });
  });
});
