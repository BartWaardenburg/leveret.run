/**
 * An import after a delete of its run. The deleted identifier stays closed, so
 * a late step or a repeat of the old delete never reaches the new run.
 */
import { InternalError } from "@leveret/contract/Errors";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { ApiBackend } from "../src/http/routes.ts";
import { readSnapshot } from "../src/userStore/store.ts";
import { importRequests } from "./support/activities.ts";
import { openPlanApiWith, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { activeFiles, endTrashTime } from "./support/trash.ts";

const FULL = "full-token";
const STARTED_AT = Date.parse("2026-12-21T07:00:00Z");

/** The answers of both import endpoints. */
const FitAnswer = Schema.Struct({ runId: Schema.String, deduplicated: Schema.Boolean });
const StravaAnswer = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({ status: Schema.String, runId: Schema.NullOr(Schema.String) }),
  ),
});
const ImportAnswer = Schema.Union([FitAnswer, StravaAnswer]);

/** What the test puts at a step of the backend. */
interface Hooks {
  beforeRecord: Effect.Effect<unknown>;
  afterDelete: Effect.Effect<unknown>;
  objectDeletesFail: boolean;
}

const withHooks =
  (hooks: Hooks) =>
  (backend: ApiBackend): ApiBackend => ({
    ...backend,
    recordRun: (userId, input) =>
      Effect.andThen(
        Effect.suspend(() => hooks.beforeRecord),
        backend.recordRun(userId, input),
      ),
    trashRun: (userId, runId, base) =>
      Effect.tap(backend.trashRun(userId, runId, base), () =>
        Effect.suspend(() => hooks.afterDelete),
      ),
    deleteRunObject: (key) =>
      Effect.suspend(() =>
        hooks.objectDeletesFail
          ? Effect.fail(new InternalError({ message: "R2 is not available." }))
          : backend.deleteRunObject(key),
      ),
  });

