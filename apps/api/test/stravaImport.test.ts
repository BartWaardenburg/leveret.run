import { InternalError } from "@leveret/contract/Errors";
import { ImportStravaResponse, RunListDocument, type RunWeather } from "@leveret/contract/Runs";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { FitBaseType, FitEncoder } from "fit-file-parser";
import { DatabaseSync } from "node:sqlite";
import { type ApiBackend, makeApiRoutes } from "../src/http/routes.ts";
import { listRuns, recordRun } from "../src/userStore/store.ts";
import { type WeatherLookup, WeatherKitError } from "../src/weather/WeatherKit.ts";
import { makeMemorySql, makeSqliteBackend } from "./support/userStore.ts";

const RUN_A_MS = Date.UTC(2026, 10, 2, 7);
const RUN_B_MS = Date.UTC(2026, 10, 4, 18);
const STORED_MS = Date.UTC(2026, 10, 6, 6);

/** FIT sport codes for a run and a ride. */
const RUN = 1;
const RIDE = 2;

const fitActivity = (startMs: number, sports: ReadonlyArray<number>): Uint8Array => {
  const encoder = new FitEncoder();
  const start = FitEncoder.toFitTimestamp(DateTime.toDateUtc(DateTime.makeUnsafe(startMs)));
  encoder.writeMessage(20, [
    { number: 253, size: 4, baseType: FitBaseType.Uint32, value: start },
    { number: 7, size: 2, baseType: FitBaseType.Uint16, value: 320 },
  ]);
  for (const sport of sports) {
    encoder.writeMessage(18, [{ number: 5, size: 1, baseType: FitBaseType.Enum, value: sport }]);
  }
  return encoder.close();
};

const WEATHER: RunWeather = {
  tempC: 9.5,
  apparentTempC: 7.8,
  humidity: 0.86,
  windKph: 14.2,
  condition: "Drizzle",
  fetchedAt: Date.UTC(2026, 11, 1),
};

/**
 * A GPX track that moves north at about 3.3 m/s, one point per second.
 * `activityType` sets the `<trk><type>` element.
 */
const syntheticGpx = (startMs: number, seconds: number, activityType?: string): Uint8Array => {
  const points = Arr.join(
    Arr.makeBy(seconds + 1, (sec) => {
      const time = DateTime.formatIso(DateTime.makeUnsafe(startMs + sec * 1000));
      const lat = (52.09 + sec * 0.00003).toFixed(6);
      return `<trkpt lat="${lat}" lon="5.12"><time>${time}</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>148</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>`;
    }),
    "\n",
  );
  return new TextEncoder().encode(
    `<?xml version="1.0"?><gpx version="1.1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk>${activityType === undefined ? "" : `<type>${activityType}</type>`}<trkseg>${points}</trkseg></trk></gpx>`,
  );
};

const gzip = (bytes: Uint8Array): Effect.Effect<Uint8Array> =>
  Effect.map(
    Effect.promise(() =>
      new Response(
        new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream("gzip")),
      ).arrayBuffer(),
    ),
    (buffer) => new Uint8Array(buffer),
  );

const Json = Schema.fromJsonString(Schema.Unknown);

