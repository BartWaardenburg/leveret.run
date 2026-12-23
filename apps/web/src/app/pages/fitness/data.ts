/**
 * Pure values of the Fitness page: the chart window, the change of a value
 * in seven days, the points of a hero sparkline, the CP in effect on each
 * day, and the fit and the efforts behind each critical power.
 */
import type { CpHistoryEntry, FitnessDailyPoint, RunSummary } from "@leveret/contract/Runs";
import { fitCriticalPowerFromWindow } from "@leveret/models/CriticalPower";
import {
  type CpProvenanceEffort,
  computeCpProvenance,
  type DatedRunPowerCurve,
} from "@leveret/models/cpProvenance";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { CP_CHANGE_MIN_W } from "../../criticalPower.ts";
import { runDay } from "../../days.ts";
import { finite, rowDayText } from "../../format.ts";
import {
  BEST_DURATIONS,
  type CpProvenance,
  cpProvenance,
  criticalPowerFit,
} from "../../runStats.ts";
import { customZones } from "../../zoneEditor.ts";

/** The window of the training load chart and the hero sparklines. */
export const ChartRange = Schema.Literals(["6w", "3m", "1y"]);

export type ChartRange = typeof ChartRange.Type;

/** The name and the days of each chart window, in the order of the range control. */
export const CHART_RANGES: ReadonlyArray<{
  readonly key: ChartRange;
  readonly name: string;
  readonly days: number;
}> = [
  { key: "6w", name: "6 weeks", days: 42 },
  { key: "3m", name: "3 months", days: 91 },
  { key: "1y", name: "1 year", days: 365 },
];

/** The number of days of a chart window. */
const rangeDays = (range: ChartRange): number =>
  Option.match(
    Arr.findFirst(CHART_RANGES, (entry) => entry.key === range),
    { onNone: () => 42, onSome: (entry) => entry.days },
  );

/** The days of the series in a chart window: the newest `days` days. */
export const windowDays = (
  series: ReadonlyArray<FitnessDailyPoint>,
  range: ChartRange,
): ReadonlyArray<FitnessDailyPoint> => Arr.takeRight(series, rangeDays(range));

/** The days that the change of a hero spans. */
const CHANGE_DAYS = 7;

/**
 * The change of a daily value over the last seven days of the series, or
 * `null` when the series is shorter than eight days.
 */
export const sevenDayChange = (
  series: ReadonlyArray<FitnessDailyPoint>,
  pick: (point: FitnessDailyPoint) => number,
): number | null => {
  const last = Arr.last(series);
  const before = Arr.get(series, series.length - 1 - CHANGE_DAYS);
  if (Option.isNone(last) || Option.isNone(before)) {
    return null;
  }
  const now = finite(pick(last.value));
  const then = finite(pick(before.value));
  return now === null || then === null ? null : now - then;
};

/** The minus sign of the Paper design, U+2212. */
const MINUS = "\u2212";

/** A rounded whole number with a true minus sign, such as `−7`, or `-` when missing. */
export const wholeText = (value: number | null): string => {
  if (value === null) {
    return "-";
  }
  const whole = Math.round(value);
  return whole < 0 ? `${MINUS}${Math.abs(whole)}` : String(whole);
};

/** A rounded change with its sign, such as `+2` or `−4`. */
export const changeText = (value: number): string => {
  const whole = Math.round(value);
  return whole > 0 ? `+${whole}` : whole < 0 ? `${MINUS}${Math.abs(whole)}` : "0";
};

/** The start of an ISO day `YYYY-MM-DD` in epoch milliseconds, UTC. */
export const isoDayMs = (iso: string): number => Date.parse(`${iso}T00:00:00.000Z`);

/** An ISO day as `5 Nov`. */
export const dayMonthText = (iso: string): string =>
  Arr.join(Arr.drop(Str.split(" ")(rowDayText(isoDayMs(iso))), 1), " ");

/** An ISO day as `Thu 3 Dec`. */
export const weekdayText = (iso: string): string => rowDayText(isoDayMs(iso));

/** An ISO day as `Thu 3 Dec 2026`. */
export const historyDateText = (iso: string): string =>
  `${weekdayText(iso)} ${Str.slice(0, 4)(iso)}`;

