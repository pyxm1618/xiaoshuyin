import { describe, expect, it } from 'vitest';
import { measureContinuousUsage } from '../../packages/compliance/src/continuous-usage.js';

const twoHours = 7_200_000;

describe('V1-C43 same-episode continuous use observations', () => {
  it.each([
    [0, 0],
    [twoHours, 0],
    [twoHours + 1, 1],
    [2 * twoHours, 1],
    [2 * twoHours + 1, 2],
  ])('measures %i milliseconds and exceeds %i milestones', (endMs, exceededThrough) => {
    expect(measureContinuousUsage([{ startMs: 0, endMs }])).toEqual({
      elapsedMs: endMs,
      exceededThrough,
    });
  });

  it('counts one union across overlapping devices, retries, out-of-order observations and gaps', () => {
    const intervals = [
      { startMs: twoHours + 1000, endMs: twoHours + 1010 },
      { startMs: twoHours - 1000, endMs: twoHours + 1 },
      { startMs: 0, endMs: twoHours },
      { startMs: twoHours - 1000, endMs: twoHours + 1 },
    ];
    expect(measureContinuousUsage(intervals)).toEqual({
      elapsedMs: twoHours + 11,
      exceededThrough: 1,
    });
    expect(intervals[0]?.startMs).toBe(twoHours + 1000);
  });

  it('does not count uncovered time when no interval is observed', () => {
    expect(measureContinuousUsage([])).toEqual({ elapsedMs: 0, exceededThrough: 0 });
  });

  it.each([
    { startMs: -1, endMs: 0 },
    { startMs: 2, endMs: 1 },
    { startMs: 1.5, endMs: 2 },
    { startMs: 0, endMs: Number.NaN },
    { startMs: 0, endMs: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects a malformed server interval %o', (interval) => {
    expect(() => measureContinuousUsage([interval])).toThrow(RangeError);
  });
});
