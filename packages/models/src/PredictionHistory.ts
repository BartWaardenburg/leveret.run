/**
 * The predictions of a runner over time, and the back-test of the model on
 * the runner's own races (docs/architecture/decisions/0010-models.md).
 *
 * Each point uses only the data up to its place in time, so the order in
 * which the runs arrive does not change a value.
 */

import { collect } from "./Collect.ts";
import { fitCriticalPowerFromWindow, isInCriticalPowerWindow } from "./CriticalPower.ts";
import { formatEpochDayToIsoDate, parseIsoDateToEpochDay } from "./IsoDate.ts";
import type { PowerCurvePoint } from "./PowerCurve.ts";
import { isOnActiveScale, type MeasuredPowerSource, type RunPowerSource } from "./PowerSource.ts";
import {
  type EconomyRun,
  type Prediction,
  PREDICTION_MODEL,
  type PredictionModel,
  type PredictionRefusal,
  predictRace,
  quantile,
  type RaceEffort,
  type ReferenceTimes,
} from "./Prediction.ts";

/** A recorded run with the values that a prediction uses. */
export interface HistoryRun {
  readonly id: string;
  /** The calendar day of the run in its time zone. */
  readonly date: string;
  readonly startedAtMs: number;
  readonly durationSec: number;
  readonly distanceM: number;
  readonly averagePowerW: number | null;
  readonly averageSpeedMps: number | null;
  readonly isRace: boolean;
  /** Absent for a run whose power is on each scale. */
  readonly powerSource?: RunPowerSource;
  readonly powerCurve: ReadonlyArray<PowerCurvePoint>;
  readonly efforts: ReadonlyArray<Omit<RaceEffort, "date">>;
}

/** The critical power of a prediction and where it comes from. */
export interface CpChoice {
  readonly watts: number;
  readonly source: "manual" | "fitted";
  /** The power source whose scale it has. Absent or `null` when no run tells it. */
  readonly powerSource?: MeasuredPowerSource | null;
}

/** The error of a race on a day, as `ln(actual / predicted)`. */
interface DatedError {
  readonly date: string;
  readonly error: number;
}

/** The input of a series of predictions. */
export interface PredictionHistoryInput {
  /** The runs in any order. */
  readonly runs: ReadonlyArray<HistoryRun>;
  /** The race distances of each point. */
  readonly distancesM: ReadonlyArray<number>;
  /** The days with a point of their own, before the runs of that day. */
  readonly stateDates: ReadonlyArray<string>;
  /** The critical power in use on a day, from the fitted one. */
  readonly chooseCp: (date: string, fittedCpWatts: number | null) => CpChoice | null;
  /** The first computed day. `null` computes each day. */
  readonly from: string | null;
  /** The errors of the races before `from`. */
  readonly priorErrors: ReadonlyArray<DatedError>;
}

/** A prediction for one distance after one run, or at the start of a day. */
interface PredictionHistoryPoint {
  readonly date: string;
  /** `null` for the start of a day. */
  readonly run: { readonly id: string; readonly startedAtMs: number } | null;
  readonly distanceM: number;
  readonly cp: CpChoice;
  readonly prediction: Prediction;
}

/** The prediction of one race from the data before its day. */
interface RacePoint {
  readonly date: string;
  readonly runId: string;
  readonly distanceM: number;
  readonly actualSeconds: number;
  readonly cp: CpChoice;
  readonly prediction: Prediction;
}

/** The result of `predictionHistory`. */
export interface PredictionHistory {
  readonly points: ReadonlyArray<PredictionHistoryPoint>;
  readonly races: ReadonlyArray<RacePoint>;
  /** The state after the last run and the last start of a day. */
  readonly current: {
    readonly cp: CpChoice | null;
    /** Why the runner has no prediction. `null` when predictions exist. */
    readonly refusal: PredictionRefusal | null;
  };
}

/** The distance of the prediction that gives the reason of a refusal. Each runner can get one for it. */
const PROBE_DISTANCE_M = 10_000;

