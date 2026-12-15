/**
 * Duplicate run matching rule (ADR 0008).
 *
 * Two source runs map to one canonical run when they share a source identifier,
 * or when they start within 60 seconds of each other and overlap in time.
 */

export const DUPLICATE_START_TOLERANCE_MS = 60_000;

export interface RunTimeWindow {
  readonly sourceId: string;
  readonly startedAtMs: number;
  readonly durationSec: number;
}

/**
 * Returns `true` when two runs represent the same physical activity according
 * to ADR 0008: identical `sourceId`, or start times within 60 seconds with
 * overlapping time windows.
 */
export const isDuplicateRun = (a: RunTimeWindow, b: RunTimeWindow): boolean => {
  if (a.sourceId !== "" && a.sourceId === b.sourceId) {
    return true;
  }
  const startDiff = Math.abs(a.startedAtMs - b.startedAtMs);
  if (startDiff > DUPLICATE_START_TOLERANCE_MS) {
    return false;
  }
  const aEnd = a.startedAtMs + Math.max(0, a.durationSec) * 1000;
  const bEnd = b.startedAtMs + Math.max(0, b.durationSec) * 1000;
  if (a.durationSec <= 0 && b.durationSec <= 0) {
    return true;
  }
  const overlapStart = Math.max(a.startedAtMs, b.startedAtMs);
  const overlapEnd = Math.min(aEnd, bEnd);
  return overlapEnd > overlapStart;
};
