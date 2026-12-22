import { AccountExportDocument } from "@leveret/contract/Account";
import { PredictionDocument } from "@leveret/contract/Prediction";
import {
  FitnessReportDocument,
  RunDetailDocument,
  UpdateRunResponse,
} from "@leveret/contract/Runs";
import { encodeSampleColumns } from "@leveret/ingest/ColumnCodec";
import type { PredictionModel } from "@leveret/models/Prediction";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import vector from "../../../packages/contract/vectors/prediction.json" with { type: "json" };
import { clockAt, openPlanApiWith } from "./support/plan.ts";
import { MADE_MODEL, recordAll, seasonDay, seasonRace, seasonRun } from "./support/prediction.ts";

const NOW = Date.parse(`${seasonDay(30)}T12:00:00Z`);

const GOAL = {
  name: "Goal",
  date: "2026-10-18",
  distanceKm: 21.0975,
  targetMinSec: 6300,
  targetMaxSec: 6700,
};

const planOf = (goalRace: typeof GOAL | null) => ({ goalRace, blockWeeks: [], adaptations: [] });

const openApi = (model?: PredictionModel, objects?: Map<string, Uint8Array>) =>
  openPlanApiWith({
    middleware: Effect.provideService(Clock.Clock, clockAt(NOW)),
    ...(model === undefined ? {} : { model }),
    ...(objects === undefined ? {} : { objects }),
  });

const strict = <S extends Schema.Top>(schema: S, body: unknown) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(body);

const season = Arr.makeBy(8, (index) => seasonRun(index * 3));

const encode = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

describe("GET /prediction", () => {
  it.effect("answers with the documents of the shared vector", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openApi();
      const read = Effect.gen(function* () {
        const reply = yield* call("full-token", "GET", "/prediction");
        expect(reply.status).toBe(200);
        yield* strict(PredictionDocument, reply.body);
        return reply.body;
      });
      const runs = Arr.map(season, (run) => ({ ...run, bestEfforts: [] }));

      const noCp = yield* read;
      yield* recordAll(sql, Arr.take(runs, 2));
      const tooFewRuns = yield* read;
      yield* recordAll(sql, Arr.drop(runs, 2));
      const withoutGoal = yield* read;

      yield* recordAll(sql, [seasonRun(22), seasonRace(25, 3100)]);
      yield* call("full-token", "PATCH", "/runs/run-25", { isRace: true });
      yield* call("full-token", "PUT", "/plan", planOf(GOAL));
      yield* call("full-token", "PATCH", "/settings", { cpMode: "manual", manualCpWatts: 290 });
      const withGoal = yield* read;

      const documents = { noCp, tooFewRuns, withoutGoal, withGoal };
      expect(yield* encode(documents)).not.toContain("null");
      expect(documents).toEqual(vector);
    }).pipe(Effect.scoped),
  );

  it.effect("belongs to the runner and needs a full session", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openApi(MADE_MODEL);
      yield* recordAll(sql, season);
      const status = (token: string) =>
        Effect.map(call(token, "GET", "/prediction"), (reply) => reply.status);
      expect(yield* status("watch-token")).toBe(403);
      expect(yield* status("no-token")).toBe(401);
      const other = yield* call("other-token", "GET", "/prediction");
      expect(other.body).toMatchObject({ refusal: "no-cp", standard: [], history: [] });
    }).pipe(Effect.scoped),
  );
});

describe("the race mark and the effect of a run", () => {
  it.effect("shows both in the run, and the mark in the back-test", () =>
    Effect.gen(function* () {
      const objects = new Map<string, Uint8Array>();
      const { call, sql } = yield* openApi(MADE_MODEL, objects);
      const runs = [...season, seasonRace(22, 3100)];
      yield* recordAll(sql, runs);
      const { bytes } = yield* encodeSampleColumns({
        elapsedSec: [0, 1],
        powerW: [240, 240],
        heartRateBpm: [150, 150],
        speedMps: [3, 3],
        cadenceSpm: [176, 176],
        altitudeM: [10, 10],
        distanceM: [0, 3],
        lat: [null, null],
        lon: [null, null],
      });
      for (const run of runs) {
        objects.set(run.sampleObjectKey, bytes);
      }
      const detail = (runId: string) =>
        Effect.flatMap(call("full-token", "GET", `/runs/${runId}`), (reply) =>
          strict(RunDetailDocument, reply.body),
        );
      const first = yield* detail("run-0");
      expect(first.run.isRace).toBe(false);
      expect(first).not.toHaveProperty("predictionEffect");
      expect((yield* detail("run-9")).predictionEffect?.distanceM).toBe(21_097.5);

      const marked = yield* call("full-token", "PATCH", "/runs/run-22", { isRace: true });
      expect((yield* strict(UpdateRunResponse, marked.body)).run.isRace).toBe(true);
      const { body } = yield* call("full-token", "GET", "/prediction");
      expect(body).toMatchObject({
        backtest: { raceCount: 1, rows: [{ runId: "run-22", actualSeconds: 3100 }] },
      });
      const wrong = yield* call("full-token", "PATCH", "/runs/run-22", { isRace: "yes" });
      expect(wrong.status).toBe(400);
    }).pipe(Effect.scoped),
  );
});

describe("the documents that carry a prediction value", () => {
  it.effect("gives W' with the fitness and the stored predictions with the export", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openApi(MADE_MODEL);
      const empty = yield* call("full-token", "GET", "/fitness");
      expect(empty.body).not.toHaveProperty("latestWPrimeJoules");
      yield* recordAll(sql, season);
      const fitness = yield* call("full-token", "GET", "/fitness");
      const report = yield* strict(FitnessReportDocument, fitness.body);
      expect(report.latestWPrimeJoules).toBeCloseTo(15_000, -3);

      const exported = yield* call("full-token", "GET", "/account/export");
      const { predictions } = yield* strict(AccountExportDocument, exported.body);
      const [count] = yield* sql.exec("SELECT COUNT(*) AS rows FROM predictions");
      expect(predictions).toHaveLength(Number(count?.["rows"]));
      expect(predictions).not.toHaveLength(0);

      // An archive of a server without predictions has no such key.
      const { predictions: _predictions, ...older } = yield* Schema.decodeUnknownEffect(
        Schema.Record(Schema.String, Schema.Unknown),
      )(exported.body);
      expect((yield* strict(AccountExportDocument, older)).predictions).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});
