/**
 * The training plan of the plan page: the race goal, the season with its
 * phases and weekly load, the plan changes for a vacation, an illness, a
 * missed week or a B-race, and the splits of the race. The server predicts
 * the race times and makes the weeks (`GET /prediction`, `POST /plan/generate`).
 */
import type {
  GoalRace,
  PlanAdaptation,
  PlanAdaptationKind,
  PlanBlockWeek,
  PutTrainingPlanRequest,
  TrainingPlan,
} from "@leveret/contract/Plan";
import { adaptationOfWeek } from "@leveret/models/PlanAdaptation";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import { clockText } from "./format.ts";

/** The race distances of a goal. */
export type RaceDistance = "5k" | "10k" | "half" | "marathon";

/** The length of each race distance, in metres. */
export const RACE_METRES: Readonly<Record<RaceDistance, number>> = {
  "5k": 5000,
  "10k": 10_000,
  half: 21_097.5,
  marathon: 42_195,
};

/** The name of each race distance. */
export const RACE_NAMES: Readonly<Record<RaceDistance, string>> = {
  "5k": "5 km",
  "10k": "10 km",
  half: "Half marathon",
  marathon: "Marathon",
};

/** Parses `h:mm:ss` or `mm:ss` into seconds, or `null` for other text. */
export const parseClock = (text: string): number | null => {
  const match = /^\s*(?:(\d+):)?([0-5]?\d):([0-5]\d)\s*$/u.exec(text);
  if (match === null) {
    return null;
  }
  const seconds = Number(match[1] ?? "0") * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return seconds > 0 ? seconds : null;
};

/** The phases of a season. */
type SeasonPhase = "base" | "build" | "peak" | "taper" | "race";

/** The name of each phase. */
export const PHASE_NAMES: Readonly<Record<SeasonPhase, string>> = {
  base: "Base",
  build: "Build",
  peak: "Peak",
  taper: "Taper",
  race: "Race",
};

/** One week of the season: the phase, the load budget, and its deload/B-race flags. */
export interface SeasonWeek {
  readonly week: number;
  readonly phase: SeasonPhase;
  readonly load: number;
  readonly isDeload: boolean;
  readonly isBRace: boolean;
}

/** The name of each adaptation kind. */
export const ADAPTATION_NAMES: Readonly<Record<PlanAdaptationKind, string>> = {
  vacation: "Vacation",
  illness: "Illness",
  missed_week: "Missed week",
  b_race: "B-race",
};

/** One changed week of a plan change preview: the load before and after. */
interface WeekDiff {
  readonly week: number;
  readonly phase: SeasonPhase;
  readonly before: number;
  readonly after: number;
}

/** The weeks that a plan change changes, with the load before and after. */
export const planDiff = (
  before: ReadonlyArray<SeasonWeek>,
  after: ReadonlyArray<SeasonWeek>,
): ReadonlyArray<WeekDiff> =>
  Arr.flatMap(after, (week, index) => {
    const old = before[index];
    return old === undefined || old.load === week.load
      ? []
      : [{ week: week.week, phase: week.phase, before: old.load, after: week.load }];
  });

/** One split of the race power plan. */
interface RaceSplit {
  readonly fromKm: number;
  readonly toKm: number;
  readonly share: number;
  readonly fuelKm: ReadonlyArray<number>;
}

/** The split ends of each race distance, in kilometres. The last one is the finish. */
const SPLIT_ENDS: Readonly<Record<RaceDistance, ReadonlyArray<number>>> = {
  "5k": [1, 2, 3, 4, 5],
  "10k": [3, 6, 8, 10],
  half: [5, 10, 15, 21.1],
  marathon: [10, 20, 30, 35, 40, 42.2],
};

/** The fuel marks of each race distance, in kilometres. */
const FUEL_KM: Readonly<Record<RaceDistance, ReadonlyArray<number>>> = {
  "5k": [],
  "10k": [],
  half: [7, 14],
  marathon: [7, 14, 21, 28, 35],
};

/** The share of race power of a split: a calm start, an even middle and a strong finish. */
const splitShare = (index: number, count: number): number => {
  if (index === 0) {
    return 0.98;
  }
  return index === count - 1 ? 1.02 : 1.0;
};

/**
 * The splits of the race power plan with the share of race power and the fuel
 * marks. The last split ends at the length of the race, which can differ a
 * little from the race distance.
 */
