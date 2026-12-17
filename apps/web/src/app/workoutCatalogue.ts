/**
 * The workout catalogue of the prepare page: the starter workouts, the
 * edits of the builder, the strip steps, and the W' balance of a workout
 * for one runner. The balance follows the model of `validateWorkout` in
 * `@leveret/workouts`: linear use above critical power and Skiba recovery
 * below it.
 */
import {
  WORKOUT_VERSION,
  type Workout,
  type WorkoutElement,
  type WorkoutRepeat,
  type WorkoutStep,
} from "@leveret/contract/Workout";
import { THRESHOLD_5X4M_WORKOUT, validateWorkout } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";

/** The critical power and the W' of a runner. */
export interface Physiology {
  readonly cpWatts: number;
  readonly wPrimeJoules: number;
}

/** The W' of a runner without a measured value, in joules. */
export const DEFAULT_W_PRIME_J = 20_000;

/** The critical power of a runner without a fitted value, in watts. */
export const DEFAULT_CP_WATTS = 250;

const step = (
  kind: WorkoutStep["kind"],
  name: string,
  seconds: number,
  lowPct: number,
  highPct: number,
): WorkoutStep => ({
  type: "step",
  kind,
  name,
  end: { type: "seconds", seconds },
  target: { type: "percentCp", lowPct, highPct },
});

const workout = (
  id: string,
  name: string,
  family: Workout["family"],
  elements: ReadonlyArray<WorkoutElement>,
): Workout => ({ version: WORKOUT_VERSION, id, name, family, elements });

/** The starter workouts of the catalogue. */
export const STARTER_CATALOGUE: ReadonlyArray<Workout> = [
  THRESHOLD_5X4M_WORKOUT,
  workout("tempo-20m", "20 min tempo", "steady_hard", [
    step("warm-up", "Warm-up", 900, 70, 80),
    step("work", "Tempo", 1200, 88, 92),
    step("cool-down", "Cool-down", 600, 65, 75),
  ]),
  workout("easy-aerobic", "Easy aerobic", "easy", [step("work", "Easy", 2700, 65, 75)]),
  workout("cp-test", "CP test", "test", [
    step("warm-up", "Warm-up", 900, 65, 75),
    step("work", "3 min", 180, 115, 125),
    step("recovery", "Recovery", 1800, 55, 65),
    step("work", "12 min", 720, 100, 106),
    step("cool-down", "Cool-down", 600, 60, 70),
  ]),
];

/** The edits of the builder: the repeat count, and the duration and intensity of a work step. */
interface WorkoutEdits {
  readonly reps: number;
  readonly workSeconds: number;
  readonly workPct: number;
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

/** The edits that leave a workout as the catalogue has it. */
export const editsOf = (base: Workout): WorkoutEdits => {
  const work = firstWorkStep(base.elements);
  const repeat = firstRepeat(base.elements);
  return {
    reps: repeat === undefined ? 1 : repeat.count,
    workSeconds: work?.end.type === "seconds" ? work.end.seconds : 0,
    workPct: (work === undefined ? null : targetMiddle(work.target)) ?? 100,
  };
};

/** `true` when the workout has a repeat block, so the builder offers a repeat count. */
export const hasRepeat = (base: Workout): boolean => firstRepeat(base.elements) !== undefined;

/** The half width of a target band: the band of the catalogue step, or `WORK_BAND_PCT`. */
const bandHalfWidth = (target: WorkoutStep["target"]): number =>
  target.type === "percentCp" ? (target.highPct - target.lowPct) / 2 : WORK_BAND_PCT;

/**
 * The first work step with the edited duration and intensity. Other steps
 * stay. The band keeps the width of the catalogue step around the new
 * middle, so the edits of `editsOf` give back the catalogue band.
 */
const editedStep = (
  original: WorkoutStep,
  first: WorkoutStep,
  edits: WorkoutEdits,
): WorkoutStep => {
  if (original !== first) {
    return original;
  }
  const halfWidth = bandHalfWidth(original.target);
  return {
    ...original,
    end: { type: "seconds", seconds: edits.workSeconds },
    target: {
      type: "percentCp",
      lowPct: edits.workPct - halfWidth,
      highPct: edits.workPct + halfWidth,
    },
  };
};

/** A catalogue workout with the edits of the builder applied to its first work step and repeat. */
export const applyEdits = (base: Workout, edits: WorkoutEdits): Workout => {
  const first = firstWorkStep(base.elements);
  const repeat = firstRepeat(base.elements);
  if (first === undefined) {
    return base;
  }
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

/** The target of a step in words, such as `98-102% CP`. */
const targetText = (item: WorkoutStep): string => {
  switch (item.target.type) {
    case "percentCp":
      return `${Math.round(item.target.lowPct)}-${Math.round(item.target.highPct)}% CP`;
    case "watts":
      return `${Math.round(item.target.minWatts)}-${Math.round(item.target.maxWatts)} W`;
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
    seconds: stepSeconds(item),
    label: item.name,
    detail: targetText(item),
  }));

/** The power of a step for the W' model: the middle of its target, or `null`. */
const stepWatts = (item: WorkoutStep, cpWatts: number): number | null => {
  switch (item.target.type) {
    case "percentCp":
      return (cpWatts * (item.target.lowPct + item.target.highPct)) / 200;
    case "watts":
      return (item.target.minWatts + item.target.maxWatts) / 2;
    case "paceSecPerKm":
    case "heartRateBpm":
    case "none":
      return null;
  }
};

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
  watts: number | null,
  elapsed: number,
  physiology: Physiology,
): number => {
  if (watts === null || watts === physiology.cpWatts) {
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

/** One step in words, such as `10 min warm-up` or `4 min at 98-102% CP`. */
const stepWords = (item: WorkoutStep): string => {
  const time = durationText(stepSeconds(item));
  const target = targetText(item);
  return item.kind === "work" && target !== ""
    ? `${time} at ${target}`
    : `${time} ${Str.toLowerCase(item.name)}`;
};

/**
 * The structure line of a workout (DESIGN.md: the strip in words), such as
 * `10 min warm-up, 5 x 4 min at 98-102% CP, 2 min recovery, 10 min cool-down`.
 */
export const structureLine = (base: Workout): string =>
  Arr.join(
    Arr.flatMap(base.elements, (element) =>
      element.type === "step"
        ? [stepWords(element)]
        : Arr.map(element.steps, (item, index) =>
            index === 0 ? `${element.count} x ${stepWords(item)}` : stepWords(item),
          ),
    ),
    ", ",
  );

/** One step of a workout on its time axis, with the repeat that holds it. */
export interface PlannedBlock {
  readonly kind: WorkoutStep["kind"];
  readonly name: string;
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
  startSeconds,
  seconds: stepSeconds(item),
  lowPct: item.target.type === "percentCp" ? item.target.lowPct : null,
  highPct: item.target.type === "percentCp" ? item.target.highPct : null,
  repeat,
  round,
});

/**
 * The steps of a workout in order on its time axis, with each repeat
 * unrolled. A step inside a repeat carries the index of its repeat element
 * and its round.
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
    clock += stepSeconds(item);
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
  return watts === null || watts >= physiology.cpWatts || seconds <= 0
    ? null
    : { seconds, share: 1 - Math.exp(-seconds / recoveryTau(watts, physiology)) };
};
