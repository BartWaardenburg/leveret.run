/**
 * The workouts of the prepare page and the plan page: the edits of the
 * builder, the strip steps, and the W' balance of a workout for one runner.
 * The balance follows the model of `validateWorkout` in
 * `@leveret/workouts`: linear use above critical power and Skiba recovery
 * below it.
 */
import type {
  Workout,
  WorkoutElement,
  WorkoutRepeat,
  WorkoutStep,
} from "@leveret/contract/Workout";
import { stepWatts, validateWorkout } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { distanceInput, IN_WATTS, type PowerDisplay, powerNumber, withPowerUnit } from "./units.ts";

/** The critical power, the W' and the speed of a runner. */
export interface Physiology {
  readonly cpWatts: number;
  readonly wPrimeJoules: number;
  /** The metres per second for each watt. It gives the time of a distance step. Absent when not known. */
  readonly speedPerWatt?: number;
}

/** The W' of a runner without a measured value, in joules. */
export const DEFAULT_W_PRIME_J = 20_000;

/** The critical power of a runner without a fitted value, in watts. */
export const DEFAULT_CP_WATTS = 250;

/** The unit of the length of a work step, and the seconds or metres of one unit. */
interface LengthUnit {
  readonly label: "min" | "m" | "km";
  readonly size: number;
}

/** The distance from which a step shows its length in kilometres. A whole kilometre always does. */
const KM_FROM_METERS = 3000;

/** The unit of the length of a step, or `null` for a step that the runner ends with the button. */
const lengthUnitOf = (end: WorkoutStep["end"]): LengthUnit | null => {
  switch (end.type) {
    case "seconds":
      return { label: "min", size: 60 };
    case "meters":
      return end.meters >= KM_FROM_METERS || end.meters % 1000 === 0
        ? { label: "km", size: 1000 }
        : { label: "m", size: 1 };
    case "button":
      return null;
  }
};

/** The length of a step in seconds or in metres, or 0 for a step until the button. */
const lengthOf = (end: WorkoutStep["end"]): number => {
  switch (end.type) {
    case "seconds":
      return end.seconds;
    case "meters":
      return end.meters;
    case "button":
      return 0;
  }
};

/** The end of a step with another length. A step until the button stays. */
const withLength = (end: WorkoutStep["end"], length: number): WorkoutStep["end"] => {
  switch (end.type) {
    case "seconds":
      return { type: "seconds", seconds: length };
    case "meters":
      return { type: "meters", meters: length };
    case "button":
      return end;
  }
};

/**
 * The edits of the builder: the repeat count, and the length and the
 * intensity of the first work step. The length is in seconds or in metres,
 * as the end of the step. The intensity is `null` without a percent-of-CP
 * target.
 */
interface WorkoutEdits {
  readonly reps: number;
  readonly workLength: number;
  readonly workPct: number | null;
}

/** The half width of a work target without a percent-of-CP band, in percent of CP. */
const WORK_BAND_PCT = 2;

/** The middle of a percent-of-CP target, or `null` for another target. */
const targetMiddle = (target: WorkoutStep["target"]): number | null =>
  target.type === "percentCp" ? (target.lowPct + target.highPct) / 2 : null;

/** The first work step of a workout, inside or outside a repeat. */
const firstWorkStep = (elements: ReadonlyArray<WorkoutElement>): WorkoutStep | undefined => {
  for (const element of elements) {
    const steps = element.type === "repeat" ? element.steps : [element];
    const found = Arr.findFirst(steps, (candidate) => candidate.kind === "work");
    if (Option.isSome(found)) {
      return found.value;
    }
  }
  return undefined;
};

/** The first repeat of a workout, or `undefined`. */
const firstRepeat = (elements: ReadonlyArray<WorkoutElement>): WorkoutRepeat | undefined =>
  Option.getOrUndefined(
    Arr.findFirst(elements, (element): element is WorkoutRepeat => element.type === "repeat"),
  );

/** The edits that leave a workout as it is. */
export const editsOf = (base: Workout): WorkoutEdits => {
  const work = firstWorkStep(base.elements);
  const repeat = firstRepeat(base.elements);
  return {
    reps: repeat === undefined ? 1 : repeat.count,
    workLength: work === undefined ? 0 : lengthOf(work.end),
    workPct: work === undefined ? null : targetMiddle(work.target),
  };
};

