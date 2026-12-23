/**
 * The step helpers that the review page and its readouts share: the steps
 * of a run on the timeline of its trim, the planned power range of a step,
 * the range that all steps share, the time-weighted mean of a value, the
 * step at a second, and the shares of the time under, in and over the target.
 */
import type { RunDetailDocument, RunStepResult } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { finite, isRep } from "../../format.ts";
import { type PowerDisplay, powerIn } from "../../units.ts";
import { meanOf, MIN_RANGE_SEC, spanOf } from "../../rangeInspector.ts";

/** A planned power range, in watts or as the display counts it. */
export interface PowerRange {
  readonly min: number;
  readonly max: number;
}

/**
 * A run with its powers and its power targets as the display counts them. The
 * shares in target and the heart rate stay the same. The efficiency and the
 * saved values of a run need the detail in watts.
 */
export const shownDetail = (detail: RunDetailDocument, display: PowerDisplay): RunDetailDocument =>
  display.unit === "W"
    ? detail
    : {
        ...detail,
        run: { ...detail.run, averagePowerW: powerIn(detail.run.averagePowerW, display) },
        columns: {
          ...detail.columns,
          powerW: Arr.map(detail.columns.powerW, (watts) => powerIn(watts, display)),
        },
        ...(detail.stepResults === undefined
          ? {}
          : {
              stepResults: Arr.map(detail.stepResults, (step) => ({
                ...step,
                averagePowerW: powerIn(step.averagePowerW, display),
                plannedMinPowerW: powerIn(step.plannedMinPowerW, display),
                plannedMaxPowerW: powerIn(step.plannedMaxPowerW, display),
              })),
            }),
      };

/** The share of the samples under, in and over the target, in percent. */
interface TargetShares {
  readonly under: number;
  readonly in: number;
  readonly over: number;
}

/**
 * The share of the time in, over and under the target of one or more steps,
 * in percent. `null` for a share that the run does not give.
 */
export interface StepShares {
  readonly in: number | null;
  readonly over: number | null;
  readonly under: number | null;
}

/** The shares of a step without a target. */
export const NO_SHARES: StepShares = { in: null, over: null, under: null };

/** The planned power range of a step, or `null` when it is absent or inverted. */
export const stepRange = (step: RunStepResult): PowerRange | null => {
  const min = finite(step.plannedMinPowerW);
  const max = finite(step.plannedMaxPowerW);
  return min !== null && max !== null && min <= max ? { min, max } : null;
};

/** The range that every step with a target shares, or `null` when they differ or none has one. */
export const sharedRange = (steps: ReadonlyArray<RunStepResult>): PowerRange | null => {
  const ranges = Arr.flatMap(steps, (step) => {
    const range = stepRange(step);
    return range === null ? [] : [range];
  });
  return Option.match(Arr.head(ranges), {
    onNone: () => null,
    onSome: (first) =>
      Arr.every(ranges, (range) => range.min === first.min && range.max === first.max)
        ? first
        : null,
  });
};

/**
 * The steps that count for the share in target of a run: the reps, or the
 * only step of a run of one step, also when it is no rep. `StepScore` in
 * `swift/LeveretCore` uses the same rule, and `run-in-target.json` in
 * `packages/contract/vectors` holds the shared cases.
 */
export const countedSteps = (steps: ReadonlyArray<RunStepResult>): ReadonlyArray<RunStepResult> =>
  steps.length === 1 ? steps : Arr.filter(steps, isRep);

/** The time-weighted mean of a value over `steps`, or `null` when no step has it. */
export const weightedMean = (
  steps: ReadonlyArray<RunStepResult>,
  pick: (step: RunStepResult) => number | null,
): number | null => {
  const items = Arr.flatMap(steps, (step) => {
    const value = finite(pick(step));
    return value !== null && step.actualDurationSec > 0
      ? [{ value, seconds: step.actualDurationSec }]
      : [];
  });
  const seconds = Arr.reduce(items, 0, (total, item) => total + item.seconds);
  return seconds === 0
    ? null
    : Arr.reduce(items, 0, (total, item) => total + item.value * item.seconds) / seconds;
};