const setup = (weather: WeatherLookup, overrides: Partial<ApiBackend> = {}) =>
  Effect.gen(function* () {
    const db = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(":memory:")),
      (opened) => Effect.sync(() => opened.close()),
    );
    const sql = makeMemorySql(db);
    const objects: Array<string> = [];
    const backend: ApiBackend = {
      ...makeSqliteBackend(sql),
      weather,
      putRunObjectCreateOnly: (key) =>
        Effect.sync(() => {
          objects.push(key);
        }),
      ...overrides,
    };
    const app = HttpRouter.toWebHandler(
      makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

    const request = (method: string, path: string, body?: unknown) =>
      Effect.gen(function* () {
        const text = body === undefined ? undefined : yield* Schema.encodeUnknownEffect(Json)(body);
        const response = yield* Effect.promise(() =>
          app.handler(
            new Request(`http://localhost${path}`, {
              method,
              headers: { authorization: "Bearer full-token", "content-type": "application/json" },
              ...(text === undefined ? {} : { body: text }),
            }),
          ),
        );
        const json = yield* Schema.decodeEffect(Json)(yield* Effect.promise(() => response.text()));
        return { status: response.status, json };
      });

    const importBatch = (activities: ReadonlyArray<unknown>) =>
      Effect.gen(function* () {
        const reply = yield* request("POST", "/imports/strava", { activities });
        expect(reply.status).toBe(200);
        return yield* Schema.decodeUnknownEffect(ImportStravaResponse)(reply.json);
      });

    const runList = Effect.gen(function* () {
      const reply = yield* request("GET", "/runs");
      return yield* Schema.decodeUnknownEffect(RunListDocument)(reply.json);
    });

    return { sql, objects, importBatch, runList, request };
  });

const activity = (
  path: string,
  bytes: Uint8Array,
  extra: Readonly<Record<string, string>> = {},
): Readonly<Record<string, string>> => ({ path, dataBase64: Base64.encode(bytes), ...extra });

const fixedWeather: WeatherLookup = { lookup: () => Effect.succeed(WEATHER) };

