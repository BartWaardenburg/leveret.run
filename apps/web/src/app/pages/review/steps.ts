/**
 * The step helpers that the review page and its readouts share: the planned
 * power range of a step, the range that all steps share, the time-weighted
 * mean of a value, the step at a second, and the shares of the samples
 * under, in and over the target.
 */
import type { RunDetailDocument, RunStepResult } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { finite } from "../../format.ts";

/** A planned power range, in watts. */
export interface PowerRange {
  readonly min: number;
  readonly max: number;
}

/** The share of the samples under, in and over the target, in percent. */
interface TargetShares {
  readonly under: number;
  readonly in: number;
  readonly over: number;
}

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
