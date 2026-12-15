/**
 * Fitness and fatigue are exponential averages of the daily load
 * (docs/architecture/decisions/0010-models.md).
 */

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

/**
 * Compute daily fitness (42-day), fatigue (7-day), and form (fitness minus fatigue)
 * across an ordered sequence of daily loads.
 */
export const computeFitnessSeries = (
  dailyLoads: ReadonlyArray<DailyLoadInput>,
  initial?: InitialFitnessState,
): ReadonlyArray<DailyFitnessPoint> => {
  let fitness =
    initial?.fitness !== undefined && Number.isFinite(initial.fitness) ? initial.fitness : 0;
  let fatigue =
    initial?.fatigue !== undefined && Number.isFinite(initial.fatigue) ? initial.fatigue : 0;

  const series: Array<DailyFitnessPoint> = [];

  for (let i = 0; i < dailyLoads.length; i += 1) {
    const entry = dailyLoads[i];
    if (entry === undefined) {
      continue;
    }
    const safeLoad = Number.isFinite(entry.load) && entry.load >= 0 ? entry.load : 0;
    fitness = nextAverage(fitness, safeLoad, FITNESS_DAYS);
    fatigue = nextAverage(fatigue, safeLoad, FATIGUE_DAYS);
    const form = fitness - fatigue;
    series.push({
      date: entry.date,
      load: safeLoad,
      fitness,
      fatigue,
      form,
    });
  }

  return series;
};
