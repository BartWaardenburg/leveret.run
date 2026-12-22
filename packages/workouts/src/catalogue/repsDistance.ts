import {
  COOL_DOWN,
  defineTemplate,
  measured,
  NO_TARGET,
  pctCp,
  timed,
  WARM_UP,
} from "./template.ts";

/**
 * Repeats on distance above critical power. `validateWorkout` needs the speed
 * of the runner for them, because its W' check needs the duration of a step.
 */
export const repsDistance = defineTemplate({
  id: "reps-distance",
  name: "Distance reps",
  family: "reps",
  purpose: "vo2",
  params: {
    count: { label: "Reps", unit: "count", min: 3, max: 12, step: 1, default: 6 },
    meters: { label: "Work", unit: "m", min: 200, max: 2000, step: 100, default: 800 },
    restSeconds: { label: "Rest", unit: "s", min: 30, max: 240, step: 30, default: 90 },
  },
  build: ({ count, meters, restSeconds }) => [
    WARM_UP,
    {
      type: "repeat",
      count,
      steps: [
        measured("work", "Rep", meters, pctCp(108, 115)),
        timed("recovery", "Rest", restSeconds, NO_TARGET),
      ],
    },
    COOL_DOWN,
  ],
});
