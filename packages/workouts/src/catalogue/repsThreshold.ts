import { COOL_DOWN, defineTemplate, pctCp, timed } from "./template.ts";

/** Half the width of the work target, in percent of critical power. */
const BAND_PCT = 2;

/** Repeats at critical power. The defaults give the steps of `THRESHOLD_5X4M_WORKOUT`. */
export const repsThreshold = defineTemplate({
  id: "reps-threshold",
  name: "Threshold reps",
  family: "reps",
  purpose: "threshold",
  params: {
    count: { label: "Reps", unit: "count", min: 2, max: 12, step: 1, default: 5 },
    workMinutes: { label: "Work", unit: "min", min: 2, max: 12, step: 1, default: 4 },
    restMinutes: { label: "Rest", unit: "min", min: 1, max: 5, step: 1, default: 2 },
    intensityPct: { label: "Intensity", unit: "pctCp", min: 95, max: 104, step: 1, default: 100 },
  },
  build: ({ count, workMinutes, restMinutes, intensityPct }) => [
    timed("warm-up", "Warm-up", 600, pctCp(70, 80)),
    {
      type: "repeat",
      count,
      steps: [
        timed(
          "work",
          "Threshold",
          workMinutes * 60,
          pctCp(intensityPct - BAND_PCT, intensityPct + BAND_PCT),
        ),
        timed("recovery", "Recovery", restMinutes * 60, pctCp(65, 75)),
      ],
    },
    COOL_DOWN,
  ],
});
