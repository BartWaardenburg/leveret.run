/**
 * The power of a step in the models of a workout. The load and the W' balance
 * read it here, so both count a step without a power target in the same way.
 */
import type { WorkoutStep } from "@leveret/contract/Workout";

/** The intensity of a step without a power target, as a share of critical power. */
export const UNTARGETED_INTENSITY = 0.7;

/** The power of a step in watts: the middle of its power target, or `UNTARGETED_INTENSITY`. */
export const stepWatts = ({ target }: WorkoutStep, cpWatts: number): number => {
  switch (target.type) {
    case "percentCp":
      return (cpWatts * (target.lowPct + target.highPct)) / 200;
    case "watts":
      return (target.minWatts + target.maxWatts) / 2;
    case "paceSecPerKm":
    case "heartRateBpm":
    case "none":
      return cpWatts * UNTARGETED_INTENSITY;
  }
};
