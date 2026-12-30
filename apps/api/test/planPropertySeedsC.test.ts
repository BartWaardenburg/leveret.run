import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { problemsOf } from "./support/planProperties.ts";

describe("the plan of any runner (seeds 1100 to 1501 and 5302)", () => {
  // Seed 5302 has a week after a break in which not each run day gets a run.
  it.each([...Arr.flatMap(Arr.range(11, 15), (group) => [group * 100, group * 100 + 1]), 5302])(
    "keeps each rule: seed %i",
    (seed) => {
      expect(problemsOf(seed)).toEqual([]);
    },
  );
});
