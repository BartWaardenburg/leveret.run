/** The account export: its JSON document, its archives, and what it leaves out. */
import { GENERATION_RULES_VERSION } from "@leveret/contract/Generation";
import { AccountExportDocument } from "@leveret/contract/Account";
import { ExportArchivesDocument } from "@leveret/contract/AccountExport";
import { InternalError } from "@leveret/contract/Errors";
import { COLUMN_SPECS, sha256Hex } from "@leveret/ingest/ColumnCodec";
import { readZipEntries, readZipEntry, zipSourceFromBytes } from "@leveret/ingest/Zip";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as FileSystem from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ARCHIVE_LIMITS } from "../src/account/exportFiles.ts";
import { makePasskeyAuthService } from "../src/auth/service.ts";
import { readSnapshot, recordRun } from "../src/userStore/store.ts";
import type { UserStoreSql } from "../src/userStore/schema.ts";
import { importRequests } from "./support/activities.ts";
import { accountBackendParts, makeAccountsSql, openAccountsDb } from "./support/accounts.ts";
import { openPlanApiWith, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { recordAll, seasonRun } from "./support/prediction.ts";
import { recordingUpload, runInput } from "./support/runs.ts";
import { openMemoryStore } from "./support/userStore.ts";

const FULL = "full-token";
const WATCH = "watch-token";
const OTHER = "other-token";
const DAY_MS = 86_400_000;
const STARTED_AT = Date.parse("2026-12-18T07:00:00Z");
const EXPORT = "/account/export";
const ARCHIVES = `${EXPORT}/archives`;
const filesPath = (index: number | string): string => `${EXPORT}/files?archive=${index}`;

const openApi = (adapt?: NonNullable<Parameters<typeof openPlanApiWith>[0]["adapt"]>) =>
  Effect.gen(function* () {
    const objects = new Map<string, Uint8Array>();
    const api = yield* openPlanApiWith({ objects, ...(adapt === undefined ? {} : { adapt }) });
    const exportedBy = (token: string) =>
      Effect.gen(function* () {
        const reply = yield* api.call(token, "GET", EXPORT);
        expect(reply.status).toBe(200);
        return yield* Effect.orDie(Schema.decodeUnknownEffect(AccountExportDocument)(reply.body));
      });
    const exported = exportedBy(FULL);
    const archives = (token: string) =>
      Effect.flatMap(api.call(token, "GET", ARCHIVES), ({ body }) =>
        Effect.orDie(Schema.decodeUnknownEffect(ExportArchivesDocument)(body)),
      );
    /** Downloads an archive and gives its headers and the bytes of each file by path. */
    const download = (token: string, index: number) =>
      Effect.gen(function* () {
        const response = yield* api.open(token, filesPath(index));
        expect(response.status).toBe(200);
        const bytes = new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()));
        const source = zipSourceFromBytes(bytes);
        const entries = yield* Effect.orDie(readZipEntries(source));
        const files = yield* Effect.forEach(entries, (entry) =>
          Effect.map(
            Effect.orDie(readZipEntry(source, entry)),
            (content): readonly [string, Uint8Array] => [entry.path, content],
          ),
        );
        return { headers: response.headers, size: bytes.byteLength, files: new Map(files) };
      });
    return { ...api, objects, exported, exportedBy, archives, download };
  });

/** A watch recording, a FIT file, and a compressed FIT file of a Strava export. */
const addThreeRuns = (call: Effect.Success<ReturnType<typeof openApi>>["call"]) =>
  Effect.gen(function* () {
    const upload = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT);
    const requests = [
      { token: WATCH, method: "PUT", path: "/runs/run-1/recording", body: upload },
      ...(yield* Effect.forEach([1, 2], (day) =>
        Effect.map(
          importRequests(STARTED_AT + day * DAY_MS)[day - 1]?.body ?? Effect.void,
          (body) => ({
            token: FULL,
            method: "POST",
            path: day === 1 ? "/imports/fit" : "/imports/strava",
            body,
          }),
        ),
      )),
    ];
    for (const { body, method, path, token } of requests) {
      expect((yield* call(token, method, path, body)).status).toBe(200);
    }
  });

const hashOf = (bytes: Uint8Array) => Effect.orDie(sha256Hex(bytes));

/** Puts one byte in the object store for each file of a run, with the hash in the row. */
const withFiles = (objects: Map<string, Uint8Array>, input: ReturnType<typeof runInput>) =>
  Effect.gen(function* () {
    const original = Uint8Array.of(1);
    const samples = Uint8Array.of(2);
    objects.set(input.originalObjectKey, original);
    objects.set(input.sampleObjectKey, samples);
    return {
      ...input,
      originalSha256: yield* hashOf(original),
      sampleSha256: yield* hashOf(samples),
    };
  });

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    runs: Schema.Array(
      Schema.Struct({
        runId: Schema.String,
        folder: Schema.String,
        startedAt: Schema.optionalKey(Schema.String),
        files: Schema.Array(
          Schema.Struct({
            name: Schema.String,
            sha256: Schema.String,
            bytes: Schema.optionalKey(Schema.Finite),
            status: Schema.String,
          }),
        ),
      }),
    ),
  }),
);

/** The list of files in an archive. */
const manifestOf = (files: ReadonlyMap<string, Uint8Array>, index = 0) =>
  Effect.orDie(
    Schema.decodeEffect(Manifest)(
      new TextDecoder().decode(files.get(`files-${index + 1}.json`) ?? new Uint8Array(0)),
    ),
  );

const statusesOf = (files: ReadonlyMap<string, Uint8Array>) =>
  Effect.map(
    manifestOf(files),
    ({ runs }) =>
      new Map(
        Arr.flatMap(runs, (run) =>
          Arr.map(run.files, ({ name, status }) => [name, status] as const),
        ),
      ),
  );