/** The unit of the length of the first work step, or `null` when it has no length. */
export const workLengthUnit = (base: Workout): LengthUnit | null => {
  const work = firstWorkStep(base.elements);
  return work === undefined ? null : lengthUnitOf(work.end);
};

/** `true` when the workout has a repeat block, so the builder offers a repeat count. */
export const hasRepeat = (base: Workout): boolean => firstRepeat(base.elements) !== undefined;

/** The half width of a target band: the band of the step, or `WORK_BAND_PCT`. */
const bandHalfWidth = (target: WorkoutStep["target"]): number =>
  target.type === "percentCp" ? (target.highPct - target.lowPct) / 2 : WORK_BAND_PCT;

/**
 * The first work step with the edited length and intensity. Other steps
 * stay. The band keeps its width around the new middle, so the edits of
 * `editsOf` give back the same band. A target that is not a percent of CP
 * stays.
 */
const editedStep = (
  original: WorkoutStep,
  first: WorkoutStep | undefined,
  edits: WorkoutEdits,
): WorkoutStep => {
  if (original !== first) {
    return original;
  }
  const halfWidth = bandHalfWidth(original.target);
  return {
    ...original,
    end: withLength(original.end, edits.workLength),
    target:
      original.target.type === "percentCp" && edits.workPct !== null
        ? {
            type: "percentCp",
            lowPct: edits.workPct - halfWidth,
            highPct: edits.workPct + halfWidth,
          }
        : original.target,
  };
};

/** A workout with the edits of the builder applied to its first work step and repeat. */
export const applyEdits = (base: Workout, edits: WorkoutEdits): Workout => {
  const first = firstWorkStep(base.elements);
  const repeat = firstRepeat(base.elements);
  return {
    ...base,
    elements: Arr.map(base.elements, (element): WorkoutElement => {
      if (element.type === "step") {
        return editedStep(element, first, edits);
      }
      return {
        ...element,
        count: element === repeat ? edits.reps : element.count,
        steps: Arr.map(element.steps, (inner) => editedStep(inner, first, edits)),
      };
    }),
  };
};

/** The steps of a workout in order, with each repeat unrolled. */
const flatSteps = (elements: ReadonlyArray<WorkoutElement>): ReadonlyArray<WorkoutStep> =>
  Arr.flatMap(elements, (element) =>
    element.type === "step" ? [element] : Arr.flatten(Arr.replicate(element.steps, element.count)),
  );

/**
 * The speed that places a distance step on the time axis of a drawing. The
 * drawing then shows no times.
 */
const DRAWN_SPEED_MPS = 3;

/** The time that a drawing gives to a step until the button, in seconds. */
const DRAWN_BUTTON_SECONDS = 300;

/** The width of a step in a drawing, in seconds. */
const drawnSeconds = (item: WorkoutStep): number => {
  switch (item.end.type) {
    case "seconds":
      return item.end.seconds;
    case "meters":
      return item.end.meters / DRAWN_SPEED_MPS;
    case "button":
      return DRAWN_BUTTON_SECONDS;
  }
};

/** `true` when each step of a workout ends on time, so its time axis is exact. */
export const isTimed = (base: Workout): boolean =>
  Arr.every(flatSteps(base.elements), (item) => item.end.type === "seconds");

/** `true` when the W' balance of a workout is known: each work step has a time and a power target. */
export const hasBalance = (base: Workout): boolean =>
  Arr.every(
    flatSteps(base.elements),
    (item) =>
      item.kind !== "work" ||
      (item.end.type === "seconds" &&
        (item.target.type === "percentCp" || item.target.type === "watts")),
  );

/** The duration of a step in seconds. A distance or button step has no known duration. */
const stepSeconds = (item: WorkoutStep): number =>
  item.end.type === "seconds" ? item.end.seconds : 0;

/** The total duration of the timed steps of a workout, in seconds. */
export const workoutSeconds = (base: Workout): number =>
  Arr.reduce(flatSteps(base.elements), 0, (sum, item) => sum + stepSeconds(item));

