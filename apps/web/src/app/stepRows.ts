/**
 * The steps of a planned workout with their targets in the unit of the
 * runner: a repeat is one row per step, with its count. The server gives the
 * steps in absolute numbers. Without a critical power it gives none, and the
 * percent of critical power of the workout is the target.
 */
import type { PreparedStep, StepTarget } from "@leveret/contract/PreparedRun";
import type { Workout, WorkoutStep, WorkoutStepTarget } from "@leveret/contract/Workout";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { numberText } from "./format.ts";
import { paceNumber, type PowerDisplay, powerNumber } from "./units.ts";
import { endText } from "./workoutCatalogue.ts";

/** A target range as text, with the unit that its column head shows. */
interface TargetRange {
  readonly unit: string;
  readonly from: string;
  readonly to: string;
}

/** One row of the steps of a workout. */
export interface StepRow {
  readonly key: string;
  /** `true` for the first step of a repeat, and for a step outside one. */
  readonly isFirst: boolean;
  /** The rounds of the repeat that holds the step, or 1. */
  readonly count: number;
  readonly name: string;
  readonly kind: WorkoutStep["kind"];
  /** The end of the step in the unit of the runner, such as `4 min`, or an empty text for the button. */
  readonly end: string;
  readonly target: TargetRange | null;
}

/** How the runner reads a target. */
export interface TargetUnits {
  readonly display: PowerDisplay;
  readonly unit: DistanceUnit;
}

const powerRange = (low: number, high: number, display: PowerDisplay): TargetRange => ({
  unit: display.unit,
  from: powerNumber(low, display),
  to: powerNumber(high, display),
});

/** A pace range from its fast end to its slow end. */
const paceRange = (fast: number, slow: number, unit: DistanceUnit): TargetRange => ({
  unit: `/${unit}`,
  from: paceNumber(fast, unit),
  to: paceNumber(slow, unit),
});

const heartRateRange = (low: number, high: number): TargetRange => ({
  unit: "bpm",
  from: numberText(low),
  to: numberText(high),
});

/** The range of a target that the server resolved. */
const preparedRange = (target: StepTarget, { display, unit }: TargetUnits): TargetRange | null => {
  switch (target.type) {
    case "power":
      return powerRange(target.minWatts, target.maxWatts, display);
    case "pace":
      return paceRange(target.minSecondsPerKilometer, target.maxSecondsPerKilometer, unit);
    case "heartRate":
      return heartRateRange(target.minBeatsPerMinute, target.maxBeatsPerMinute);
    case "none":
      return null;
  }
};

/** The range of a target as the workout has it. */
const workoutRange = (
  target: WorkoutStepTarget,
  { display, unit }: TargetUnits,
): TargetRange | null => {
  switch (target.type) {
    case "percentCp":
      return { unit: "% CP", from: numberText(target.lowPct), to: numberText(target.highPct) };
    case "watts":
      return powerRange(target.minWatts, target.maxWatts, display);
    case "paceSecPerKm":
      return paceRange(target.minSecondsPerKm, target.maxSecondsPerKm, unit);
    case "heartRateBpm":
      return heartRateRange(target.minBpm, target.maxBpm);
    case "none":
      return null;
  }
};

/** The rows of a workout. `steps` are its steps from the server, with each repeat unrolled. */
export const stepRows = (
  { elements }: Workout,
  steps: ReadonlyArray<PreparedStep>,
  units: TargetUnits,
): ReadonlyArray<StepRow> => {
  let first = 0;
  return Arr.flatMap(elements, (element, index) => {
    const count = element.type === "step" ? 1 : element.count;
    const inner = element.type === "step" ? [element] : element.steps;
    const start = first;
    first += count * inner.length;
    return Arr.map(inner, (step, offset): StepRow => {
      const prepared = steps[start + offset];
      return {
        key: `${index}-${offset}`,
        isFirst: offset === 0,
        count,
        name: step.name,
        kind: step.kind,
        end: endText(step, units.unit),
        target:
          prepared === undefined
            ? workoutRange(step.target, units)
            : preparedRange(prepared.target, units),
      };
    });
  });
};

/** A target range in one text, such as `285-300 W` or `98-102% CP`. */
export const rangeWithUnit = ({ unit, from, to }: TargetRange): string =>
  `${from}-${to}${Str.startsWith("%")(unit) ? "" : " "}${unit}`;

/** The count and the end of a row, such as `5 x 4 min`. */
export const rowExtent = ({ count, end }: StepRow): string =>
  count === 1 ? end : Str.trim(`${count} x ${end}`);

/** The first work step with a target, or `null`. */
export const workRow = (rows: ReadonlyArray<StepRow>): StepRow | null =>
  Arr.filter(rows, ({ kind, target }) => kind === "work" && target !== null)[0] ?? null;

/** The steps in one line, such as `10 min warm-up, 5 x 4 min 285-300 W, 2 min recovery`. */
export const stepsLine = (rows: ReadonlyArray<StepRow>): string =>
  Arr.join(
    Arr.map(rows, (row) => {
      const extent = row.isFirst ? rowExtent(row) : row.end;
      const words =
        row.kind === "work" && row.target !== null
          ? rangeWithUnit(row.target)
          : Str.toLowerCase(row.name);
      return Str.trim(`${extent} ${words}`);
    }),
    ", ",
  );
