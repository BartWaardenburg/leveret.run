/**
 * Critical power backtest comparison against an external reference series
 * such as Stryd critical power per date (docs/architecture/decisions/0010-models.md).
 */

/** Model version tag stored alongside critical power backtest reports. */
export const BACKTEST_MODEL_VERSION = "backtest-v1";

/** A dated critical power estimate in watts. */
export interface DatedCriticalPower {
  readonly date: string;
  readonly cpWatts: number;
}

/** Paired comparison between Leveret CP and an external reference CP on one date. */
export interface CriticalPowerDelta {
  readonly date: string;
  readonly leveretCpWatts: number;
  readonly referenceCpWatts: number;
  readonly deltaWatts: number;
  readonly absoluteDeltaWatts: number;
  readonly deltaPct: number;
}

/** Summary statistics and per-date deltas for a critical power backtest. */
export interface CriticalPowerBacktestResult {
  readonly modelVersion: string;
  readonly pairedCount: number;
  readonly pairs: ReadonlyArray<CriticalPowerDelta>;
  readonly medianAbsoluteErrorWatts: number | null;
  readonly maxAbsoluteErrorWatts: number | null;
  readonly medianAbsoluteErrorPct: number | null;
  readonly maxAbsoluteErrorPct: number | null;
}

const computeMedian = (values: ReadonlyArray<number>): number | null => {
  const n = values.length;
  if (n === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(n / 2);
  if (n % 2 === 1) {
    return sorted[middle] ?? null;
  }
  const left = sorted[middle - 1] ?? 0;
  const right = sorted[middle] ?? 0;
  return (left + right) / 2;
};

const indexValidByDate = (series: ReadonlyArray<DatedCriticalPower>): Map<string, number> => {
  const map = new Map<string, number>();
  for (let i = 0; i < series.length; i += 1) {
    const entry = series[i];
    if (
      entry !== undefined &&
      entry.date.length > 0 &&
      Number.isFinite(entry.cpWatts) &&
      entry.cpWatts > 0
    ) {
      map.set(entry.date, entry.cpWatts);
    }
  }
  return map;
};

/**
 * Compare a Leveret critical power series against an external reference series
 * by matching on calendar date.
 */
export const compareCriticalPowerSeries = (
  leveretSeries: ReadonlyArray<DatedCriticalPower>,
  referenceSeries: ReadonlyArray<DatedCriticalPower>,
): CriticalPowerBacktestResult => {
  const leveretByDate = indexValidByDate(leveretSeries);
  const referenceByDate = indexValidByDate(referenceSeries);

  const pairs: Array<CriticalPowerDelta> = [];

  for (const [date, leveretCpWatts] of leveretByDate.entries()) {
    const referenceCpWatts = referenceByDate.get(date);
    if (referenceCpWatts === undefined) {
      continue;
    }
    const deltaWatts = leveretCpWatts - referenceCpWatts;
    const absoluteDeltaWatts = Math.abs(deltaWatts);
    const deltaPct = (deltaWatts / referenceCpWatts) * 100;
    pairs.push({
      date,
      leveretCpWatts,
      referenceCpWatts,
      deltaWatts,
      absoluteDeltaWatts,
      deltaPct,
    });
  }

  pairs.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  if (pairs.length === 0) {
    return {
      modelVersion: BACKTEST_MODEL_VERSION,
      pairedCount: 0,
      pairs: [],
      medianAbsoluteErrorWatts: null,
      maxAbsoluteErrorWatts: null,
      medianAbsoluteErrorPct: null,
      maxAbsoluteErrorPct: null,
    };
  }

  const absWatts: Array<number> = [];
  const absPcts: Array<number> = [];
  let maxAbsoluteErrorWatts = 0;
  let maxAbsoluteErrorPct = 0;

  for (let i = 0; i < pairs.length; i += 1) {
    const pair = pairs[i];
    if (pair === undefined) {
      continue;
    }
    const absPct = Math.abs(pair.deltaPct);
    absWatts.push(pair.absoluteDeltaWatts);
    absPcts.push(absPct);
    if (pair.absoluteDeltaWatts > maxAbsoluteErrorWatts) {
      maxAbsoluteErrorWatts = pair.absoluteDeltaWatts;
    }
    if (absPct > maxAbsoluteErrorPct) {
      maxAbsoluteErrorPct = absPct;
    }
  }

  return {
    modelVersion: BACKTEST_MODEL_VERSION,
    pairedCount: pairs.length,
    pairs,
    medianAbsoluteErrorWatts: computeMedian(absWatts),
    maxAbsoluteErrorWatts,
    medianAbsoluteErrorPct: computeMedian(absPcts),
    maxAbsoluteErrorPct,
  };
};