export const raceSplits = (distance: RaceDistance, lengthKm: number): ReadonlyArray<RaceSplit> => {
  const ends = [...Arr.dropRight(SPLIT_ENDS[distance], 1), lengthKm];
  return Arr.map(ends, (toKm, index) => {
    const fromKm = index === 0 ? 0 : (ends[index - 1] ?? 0);
    return {
      fromKm,
      toKm,
      share: splitShare(index, ends.length),
      fuelKm: Arr.filter(FUEL_KM[distance], (km) => km > fromKm && km <= toKm),
    };
  });
};

const DAY_MS = 86_400_000;

/** The epoch milliseconds of a `YYYY-MM-DD` date at 00:00 UTC, or `null` for other text. */
export const dateMillis = (date: string): number | null =>
  Option.match(DateTime.make(`${date}T00:00:00.000Z`), {
    onNone: () => null,
    onSome: DateTime.toEpochMillis,
  });

/** The day number since 1970-01-01 of a `YYYY-MM-DD` date, or `null` for other text. */
const epochDay = (date: string): number | null => {
  const millis = dateMillis(date);
  return millis === null ? null : Math.round(millis / DAY_MS);
};

/** The whole days from the `YYYY-MM-DD` date `from` to the date `to`, or `null` for other text. */
export const daysBetween = (from: string, to: string): number | null => {
  const start = epochDay(from);
  const end = epochDay(to);
  return start === null || end === null ? null : end - start;
};

/** The `YYYY-MM-DD` date of epoch milliseconds in UTC. */
export const isoDateOf = (epochMs: number): string =>
  DateTime.formatIsoDateUtc(DateTime.makeUnsafe(epochMs));