describe("FIT activity types", () => {
  it.effect("accepts a generic FIT file that declares no specific sport", () =>
    Effect.gen(function* () {
      const { importBatch } = yield* setup(fixedWeather);
      const response = yield* importBatch([
        activity("activities/1.fit", fitActivity(RUN_A_MS, [0])),
      ]);
      expect(response.results[0]?.status).toBe("imported");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a ride before it stores any run data", () =>
    Effect.gen(function* () {
      const { request, objects, runList } = yield* setup(fixedWeather);
      const reply = yield* request("POST", "/imports/fit", {
        filename: "ride.fit",
        fitBase64: Base64.encode(fitActivity(RUN_A_MS, [RIDE])),
      });
      expect(reply.status).toBe(400);
      expect(reply.json).toMatchObject({
        message: "This FIT file contains cycling. Choose a run.",
      });
      expect(objects).toEqual([]);
      expect((yield* runList).runs).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "skips a ride and a mixed FIT file, then imports the run in the same Strava batch",
    () =>
      Effect.gen(function* () {
        const { importBatch, objects, runList } = yield* setup(fixedWeather);
        const response = yield* importBatch([
          activity("activities/1.fit.gz", yield* gzip(fitActivity(RUN_A_MS, [RIDE]))),
          activity("activities/2.fit", fitActivity(RUN_B_MS, [RUN, RIDE]), { activityType: "Run" }),
          activity("activities/3.fit", fitActivity(RUN_B_MS, [RUN])),
        ]);
        expect(Arr.map(response.results, ({ status, reason }) => [status, reason])).toEqual([
          ["skipped", "cycling is not a run."],
          ["skipped", "cycling is not a run."],
          ["imported", null],
        ]);
        expect(objects).toHaveLength(2);
        expect((yield* runList).runs).toHaveLength(1);
      }).pipe(Effect.scoped),
  );
});

describe("POST /imports/strava", () => {
  it.effect("imports runs, skips other sports and duplicates, and reports unreadable files", () =>
    Effect.gen(function* () {
      const { sql, objects, importBatch } = yield* setup(fixedWeather);
      yield* recordRun(sql, {
        id: "run-stored",
        sourceId: "fit:watch:1",
        filename: "watch.fit",
        startedAt: STORED_MS,
        durationSec: 900,
        distanceM: 3000,
        averagePowerW: null,
        maxPowerW: null,
        averageHeartRateBpm: 150,
        maxHeartRateBpm: 160,
        averageSpeedMps: 3.3,
        averageCadenceSpm: null,
        elevationGainM: null,
        strydCpWatts: null,
        signature64: {
          paceSecPerKm: Array.from({ length: 64 }, () => 300),
          heartRateBpm: Array.from({ length: 64 }, () => 150),
        },
        bestPowers: [],
        bestEfforts: [],
        powerW: [],
        sampleObjectKey: "user-1/runs/run-stored/s.bin",
        sampleSha256: "s",
        originalObjectKey: "user-1/runs/run-stored/o.fit",
        originalSha256: "o",
      });
      const runA = syntheticGpx(RUN_A_MS, 600);

      const response = yield* importBatch([
        activity("activities/101.gpx", runA, {
          activityId: "101",
          name: " Morning Run ",
          activityType: "Run",
        }),
        activity("activities/101.gpx.gz", yield* gzip(runA), { activityId: "101" }),
        activity("activities/102.gpx", syntheticGpx(RUN_A_MS, 300), { activityType: "Ride" }),
        { path: "activities/103.fit", dataBase64: "@@not base64@@" },
        activity("activities/104.fit", new TextEncoder().encode("not a fit file"), {
          activityType: "Run",
        }),
        activity("activities/105.gpx.gz", yield* gzip(syntheticGpx(STORED_MS + 60_000, 600)), {
          activityId: "105",
          activityType: "Trail Run",
        }),
        activity("activities/106.gpx", syntheticGpx(RUN_B_MS, 900), { activityId: "106" }),
      ]);

      expect({
        imported: response.imported,
        skipped: response.skipped,
        failed: response.failed,
      }).toEqual({ imported: 2, skipped: 3, failed: 2 });
      expect(Arr.map(response.results, (result) => [result.path, result.status])).toEqual([
        ["activities/101.gpx", "imported"],
        ["activities/101.gpx.gz", "duplicate"],
        ["activities/102.gpx", "skipped"],
        ["activities/103.fit", "failed"],
        ["activities/104.fit", "failed"],
        ["activities/105.gpx.gz", "duplicate"],
        ["activities/106.gpx", "imported"],
      ]);
      expect(response.results[1]?.runId).toBe(response.results[0]?.runId);
      expect(response.results[2]?.reason).toBe("Ride is not a run.");
      expect(response.results[5]?.runId).toBe("run-stored");

      const runs = (yield* listRuns(sql)).items;
      const imported = Arr.filter(runs, (run) => run.id !== "run-stored");
      expect(Arr.map(imported, (run) => [run.sourceId, run.title, run.filename])).toEqual([
        ["strava:106", null, "106.gpx"],
        ["strava:101", "Morning Run", "101.gpx"],
      ]);
      expect(objects).toHaveLength(4);
      expect(Arr.every(objects, Str.startsWith("user-1/runs/run_"))).toBe(true);
      expect(Arr.some(objects, Str.endsWith(".gpx"))).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("skips a GPX track of another sport when the batch has no CSV metadata", () =>
    Effect.gen(function* () {
      const { objects, importBatch, runList } = yield* setup(fixedWeather);

      const response = yield* importBatch([
        activity("activities/201.gpx", syntheticGpx(RUN_A_MS, 600, "cycling")),
        activity("activities/202.gpx", syntheticGpx(RUN_B_MS, 600, "running")),
      ]);

      expect(
        Arr.map(response.results, (result) => [result.path, result.status, result.reason]),
      ).toEqual([
        ["activities/201.gpx", "skipped", "cycling is not a run."],
        ["activities/202.gpx", "imported", null],
      ]);
      expect({ imported: response.imported, skipped: response.skipped }).toEqual({
        imported: 1,
        skipped: 1,
      });
      expect(objects).toHaveLength(2);
      expect((yield* runList).runs).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the saved runs and reports one failed activity when storage fails", () =>
    Effect.gen(function* () {
      const stored: Array<string> = [];
      const { importBatch, runList } = yield* setup(fixedWeather, {
        putRunObjectCreateOnly: (key) =>
          stored.length >= 2
            ? Effect.fail(new InternalError({ message: "R2 answered 500." }))
            : Effect.sync(() => {
                stored.push(key);
              }),
      });

      const response = yield* importBatch([
        activity("activities/301.gpx", syntheticGpx(RUN_A_MS, 600), { activityId: "301" }),
        activity("activities/302.gpx", syntheticGpx(RUN_B_MS, 600), { activityId: "302" }),
      ]);

      expect(
        Arr.map(response.results, (result) => [result.path, result.status, result.reason]),
      ).toEqual([
        ["activities/301.gpx", "imported", null],
        ["activities/302.gpx", "failed", "Not stored"],
      ]);
      expect({ imported: response.imported, failed: response.failed }).toEqual({
        imported: 1,
        failed: 1,
      });
      const runs = (yield* runList).runs;
      expect(Arr.map(runs, (run) => run.id)).toEqual([response.results[0]?.runId]);
    }).pipe(Effect.scoped),
  );

  it.effect("writes nothing new when the same batch arrives again", () =>
    Effect.gen(function* () {
      const { objects, importBatch } = yield* setup(fixedWeather);
      const batch = [
        activity("activities/101.gpx", syntheticGpx(RUN_A_MS, 600), { activityId: "101" }),
      ];

      expect((yield* importBatch(batch)).imported).toBe(1);
      const again = yield* importBatch(batch);

      expect({ imported: again.imported, skipped: again.skipped }).toEqual({
        imported: 0,
        skipped: 1,
      });
      expect(objects).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("stores the weather of a new run and returns it in the run summary", () =>
    Effect.gen(function* () {
      const queries: Array<{ readonly lat: number; readonly lon: number; readonly atMs: number }> =
        [];
      const recording: WeatherLookup = {
        lookup: (query) =>
          Effect.sync(() => {
            queries.push(query);
            return WEATHER;
          }),
      };
      const { importBatch, runList } = yield* setup(recording);

      yield* importBatch([activity("activities/101.gpx", syntheticGpx(RUN_A_MS, 600))]);

      expect(queries).toEqual([{ lat: 52.09, lon: 5.12, atMs: RUN_A_MS }]);
      const list = yield* runList;
      expect(list.runs[0]?.weather).toEqual(WEATHER);
    }).pipe(Effect.scoped),
  );

  it.effect("imports the run without weather when WeatherKit fails", () =>
    Effect.gen(function* () {
      const failing: WeatherLookup = {
        lookup: () => Effect.fail(new WeatherKitError({ message: "WeatherKit answered 503." })),
      };
      const { importBatch, runList } = yield* setup(failing);

      const response = yield* importBatch([
        activity("activities/101.gpx", syntheticGpx(RUN_A_MS, 600)),
      ]);

      expect(response.imported).toBe(1);
      const list = yield* runList;
      expect(list.runs).toHaveLength(1);
      expect(list.runs[0]?.weather).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("imports the run without weather when the weather store write fails", () =>
    Effect.gen(function* () {
      const { importBatch, runList } = yield* setup(fixedWeather, {
        setRunWeather: () => Effect.fail(new InternalError({ message: "The user store is busy." })),
      });

      const response = yield* importBatch([
        activity("activities/101.gpx", syntheticGpx(RUN_A_MS, 600)),
      ]);

      expect(response.imported).toBe(1);
      expect((yield* runList).runs[0]?.weather).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.live(
    "imports the run without weather when WeatherKit does not answer in time",
    () =>
      Effect.gen(function* () {
        const hanging: WeatherLookup = { lookup: () => Effect.never };
        const { importBatch, runList } = yield* setup(hanging);

        const response = yield* importBatch([
          activity("activities/101.gpx", syntheticGpx(RUN_A_MS, 600)),
        ]);

        expect(response.imported).toBe(1);
        expect((yield* runList).runs[0]?.weather).toBeUndefined();
      }).pipe(Effect.scoped),
    10_000,
  );
});