/** The step kinds of the workout strip, by the step kinds of the contract. */
const STRIP_KINDS = {
  "warm-up": "warmUp",
  work: "work",
  recovery: "recovery",
  "cool-down": "coolDown",
} as const satisfies Record<WorkoutStep["kind"], string>;

/** The target of a step in words, such as `98-102% CP`. A target in watts shows in the unit of `display`. */
const targetText = (item: WorkoutStep, display: PowerDisplay = IN_WATTS): string => {
  switch (item.target.type) {
    case "percentCp":
      return `${Math.round(item.target.lowPct)}-${Math.round(item.target.highPct)}% CP`;
    case "watts":
      return withPowerUnit(
        `${powerNumber(item.target.minWatts, display)}-${powerNumber(item.target.maxWatts, display)}`,
        display.unit,
      );
    case "paceSecPerKm":
    case "heartRateBpm":
    case "none":
      return "";
  }
};

/** One step of the workout strip. */
interface StripStep {
  readonly kind: (typeof STRIP_KINDS)[WorkoutStep["kind"]];
  readonly seconds: number;
  readonly label: string;
  readonly detail: string;
}

/** The steps of the workout strip: kind, duration, name and target. */
export const stripSteps = (base: Workout): ReadonlyArray<StripStep> =>
  Arr.map(flatSteps(base.elements), (item) => ({
    kind: STRIP_KINDS[item.kind],
    seconds: drawnSeconds(item),
    label: item.name,
    detail: targetText(item),
  }));

/** A distance step as a step in seconds. Another step stays, and so does each step without a speed. */
const timedStep = (item: WorkoutStep, { cpWatts, speedPerWatt }: Physiology): WorkoutStep =>
  item.end.type !== "meters" || speedPerWatt === undefined
    ? item
    : {
        ...item,
        end: {
          type: "seconds",
          seconds: item.end.meters / (speedPerWatt * stepWatts(item, cpWatts)),
        },
      };

/**
 * A workout with its distance steps in seconds at the speed of the runner. The
 * W' balance of a workout needs these times.
 */
export const timedWorkout = (base: Workout, physiology: Physiology): Workout => ({
  ...base,
  elements: Arr.map(base.elements, (element): WorkoutElement =>
    element.type === "step"
      ? timedStep(element, physiology)
      : { ...element, steps: Arr.map(element.steps, (inner) => timedStep(inner, physiology)) },
  ),
});

/** One point of the W' balance trace: the elapsed seconds and the balance in joules. */
export interface BalancePoint {
  readonly seconds: number;
  readonly joules: number;
}

/** The time between two points of the balance trace inside a step, in seconds. */
const TRACE_STEP_SECONDS = 15;

/** The time constant of the W' recovery below CP, in seconds (Skiba 2012). */
const recoveryTau = (watts: number, physiology: Physiology): number =>
  546 * Math.exp(-0.01 * (physiology.cpWatts - watts)) + 316;

/** The balance after `elapsed` seconds of one step that starts at `start` joules. */
const balanceAfter = (
  start: number,
  watts: number,
  elapsed: number,
  physiology: Physiology,
): number => {
  if (watts === physiology.cpWatts) {
    return start;
  }
  if (watts > physiology.cpWatts) {
    return start - (watts - physiology.cpWatts) * elapsed;
  }
  return (
    physiology.wPrimeJoules -
    (physiology.wPrimeJoules - start) * Math.exp(-elapsed / recoveryTau(watts, physiology))
  );
};

/** The W' balance over a workout, from the start to the end of the last timed step. */
export const wPrimeTrace = (base: Workout, physiology: Physiology): ReadonlyArray<BalancePoint> => {
  const points: Array<BalancePoint> = [{ seconds: 0, joules: physiology.wPrimeJoules }];
  let clock = 0;
  let balance = physiology.wPrimeJoules;
  for (const item of flatSteps(base.elements)) {
    const seconds = stepSeconds(item);
    const watts = stepWatts(item, physiology.cpWatts);
    for (let elapsed = TRACE_STEP_SECONDS; elapsed < seconds; elapsed += TRACE_STEP_SECONDS) {
      points.push({
        seconds: clock + elapsed,
        joules: balanceAfter(balance, watts, elapsed, physiology),
      });
    }
    balance = balanceAfter(balance, watts, seconds, physiology);
    clock += seconds;
    points.push({ seconds: clock, joules: balance });
  }
  return points;
};

