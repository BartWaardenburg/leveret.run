import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { GeneratePlanResponse, TodaySuggestionDocument } from "../src/Generation.ts";
import { TrainingPlan, TrainingPlanDocument } from "../src/Plan.ts";
import { ScheduledRunListDocument } from "../src/ScheduledRuns.ts";

const Vector = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Struct({ response: Schema.Unknown })),
);

const RESPONSES = [
  ["suggestForNewRunner", TodaySuggestionDocument],
  ["suggestForToday", TodaySuggestionDocument],
  ["savePlan", TrainingPlanDocument],
  ["readPlan", TrainingPlanDocument],
  ["previewPlan", GeneratePlanResponse],
  ["previewNextPlan", GeneratePlanResponse],
  ["listScheduledRuns", ScheduledRunListDocument],
] as const;

describe("the generation documents", () => {
  it.effect("decode the shared vector and encode back to the same JSON", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const text = yield* fs.readFileString(
        path.join(import.meta.dirname, "..", "vectors", "generation-api.json"),
      );
      const vector = yield* Schema.decodeEffect(Vector)(text);
      for (const [name, schema] of RESPONSES) {
        const json = vector[name]?.response;
        const decoded = yield* Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(
          json,
        );
        expect(yield* Schema.encodeUnknownEffect(schema)(decoded), name).toEqual(json);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("read a plan without a revision and without a generation", () =>
    Effect.gen(function* () {
      const plan = { goalRace: null, blockWeeks: [], adaptations: [], updatedAt: 1, changeSeq: 1 };
      expect(yield* Schema.decodeEffect(TrainingPlan)(plan)).toEqual(plan);
    }),
  );
});
