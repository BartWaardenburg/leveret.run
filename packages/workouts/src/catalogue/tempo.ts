import { COOL_DOWN, defineTemplate, pctCp, timed, WARM_UP } from "./template.ts";

/** One continuous tempo block. */
export const tempo = defineTemplate({
  id: "tempo",
  name: "Tempo",
  family: "steady_hard",
  purpose: "tempo",
  params: {
    minutes: { label: "Work", unit: "min", min: 10, max: 60, step: 5, default: 20 },
  },
  build: ({ minutes }) => [WARM_UP, timed("work", "Tempo", minutes * 60, pctCp(88, 92)), COOL_DOWN],
});
