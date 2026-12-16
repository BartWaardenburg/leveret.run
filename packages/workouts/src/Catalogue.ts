/**
 * Built-in starter workout catalogue (ADR 0011).
 */
import { WORKOUT_VERSION, type Workout } from "@leveret/contract/Workout";

/**
 * Starter interval workout for Slice 2:
 * 10 min warm-up + 5 x (4 min work at 98-102% CP, 2 min recovery at 65-75% CP) + 10 min cool-down.
 */
export const THRESHOLD_5X4M_WORKOUT: Workout = {
  version: WORKOUT_VERSION,
  id: "threshold-5x4m",
  name: "5 x 4 min threshold",
  family: "reps",
  elements: [
    {
      type: "step",
      kind: "warm-up",
      name: "Warm-up",
      end: { type: "seconds", seconds: 600 },
      target: { type: "percentCp", lowPct: 70, highPct: 80 },
    },
    {
      type: "repeat",
      count: 5,
      steps: [
        {
          type: "step",
          kind: "work",
          name: "Threshold",
          end: { type: "seconds", seconds: 240 },
          target: { type: "percentCp", lowPct: 98, highPct: 102 },
        },
        {
          type: "step",
          kind: "recovery",
          name: "Recovery",
          end: { type: "seconds", seconds: 120 },
          target: { type: "percentCp", lowPct: 65, highPct: 75 },
        },
      ],
    },
    {
      type: "step",
      kind: "cool-down",
      name: "Cool-down",
      end: { type: "seconds", seconds: 600 },
      target: { type: "percentCp", lowPct: 65, highPct: 75 },
    },
  ],
};

/** Ordered list of starter workouts shipped in the repository. */
export const STARTER_WORKOUTS: ReadonlyArray<Workout> = [THRESHOLD_5X4M_WORKOUT];

/** Looks up a starter workout by its identifier. */
export const findStarterWorkout = (id: string): Workout | undefined => {
  for (let i = 0; i < STARTER_WORKOUTS.length; i += 1) {
    const workout = STARTER_WORKOUTS[i];
    if (workout !== undefined && workout.id === id) {
      return workout;
    }
  }
  return undefined;
};
