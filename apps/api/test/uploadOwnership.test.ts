/**
 * Which files of an upload stay. A file belongs to a run from the moment that
 * the store commits the run, and each upload writes only its own files.
 */
import { InternalError } from "@leveret/contract/Errors";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { orInternal } from "../src/errors/internalError.ts";
import {
  type AccountPurgeBackend,
  enqueueAccountDeletion,
  PURGE_SETTLE_MS,
  runAccountPurge,
} from "../src/account/purge.ts";
import type { ApiBackend } from "../src/http/routes.ts";
import { uploadRun } from "../src/http/runUpload.ts";
import { closeUserStore, refuseWhenClosed } from "../src/userStore/closed.ts";
import {
  closeDueUserStore,
  getAccountDeletion,
  setAccountDeletion,
} from "../src/userStore/entities.ts";
import { releaseUpload } from "../src/userStore/runFiles.ts";
import type { UserStoreSql } from "../src/userStore/schema.ts";
import { getRun, listRuns, purgeUserStoreData, recordRun } from "../src/userStore/store.ts";
import { makeAccountsSql, openAccountsDb } from "./support/accounts.ts";
import { importRequests } from "./support/activities.ts";
import { openPlanApiWith } from "./support/plan.ts";
import { recordingUpload, runInput } from "./support/runs.ts";
import { activeFiles, endTrashTime } from "./support/trash.ts";

const FULL = "full-token";
const WATCH = "watch-token";
const STARTED_AT = Date.parse("2026-12-21T07:00:00Z");
const NOW_MS = Date.parse("2026-12-22T08:00:00Z");
const HOUR_MS = 60 * 60 * 1000;
const RECORDING = "/runs/run-1/recording";
const r2Down = Effect.fail(new InternalError({ message: "R2 is not available." }));

const FitAnswer = Schema.Struct({ runId: Schema.String, deduplicated: Schema.Boolean });

const OwnerRow = Schema.Struct({
  id: Schema.String,
  original_object_key: Schema.String,
  sample_object_key: Schema.String,
});

/** The steps of the backend at which a test lets something else happen. */
type Step = "put" | "commit" | "answer" | "remove";

const openApi = Effect.gen(function* () {
  const objects = new Map<string, Uint8Array>();
  const state = { nowMs: NOW_MS };
  const acts = new Map<Step, Effect.Effect<unknown, InternalError>>();
  /** Runs `act` one time, when a request reaches the step. */
  const at = (step: Step, act: Effect.Effect<unknown, InternalError>): void => {
    acts.set(step, act);
  };
  const reach = (step: Step): Effect.Effect<void, InternalError> =>
    Effect.suspend(() => {
      const act = acts.get(step) ?? Effect.void;
      acts.delete(step);
      return Effect.asVoid(act);
    });
  const adapt = (backend: ApiBackend): ApiBackend => ({
    ...backend,
    putRunObjectCreateOnly: (key, bytes, type) =>
      Effect.andThen(reach("put"), backend.putRunObjectCreateOnly(key, bytes, type)),
    recordRun: (userId, input) =>
      Effect.andThen(
        reach("commit"),
        Effect.tap(backend.recordRun(userId, input), () => reach("answer")),
      ),
    recordWatchRecording: (userId, input) =>
      Effect.andThen(
        reach("commit"),
        Effect.tap(backend.recordWatchRecording(userId, input), () => reach("answer")),
      ),
    deleteRunObject: (key) => Effect.andThen(reach("remove"), backend.deleteRunObject(key)),
  });
  const api = yield* openPlanApiWith({
    objects,
    adapt,
    middleware: (effect) =>
      Effect.provideService(effect, Clock.Clock, {
        currentTimeMillis: Effect.sync(() => state.nowMs),
        currentTimeMillisUnsafe: () => state.nowMs,
        currentTimeNanos: Effect.sync(() => BigInt(state.nowMs) * 1_000_000n),
        currentTimeNanosUnsafe: () => BigInt(state.nowMs) * 1_000_000n,
        monotonicTimeNanos: Effect.sync(() => BigInt(state.nowMs) * 1_000_000n),
        monotonicTimeNanosUnsafe: () => BigInt(state.nowMs) * 1_000_000n,
        sleep: () => Effect.never,
      }),
  });
  const importFit = (startMs: number) =>
    Effect.gen(function* () {
      const body = yield* importRequests(startMs)[0]?.body ?? Effect.void;
      const reply = yield* api.call(FULL, "POST", "/imports/fit", body);
      expect(reply.status).toBe(200);
      return yield* Effect.orDie(Schema.decodeUnknownEffect(FitAnswer)(reply.body));
    });
  return { ...api, objects, state, at, importFit };
});