/** One point of a sparkline. */
export interface SparkPoint {
  readonly x: number;
  readonly y: number;
}

/** The size of a hero sparkline, in pixels. */
export const SPARK = { width: 112, height: 30, pad: 3 };

const round1 = (value: number): number => Math.round(value * 10) / 10;

/**
 * The y of each value in a sparkline: the lowest value at the bottom and
 * the highest at the top. A flat series sits in the middle.
 */
const sparkY = (values: ReadonlyArray<number>): ((value: number) => number) => {
  const low = values.length === 0 ? 0 : Math.min(...values);
  const high = values.length === 0 ? 0 : Math.max(...values);
  const span = SPARK.height - SPARK.pad * 2;
  return (value) =>
    high === low
      ? SPARK.height / 2
      : round1(SPARK.pad + span - ((value - low) / (high - low)) * span);
};

/** The points of a sparkline of daily values, spread over the width. */
export const sparkPoints = (values: ReadonlyArray<number>): ReadonlyArray<SparkPoint> => {
  const y = sparkY(values);
  const step = values.length > 1 ? SPARK.width / (values.length - 1) : 0;
  return Arr.map(values, (value, index) => ({
    x: values.length > 1 ? round1(index * step) : SPARK.width,
    y: y(value),
  }));
};

/**
 * The Leveret CP in effect on each day of the window: the newest CP of the
 * history on or before the day, or `null` before the first CP.
 */
export const cpByDay = (
  days: ReadonlyArray<FitnessDailyPoint>,
  history: ReadonlyArray<CpHistoryEntry>,
): ReadonlyArray<number | null> => {
  const fitted = Arr.filter(history, (entry) => finite(entry.leveretCpWatts) !== null);
  return Arr.map(days, (day) =>
    Option.match(
      Arr.findLast(fitted, (entry) => entry.date <= day.date),
      { onNone: () => null, onSome: (entry) => finite(entry.leveretCpWatts) },
    ),
  );
};

/**
 * The points of the CP sparkline: a step line that holds each CP until the
 * next one. Days before the first CP have no point.
 */
export const cpSparkPoints = (values: ReadonlyArray<number | null>): ReadonlyArray<SparkPoint> => {
  const known = Arr.filter(values, (value): value is number => value !== null);
  const y = sparkY(known);
  const step = values.length > 1 ? SPARK.width / (values.length - 1) : 0;
  return Arr.flatMap(values, (value, index) => {
    if (value === null) {
      return [];
    }
    const x = values.length > 1 ? round1(index * step) : SPARK.width;
    const previous = index === 0 ? null : (values[index - 1] ?? null);
    return previous === null || previous === value
      ? [{ x, y: y(value) }]
      : [
          { x, y: y(previous) },
          { x, y: y(value) },
        ];
  });
};

/** A two-parameter CP fit: the CP, W′, the fit error, and the number of efforts. */
export interface CpFit {
  readonly cpWatts: number;
  readonly wPrimeKj: number;
  readonly standardErrorPct: number;
  readonly effortCount: number;
}

/** The power curve of each run with a day. */
const powerCurves = (runs: ReadonlyArray<RunSummary>): ReadonlyArray<DatedRunPowerCurve> =>
  Arr.flatMap(runs, (run) => {
    const date = runDay(run);
    return date === null
      ? []
      : [
          {
            date,
            runId: run.id,
            points: Arr.map(run.bestPowers, (best) => ({
              durationSeconds: best.durationSec,
              watts: best.watts,
            })),
          },
        ];
  });

/** The fit of the loaded runs up to and with one ISO day. */
const fitOn = (runs: ReadonlyArray<RunSummary>, iso: string): CpFit | null =>
  criticalPowerFit(
    Arr.filter(runs, (run) => {
      const day = runDay(run);
      return day !== null && day <= iso;
    }),
  );

/**
 * The fit when it gives `cpWatts` within `CP_CHANGE_MIN_W`, else `null`. The
 * W′ and the error of another fit do not describe this CP.
 */
