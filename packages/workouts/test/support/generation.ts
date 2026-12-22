import type { Adaptation } from "@leveret/models/PlanAdaptation";
import { formatEpochDayToIsoDate } from "@leveret/models/IsoDate";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import { mondayOf } from "../../src/generate/Calendar.ts";
import type { KeptRun, RecordedRun } from "../../src/generate/Marks.ts";
import { buildPlan, type GeneratedWeek, type PlanInput } from "../../src/generate/Plan.ts";
import type { TemplateRun } from "../../src/generate/Progress.ts";

/** Monday 2026-12-21. */
export const MONDAY = 20808;

const HARD_TEMPLATES = ["tempo", "steady-reps", "reps-threshold", "reps-vo2"];

/** The changes to a default input. `longestRunKm` is the longest run of the week before. */
interface InputChanges extends Partial<PlanInput> {
  readonly longestRunKm?: number;
}

/** The days of 8 weeks with a run on each weekday of the runner. */
const trainedBefore = (monday: number, weekdays: ReadonlyArray<number>): ReadonlyArray<number> =>
  Arr.flatMap(Arr.range(1, 8), (back) =>
    Arr.map(weekdays, (weekday) => monday - 7 * back + weekday),
  );

/** A plan of a healthy runner, with the race on the Sunday of the last week. */
export const planInput = (
  weeks: number,
  { longestRunKm = 14, ...changes }: InputChanges = {},
): PlanInput => {
  const fitness = changes.weekEndFitness?.at(-1) ?? 45;
  const { runDays = { weekdays: [1, 2, 3, 5, 6], longDay: 6 }, today = MONDAY } = changes;
  return {
    today: MONDAY,
    firstMonday: MONDAY,
    raceDay: MONDAY + weeks * 7 - 1,
    raceDistanceM: 21_097.5,
    runner: { cpWatts: 270, wPrimeJoules: 18_000, speedMps: 3 },
    weekEndFitness: [fitness, fitness, fitness, fitness],
    meanWeeklyLoad: fitness * 7,
    firstRunDay: MONDAY - 400,
    historyFrom: changes.firstRunDay ?? MONDAY - 400,
    past: [
      {
        start: mondayOf(changes.today ?? MONDAY) - 7,
        load: changes.meanWeeklyLoad ?? 0,
        longestKm: longestRunKm,
      },
    ],
    recentRuns: 20,
    trainedDays: trainedBefore(mondayOf(today), runDays.weekdays),
    runDays,
    recorded: [],
    kept: [],
    history: [],
    adaptations: [],
    usedSlots: Arr.flatMap(changes.kept ?? [], ({ slot }) => (slot === undefined ? [] : [slot])),
    open: [],
    course: null,
    ...changes,
  };
};

export const planOf = (input: PlanInput): ReadonlyArray<GeneratedWeek> =>
  Effect.runSync(buildPlan(input)).weeks;

/** The same sequence for the same seed: a linear congruential generator. */
const seededRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
};

interface Dice {
  /** A whole number from `low` to `high`. */
  readonly int: (low: number, high: number) => number;
  readonly chance: (share: number) => boolean;
  readonly pick: <Value>(values: Arr.NonEmptyReadonlyArray<Value>) => Value;
}

export const diceOf = (seed: number): Dice => {
  const next = seededRandom(seed);
  const int: Dice["int"] = (low, high) => low + Math.floor(next() * (high - low + 1));
  return {
    int,
    chance: (share) => next() < share,
    pick: (values) => values[int(0, values.length - 1)] ?? values[0],
  };
};

const times = <Value>(count: number, make: () => Value): ReadonlyArray<Value> =>
  count === 0 ? [] : Arr.makeBy(count, make);

const randomKept = (dice: Dice, first: number, last: number): KeptRun => {
  const isSkipped = dice.chance(0.2);
  const isLong = dice.chance(0.2);
  return {
    day: dice.int(first, last),
    load: isSkipped ? 0 : dice.int(10, 220),
    isHard: !isLong && dice.chance(0.4),
    isLong,
    isSkipped,
  };
};

const randomAdaptation = (dice: Dice, first: number, last: number): Adaptation => {
  const start = dice.int(first, last);
  const kind = dice.pick(["vacation", "illness", "missed_week", "b_race"] as const);
  return {
    kind,
    startDate: formatEpochDayToIsoDate(start),
    endDate: formatEpochDayToIsoDate(kind === "b_race" ? start : start + dice.int(0, 16)),
    capacityPct: dice.pick([0, 30, 60, 100]),
  };
};

const randomTemplateRun = (dice: Dice, today: number): TemplateRun => ({
  templateId: dice.pick(["tempo", "steady-reps", "reps-threshold", "reps-vo2"]),
  values: {},
  day: today - dice.int(1, 40),
  inTargetShare: dice.chance(0.3) ? null : dice.int(0, 100) / 100,
});

/** A runner, a race and a history from a seed, with extreme values among them. */
export const randomPlanInput = (seed: number): PlanInput => {
  const dice = diceOf(seed);
  const today = MONDAY + dice.int(0, 6);
  const monday = mondayOf(today);
  const firstMonday = monday - 7 * dice.pick([0, 0, 0, 1, 4, 9]);
  const raceDay = Math.min(today + dice.int(0, 300), firstMonday + 52 * 7 - 1);
  const fitness = dice.pick([0, 5, 12, 20, 25, 45, 60, 90, 130]);
  const daysPerWeek = dice.int(3, 6);
  const weekdays = Arr.sort(
    Arr.take(Arr.dedupe(times(60, () => dice.int(0, 6))), daysPerWeek),
    Order.Number,
  );
  const isShort = dice.chance(0.3);
  const recorded: ReadonlyArray<RecordedRun> =
    today === monday
      ? []
      : times(dice.int(0, 4), () => ({
          day: dice.int(monday, today - 1),
          load: dice.int(10, 200),
          isHard: dice.chance(0.3),
          isLong: dice.chance(0.2),
        }));
  return {
    today,
    firstMonday,
    raceDay,
    raceDistanceM: dice.pick([1500, 5000, 10_000, 21_097.5, 42_195, 100_000]),
    runner: {
      cpWatts: dice.int(120, 420),
      wPrimeJoules: dice.chance(0.3) ? null : dice.int(4000, 30_000),
      speedMps: dice.chance(0.2) ? null : dice.int(16, 50) / 10,
    },
    weekEndFitness: times(4, () => Math.max(0, fitness + dice.int(-15, 15))),
    meanWeeklyLoad: !isShort && dice.chance(0.3) ? null : dice.int(0, 1200),
    firstRunDay: isShort ? monday - dice.int(14, 90) : dice.pick([null, monday - 400]),
    historyFrom: monday - 400,
    past: [{ start: monday - 7, load: 0, longestKm: dice.int(0, 45) }],
    recentRuns: dice.int(0, 30),
    trainedDays: trainedBefore(monday, weekdays),
    runDays: { weekdays, longDay: dice.pick([weekdays[0] ?? 6, weekdays.at(-1) ?? 6]) },
    recorded,
    kept: times(dice.int(0, 12), () => randomKept(dice, today, Math.max(today, raceDay))),
    history: times(dice.int(0, 6), () => randomTemplateRun(dice, today)),
    adaptations: times(dice.int(0, 2), () => randomAdaptation(dice, monday, raceDay)),
    usedSlots: [],
    open: [],
    course: null,
  };
};

export const isHardTemplate = (templateId: string): boolean =>
  Arr.contains(HARD_TEMPLATES, templateId);

export const isLongSlot = ({ slot }: { readonly slot: string }): boolean => /:long\d*$/.test(slot);
