const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

export interface ServerObservedUsageInterval {
  readonly startMs: number;
  readonly endMs: number;
}

/** Observations must already be assigned to one server-authorized usage episode. */
export function measureContinuousUsage(intervals: readonly ServerObservedUsageInterval[]) {
  for (const { startMs, endMs } of intervals) {
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) ||
        startMs < 0 || endMs < startMs) {
      throw new RangeError('Usage interval must have ordered, non-negative integer milliseconds');
    }
  }

  const ordered = [...intervals].sort((left, right) => left.startMs - right.startMs);
  let elapsedMs = 0;
  let coveredThrough = 0;
  for (const { startMs, endMs } of ordered) {
    elapsedMs += Math.max(0, endMs - Math.max(startMs, coveredThrough));
    coveredThrough = Math.max(coveredThrough, endMs);
  }

  return {
    elapsedMs,
    exceededThrough: Math.floor(Math.max(0, elapsedMs - 1) / TWO_HOURS_MS),
  };
}