type Api = Effect.Success<typeof openApi>;

const mapFailure = orInternal("userStore");

/** Each stored run has its two files, and the object store has no other file outside the trash. */
const expectOnlyOwnedFiles = ({ call, objects, sql }: Api, runs: number) =>
  Effect.gen(function* () {
    const rows = yield* Effect.forEach(
      yield* sql.exec("SELECT id, original_object_key, sample_object_key FROM runs"),
      (row) => Effect.orDie(Schema.decodeUnknownEffect(OwnerRow)(row)),
    );
    expect(rows).toHaveLength(runs);
    expect(Arr.sort(yield* activeFiles(sql, objects), Str.Order)).toEqual(
      Arr.sort(
        Arr.flatMap(rows, (row) => [row.original_object_key, row.sample_object_key]),
        Str.Order,
      ),
    );
    for (const { id } of rows) {
      expect((yield* call(FULL, "GET", `/runs/${id}`)).status).toBe(200);
    }
  });

describe("the files of an upload", () => {
  it.effect("stay when a duplicate import removes its files after a delete and a new import", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const first = yield* api.importFit(STARTED_AT);
      // The second file starts 30 seconds later, so it is a duplicate with other bytes.
      let again = first;
      api.at(
        "remove",
        Effect.gen(function* () {
          expect((yield* api.call(FULL, "DELETE", `/runs/${first.runId}`)).status).toBe(200);
          again = yield* api.importFit(STARTED_AT + 30_000);
        }),
      );
      expect(yield* api.importFit(STARTED_AT + 30_000)).toEqual({
        runId: first.runId,
        deduplicated: true,
      });
      expect(again.deduplicated).toBe(false);
      yield* expectOnlyOwnedFiles(api, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("leave nothing of a recording whose second file failed", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const first = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT);
      const other = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT, 240);
      api.at(
        "put",
        Effect.sync(() => api.at("put", r2Down)),
      );
      expect((yield* api.call(WATCH, "PUT", RECORDING, first)).status).toBe(500);
      expect((yield* api.call(WATCH, "PUT", RECORDING, other)).status).toBe(200);
      expect((yield* api.call(WATCH, "PUT", RECORDING, first)).status).toBe(409);
      yield* expectOnlyOwnedFiles(api, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("go at a later upload when the first cleanup failed too", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const upload = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT);
      api.at(
        "put",
        Effect.sync(() => api.at("put", r2Down)),
      );
      api.at("remove", r2Down);
      expect((yield* api.call(WATCH, "PUT", RECORDING, upload)).status).toBe(500);
      expect(api.objects.size).toBe(1);
      api.state.nowMs += 2 * HOUR_MS;
      expect((yield* api.call(WATCH, "PUT", RECORDING, upload)).status).toBe(200);
      yield* expectOnlyOwnedFiles(api, 1);
      expect(yield* api.sql.exec("SELECT DISTINCT state FROM run_files")).toEqual([
        { state: "kept" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "are refused when the commit comes after the upload was stopped, and a retry works",
    () =>
      Effect.gen(function* () {
        const api = yield* openApi;
        const upload = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT);
        // The upload stops and its files go, while its commit is still on the way to the store.
        api.at(
          "commit",
          Effect.gen(function* () {
            const keys = [...api.objects.keys()];
            expect(keys).toHaveLength(2);
            expect(yield* mapFailure(releaseUpload(api.sql, keys))).toEqual(keys);
            api.objects.clear();
          }),
        );
        expect((yield* api.call(WATCH, "PUT", RECORDING, upload)).status).toBe(500);
        yield* expectOnlyOwnedFiles(api, 0);
        expect(yield* api.call(WATCH, "PUT", RECORDING, upload)).toMatchObject({
          status: 200,
          body: { deduplicated: false },
        });
        yield* expectOnlyOwnedFiles(api, 1);
      }).pipe(Effect.scoped),
  );

  it.effect("stay when another upload starts and ends before their commit", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const upload = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT);
      api.at("commit", api.importFit(STARTED_AT + 5 * HOUR_MS));
      expect((yield* api.call(WATCH, "PUT", RECORDING, upload)).status).toBe(200);
      yield* expectOnlyOwnedFiles(api, 2);
    }).pipe(Effect.scoped),
  );

  for (const isListed of [true, false]) {
    it.effect(`go at a later upload when a purge failed, with a list of files: ${isListed}`, () =>
      Effect.gen(function* () {
        const api = yield* openApi;
        const { runId } = yield* api.importFit(STARTED_AT);
        if (!isListed) {
          // A run from before version 13 of the store has no row for its files.
          yield* api.sql.exec("DELETE FROM run_files");
        }
        expect((yield* api.call(FULL, "DELETE", `/runs/${runId}`)).status).toBe(200);
        yield* endTrashTime(api.sql);
        api.at("remove", r2Down);
        expect((yield* api.call(FULL, "POST", "/trash/runs/purge")).status).toBe(200);
        // The object store kept only the file whose removal failed.
        expect(api.objects.size).toBe(1);
        yield* api.importFit(STARTED_AT + 5 * HOUR_MS);
        yield* expectOnlyOwnedFiles(api, 1);
      }).pipe(Effect.scoped),
    );
  }

  it.effect("are written in a time that ends well before the purge deletes the files", () =>
    Effect.gen(function* () {
      const released: Array<ReadonlyArray<string>> = [];
      const file = { bytes: Uint8Array.of(1), sha256: "1" };
      const upload = yield* uploadRun(
        {
          putRunObjectCreateOnly: () => Effect.never,
          deleteRunObject: () => Effect.void,
          openUpload: () => Effect.succeed([]),
          releaseUpload: (_userId, keys) =>
            Effect.sync(() => {
              released.push(keys);
              return keys;
            }),
          forgetFiles: () => Effect.void,
        },
        "user-1",
        "run-1",
        { original: { ...file, extension: "fit" }, samples: file },
        () => Effect.succeed("created"),
        () => true,
      ).pipe(Effect.exit, Effect.forkChild);
      yield* TestClock.adjust(PURGE_SETTLE_MS - 5 * 60 * 1000);
      expect(upload.pollUnsafe()).toMatchObject({ _tag: "Success", value: { _tag: "Failure" } });
      expect(released).toHaveLength(1);
    }),
  );

  it.effect("go with a deleted run whose keys are from before the list of files", () =>
    Effect.gen(function* () {
      const { call, objects, open, sql } = yield* openApi;
      const input = runInput("run-1", "2026-12-21T07:00:00Z");
      objects.set(input.originalObjectKey, Uint8Array.of(1));
      objects.set(input.sampleObjectKey, Uint8Array.of(2));
      yield* recordRun(sql, input);
      expect((yield* open(FULL, "/runs/run-1/export")).status).toBe(200);
      expect((yield* call(FULL, "DELETE", "/runs/run-1")).status).toBe(200);
      expect(objects.size).toBe(2);
      yield* endTrashTime(sql);
      yield* call(FULL, "POST", "/trash/runs/purge");
      expect(objects.size).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("are refused when the commit comes after the time of the cleanup", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const upload = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT);
      api.at(
        "commit",
        Effect.gen(function* () {
          api.state.nowMs += 2 * HOUR_MS;
          yield* api.importFit(STARTED_AT + 5 * HOUR_MS);
        }),
      );
      expect((yield* api.call(WATCH, "PUT", RECORDING, upload)).status).toBe(500);
      yield* expectOnlyOwnedFiles(api, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("belong to one of two recordings with one identifier", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const first = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT);
      const other = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT, 240);
      api.at(
        "commit",
        Effect.map(api.call(WATCH, "PUT", RECORDING, other), ({ status }) =>
          expect(status).toBe(200),
        ),
      );
      expect((yield* api.call(WATCH, "PUT", RECORDING, first)).status).toBe(409);
      yield* expectOnlyOwnedFiles(api, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("stay when the answer of the commit is lost, and the replay keeps them", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const upload = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT);
      api.at("answer", Effect.fail(new InternalError({ message: "The answer is lost." })));
      expect((yield* api.call(WATCH, "PUT", RECORDING, upload)).status).toBe(500);
      yield* expectOnlyOwnedFiles(api, 1);
      const keys = [...api.objects.keys()];
      expect(yield* api.call(WATCH, "PUT", RECORDING, upload)).toMatchObject({
        status: 200,
        body: { deduplicated: true },
      });
      expect([...api.objects.keys()]).toEqual(keys);
    }).pipe(Effect.scoped),
  );
});

/** Schedules the deletion of `user-1` and gives the purge runs around its end. */
const openPurge = (sql: UserStoreSql, objects: Map<string, Uint8Array>) =>
  Effect.gen(function* () {
    const accounts = makeAccountsSql(yield* openAccountsDb);
    const backend: AccountPurgeBackend = {
      sql: accounts,
      getAccountDeletion: () => mapFailure(getAccountDeletion(sql)),
      closeDueUserStore: (_userId, nowMs) => mapFailure(closeDueUserStore(sql, nowMs)),
      purgeUserStore: () => mapFailure(purgeUserStoreData(sql)),
      listObjectKeys: (prefix) =>
        Effect.sync(() => Arr.filter([...objects.keys()], Str.startsWith(prefix))),
      deleteObjects: (keys) =>
        Effect.sync(() => {
          for (const key of keys) {
            objects.delete(key);
          }
        }),
    };
    const purge = mapFailure(
      Effect.gen(function* () {
        yield* setAccountDeletion(sql, NOW_MS, NOW_MS);
        yield* enqueueAccountDeletion(accounts, "user-1", NOW_MS, NOW_MS);
        expect((yield* runAccountPurge(backend, NOW_MS)).claimed).toEqual(["user-1"]);
        const report = yield* runAccountPurge(backend, NOW_MS + PURGE_SETTLE_MS);
        expect(report.purged).toEqual(["user-1"]);
      }),
    );
    return { purge };
  });

describe("an upload that resumes after the purge of its account", () => {
  for (const step of ["put", "commit"] as const) {
    it.effect(`leaves no run and no file when it stopped before its ${step}`, () =>
      Effect.gen(function* () {
        const api = yield* openApi;
        yield* api.importFit(STARTED_AT - 24 * HOUR_MS);
        const { purge } = yield* openPurge(api.sql, api.objects);
        const upload = yield* recordingUpload("run-1", "sr.none.1", STARTED_AT);
        api.at(step, purge);
        expect((yield* api.call(WATCH, "PUT", RECORDING, upload)).status).toBe(500);
        expect([...api.objects.keys()]).toEqual([]);
        expect((yield* api.call(WATCH, "PUT", RECORDING, upload)).status).toBe(500);
        expect([...api.objects.keys()]).toEqual([]);
      }).pipe(Effect.scoped),
    );
  }

  it.effect("finds a store that answers no call and stays as it is", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { runId } = yield* api.importFit(STARTED_AT);
      const runPath = `/runs/${runId}`;
      const dump = Effect.forEach(
        ["predictions", "prediction_state", "runs", "run_files", "store_meta"],
        (table) => api.sql.exec(`SELECT * FROM ${table}`),
      );
      yield* closeUserStore(api.sql, NOW_MS);
      const closed = yield* dump;
      const calls = [
        ["GET", "/prediction"],
        ["GET", "/runs"],
        ["GET", runPath],
        ["GET", "/records"],
        ["GET", "/fitness"],
        ["GET", "/shoes"],
        ["GET", "/routes"],
        ["GET", "/stretches"],
        ["GET", "/settings"],
        ["GET", "/workouts"],
        ["GET", "/scheduled-runs?from=2026-12-01&to=2026-12-31"],
        ["GET", "/plan"],
        ["GET", "/account/export"],
        ["GET", "/account/export/archives"],
        ["PATCH", runPath, { note: "Late" }],
        ["PATCH", "/settings", { distanceUnit: "mi" }],
        ["POST", "/shoes", { brand: "Made", model: "Late" }],
        ["DELETE", runPath],
      ] as const;
      for (const [method, path, body] of calls) {
        expect((yield* api.call(FULL, method, path, body)).status, `${method} ${path}`).toBe(500);
      }
      expect(yield* dump).toEqual(closed);
    }).pipe(Effect.scoped),
  );

  it.effect("finds a store that stays closed and holds only the time of the close", () =>
    Effect.gen(function* () {
      const { objects, sql } = yield* openApi;
      const { purge } = yield* openPurge(sql, objects);
      yield* purge;
      const store = refuseWhenClosed(sql);
      for (const read of [
        Effect.asVoid(listRuns(store)),
        Effect.asVoid(getRun(store, "run-1")),
        Effect.asVoid(getAccountDeletion(store)),
      ]) {
        expect((yield* Effect.flip(read)).message).toContain("closed");
      }
      expect(yield* sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([
        { name: "store_meta" },
      ]);
      expect(yield* sql.exec("SELECT key, value FROM store_meta")).toEqual([
        { key: "closed_at", value: NOW_MS },
      ]);
      expect(yield* purgeUserStoreData(sql)).toEqual({ runs: 0 });
      expect(yield* closeUserStore(sql, NOW_MS + 1)).toBe(NOW_MS);
    }).pipe(Effect.scoped),
  );
});
