import { COOL_DOWN, defineTemplate, NO_TARGET, pctCp, timed, WARM_UP } from "./template.ts";

/** The critical power test: 3 and 12 minutes all out with a long recovery between them. */
export const cpTest = defineTemplate({
  id: "cp-test",
  name: "CP test",
  family: "test",
  purpose: "test",
  params: {},
  build: () => [
    WARM_UP,
    timed("work", "3 min all out", 180, NO_TARGET),
    timed("recovery", "Recovery", 1800, pctCp(55, 65)),
    timed("work", "12 min all out", 720, NO_TARGET),
    COOL_DOWN,
  ],
});
