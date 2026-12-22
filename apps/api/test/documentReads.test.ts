import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { UserStoreSql } from "../src/userStore/schema.ts";
import { applyScheduledRuns } from "../src/userStore/scheduledRuns.ts";
import { openPlanApiWith, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { recordingUpload } from "./support/runs.ts";
import { interruptAfter } from "./support/userStore.ts";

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
    return { ok, interrupt: () => arm(Effect.orDie(moveLink(api.sql))), sql: api.sql };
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
