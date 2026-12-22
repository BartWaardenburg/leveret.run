import { defineTemplate, measured, pctCp } from "./template.ts";

/** The length of the first and the last part of a long run, in metres. */
const EDGE_M = 2000;

/** A long run on distance. `km` is the length of the whole run. */
export const long = defineTemplate({
  id: "long",
  name: "Long",
  family: "long",
  purpose: "endurance",
  params: {
    km: { label: "Distance", unit: "km", min: 10, max: 36, step: 1, default: 18 },
  },
  build: ({ km }) => [
    measured("warm-up", "Warm-up", EDGE_M, pctCp(65, 75)),
    measured("work", "Long", km * 1000 - 2 * EDGE_M, pctCp(74, 82)),
    measured("cool-down", "Cool-down", EDGE_M, pctCp(60, 72)),
  ],
});
