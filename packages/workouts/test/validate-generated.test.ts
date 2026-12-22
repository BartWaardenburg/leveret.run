import { describe, expect, it } from "@effect/vitest";
import type { Workout } from "@leveret/contract/Workout";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import { instantiate, TEMPLATES } from "../src/catalogue/index.ts";
import { compileWorkoutWithSummary } from "../src/Compiler.ts";
import { type GeneratedContext, validateGenerated } from "../src/generate/Validate.ts";
import { plannedTotals } from "../src/Totals.ts";
import { diceOf } from "./support/generation.ts";
import { sumCompiledByZone, sumSourceByZone } from "./support/zones.ts";

const context: GeneratedContext = {
  cpWatts: 270,
  wPrimeJoules: 15_000,
  speedMps: 3,
  maxLoad: 200,
};

const codeOf = (workout: unknown, changes: Partial<GeneratedContext> = {}) =>
  validateGenerated(workout, { ...context, ...changes }).pipe(
    Effect.flip,
    Effect.map((error) => error.code),
  );

const workOf = (seconds: number, pct: number): Workout => ({
  version: 1,
  id: "made",
  name: "Made",
  family: "reps",
  elements: [
    {
      type: "step",
      kind: "work",
      name: "Work",
      end: { type: "seconds", seconds },
      target: { type: "percentCp", lowPct: pct, highPct: pct },
    },
  ],
});

describe("the checks of a generated workout", () => {
  it.effect("pass each default of the catalogue below critical power", () =>
    Effect.gen(function* () {
      for (const id of ["easy", "recovery", "long", "tempo", "steady-reps", "reps-threshold"]) {
        yield* validateGenerated(yield* instantiate(id, {}), context);
      }
    }),
  );

  it.effect("V1: refuse a document that is not a workout, and one above the limits", () =>
    Effect.gen(function* () {
      expect(yield* codeOf({ version: 1, id: "x" })).toBe("schema");
      expect(yield* codeOf({ ...workOf(600, 70), elements: [] })).toBe("schema");
    }),
  );

  it.effect("V2: refuse a workout that empties W'", () =>
    Effect.gen(function* () {
      expect(yield* codeOf(workOf(1200, 120))).toBe("w-prime");
    }),
  );

  it.effect("V2: give a distance step above critical power a time from the speed", () =>
    Effect.gen(function* () {
      const reps = yield* instantiate("reps-distance", { meters: 400 });
      yield* validateGenerated(reps, { ...context, wPrimeJoules: 25_000 });
      expect(yield* codeOf(reps, { speedMps: null, wPrimeJoules: 25_000 })).toBe("w-prime");
      expect(yield* codeOf(reps, { wPrimeJoules: 1000 })).toBe("w-prime");
    }),
  );

  it.effect("V3: refuse a load that the week has no room for", () =>
    Effect.gen(function* () {
      expect(yield* codeOf(workOf(3600, 100), { maxLoad: 99 })).toBe("load");
      yield* validateGenerated(workOf(3600, 100), { ...context, maxLoad: 100 });
    }),
  );

  it.effect("V4: refuse a distance outside 10 % of the route", () =>
    Effect.gen(function* () {
      const tenKm = yield* instantiate("long", { km: 10 });
      yield* validateGenerated(tenKm, { ...context, routeDistanceM: 11_000 });
      expect(yield* codeOf(tenKm, { routeDistanceM: 11_200 })).toBe("route");
      expect(yield* codeOf(tenKm, { routeDistanceM: 9000 })).toBe("route");
    }),
  );

  it.effect(
    "the compile step keeps the time in each zone and in total for random values of each template",
    () =>
      Effect.gen(function* () {
        for (let seed = 0; seed < 300; seed += 1) {
          const dice = diceOf(seed);
          const template = TEMPLATES[seed % TEMPLATES.length];
          const values = Rec.fromEntries(
            Arr.map(
              template?.params ?? [],
              (param) =>
                [
                  param.key,
                  param.min +
                    param.step * dice.int(0, Math.round((param.max - param.min) / param.step)),
                ] as const,
            ),
          );
          const workout = yield* instantiate(template?.id ?? "", values);
          const { seconds } = plannedTotals(workout, 270, null);
          const compiled = yield* compileWorkoutWithSummary(workout, {
            cpWatts: 270,
            runId: "test",
            scheduledAt: "2026-12-21",
          });
          expect(sumCompiledByZone(compiled.run.steps, 270), `${template?.id} ${seed}`).toEqual(
            sumSourceByZone(workout, 270),
          );
          if (seconds !== undefined) {
            expect(compiled.totalPlannedSeconds, `${template?.id} ${seed}`).toBe(seconds);
          }
        }
      }),
  );
});
