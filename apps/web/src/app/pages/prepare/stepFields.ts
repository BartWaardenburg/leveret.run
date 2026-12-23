/**
 * The fields of a step in the builder: the value as the runner reads it, the
 * limits in the same unit, and the step after a typed value. The document
 * stays metric, so a distance and a pace change their unit here.
 */
import {
  MAX_WORKOUT_REPEAT_COUNT,
  type WorkoutStep,
  type WorkoutStepEnd,
  type WorkoutStepTarget,
} from "@leveret/contract/Workout";
import { MAX_STEP_METERS, MAX_STEP_SECONDS, TARGET_LIMITS } from "@leveret/contract/Workouts";
import { type DistanceUnit, METRES_PER_UNIT } from "@leveret/ui/geometry/units";
import * as Schema from "effect/Schema";
import { clockText, typedNumber } from "../../format.ts";
import { parseClock } from "../../plan.ts";
import type { Physiology } from "../../workoutCatalogue.ts";
import { NEW_STEPS } from "./workoutTree.ts";

/** The inputs of a row: the count of a repeat, the length of a step, and the two edges of its target. */
export const RowField = Schema.Literals(["count", "length", "low", "high"]);

export type RowField = typeof RowField.Type;

/** The fields of a step. */
type StepField = Exclude<RowField, "count">;

/** A value on the screen: a number, or a time as `m:ss`. */
type FieldForm = "number" | "clock";

/** A field in the unit of the runner. */
export interface FieldValue {
  readonly form: FieldForm;
  readonly value: number;
  /** The unit in the label of the field. */
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  /** The smallest part of a value that the document keeps. */
  readonly digits: number;
}

/** The field of a repeat count. */
export const countField = (count: number): FieldValue => ({
  form: "number",
  value: count,
  unit: "",
  min: 1,
  max: MAX_WORKOUT_REPEAT_COUNT,
  digits: 0,
});

/** The digits of a distance: 1 m in kilometres. */
const DISTANCE_DIGITS = 3;

/** A value rounded to a number of digits. */
const rounded = (value: number, digits: number): number =>
  Math.round(value * 10 ** digits) / 10 ** digits;

const lengthField = (end: WorkoutStepEnd, unit: DistanceUnit): FieldValue | null => {
  switch (end.type) {
    case "seconds":
      return {
        form: "clock",
        value: end.seconds,
        unit: "min",
        min: 1,
        max: MAX_STEP_SECONDS,
        digits: 0,
      };
    case "meters":
      return {
        form: "number",
        value: end.meters / METRES_PER_UNIT[unit],
        unit,
        min: 0.01,
        max: rounded(MAX_STEP_METERS / METRES_PER_UNIT[unit], DISTANCE_DIGITS),
        digits: DISTANCE_DIGITS,
      };
    case "button":
      return null;
  }
};

/** The low and the high edge of a target, or `null` without one. The low edge of a pace is the fast one. */
const edgesOf = (target: WorkoutStepTarget): readonly [number, number] | null => {
  switch (target.type) {
    case "percentCp":
      return [target.lowPct, target.highPct];
    case "watts":
      return [target.minWatts, target.maxWatts];
    case "paceSecPerKm":
      return [target.minSecondsPerKm, target.maxSecondsPerKm];
    case "heartRateBpm":
      return [target.minBpm, target.maxBpm];
    case "none":
      return null;
  }
};

export type TargetType = WorkoutStepTarget["type"];

/** A target with two edges, or no target. */
const targetOf = (type: TargetType, low: number, high: number): WorkoutStepTarget => {
  switch (type) {
    case "percentCp":
      return { type, lowPct: low, highPct: high };
    case "watts":
      return { type, minWatts: low, maxWatts: high };
    case "paceSecPerKm":
      return { type, minSecondsPerKm: low, maxSecondsPerKm: high };
    case "heartRateBpm":
      return { type, minBpm: low, maxBpm: high };
    case "none":
      return { type };
  }
};

/** The unit of each target with edges. A pace is for one unit of distance. */
export const targetUnit = (type: Exclude<TargetType, "none">, unit: DistanceUnit): string =>
  ({ percentCp: "% CP", watts: "W", paceSecPerKm: `/${unit}`, heartRateBpm: "bpm" })[type];

/** The seconds for one kilometre of a pace of one second for each unit. */
const paceScale = (unit: DistanceUnit): number => METRES_PER_UNIT.km / METRES_PER_UNIT[unit];

