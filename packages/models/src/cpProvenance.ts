/**
 * Deterministic Critical Power provenance: auto vs manual mode, contributing
 * effort roles (new, maintained, dropped), and duration eligibility flags
 * (3m, 12m, 20m).
 */

import {
  CRITICAL_POWER_MAX_DURATION_SECONDS,
  CRITICAL_POWER_MIN_DURATION_SECONDS,
  CRITICAL_POWER_WINDOW_DAYS,
  type CriticalPowerResult,
  type DatedPowerCurve,
  fitCriticalPowerFromWindow,
} from "./CriticalPower.ts";
import { parseIsoDateToEpochDay } from "./IsoDate.ts";

/** Model version tag stored alongside CP provenance outputs. */
export const CP_PROVENANCE_MODEL_VERSION = "cp-provenance-v1";

/** Duration thresholds in seconds for CP eligibility indicators. */
const ELIGIBILITY_3M_SECONDS = 180;
const ELIGIBILITY_12M_SECONDS = 720;
const ELIGIBILITY_20M_SECONDS = 1200;

/** Source mode for the runner's active Critical Power. */
export type CpMode = "auto" | "manual";

/** Deterministic role of a contributing effort relative to the prior window. */
export type CpEffortRole = "new" | "maintained" | "dropped";

/** Eligibility flags indicating whether the rolling window has key effort lengths. */
export interface CpEligibilityFlags {
  readonly has3m: boolean;
  readonly has12m: boolean;
  readonly has20m: boolean;
}

/** Dated run power curve optionally tagged with a run identifier. */
export interface DatedRunPowerCurve extends DatedPowerCurve {
  readonly runId?: string;
}

/** One effort contributing to or dropped from the current CP rolling window. */
export interface CpProvenanceEffort {
  readonly durationSeconds: number;
  readonly watts: number;
  readonly date: string;
  readonly runId: string | null;
  readonly role: CpEffortRole;
}

/** Options controlling CP provenance evaluation. */
export interface CpProvenanceOptions {
  readonly mode?: CpMode;
  readonly manualCpWatts?: number | null;
  readonly windowDays?: number;
  readonly previousAsOfDate?: string;
}

/** Extended Critical Power output with deterministic provenance and eligibility. */
export interface CpProvenanceResult {
  readonly mode: CpMode;
  readonly fit: CriticalPowerResult;
  readonly effectiveCpWatts: number | null;
  readonly manualCpWatts: number | null;
  readonly eligibility: CpEligibilityFlags;
  readonly contributingEfforts: ReadonlyArray<CpProvenanceEffort>;
  readonly modelVersion: string;
}

interface BestEffortCandidate {
  readonly durationSeconds: number;
  readonly watts: number;
  readonly date: string;
  readonly epochDay: number;
  readonly runId: string | null;
}

const isEligibleFitDuration = (durationSeconds: number, watts: number): boolean =>
  Number.isFinite(durationSeconds) &&
  Number.isFinite(watts) &&
  durationSeconds >= CRITICAL_POWER_MIN_DURATION_SECONDS &&
  durationSeconds <= CRITICAL_POWER_MAX_DURATION_SECONDS &&
  watts > 0;

const shouldReplaceCandidate = (
  existing: BestEffortCandidate | undefined,
  watts: number,
  epochDay: number,
  runId: string | null,
): boolean => {
  if (existing === undefined) {
    return true;
  }
  if (watts !== existing.watts) {
    return watts > existing.watts;
  }
  if (epochDay !== existing.epochDay) {
    return epochDay > existing.epochDay;
  }
  const existingId = existing.runId ?? "";
  const nextId = runId ?? "";
  return nextId < existingId;
};

interface WindowedRun {
  readonly run: DatedRunPowerCurve;
  readonly epochDay: number;
}

const filterRunsInWindow = (
  runs: ReadonlyArray<DatedRunPowerCurve>,
  asOfDay: number,
  windowDays: number,
): ReadonlyArray<WindowedRun> => {
  const inWindow: Array<WindowedRun> = [];
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i];
    if (run === undefined) {
      continue;
    }
    const epochDay = parseIsoDateToEpochDay(run.date);
    if (epochDay === null) {
      continue;
    }
    const ageDays = asOfDay - epochDay;
    if (ageDays >= 0 && ageDays <= windowDays) {
      inWindow.push({ run, epochDay });
    }
  }
  return inWindow;
};

const collectRunBestsInto = (
  target: Map<number, BestEffortCandidate>,
  entry: WindowedRun,
): void => {
  const runId = entry.run.runId ?? null;
  for (let i = 0; i < entry.run.points.length; i += 1) {
    const point = entry.run.points[i];
    if (point === undefined || !isEligibleFitDuration(point.durationSeconds, point.watts)) {
      continue;
    }
    const existing = target.get(point.durationSeconds);
    if (shouldReplaceCandidate(existing, point.watts, entry.epochDay, runId)) {
      target.set(point.durationSeconds, {
        durationSeconds: point.durationSeconds,
        watts: point.watts,
        date: entry.run.date,
        epochDay: entry.epochDay,
        runId,
      });
    }
  }
};

const collectWindowBests = (
  runs: ReadonlyArray<DatedRunPowerCurve>,
  asOfDay: number,
  windowDays: number,
): Map<number, BestEffortCandidate> => {
  const bestByDuration = new Map<number, BestEffortCandidate>();
  const windowed = filterRunsInWindow(runs, asOfDay, windowDays);
  for (let i = 0; i < windowed.length; i += 1) {
    const entry = windowed[i];
    if (entry !== undefined) {
      collectRunBestsInto(bestByDuration, entry);
    }
  }
  return bestByDuration;
};

