import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import runSignatureVectors from "../vectors/run-signature.json" with { type: "json" };
import timeSeriesVectors from "../vectors/time-series.json" with { type: "json" };
import workoutStripVectors from "../vectors/workout-strip.json" with { type: "json" };
import { badNumbers } from "./finite.ts";
import { vectorFiles } from "./vectorCases.ts";

const written: Readonly<Record<string, unknown>> = {
  "run-signature.json": runSignatureVectors,
  "workout-strip.json": workoutStripVectors,
  "time-series.json": timeSeriesVectors,
};

describe("the shared geometry vectors", () => {
  for (const { file, cases } of vectorFiles()) {
    it(`${file} matches the geometry; run pnpm ui:vectors:write after a deliberate change`, () => {
      expect(written[file]).toStrictEqual({ version: 1, cases: [...cases] });
    });

    it(`${file} holds no NaN, infinity or -0`, () => {
      expect(Arr.flatMap(cases, (item) => badNumbers(item.output, item.name))).toStrictEqual([]);
    });
  }
});