const targetField = (
  target: WorkoutStepTarget,
  edge: "low" | "high",
  unit: DistanceUnit,
): FieldValue | null => {
  const edges = edgesOf(target);
  if (edges === null || target.type === "none") {
    return null;
  }
  const value = edge === "low" ? edges[0] : edges[1];
  const { min, max } = TARGET_LIMITS[target.type];
  const shared = { unit: targetUnit(target.type, unit) };
  if (target.type !== "paceSecPerKm") {
    const digits = target.type === "percentCp" ? 1 : 0;
    return { ...shared, form: "number", value, min, max, digits };
  }
  const scale = paceScale(unit);
  return {
    ...shared,
    form: "clock",
    value: value / scale,
    min: Math.round(min / scale),
    max: Math.round(max / scale),
    digits: 0,
  };
};

/** A field of a step, or `null` when the step does not have it. */
export const stepField = (
  step: WorkoutStep,
  field: StepField,
  unit: DistanceUnit,
): FieldValue | null =>
  field === "length" ? lengthField(step.end, unit) : targetField(step.target, field, unit);

/** A value of a field as its text. A percent of a saved workout can have a second digit. */
export const fieldText = ({ form, value, digits }: FieldValue): string =>
  form === "clock" ? clockText(Math.round(value)) : String(rounded(value, Math.max(digits, 2)));

/** The limits of a field in words, such as `1 to 100`. */
export const limitText = ({ form, min, max }: FieldValue): string =>
  form === "clock" ? `${clockText(min)} to ${clockText(max)}` : `${min} to ${max}`;

/** A typed time in seconds: `m:ss`, `h:mm:ss`, or minutes such as `4` and `4.5`. */
const typedSeconds = (text: string): number | null => {
  const minutes = typedNumber(text);
  return minutes === null ? parseClock(text) : Math.round(minutes * 60);
};

/** The value of a typed text, or `null` for a text that the field does not take. */
export const typedValue = (field: FieldValue, text: string): number | null => {
  const value = field.form === "clock" ? typedSeconds(text) : typedNumber(text);
  return value === null || value < field.min || value > field.max ? null : value;
};

/** A typed count. A part of a round is no count. */
export const typedCount = (text: string): number | null => {
  const count = typedValue(countField(1), text);
  return count !== null && Number.isInteger(count) ? count : null;
};

/** The digits of an edge that moves with the other one. They remove the noise of a sum of fractions. */
const EDGE_DIGITS = 3;

/** Tells if the low edge of a target is above the high one. */
export const isReversed = (target: WorkoutStepTarget): boolean => {
  const edges = edgesOf(target);
  return edges !== null && edges[0] > edges[1];
};

/**
 * The target after a change of one edge. An edge that passes the other one
 * takes it along at the same width. The low edge never ends above the high one.
 */
const withEdge = (
  target: Exclude<WorkoutStepTarget, { readonly type: "none" }>,
  edge: "low" | "high",
  value: number,
): WorkoutStepTarget => {
  const [low, high] = edgesOf(target) ?? [value, value];
  const { min, max } = TARGET_LIMITS[target.type];
  const width = Math.max(0, high - low);
  if (edge === "low") {
    const moved = Math.min(max, rounded(value + width, EDGE_DIGITS));
    return targetOf(target.type, value, value <= high ? high : Math.max(value, moved));
  }
  const moved = Math.max(min, rounded(value - width, EDGE_DIGITS));
  return targetOf(target.type, value >= low ? low : Math.min(value, moved), value);
};

/** The step after a value of `typedValue`. */
export const withStepField = (
  step: WorkoutStep,
  field: StepField,
  value: number,
  unit: DistanceUnit,
): WorkoutStep => {
  if (field === "length") {
    const end: WorkoutStepEnd =
      step.end.type === "meters"
        ? {
            type: "meters",
            // The limit has more digits than the field, so its text can be a part of a metre above it.
            meters: Math.min(MAX_STEP_METERS, Math.round(value * METRES_PER_UNIT[unit])),
          }
        : { type: "seconds", seconds: value };
    return step.end.type === "button" ? step : { ...step, end };
  }
  const { target } = step;
  if (target.type === "none") {
    return step;
  }
  const { min, max } = TARGET_LIMITS[target.type];
  const stored =
    target.type === "paceSecPerKm"
      ? Math.min(max, Math.max(min, value * paceScale(unit)))
      : rounded(value, target.type === "percentCp" ? 1 : 0);
  return { ...step, target: withEdge(target, field, stored) };
};

export type EndType = WorkoutStepEnd["type"];

/** The speed that changes a time into a distance of about the same length, in metres per second. */
const LENGTH_SPEED_MPS = 3;

/**
 * The end of a step in seconds, metres or until the button, of about the same
 * length, or `null` when that length is above the limit of the new end.
 */
