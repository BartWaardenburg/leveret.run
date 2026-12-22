/**
 * The fixed threshold workout of the shared step vectors and of the web
 * builder. The catalogue is in `catalogue/`: the default of its
 * `reps-threshold` template has the same steps.
 */
import { WORKOUT_VERSION, type Workout } from "@leveret/contract/Workout";

/**
 * A threshold interval workout:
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
