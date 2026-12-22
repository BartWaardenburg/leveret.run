import { describe, expect, it } from "@effect/vitest";
import { Workout } from "@leveret/contract/Workout";
import { EntityId } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { instantiate, TEMPLATES } from "../src/catalogue/index.ts";
import { THRESHOLD_5X4M_WORKOUT } from "../src/Catalogue.ts";
import { compileWorkout } from "../src/Compiler.ts";
import { structureName } from "../src/Name.ts";

const compiles = (workout: Workout) =>
  Effect.gen(function* () {
    yield* Schema.decodeEffect(Workout)(workout);
    expect(Schema.is(EntityId)(workout.id), workout.id).toBe(true);
    return yield* compileWorkout(workout, {
      cpWatts: 250,
      runId: "run",
      scheduledAt: "2026-12-22",
    });
  });

const errorCode = (templateId: string, values: Readonly<Record<string, number>>) =>
  Effect.map(Effect.flip(instantiate(templateId, values)), (error) => error.code);

describe("the workout catalogue", () => {
  it.effect("compiles each template at its defaults and at each limit", () =>
    Effect.gen(function* () {
      for (const template of TEMPLATES) {
        const run = yield* compiles(yield* instantiate(template.id, {}));
        expect(run.steps.length).toBeGreaterThan(0);
        for (const param of template.params) {
          for (const value of [param.min, param.max]) {
            const workout = yield* instantiate(template.id, { [param.key]: value });
            yield* compiles(workout);
            expect(workout.name).toBe(structureName(workout));
          }
        }
      }
    }),
  );

  it("has a unique identifier for each template and valid parameter ranges", () => {
    const ids = Arr.map(TEMPLATES, (template) => template.id);
    expect(Arr.dedupe(ids)).toEqual(ids);
    for (const param of Arr.flatMap(TEMPLATES, (template) => template.params)) {
      expect((param.max - param.min) % param.step, param.key).toBe(0);
      expect((param.default - param.min) % param.step, param.key).toBe(0);
    }
  });

  it.effect("gives the fixed threshold workout as the default of reps-threshold", () =>
    Effect.gen(function* () {
      const workout = yield* instantiate("reps-threshold", {});
      expect({ ...workout, id: THRESHOLD_5X4M_WORKOUT.id }).toEqual(THRESHOLD_5X4M_WORKOUT);
      expect(structureName(THRESHOLD_5X4M_WORKOUT)).toBe(THRESHOLD_5X4M_WORKOUT.name);
    }),
  );

  it.effect("names the instance by its values that differ from the defaults, in key order", () =>
    Effect.gen(function* () {
      const six = yield* instantiate("reps-threshold", { workMinutes: 4, count: 6 });
      expect(six.id).toBe("reps-threshold~count=6");
      expect(six.name).toBe("6 x 4 min threshold");
      const two = yield* instantiate("reps-threshold", { workMinutes: 5, count: 6 });
      expect(two.id).toBe("reps-threshold~count=6,workMinutes=5");
      expect((yield* instantiate("long", {})).name).toBe("18 km long");
    }),
  );

  it.effect("refuses an unknown template, an unknown parameter and a wrong value", () =>
    Effect.gen(function* () {
      expect(yield* errorCode("missing", {})).toBe("unknown-template");
      expect(yield* errorCode("easy", { km: 5 })).toBe("unknown-param");
      expect(yield* errorCode("easy", { constructor: 5 })).toBe("unknown-param");
      expect(yield* errorCode("easy", { minutes: 125 })).toBe("out-of-range");
      expect(yield* errorCode("easy", { minutes: Number.NaN })).toBe("out-of-range");
      expect(yield* errorCode("easy", { minutes: 47 })).toBe("off-step");
    }),
  );
});
