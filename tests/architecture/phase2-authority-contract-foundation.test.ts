import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SPEC = 'specs/phase2-authority-contract-foundation/spec.md';

describe('Phase 2 Authority Contract Foundation convergence', () => {
  const text = readFileSync(SPEC, 'utf8');

  it('is converged but remains downstream-only', () => {
    expect(text).toContain('Status: **PARTIAL_AUTHORITY_CONVERGENCE**');
    expect(text).toContain('D3 status: **CLOSED**');
    expect(text).toContain('downstream projection only');
    expect(text).toContain('P2-AUTH-011');
  });

  it('records D3 source convergence and freezes D7 without authority laundering', () => {
    expect(text).toContain('P2-AUTH-001');
    expect(text).toContain('D3 source convergence');
    expect(text).toContain('cross-dimension cancellation of an established positive is forbidden');
    expect(text).toContain('D5 status: **EXTERNAL_DEPENDENCY**');
    expect(text).not.toContain('Product D3 source cleanup remains governance-blocked');
    expect(text).toContain('P2-AUTH-002');
    expect(text).toContain('never a fifth Authority');
  });

  it('projects the §28.8 own ACTIVE identifier contract while retaining D5 and D8', () => {
    const authority = readFileSync('Docs/V1技术设计.md', 'utf8')
      .split('### 28.8 孩子参与')[1].split('### 28.9 数据权利')[0];
    const projection = text.split('**P2-AUTH-012')[1].split('## Acceptance Scenarios')[0];
    for (const contract of [
      'GET /api/v1/participations/self/active', '{ participationIds: UUID[] }',
      'ACTIVE', 'RLS', 'Consent', 'Compliance', 'Cache-Control: private, no-store',
    ]) {
      expect(authority).toContain(contract);
      expect(projection).toContain(contract);
    }
    expect(projection).toContain('D5 external coverage requirements');
    expect(projection).toContain('D8 lifecycle and withdrawal contract');
  });

  it('freezes the D8 command and recovery contracts without runtime claims', () => {
    for (const id of ['P2-AUTH-003','P2-AUTH-004','P2-AUTH-005','P2-AUTH-006','P2-AUTH-007','P2-AUTH-008','P2-AUTH-009','P2-AUTH-010']) {
      expect(text).toContain(id);
    }
    expect(text).toContain('ConfirmGoal');
    expect(text).toContain('POST /api/v1/cases/:id/goals');
    expect(text).toContain('operation = SAVE | CONFIRM');
    expect(text).toContain('SAVE` persists an unconfirmed Goal/version and never advances phase');
    expect(text).toContain('only `CONFIRM` maps to the formal `ConfirmGoal`');
    expect(text).toContain('ConfirmGoal` remains the unique `GOALS -> PLANNING` phase writer');
    expect(text).toContain('No implicit auto-confirm or second public Goal confirm endpoint is permitted');
    expect(text).toContain('A1001/01002/01003');
    expect(text).toContain('SAFETY_RESOLVE');
    expect(text).toContain('SERVICE_CONTROL');
    expect(text).not.toContain('STAFF_ACCESS_ADMIN');
  });
});