/**
 * The step that holds an elapsed second, or `undefined` outside the steps.
 * A step holds the seconds from its start up to, but not including, its
 * end. With an inclusive end, the first second after the last work step
 * counts as work, and 599 seconds of work reach the 600 second minimum of
 * the steady section.
 */
export const stepAt = (
  steps: ReadonlyArray<RunStepResult>,
  second: number,
): RunStepResult | undefined =>
  Option.getOrUndefined(
    Arr.findFirst(steps, (step) => second >= step.startedAtSec && second < step.endedAtSec),
  );

/** The side of the target that a power sample is on. */
const sideOf = (watts: number, range: PowerRange): keyof TargetShares =>
  watts > range.max ? "over" : watts < range.min ? "under" : "in";

/**
 * The share of the power samples of `steps` under, in and over the target
 * of their step, in percent. `null` without a sample in a step with a target.
 */
export const targetShares = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
): TargetShares | null => {
  const counts = { under: 0, in: 0, over: 0 };
  for (const [index, second] of detail.columns.elapsedSec.entries()) {
    const step = stepAt(steps, second);
    const range = step === undefined ? null : stepRange(step);
    const watts = finite(detail.columns.powerW[index] ?? null);
    if (range !== null && watts !== null) {
      counts[sideOf(watts, range)] += 1;
    }
  }
  const total = counts.under + counts.in + counts.over;
  return total === 0
    ? null
    : {
        under: (counts.under / total) * 100,
        in: (counts.in / total) * 100,
        over: (counts.over / total) * 100,
      };
};

/** The target of a step with the value of each row that it compares, or `null` without a target. */
const targetSeries = (
  { heartRateBpm, powerW, speedMps }: RunDetailDocument["columns"],
  step: RunStepResult,
): {
  readonly min: number;
  readonly max: number;
  readonly values: ReadonlyArray<number | null>;
} | null => {
  const power = stepRange(step);
  if (power !== null) {
    return { ...power, values: powerW };
  }
  const { plannedMinHeartRateBpm: minBpm, plannedMaxHeartRateBpm: maxBpm } = step;
  if (minBpm !== undefined && maxBpm !== undefined) {
    return { min: minBpm, max: maxBpm, values: heartRateBpm };
  }
  const { plannedMinPaceSecPerKm: minPace, plannedMaxPaceSecPerKm: maxPace } = step;
  return minPace === undefined || maxPace === undefined
    ? null
    : {
        min: minPace,
        max: maxPace,
        // The server counts each speed above zero, so a walk also counts here.
        values: Arr.map(speedMps, (speed) => (speed !== null && speed > 0 ? 1000 / speed : null)),
      };
};

/** Share of the finite values in `[from, end)` that are inside the target of the step, in percent. */
const clippedInTargetPct = (
  columns: RunDetailDocument["columns"],
  step: RunStepResult,
  from: number,
  end: number,
): number | null => {
  const target = targetSeries(columns, step);
  if (target === null) {
    return null;
  }
  const valid = Arr.filter(
    Arr.map(target.values.slice(from, end), finite),
    (value): value is number => value !== null,
  );
  const inside = Arr.filter(valid, (value) => value >= target.min && value <= target.max);
  return valid.length === 0 ? null : Math.round((inside.length / valid.length) * 1000) / 10;
};

/** The index of the first row at or after a second, or the number of rows. */
const firstRowFrom = (elapsedSec: ReadonlyArray<number>, second: number): number =>
  Option.getOrElse(
    Arr.findFirstIndex(elapsedSec, (value) => value >= second),
    () => elapsedSec.length,
  );

/**
 * Recomputes metrics for a step that was cut to `[startSec, endSec)` on the
 * trimmed timeline, with the rule of the server. The row at `endSec` belongs
 * to the next step. Only the distance reaches to that row.
 */
