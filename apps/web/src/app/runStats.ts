/**
 * Pure derivations over the loaded runs and the fitness report: the weeks
 * of the runs list, the load of each run, the bests at standard durations,
 * the provenance of each critical power, and the client-side filter of the
 * runs list. Every function gives `null` for a value that a view must show
 * as missing.
 */
import type {
  CpHistoryEntry,
  FitnessDailyPoint,
  RunPowerSource,
  RunSummary,
  RunSurface,
} from "@leveret/contract/Runs";
import type { Shoe } from "@leveret/contract/Shoes";
import type { WorkoutFamily } from "@leveret/contract/Workout";
import {
  type CriticalPowerResult,
  fitCriticalPowerFromWindow,
} from "@leveret/models/CriticalPower";
import { isOnActiveScale, type MeasuredPowerSource } from "@leveret/models/PowerSource";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { dayIn, runClock, runDay } from "./days.ts";
import { finite, runTitle, shortDayText } from "./format.ts";

/** The name of each power source. */
export const POWER_SOURCE_NAMES: Readonly<Record<RunPowerSource, string>> = {
  pod: "Pod",
  watch: "Watch",
  unknown: "Unknown",
};

/**
 * The runs with the power curves on the scale of the active source. A run of
 * the other source keeps its day and has no power curve. So the bests and the
 * fits of a page agree with the critical power of the report.
 */
export const onActiveScale = (
  runs: ReadonlyArray<RunSummary>,
  active: MeasuredPowerSource | undefined,
): ReadonlyArray<RunSummary> =>
  Arr.map(runs, (run) =>
    isOnActiveScale(run.powerSource ?? "unknown", active ?? null)
      ? run
      : { ...run, bestPowers: [] },
  );

/** One point of the power curve of a run. */
type BestPowerEntry = RunSummary["bestPowers"][number];

/** Milliseconds in one day. */
const DAY_MS = 86_400_000;

/** Days from Monday of the day that the epoch starts on (1970-01-01 was a Thursday). */
const EPOCH_WEEKDAY_FROM_MONDAY = 3;

/** The names of the months, short. */
const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** The UTC calendar date of an epoch day, or `null` when it is not a date. */
const dayParts = (
  epochDay: number,
): { readonly year: number; readonly month: number; readonly day: number } | null =>
  Number.isFinite(epochDay)
    ? Option.match(DateTime.make(epochDay * DAY_MS), {
        onNone: () => null,
        onSome: (date) => {
          const parts = DateTime.toPartsUtc(date);
          return { year: parts.year, month: parts.month, day: parts.day };
        },
      })
    : null;

/** The epoch day of the Monday of the week of a `YYYY-MM-DD` day. */
const weekStartDay = (isoDay: string): number => {
  const day = Math.floor(Date.parse(isoDay) / DAY_MS);
  const fromMonday = (((day + EPOCH_WEEKDAY_FROM_MONDAY) % 7) + 7) % 7;
  return day - fromMonday;
};

/** The ISO 8601 week number of the week that starts on `mondayDay`. */
const isoWeekNumber = (mondayDay: number): number => {
  const thursday = mondayDay + 3;
  const parts = dayParts(thursday);
  if (parts === null) {
    return 0;
  }
  const januaryFirst = Math.floor(Date.UTC(parts.year, 0, 1) / DAY_MS);
  return Math.floor((thursday - januaryFirst) / 7) + 1;
};

/** The days of a week as `14 to 20 Dec`, or `30 Nov to 6 Dec` across two months. */
const weekRangeText = (mondayDay: number): string => {
  const first = dayParts(mondayDay);
  const last = dayParts(mondayDay + 6);
  if (first === null || last === null) {
    return "";
  }
  const lastText = `${last.day} ${SHORT_MONTHS[last.month - 1] ?? ""}`;
  return first.month === last.month
    ? `${first.day} to ${lastText}`
    : `${first.day} ${SHORT_MONTHS[first.month - 1] ?? ""} to ${lastText}`;
};

/** One week of the runs list: its name, its days and its runs, newest first. */
export interface RunWeek {
  readonly key: string;
  readonly name: string;
  readonly range: string;
  readonly runs: ReadonlyArray<RunSummary>;
}

