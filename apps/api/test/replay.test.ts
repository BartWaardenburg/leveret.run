import type { UploadRecordingRequest } from "@leveret/contract/Recording";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { ApiBackend } from "../src/http/routes.ts";
import type { UserStoreSql } from "../src/userStore/schema.ts";
import {
  deleteRun,
  getRun,
  purgeUserStoreData,
  readSnapshot,
  recordRun,
} from "../src/userStore/store.ts";
import { openPlanApiWith, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { recordingUpload, runInput } from "./support/runs.ts";
import { openMemoryStore } from "./support/userStore.ts";

const FULL = "full-token";
const WATCH = "watch-token";
const STARTED_AT = Date.parse("2026-12-21T07:00:00Z");
const RUN = "/runs/run-1";
const RECORDING = `${RUN}/recording`;

/** The API with the saved workout `w-1` and the scheduled runs `s` and `t`, and its R2 objects. */
const openPlannedApi = (adapt?: (backend: ApiBackend, sql: UserStoreSql) => ApiBackend) =>
  Effect.gen(function* () {
    const objects = new Map<string, Uint8Array>();
    const api = yield* openPlanApiWith({ objects, ...(adapt === undefined ? {} : { adapt }) });
    const put = (path: string, body: unknown) =>
      Effect.map(api.call(FULL, "PUT", path, body), (reply) => expect(reply.status).toBe(200));
    yield* put("/workouts/w-1", workoutRequest(repeatWorkout("w-1", 2), null));
    yield* put("/scheduled-runs/s", runRequest("2026-12-21", null));
    yield* put("/scheduled-runs/t", runRequest("2026-12-21", null));
    return { ...api, objects, put };
  });

/** The rows that an ingest writes, and the state of the plan. */
const storedRows = (sql: UserStoreSql) =>
  Effect.all({
    runs: sql.exec("SELECT id FROM runs"),
    bestPowers: sql.exec("SELECT run_id FROM run_best_powers"),
    bestEfforts: sql.exec("SELECT run_id FROM best_efforts"),
    steps: sql.exec("SELECT run_id FROM run_step_results"),
    cpHistory: sql.exec("SELECT run_id FROM cp_history"),
    attempts: sql.exec("SELECT run_id FROM stretch_attempts"),
    linked: sql.exec("SELECT id FROM scheduled_runs WHERE run_id IS NOT NULL OR status = 'done'"),
  });

const NOTHING = {
  runs: [],
  bestPowers: [],
  bestEfforts: [],
  steps: [],
  cpHistory: [],
  attempts: [],
  linked: [],
};

describe("a delete of an unknown scheduled run", () => {
  it.effect("closes the identifier, so a repeat removes no later run", () =>
    Effect.gen(function* () {
      const { call, sql } = yield* openPlannedApi();
      const remove = call(FULL, "DELETE", "/scheduled-runs/never?baseRevision=1");
      const first = yield* remove;
      expect(first.status).toBe(200);
      const create = runRequest("2026-12-22", null);
      expect((yield* call(FULL, "PUT", "/scheduled-runs/never", create)).status).toBe(409);
      const before = yield* readSnapshot(sql);
      expect(yield* remove).toEqual(first);
      expect(yield* readSnapshot(sql)).toEqual(before);
    }).pipe(Effect.scoped),
  );
});

describe("a recording of a deleted run", () => {
  it.effect("writes nothing with the same bytes and gives the receipt of a stored run", () =>
    Effect.gen(function* () {
      const { call, objects, sql } = yield* openPlannedApi();
      const upload = yield* recordingUpload("run-1", "sr.s.1", STARTED_AT);
      expect((yield* call(WATCH, "PUT", RECORDING, upload)).status).toBe(200);
      expect(objects.size).toBe(2);
      expect((yield* call(FULL, "DELETE", RUN)).status).toBe(200);
      expect(objects.size).toBe(0);
      const before = yield* readSnapshot(sql);
      for (const token of [WATCH, FULL]) {
        expect(yield* call(token, "PUT", RECORDING, upload)).toEqual({
          status: 200,
          body: { version: 1, runId: "run-1", sha256: upload.sha256, deduplicated: true },
        });
      }
      expect((yield* call(FULL, "GET", RUN)).status).toBe(404);
      expect(yield* storedRows(sql)).toEqual(NOTHING);
      expect(yield* readSnapshot(sql)).toEqual(before);
      expect(objects.size).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("conflicts with other bytes and writes nothing", () =>
    Effect.gen(function* () {
      const { call, objects, sql } = yield* openPlannedApi();
      const upload = yield* recordingUpload("run-1", "sr.s.1", STARTED_AT);
      yield* call(WATCH, "PUT", RECORDING, upload);
      yield* call(FULL, "DELETE", RUN);
      const other = yield* recordingUpload("run-1", "sr.s.1", STARTED_AT, 240);
      expect((yield* call(WATCH, "PUT", RECORDING, other)).status).toBe(409);
      expect(yield* storedRows(sql)).toEqual(NOTHING);
      expect(objects.size).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("links no scheduled run after the runner moved the link", () =>
    Effect.gen(function* () {
      const { call, put, sql } = yield* openPlannedApi();
      const upload = yield* recordingUpload("run-1", "sr.s.1", STARTED_AT);
      yield* call(WATCH, "PUT", RECORDING, upload);
      yield* put("/scheduled-runs/s", runRequest("2026-12-21", 2, { link: { type: "none" } }));
      yield* put(
        "/scheduled-runs/t",
        runRequest("2026-12-21", 1, { link: { type: "run", runId: "run-1" } }),
      );
      yield* call(FULL, "DELETE", RUN);
      yield* call(WATCH, "PUT", RECORDING, upload);
      expect(yield* storedRows(sql)).toEqual(NOTHING);
    }).pipe(Effect.scoped),
  );

  /** Uploads `outer`. Between its R2 writes and its store write, `inner` arrives and the runner deletes it. */
  const uploadAroundDelete = (outer: UploadRecordingRequest, inner: UploadRecordingRequest) =>
    Effect.gen(function* () {
      let act: Effect.Effect<unknown> | null = null;
      const api = yield* openPlannedApi((backend) => ({
        ...backend,
        recordWatchRecording: (userId, input) =>
          Effect.suspend(() => {
            const pending = act ?? Effect.void;
            act = null;
            return Effect.andThen(pending, backend.recordWatchRecording(userId, input));
          }),
      }));
      act = Effect.gen(function* () {
        expect((yield* api.call(WATCH, "PUT", RECORDING, inner)).status).toBe(200);
        expect((yield* api.call(FULL, "DELETE", RUN)).status).toBe(200);
      });
      const reply = yield* api.call(WATCH, "PUT", RECORDING, outer);
      expect(yield* storedRows(api.sql)).toEqual(NOTHING);
      expect([...api.objects.keys()]).toEqual([]);
      return reply;
    });

  it.effect("leaves no object when the delete lands during the upload", () =>
    Effect.gen(function* () {
      const upload = yield* recordingUpload("run-1", "sr.s.1", STARTED_AT);
      const other = yield* recordingUpload("run-1", "sr.s.1", STARTED_AT, 240);
      expect(yield* uploadAroundDelete(upload, upload)).toMatchObject({
        status: 200,
        body: { deduplicated: true },
      });
      expect((yield* uploadAroundDelete(other, upload)).status).toBe(409);
    }).pipe(Effect.scoped),
  );
});

describe("an import of a deleted run", () => {
  it.effect("creates the run again without a plan link, and a second delete works", () =>
    Effect.gen(function* () {
      const { call, put, sql } = yield* openPlannedApi();
      const input = runInput("run-1", "2026-12-21T07:00:00Z");
      const imported = Effect.orDie(recordRun(sql, input));
      yield* imported;
      yield* put(
        "/scheduled-runs/s",
        runRequest("2026-12-21", 1, { link: { type: "run", runId: "run-1" } }),
      );
      expect((yield* call(FULL, "DELETE", RUN)).status).toBe(200);
      expect(yield* imported).toMatchObject({ runId: "run-1", deduplicated: false });
      expect((yield* Effect.orDie(getRun(sql, "run-1")))?.scheduledRunId).toBeNull();
      expect((yield* storedRows(sql)).linked).toEqual([]);
      expect((yield* call(FULL, "DELETE", RUN)).status).toBe(200);
      expect((yield* storedRows(sql)).runs).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves nothing after the purge", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordRun(sql, runInput("run-1", "2026-12-21T07:00:00Z"));
      yield* deleteRun(sql, "run-1");
      yield* purgeUserStoreData(sql);
      expect(yield* sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
