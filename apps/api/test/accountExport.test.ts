/** The account export: its JSON document, its archives, and what it leaves out. */
import { AccountExportDocument } from "@leveret/contract/Account";
import { ExportArchivesDocument } from "@leveret/contract/AccountExport";
import { InternalError } from "@leveret/contract/Errors";
import { COLUMN_SPECS, sha256Hex } from "@leveret/ingest/ColumnCodec";
import { readZipEntries, readZipEntry, zipSourceFromBytes } from "@leveret/ingest/Zip";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { ARCHIVE_LIMITS, runFiles, splitRuns } from "../src/account/exportFiles.ts";
import { readSnapshot, recordRun } from "../src/userStore/store.ts";
import type { UserStoreSql } from "../src/userStore/schema.ts";
import { importRequests } from "./support/activities.ts";
import { openAccountsDb } from "./support/accounts.ts";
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
    const exported = Effect.gen(function* () {
      const reply = yield* api.call(FULL, "GET", EXPORT);
      expect(reply.status).toBe(200);
      return yield* Effect.orDie(Schema.decodeUnknownEffect(AccountExportDocument)(reply.body));
    });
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
    return { ...api, objects, exported, archives, download };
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
      expect(archive.files.size).toBe(7);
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
              objects.set(input.originalObjectKey, Uint8Array.of(1));
              objects.set(input.sampleObjectKey, Uint8Array.of(2));
              return insertRun(sql, input);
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
      ]);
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

  it.effect("leaves out a file that the object store does not have", () =>
    Effect.gen(function* () {
      const { call, download, exported, objects } = yield* openApi();
      yield* addThreeRuns(call);
      objects.delete(Arr.filter([...objects.keys()], Str.endsWith(".lvrr"))[0] ?? "");
      const run = Arr.filter((yield* exported).runs, ({ id }) => id === "run-1")[0];
      expect(Arr.map(run?.files ?? [], ({ kind }) => kind)).toEqual(["samples"]);
      const { files } = yield* download(FULL, 0);
      expect(files.has("runs/run-1/samples.bin")).toBe(true);
      expect(files.has("runs/run-1/original.lvrr")).toBe(false);
    }).pipe(Effect.scoped),
  );

  for (const [name, answer] of [
    ["fails", Effect.fail(new InternalError({ message: "R2 is not available." }))],
    ["does not find an object of the list", Effect.succeed(null)],
  ] as const) {
    it.effect(`breaks the download when the object store ${name} half way`, () =>
      Effect.gen(function* () {
        let reads = 0;
        const { call, open } = yield* openApi((backend) => ({
          ...backend,
          getRunObject: (key) =>
            Effect.suspend(() => {
              reads += 1;
              return reads === 4 ? answer : backend.getRunObject(key);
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
  }

  it.effect("refuses a watch session and an unknown token", () =>
    Effect.gen(function* () {
      const { call, open } = yield* openApi();
      yield* addThreeRuns(call);
      for (const path of [EXPORT, ARCHIVES, filesPath(0)]) {
        expect((yield* open(WATCH, path)).status, path).toBe(403);
        expect((yield* open("lvt_mcp-token", path)).status, path).toBe(401);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("never gives a file of another account, also not with its run identifier or key", () =>
    Effect.gen(function* () {
      const { archives, call, download, objects, open, otherSql } = yield* openApi();
      yield* addThreeRuns(call);
      expect((yield* open(OTHER, filesPath(0))).status).toBe(404);
      const [stolen = ""] = Arr.filter([...objects.keys()], Str.endsWith(".lvrr"));
      const input = runInput("run-1", "2026-12-18T07:00:00Z", {
        originalObjectKey: stolen,
        sampleObjectKey: "user-2/runs/run-1/own.bin",
      });
      objects.set(input.sampleObjectKey, Uint8Array.of(9));
      yield* Effect.orDie(recordRun(otherSql, input));
      expect((yield* archives(OTHER)).archives).toHaveLength(1);
      const { files } = yield* download(OTHER, 0);
      expect([...files.keys()]).toEqual(["README.txt", "runs/run-1/samples.bin"]);
      expect(files.get("runs/run-1/samples.bin")).toEqual(Uint8Array.of(9));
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

describe("the parts of the archives", () => {
  const stored = (count: number, bytes: number) => {
    const objects = Arr.map(Arr.range(1, count), (index) => ({
      runId: `r-${index}`,
      startedAt: index,
      originalObjectKey: `u/runs/r-${index}/o.fit`,
      originalSha256: "o",
      originalBytes: null,
      sampleBytes: null,
      sampleObjectKey: `u/runs/r-${index}/s.bin`,
      sampleSha256: "s",
    }));
    const sizes = new Map(
      Arr.flatMap(objects, (run) => [
        [run.originalObjectKey, bytes] as const,
        [run.sampleObjectKey, 0] as const,
      ]),
    );
    return runFiles(objects, sizes);
  };
  const lengths = (count: number, bytes: number, limits: { runs: number; bytes: number }) =>
    Arr.map(splitRuns(stored(count, bytes), limits), (part) => part.length);

  it("splits by the number of runs and by bytes, and keeps a run in one part", () => {
    expect(lengths(5, 1, { runs: 2, bytes: 100 })).toEqual([2, 2, 1]);
    expect(lengths(5, 40, { runs: 10, bytes: 100 })).toEqual([2, 2, 1]);
    expect(lengths(2, 400, { runs: 10, bytes: 100 })).toEqual([1, 1]);
  });

  it("keeps each run identifier inside the folder of the runs", () => {
    const names = Arr.map(["..", "a/../b", "ü"], (runId) => {
      const [run] = stored(1, 1);
      const [found] = runFiles(
        [
          {
            runId,
            startedAt: 0,
            originalObjectKey: "k.fit",
            originalSha256: "o",
            originalBytes: null,
            sampleBytes: null,
            sampleObjectKey: "none",
            sampleSha256: "s",
          },
        ],
        new Map([["k.fit", run?.files.length ?? 0]]),
      );
      return found?.files[0]?.name;
    });
    expect(names).toEqual([
      "runs/%2E%2E/original.fit",
      "runs/a%2F..%2Fb/original.fit",
      "runs/%C3%BC/original.fit",
    ]);
  });
});

/** An account with a row in each table that the export reads. */
const openFullAccount = Effect.gen(function* () {
  const api = yield* openApi();
  const { call, sql } = api;
  yield* addThreeRuns(call);
  // These runs give a prediction. The object store does not have their files.
  yield* recordAll(
    sql,
    Arr.map(Arr.range(100, 107), (index) => seasonRun(index)),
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
  yield* send("POST", "/shoes", { brand: "Made", model: "Shoe" });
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
    ],
  });
  yield* send("PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 2), null));
  yield* send("PUT", "/scheduled-runs/s", runRequest("2026-12-22", null));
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
  return api;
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
      expect(document.stretches[0]?.attempts).toHaveLength(1);
      expect(document.workouts).toHaveLength(1);
      expect(document.scheduledRuns).toHaveLength(1);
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

  /** One corrupt row for each table, and the identifier that the export names. */
  const CORRUPT: ReadonlyArray<{
    readonly table: string;
    readonly set: string;
    readonly id?: string;
  }> = [
    { table: "runs", set: "signature_64 = '{' WHERE id = 'run-1'", id: "run-1" },
    { table: "runs", set: "race_choice = 'maybe' WHERE id = 'run-1'", id: "run-1" },
    { table: "runs", set: "effort = 99 WHERE id = 'run-1'", id: "run-1" },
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
    { table: "cp_history", set: "date = 'today' WHERE run_id = 'run-1'", id: "cp:run-1" },
  ];
  for (const { id, set, table } of CORRUPT) {
    it.effect(`names the corrupt row of ${table} and keeps the rest: ${set}`, () =>
      Effect.gen(function* () {
        const { download, exported, sql } = yield* openFullAccount;
        const before = yield* exported;
        yield* Effect.orDie(sql.exec(`UPDATE ${table} SET ${set}`));
        const after = yield* exported;
        const [first, ...others] = after.unreadable ?? [];
        expect(first).toMatchObject({ table, ...(id === undefined ? {} : { id }) });
        // The steps of a run that does not read are not in the export.
        expect(others).toEqual(
          table === "runs" ? [{ table: "run_step_results", id: "run-1/0" }] : [],
        );
        expect(after.runs).toHaveLength(before.runs.length - (table === "runs" ? 1 : 0));
        expect((yield* download(FULL, 0)).files.size).toBe(7);
      }).pipe(Effect.scoped),
    );
  }
});

/**
 * What the export does with each table. A new table fails the test until it
 * has an entry here and in docs/architecture/account-export.md.
 */
const USER_TABLES = {
  exported: [
    "best_efforts",
    "cp_history",
    "cp_settings",
    "predictions",
    "routes",
    "run_best_powers",
    "run_step_results",
    "runs",
    "scheduled_runs",
    "shoes",
    "stretch_attempts",
    "stretches",
    "training_plan",
    "user_settings",
    "workouts",
  ],
  derived: ["fitness_daily", "prediction_state", "race_predictions"],
  internal: [
    "account_deletion",
    "deleted_runs",
    "deleted_scheduled_runs",
    "run_files",
    "store_meta",
  ],
};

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
      expect(names).toEqual(
        new Set([...USER_TABLES.exported, ...USER_TABLES.derived, ...USER_TABLES.internal]),
      );
      const accounts = yield* openAccountsDb;
      const accountNames = Arr.map(accounts.prepare(TABLES).all(), (row) => row["name"]);
      expect(new Set(accountNames)).toEqual(new Set(ACCOUNT_TABLES));
    }).pipe(Effect.scoped),
  );
});