/** The Monday of a week as an epoch day, with the runs of the week. */
type WeekRuns = readonly [number, ReadonlyArray<RunSummary>];

/**
 * The runs grouped by the week from Monday to Sunday of their day, newest
 * week first. A week has a name such as `Week 51` and a range such as
 * `14 to 20 Dec`. The names do not depend on today, so the server and the
 * browser print the same text.
 */
export const groupByWeek = (runs: ReadonlyArray<RunSummary>): ReadonlyArray<RunWeek> => {
  const sorted = Arr.sort(runs, (a: RunSummary, b: RunSummary) =>
    a.startedAt === b.startedAt ? 0 : a.startedAt > b.startedAt ? -1 : 1,
  );
  const weeks = new Map<number, ReadonlyArray<RunSummary>>();
  for (const run of sorted) {
    const monday = weekStartDay(runDay(run) ?? "");
    weeks.set(monday, [...(weeks.get(monday) ?? []), run]);
  }
  const newestFirst = Arr.sort(Arr.fromIterable(weeks), ([a]: WeekRuns, [b]: WeekRuns) =>
    a === b ? 0 : a > b ? -1 : 1,
  );
  return Arr.map(newestFirst, ([monday, weekRuns]) => ({
    key: String(monday),
    name: `Week ${isoWeekNumber(monday)}`,
    range: weekRangeText(monday),
    runs: weekRuns,
  }));
};

/**
 * The name of a week relative to `now` in the time zone of the runner: `This week`, `Last week`, or the
 * name of `groupByWeek` for an older week and before the clock is read.
 */
export const relativeWeekName = (week: RunWeek, now: number | null, timeZone: string): string => {
  const today = now === null ? null : dayIn(now, timeZone);
  if (today === null) {
    return week.name;
  }
  const weeksAgo = (weekStartDay(today) - Number(week.key)) / 7;
  return weeksAgo === 0 ? "This week" : weeksAgo === 1 ? "Last week" : week.name;
};