describe("the files of the account export", () => {
  it.effect("lists two files for each run, and the archive holds them with their hashes", () =>
    Effect.gen(function* () {
      const { call, download, exported } = yield* openApi();
      yield* addThreeRuns(call);
      const document = yield* exported;
      const files = Arr.flatMap(document.runs, (run) => run.files ?? []);
      expect(files).toHaveLength(6);
      expect(new Set(Arr.map(files, (file) => file.format))).toEqual(
        new Set(["leveret-recording-1", "leveret-samples-1", "fit", "fit-gzip"]),
      );
      const archive = yield* download(FULL, 0);
      expect(document.archives).toEqual([
        { index: 0, runCount: 3, bytes: archive.size, href: filesPath(0) },
      ]);
      expect([...archive.files.keys()].at(-1)).toBe("files-1.json");
      expect(archive.files.size).toBe(8);
      const manifest = yield* manifestOf(archive.files);
      expect(
        new Set(
          Arr.flatMap(manifest.runs, (run) =>
            Arr.map(run.files, ({ name, sha256 }) => [name, sha256]),
          ),
        ),
      ).toEqual(new Set(Arr.map(files, ({ name, sha256 }) => [name, sha256])));
      expect(new Set((yield* statusesOf(archive.files)).values())).toEqual(new Set(["intact"]));
      for (const file of files) {
        const bytes = archive.files.get(file.name) ?? new Uint8Array(0);
        expect(bytes.byteLength, file.name).toBe(file.bytes);
        expect(yield* hashOf(bytes), file.name).toBe(file.sha256);
      }
      expect(archive.headers.get("content-type")).toBe("application/zip");
      expect(archive.headers.get("content-disposition")).toBe(
        'attachment; filename="leveret-recordings-1-of-1.zip"',
      );
      expect(archive.headers.get("cache-control")).toBe("private, no-store");
    }).pipe(Effect.scoped),
  );

  it.effect("describes the columns of the samples in the first archive only", () =>
    Effect.gen(function* () {
      const { archives, download, objects, sql } = yield* openApi();
      const count = ARCHIVE_LIMITS.runs + 1;
      yield* Effect.orDie(
        sql.transaction(
          Effect.forEach(
            Arr.range(1, count),
            (index) => {
              const input = runInput(`r-${index}`, "2020-01-01T00:00:00Z", {
                startedAt: Date.parse("2020-01-01T00:00:00Z") + index * DAY_MS,
                powerW: [],
                bestPowers: [],
                bestEfforts: [],
              });
              return Effect.flatMap(withFiles(objects, input), (stored) => insertRun(sql, stored));
            },
            { discard: true },
          ),
        ),
      );
      expect(Arr.map((yield* archives(FULL)).archives, ({ runCount }) => runCount)).toEqual([
        ARCHIVE_LIMITS.runs,
        1,
      ]);
      const first = yield* download(FULL, 0);
      const second = yield* download(FULL, 1);
      const readme = new TextDecoder().decode(first.files.get("README.txt"));
      const places = Arr.map(COLUMN_SPECS, ({ key }) =>
        Option.getOrElse(Str.indexOf(` ${key} `)(readme), () => -1),
      );
      expect(Arr.every(places, (place, index) => place > (places[index - 1] ?? 0))).toBe(true);
      expect([...second.files.keys()]).toEqual([
        `runs/r-${count}/original.fit`,
        `runs/r-${count}/samples.bin`,
        "files-2.json",
      ]);
      expect((yield* manifestOf(second.files, 1)).runs).toMatchObject([{ runId: `r-${count}` }]);
    }).pipe(Effect.scoped),
  );

  it.effect("answers 404 after the last archive and 400 for an index that is no number", () =>
    Effect.gen(function* () {
      const { archives, call, open } = yield* openApi();
      expect((yield* archives(FULL)).archives).toEqual([]);
      expect((yield* open(FULL, filesPath(0))).status).toBe(404);
      yield* addThreeRuns(call);
      expect((yield* open(FULL, filesPath(1))).status).toBe(404);
      for (const path of [filesPath("x"), filesPath(-1), filesPath(0.5), `${EXPORT}/files`]) {
        expect((yield* open(FULL, path)).status, path).toBe(400);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("names a file that the object store does not have any more as missing", () =>
    Effect.gen(function* () {
      const { archives, call, download, exported, objects } = yield* openApi();
      yield* addThreeRuns(call);
      objects.delete(Arr.filter([...objects.keys()], Str.endsWith(".lvrr"))[0] ?? "");
      const run = Arr.filter((yield* exported).runs, ({ id }) => id === "run-1")[0];
      expect(Arr.map(run?.files ?? [], ({ kind }) => kind)).toEqual(["original", "samples"]);
      const { files, size } = yield* download(FULL, 0);
      const statuses = yield* statusesOf(files);
      expect(statuses.get("runs/run-1/original.lvrr")).toBe("missing");
      expect(statuses.get("runs/run-1/samples.bin")).toBe("intact");
      expect(files.has("runs/run-1/original.lvrr")).toBe(false);
      expect(files.has("runs/run-1/samples.bin")).toBe(true);
      expect(size).toBeLessThan((yield* archives(FULL)).archives[0]?.bytes ?? 0);
    }).pipe(Effect.scoped),
  );

  for (const isListed of [true, false]) {
    it.effect(`names each lost file of a run, with a stored size: ${isListed}`, () =>
      Effect.gen(function* () {
        const { archives, call, download, exported, objects, sql } = yield* openApi();
        yield* addThreeRuns(call);
        const { runs } = yield* exported;
        const lost = Arr.filter(runs, ({ id }) => id !== "run-1");
        expect(lost).toHaveLength(2);
        const [one, both] = lost;
        if (!isListed) {
          // Runs from before version 13 of the store have no sizes.
          yield* Effect.orDie(sql.exec("DELETE FROM run_files"));
        }
        const keys = [...objects.keys()];
        const isLost = (key: string): boolean =>
          Str.includes(`/${both?.id}/`)(key) ||
          (Str.includes(`/${one?.id}/`)(key) && Str.includes("/original.")(key));
        const lostKeys = Arr.filter(keys, isLost);
        expect(lostKeys).toHaveLength(3);
        for (const key of lostKeys) {
          objects.delete(key);
        }

        expect(Arr.map((yield* archives(FULL)).archives, ({ runCount }) => runCount)).toEqual([3]);
        const { files } = yield* download(FULL, 0);
        const manifest = yield* manifestOf(files);
        const statusOf = new Map(
          Arr.map(manifest.runs, (run) => [run.runId, Arr.map(run.files, ({ status }) => status)]),
        );
        expect(statusOf).toEqual(
          new Map([
            ["run-1", ["intact", "intact"]],
            [one?.id, ["missing", "intact"]],
            [both?.id, ["missing", "missing"]],
          ]),
        );
        // A size stands in the list only when the store has it.
        const lostSizes = Arr.flatMap(manifest.runs, (run) =>
          Arr.filter(run.files, ({ status }) => status === "missing"),
        );
        expect(Arr.every(lostSizes, ({ bytes }) => (bytes !== undefined) === isListed)).toBe(true);
        // The document has the file with its size, or names it.
        const document = yield* exported;
        const listed = Arr.flatMap(document.runs, (run) => run.files ?? []);
        expect(listed.length + (document.unreadable?.length ?? 0)).toBe(6);
        expect(document.unreadable).toHaveLength(isListed ? 0 : 3);
      }).pipe(Effect.scoped),
    );
  }

  it.effect("never gives changed bytes under the name of a good file", () =>
    Effect.gen(function* () {
      const { call, download, objects } = yield* openApi();
      yield* addThreeRuns(call);
      const [key = ""] = Arr.filter([...objects.keys()], Str.endsWith(".lvrr"));
      const changed = Uint8Array.from(objects.get(key) ?? []);
      changed[changed.length - 1] = (changed[changed.length - 1] ?? 0) ^ 1;
      objects.set(key, changed);
      const { files } = yield* download(FULL, 0);
      expect(files.has("runs/run-1/original.lvrr")).toBe(false);
      expect(files.get("runs/run-1/original.lvrr.damaged")).toEqual(changed);
      const statuses = yield* statusesOf(files);
      expect(statuses.get("runs/run-1/original.lvrr")).toBe("damaged");
      expect(Arr.filter([...statuses.values()], (status) => status === "intact")).toHaveLength(5);
    }).pipe(Effect.scoped),
  );

  it.effect("lists the object store only for a run without stored sizes", () =>
    Effect.gen(function* () {
      let lists = 0;
      const { archives, call, sql } = yield* openApi((backend) => ({
        ...backend,
        listRunObjectSizes: (userId) =>
          Effect.suspend(() => {
            lists += 1;
            return backend.listRunObjectSizes(userId);
          }),
      }));
      yield* addThreeRuns(call);
      const before = yield* archives(FULL);
      expect(before.archives).toHaveLength(1);
      expect(lists).toBe(0);
      yield* Effect.orDie(sql.exec("DELETE FROM run_files"));
      expect(yield* archives(FULL)).toEqual(before);
      expect(lists).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("breaks the download when the object store fails half way", () =>
    Effect.gen(function* () {
      let reads = 0;
      const { call, open } = yield* openApi((backend) => ({
        ...backend,
        getRunObject: (key) =>
          Effect.suspend(() => {
            reads += 1;
            return reads === 4
              ? Effect.fail(new InternalError({ message: "R2 is not available." }))
              : backend.getRunObject(key);
          }),
      }));
      yield* addThreeRuns(call);
      const response = yield* open(FULL, filesPath(0));
      expect(response.status).toBe(200);
      const body = yield* Effect.exit(Effect.tryPromise(() => response.arrayBuffer()));
      expect(body._tag).toBe("Failure");
      expect(reads).toBe(4);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a watch session and an unknown token", () =>
    Effect.gen(function* () {
      const { call, open } = yield* openApi();
      yield* addThreeRuns(call);
      for (const path of [EXPORT, ARCHIVES, filesPath(0)]) {
        expect((yield* open(WATCH, path)).status, path).toBe(403);
        expect((yield* open("unknown-token", path)).status, path).toBe(401);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a valid MCP token of the account", () =>
    Effect.gen(function* () {
      const accountsSql = makeAccountsSql(yield* openAccountsDb);
      yield* accountsSql.execute("INSERT INTO users (id, created_at) VALUES ('user-1', 1)");
      const accounts = accountBackendParts(accountsSql);
      const auth = makePasskeyAuthService(
        accountsSql,
        {
          rpId: "localhost",
          rpName: "Leveret",
          origins: ["http://localhost"],
          secureCookie: false,
        },
        () => Effect.void,
      );
      const { open } = yield* openApi((backend) => ({ ...backend, ...accounts, auth }));
      const { plaintext } = yield* accounts.mcpTokens.create("user-1", "Made", ["read_runs"]);
      expect(yield* accounts.mcpTokens.verify(plaintext)).toMatchObject({ userId: "user-1" });
      for (const path of [EXPORT, ARCHIVES, filesPath(0)]) {
        expect((yield* open(plaintext, path)).status, path).toBe(401);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("never gives a file of another account, also not with its run identifier or key", () =>
    Effect.gen(function* () {
      const { archives, call, download, exportedBy, objects, open, otherSql } = yield* openApi();
      yield* addThreeRuns(call);
      expect((yield* open(OTHER, filesPath(0))).status).toBe(404);
      const [stolen = ""] = Arr.filter([...objects.keys()], Str.endsWith(".lvrr"));
      const input = runInput("run-1", "2026-12-18T07:00:00Z", {
        originalObjectKey: stolen,
        sampleObjectKey: "user-2/runs/run-1/own.bin",
        sampleSha256: yield* hashOf(Uint8Array.of(9)),
      });
      objects.set(input.sampleObjectKey, Uint8Array.of(9));
      yield* Effect.orDie(recordRun(otherSql, input));
      yield* Effect.orDie(
        otherSql.exec("INSERT INTO run_files VALUES (?, ?, ?, 'kept', NULL)", [
          stolen,
          objects.get(stolen)?.byteLength ?? 0,
          input.originalSha256,
        ]),
      );
      expect((yield* archives(OTHER)).archives).toHaveLength(1);
      const { files } = yield* download(OTHER, 0);
      expect([...files.keys()]).toEqual(["README.txt", "runs/run-1/samples.bin", "files-1.json"]);
      expect(files.get("runs/run-1/samples.bin")).toEqual(Uint8Array.of(9));
      expect((yield* statusesOf(files)).get("runs/run-1/original.lvrr")).toBe("missing");
      expect((yield* exportedBy(OTHER)).unreadable).toEqual([
        { table: "run_files", id: "run-1/original" },
      ]);
    }).pipe(Effect.scoped),
  );
});

/** Writes a run without the fitness of all runs, which takes long for many runs. */
const insertRun = (sql: UserStoreSql, input: ReturnType<typeof runInput>) =>
  Effect.andThen(
    sql.exec("SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'runs')"),
    (ready) =>
      ready.length === 0
        ? Effect.asVoid(Effect.orDie(recordRun(sql, input)))
        : Effect.asVoid(
            sql.exec(
              `INSERT INTO runs (
                 id, source_id, filename, started_at, duration_sec, distance_m, signature_64,
                 sample_object_key, sample_sha256, original_object_key, original_sha256, change_seq
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
              [
                input.id,
                input.sourceId,
                input.filename,
                input.startedAt,
                input.durationSec,
                input.distanceM,
                '{"paceSecPerKm":[],"heartRateBpm":[]}',
                input.sampleObjectKey,
                input.sampleSha256,
                input.originalObjectKey,
                input.originalSha256,
              ],
            ),
          ),
  );

const GENERATION = `{
  "generatedAt": 1, "rulesVersion": "${GENERATION_RULES_VERSION}", "revision": 1, "day": "2026-12-20",
  "firstMonday": "2026-12-21", "raceDate": "2027-04-11", "raceDistanceKm": 21.0975,
  "adaptations": [], "course": {
    "startMonday": 1, "startDay": 1, "historyFrom": 1, "recentRuns": 3, "startLoad": 50,
    "fitness": 7, "level": 50, "longestKm": 10, "full": [], "weeks": [],
    "runDays": { "weekdays": [1, 3], "longDay": 6 }
  }
}`;

/** Values for the columns that are empty after the writes of `openFullAccount`. */
const OPTIONAL_VALUES = [
  `UPDATE runs SET title = 'Made', family = 'easy', surface = 'road', stryd_cp_watts = 281,
     decoupling_pct = 2, efficiency_w_per_bpm = 1.7, elevation_gain_m = 9,
     shoe_id = (SELECT id FROM shoes), scheduled_run_id = 's', time_zone = 'UTC',
     weather_json = '{"tempC":4,"apparentTempC":1,"humidity":0.8,"windKph":9,"condition":"Clear","fetchedAt":1}'
   WHERE id = 'run-1'`,
  `UPDATE run_step_results SET is_lap = 1, average_power_w = 250, average_heart_rate_bpm = 150,
     average_speed_mps = 3, planned_duration_sec = 30, planned_distance_m = 90,
     planned_min_power_w = 240, planned_max_power_w = 260, in_target_pct = 90`,
  "UPDATE best_efforts SET avg_power = 270, avg_hr = 160",
  `UPDATE cp_history SET leveret_cp_watts = 280, stryd_cp_watts = 281, w_prime_joules = 15000`,
  "UPDATE predictions SET riegel_seconds = 1000, daniels_seconds = 1001",
  "UPDATE shoes SET default_families = '[\"easy\"]', retired_at = 1",
  `UPDATE routes SET elevation_profile = '{"source":"file","distanceM":[0],"elevationM":[1]}'`,
  `UPDATE stretches SET route_id = (SELECT id FROM routes), line = '_p~iF~ps|U_ulLnnqC',
     source_run_id = 'run-1', source_start_sec = 5, source_end_sec = 95,
     elevation_profile = '{"distanceM":[0],"elevationM":[1]}', archived_at = 3`,
  "UPDATE stretch_attempts SET efficiency_w_per_bpm = 1.8, start_sec = 5 WHERE run_id = 'run-1'",
  "UPDATE workouts SET template_id = 'made', deleted_at = 2",
  `UPDATE scheduled_runs SET run_id = 'run-1', status = 'done', plan_slot = '2026-12-21/1',
     route_id = (SELECT id FROM routes)`,
  "UPDATE removed_scheduled_runs SET plan_slot = '2026-12-21:e1', run_id = 'run-1', route_id = (SELECT id FROM routes)",
  `UPDATE training_plan SET generation = '${GENERATION}'`,
];

/** An account with a row in each table and a value in each column that the export reads. */
const openFullAccount = Effect.gen(function* () {
  const api = yield* openApi();
  const { call, objects, sql } = api;
  yield* addThreeRuns(call);
  // These runs give a prediction.
  yield* recordAll(
    sql,
    yield* Effect.forEach(Arr.range(100, 107), (index) => withFiles(objects, seasonRun(index))),
  );
  const send = (method: string, path: string, body: unknown) =>
    Effect.map(call(FULL, method, path, body), (reply) => {
      expect(reply.status, path).toBe(200);
      return reply.body;
    });
  yield* send("PATCH", "/settings", { cpMode: "manual", manualCpWatts: 280 });
  yield* send("PUT", "/plan", {
    goalRace: {
      name: "Spring Half",
      date: "2027-04-11",
      distanceKm: 21.0975,
      targetMinSec: 5400,
      targetMaxSec: 5700,
    },
    blockWeeks: [],
    adaptations: [],
  });
  yield* send("POST", "/shoes", { brand: "Made", model: "Shoe", customName: "Blue", limitKm: 700 });
  yield* send("POST", "/routes", {
    name: "Loop",
    distanceM: 5000,
    elevationGainM: 10,
    shape: "loop",
    polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
    preference: "trail",
  });
  yield* send("POST", "/stretches", {
    name: "Hill",
    distanceM: 400,
    elevationGainM: 12,
    avgGradePct: 3,
    attempts: [
      {
        runId: "run-1",
        date: "2026-12-18",
        elapsedSeconds: 90,
        averagePowerW: 300,
        averageHeartRateBpm: 160,
      },
      {
        runId: "run-100",
        date: "2026-12-19",
        elapsedSeconds: 95,
        averagePowerW: null,
        averageHeartRateBpm: null,
      },
    ],
  });
  yield* send("PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 2), null));
  yield* send("PUT", "/scheduled-runs/s", runRequest("2026-12-22", null));
  yield* send("PUT", "/scheduled-runs/gone", runRequest("2026-12-24", null));
  yield* send("DELETE", "/scheduled-runs/gone?baseRevision=1", undefined);
  yield* send("PATCH", "/runs/run-1", { isRace: true, note: "Cold", effort: 4 });
  yield* Effect.orDie(
    sql.exec(
      `INSERT OR REPLACE INTO run_step_results (
         run_id, step_index, name, kind, started_at_sec, ended_at_sec,
         actual_duration_sec, actual_distance_m
       ) VALUES ('run-1', 0, 'Work', 'work', 0, 30, 30, 90)`,
    ),
  );
  yield* Effect.orDie(
    sql.exec(
      `INSERT OR REPLACE INTO best_efforts (run_id, distance_m, elapsed_seconds, date)
       VALUES ('run-1', 400, 88.5, '2026-12-18')`,
    ),
  );
  yield* send("POST", "/runs/run-1/trim", { startSec: 5, endSec: 55 });
  yield* Effect.orDie(recordRun(sql, runInput("trashed", "2026-10-01T07:00:00Z")));
  yield* send("DELETE", "/runs/trashed", undefined);
  yield* Effect.orDie(Effect.forEach(OPTIONAL_VALUES, (statement) => sql.exec(statement)));
  return api;
});

const lengthOf = (list: ReadonlyArray<unknown> = []): number => list.length;

/** The number of items in each list of the document. */
const countOf = (document: AccountExportDocument) => ({
  runs: document.runs.length,
  shoes: document.shoes.length,
  routes: document.routes.length,
  stretches: document.stretches.length,
  attempts: Arr.flatMap(document.stretches, ({ attempts }) => attempts).length,
  stepResults: Arr.flatMap(document.runs, ({ stepResults }) => stepResults ?? []).length,
  bestEfforts: Arr.flatMap(document.runs, ({ bestEfforts }) => bestEfforts ?? []).length,
  workouts: lengthOf(document.workouts),
  scheduledRuns: lengthOf(document.scheduledRuns),
  criticalPowerSettings: lengthOf(document.criticalPowerSettings),
  criticalPowerHistory: lengthOf(document.criticalPowerHistory),
  predictions: lengthOf(document.predictions),
});

type ListKey = keyof ReturnType<typeof countOf>;

describe("a manual critical power outside the limits of a write", () => {
  it.effect("shows as none in the settings and in the export", () =>
    Effect.gen(function* () {
      const { call, exported, sql } = yield* openFullAccount;
      yield* Effect.orDie(sql.exec("UPDATE user_settings SET manual_cp_watts = 5"));
      yield* Effect.orDie(sql.exec("UPDATE cp_settings SET manual_cp_watts = 5000"));
      const shown = yield* call("full-token", "GET", "/settings");
      expect(shown.body).toMatchObject({ settings: { cpMode: "manual", manualCpWatts: null } });
      const document = yield* exported;
      expect(document.settings).toMatchObject({ cpMode: "manual", manualCpWatts: null });
      expect(document.criticalPowerSettings).toHaveLength(1);
      expect(document.criticalPowerSettings?.[0]).not.toHaveProperty("manualCpWatts");
    }).pipe(Effect.scoped),
  );
});

describe("the content of the account export", () => {
  it.effect("holds each value that the runner entered or that a run gave", () =>
    Effect.gen(function* () {
      const { exported, sql } = yield* openFullAccount;
      const document = yield* exported;
      expect(document.unreadable).toEqual([]);
      expect(document.settings).toMatchObject({ cpMode: "manual", manualCpWatts: 280 });
      expect(document.criticalPowerSettings).toMatchObject([
        { cpMode: "manual", manualCpWatts: 280 },
      ]);
      const history = yield* Effect.orDie(sql.exec("SELECT run_id FROM cp_history"));
      expect(document.criticalPowerHistory).toHaveLength(history.length);
      expect(history.length).toBeGreaterThan(0);
      expect(document.plan?.goalRace?.name).toBe("Spring Half");
      expect(document.shoes).toHaveLength(1);
      expect(document.routes).toMatchObject([{ name: "Loop", preference: "trail" }]);
      expect(document.stretches[0]?.attempts).toHaveLength(2);
      expect(document.workouts).toHaveLength(1);
      expect(document.scheduledRuns).toHaveLength(1);
      expect(document.removedScheduledRuns).toMatchObject([
        { id: "gone", date: "2026-12-24", workout: { name: "Mine" } },
      ]);
      expect(document.predictions?.length).toBeGreaterThan(0);
      expect(Arr.filter(document.runs, ({ id }) => id === "run-1")).toMatchObject([
        {
          raceChoice: true,
          isRace: true,
          note: "Cold",
          effort: 4,
          durationSec: 50,
          trim: { startSec: 5, endSec: 55 },
          untrimmed: { averagePowerW: 250 },
          stepResults: [{ name: "Work" }],
        },
      ]);
      expect(Arr.some(document.runs, ({ bestEfforts }) => bestEfforts !== undefined)).toBe(true);
    }).pipe(Effect.scoped),
  );

  /** The list that loses an item with a corrupt row of a table. */
  const DOCUMENT_KEYS: Readonly<Record<string, ListKey>> = {
    runs: "runs",
    shoes: "shoes",
    routes: "routes",
    stretches: "stretches",
    stretch_attempts: "attempts",
    run_step_results: "stepResults",
    best_efforts: "bestEfforts",
    workouts: "workouts",
    scheduled_runs: "scheduledRuns",
    cp_settings: "criticalPowerSettings",
    cp_history: "criticalPowerHistory",
    predictions: "predictions",
  };

  /** One corrupt row for each table, and the identifier that the export names. */
  const CORRUPT: ReadonlyArray<{
    readonly table: string;
    readonly set: string;
    readonly id?: string;
  }> = [
    { table: "runs", set: "signature_64 = '{' WHERE id = 'run-1'", id: "run-1" },
    { table: "runs", set: "race_choice = 'maybe' WHERE id = 'run-1'", id: "run-1" },
    { table: "runs", set: "effort = 99 WHERE id = 'run-1'", id: "run-1" },
    { table: "runs", set: "started_at = 9000000000000000 WHERE id = 'run-1'", id: "run-1" },
    {
      table: "runs",
      set: "started_at = -9000000000000000, local_date = NULL WHERE id = 'run-1'",
      id: "run-1",
    },
    { table: "run_step_results", set: "kind = 'jump'", id: "run-1/0" },
    { table: "shoes", set: "default_families = '{'" },
    { table: "routes", set: "control_points = '{'" },
    { table: "routes", set: "preference = 'moon'" },
    { table: "stretches", set: "name = ''" },
    { table: "workouts", set: "document = '{'", id: "w-1" },
    { table: "scheduled_runs", set: "workout_json = '{'", id: "s" },
    { table: "training_plan", set: "goal_race = '{'", id: "1" },
    { table: "training_plan", set: "goal_race = '{}'", id: "1" },
    { table: "training_plan", set: "block_weeks = '{'", id: "1" },
    { table: "user_settings", set: "zone_boundaries_pct = '{'", id: "1" },
    { table: "cp_settings", set: "cp_mode = 'guess'" },
    { table: "routes", set: "name = ''" },
    { table: "stretch_attempts", set: "elapsed_seconds = 0 WHERE run_id = 'run-1'" },
    {
      table: "best_efforts",
      set: "elapsed_seconds = 9e999 WHERE run_id = 'run-100'",
      id: "run-100/3000",
    },
    {
      table: "run_best_powers",
      set: "watts = 9e999 WHERE run_id = 'run-100' AND duration_sec = 300",
      id: "run-100/300",
    },
    {
      table: "predictions",
      set: "range_source = 'moon' WHERE rowid = (SELECT min(rowid) FROM predictions)",
    },
    {
      table: "predictions",
      set: "seconds = 9e999 WHERE rowid = (SELECT min(rowid) FROM predictions)",
    },
    { table: "prediction_state", set: "cp_source = 'moon', computed_at = 1" },
    { table: "cp_history", set: "date = 'today' WHERE run_id = 'run-1'", id: "cp:run-1" },
  ];
  for (const { id, set, table } of CORRUPT) {
    it.effect(`names the corrupt row of ${table} and keeps the rest: ${set}`, () =>
      Effect.gen(function* () {
        const { download, exported, sql } = yield* openFullAccount;
        const before = yield* exported;
        const children = yield* Effect.orDie(
          sql.exec(
            table === "stretches"
              ? "SELECT 'stretch_attempts' AS name, id FROM stretch_attempts"
              : `SELECT 'run_step_results' AS name, run_id || '/' || step_index AS id
               FROM run_step_results WHERE run_id = 'run-1'
             UNION ALL SELECT 'run_best_powers', run_id || '/' || duration_sec
               FROM run_best_powers WHERE run_id = 'run-1'
             UNION ALL SELECT 'best_efforts', run_id || '/' || distance_m
               FROM best_efforts WHERE run_id = 'run-1'`,
          ),
        );
        yield* Effect.orDie(sql.exec(`UPDATE ${table} SET ${set}`));
        const after = yield* exported;
        const [first, ...others] = after.unreadable ?? [];
        // The server computes the state of the predictions again, so the export does not name it.
        expect(first).toEqual(
          table === "prediction_state"
            ? undefined
            : { table, id: id ?? expect.stringMatching(/./u) },
        );
        // The rows that a run or a stretch shows are not in the export without it.
        const lost = Arr.filter(
          Arr.map(children, (row) => ({ table: row["name"], id: row["id"] })),
          () => table === "runs" || table === "stretches",
        );
        expect(new Set(others)).toEqual(new Set(lost));
        const losses = countOf(before);
        for (const key of Rec.keys(losses)) {
          const names = Arr.filter(
            [table, ...Arr.map(lost, (row) => row.table)],
            (name) => typeof name === "string" && DOCUMENT_KEYS[name] === key,
          );
          losses[key] -= names.length;
        }
        expect(countOf(after)).toEqual(losses);
        expect((yield* download(FULL, 0)).files.size).toBe(8 + 2 * 8);
      }).pipe(Effect.scoped),
    );
  }
});

/** The place of a column in the document, or `null` for a column that stays out. */
type Columns = Readonly<Record<string, string | null>>;

/**
 * What the export does with each column. A new column fails the test until it
 * has an entry here. A column with `null` also needs a line in
 * docs/architecture/account-export.md. A path with a dot goes into an object,
 * and into each item of a list.
 */
const EXPORTED_TABLES: Readonly<Record<string, Columns>> = {
  runs: {
    id: "runs.id",
    source_id: "runs.sourceId",
    filename: "runs.filename",
    started_at: "runs.startedAt",
    duration_sec: "runs.durationSec",
    distance_m: "runs.distanceM",
    average_power_w: "runs.averagePowerW",
    max_power_w: "runs.maxPowerW",
    average_heart_rate_bpm: "runs.averageHeartRateBpm",
    max_heart_rate_bpm: "runs.maxHeartRateBpm",
    average_speed_mps: "runs.averageSpeedMps",
    average_cadence_spm: "runs.averageCadenceSpm",
    elevation_gain_m: "runs.elevationGainM",
    stryd_cp_watts: "runs.strydCpWatts",
    load: "runs.load",
    load_base: "runs.loadBase",
    signature_64: "runs.signature64.paceSecPerKm",
    sample_object_key: null,
    sample_sha256: "runs.files.sha256",
    original_object_key: null,
    original_sha256: "runs.files.sha256",
    change_seq: "runs.changeSeq",
    family: "runs.family",
    title: "runs.title",
    shoe_id: "runs.shoeId",
    effort: "runs.effort",
    note: "runs.note",
    surface: "runs.surface",
    decoupling_pct: "runs.decouplingPct",
    efficiency_w_per_bpm: "runs.efficiencyWPerBpm",
    trim_start_sec: "runs.trim.startSec",
    trim_end_sec: "runs.trim.endSec",
    original_duration_sec: "runs.untrimmed.durationSec",
    original_summary_json: "runs.untrimmed.distanceM",
    weather_json: "runs.weather.tempC",
    scheduled_run_id: "runs.scheduledRunId",
    time_zone: "runs.timeZone",
    local_date: "runs.localDate",
    race_choice: "runs.raceChoice",
    power_source: "runs.powerSource",
    load_basis: "runs.loadBasis",
    cp_watts: "runs.cpWatts",
  },
  run_best_powers: {
    run_id: "runs.id",
    duration_sec: "runs.bestPowers.durationSec",
    watts: "runs.bestPowers.watts",
  },
  run_step_results: {
    run_id: "runs.id",
    step_index: "runs.stepResults.stepIndex",
    name: "runs.stepResults.name",
    kind: "runs.stepResults.kind",
    is_lap: "runs.stepResults.isLap",
    started_at_sec: "runs.stepResults.startedAtSec",
    ended_at_sec: "runs.stepResults.endedAtSec",
    actual_duration_sec: "runs.stepResults.actualDurationSec",
    actual_distance_m: "runs.stepResults.actualDistanceM",
    average_power_w: "runs.stepResults.averagePowerW",
    average_heart_rate_bpm: "runs.stepResults.averageHeartRateBpm",
    average_speed_mps: "runs.stepResults.averageSpeedMps",
    planned_duration_sec: "runs.stepResults.plannedDurationSec",
    planned_distance_m: "runs.stepResults.plannedDistanceM",
    planned_min_power_w: "runs.stepResults.plannedMinPowerW",
    planned_max_power_w: "runs.stepResults.plannedMaxPowerW",
    in_target_pct: "runs.stepResults.inTargetPct",
  },
  best_efforts: {
    run_id: "runs.bestEfforts.runId",
    distance_m: "runs.bestEfforts.distanceM",
    elapsed_seconds: "runs.bestEfforts.elapsedSeconds",
    date: "runs.bestEfforts.date",
    avg_power: "runs.bestEfforts.avgPower",
    avg_hr: "runs.bestEfforts.avgHr",
  },
  cp_history: {
    id: null,
    date: "criticalPowerHistory.date",
    run_id: "criticalPowerHistory.runId",
    leveret_cp_watts: "criticalPowerHistory.leveretCpWatts",
    stryd_cp_watts: "criticalPowerHistory.strydCpWatts",
    w_prime_joules: "criticalPowerHistory.wPrimeJoules",
    change_seq: null,
  },
  cp_settings: {
    date: "criticalPowerSettings.date",
    cp_mode: "criticalPowerSettings.cpMode",
    manual_cp_watts: "criticalPowerSettings.manualCpWatts",
    manual_cp_source: "criticalPowerSettings.manualCpSource",
  },
  predictions: {
    date: "predictions.date",
    distance_m: "predictions.distanceM",
    run_id: "predictions.runId",
    started_at: "predictions.startedAt",
    seconds: "predictions.seconds",
    low_seconds: "predictions.lowSeconds",
    high_seconds: "predictions.highSeconds",
    power_watts: "predictions.powerWatts",
    cp_watts: "predictions.cpWatts",
    cp_source: "predictions.cpSource",
    range_source: "predictions.rangeSource",
    riegel_seconds: "predictions.riegelSeconds",
    daniels_seconds: "predictions.danielsSeconds",
    model_version: "predictions.modelVersion",
  },
  user_settings: {
    id: null,
    distance_unit: "settings.distanceUnit",
    power_display: "settings.powerDisplay",
    temp_unit: "settings.tempUnit",
    power_smoothing_sec: "settings.powerSmoothingSec",
    auto_pause_easy: "settings.autoPauseEasy",
    cp_mode: "settings.cpMode",
    manual_cp_watts: "settings.manualCpWatts",
    manual_cp_source: "settings.manualCpSource",
    power_source_mode: "settings.powerSourceMode",
    change_seq: "settings.changeSeq",
    time_zone: "settings.timeZone",
    zone_boundaries_pct: "settings.zoneBoundariesPct",
  },
  training_plan: {
    id: null,
    goal_race: "plan.goalRace.name",
    block_weeks: "plan.blockWeeks",
    adaptations: "plan.adaptations",
    updated_at: "plan.updatedAt",
    change_seq: "plan.changeSeq",
    revision: "plan.revision",
    generation: "plan.generation.course.runDays.longDay",
  },
  workouts: {
    id: "workouts.id",
    name: "workouts.workout.name",
    family: "workouts.workout.family",
    document: "workouts.workout.elements",
    template_id: "workouts.templateId",
    auto_name: "workouts.autoName",
    revision: "workouts.revision",
    created_at: "workouts.createdAt",
    updated_at: "workouts.updatedAt",
    deleted_at: "workouts.deletedAt",
    change_seq: "workouts.changeSeq",
  },
  scheduled_runs: {
    id: "scheduledRuns.id",
    date: "scheduledRuns.date",
    source_json: "scheduledRuns.source.type",
    workout_id: "scheduledRuns.source.workoutId",
    workout_revision: "scheduledRuns.workoutRevision",
    workout_json: "scheduledRuns.workout.elements",
    route_id: "scheduledRuns.routeId",
    status: "scheduledRuns.status",
    run_id: "scheduledRuns.runId",
    revision: "scheduledRuns.revision",
    created_at: "scheduledRuns.createdAt",
    updated_at: "scheduledRuns.updatedAt",
    change_seq: "scheduledRuns.changeSeq",
    origin: "scheduledRuns.origin",
    locked: "scheduledRuns.locked",
    plan_slot: "scheduledRuns.planSlot",
  },
  removed_scheduled_runs: {
    id: "removedScheduledRuns.id",
    date: "removedScheduledRuns.date",
    source_json: "removedScheduledRuns.source.type",
    workout_id: "removedScheduledRuns.source.workoutId",
    workout_revision: "removedScheduledRuns.workoutRevision",
    workout_json: "removedScheduledRuns.workout.elements",
    route_id: "removedScheduledRuns.routeId",
    status: "removedScheduledRuns.status",
    run_id: "removedScheduledRuns.runId",
    revision: "removedScheduledRuns.revision",
    created_at: "removedScheduledRuns.createdAt",
    updated_at: "removedScheduledRuns.updatedAt",
    change_seq: "removedScheduledRuns.changeSeq",
    origin: "removedScheduledRuns.origin",
    locked: "removedScheduledRuns.locked",
    plan_slot: "removedScheduledRuns.planSlot",
    removed_at: "removedScheduledRuns.removedAt",
    day_run_ids: null,
  },
  deleted_runs: {
    id: "trashedRuns.id",
    original_sha256: null,
    original_object_key: null,
    sample_object_key: null,
    deleted_at: "trashedRuns.deletedAt",
    change_seq: "trashedRuns.changeSeq",
    purge_after: "trashedRuns.purgeAfter",
    rows_json: "trashedRuns.distanceM",
    scheduled_revision: null,
    duplicate_ids_json: null,
  },
  shoes: {
    id: "shoes.id",
    brand: "shoes.brand",
    model: "shoes.model",
    custom_name: "shoes.customName",
    starting_km: "shoes.startingKm",
    limit_km: "shoes.limitKm",
    default_families: "shoes.defaultFamilies",
    retired_at: "shoes.retiredAt",
    change_seq: "shoes.changeSeq",
  },
  routes: {
    id: "routes.id",
    name: "routes.name",
    distance_m: "routes.distanceM",
    elevation_gain_m: "routes.elevationGainM",
    shape: "routes.shape",
    surface_breakdown: "routes.surfaceBreakdown",
    waytype_breakdown: "routes.waytypeBreakdown",
    polyline: "routes.polyline",
    change_seq: "routes.changeSeq",
    control_points: "routes.controlPoints",
    watch_polyline: "routes.watchPolyline",
    elevation_profile: "routes.elevation",
    preference: "routes.preference",
  },
  stretches: {
    id: "stretches.id",
    name: "stretches.name",
    route_id: "stretches.routeId",
    distance_m: "stretches.distanceM",
    elevation_gain_m: "stretches.elevationGainM",
    avg_grade_pct: "stretches.avgGradePct",
    change_seq: "stretches.changeSeq",
    line: "stretches.line",
    start_lat: null,
    start_lon: null,
    end_lat: null,
    end_lon: null,
    source_run_id: "stretches.source.runId",
    source_start_sec: "stretches.source.startSec",
    source_end_sec: "stretches.source.endSec",
    elevation_profile: "stretches.elevation",
    archived_at: "stretches.archivedAt",
  },
  stretch_attempts: {
    id: "stretches.attempts.id",
    stretch_id: "stretches.attempts.stretchId",
    run_id: "stretches.attempts.runId",
    date: "stretches.attempts.date",
    elapsed_seconds: "stretches.attempts.elapsedSeconds",
    average_power_w: "stretches.attempts.averagePowerW",
    average_heart_rate_bpm: "stretches.attempts.averageHeartRateBpm",
    efficiency_w_per_bpm: "stretches.attempts.efficiencyWPerBpm",
    start_sec: "stretches.attempts.startSec",
    change_seq: null,
  },
};

/** The tables that stay out of the export. The document tells why. */
const LEFT_OUT_TABLES = [
  "account_deletion",
  "deleted_scheduled_runs",
  "fitness_daily",
  "prediction_state",
  "race_predictions",
  "run_boxes",
  "run_files",
  "store_meta",
  "stretch_matches",
];

/** The values at a path of the document. */
const valuesAt = (value: unknown, path: ReadonlyArray<string>): ReadonlyArray<unknown> => {
  if (Arr.isArray(value) && path.length > 0) {
    return Arr.flatMap(value, (item) => valuesAt(item, path));
  }
  const [key, ...rest] = path;
  if (key === undefined) {
    return value === null || value === undefined ? [] : [value];
  }
  return Predicate.hasProperty(value, key) ? valuesAt(value[key], rest) : [];
};

/** The guide of the export in the documentation. */
const readGuide = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(
    `${import.meta.dirname}/../../../docs/architecture/account-export.md`,
  );
}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

/** The tables of the accounts database. They hold how a person signs in, and no training data. */
const ACCOUNT_TABLES = [
  "account_deletion_queue",
  "account_purges",
  "devices",
  "mcp_audit",
  "mcp_tokens",
  "passkeys",
  "rate_limits",
  "security_events",
  "sessions",
  "users",
  "watch_link_codes",
  "webauthn_challenges",
];

const TABLES = `SELECT name FROM sqlite_master
  WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`;

describe("the tables of an account", () => {
  it.effect("each have a decision for the export", () =>
    Effect.gen(function* () {
      const store = yield* openMemoryStore;
      yield* readSnapshot(store);
      const names = new Set(Arr.map(yield* store.exec(TABLES), ({ name }) => name));
      expect(names).toEqual(new Set([...Rec.keys(EXPORTED_TABLES), ...LEFT_OUT_TABLES]));
      const accounts = yield* openAccountsDb;
      const accountNames = Arr.map(accounts.prepare(TABLES).all(), (row) => row["name"]);
      expect(new Set(accountNames)).toEqual(new Set(ACCOUNT_TABLES));
      const guide = yield* readGuide;
      for (const table of [...Rec.keys(EXPORTED_TABLES), ...LEFT_OUT_TABLES, ...ACCOUNT_TABLES]) {
        expect(guide).toContain(`\`${table}\``);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("each have a decision for each column, and the document holds the exported ones", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openFullAccount;
      const { body } = yield* call(FULL, "GET", EXPORT);
      const guide = yield* readGuide;
      for (const [table, columns] of Rec.toEntries(EXPORTED_TABLES)) {
        const stored = yield* Effect.orDie(
          sql.exec("SELECT name FROM pragma_table_info(?)", [table]),
        );
        expect(new Set(Rec.keys(columns)), table).toEqual(
          new Set(Arr.map(stored, ({ name }) => name)),
        );
        for (const [column, path] of Rec.toEntries(columns)) {
          if (path === null) {
            expect(guide).toContain(`\`${table}.${column}\``);
          } else {
            expect(valuesAt(body, Str.split(".")(path)), `${table}.${column}`).not.toEqual([]);
          }
        }
      }
    }).pipe(Effect.scoped),
  );
});
