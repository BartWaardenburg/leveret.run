/**
 * The effort scales of the runs list: the 4-pip load meter and the heart
 * rate micro-bar. Each scale maps a number onto a level and a tone, so the
 * list and its tests read the same thresholds.
 */
import { clamp, finiteOrNull } from "./number.ts";

/** The level of the load meter: 0 for a run without a load, else 1 to 4 pips. */
export type EffortLevel = 0 | 1 | 2 | 3 | 4;

/**
 * The lowest load of pip 2, 3 and 4. One hour at critical power is a load
 * of 100, so 4 pips mark a run as hard as one hour at CP.
 */
export const LOAD_PIP_FLOORS: {
  readonly two: number;
  readonly three: number;
  readonly four: number;
} = { two: 45, three: 60, four: 100 };

/** The tone of a mark of the effort scales: olive, ochre or deep heather. */
export type EffortTone = "olive" | "ochre" | "deepHeather";

/** The number of pips of a run load. A missing or negative load has no pip. */
export const effortLevel = (load: number | null | undefined): EffortLevel => {
  const value = finiteOrNull(load);
  if (value === null || value < 0) {
    return 0;
  }
  if (value >= LOAD_PIP_FLOORS.four) {
    return 4;
  }
  if (value >= LOAD_PIP_FLOORS.three) {
    return 3;
  }
  return value >= LOAD_PIP_FLOORS.two ? 2 : 1;
};

/** The tone of the filled pips: olive for 1 and 2, ochre for 3, deep heather for 4. */
export const effortTone = (level: EffortLevel): EffortTone => {
  if (level >= 4) {
    return "deepHeather";
  }
  return level === 3 ? "ochre" : "olive";
};

/** The level of an average heart rate against the highest heart rate of the runner. */
export type HeartRateLevel = "moderate" | "steady" | "hard";

/** The lowest share of the highest heart rate of the steady and the hard level. */
export const HEART_RATE_FLOORS: { readonly steady: number; readonly hard: number } = {
  steady: 0.78,
  hard: 0.85,
};

/** The share of the highest heart rate at the left end of the micro-bar. */
const BAR_FLOOR_SHARE = 0.6;

/** The shortest fill of a micro-bar with a value, as a share of its width. */
const BAR_MIN_FILL = 0.1;

/** The tone of each heart rate level. */
const HEART_RATE_TONES: Readonly<Record<HeartRateLevel, EffortTone>> = {
  moderate: "olive",
  steady: "ochre",
  hard: "deepHeather",
};

/**
 * The heart rate micro-bar of a run: the level, its tone, and the fill of
 * the bar from 0 to 1. The bar spans 60 % to 100 % of the highest heart
 * rate. `null` when the average or the highest heart rate is missing.
 */
export const heartRateBar = (
  averageBpm: number | null | undefined,
  highestBpm: number | null | undefined,
): {
  readonly level: HeartRateLevel;
  readonly tone: EffortTone;
  readonly fill: number;
} | null => {
  const average = finiteOrNull(averageBpm);
  const highest = finiteOrNull(highestBpm);
  if (average === null || highest === null || average <= 0 || highest <= 0) {
    return null;
  }
  const share = average / highest;
  const level: HeartRateLevel =
    share >= HEART_RATE_FLOORS.hard
      ? "hard"
      : share >= HEART_RATE_FLOORS.steady
        ? "steady"
        : "moderate";
  const fill = clamp((share - BAR_FLOOR_SHARE) / (1 - BAR_FLOOR_SHARE), BAR_MIN_FILL, 1);
  return { level, tone: HEART_RATE_TONES[level], fill: Math.round(fill * 100) / 100 };
};
