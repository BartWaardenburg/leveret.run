/**
 * Fitness and fatigue are exponential averages of the daily load
 * (docs/architecture/decisions/0010-models.md).
 */

/** The time constant of fitness, in days. */
export const FITNESS_DAYS = 42;

/** The time constant of fatigue, in days. */
export const FATIGUE_DAYS = 7;

/** The part of yesterday's average that stays after one day, for a time constant in days. */
export const decayFactor = (days: number): number => Math.exp(-1 / days);

/** The average after one day with the load of that day. */
export const nextAverage = (previous: number, load: number, days: number): number => {
  const factor = decayFactor(days);
  return previous * factor + load * (1 - factor);
};
