import { defineTemplate, pctCp, timed } from "./template.ts";

/** An easy run of one step. */
export const easy = defineTemplate({
  id: "easy",
  name: "Easy",
  family: "easy",
  purpose: "endurance",
  params: {
    minutes: { label: "Time", unit: "min", min: 20, max: 120, step: 5, default: 45 },
  },
  build: ({ minutes }) => [timed("work", "Easy", minutes * 60, pctCp(68, 78))],
});
