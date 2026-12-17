/**
 * The training plan of the plan page: the race goal and its predicted
 * range, the 12-week season with its phases and weekly load, the plan
 * changes for a vacation, an illness or a B-race, and the power plan of the
 * race. The prediction uses the critical power and the running economy of
 * recent runs. Its formula is not calibrated (DESIGN.md, open points).
 */
import type { RunSummary } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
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
export type SeasonPhase = "base" | "build" | "peak" | "taper";

/** The name of each phase. */
export const PHASE_NAMES: Readonly<Record<SeasonPhase, string>> = {
  base: "Base",
  build: "Build",
  peak: "Peak",
  taper: "Taper",
};

/** One week of the season: the phase and the planned load. */
export interface SeasonWeek {
  readonly week: number;
  readonly phase: SeasonPhase;
  readonly load: number;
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
  }));
};

/** The kinds of plan change that the runner can ask for. */
type Adaptation = "vacation" | "illness" | "bRace";

/** The name of each plan change. */
export const ADAPTATION_NAMES: Readonly<Record<Adaptation, string>> = {
  vacation: "Vacation",
  illness: "Illness",
  bRace: "B-race",
};

/** The load factors of a plan change for its week and the weeks after it. */
const ADAPTATION_FACTORS: Readonly<Record<Adaptation, ReadonlyArray<number>>> = {
  vacation: [0.3, 0.85],
  illness: [0.4, 0.7, 0.9],
  bRace: [0.85, 0.9],
};

/** One plan change: the kind and the first week that it changes. */
export interface PlanChange {
  readonly kind: Adaptation;
  readonly week: number;
}

/** The weeks after a list of plan changes. A later change applies on top of an earlier one. */
export const adaptedWeeks = (
  weeks: ReadonlyArray<SeasonWeek>,
  changes: ReadonlyArray<PlanChange>,
): ReadonlyArray<SeasonWeek> =>
  Arr.map(weeks, (week) => {
    let factor = 1;
    for (const change of changes) {
      factor *= ADAPTATION_FACTORS[change.kind][week.week - change.week] ?? 1;
    }
    return factor === 1 ? week : { ...week, load: Math.round(week.load * factor) };
  });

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
