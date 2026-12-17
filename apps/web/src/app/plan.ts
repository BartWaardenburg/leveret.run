/**
 * The training plan of the plan page: the race goal and its predicted
 * range, the 12-week season with its phases and weekly load, the plan
 * changes for a vacation, an illness, a missed week or a B-race, the power
 * plan of the race, and the mapping to and from the persisted plan of
 * `GET /plan` and `PUT /plan`. The prediction uses the critical power and
 * the running economy of recent runs. Its formula is not calibrated
 * (DESIGN.md, open points).
 */
import type {
  GoalRace,
  PlanAdaptation,
  PlanAdaptationKind,
  PlanBlockWeek,
  PutTrainingPlanRequest,
} from "@leveret/contract/Plan";
import type { RunSummary } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";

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

/** The share of critical power that a runner holds for a race of a duration, by seconds. */
const RACE_POWER_CURVE: ReadonlyArray<readonly [number, number]> = [
  [900, 1.05],
  [2400, 1.0],
  [5400, 0.95],
  [12_600, 0.88],
];

/** The share of critical power for a race of `seconds`, by linear interpolation. */
const racePowerShare = (seconds: number): number => {
  const [firstSeconds, firstShare] = RACE_POWER_CURVE[0] ?? [0, 1];
  if (seconds <= firstSeconds) {
    return firstShare;
  }
  for (let index = 1; index < RACE_POWER_CURVE.length; index += 1) {
    const [lowSeconds, lowShare] = RACE_POWER_CURVE[index - 1] ?? [0, 1];
    const [highSeconds, highShare] = RACE_POWER_CURVE[index] ?? [0, 1];
    if (seconds <= highSeconds) {
      const share = (seconds - lowSeconds) / (highSeconds - lowSeconds);
      return lowShare + share * (highShare - lowShare);
    }
  }
  return RACE_POWER_CURVE[RACE_POWER_CURVE.length - 1]?.[1] ?? 1;
};

/** The most recent runs that give the running economy. */
const ECONOMY_RUNS = 12;

/** The speed per watt of each recent run with power and speed, newest first. */
const runningEconomies = (runs: ReadonlyArray<RunSummary>): ReadonlyArray<number> =>
  Arr.take(
    Arr.filterMap(runs, (run) => {
      const watts = run.averagePowerW;
      const speed = run.averageSpeedMps;
      return watts !== null && watts > 0 && speed !== null && speed > 0
        ? Result.succeed(speed / watts)
        : Result.failVoid;
    }),
    ECONOMY_RUNS,
  );

/** The value at a share of sorted values, by linear interpolation. */
const quantile = (sorted: ReadonlyArray<number>, share: number): number => {
  const position = share * (sorted.length - 1);
  const low = sorted[Math.floor(position)] ?? 0;
  const high = sorted[Math.ceil(position)] ?? low;
  return low + (position - Math.floor(position)) * (high - low);
};

/** The race time for a distance at a critical power and a speed per watt, in seconds. */
const raceSeconds = (metres: number, cpWatts: number, economy: number): number => {
  let seconds = metres / (economy * cpWatts);
  for (let round = 0; round < 4; round += 1) {
    seconds = metres / (economy * cpWatts * racePowerShare(seconds));
  }
  return seconds;
};

/** The predicted race time: the likely value and the likely range, in seconds. */
export interface RacePrediction {
  readonly seconds: number;
  readonly lowSeconds: number;
  readonly highSeconds: number;
  readonly powerWatts: number;
  readonly economy: number;
}

/** The fewest runs with power and speed that give a prediction. */
const MIN_ECONOMY_RUNS = 3;

/**
 * The predicted time of a race from the critical power and the running
 * economy of recent runs. The range comes from the spread of the economy
 * between its first and third quartiles. Without a CP or enough runs, `null`.
 */
export const predictRace = (
  distance: RaceDistance,
  cpWatts: number | null,
  runs: ReadonlyArray<RunSummary>,
): RacePrediction | null => {
  const economies = Arr.sort(runningEconomies(runs), Order.Number);
  if (cpWatts === null || cpWatts <= 0 || economies.length < MIN_ECONOMY_RUNS) {
    return null;
  }
  const metres = RACE_METRES[distance];
  const economy = quantile(economies, 0.5);
  const seconds = raceSeconds(metres, cpWatts, economy);
  return {
    seconds,
    lowSeconds: raceSeconds(metres, cpWatts, quantile(economies, 0.75)),
    highSeconds: raceSeconds(metres, cpWatts, quantile(economies, 0.25)),
    powerWatts: cpWatts * racePowerShare(seconds),
    economy,
  };
};

/**
 * The critical power that gives a race time of `goalSec` at a speed per
 * watt: the inverse of the race time of `predictRace`. For a goal or an
 * economy that is not positive, `null`.
 */
export const goalCpWatts = (
  distance: RaceDistance,
  goalSec: number,
  economy: number,
): number | null =>
  goalSec > 0 && economy > 0
    ? RACE_METRES[distance] / (economy * racePowerShare(goalSec) * goalSec)
    : null;