/** The lowest W' balance of a trace, in joules. */
export const lowestBalance = (trace: ReadonlyArray<BalancePoint>): number =>
  Arr.reduce(trace, Infinity, (low, point) => Math.min(low, point.joules));

/** The share of the W' that a balance in joules keeps, from 0 to 1. */
export const balanceShare = (joules: number, physiology: Physiology): number =>
  Math.min(1, Math.max(0, joules / physiology.wPrimeJoules));

/** The lowest share of W' below which the design calls a workout tight. */
export const SAFETY_SHARE = 0.25;

/** The verdict of the W' check: feasible, or the reason that the workout fails. */
type WorkoutVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly stepName: string | null };

/** Checks a workout with `validateWorkout` of `@leveret/workouts`. */
export const workoutVerdict = (base: Workout, physiology: Physiology): WorkoutVerdict =>
  Effect.runSync(
    validateWorkout(base, physiology).pipe(
      Effect.match({
        onSuccess: (): WorkoutVerdict => ({ ok: true }),
        onFailure: (error): WorkoutVerdict => ({
          ok: false,
          reason: error.message,
          stepName: error.stepName ?? null,
        }),
      }),
    ),
  );

/** A duration in words: whole minutes as `4 min`, other durations as `m:ss`. */
const durationText = (seconds: number): string =>
  seconds % 60 === 0
    ? `${seconds / 60} min`
    : `${Math.floor(seconds / 60)}:${Str.padStart(2, "0")(String(seconds % 60))}`;

/**
 * The end of a step in words, such as `4 min` or `800 m`, or an empty text for
 * the button. In miles each distance is in miles, such as `0.5 mi`.
 */
export const endText = (item: WorkoutStep, distanceUnit: DistanceUnit = "km"): string => {
  if (item.end.type === "meters" && distanceUnit === "mi") {
    return `${distanceInput(item.end.meters, distanceUnit)} ${distanceUnit}`;
  }
  const unit = lengthUnitOf(item.end);
  if (unit === null) {
    return "";
  }
  return unit.label === "min"
    ? durationText(lengthOf(item.end))
    : `${Math.round((lengthOf(item.end) / unit.size) * 10) / 10} ${unit.label}`;
};

/** One step in words, such as `10 min warm-up` or `4 min at 98-102% CP`. */
const stepWords = (item: WorkoutStep, display: PowerDisplay): string => {
  const target = targetText(item, display);
  const words = item.kind === "work" && target !== "" ? `at ${target}` : Str.toLowerCase(item.name);
  return Str.trim(`${endText(item)} ${words}`);
};

/**
 * The structure line of a workout (DESIGN.md: the strip in words), such as
 * `10 min warm-up, 5 x 4 min at 98-102% CP, 2 min recovery, 10 min cool-down`.
 */
export const structureLine = (base: Workout, display: PowerDisplay = IN_WATTS): string =>
  Arr.join(
    Arr.flatMap(base.elements, (element) =>
      element.type === "step"
        ? [stepWords(element, display)]
        : Arr.map(element.steps, (item, index) =>
            index === 0
              ? `${element.count} x ${stepWords(item, display)}`
              : stepWords(item, display),
          ),
    ),
    ", ",
  );

/** One step of a workout on its time axis, with the repeat that holds it. */
export interface PlannedBlock {
  readonly kind: WorkoutStep["kind"];
  readonly name: string;
  /** The end of the step in words, such as `4 min`. */
  readonly end: string;
  readonly startSeconds: number;
  readonly seconds: number;
  readonly lowPct: number | null;
  readonly highPct: number | null;
  /** The index of the repeat element that holds the step, or `null` outside a repeat. */
  readonly repeat: number | null;
  /** The round of the repeat, from 1, or `null` outside a repeat. */
  readonly round: number | null;
}

