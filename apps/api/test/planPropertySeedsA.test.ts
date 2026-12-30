import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { problemsOf } from "./support/planProperties.ts";

describe("the plan of any runner (seeds 100 to 501)", () => {
  it.each(Arr.flatMap(Arr.range(1, 5), (group) => [group * 100, group * 100 + 1]))(
    "keeps each rule: seed %i",
    (seed) => {
      expect(problemsOf(seed)).toEqual([]);
    },
  );
});
