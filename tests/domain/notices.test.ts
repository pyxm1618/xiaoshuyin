import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { getNoticeHash, getCurrentNoticeHash, getNotice, getCatalog, ACCEPTANCE_CATALOG } from '../../packages/compliance/src/notices.js';

describe('Notices (T037)', () => {
  it('same version hash is stable', () => {
    const h1 = getNoticeHash('v1');
    const h2 = getNoticeHash('v1');
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('unknown version returns null', () => {
    expect(getNoticeHash('v999')).toBeNull();
    expect(getNotice('v999')).toBeNull();
  });

  it('current notice hash is available', () => {
    const h = getCurrentNoticeHash();
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it('FE002: delivers the exact historical notice and separately hashed statements', () => {
    const notice = getCatalog()[0]!;
    expect(notice.hash).toBe('2f8bf14402d5a32ba9e399477567fe763a859a64af416fa68c7784485e2246bf');
    expect(notice.acceptanceHash).toBe('86a9679a0d9f135ddf3d2485fab6906c0f7d5450d177d324d216024bc1cc3bdb');
    expect(notice.revocationHash).toBe('a90cc7d28c17c55b8c1b82bd82c53477e7109f312f05b9416db503d642feffe4');
    expect(createHash('sha256').update(notice.body).digest('hex')).toBe(notice.hash);
    expect(createHash('sha256').update(notice.acceptanceText).digest('hex')).toBe(notice.acceptanceHash);
    expect(createHash('sha256').update(notice.revocationText).digest('hex')).toBe(notice.revocationHash);
    expect(notice.acceptanceHash).not.toBe(notice.hash);
    expect(notice.purpose).toBe('UNDER_14_GUARDIAN_CONSENT');
  });

  it('FE002: refuses to deliver a notice whose acceptance statement is missing', () => {
    const statement = ACCEPTANCE_CATALOG[0]!;
    const original = statement.version;
    try {
      statement.version = 'missing-test-version';
      expect(() => getCatalog()).toThrow('NOTICE_CONTENT_INCOMPLETE');
    } finally {
      statement.version = original;
    }
  });
});