const matchingFit = (fit: CpFit | null, cpWatts: number | null): CpFit | null =>
  fit === null || cpWatts === null || Math.abs(fit.cpWatts - cpWatts) >= CP_CHANGE_MIN_W
    ? null
    : fit;

/** One CP of the history that the page shows, with its run. */
export interface CpPoint extends CpProvenance {
  /** The change in whole watts against the CP that the page shows before it, or `null` for the first one. */
  readonly change: number | null;
}

/** One row of the CP history with the fit that gives its CP. */
export interface CpRow {
  readonly provenance: CpPoint;
  readonly fit: CpFit | null;
  /** The day of the CP before this one, or `null` for the first CP. */
  readonly previousDate: string | null;
}

/** The rows of the CP history, newest first, each with its fit and the day of the CP before it. */
const cpRows = (
  rows: ReadonlyArray<CpPoint>,
  runs: ReadonlyArray<RunSummary>,
): ReadonlyArray<CpRow> =>
  Arr.map(rows, (provenance, index) => {
    const cp = finite(provenance.entry.leveretCpWatts);
    const previous = Arr.findFirst(
      Arr.drop(rows, index + 1),
      (row) => finite(row.entry.leveretCpWatts) !== null,
    );
    return {
      provenance,
      fit:
        cp === null || runs.length === 0
          ? null
          : matchingFit(fitOn(runs, provenance.entry.date), cp),
      previousDate: Option.match(previous, {
        onNone: () => null,
        onSome: (row) => row.entry.date,
      }),
    };
  });

/** The durations of the efforts that the provenance names: the standard durations of the fit. */
const EFFORT_SECONDS = new Set(Arr.map(BEST_DURATIONS, (duration) => duration.seconds));

/** One effort behind a CP: its duration, power, day, run and role against the CP before. */
export interface CpEffort extends CpProvenanceEffort {
  readonly test: boolean;
}

/**
 * The efforts at the standard durations behind the CP of `asOf`, with their
 * role against the window of `previousAsOf`: new, maintained, or dropped.
 */
const cpEfforts = (
  runs: ReadonlyArray<RunSummary>,
  asOf: string,
  previousAsOf: string | null,
): ReadonlyArray<CpEffort> => {
  const families = new Map(
    Arr.map(runs, (run): readonly [string, boolean] => [run.id, run.family === "test"]),
  );
  const result = computeCpProvenance(
    powerCurves(runs),
    asOf,
    previousAsOf === null ? {} : { previousAsOfDate: previousAsOf },
  );
  return Arr.map(
    Arr.filter(result.contributingEfforts, (effort) => EFFORT_SECONDS.has(effort.durationSeconds)),
    (effort) => ({
      ...effort,
      test: effort.runId !== null && families.get(effort.runId) === true,
    }),
  );
};

/** The day of each test run, for the CP test marks of the load chart. */
export const testDays = (runs: ReadonlyArray<RunSummary>): ReadonlySet<string> =>
  new Set(
    Arr.flatMap(runs, (run) => {
      const day = run.family === "test" ? runDay(run) : null;
      return day === null ? [] : [day];
    }),
  );

/** The CP that the history shows: the Leveret CP, or the Stryd CP of a history without one. */
export type HistoryCpSource = "leveret" | "stryd";

/** The CP source of the history: `stryd` only when no point has a Leveret CP. */
export const historySource = (rows: ReadonlyArray<CpRow>): HistoryCpSource =>
  Arr.some(rows, (row) => finite(row.provenance.entry.leveretCpWatts) !== null)
    ? "leveret"
    : "stryd";

/** The CP of a history row from a source, or `null`. */
export const cpOf = (row: CpRow, source: HistoryCpSource): number | null =>
  finite(
    source === "leveret" ? row.provenance.entry.leveretCpWatts : row.provenance.entry.strydCpWatts,
  );

/** The bounds of the CP range bar of the history: the CPs, widened to whole tens. */
export const cpRange = (
  rows: ReadonlyArray<CpRow>,
  source: HistoryCpSource = "leveret",
): { readonly low: number; readonly high: number } | null => {
  const values = Arr.filter(
    Arr.map(rows, (row) => cpOf(row, source)),
    (value): value is number => value !== null,
  );
  if (values.length === 0) {
    return null;
  }
  const low = Math.floor(Math.min(...values) / 10) * 10;
  const high = Math.ceil(Math.max(...values) / 10) * 10;
  return high === low ? { low: low - 10, high: high + 10 } : { low, high };
};