interface SortedRun extends HistoryRun {
  readonly day: number;
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The runs with a calendar day, by day, start and identifier. */
const sortRuns = (runs: ReadonlyArray<HistoryRun>): ReadonlyArray<SortedRun> =>
  collect(runs, (run) => {
    const day = parseIsoDateToEpochDay(run.date);
    return day === null ? undefined : { ...run, day };
  }).sort((a, b) => a.day - b.day || a.startedAtMs - b.startedAtMs || compareText(a.id, b.id));

/** The number of runs before a day. The runs are in the order of their days. */
const countBefore = (runs: ReadonlyArray<SortedRun>, date: string): number => {
  let low = 0;
  let high = runs.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((runs[middle]?.date ?? date) < date) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
};

/** The runs among the first `count` that the window of `asOfDay` holds. */
const windowRuns = (
  runs: ReadonlyArray<SortedRun>,
  count: number,
  asOfDay: number,
): ReadonlyArray<SortedRun> => {
  let start = count;
  while (start > 0 && isInCriticalPowerWindow(runs[start - 1]?.day ?? 0, asOfDay)) {
    start -= 1;
  }
  return runs.slice(start, count);
};

const fitAfter = (runs: ReadonlyArray<SortedRun>, count: number): number | null => {
  const last = runs[count - 1];
  if (last === undefined) {
    return null;
  }
  const curves = collect(windowRuns(runs, count, last.day), (run) => ({
    date: run.date,
    points: run.powerCurve,
  }));
  const fit = fitCriticalPowerFromWindow(curves, last.date);
  return fit.status === "fitted" ? Math.round(fit.cpWatts * 10) / 10 : null;
};

/**
 * Gives the fitted critical power after the first `count` runs: the fit on
 * the day of the last of them. A refused fit keeps the one of an earlier day.
 */
const makeFittedCp = (runs: ReadonlyArray<SortedRun>): ((count: number) => number | null) => {
  /** The resolved value after the first `index` runs. A missing key is an index that no walk reached. */
  const resolved = new Map<number, number | null>();
  return (count) => {
    const visited: Array<number> = [];
    let index = count;
    let watts: number | null = null;
    while (index > 0) {
      if (resolved.has(index)) {
        watts = resolved.get(index) ?? null;
        break;
      }
      visited.push(index);
      watts = fitAfter(runs, index);
      if (watts !== null) {
        break;
      }
      index = countBefore(runs, runs[index - 1]?.date ?? "");
    }
    for (const seen of visited) {
      resolved.set(seen, watts);
    }
    return watts;
  };
};

/** The runs whose power is on the scale of the critical power in use. */
const toEconomyRuns = (
  runs: ReadonlyArray<SortedRun>,
  cp: CpChoice | null,
): ReadonlyArray<EconomyRun> =>
  collect(runs, ({ averagePowerW, averageSpeedMps, date, durationSec, powerSource }) =>
    averagePowerW === null ||
    averageSpeedMps === null ||
    !isOnActiveScale(powerSource ?? "unknown", cp?.powerSource ?? null)
      ? undefined
      : { date, durationSec, averagePowerW, averageSpeedMps },
  );

const toRaceEfforts = (runs: ReadonlyArray<SortedRun>): ReadonlyArray<RaceEffort> => {
  const dated: Array<RaceEffort> = [];
  for (const { date, efforts } of runs) {
    for (const effort of efforts) {
      dated.push({ ...effort, date });
    }
  }
  return dated;
};

/** The predictions of one moment. */
interface Moment {
  readonly cp: CpChoice | null;
  readonly predict: (distanceM: number) => ReturnType<typeof predictRace>;
}

/** What a moment knows: the first `count` runs, and the errors of earlier races. */
interface MomentInput {
  /** The last day of the window. */
  readonly asOf: string;
  /** The last day whose critical power setting counts. */
  readonly settingDate: string;
  readonly count: number;
  readonly errors: ReadonlyArray<DatedError>;
}

type MomentAt = (input: MomentInput) => Moment;

/** Gives the predictions of a moment. */
const makeMomentAt = (
  runs: ReadonlyArray<SortedRun>,
  chooseCp: PredictionHistoryInput["chooseCp"],
  model: PredictionModel,
): MomentAt => {
  const fittedCp = makeFittedCp(runs);
  return ({ asOf, count, errors, settingDate }) => {
    const recent = windowRuns(runs, count, parseIsoDateToEpochDay(asOf) ?? 0);
    const cp = chooseCp(settingDate, fittedCp(count));
    const context = {
      asOf,
      cpWatts: cp?.watts ?? null,
      runs: toEconomyRuns(recent, cp),
      efforts: toRaceEfforts(recent),
      ownErrors: collect(errors, ({ error }) => error),
    };
    return { cp, predict: (distanceM) => predictRace({ ...context, distanceM }, model) };
  };
};

/**
 * Predicts a race from the runs, the critical power setting and the race
 * errors before its day. The window is the one of a prediction on the morning
 * of the race.
 */
const racePoint = (
  run: SortedRun,
  runs: ReadonlyArray<SortedRun>,
  errors: ReadonlyArray<DatedError>,
  momentAt: MomentAt,
): RacePoint | null => {
  const { cp, predict } = momentAt({
    asOf: run.date,
    settingDate: formatEpochDayToIsoDate(run.day - 1),
    count: countBefore(runs, run.date),
    errors: collect(errors, (error) => (error.date < run.date ? error : undefined)),
  });
  const prediction = predict(run.distanceM);
  return cp === null || prediction.status !== "predicted" || !(run.durationSec > 0)
    ? null
    : {
        date: run.date,
        runId: run.id,
        distanceM: run.distanceM,
        actualSeconds: run.durationSec,
        cp,
        prediction,
      };
};

/** A place in time with a point: a run, or the start of a day. */
interface Entry {
  readonly date: string;
  /** The number of runs that the point knows. */
  readonly count: number;
  readonly run: SortedRun | null;
}

/** The runs and the starts of days from `from` on. The start of a day knows no run of that day. */
const entriesOf = (
  runs: ReadonlyArray<SortedRun>,
  { from, stateDates }: PredictionHistoryInput,
): ReadonlyArray<Entry> =>
  collect<Entry, Entry>(
    [
      ...collect(new Set(stateDates), (date) => ({
        date,
        count: countBefore(runs, date),
        run: null,
      })),
      ...collect(runs, (run, index) => ({ date: run.date, count: index + 1, run })),
    ],
    (entry) => (from === null || entry.date >= from ? entry : undefined),
  ).sort((a, b) => compareText(a.date, b.date) || a.count - b.count);

/** The points of an entry: one for each distance with a prediction. */
const pointsOf = (
  { date, run }: Entry,
  { cp, predict }: Moment,
  distancesM: ReadonlyArray<number>,
): ReadonlyArray<PredictionHistoryPoint> =>
  collect(distancesM, (distanceM) => {
    const prediction = predict(distanceM);
    return cp === null || prediction.status !== "predicted"
      ? undefined
      : {
          date,
          run: run === null ? null : { id: run.id, startedAtMs: run.startedAtMs },
          distanceM,
          cp,
          prediction,
        };
  });

/** Computes the points and the races from `from` on, and the state after the last point. */
export const predictionHistory = (
  input: PredictionHistoryInput,
  model: PredictionModel = PREDICTION_MODEL,
): PredictionHistory => {
  const runs = sortRuns(input.runs);
  const momentAt = makeMomentAt(runs, input.chooseCp, model);
  const errors: Array<DatedError> = [...input.priorErrors];
  const points: Array<PredictionHistoryPoint> = [];
  const races: Array<RacePoint> = [];

  for (const entry of entriesOf(runs, input)) {
    const { count, date, run } = entry;
    const race = run?.isRace === true ? racePoint(run, runs, errors, momentAt) : null;
    if (race !== null) {
      races.push(race);
      errors.push({ date, error: Math.log(race.actualSeconds / race.prediction.seconds) });
    }
    const moment = momentAt({ asOf: date, settingDate: date, count, errors });
    points.push(...pointsOf(entry, moment, input.distancesM));
  }

  const end = [...input.stateDates, runs.at(-1)?.date ?? ""].sort(compareText).at(-1) ?? "";
  const last = momentAt({ asOf: end, settingDate: end, count: runs.length, errors });
  const probe = last.predict(PROBE_DISTANCE_M);
  return {
    points,
    races,
    current: { cp: last.cp, refusal: probe.status === "refused" ? probe.reason : null },
  };
};

/** The values of a predicted race that the back-test reads. */
export interface BacktestRace extends ReferenceTimes {
  readonly date: string;
  readonly runId: string;
  readonly distanceM: number;
  readonly actualSeconds: number;
  readonly predictedSeconds: number;
  readonly lowSeconds: number;
  readonly highSeconds: number;
}

/** One race of the back-test. */
interface BacktestRow extends Omit<BacktestRace, keyof ReferenceTimes> {
  /** The actual time against the predicted time. Above 0 the race was slower. */
  readonly errorPct: number;
  /** The range held the actual time. */
  readonly held: boolean;
}

/** The errors of the model and of the two references on the same races. */
export interface BacktestReport {
  readonly raceCount: number;
  readonly heldCount: number;
  readonly medianAbsErrorPct: number | null;
  readonly riegelMedianAbsErrorPct: number | null;
  readonly danielsMedianAbsErrorPct: number | null;
  readonly rows: ReadonlyArray<BacktestRow>;
}

const errorPct = (actualSeconds: number, predictedSeconds: number): number =>
  (actualSeconds / predictedSeconds - 1) * 100;

const medianAbsErrorPct = (
  races: ReadonlyArray<BacktestRace>,
  predictedOf: (race: BacktestRace) => number | null,
): number | null =>
  quantile(
    collect(races, (race) => {
      const predicted = predictedOf(race);
      return predicted === null ? undefined : Math.abs(errorPct(race.actualSeconds, predicted));
    }),
    0.5,
  );

const toBacktestRow = ({
  danielsSeconds: _daniels,
  riegelSeconds: _riegel,
  ...race
}: BacktestRace): BacktestRow => ({
  ...race,
  errorPct: errorPct(race.actualSeconds, race.predictedSeconds),
  held: race.lowSeconds <= race.actualSeconds && race.actualSeconds <= race.highSeconds,
});

/** The report of races that the model predicted from the data before each race. */
export const backtestReport = (races: ReadonlyArray<BacktestRace>): BacktestReport => {
  const rows = collect(races, toBacktestRow);
  return {
    raceCount: rows.length,
    heldCount: collect(rows, (row) => (row.held ? row : undefined)).length,
    medianAbsErrorPct: medianAbsErrorPct(races, (race) => race.predictedSeconds),
    riegelMedianAbsErrorPct: medianAbsErrorPct(races, (race) => race.riegelSeconds),
    danielsMedianAbsErrorPct: medianAbsErrorPct(races, (race) => race.danielsSeconds),
    rows,
  };
};

/**
 * The back-test with a moving start: each marked race of the history,
 * predicted from the data before its day.
 */
export const backtest = (
  history: Pick<PredictionHistoryInput, "runs" | "chooseCp">,
  model: PredictionModel = PREDICTION_MODEL,
): BacktestReport => {
  const { races } = predictionHistory(
    { ...history, distancesM: [], stateDates: [], from: null, priorErrors: [] },
    model,
  );
  return backtestReport(
    collect(races, ({ actualSeconds, date, distanceM, prediction, runId }) => ({
      date,
      runId,
      distanceM,
      actualSeconds,
      predictedSeconds: prediction.seconds,
      lowSeconds: prediction.lowSeconds,
      highSeconds: prediction.highSeconds,
      riegelSeconds: prediction.riegelSeconds,
      danielsSeconds: prediction.danielsSeconds,
    })),
  );
};
