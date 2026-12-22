/**
 * When a runner can do a hard run, and how much load it can have. The plan
 * and the workout for today use the same rules. Each number is a choice of
 * Leveret (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 */

/** The fitness below which a runner gets easy and long runs only. */
const MIN_FITNESS_FOR_HARD = 20;

/** The runs in 28 days below which a runner first gets weeks without a hard run. */
const MIN_RECENT_RUNS = 6;

/** The number of those weeks. */
const EASY_WEEKS_AFTER_BREAK = 3;

/** The load of one hard run as a multiple of fitness, and its lowest limit. */
const HARD_LOAD_PER_FITNESS = 1.5;
const MIN_HARD_LOAD_LIMIT = 40;

/** What decides if a runner can do a hard run. */
export interface HardRunBase {
  readonly fitness: number;
  /** The number of runs in the last 28 days. */
  readonly recentRuns: number;
  /** The planned weeks between this week and the week of the run. */
  readonly weeksOfPlan: number;
}

/** Tells if a runner has the base for a hard run. */
export const hasBaseForHardRuns = ({ fitness, recentRuns, weeksOfPlan }: HardRunBase): boolean =>
  fitness >= MIN_FITNESS_FOR_HARD &&
  (recentRuns >= MIN_RECENT_RUNS || weeksOfPlan >= EASY_WEEKS_AFTER_BREAK);

/** The largest load of one hard run at a fitness. */
export const hardLoadLimit = (fitness: number): number =>
  Math.max(MIN_HARD_LOAD_LIMIT, fitness * HARD_LOAD_PER_FITNESS);