/** The time to a race: whole weeks, or days in the last week. */
export const raceInText = (days: number): string => {
  if (days < 7) {
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  const weeks = Math.floor(days / 7);
  return `${weeks} ${weeks === 1 ? "week" : "weeks"}`;
};

/** The date `days` days after a `YYYY-MM-DD` date. */
export const addDays = (date: string, days: number): string =>
  isoDateOf((dateMillis(date) ?? 0) + days * DAY_MS);

/** The Monday of the UTC week of an instant. */
export const mondayOf = (epochMs: number): string => {
  const day = Math.floor(epochMs / DAY_MS);
  const weekDay = (((day + 3) % 7) + 7) % 7;
  return isoDateOf((day - weekDay) * DAY_MS);
};

const byWeekNumber = Order.mapInput(Order.Number, (week: PlanBlockWeek) => week.weekNumber);
/** The block weeks in order of week number, as the season strip shows them. */
export const seasonOf = (weeks: ReadonlyArray<PlanBlockWeek>): ReadonlyArray<SeasonWeek> =>
  Arr.map(Arr.sort(weeks, byWeekNumber), (week) => ({
    week: week.weekNumber,
    phase: week.phase,
    load: Math.round(week.loadBudget),
    isDeload: week.isDeload,
    isBRace: week.isBRace,
  }));

/** The race week of a generated plan, or `null`. Its budget holds the load of the race. */
export const generatedRaceWeek = (plan: TrainingPlan | null): PlanBlockWeek | null =>
  plan?.generation === undefined
    ? null
    : Option.getOrNull(Arr.findFirst(plan.blockWeeks, ({ phase }) => phase === "race"));

/** The block with another load for the week that starts on a day. */
export const withWeekLoad = (block: PlanBlock, startDate: string, load: number): PlanBlock => ({
  ...block,
  weeks: Arr.map(block.weeks, (week) =>
    week.startDate === startDate ? { ...week, loadBudget: load } : week,
  ),
});

/**
 * The active week number of `weeks` for `todayDate`. Falls back to week 1
 * when `todayDate` is missing, before the block starts, or after it ends.
 */
export const activeWeekNumber = (
  weeks: ReadonlyArray<PlanBlockWeek>,
  todayDate: string | null,
): number => {
  if (todayDate === null || weeks.length === 0) {
    return 1;
  }
  const week = weekOfDate(weeks, todayDate);
  return week !== null && Arr.some(weeks, (item) => item.weekNumber === week) ? week : 1;
};

/** The start date of week 1 of a block, or `null`. */
const firstWeekStart = (weeks: ReadonlyArray<PlanBlockWeek>): string | null =>
  Option.getOrNull(
    Option.map(
      Arr.findFirst(weeks, (week) => week.weekNumber === 1),
      (week) => week.startDate,
    ),
  );

/** The start date of a week of a block. A week that the block does not hold counts from week 1. */
export const weekStart = (weeks: ReadonlyArray<PlanBlockWeek>, weekNumber: number): string | null =>
  Option.getOrElse(
    Option.map(
      Arr.findFirst(weeks, (week) => week.weekNumber === weekNumber),
      (week) => week.startDate,
    ),
    () => {
      const first = firstWeekStart(weeks);
      return first === null ? null : addDays(first, (weekNumber - 1) * 7);
    },
  );

/**
 * The week number of a block that holds a date. A date between two weeks
 * that the block holds counts from week 1. Without week 1, `null`.
 */
export const weekOfDate = (weeks: ReadonlyArray<PlanBlockWeek>, date: string): number | null => {
  const day = epochDay(date);
  if (day === null) {
    return null;
  }
  const holding = Arr.findFirst(weeks, (week) => {
    const start = epochDay(week.startDate);
    return start !== null && day >= start && day <= start + 6;
  });
  if (Option.isSome(holding)) {
    return holding.value.weekNumber;
  }
  const first = firstWeekStart(weeks);
  const start = first === null ? null : epochDay(first);
  return start === null ? null : Math.floor((day - start) / 7) + 1;
};

/** The capacity in percent of a new adaptation of each kind. The iPhone uses the same values. */
const DEFAULT_CAPACITY_PCT: Readonly<Record<PlanAdaptationKind, number>> = {
  vacation: 30,
  illness: 40,
  missed_week: 0,
  b_race: 85,
};

/** The length in days of a new adaptation of each kind. The iPhone uses the same values. */
const DEFAULT_DAYS: Readonly<Record<PlanAdaptationKind, number>> = {
  vacation: 7,
  illness: 5,
  missed_week: 7,
  b_race: 1,
};

/** A week with its load and long run scaled. Loads round to whole numbers, long runs to 0.1 km. */
const scaled = (week: PlanBlockWeek, factor: number): PlanBlockWeek => ({
  ...week,
  loadBudget: Math.round(week.loadBudget * factor),
  longRunKm: Math.round(week.longRunKm * factor * 10) / 10,
});

/**
 * A new adaptation of a kind from the start of a week, with the length and
 * the capacity that the iPhone gives a new adaptation of that kind.
 */
export const newAdaptation = (
  kind: PlanAdaptationKind,
  startDate: string,
  id: string,
): PlanAdaptation => ({
  id,
  kind,
  startDate,
  endDate: addDays(startDate, DEFAULT_DAYS[kind] - 1),
  capacityPct: DEFAULT_CAPACITY_PCT[kind],
});

/** The weeks of a block with one adaptation applied, by the rules of the server and the iPhone. */
const adapted = (
  adaptation: PlanAdaptation,
  weeks: ReadonlyArray<PlanBlockWeek>,
): ReadonlyArray<PlanBlockWeek> =>
  Arr.map(weeks, (week) => {
    const start = epochDay(week.startDate);
    if (start === null) {
      return week;
    }
    const { factor, isBRace } = adaptationOfWeek([adaptation], start);
    const next = factor === 1 ? week : scaled(week, factor);
    return isBRace ? { ...next, isBRace: true } : next;
  });

/** The block weeks and the adaptations of a plan. */
export interface PlanBlock {
  readonly weeks: ReadonlyArray<PlanBlockWeek>;
  readonly adaptations: ReadonlyArray<PlanAdaptation>;
}

/**
 * The block after a new adaptation. The block weeks are the current weeks,
 * as the iPhone stores them: the adaptation applies once to the weeks and
 * goes to the end of the list. A client never applies the list again.
 */
export const withAdaptation = (block: PlanBlock, adaptation: PlanAdaptation): PlanBlock => ({
  weeks: adapted(adaptation, block.weeks),
  adaptations: [...block.adaptations, adaptation],
});

/** A block and the blocks before each adaptation of this visit, oldest first. */
interface PlanEdit {
  readonly block: PlanBlock;
  readonly history: ReadonlyArray<PlanBlock>;
}

/** The index of the first adaptation of this visit: the adaptations before it came with the plan. */
export const firstNewAdaptation = (edit: PlanEdit): number =>
  edit.block.adaptations.length - edit.history.length;

/**
 * The block without the adaptation at `index`. It starts from the block
 * before that adaptation and applies the later adaptations of this visit
 * again. An adaptation that came with the plan has no block before it, so
 * the result is `null`.
 */
export const withoutAdaptation = (edit: PlanEdit, index: number): PlanEdit | null => {
  const offset = index - firstNewAdaptation(edit);
  const before = offset >= 0 ? edit.history[offset] : undefined;
  if (before === undefined || index >= edit.block.adaptations.length) {
    return null;
  }
  return Arr.reduce(
    Arr.drop(edit.block.adaptations, index + 1),
    { block: before, history: Arr.take(edit.history, offset) },
    (state, adaptation) => ({
      block: withAdaptation(state.block, adaptation),
      history: [...state.history, state.block],
    }),
  );
};

/** The race distances, shortest first. */
const RACE_DISTANCES: ReadonlyArray<RaceDistance> = ["5k", "10k", "half", "marathon"];

/** How far a length can be from a race distance to count as that distance, as a share. */
const SAME_DISTANCE = 0.01;

/** Tells if two lengths in metres are the same race, such as 21.1 km and 21.0975 km. */
export const isSameDistance = (left: number, right: number): boolean =>
  Math.abs(left - right) <= right * SAME_DISTANCE;

/** The race distance of a length in metres, or `null` for another length. */
export const raceDistanceOf = (metres: number): RaceDistance | null =>
  Option.getOrNull(
    Arr.findFirst(RACE_DISTANCES, (distance) => isSameDistance(metres, RACE_METRES[distance])),
  );

/** The shortest goal time of a race distance, in seconds. */
const MIN_GOAL_SECONDS = 600;

/** From this length a goal time needs its hours, so nobody reads `1:29` as minutes. */
const HOURS_FROM_METRES = 15_000;

/** Shows a goal time as {@link parseGoalClock} accepts it: below one hour a long race gets `0:MM:SS`. */
export const goalClockText = (seconds: number, metres: number): string => {
  const clock = clockText(seconds);
  return metres >= HOURS_FROM_METRES && Math.round(seconds) < 3600 ? `0:${clock}` : clock;
};

/**
 * Parses the goal time of a race. A half marathon and a longer race need
 * `H:MM:SS`. One of the race distances takes at least 10 minutes.
 */
export const parseGoalClock = (text: string, metres: number): number | null => {
  if (metres >= HOURS_FROM_METRES && !/^\s*\d+:[0-5]\d:[0-5]\d\s*$/u.test(text)) {
    return null;
  }
  const seconds = parseClock(text);
  return seconds !== null && (raceDistanceOf(metres) === null || seconds >= MIN_GOAL_SECONDS)
    ? seconds
    : null;
};

/**
 * What is wrong with a typed goal time, or `null` for a time that
 * {@link parseGoalClock} accepts. Without a distance, only text that is not
 * a time is wrong.
 */
export const goalClockProblem = (text: string, metres: number | null): string | null => {
  if (metres === null) {
    return parseClock(text) === null ? "Use h:mm:ss" : null;
  }
  if (parseGoalClock(text, metres) !== null) {
    return null;
  }
  const seconds = parseClock(text);
  const isTooShort =
    seconds !== null &&
    seconds < MIN_GOAL_SECONDS &&
    (metres < HOURS_FROM_METRES || /^\s*\d+:\d+:\d+\s*$/u.test(text));
  return isTooShort ? `Use ${clockText(MIN_GOAL_SECONDS)} or more` : "Use h:mm:ss";
};

/** The middle of the goal range of a race, in seconds, as the server reads the goal. */
export const goalSeconds = (race: GoalRace): number => (race.targetMinSec + race.targetMaxSec) / 2;

/** The `PUT /plan` request of a goal race and a block. Each field goes to the API as it is. */
export const planRequest = (
  goalRace: GoalRace | null,
  block: PlanBlock,
  baseRevision: number | null,
): PutTrainingPlanRequest => ({
  goalRace,
  blockWeeks: block.weeks,
  adaptations: block.adaptations,
  baseRevision: baseRevision ?? 0,
});
