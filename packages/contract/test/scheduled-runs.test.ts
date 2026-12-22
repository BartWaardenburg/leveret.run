import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ScheduledRunListDocument } from "../src/ScheduledRuns.ts";

describe("the scheduled run list", () => {
  it.effect("decodes the shared vector and encodes back to the same JSON", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const text = yield* fs.readFileString(
        path.join(import.meta.dirname, "..", "vectors", "scheduled-runs.json"),
      );
      const json = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text);
      const decoded = yield* Schema.decodeUnknownEffect(ScheduledRunListDocument, {
        onExcessProperty: "error",
      })(json);
      expect(Arr.map(decoded.runs, (run) => run.status)).toEqual(["done", "planned", "skipped"]);
      expect(yield* Schema.encodeUnknownEffect(ScheduledRunListDocument)(decoded)).toEqual(json);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