/** Parses `h:mm:ss` or `mm:ss` into seconds, or `null` for other text. */
export const parseClock = (text: string): number | null => {
  const match = /^\s*(?:(\d+):)?([0-5]?\d):([0-5]\d)\s*$/u.exec(text);
  if (match === null) {
    return null;
  }
  const seconds = Number(match[1] ?? "0") * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return seconds > 0 ? seconds : null;
};

/** The shortest realistic goal time for any race distance, in seconds (10 minutes). */
const MIN_GOAL_SECONDS = 600;

/**
 * Parses a race goal time for `distance`. Half marathon and marathon require
 * three-part `H:MM:SS` so ambiguous shorthand such as `1:29` is rejected.
 * Any distance rejects times under 10 minutes.
 */
export const parseGoalClock = (text: string, distance: RaceDistance): number | null => {
  const needsHours = distance === "half" || distance === "marathon";
  if (needsHours && !/^\s*\d+:[0-5]\d:[0-5]\d\s*$/u.test(text)) {
    return null;
  }
  const seconds = parseClock(text);
  return seconds !== null && seconds >= MIN_GOAL_SECONDS ? seconds : null;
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

/** One week of the season: the phase, the planned load, and its deload/B-race flags. */
export interface SeasonWeek {
  readonly week: number;
  readonly phase: SeasonPhase;
  readonly load: number;
  readonly isDeload: boolean;
  readonly isBRace: boolean;
}

/** The phase and the load factor of each of the 12 weeks, with a lighter fourth week. */
const SEASON_PATTERN: ReadonlyArray<readonly [SeasonPhase, number]> = [
  ["base", 1.0],
  ["base", 1.06],
  ["base", 1.12],
  ["base", 0.85],
  ["build", 1.15],
  ["build", 1.21],
  ["build", 1.27],
  ["build", 0.9],
  ["peak", 1.3],
  ["peak", 1.33],
  ["taper", 1.0],
  ["taper", 0.65],
];

/** The weekly load of week 1 without a fitness value. */
const DEFAULT_WEEKLY_LOAD = 280;

/**
 * The 12 weeks of a season toward the race in week 12. Week 1 starts at
 * seven times the current fitness: the load that keeps the fitness level.
 */
export const seasonWeeks = (fitness: number | null): ReadonlyArray<SeasonWeek> => {
  const base = fitness !== null && fitness > 0 ? fitness * 7 : DEFAULT_WEEKLY_LOAD;
  return Arr.map(SEASON_PATTERN, ([phase, factor], index) => ({
    week: index + 1,
    phase,
    load: Math.round(base * factor),
    isDeload: Arr.contains(DELOAD_WEEKS, index + 1),
    isBRace: false,
  }));
};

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

/** The split ends of each race distance, in kilometres. */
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

/** The splits of the race power plan with the share of race power and the fuel marks. */
export const raceSplits = (distance: RaceDistance): ReadonlyArray<RaceSplit> => {
  const ends = SPLIT_ENDS[distance];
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

/** The number of weeks of a starter season. */
const SEASON_LENGTH = 12;

/** The lighter weeks of the starter season. */
const DELOAD_WEEKS: ReadonlyArray<number> = [4, 8];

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

/** The date `days` days after a `YYYY-MM-DD` date. */
export const addDays = (date: string, days: number): string =>
  isoDateOf((dateMillis(date) ?? 0) + days * DAY_MS);

/** The Monday of the UTC week of an instant: the start of week 1 of a new plan. */
export const mondayOf = (epochMs: number): string => {
  const day = Math.floor(epochMs / DAY_MS);
  const weekDay = (((day + 3) % 7) + 7) % 7;
  return isoDateOf((day - weekDay) * DAY_MS);
};

const byWeekNumber = Order.mapInput(Order.Number, (week: PlanBlockWeek) => week.weekNumber);
const byStartDate = Order.mapInput(Order.String, (week: PlanBlockWeek) => week.startDate);

/** The block weeks in order of week number, as the season strip shows them. */
export const seasonOf = (weeks: ReadonlyArray<PlanBlockWeek>): ReadonlyArray<SeasonWeek> =>
  Arr.map(Arr.sort(weeks, byWeekNumber), (week) => ({
    week: week.weekNumber,
    phase: week.phase,
    load: Math.round(week.loadBudget),
    isDeload: week.isDeload,
    isBRace: week.isBRace,
  }));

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

/**
 * The block weeks of the starter season that begins on `startDate`. Week 1
 * starts at seven times the current fitness. The web plan has no long run
 * target, so `longRunKm` is 0.
 */
export const starterWeeks = (
  fitness: number | null,
  startDate: string,
): ReadonlyArray<PlanBlockWeek> =>
  Arr.map(seasonWeeks(fitness), (week) => ({
    weekNumber: week.week,
    startDate: addDays(startDate, (week.week - 1) * 7),
    phase: week.phase,
    loadBudget: week.load,
    longRunKm: 0,
    isDeload: Arr.contains(DELOAD_WEEKS, week.week),
    isBRace: false,
  }));

/** The start date of week 1 of a block, or `null`. */
export const firstWeekStart = (weeks: ReadonlyArray<PlanBlockWeek>): string | null =>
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

/** The load factors of the weeks after the last adapted week, nearest week first. */
const RETURN_FACTORS: Readonly<Record<PlanAdaptationKind, ReadonlyArray<number>>> = {
  vacation: [0.85],
  illness: [0.7, 0.9],
  missed_week: [0.85],
  b_race: [0.9],
};

/** A week with its load and long run scaled. Loads round to whole numbers, long runs to 0.1 km. */
const scaled = (week: PlanBlockWeek, factor: number): PlanBlockWeek => ({
  ...week,
  loadBudget: Math.round(week.loadBudget * factor),
  longRunKm: Math.round(week.longRunKm * factor * 10) / 10,
});

/**
 * The weeks of a block with one adaptation applied. It gives the same
 * result as `PlanAdaptationModel.apply` of the iPhone. Each week that
 * overlaps the adaptation keeps `1 - overlapDays / 7 * (1 - capacity)` of
 * its load and long run. The weeks after the last adapted week return in
 * steps with `RETURN_FACTORS`. A B-race also marks the week of the race.
 * An adaptation outside the block changes nothing.
 */
export const applyAdaptation = (
  adaptation: PlanAdaptation,
  weeks: ReadonlyArray<PlanBlockWeek>,
): ReadonlyArray<PlanBlockWeek> => {
  const start = epochDay(adaptation.startDate);
  const end = epochDay(adaptation.endDate);
  if (start === null || end === null || start > end) {
    return weeks;
  }
  const capacity = Math.min(100, Math.max(0, adaptation.capacityPct)) / 100;
  const adapted = Arr.map(Arr.sort(weeks, byStartDate), (week) => {
    const first = epochDay(week.startDate);
    const overlap = first === null ? 0 : Math.min(end, first + 6) - Math.max(start, first) + 1;
    if (first === null || overlap <= 0) {
      return { week, adapted: false };
    }
    const copy = scaled(week, 1 - (overlap / 7) * (1 - capacity));
    const isRaceWeek = adaptation.kind === "b_race" && start >= first && start <= first + 6;
    return { week: isRaceWeek ? { ...copy, isBRace: true } : copy, adapted: true };
  });
  const last = Arr.findLastIndex(adapted, (entry) => entry.adapted);
  if (Option.isNone(last)) {
    return weeks;
  }
  const factors = RETURN_FACTORS[adaptation.kind];
  return Arr.map(adapted, ({ week }, index) => {
    const factor = index > last.value ? factors[index - last.value - 1] : undefined;
    return factor === undefined ? week : scaled(week, factor);
  });
};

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
  weeks: applyAdaptation(adaptation, block.weeks),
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

/** The race distance closest to a distance in kilometres. */
const nearestDistance = (distanceKm: number): RaceDistance => {
  let best: RaceDistance = "half";
  for (const distance of RACE_DISTANCES) {
    if (
      Math.abs(RACE_METRES[distance] - distanceKm * 1000) <
      Math.abs(RACE_METRES[best] - distanceKm * 1000)
    ) {
      best = distance;
    }
  }
  return best;
};

/** The race distance of a goal race. Without a goal race, the half marathon. */
export const raceDistanceOf = (goal: GoalRace | null): RaceDistance =>
  goal === null ? "half" : nearestDistance(goal.distanceKm);

/**
 * The goal race after the runner sets a distance and a goal time. For the
 * same distance, the race keeps its name, date, length and the width of its
 * target range. For a new distance, the race takes the name and the length
 * of that distance and keeps its date. Without a goal race, the race is on
 * the last day of the 12 weeks from `startDate`.
 */
export const goalRaceWith = (
  previous: GoalRace | null,
  distance: RaceDistance,
  goalSec: number,
  startDate: string,
): GoalRace => {
  const target = Math.round(goalSec);
  if (previous !== null && raceDistanceOf(previous) === distance) {
    return previous.targetMinSec === target
      ? previous
      : {
          ...previous,
          targetMinSec: target,
          targetMaxSec: target + Math.max(0, previous.targetMaxSec - previous.targetMinSec),
        };
  }
  return {
    name: RACE_NAMES[distance],
    date: previous?.date ?? addDays(startDate, SEASON_LENGTH * 7 - 1),
    distanceKm: RACE_METRES[distance] / 1000,
    targetMinSec: target,
    targetMaxSec: target,
  };
};

/** The `PUT /plan` request of a goal race and a block. Each field goes to the API as it is. */
export const planRequest = (
  goalRace: GoalRace | null,
  block: PlanBlock,
): PutTrainingPlanRequest => ({
  goalRace,
  blockWeeks: block.weeks,
  adaptations: block.adaptations,
});
