import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { PreparedRuns } from "../src/PreparedRun.ts";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodePreparedRuns = Schema.decodeUnknownEffect(PreparedRuns);
const encodePreparedRuns = Schema.encodeUnknownEffect(PreparedRuns);
const decodePreparedRunsExit = Schema.decodeUnknownExit(PreparedRuns);

/** The JSON value of the shared vector that `swift/LeveretAPI` also decodes. */
const readVector = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(
    path.join(import.meta.dirname, "..", "vectors", "prepared-runs.json"),
  );
  return yield* decodeJson(text);
});

describe("the prepared runs vector", () => {
  it.effect("decodes with the schema and encodes back to the same JSON", () =>
    Effect.gen(function* () {
      const json = yield* readVector;
      const decoded = yield* decodePreparedRuns(json);
      expect(Arr.map(decoded.runs[0]?.steps ?? [], (step) => step.end.type)).toEqual([
        "time",
        "distance",
        "time",
        "distance",
        "time",
        "distance",
        "button",
      ]);
      expect(yield* encodePreparedRuns(decoded)).toEqual(json);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("the prepared run schema", () => {
  const run = {
    version: 1,
    id: "run",
    name: "Easy",
    date: "2026-12-16",
    steps: [
      {
        name: "Run",
        kind: "work",
        end: { type: "time", seconds: 1800 },
        target: { type: "none" },
      },
    ],
  };

  it("accepts a valid document", () => {
    expect(decodePreparedRunsExit({ version: 1, runs: [run] })._tag).toBe("Success");
  });

  it("rejects an unknown version", () => {
    expect(decodePreparedRunsExit({ version: 2, runs: [run] })._tag).toBe("Failure");
  });

  it("rejects a step that ends after zero seconds", () => {
    const step = { ...run.steps[0], end: { type: "time", seconds: 0 } };
    expect(decodePreparedRunsExit({ version: 1, runs: [{ ...run, steps: [step] }] })._tag).toBe(
      "Failure",
    );
  });

  it("rejects a date that is not a calendar date", () => {
    expect(
      decodePreparedRunsExit({ version: 1, runs: [{ ...run, date: "16 December" }] })._tag,
    ).toBe("Failure");
  });
});
