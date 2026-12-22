/** The time that a workout and its compiled run have in each zone. */
import type { PreparedStep } from "@leveret/contract/PreparedRun";
import type { Workout, WorkoutStep } from "@leveret/contract/Workout";

const powerZoneBucket = (midWatts: number, cpWatts: number): string => {
  const ratio = midWatts / cpWatts;
  if (ratio < 0.8) {
    return "z1-easy";
  }
  if (ratio < 0.95) {
    return "z2-steady";
  }
  if (ratio <= 1.05) {
    return "z3-threshold";
  }
  return "z4-above-cp";
};

/** The zone of a step of a workout, or the kind of a target without power. */
export const stepZoneBucketFromSource = (step: WorkoutStep, cpWatts: number): string => {
  switch (step.target.type) {
    case "percentCp": {
      const minW = Math.round((cpWatts * step.target.lowPct) / 100);
      const maxW = Math.round((cpWatts * step.target.highPct) / 100);
      return powerZoneBucket((minW + maxW) / 2, cpWatts);
    }
    case "watts":
      return powerZoneBucket((step.target.minWatts + step.target.maxWatts) / 2, cpWatts);
    case "paceSecPerKm":
      return "pace";
    case "heartRateBpm":
      return "heartRate";
    case "none":
      return "none";
  }
};

const stepZoneBucketFromCompiled = (step: PreparedStep, cpWatts: number): string => {
  switch (step.target.type) {
    case "power":
      return powerZoneBucket((step.target.minWatts + step.target.maxWatts) / 2, cpWatts);
    case "pace":
      return "pace";
    case "heartRate":
      return "heartRate";
    case "none":
      return "none";
  }
};

/** The time of the timed steps of a compiled run in each zone. */
export const sumCompiledByZone = (
  steps: ReadonlyArray<PreparedStep>,
  cpWatts: number,
): Map<string, number> => {
  const totals = new Map<string, number>();
  for (const step of steps) {
    if (step.end.type === "time") {
      const zone = stepZoneBucketFromCompiled(step, cpWatts);
      totals.set(zone, (totals.get(zone) ?? 0) + step.end.seconds);
    }
  }
  return totals;
};

/** The time of the timed steps of a workout in each zone, with its repeats. */
export const sumSourceByZone = ({ elements }: Workout, cpWatts: number): Map<string, number> => {
  const totals = new Map<string, number>();
  const add = (step: WorkoutStep, count: number): void => {
    if (step.end.type === "seconds") {
      const zone = stepZoneBucketFromSource(step, cpWatts);
      totals.set(zone, (totals.get(zone) ?? 0) + step.end.seconds * count);
    }
  };
  for (const element of elements) {
    if (element.type === "step") {
      add(element, 1);
    } else {
      for (const step of element.steps) {
        add(step, element.count);
      }
    }
  }
  return totals;
};
