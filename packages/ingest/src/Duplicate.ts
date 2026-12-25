/**
 * Duplicate run matching rule (ADR 0008).
 *
 * Two source runs map to one canonical run when they share a source identifier,
 * or when they start within 60 seconds of each other and overlap in time. A
 * recording of the watch app takes the place of an import of the same activity.
 */
import * as Str from "effect/String";

export const DUPLICATE_START_TOLERANCE_MS = 60_000;

/** The part of an import that a recording needs to take its place. */
const REPLACEMENT_SHARE = 0.9;

const WATCH_SOURCE = "watch:";

export interface RunTimeWindow {
  readonly sourceId: string;
  readonly startedAtMs: number;
  readonly durationSec: number;
}

/** A source run with its extent. */
export interface SourceRun extends RunTimeWindow {
  readonly distanceM: number;
}

/**
 * A stored run with its extent. A trim gives the extent of the part that the
 * runner kept, and the start stays the start of the file.
 */
export interface StoredSourceRun extends SourceRun {
  /** The start and the end of the kept part, in seconds from the start of the file. */
  readonly trimStartSec: number | null;
  readonly trimEndSec: number | null;
}

/** The source identifier of a recording of the watch app. */
export const watchSourceId = (runId: string): string => `${WATCH_SOURCE}${runId}`;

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

const holdsMost = (part: number, whole: number): boolean =>
  whole > 0 && part >= REPLACEMENT_SHARE * whole;

/** Returns `true` when a recording holds most of a stored run, or of the part that the runner kept of it. */
const holdsMostOf = (recording: SourceRun, stored: StoredSourceRun): boolean => {
  const { trimEndSec, trimStartSec } = stored;
  if (trimStartSec === null || trimEndSec === null) {
    return (
      holdsMost(recording.distanceM, stored.distanceM) ||
      holdsMost(recording.durationSec, stored.durationSec)
    );
  }
  const startSec = (recording.startedAtMs - stored.startedAtMs) / 1000;
  const endSec = startSec + recording.durationSec;
  const heldSec = Math.min(endSec, trimEndSec) - Math.max(startSec, trimStartSec);
  return holdsMost(heldSec, trimEndSec - trimStartSec);
};

/**
 * Returns `true` when a new recording of the watch app takes the place of a
 * stored run. That run is an import of the same activity, because the samples
 * of the watch app have priority. A recording that stopped early, for example
 * with an empty battery, does not have most of the distance or of the time of
 * the import. It takes no place, so the import with the full run stays.
 */
export const takesPlaceOf = (recording: SourceRun, stored: StoredSourceRun): boolean =>
  !Str.startsWith(WATCH_SOURCE)(stored.sourceId) &&
  isDuplicateRun(recording, stored) &&
  holdsMostOf(recording, stored);