const maxValidDurationInRun = (run: DatedRunPowerCurve): number => {
  let maxDuration = 0;
  for (let i = 0; i < run.points.length; i += 1) {
    const point = run.points[i];
    if (
      point !== undefined &&
      Number.isFinite(point.durationSeconds) &&
      Number.isFinite(point.watts) &&
      point.watts > 0 &&
      point.durationSeconds > maxDuration
    ) {
      maxDuration = point.durationSeconds;
    }
  }
  return maxDuration;
};

const computeEligibility = (
  runs: ReadonlyArray<DatedRunPowerCurve>,
  asOfDay: number,
  windowDays: number,
): CpEligibilityFlags => {
  let maxDuration = 0;
  const windowed = filterRunsInWindow(runs, asOfDay, windowDays);
  for (let i = 0; i < windowed.length; i += 1) {
    const entry = windowed[i];
    if (entry !== undefined) {
      const runMax = maxValidDurationInRun(entry.run);
      if (runMax > maxDuration) {
        maxDuration = runMax;
      }
    }
  }

  return {
    has3m: maxDuration >= ELIGIBILITY_3M_SECONDS,
    has12m: maxDuration >= ELIGIBILITY_12M_SECONDS,
    has20m: maxDuration >= ELIGIBILITY_20M_SECONDS,
  };
};

const ROLE_ORDER: Readonly<Record<CpEffortRole, number>> = {
  new: 0,
  maintained: 1,
  dropped: 2,
};

const compareProvenanceEfforts = (a: CpProvenanceEffort, b: CpProvenanceEffort): number => {
  if (a.durationSeconds !== b.durationSeconds) {
    return a.durationSeconds - b.durationSeconds;
  }
  if (a.role !== b.role) {
    return ROLE_ORDER[a.role] - ROLE_ORDER[b.role];
  }
  if (a.date !== b.date) {
    return a.date < b.date ? -1 : 1;
  }
  return 0;
};

const resolveManualCp = (manualCpWatts: number | null | undefined): number | null =>
  manualCpWatts !== null &&
  manualCpWatts !== undefined &&
  Number.isFinite(manualCpWatts) &&
  manualCpWatts > 0
    ? manualCpWatts
    : null;

const isSameEffort = (
  previous: BestEffortCandidate | undefined,
  current: BestEffortCandidate,
): boolean =>
  previous !== undefined &&
  previous.watts === current.watts &&
  previous.date === current.date &&
  previous.runId === current.runId;

const buildContributingEfforts = (
  currentBests: Map<number, BestEffortCandidate>,
  previousBests: Map<number, BestEffortCandidate>,
  asOfDay: number,
  windowDays: number,
): ReadonlyArray<CpProvenanceEffort> => {
  const contributingEfforts: Array<CpProvenanceEffort> = [];

  for (const [durationSeconds, current] of currentBests.entries()) {
    const role: CpEffortRole = isSameEffort(previousBests.get(durationSeconds), current)
      ? "maintained"
      : "new";
    contributingEfforts.push({
      durationSeconds,
      watts: current.watts,
      date: current.date,
      runId: current.runId,
      role,
    });
  }

  for (const [durationSeconds, previous] of previousBests.entries()) {
    const dropped = !currentBests.has(durationSeconds) || asOfDay - previous.epochDay > windowDays;
    if (dropped) {
      contributingEfforts.push({
        durationSeconds,
        watts: previous.watts,
        date: previous.date,
        runId: previous.runId,
        role: "dropped",
      });
    }
  }

  contributingEfforts.sort(compareProvenanceEfforts);
  return contributingEfforts;
};

/**
 * Compute Critical Power along with deterministic provenance: auto vs manual
 * mode, contributing effort roles (`new`, `maintained`, `dropped`), and
 * eligibility flags (`has3m`, `has12m`, `has20m`).
 */
export const computeCpProvenance = (
  runs: ReadonlyArray<DatedRunPowerCurve>,
  asOfDate: string,
  options: CpProvenanceOptions = {},
): CpProvenanceResult => {
  const mode: CpMode = options.mode ?? "auto";
  const windowDays = options.windowDays ?? CRITICAL_POWER_WINDOW_DAYS;
  const manualCpWatts = resolveManualCp(options.manualCpWatts);
  const fit = fitCriticalPowerFromWindow(runs, asOfDate, windowDays);
  const effectiveCpWatts =
    mode === "manual" && manualCpWatts !== null
      ? manualCpWatts
      : fit.status === "fitted"
        ? fit.cpWatts
        : null;

  const asOfDay = parseIsoDateToEpochDay(asOfDate);
  if (asOfDay === null || !Number.isFinite(windowDays) || windowDays < 0) {
    return {
      mode,
      fit,
      effectiveCpWatts,
      manualCpWatts,
      eligibility: { has3m: false, has12m: false, has20m: false },
      contributingEfforts: [],
      modelVersion: CP_PROVENANCE_MODEL_VERSION,
    };
  }

  const parsedPrevDay =
    options.previousAsOfDate !== undefined
      ? parseIsoDateToEpochDay(options.previousAsOfDate)
      : null;
  const previousAsOfDay = parsedPrevDay ?? asOfDay - 1;

  return {
    mode,
    fit,
    effectiveCpWatts,
    manualCpWatts,
    eligibility: computeEligibility(runs, asOfDay, windowDays),
    contributingEfforts: buildContributingEfforts(
      collectWindowBests(runs, asOfDay, windowDays),
      collectWindowBests(runs, previousAsOfDay, windowDays),
      asOfDay,
      windowDays,
    ),
    modelVersion: CP_PROVENANCE_MODEL_VERSION,
  };
};
