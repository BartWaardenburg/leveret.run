/**
 * Fitness and fatigue are exponential averages of the daily load
 * (docs/architecture/decisions/0010-models.md).
 */

import { formatEpochDayToIsoDate, parseIsoDateToEpochDay } from "./IsoDate.ts";

/** Model version tag stored alongside computed fitness series. */
export const FITNESS_MODEL_VERSION = "fitness-v1";

/** The time constant of fitness, in days. */
export const FITNESS_DAYS = 42;

/** The time constant of fatigue, in days. */
export const FATIGUE_DAYS = 7;

/** Daily training load input for the fitness series. */
export interface DailyLoadInput {
  readonly date: string;
  readonly load: number;
}

/** Optional starting fitness and fatigue values before the first day in a series. */
export interface InitialFitnessState {
  readonly fitness?: number;
  readonly fatigue?: number;
}

/** Daily fitness, fatigue, and form values computed from daily loads. */
export interface DailyFitnessPoint {
  readonly date: string;
  readonly load: number;
  readonly fitness: number;
  readonly fatigue: number;
  readonly form: number;
}

/** The part of yesterday's average that stays after one day, for a time constant in days. */
export const decayFactor = (days: number): number => {
  if (!Number.isFinite(days) || days <= 0) {
    return 0;
  }
  return Math.exp(-1 / days);
};

/** The average after one day with the load of that day. */
export const nextAverage = (previous: number, load: number, days: number): number => {
  const safePrevious = Number.isFinite(previous) ? previous : 0;
  const safeLoad = Number.isFinite(load) && load >= 0 ? load : 0;
  const factor = decayFactor(days);
  return safePrevious * factor + safeLoad * (1 - factor);
};

interface AggregatedLoads {
  readonly byDay: ReadonlyMap<number, number>;
  readonly minDay: number;
  readonly maxDay: number;
}

const sanitizeLoad = (load: number): number => (Number.isFinite(load) && load >= 0 ? load : 0);

const sanitizeInitial = (value: number | undefined): number =>
  value !== undefined && Number.isFinite(value) ? value : 0;

const aggregateDailyLoads = (dailyLoads: ReadonlyArray<DailyLoadInput>): AggregatedLoads | null => {
  const byDay = new Map<number, number>();
  let minDay = Number.POSITIVE_INFINITY;
  let maxDay = Number.NEGATIVE_INFINITY;

  for (const entry of dailyLoads) {
    const day = parseIsoDateToEpochDay(entry.date);
    if (day === null) {
      continue;
    }
    byDay.set(day, (byDay.get(day) ?? 0) + sanitizeLoad(entry.load));
    minDay = Math.min(minDay, day);
    maxDay = Math.max(maxDay, day);
  }

  return byDay.size === 0 ? null : { byDay, minDay, maxDay };
};

/**
 * Compute daily fitness (42-day), fatigue (7-day), and form (fitness minus fatigue)
 * across calendar dates. Unsorted inputs are ordered by date, duplicate dates are
 * summed, and missing rest days between the first and last date receive load 0.
 */
export const computeFitnessSeries = (
  dailyLoads: ReadonlyArray<DailyLoadInput>,
  initial?: InitialFitnessState,
): ReadonlyArray<DailyFitnessPoint> => {
  const aggregated = aggregateDailyLoads(dailyLoads);
  if (aggregated === null) {
    return [];
  }

  let fitness = sanitizeInitial(initial?.fitness);
  let fatigue = sanitizeInitial(initial?.fatigue);
  const series: Array<DailyFitnessPoint> = [];

  for (let day = aggregated.minDay; day <= aggregated.maxDay; day += 1) {
    const dayLoad = aggregated.byDay.get(day) ?? 0;
    fitness = nextAverage(fitness, dayLoad, FITNESS_DAYS);
    fatigue = nextAverage(fatigue, dayLoad, FATIGUE_DAYS);
    series.push({
      date: formatEpochDayToIsoDate(day),
      load: dayLoad,
      fitness,
      fatigue,
      form: fitness - fatigue,
    });
  }

  return series;
};

/** The fitness, fatigue, and form after `restDays` more days with no load. */
export const restFitness = (
  point: Pick<DailyFitnessPoint, "fitness" | "fatigue">,
  restDays: number,
): Pick<DailyFitnessPoint, "fitness" | "fatigue" | "form"> => {
  const days = Number.isFinite(restDays) && restDays > 0 ? Math.floor(restDays) : 0;
  const fitness = sanitizeInitial(point.fitness) * decayFactor(FITNESS_DAYS) ** days;
  const fatigue = sanitizeInitial(point.fatigue) * decayFactor(FATIGUE_DAYS) ** days;
  return { fitness, fatigue, form: fitness - fatigue };
};

/**
 * The series up to and with `today`. A stored series ends on the day of the
 * newest run, so each later day is a day with no load. A `today` that is not
 * after the newest point, or that is not a day, gives the series as it is.
 */
export const seriesThrough = (
  series: ReadonlyArray<DailyFitnessPoint>,
  today: string,
): ReadonlyArray<DailyFitnessPoint> => {
  const newest = series.at(-1);
  const from = newest === undefined ? null : parseIsoDateToEpochDay(newest.date);
  const to = parseIsoDateToEpochDay(today);
  if (newest === undefined || from === null || to === null || to <= from) {
    return series;
  }
  return [
    ...series,
    ...Array.from({ length: to - from }, (_, index) => ({
      date: formatEpochDayToIsoDate(from + index + 1),
      load: 0,
      ...restFitness(newest, index + 1),
    })),
  ];
};
