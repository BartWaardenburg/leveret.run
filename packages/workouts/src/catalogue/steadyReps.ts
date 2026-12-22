import { COOL_DOWN, defineTemplate, pctCp, timed, WARM_UP } from "./template.ts";

/** Long repeats just below critical power. */
export const steadyReps = defineTemplate({
  id: "steady-reps",
  name: "Steady reps",
  family: "steady_hard",
  purpose: "tempo",
  params: {
    count: { label: "Reps", unit: "count", min: 2, max: 6, step: 1, default: 3 },
    workMinutes: { label: "Work", unit: "min", min: 5, max: 20, step: 1, default: 10 },
    restMinutes: { label: "Rest", unit: "min", min: 1, max: 5, step: 1, default: 3 },
  },
  build: ({ count, workMinutes, restMinutes }) => [
    WARM_UP,
    {
      type: "repeat",
      count,
      steps: [
        timed("work", "Steady", workMinutes * 60, pctCp(95, 100)),
        timed("recovery", "Recovery", restMinutes * 60, pctCp(60, 70)),
      ],
    },
    COOL_DOWN,
  ],
});
