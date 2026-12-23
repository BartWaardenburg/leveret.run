/** The power source of a run from the request of each endpoint to the stored run. */
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import { fitFile } from "./support/activities.ts";
import { openPlanApiWith } from "./support/plan.ts";
import { recordingUpload } from "./support/runs.ts";

const FULL = "full-token";
const WATCH = "watch-token";
const STARTED_AT = Date.parse("2026-12-21T07:00:00Z");

const openApi = Effect.map(openPlanApiWith({}), ({ call, sql }) => ({
  call,
  sources: Effect.map(sql.exec("SELECT power_source FROM runs"), (rows) =>
    Arr.map(rows, (row) => row["power_source"]),
  ),
}));

describe("the stored power source", () => {
  for (const source of ["pod", "watch"] as const) {
    it.effect(`is ${source} for a watch recording with that header`, () =>
      Effect.gen(function* () {
        const { call, sources } = yield* openApi;
        const body = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT, 250, [], source);
        expect((yield* call(WATCH, "PUT", "/runs/run-1/recording", body)).status).toBe(200);
        expect(yield* sources).toEqual([source]);
      }),
    );
  }

  for (const [name, isFromPod, strydCpWatts, expected] of [
    ["a FIT file with a power meter", true, undefined, "pod"],
    ["a FIT file with native power", false, undefined, "unknown"],
    ["native power with a Stryd critical power", false, 270, "unknown"],
    ["a power meter with a Stryd critical power", true, 270, "pod"],
  ] as const) {
    it.effect(`is ${expected} for ${name}`, () =>
      Effect.gen(function* () {
        const { call, sources } = yield* openApi;
        const fitBase64 = Base64.encode(fitFile(STARTED_AT, isFromPod));
        const body = { filename: "run.fit", fitBase64, strydCpWatts };
        expect((yield* call(FULL, "POST", "/imports/fit", body)).status).toBe(200);
        expect(yield* sources).toEqual([expected]);
      }),
    );
  }
});
