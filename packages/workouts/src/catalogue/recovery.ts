import { defineTemplate, pctCp, timed } from "./template.ts";

/** A short run at a low intensity. */
export const recovery = defineTemplate({
  id: "recovery",
  name: "Recovery",
  family: "easy",
  purpose: "recovery",
  params: {
    minutes: { label: "Time", unit: "min", min: 15, max: 60, step: 5, default: 30 },
  },
  build: ({ minutes }) => [timed("work", "Recovery", minutes * 60, pctCp(60, 70))],
});