/** The newest row of the history with a Leveret CP, or `null`. */
export const newestFitted = (rows: ReadonlyArray<CpRow>): CpRow | null =>
  Option.getOrNull(
    Arr.findFirst(rows, (row) => finite(row.provenance.entry.leveretCpWatts) !== null),
  );

/** W′ of a fit as `W′ 18.6 kJ`, or `null` without a fit. */
const wPrimeText = (fit: CpFit | null): string | null =>
  fit === null ? null : `W\u2032 ${fit.wPrimeKj.toFixed(1)} kJ`;

/** The change of the newest CP since the CP before it, such as `+4 W since 5 Nov`, or `null`. */
const changeSince = (newest: CpRow | null): string | null =>
  newest === null || newest.provenance.change === null || newest.previousDate === null
    ? null
    : `${changeText(newest.provenance.change)} W since ${dayMonthText(newest.previousDate)}`;

/**
 * The detail line of the CP hero. A fitted CP shows its change since the CP
 * before it and W′. A manual CP shows `Manual` and W′. `rising` is `true`
 * for a fitted CP that rose.
 */
export const cpDetailText = (
  source: "manual" | "fitted",
  newest: CpRow | null,
): { readonly text: string; readonly rising: boolean } | null => {
  const parts = Arr.filter(
    [source === "manual" ? "Manual" : changeSince(newest), wPrimeText(newest?.fit ?? null)],
    (part): part is string => part !== null,
  );
  const change = newest?.provenance.change ?? null;
  return parts.length === 0
    ? null
    : {
        text: Arr.join(parts, ", "),
        rising: source === "fitted" && change !== null && Math.round(change) > 0,
      };
};

/** The Leveret CP of a history entry in whole watts, as the page shows it, or `null`. */
const shownCp = ({ entry }: CpProvenance): number | null => {
  const watts = finite(entry.leveretCpWatts);
  return watts === null ? null : Math.round(watts);
};

/** The CP of the fit on a day, optionally without one run, or `null` without a fit. */
const fittedCp = (
  curves: ReadonlyArray<DatedRunPowerCurve>,
  date: string,
  withoutRunId?: string,
): number | null => {
  const fit = fitCriticalPowerFromWindow(
    Arr.filter(curves, ({ runId }) => runId !== withoutRunId),
    date,
  );
  return fit.status === "fitted" ? fit.cpWatts : null;
};

/**
 * The run that raised or lowered the CP on its day. Each run of a day holds
 * the CP of the whole day. The fit takes the best effort at each duration, so
 * the run behind the CP is the one whose efforts move the fit most. A run
 * without which there is no fit comes before all others.
 */
const runBehind = (
  first: CpProvenance,
  rows: ReadonlyArray<CpProvenance>,
  curves: ReadonlyArray<DatedRunPowerCurve>,
): CpProvenance => {
  const { date } = first.entry;
  const cp = shownCp(first);
  const day = Arr.filter(rows, (row) => row.entry.date === date && shownCp(row) === cp);
  const fitted = day.length < 2 ? null : fittedCp(curves, date);
  if (fitted === null) {
    return first;
  }
  const weightOf = ({ entry }: CpProvenance): number => {
    const without = fittedCp(curves, date, entry.runId);
    return without === null ? Number.POSITIVE_INFINITY : Math.abs(fitted - without);
  };
  return Arr.reduce(day, first, (best, row) => (weightOf(row) > weightOf(best) ? row : best));
};

/**
 * The points of the CP history, newest first: each CP that differs in whole
 * watts from the point before it. The history holds one entry per run, so
 * most entries repeat the CP. The change is the difference between the two
 * shown values. `runs` give the efforts behind each CP. A history without a Leveret CP keeps every entry with a
 * Stryd CP.
 */
