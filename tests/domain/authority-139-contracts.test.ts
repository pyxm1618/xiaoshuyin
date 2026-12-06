import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

// This fixed suite is discovered by the existing tests/domain Unit Tests job.
// Governance uses its reviewed base Node interpreter, never an arbitrary PR runner.
describe('Finite Authority 28.3 read contracts', () => {
  it('executes both actual Node normative checks without a skip substitute', () => {
    const result = JSON.parse(execFileSync(process.execPath,
      ['.specify/scripts/authority-139-compatibility.mjs', '--contracts'], { encoding: 'utf8' }));
    expect(result.checks).toHaveLength(2);
    expect(result.checks.map((check: { kind: string }) => check.kind)).toEqual(['CASE_RETURN_READ', 'GOAL_CURRENT_READ']);
  });
});