for (const { body, name, path } of importRequests(STARTED_AT)) {
  /** The API and the calls of one runner that imports and deletes one activity. */
  const open = Effect.gen(function* () {
    const objects = new Map<string, Uint8Array>();
    const hooks: Hooks = {
      beforeRecord: Effect.void,
      afterDelete: Effect.void,
      objectDeletesFail: false,
    };
    const { call, sql } = yield* openPlanApiWith({ objects, adapt: withHooks(hooks) });
    const send = Effect.flatMap(body, (request) => call(FULL, "POST", path, request));
    const importRun = Effect.gen(function* () {
      const reply = yield* send;
      expect(reply.status).toBe(200);
      const answer = yield* Effect.orDie(Schema.decodeUnknownEffect(ImportAnswer)(reply.body));
      if ("runId" in answer) {
        return { runId: answer.runId, created: !answer.deduplicated };
      }
      const [result] = answer.results;
      return { runId: result?.runId ?? "", created: result?.status === "imported" };
    });
    const remove = (runId: string) => call(FULL, "DELETE", `/runs/${runId}`);
    const detailStatus = (runId: string) =>
      Effect.map(call(FULL, "GET", `/runs/${runId}`), ({ status }) => status);
    const runIds = Effect.map(
      sql.exec("SELECT id FROM runs"),
      Arr.map(({ id }) => id),
    );
    /** Runs `act` one time at the hook, also when `act` reaches the same hook. */
    const once = (hook: "beforeRecord" | "afterDelete", act: Effect.Effect<unknown>): void => {
      hooks[hook] = Effect.suspend(() => {
        hooks[hook] = Effect.void;
        return act;
      });
    };
    const files = activeFiles(sql, objects);
    return { call, detailStatus, files, hooks, importRun, once, remove, runIds, send, sql };
  });

  describe(`an import of ${name} after a delete`, () => {
    it.effect("keeps its samples when it lands before the delete removes the objects", () =>
      Effect.gen(function* () {
        const { detailStatus, importRun, files, once, remove, runIds } = yield* open;
        const first = yield* importRun;
        let second = first;
        once(
          "afterDelete",
          Effect.map(importRun, (run) => {
            second = run;
          }),
        );
        expect((yield* remove(first.runId)).status).toBe(200);
        expect(second.created).toBe(true);
        expect(yield* detailStatus(second.runId)).toBe(200);
        expect(second.runId).not.toBe(first.runId);
        expect(yield* files).toHaveLength(2);
        expect(yield* importRun).toEqual({ runId: second.runId, created: false });
        expect(yield* runIds).toEqual([second.runId]);
      }).pipe(Effect.scoped),
    );

    it.effect("keeps its run, objects and plan link after a repeat of the old delete", () =>
      Effect.gen(function* () {
        const { call, detailStatus, importRun, files, remove, sql } = yield* open;
        yield* call(FULL, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 2), null));
        yield* call(FULL, "PUT", "/scheduled-runs/s", runRequest("2026-12-21", null));
        const { runId } = yield* importRun;
        const answer = yield* remove(runId);
        const second = yield* importRun;
        const link = { type: "run" as const, runId: second.runId };
        const linked = yield* call(
          FULL,
          "PUT",
          "/scheduled-runs/s",
          runRequest("2026-12-21", 1, { link }),
        );
        expect(linked.status).toBe(200);
        const before = yield* readSnapshot(sql);
        expect(yield* remove(runId)).toEqual(answer);
        expect(answer.status).toBe(200);
        expect(yield* readSnapshot(sql)).toEqual(before);
        expect(yield* detailStatus(second.runId)).toBe(200);
        expect(yield* files).toHaveLength(2);
        expect(yield* sql.exec("SELECT status, run_id FROM scheduled_runs")).toEqual([
          { status: "done", run_id: second.runId },
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("makes one readable run of two imports at the same time", () =>
      Effect.gen(function* () {
        const { detailStatus, hooks, importRun, files, remove, runIds } = yield* open;
        const first = yield* importRun;
        yield* remove(first.runId);
        const both = yield* Latch.make();
        let arrived = 0;
        hooks.beforeRecord = Effect.suspend(() => {
          arrived += 1;
          return arrived === 2 ? both.open : both.await;
        });
        const runs = yield* Effect.all([importRun, importRun], { concurrency: 2 });
        const [id] = Arr.map(runs, ({ runId }) => runId);
        expect(id).not.toBe(first.runId);
        expect(Arr.map(runs, ({ runId }) => runId)).toEqual([id, id]);
        expect(Arr.filter(runs, ({ created }) => created)).toHaveLength(1);
        expect(yield* runIds).toEqual([id]);
        expect(yield* files).toHaveLength(2);
        expect(yield* detailStatus(id ?? "")).toBe(200);
      }).pipe(Effect.scoped),
    );

    it.effect("takes a new identifier when the delete lands before its store write", () =>
      Effect.gen(function* () {
        const { detailStatus, importRun, files, once, remove, runIds } = yield* open;
        let deletedId = "";
        once(
          "beforeRecord",
          Effect.gen(function* () {
            deletedId = (yield* importRun).runId;
            expect((yield* remove(deletedId)).status).toBe(200);
          }),
        );
        const { created, runId } = yield* importRun;
        expect(created).toBe(true);
        expect(yield* detailStatus(runId)).toBe(200);
        expect(runId).not.toBe(deletedId);
        expect(yield* runIds).toEqual([runId]);
        expect(Arr.every(yield* files, Str.includes(`/${runId}/`))).toBe(true);
        expect(yield* files).toHaveLength(2);
      }).pipe(Effect.scoped),
    );

    it.effect("stops after 3 refused identifiers and leaves nothing behind", () =>
      Effect.gen(function* () {
        const { hooks, importRun, files, remove, runIds, send } = yield* open;
        const deleteAgain = Effect.gen(function* () {
          const hook = hooks.beforeRecord;
          hooks.beforeRecord = Effect.void;
          yield* remove((yield* importRun).runId);
          hooks.beforeRecord = hook;
        });
        let attempts = 0;
        hooks.beforeRecord = Effect.suspend(() => {
          attempts += 1;
          return deleteAgain;
        });
        const reply = yield* send;
        expect(attempts).toBe(3);
        if (path === "/imports/fit") {
          expect(reply.status).toBe(500);
        } else {
          expect(reply.body).toMatchObject({ failed: 1, results: [{ status: "failed" }] });
        }
        expect(yield* runIds).toEqual([]);
        expect(yield* files).toEqual([]);
      }).pipe(Effect.scoped),
    );

    it.effect("never uses an identifier again in three rounds of import and delete", () =>
      Effect.gen(function* () {
        const { detailStatus, importRun, files, remove } = yield* open;
        const round = Effect.gen(function* () {
          const { created, runId } = yield* importRun;
          expect(created).toBe(true);
          return { runId, answer: yield* remove(runId) };
        });
        const rounds = yield* Effect.all([round, round, round]);
        const last = yield* importRun;
        const ids = Arr.append(
          Arr.map(rounds, ({ runId }) => runId),
          last.runId,
        );
        expect(Arr.dedupe(ids)).toHaveLength(4);
        for (const { answer, runId } of rounds) {
          expect(yield* remove(runId)).toEqual(answer);
        }
        expect(yield* detailStatus(last.runId)).toBe(200);
        expect(yield* files).toHaveLength(2);
      }).pipe(Effect.scoped),
    );
  });
}

describe("a purge of a deleted run", () => {
  it.effect("removes the files that an earlier purge could not remove", () =>
    Effect.gen(function* () {
      const hooks: Hooks = {
        beforeRecord: Effect.void,
        afterDelete: Effect.void,
        objectDeletesFail: false,
      };
      const objects = new Map<string, Uint8Array>();
      const { call, sql } = yield* openPlanApiWith({ objects, adapt: withHooks(hooks) });
      const [fit] = importRequests(STARTED_AT);
      const reply = yield* call(FULL, "POST", "/imports/fit", yield* fit?.body ?? Effect.void);
      const { runId } = yield* Effect.orDie(Schema.decodeUnknownEffect(FitAnswer)(reply.body));
      expect((yield* call(FULL, "DELETE", `/runs/${runId}`)).status).toBe(200);
      yield* endTrashTime(sql);
      const purge = call(FULL, "POST", "/trash/runs/purge");
      hooks.objectDeletesFail = true;
      expect((yield* purge).body).toEqual({ version: 1, purgedRunIds: [runId] });
      expect(objects.size).toBe(2);
      hooks.objectDeletesFail = false;
      expect((yield* purge).body).toEqual({ version: 1, purgedRunIds: [] });
      expect(objects.size).toBe(0);
      expect((yield* call(FULL, "DELETE", `/runs/${runId}`)).status).toBe(200);
      expect((yield* call(FULL, "DELETE", "/runs/unknown")).status).toBe(404);
      expect((yield* call("other-token", "DELETE", `/runs/${runId}`)).status).toBe(404);
    }).pipe(Effect.scoped),
  );
});

describe("a second import of a stored run", () => {
  it.effect("leaves only the objects of the stored run", () =>
    Effect.gen(function* () {
      const objects = new Map<string, Uint8Array>();
      const { call, sql } = yield* openPlanApiWith({ objects });
      // The GPX file starts 30 seconds later: another file and identifier, but the same run.
      const files = [
        ...Arr.take(importRequests(STARTED_AT), 2),
        ...Arr.drop(importRequests(STARTED_AT + 30_000), 2),
      ];
      for (const { body, path } of files) {
        expect((yield* call(FULL, "POST", path, yield* body)).status).toBe(200);
      }
      const later = importRequests(STARTED_AT + 30_000)[0];
      const reply = yield* call(FULL, "POST", "/imports/fit", yield* later?.body ?? Effect.void);
      expect(reply.body).toMatchObject({ deduplicated: true });
      const [stored] = yield* sql.exec("SELECT original_object_key, sample_object_key FROM runs");
      expect(new Set(objects.keys())).toEqual(
        new Set([stored?.["original_object_key"], stored?.["sample_object_key"]]),
      );
    }).pipe(Effect.scoped),
  );
});