/** The planned block of one step that starts at `startSeconds`. */
const blockOf = (
  item: WorkoutStep,
  startSeconds: number,
  repeat: number | null,
  round: number | null,
): PlannedBlock => ({
  kind: item.kind,
  name: item.name,
  end: endText(item),
  startSeconds,
  seconds: drawnSeconds(item),
  lowPct: item.target.type === "percentCp" ? item.target.lowPct : null,
  highPct: item.target.type === "percentCp" ? item.target.highPct : null,
  repeat,
  round,
});

/**
 * The steps of a workout in order on its time axis, with each repeat
 * unrolled. A step without a time takes the width of `drawnSeconds`. A step
 * inside a repeat carries the index of its repeat element and its round.
 */
export const plannedBlocks = (base: Workout): ReadonlyArray<PlannedBlock> => {
  const placed = Arr.flatMap(
    base.elements,
    (
      element,
      index,
    ): ReadonlyArray<{
      readonly item: WorkoutStep;
      readonly repeat: number | null;
      readonly round: number | null;
    }> =>
      element.type === "step"
        ? [{ item: element, repeat: null, round: null }]
        : Arr.flatMap(element.count < 1 ? [] : Arr.range(1, element.count), (round) =>
            Arr.map(element.steps, (item) => ({ item, repeat: index, round })),
          ),
  );
  const blocks: Array<PlannedBlock> = [];
  let clock = 0;
  for (const { item, repeat, round } of placed) {
    blocks.push(blockOf(item, clock, repeat, round));
    clock += drawnSeconds(item);
  }
  return blocks;
};

/** The half width of the target band of the first work step, in percent of CP. */
export const workBandHalfWidth = (base: Workout): number => {
  const work = firstWorkStep(base.elements);
  return work === undefined ? WORK_BAND_PCT : bandHalfWidth(work.target);
};

/** The watts that the stress case adds to the upper edge of each work band. */
export const STRESS_OVER_WATTS = 20;

/** The upper edge of the band of a step in watts, or `null` for a step without a power band. */
const upperWatts = (item: WorkoutStep, cpWatts: number): number | null => {
  switch (item.target.type) {
    case "percentCp":
      return (cpWatts * item.target.highPct) / 100;
    case "watts":
      return item.target.maxWatts;
    case "paceSecPerKm":
    case "heartRateBpm":
    case "none":
      return null;
  }
};

/** A work step at the upper edge of its band plus `STRESS_OVER_WATTS`. Other steps stay. */
const stressedStep = (item: WorkoutStep, cpWatts: number): WorkoutStep => {
  const upper = upperWatts(item, cpWatts);
  if (item.kind !== "work" || upper === null) {
    return item;
  }
  const watts = upper + STRESS_OVER_WATTS;
  return { ...item, target: { type: "watts", minWatts: watts, maxWatts: watts } };
};

/**
 * The stress case of a workout: each work step at the upper edge of its
 * band plus `STRESS_OVER_WATTS`. The W' chart draws this case. The verdict
 * of `workoutVerdict` checks the planned targets.
 */
export const stressCase = (base: Workout, cpWatts: number): Workout => ({
  ...base,
  elements: Arr.map(base.elements, (element): WorkoutElement =>
    element.type === "step"
      ? stressedStep(element, cpWatts)
      : { ...element, steps: Arr.map(element.steps, (inner) => stressedStep(inner, cpWatts)) },
  ),
});

/** The watts of the first work step in the stress case, or `null` without a power band. */
export const stressWatts = (base: Workout, cpWatts: number): number | null => {
  const work = firstWorkStep(base.elements);
  const upper = work === undefined ? null : upperWatts(work, cpWatts);
  return upper === null ? null : upper + STRESS_OVER_WATTS;
};

/** The first recovery step of a workout, with the share of the W' gap that it gives back. */
export const firstRecovery = (
  base: Workout,
  physiology: Physiology,
): { readonly seconds: number; readonly share: number } | null => {
  const recovery = Arr.findFirst(
    flatSteps(base.elements),
    (item) => item.kind === "recovery" && item.end.type === "seconds",
  );
  if (Option.isNone(recovery)) {
    return null;
  }
  const seconds = stepSeconds(recovery.value);
  const watts = stepWatts(recovery.value, physiology.cpWatts);
  return watts >= physiology.cpWatts || seconds <= 0
    ? null
    : { seconds, share: 1 - Math.exp(-seconds / recoveryTau(watts, physiology)) };
};