export const endOf = (
  end: WorkoutStepEnd,
  type: EndType,
  unit: DistanceUnit,
): WorkoutStepEnd | null => {
  const seconds =
    end.type === "seconds"
      ? end.seconds
      : end.type === "meters"
        ? end.meters / LENGTH_SPEED_MPS
        : NEW_SECONDS;
  switch (type) {
    case end.type:
      return end;
    case "seconds": {
      const time = Math.max(1, Math.round(seconds / 30)) * 30;
      return time > MAX_STEP_SECONDS ? null : { type: "seconds", seconds: time };
    }
    case "meters": {
      const tenth = METRES_PER_UNIT[unit] / 10;
      const tenths = Math.max(1, Math.round((seconds * LENGTH_SPEED_MPS) / tenth));
      const meters = Math.round(tenths * tenth);
      return meters > MAX_STEP_METERS ? null : { type: "meters", meters };
    }
    default:
      return { type: "button" };
  }
};

/** The time of a step that had none. */
const NEW_SECONDS = 300;

/** The CP and the speed that change a target into another unit. */
export type TargetRunner = Pick<Physiology, "cpWatts" | "speedPerWatt">;

/** The speed at critical power of a runner without a prediction, in metres per second. */
const DEFAULT_CP_SPEED_MPS = 4;

/** The first heart rate target of hard work, and of each other step, in beats per minute. */
const NEW_HEART_RATES = { work: [160, 170], other: [130, 145] } as const;

/** The step of a new pace target, in seconds. */
const PACE_STEP_SECONDS = 5;

/** A power as a pace for one kilometre, on a round number of seconds in the unit of the runner. */
const paceOf = (watts: number, { cpWatts, speedPerWatt }: TargetRunner, unit: DistanceUnit) => {
  const speed = watts * (speedPerWatt ?? DEFAULT_CP_SPEED_MPS / cpWatts);
  const scale = paceScale(unit);
  const shown = METRES_PER_UNIT.km / speed / scale;
  return Math.round(shown / PACE_STEP_SECONDS) * PACE_STEP_SECONDS * scale;
};

/** The power band of a step in watts: its own band, or the band of a new step of its kind. */
const wattsOf = ({ kind, target }: WorkoutStep, cpWatts: number): readonly [number, number] => {
  if (target.type === "watts") {
    return [target.minWatts, target.maxWatts];
  }
  const share = target.type === "percentCp" ? target : NEW_STEPS[kind].target;
  const [low, high] = edgesOf(share) ?? [70, 80];
  return [(cpWatts * low) / 100, (cpWatts * high) / 100];
};

/** The words for a length or a target that stays, because the chosen unit does not hold it. */
const refusalText = (field: FieldValue | null): string =>
  field === null ? "Not changed" : `Not changed: ${limitText(field)} ${field.unit}`;

/** Why a step keeps its end, with the limits of the end that the runner chose. */
export const endRefusal = (type: EndType, unit: DistanceUnit): string =>
  refusalText(lengthField(type === "button" ? { type } : lengthOne(type), unit));

/** The shortest end of a type. */
const lengthOne = (type: Exclude<EndType, "button">): WorkoutStepEnd =>
  type === "seconds" ? { type, seconds: 1 } : { type, meters: 1 };

/** Why a step keeps its target, with the limits of the target that the runner chose. */
export const targetRefusal = (type: TargetType, unit: DistanceUnit): string =>
  refusalText(targetField(targetOf(type, 1, 1), "low", unit));

/**
 * The target of a step in another unit, or `null` when an edge is outside the
 * limits of that unit. A power stays the same power, and gives the pace of the runner.
 */
export const targetIn = (
  step: WorkoutStep,
  type: TargetType,
  runner: TargetRunner,
  unit: DistanceUnit,
): WorkoutStepTarget | null => {
  if (type === step.target.type) {
    return step.target;
  }
  if (type === "none") {
    return { type };
  }
  if (type === "heartRateBpm") {
    const [low, high] = NEW_HEART_RATES[step.kind === "work" ? "work" : "other"];
    return targetOf(type, low, high);
  }
  const { min, max } = TARGET_LIMITS[type];
  const inside = (low: number, high: number): WorkoutStepTarget | null =>
    low >= min && high <= max ? targetOf(type, low, high) : null;
  const [low, high] = wattsOf(step, runner.cpWatts);
  if (type === "paceSecPerKm") {
    return inside(paceOf(high, runner, unit), paceOf(low, runner, unit));
  }
  const shown = (watts: number): number =>
    type === "watts" ? Math.round(watts) : rounded((watts / runner.cpWatts) * 100, 1);
  return inside(shown(low), shown(high));
};