export const cpPoints = (
  rows: ReadonlyArray<CpProvenance>,
  runs: ReadonlyArray<RunSummary>,
): ReadonlyArray<CpPoint> => {
  const fitted = Arr.filter(rows, (row) => shownCp(row) !== null);
  if (fitted.length === 0) {
    return Arr.map(
      Arr.filter(rows, (row) => finite(row.entry.strydCpWatts) !== null),
      (row) => ({ ...row, change: null }),
    );
  }
  const curves = powerCurves(runs);
  const points: Array<CpPoint> = [];
  let before: number | null = null;
  for (const row of Arr.reverse(fitted)) {
    const cp = shownCp(row);
    if (cp !== null && cp !== before) {
      points.push({
        ...runBehind(row, fitted, curves),
        change: before === null ? null : cp - before,
      });
      before = cp;
    }
  }
  return Arr.reverse(points);
};

/**
 * The rows with the fit of all loaded runs on the newest CP, when that fit
 * gives the CP of the report. The CP of the report holds up to the newest
 * run, so the newest fit describes it better than the fit on the day the CP
 * changed.
 */
export const withCurrentFit = (
  rows: ReadonlyArray<CpRow>,
  runs: ReadonlyArray<RunSummary>,
  cpWatts: number | null,
): ReadonlyArray<CpRow> => {
  const current = runs.length === 0 ? null : matchingFit(criticalPowerFit(runs), cpWatts);
  const newest = newestFitted(rows);
  return current === null || newest === null
    ? rows
    : Arr.map(rows, (row) => (row === newest ? { ...row, fit: current } : row));
};

/**
 * The change of the newest Leveret CP of a history against the CP before
 * it, as the CP history and the CP hero show it, or `null`.
 */
export const newestCpChange = (history: ReadonlyArray<CpHistoryEntry>): number | null =>
  Option.match(
    Arr.findFirst(
      cpPoints(cpProvenance(history, []), []),
      (row) => finite(row.entry.leveretCpWatts) !== null,
    ),
    { onNone: () => null, onSome: (row) => row.change },
  );

/** The shift of one power zone from the current CP to a new CP, in watts. */
export interface ZoneShift {
  readonly id: string;
  readonly from: { readonly min: number; readonly max: number };
  readonly to: { readonly min: number; readonly max: number };
}

/**
 * The shift of the threshold zone, the highest zone below CP, when the CP
 * changes from `currentWatts` to `newWatts` with the zone boundaries of the
 * session. `null` when the boundaries give no such zone.
 */
export const zoneShift = (
  boundaries: ReadonlyArray<number>,
  currentWatts: number,
  newWatts: number,
): ZoneShift | null => {
  const from = Arr.findLast(
    customZones(boundaries, currentWatts),
    (zone) => zone.maxWatts !== null,
  );
  const to = Arr.findLast(customZones(boundaries, newWatts), (zone) => zone.maxWatts !== null);
  if (Option.isNone(from) || Option.isNone(to)) {
    return null;
  }
  return {
    id: from.value.id,
    from: { min: from.value.minWatts, max: from.value.maxWatts ?? from.value.minWatts },
    to: { min: to.value.minWatts, max: to.value.maxWatts ?? to.value.minWatts },
  };
};

/**
 * The CP history of a fitness report, newest first: each CP point with its
 * fit, and the fit of all loaded runs on the newest CP when it gives the CP
 * of the report.
 */
export const reportCpRows = (
  history: ReadonlyArray<CpHistoryEntry>,
  runs: ReadonlyArray<RunSummary>,
  cpWatts: number | null,
): ReadonlyArray<CpRow> =>
  withCurrentFit(cpRows(cpPoints(cpProvenance(history, runs), runs), runs), runs, cpWatts);

/**
 * The efforts behind the newest CP. None without runs, and none when the
 * loaded runs do not give the CP: those efforts would explain another CP.
 */
export const newestEfforts = (
  runs: ReadonlyArray<RunSummary>,
  newest: CpRow | null,
): ReadonlyArray<CpEffort> =>
  newest === null || newest.fit === null || runs.length === 0
    ? []
    : cpEfforts(runs, newest.provenance.entry.date, newest.previousDate);
