import { COOL_DOWN, defineTemplate, NO_TARGET, pctCp, timed, WARM_UP } from "./template.ts";

/** Half the width of the work target, in percent of critical power. */
const BAND_PCT = 3;

/** Short repeats above critical power. */
export const repsVo2 = defineTemplate({
  id: "reps-vo2",
  name: "VO2 reps",
  family: "reps",
  purpose: "vo2",
  params: {
    count: { label: "Reps", unit: "count", min: 3, max: 10, step: 1, default: 5 },
    workSeconds: { label: "Work", unit: "s", min: 60, max: 300, step: 30, default: 180 },
    restSeconds: { label: "Rest", unit: "s", min: 60, max: 240, step: 30, default: 120 },
    intensityPct: { label: "Intensity", unit: "pctCp", min: 104, max: 120, step: 1, default: 108 },
  },
  build: ({ count, workSeconds, restSeconds, intensityPct }) => [
    WARM_UP,
    {
      type: "repeat",
      count,
      steps: [
        timed("work", "Rep", workSeconds, pctCp(intensityPct - BAND_PCT, intensityPct + BAND_PCT)),
        timed("recovery", "Rest", restSeconds, NO_TARGET),
      ],
    },
    COOL_DOWN,
  ],
});
