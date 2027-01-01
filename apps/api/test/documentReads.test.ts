import { RunDetailDocument } from "@leveret/contract/Runs";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { UserStoreSql } from "../src/userStore/schema.ts";
import { applyScheduledRuns } from "../src/userStore/scheduledRuns.ts";
import { deleteRun, getRun, listRuns, recordRun } from "../src/userStore/store.ts";
import { getDeleteEffect } from "../src/userStore/trash.ts";
import { openPlanApiWith, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { recordingUpload, runInput } from "./support/runs.ts";
import { interruptAfter, openMemoryStore } from "./support/userStore.ts";

const FULL = "full-token";
const WATCH = "watch-token";
const RUN = "/runs/run-1";
const READ_RUN = /FROM runs WHERE id = \?/u;
const WRITE_METRICS = /UPDATE runs\s+SET duration_sec/u;

const ReviewDocument = Schema.Struct({
  run: Schema.Struct({ scheduledRunId: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
  planned: Schema.optionalKey(Schema.Struct({ scheduledRunId: Schema.String })),
});

const ExportDocument = Schema.Struct({
  runs: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      scheduledRunId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
  scheduledRuns: Schema.Array(
    Schema.Struct({ id: Schema.String, runId: Schema.optionalKey(Schema.String) }),
  ),
});

/** Moves the link of `run-1` from the scheduled run `s` to `t`. */
const moveLink = (sql: UserStoreSql) =>
  applyScheduledRuns(
    sql,
    [
      { type: "put", id: "s", run: runRequest("2026-12-21", 2, { link: { type: "none" } }) },
      {
        type: "put",
        id: "t",
        run: runRequest("2026-12-21", 1, { link: { type: "run", runId: "run-1" } }),
      },
    ],
    Date.parse("2026-12-21T09:00:00Z"),
  );

/** The API with the recording `run-1` of `s`. `interrupt` moves the link after the next statement that matches. */
const openReview = (pattern: RegExp) =>
  Effect.gen(function* () {
    let arm: (act: Effect.Effect<unknown>) => void = () => undefined;
    const api = yield* openPlanApiWith({
      wrapSql: (sql) => {
        const interrupted = interruptAfter(sql, pattern);
        arm = interrupted.arm;
        return interrupted.sql;
      },
    });
    const ok = (token: string, method: string, path: string, body?: unknown) =>
      Effect.map(api.call(token, method, path, body), (reply) => {
        expect(reply.status, path).toBe(200);
        return reply.body;
      });
    yield* ok(FULL, "PUT", "/workouts/w-1", workoutRequest(repeatWorkout("w-1", 2), null));
    yield* ok(FULL, "PUT", "/scheduled-runs/s", runRequest("2026-12-21", null));
    yield* ok(FULL, "PUT", "/scheduled-runs/t", runRequest("2026-12-21", null));
    const upload = yield* recordingUpload("run-1", "sr.s.1", Date.parse("2026-12-21T07:00:00Z"));
    yield* ok(WATCH, "PUT", `${RUN}/recording`, upload);
    return {
      call: api.call,
      ok,
      interrupt: () => arm(Effect.orDie(moveLink(api.sql))),
      sql: api.sql,
    };
  });

const linkInStore = (sql: UserStoreSql) =>
  Effect.map(sql.exec("SELECT scheduled_run_id AS link FROM runs"), (rows) => rows[0]?.["link"]);

describe("a document during a move of the plan link", () => {
  const trim = { method: "POST", path: `${RUN}/trim`, body: { startSec: 0, endSec: 30 } };
  const restore = { method: "POST", path: `${RUN}/restore`, body: undefined };
  const cases = [
    {
      name: "the run detail",
      pattern: READ_RUN,
      before: [],
      request: { method: "GET", path: RUN, body: undefined },
    },
    { name: "the answer of a trim", pattern: WRITE_METRICS, before: [], request: trim },
    { name: "the answer of a restore", pattern: WRITE_METRICS, before: [trim], request: restore },
    {
      name: "the answer of a restore without a trim",
      pattern: READ_RUN,
      before: [],
      request: restore,
    },
  ];
  for (const { before, name, pattern, request } of cases) {
    it.effect(`names one scheduled run in ${name}`, () =>
      Effect.gen(function* () {
        const { interrupt, ok, sql } = yield* openReview(pattern);
        for (const step of before) {
          yield* ok(FULL, step.method, step.path, step.body);
        }
        expect(yield* linkInStore(sql)).toBe("s");
        interrupt();
        const body = yield* ok(FULL, request.method, request.path, request.body);
        expect(yield* linkInStore(sql)).toBe("t");
        const { planned, run } = yield* Schema.decodeUnknownEffect(ReviewDocument)(body);
        expect(planned?.scheduledRunId).toBe(run.scheduledRunId);
      }).pipe(Effect.scoped),
    );
  }

  it.effect("gives each run of the export the scheduled run that names it", () =>
    Effect.gen(function* () {
      const { interrupt, ok, sql } = yield* openReview(/FROM runs ORDER BY started_at/u);
      interrupt();
      const body = yield* ok(FULL, "GET", "/account/export");
      expect(yield* linkInStore(sql)).toBe("t");
      const { runs, scheduledRuns } = yield* Schema.decodeUnknownEffect(ExportDocument)(body);
      expect(runs).toHaveLength(1);
      for (const run of runs) {
        expect(
          Arr.map(
            Arr.filter(scheduledRuns, (scheduled) => scheduled.runId === run.id),
            (scheduled) => scheduled.id,
          ),
        ).toEqual([run.scheduledRunId]);
      }
    }).pipe(Effect.scoped),
  );
});

describe("the range of a run from a change number", () => {
  const range = { startSec: 0, endSec: 30 };
  const readRun = (body: unknown) =>
    Effect.orDie(Schema.decodeUnknownEffect(RunDetailDocument)(body));

  /** The API with a run that another client changed after `seen`. */
  const openChanged = Effect.gen(function* () {
    const { call, ok } = yield* openReview(READ_RUN);
    const { changeSeq: seen } = (yield* readRun(yield* ok(FULL, "GET", RUN))).run;
    yield* ok(FULL, "POST", `${RUN}/trim`, { startSec: 0, endSec: 40, baseChangeSeq: seen });
    const stored = Effect.flatMap(ok(FULL, "GET", RUN), readRun);
    return { call, ok, seen, stored };
  });

  it.effect("conflicts for an old number, and writes nothing", () =>
    Effect.gen(function* () {
      const { call, seen, stored } = yield* openChanged;
      const before = yield* stored;
      const trim = yield* call(FULL, "POST", `${RUN}/trim`, { ...range, baseChangeSeq: seen });
      expect(trim.status).toBe(409);
      const restore = yield* call(FULL, "POST", `${RUN}/restore?baseChangeSeq=${seen}`);
      expect(restore.status).toBe(409);
      expect(yield* stored).toEqual(before);
      expect(before.trim).toEqual({ startSec: 0, endSec: 40 });
    }).pipe(Effect.scoped),
  );

  it.effect("is stored with the present number", () =>
    Effect.gen(function* () {
      const { ok, stored } = yield* openChanged;
      const { changeSeq } = (yield* stored).run;
      const trimmed = yield* readRun(
        yield* ok(FULL, "POST", `${RUN}/trim`, { ...range, baseChangeSeq: changeSeq }),
      );
      expect(trimmed.trim).toEqual(range);
      yield* ok(FULL, "POST", `${RUN}/restore?baseChangeSeq=${trimmed.run.changeSeq}`);
      expect((yield* stored).trim).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("is stored without a number, as an older client sends it", () =>
    Effect.gen(function* () {
      const { ok, stored } = yield* openChanged;
      yield* ok(FULL, "POST", `${RUN}/trim`, range);
      expect((yield* stored).trim).toEqual(range);
      yield* ok(FULL, "POST", `${RUN}/restore`);
      expect((yield* stored).trim).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("answers the restore of an untrimmed run from each number", () =>
    Effect.gen(function* () {
      const { ok, seen, stored } = yield* openChanged;
      yield* ok(FULL, "POST", `${RUN}/restore`);
      const before = yield* stored;
      yield* ok(FULL, "POST", `${RUN}/restore?baseChangeSeq=${seen}`);
      expect(yield* stored).toEqual(before);
    }).pipe(Effect.scoped),
  );
});

describe("read transaction isolation and week-load boundaries", () => {
  it.effect(
    "keeps run rows and child rows consistent in getRun and listRuns under a concurrent delete",
    () =>
      Effect.gen(function* () {
        const rawSql = yield* openMemoryStore;
        const input = runInput("run-iso", "2026-12-22T07:00:00Z", {
          bestPowers: [
            { durationSec: 120, watts: 340 },
            { durationSec: 300, watts: 310 },
          ],
        });
        yield* Effect.orDie(recordRun(rawSql, input));

        const interruptedGet = interruptAfter(rawSql, /FROM runs WHERE id = \?/u);
        interruptedGet.arm(Effect.orDie(deleteRun(rawSql, "run-iso")));
        const fetched = yield* Effect.orDie(getRun(interruptedGet.sql, "run-iso"));
        expect(fetched?.bestPowers).toHaveLength(2);
        expect(yield* Effect.orDie(getRun(rawSql, "run-iso"))).toBeNull();

        yield* Effect.orDie(
          recordRun(
            rawSql,
            runInput("run-iso-2", "2026-12-23T07:00:00Z", {
              bestPowers: [{ durationSec: 300, watts: 305 }],
            }),
          ),
        );
        const interruptedList = interruptAfter(rawSql, /FROM runs ORDER BY started_at DESC/u);
        interruptedList.arm(Effect.orDie(deleteRun(rawSql, "run-iso-2")));
        const listed = yield* Effect.orDie(listRuns(interruptedList.sql));
        expect(listed.items).toHaveLength(1);
        expect(listed.items[0]?.bestPowers).toHaveLength(1);
        expect((yield* Effect.orDie(listRuns(rawSql))).items).toHaveLength(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "includes Sunday load and excludes the following Monday in delete-effect weekLoad",
    () =>
      Effect.gen(function* () {
        const sql = yield* openMemoryStore;
        // 2026-12-21 is Monday; 2026-12-27 is Sunday; 2026-12-28 is the next Monday.
        yield* Effect.orDie(recordRun(sql, runInput("mon-1", "2026-12-21T07:00:00Z")));
        yield* Effect.orDie(recordRun(sql, runInput("sun-1", "2026-12-27T07:00:00Z")));
        yield* Effect.orDie(recordRun(sql, runInput("mon-2", "2026-12-28T07:00:00Z")));

        const monRun = yield* Effect.orDie(getRun(sql, "mon-1"));
        const sunRun = yield* Effect.orDie(getRun(sql, "sun-1"));
        const effect = yield* Effect.orDie(
          getDeleteEffect(sql, "mon-1", Date.parse("2026-12-29T07:00:00Z")),
        );
        expect(monRun?.load).toBeGreaterThan(0);
        expect(sunRun?.load).toBeGreaterThan(0);
        expect(effect?.weekLoad).toEqual({
          before: (monRun?.load ?? 0) + (sunRun?.load ?? 0),
          after: sunRun?.load ?? 0,
        });
      }).pipe(Effect.scoped),
  );
});