const clippedStepMetrics = (
  detail: RunDetailDocument,
  step: RunStepResult,
  startSec: number,
  endSec: number,
): RunStepResult => {
  const durationSec = Math.max(0, endSec - startSec);
  const plannedDurationSec =
    step.plannedDurationSec === null ? null : Math.min(step.plannedDurationSec, durationSec);
  const base: RunStepResult = {
    ...step,
    startedAtSec: startSec,
    endedAtSec: endSec,
    actualDurationSec: durationSec,
    plannedDurationSec,
    actualDistanceM: 0,
    averagePowerW: null,
    averageHeartRateBpm: null,
    averageSpeedMps: null,
    inTargetPct: null,
  };
  const { columns } = detail;
  const from = firstRowFrom(columns.elapsedSec, startSec);
  const end = firstRowFrom(columns.elapsedSec, endSec);
  if (durationSec < MIN_RANGE_SEC || from >= end) {
    return base;
  }
  const last = Math.min(end, columns.elapsedSec.length - 1);
  return {
    ...base,
    actualDistanceM: spanOf(columns.distanceM, from, last) ?? 0,
    averagePowerW: meanOf(columns.powerW, from, end - 1),
    averageHeartRateBpm: meanOf(columns.heartRateBpm, from, end - 1),
    averageSpeedMps: meanOf(columns.speedMps, from, end - 1),
    inTargetPct: clippedInTargetPct(columns, step, from, end),
  };
};

/** Clips one step to `trim` and recomputes its metrics from the trimmed columns when cut. */
const clippedStep = (
  detail: RunDetailDocument,
  step: RunStepResult,
  trim: { readonly startSec: number; readonly endSec: number },
): RunStepResult => {
  const startSec = Math.max(step.startedAtSec, trim.startSec) - trim.startSec;
  const endSec = Math.min(step.endedAtSec, trim.endSec) - trim.startSec;
  const wasCut = step.startedAtSec < trim.startSec || step.endedAtSec > trim.endSec;
  return wasCut
    ? clippedStepMetrics(detail, step, startSec, endSec)
    : { ...step, startedAtSec: startSec, endedAtSec: endSec };
};

/**
 * The steps of a run on the time axis of its columns. The API keeps the
 * steps on the original timeline, but the columns of a trimmed run start at
 * the trim start. Each step that overlaps the trim range is cut to the range
 * and moved back by the trim start, with clipped step metrics recomputed from
 * the trimmed columns so the structure summary, KPIs, and step totals agree.
 */
export const reviewSteps = (detail: RunDetailDocument): ReadonlyArray<RunStepResult> => {
  const steps = detail.stepResults ?? [];
  const trim = detail.trim;
  if (trim === null || trim === undefined) {
    return steps;
  }
  return Arr.flatMap(steps, (step) =>
    step.endedAtSec <= trim.startSec || step.startedAtSec >= trim.endSec
      ? []
      : [clippedStep(detail, step, trim)],
  );
};

/**
 * The shares of `steps` in, over and under their target. The share in target
 * is the stored share of each step, weighted by its time, as the iPhone app
 * reads it. The rest of the time goes over and under the target as the power
 * samples split it. Without such a split, as for a step that the recorder
 * scored on heart rate or pace, the over and under shares stay `null`.
 */
export const stepShares = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
): StepShares => {
  const share = weightedMean(steps, (step) => step.inTargetPct);
  if (share === null) {
    return NO_SHARES;
  }
  const rest = Math.max(0, 100 - share);
  const samples = targetShares(detail, steps);
  const off = samples === null ? 0 : samples.over + samples.under;
  if (rest === 0) {
    return { in: share, over: 0, under: 0 };
  }
  return samples === null || off === 0
    ? { in: share, over: null, under: null }
    : { in: share, over: (rest * samples.over) / off, under: (rest * samples.under) / off };
};