/** A duration as `2h 06m`, or `48m` below one hour. */
export const hoursText = (seconds: number): string => {
  const minutes = Math.max(0, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours === 0 ? `${rest}m` : `${hours}h ${Str.padStart(2, "0")(String(rest))}m`;
};

/**
 * The weight of a run in the load of its day: the duration times the
 * square of the average power, the shape of the load model. A day where a
 * run has no power splits its load by duration.
 */
const loadWeight = (run: RunSummary, byPower: boolean): number => {
  const power = finite(run.averagePowerW) ?? 0;
  return Math.max(0, run.durationSec) * (byPower ? power * power : 1);
};

/** The runs of each day. */
const runsByDay = (
  runs: ReadonlyArray<RunSummary>,
): ReadonlyMap<string, ReadonlyArray<RunSummary>> => {
  const byDay = new Map<string, Array<RunSummary>>();
  for (const run of runs) {
    const day = runDay(run);
    if (day !== null) {
      byDay.set(day, [...(byDay.get(day) ?? []), run]);
    }
  }
  return byDay;
};

/**
 * The load of one run. `estimated` is `true` when the load is a share of a
 * daily load that more runs have, or when it comes from the critical power of
 * the other power source.
 */
export interface RunLoad {
  readonly value: number;
  readonly estimated: boolean;
}

/** Tells if the stored load comes from the critical power of the other power source. */
export const isEstimatedLoad = (run: RunSummary): boolean => run.loadBasis === "other-source";

/** The sum of the known loads, or `null` without one. A sum with an estimate is an estimate. */
export const sumLoads = (loads: ReadonlyArray<RunLoad | null | undefined>): RunLoad | null => {
  const known = Arr.filter(loads, (load) => load !== null && load !== undefined);
  return known.length === 0
    ? null
    : {
        value: Arr.reduce(known, 0, (sum, load) => sum + load.value),
        estimated: Arr.some(known, (load) => load.estimated),
      };
};

/** The stored load of a run, or `null` for a run from a server that sends none. */
const storedLoad = (run: RunSummary): number | null =>
  run.load === undefined ? null : finite(run.load);

/**
 * The load of a day that the runs without a stored load share, split over
 * those runs by `loadWeight` and rounded to 0.1. The share is an estimate
 * when more than one run shares the load.
 */
const splitDayLoad = (
  total: number,
  dayRuns: ReadonlyArray<RunSummary>,
): ReadonlyArray<readonly [string, RunLoad]> => {
  const known = Arr.reduce(dayRuns, 0, (sum, run) => sum + (storedLoad(run) ?? 0));
  const open = Arr.filter(dayRuns, (run) => storedLoad(run) === null);
  const rest = Math.max(0, total - known);
  const byPower = Arr.every(open, (run) => (finite(run.averagePowerW) ?? 0) > 0);
  const weights = Arr.map(open, (run) => loadWeight(run, byPower));
  const sum = Arr.reduce(weights, 0, (acc, weight) => acc + weight);
  return Arr.map(open, (run, index): readonly [string, RunLoad] => {
    const share = sum > 0 ? (weights[index] ?? 0) / sum : 1 / open.length;
    return [run.id, { value: Math.round(rest * share * 10) / 10, estimated: open.length > 1 }];
  });
};

/**
 * The load of each run. A run with a stored load gives that load. For a run
 * without one, the fitness report holds the load of each day: the sum of the
 * loads of the runs of that day. A run alone on its day gets the load of the
 * day. Two or more such runs on one day split the rest of the day by
 * `loadWeight`, and the split is an estimate. A run without a stored load on
 * a day outside the report has no load.
 */
export const runLoads = (
  runs: ReadonlyArray<RunSummary>,
  series: ReadonlyArray<FitnessDailyPoint>,
): ReadonlyMap<string, RunLoad | null> => {
  const dayLoads = new Map(
    Arr.map(series, (point): readonly [string, number] => [point.date, point.load]),
  );
  const loads = new Map<string, RunLoad | null>(
    Arr.map(runs, (run): readonly [string, RunLoad | null] => {
      const stored = storedLoad(run);
      return [run.id, stored === null ? null : { value: stored, estimated: isEstimatedLoad(run) }];
    }),
  );
  for (const [day, dayRuns] of runsByDay(runs)) {
    const total = dayLoads.get(day);
    if (total !== undefined && Number.isFinite(total)) {
      for (const [id, load] of splitDayLoad(total, dayRuns)) {
        loads.set(id, load);
      }
    }
  }
  return loads;
};

/** The standard durations of the bests, in seconds, with their names. */
export const BEST_DURATIONS: ReadonlyArray<{ readonly seconds: number; readonly name: string }> = [
  { seconds: 60, name: "1 min" },
  { seconds: 180, name: "3 min" },
  { seconds: 300, name: "5 min" },
  { seconds: 720, name: "12 min" },
  { seconds: 1200, name: "20 min" },
  { seconds: 3600, name: "60 min" },
];

/**
 * The share past a standard duration that a best of a longer duration may
 * have and still count for it. A power curve from before the canonical grid
 * held the standard durations has only log-spaced points, so the nearest
 * longer point stands in for the standard duration.
 */
const DURATION_TOLERANCE = 1.1;

/** `true` for a point of a power curve with a real power. */
const hasPower = (entry: BestPowerEntry): boolean =>
  Number.isFinite(entry.watts) && entry.watts > 0;

/**
 * The best mean power of a run over `seconds`. A curve with a point at
 * exactly `seconds` gives that point. An older curve gives the shortest
 * point past `seconds`, within 10 %. The power curve does not rise with the
 * duration, so the value is never above the true best. `null` for a run
 * shorter than `seconds`.
 */
export const powerAt = (bests: ReadonlyArray<BestPowerEntry>, seconds: number): number | null => {
  const exact = Arr.findFirst(bests, (entry) => entry.durationSec === seconds && hasPower(entry));
  if (Option.isSome(exact)) {
    return exact.value.watts;
  }
  const candidates = Arr.filter(
    bests,
    (entry) =>
      entry.durationSec > seconds &&
      entry.durationSec <= seconds * DURATION_TOLERANCE &&
      hasPower(entry),
  );
  return Option.match(
    Arr.head(
      Arr.sort(candidates, (a: BestPowerEntry, b: BestPowerEntry) =>
        a.durationSec === b.durationSec ? 0 : a.durationSec < b.durationSec ? -1 : 1,
      ),
    ),
    { onNone: () => null, onSome: (entry) => entry.watts },
  );
};

/** The best of all loaded runs at one standard duration, and the run that holds it. */
export interface BestEffort {
  readonly seconds: number;
  readonly name: string;
  readonly watts: number | null;
  readonly run: RunSummary | null;
}

/** The bests of the loaded runs at each standard duration. An earlier run keeps a tie. */
export const bestEfforts = (runs: ReadonlyArray<RunSummary>): ReadonlyArray<BestEffort> =>
  Arr.map(BEST_DURATIONS, ({ seconds, name }) => {
    let best: { readonly watts: number; readonly run: RunSummary } | null = null;
    for (const run of runs) {
      const watts = powerAt(run.bestPowers, seconds);
      if (
        watts !== null &&
        (best === null ||
          watts > best.watts ||
          (watts === best.watts && run.startedAt < best.run.startedAt))
      ) {
        best = { watts, run };
      }
    }
    return {
      seconds,
      name,
      watts: best === null ? null : Math.round(best.watts),
      run: best === null ? null : best.run,
    };
  });

/** The longest standard duration at which `run` holds the best, or `null`. */
export const personalBest = (
  run: RunSummary,
  bests: ReadonlyArray<BestEffort>,
): BestEffort | null =>
  Option.getOrNull(Arr.findLast(bests, (best) => best.run !== null && best.run.id === run.id));

/** The plain name of each run family (DESIGN.md). */
export const FAMILY_NAMES: Readonly<Record<WorkoutFamily, string>> = {
  easy: "Easy",
  reps: "Reps",
  long: "Long",
  steady_hard: "Steady hard",
  test: "Test",
};

/** The name of each surface of a run. */
export const SURFACE_NAMES: Readonly<Record<RunSurface, string>> = {
  road: "Road",
  trail: "Trail",
  track: "Track",
  treadmill: "Treadmill",
  mixed: "Mixed",
};

/** The name of a shoe: the name the runner gave it, else the brand and the model. */
export const shoeName = (shoe: Shoe): string => shoe.customName ?? `${shoe.brand} ${shoe.model}`;

/**
 * The filter of the runs list: the search text, the family, the shoe id,
 * the surface, and the bests only switch. `all` lets every run pass.
 */
export interface RunFilter {
  readonly query: string;
  readonly family: WorkoutFamily | "all";
  readonly shoe: string;
  readonly surface: RunSurface | "all";
  readonly bestsOnly: boolean;
}

/**
 * `true` when a run passes the filter. The search matches the title, the
 * family and the day of the run, in any case, and each word of the search
 * must match.
 */
export const matchesFilter = (
  run: RunSummary,
  filter: RunFilter,
  bests: ReadonlyArray<BestEffort>,
): boolean => {
  if (filter.family !== "all" && run.family !== filter.family) {
    return false;
  }
  if (filter.shoe !== "all" && run.shoeId !== filter.shoe) {
    return false;
  }
  if (filter.surface !== "all" && run.surface !== filter.surface) {
    return false;
  }
  if (filter.bestsOnly && personalBest(run, bests) === null) {
    return false;
  }
  const words = Arr.filter(
    Str.split(/\s+/u)(Str.toLowerCase(Str.trim(filter.query))),
    Str.isNonEmpty,
  );
  if (words.length === 0) {
    return true;
  }
  const haystack = Str.toLowerCase(
    `${runTitle(run)} ${run.family === undefined ? "" : FAMILY_NAMES[run.family]} ${shortDayText(runClock(run))} ${run.filename}`,
  );
  return Arr.every(words, (word) => Str.includes(word)(haystack));
};

/**
 * How a critical power came about: from a test run, fitted from the efforts
 * of other runs, or `unknown` when the run of the critical power is not
 * loaded.
 */
export type CpRunSource = "test" | "auto" | "unknown";

/** One row of the critical power history, with the efforts behind it. */
export interface CpProvenance {
  readonly entry: CpHistoryEntry;
  readonly source: CpRunSource;
  readonly efforts: ReadonlyArray<{ readonly seconds: number; readonly watts: number | null }>;
}

/** The standard durations that the CP history shows for each run. */
const CP_EFFORT_SECONDS: ReadonlyArray<number> = [180, 720, 1200];

/**
 * The provenance of each critical power, newest first: `test` for a run of
 * the test family, `auto` for any other run, `unknown` for a run that is
 * not loaded, and the bests of the run at 3, 12 and 20 minutes.
 */
export const cpProvenance = (
  history: ReadonlyArray<CpHistoryEntry>,
  runs: ReadonlyArray<RunSummary>,
): ReadonlyArray<CpProvenance> => {
  const byId = new Map(Arr.map(runs, (run): readonly [string, RunSummary] => [run.id, run]));
  const rows = Arr.map(history, (entry): CpProvenance => {
    const run = byId.get(entry.runId);
    return {
      entry,
      source: run === undefined ? "unknown" : run.family === "test" ? "test" : "auto",
      efforts: Arr.map(CP_EFFORT_SECONDS, (seconds) => ({
        seconds,
        watts: run === undefined ? null : powerAt(run.bestPowers, seconds),
      })),
    };
  });
  return Arr.reverse(rows);
};

/** The days of the window of the critical power fit. */
const CP_WINDOW_DAYS = 90;

/**
 * `true` for each standard duration when a run in the 90 days up to
 * `asOf` holds a best at that duration: the efforts that a CP fit needs.
 */
export const effortEligibility = (
  runs: ReadonlyArray<RunSummary>,
  asOfMs: number,
): ReadonlyArray<{ readonly seconds: number; readonly ok: boolean }> => {
  const inWindow = Arr.filter(
    runs,
    (run) => run.startedAt <= asOfMs && asOfMs - run.startedAt <= CP_WINDOW_DAYS * DAY_MS,
  );
  return Arr.map(CP_EFFORT_SECONDS, (seconds) => ({
    seconds,
    ok: Arr.some(inWindow, (run) => powerAt(run.bestPowers, seconds) !== null),
  }));
};

/** The day of the newest run, or `null` without a run with a day. */
export const newestDay = (runs: ReadonlyArray<RunSummary>): string | null =>
  Arr.reduce(runs, null, (latest: string | null, run) => {
    const day = runDay(run);
    return day !== null && (latest === null || day > latest) ? day : latest;
  });

/**
 * The answer of the critical power model for the power curves of the loaded
 * runs in the 90 days up to the newest run, or `null` without a run.
 */
export const criticalPowerResult = (
  runs: ReadonlyArray<RunSummary>,
): CriticalPowerResult | null => {
  const asOf = newestDay(runs);
  if (asOf === null) {
    return null;
  }
  const curves = Arr.flatMap(runs, (run) => {
    const date = runDay(run);
    return date === null
      ? []
      : [
          {
            date,
            points: Arr.map(run.bestPowers, (best) => ({
              durationSeconds: best.durationSec,
              watts: best.watts,
            })),
          },
        ];
  });
  return fitCriticalPowerFromWindow(curves, asOf);
};

/**
 * The two-parameter critical power fit over the power curves of the loaded
 * runs in the 90 days up to the newest run: the CP in watts, W′ in
 * kilojoules, the standard error of the CP in percent, and the number of
 * efforts that the fit used. `null` when the efforts do not give a fit.
 */
export const criticalPowerFit = (
  runs: ReadonlyArray<RunSummary>,
): {
  readonly cpWatts: number;
  readonly wPrimeKj: number;
  readonly standardErrorPct: number;
  readonly effortCount: number;
} | null => {
  const fit = criticalPowerResult(runs);
  return fit?.status === "fitted"
    ? {
        cpWatts: Math.round(fit.cpWatts),
        wPrimeKj: Math.round(fit.wPrimeJoules / 100) / 10,
        standardErrorPct: Math.round(fit.standardErrorPct * 10) / 10,
        effortCount: fit.effortCount,
      }
    : null;
};
