/**
 * The attempts of a stretch in all runs of the store: a stretch from a run,
 * old and new runs, a trim, a restore, a delete, and work that stops half way.
 */
import { describe, expect, it } from "@effect/vitest";
import {
  type PersonalStretch,
  StretchListDocument,
  StretchResponse,
} from "@leveret/contract/Stretches";
import { decodeSampleColumns, encodeSampleColumns } from "@leveret/ingest/ColumnCodec";
import { formatEpochDayToIsoDate } from "@leveret/models/IsoDate";
import { decodePolyline } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as Schema from "effect/Schema";
import {
  type MadeRun,
  type MadeTrack,
  madeTrack,
} from "../../../packages/models/test/support/madeTracks.ts";
import { type SqlRow, UserStoreError, type UserStoreSql } from "../src/userStore/schema.ts";
import {
  applyRunMetricsUpdate,
  deleteRun,
  getRun,
  purgeUserStoreData,
  recordRun,
  textOf,
} from "../src/userStore/store.ts";
import { armAlarm, type StoreAlarm, withAlarm } from "../src/userStore/storeAlarm.ts";
import { matchNextRuns } from "../src/userStore/stretchMatching.ts";
import { nextSearchMs } from "../src/userStore/stretchQueue.ts";
import { deleteStretch, listStretches } from "../src/userStore/stretches.ts";
import { clockAt, openPlanApiWith } from "./support/plan.ts";
import { gpxFile } from "./support/activities.ts";
import {
  addRun,
  FAR_LOOP,
  LAP_M,
  LOOP,
  LOOP_REVERSED,
  prepareRun,
  searchAll,
  trackUpload,
} from "./support/stretches.ts";

const FULL = "full-token";

/** 2026-11-01 as days since 1970. */
const FIRST_DAY = 20_758;

const openApi = Effect.gen(function* () {
  const objects = new Map<string, Uint8Array>();
  const api = yield* openPlanApiWith({ objects });
  const stretches = Effect.gen(function* () {
    const { body, status } = yield* api.call(FULL, "GET", "/stretches");
    expect(status).toBe(200);
    return yield* Effect.orDie(Schema.decodeUnknownEffect(StretchListDocument)(body));
  });
  const only = Effect.map(stretches, (list): PersonalStretch => {
    expect(list.stretches).toHaveLength(1);
    return list.stretches[0] ?? expect.unreachable("no stretch");
  });
  return { ...api, objects, stretches, only, search: searchAll(api.sql, objects) };
});

type Api = Effect.Success<typeof openApi>;

const request = (runId: string, track: MadeTrack, fromM = 100, toM = 100 + LAP_M) => ({
  id: "stretch-1",
  name: "Park lap",
  distanceM: 1000,
  elevationGainM: 0,
  avgGradePct: 0,
  source: { runId, startSec: track.secondAt(fromM), endSec: track.secondAt(toM) },
});

const create = (api: Api, body: unknown) =>
  Effect.gen(function* () {
    const reply = yield* api.call(FULL, "POST", "/stretches", body);
    expect(reply).toMatchObject({ status: 200 });
    return (yield* Effect.orDie(Schema.decodeUnknownEffect(StretchResponse)(reply.body))).stretch;
  });

const runIds = ({ attempts }: PersonalStretch): ReadonlyArray<string> =>
  Arr.map(attempts, ({ runId }) => runId);

/** The trim of a run, or its restore for `null`, with the other values as they are. */
const trimRun = (
  sql: UserStoreSql,
  runId: string,
  startSec: number | null,
  endSec: number | null,
) =>
  Effect.gen(function* () {
    const run = (yield* getRun(sql, runId)) ?? expect.unreachable("no run");
    yield* applyRunMetricsUpdate(sql, runId, {
      ...run,
      bestEfforts: [],
      powerW: [200],
      trimStartSec: startSec === null ? null : Math.round(startSec),
      trimEndSec: endSec,
      originalDurationSec: 400,
    });
  }).pipe(Effect.orDie);

const rowsOf = (sql: UserStoreSql, table: string): Effect.Effect<ReadonlyArray<SqlRow>> =>
  Effect.orDie(sql.exec(`SELECT * FROM ${table} ORDER BY 1, 2`));

/** The attempts without the number of their write, which differs with the order of the writes. */
const attemptRows = (sql: UserStoreSql): Effect.Effect<ReadonlyArray<SqlRow>> =>
  Effect.orDie(
    sql.exec(
      `SELECT id, stretch_id, run_id, date, elapsed_seconds, average_power_w,
         average_heart_rate_bpm, efficiency_w_per_bpm, start_sec
       FROM stretch_attempts ORDER BY id`,
    ),
  );

describe("the ground of a stretch", () => {
  const hill = { path: LOOP, altitudeAt: (distanceM: number) => 10 + distanceM / 50 };

  it.effect("has the line and the elevation of its run at once", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const one = yield* addRun(api.sql, api.objects, "one", "2026-12-01T07:00:00Z", hill);
      const created = yield* create(api, request("one", one));
      expect(decodePolyline(created.line ?? "").length).toBeGreaterThan(50);
      const { distanceM = [], elevationM = [] } = created.elevation ?? {};
      expect(distanceM[0]).toBe(0);
      expect(distanceM.at(-1)).toBeGreaterThan(LAP_M - 10);
      expect((elevationM.at(-1) ?? 0) - (elevationM[0] ?? 0)).toBeCloseTo(LAP_M / 50, 0);
      yield* api.search;
      expect((yield* api.only).elevation).toEqual(created.elevation);
    }).pipe(Effect.scoped),
  );

  it.effect("has no elevation from a run without an altitude", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const one = yield* addRun(api.sql, api.objects, "one", "2026-12-01T07:00:00Z", {
        path: LOOP,
      });
      const created = yield* create(api, request("one", one));
      yield* api.search;
      expect(created.line).toBeDefined();
      expect(created.elevation).toBeUndefined();
      expect((yield* api.only).elevation).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("gets the elevation of an older store from its run, without a new change number", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { sql } = api;
      const one = yield* addRun(sql, api.objects, "one", "2026-12-01T07:00:00Z", hill);
      const created = yield* create(api, request("one", one));
      yield* api.search;
      const before = yield* api.only;
      yield* Effect.orDie(sql.exec("ALTER TABLE stretches DROP COLUMN elevation_profile"));
      yield* Effect.orDie(sql.exec("ALTER TABLE stretches DROP COLUMN archived_at"));
      yield* Effect.orDie(
        sql.exec("UPDATE store_meta SET value = 19 WHERE key = 'schema_version'"),
      );

      const migrated = yield* api.only;
      expect(migrated.elevation).toBeUndefined();
      expect(migrated.matching).toBe("pending");
      yield* api.search;
      expect(yield* api.only).toEqual(before);
      expect(before.elevation).toEqual(created.elevation);
    }).pipe(Effect.scoped),
  );
});

describe("a stretch from a run", () => {
  it.effect("shows each run over the same ground in the same direction, old and new", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const tracks = {
        one: yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", { path: LOOP }),
        two: yield* addRun(sql, objects, "two", "2026-12-02T07:00:00Z", {
          path: LOOP,
          speedMps: 4,
        }),
        reversed: yield* addRun(sql, objects, "reversed", "2026-12-03T07:00:00Z", {
          path: LOOP_REVERSED,
        }),
      };
      const created = yield* create(api, request("one", tracks.one));
      expect(created.matching).toBe("pending");
      expect(runIds(created)).toEqual(["one"]);

      yield* api.search;
      const three = yield* addRun(sql, objects, "three", "2026-12-04T07:00:00Z", {
        path: LOOP,
        speedMps: 2.5,
      });
      expect((yield* api.only).matching).toBe("pending");
      yield* api.search;

      const stretch = yield* api.only;
      expect(stretch.matching).toBe("done");
      expect(runIds(stretch)).toEqual(["three", "two", "one"]);
      const expected = { three, two: tracks.two, one: tracks.one };
      for (const attempt of stretch.attempts) {
        const track =
          attempt.runId === "three"
            ? expected.three
            : expected[attempt.runId === "two" ? "two" : "one"];
        const startSec = track.secondAt(100);
        const endSec = track.secondAt(100 + LAP_M);
        expect(attempt.startSec).toBeCloseTo(startSec, -0.5);
        expect(Math.abs(attempt.elapsedSeconds - (endSec - startSec))).toBeLessThan(1.5);
        // The made power goes from 200 to 206 W and the made heart rate from 140 to 142 beats.
        expect(attempt.averagePowerW).toBeCloseTo(203, 0);
        expect(attempt.averageHeartRateBpm).toBeCloseTo(141, 0);
      }
      expect(stretch.changeSeq).toBe(created.changeSeq);
    }).pipe(Effect.scoped),
  );

  it.effect("takes the first attempt from the samples and not from the client", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const one = yield* addRun(api.sql, api.objects, "one", "2026-12-01T07:00:00Z", {
        path: LOOP,
      });
      const body = request("one", one);
      const created = yield* create(api, {
        ...body,
        attempts: [{ runId: "one", date: "2020-01-01", elapsedSeconds: 1, averagePowerW: 999 }],
      });
      expect(created.attempts).toHaveLength(1);
      expect(created.attempts[0]).toMatchObject({
        runId: "one",
        date: "2026-12-01",
        elapsedSeconds: Math.round((body.source.endSec - body.source.startSec) * 10) / 10,
      });
      expect(created.attempts[0]?.averagePowerW).toBeCloseTo(203, 0);
      yield* api.search;
      expect((yield* api.only).attempts).toEqual(created.attempts);
    }).pipe(Effect.scoped),
  );

  it.effect("has no search without GPS, and the trim still counts for its attempt", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const made = yield* prepareRun(objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
      const { input } = yield* prepareRun(
        objects,
        "indoor",
        "2026-12-02T07:00:00Z",
        // Zero for both is what a receiver writes without a position.
        { path: [[0, 0]] },
      );
      yield* Effect.orDie(recordRun(sql, made.input));
      const bytes = objects.get(made.input.sampleObjectKey) ?? new Uint8Array();
      objects.set(input.sampleObjectKey, yield* withoutGps(bytes));
      yield* Effect.orDie(recordRun(sql, { ...input, box: null, durationSec: 390 }));

      const body = request("indoor", made.track);
      expect(yield* create(api, body)).toMatchObject({ matching: "none" });
      yield* Effect.orDie(sql.exec("ALTER TABLE stretches DROP COLUMN elevation_profile"));
      yield* Effect.orDie(sql.exec("ALTER TABLE stretches DROP COLUMN archived_at"));
      yield* Effect.orDie(
        sql.exec("UPDATE store_meta SET value = 19 WHERE key = 'schema_version'"),
      );
      expect((yield* api.only).matching).toBe("pending");
      yield* api.search;
      expect((yield* api.only).matching).toBe("none");
      const before = yield* attemptRows(sql);
      expect(before).toHaveLength(1);
      yield* trimRun(sql, "indoor", body.source.startSec + 20, 390);
      expect((yield* api.only).attempts).toEqual([]);
      yield* api.search;
      expect((yield* api.only).attempts).toEqual([]);
      yield* trimRun(sql, "indoor", null, null);
      yield* api.search;
      expect(yield* attemptRows(sql)).toEqual(before);
      expect((yield* api.only).matching).toBe("none");
    }).pipe(Effect.scoped),
  );

  it.effect("stays possible without a source, and then has no search", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      yield* addRun(api.sql, api.objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
      const created = yield* create(api, {
        name: "By hand",
        distanceM: 400,
        elevationGainM: 1,
        avgGradePct: 1,
        attempts: [{ runId: "one", date: "2026-12-01", elapsedSeconds: 90 }],
      });
      expect(created.matching).toBe("none");
      expect(created.attempts).toHaveLength(1);
      expect(yield* nextSearchMs(api.sql).pipe(Effect.orDie)).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("is refused for a source that the server cannot use", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const one = yield* addRun(api.sql, api.objects, "one", "2026-12-01T07:00:00Z", {
        path: LOOP,
      });
      const body = request("one", one);
      const statusOf = (source: unknown) =>
        Effect.map(
          api.call(FULL, "POST", "/stretches", { ...body, source }),
          ({ status }) => status,
        );
      expect(yield* statusOf({ ...body.source, runId: "absent" })).toBe(400);
      expect(yield* statusOf({ ...body.source, endSec: 10_000 })).toBe(400);
      expect(yield* statusOf({ ...body.source, endSec: body.source.startSec })).toBe(400);
      yield* trimRun(api.sql, "one", 100, 300);
      expect(yield* statusOf(body.source)).toBe(400);
      expect((yield* api.stretches).stretches).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives the stored stretch for a repeat, also after the delete of its run", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const one = yield* addRun(api.sql, api.objects, "one", "2026-12-01T07:00:00Z", {
        path: LOOP,
      });
      const body = request("one", one);
      const created = yield* create(api, body);
      expect(yield* create(api, body)).toEqual(created);
      const other = { ...body, source: { ...body.source, startSec: body.source.startSec + 1 } };
      expect((yield* api.call(FULL, "POST", "/stretches", other)).status).toBe(409);
      expect((yield* api.call(FULL, "DELETE", "/runs/one")).status).toBe(200);
      expect(yield* create(api, body)).toMatchObject({ id: "stretch-1", attempts: [] });
    }).pipe(Effect.scoped),
  );
});

/** The samples of an object without positions. */
const withoutGps = (bytes: Uint8Array): Effect.Effect<Uint8Array> =>
  Effect.gen(function* () {
    const columns = yield* decodeSampleColumns(bytes);
    const empty = Arr.map(columns.elapsedSec, () => null);
    return (yield* encodeSampleColumns({ ...columns, lat: empty, lon: empty })).bytes;
  }).pipe(Effect.orDie);

describe("a run that changes", () => {
  it.effect("loses the attempts outside a trim at once, and gets them back with a restore", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const one = yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
      const two = yield* addRun(sql, objects, "two", "2026-12-02T07:00:00Z", { path: LOOP });
      yield* create(api, request("one", one));
      yield* api.search;
      const before = yield* attemptRows(sql);
      expect(before).toHaveLength(2);

      yield* trimRun(sql, "two", two.secondAt(150), 390);
      yield* trimRun(sql, "one", one.secondAt(150), 390);
      expect(yield* attemptRows(sql)).toEqual([]);
      yield* api.search;
      expect(yield* attemptRows(sql)).toEqual([]);

      yield* trimRun(sql, "two", null, null);
      yield* trimRun(sql, "one", 5, 390);
      yield* api.search;
      expect(yield* attemptRows(sql)).toEqual(before);
    }).pipe(Effect.scoped),
  );

  it.effect("gives its new day to its attempts when it gets a time zone", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const late = yield* addRun(sql, objects, "late", "2026-12-01T23:30:00Z", { path: LOOP });
      yield* addRun(sql, objects, "later", "2026-12-03T23:30:00Z", { path: LOOP });
      yield* Effect.orDie(sql.exec("UPDATE runs SET time_zone = NULL, local_date = NULL"));
      yield* create(api, request("late", late));
      yield* api.search;
      const days = Effect.map(api.only, ({ attempts }) => Arr.map(attempts, ({ date }) => date));
      expect(yield* days).toEqual(["2026-12-03", "2026-12-01"]);

      const reply = yield* api.call(FULL, "PATCH", "/settings", { timeZone: "Europe/Amsterdam" });
      expect(reply.status).toBe(200);
      expect(yield* days).toEqual(["2026-12-04", "2026-12-02"]);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves nothing after its delete", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const one = yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
      yield* addRun(sql, objects, "two", "2026-12-02T07:00:00Z", { path: LOOP });
      yield* create(api, request("one", one));
      yield* Effect.orDie(deleteRun(sql, "two"));
      yield* api.search;
      expect(runIds(yield* api.only)).toEqual(["one"]);
      yield* Effect.orDie(deleteRun(sql, "one"));
      expect(yield* api.only).toMatchObject({ attempts: [], matching: "done" });
      for (const table of ["run_boxes", "stretch_matches", "stretch_attempts"]) {
        expect(yield* rowsOf(sql, table), table).toEqual([]);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("counts as it is after the search, when it changes during the search", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const one = yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
      const two = yield* addRun(sql, objects, "two", "2026-12-02T07:00:00Z", { path: LOOP });
      yield* addRun(sql, objects, "three", "2026-12-03T07:00:00Z", { path: LOOP });
      yield* create(api, request("one", one));
      let changes = 0;
      yield* searchAll(sql, objects, (key) => {
        changes += 1;
        if (changes === 1) {
          expect(key).toContain("three");
          return Effect.orDie(deleteRun(sql, "three"));
        }
        return changes === 2 ? trimRun(sql, "two", two.secondAt(150), 390) : Effect.void;
      });
      expect(runIds(yield* api.only)).toEqual(["one"]);
      expect((yield* api.only).matching).toBe("done");
    }).pipe(Effect.scoped),
  );

  it.effect("brings no deleted stretch back", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const one = yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
      yield* create(api, request("one", one));
      yield* searchAll(sql, objects, () => Effect.orDie(deleteStretch(sql, "stretch-1")));
      expect((yield* api.stretches).stretches).toEqual([]);
      expect(yield* rowsOf(sql, "stretch_attempts")).toEqual([]);
      expect(yield* rowsOf(sql, "stretch_matches")).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

/** A store that stops at one statement, as an object that the platform ends. */
const stopAt = (sql: UserStoreSql, statement: number): UserStoreSql => {
  let count = 0;
  return {
    exec: (query, params) =>
      Effect.suspend(() => {
        count += 1;
        return count >= statement
          ? Effect.fail(new UserStoreError({ operation: "stop", message: "The object stopped." }))
          : sql.exec(query, params);
      }),
    transaction: (effect) => sql.transaction(effect),
  };
};

describe("the search", () => {
  it.effect("ends in the same state after a stop at each statement", () =>
    Effect.gen(function* () {
      const expected = yield* Effect.gen(function* () {
        const api = yield* openApi;
        const one = yield* addRun(api.sql, api.objects, "one", "2026-12-01T07:00:00Z", {
          path: LOOP,
        });
        yield* addRun(api.sql, api.objects, "two", "2026-12-02T07:00:00Z", { path: LOOP });
        yield* create(api, request("one", one));
        yield* api.search;
        return yield* attemptRows(api.sql);
      });
      expect(expected).toHaveLength(2);

      const api = yield* openApi;
      const { objects, sql } = api;
      const one = yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
      yield* addRun(sql, objects, "two", "2026-12-02T07:00:00Z", { path: LOOP });
      const read = (key: string) => Effect.succeed(objects.get(key) ?? null);
      let isDone = false;
      for (let statement = 1; !isDone; statement += 1) {
        yield* Effect.orDie(deleteStretch(sql, `stretch-${statement - 1}`));
        yield* create(api, { ...request("one", one), id: `stretch-${statement}` });
        const stopped = yield* Effect.exit(matchNextRuns(stopAt(sql, statement), read));
        isDone = stopped._tag === "Success";
        while ((yield* Effect.orDie(nextSearchMs(sql))) !== null) {
          yield* Effect.orDie(matchNextRuns(sql, read));
        }
        const rows = yield* attemptRows(sql);
        const withoutIds = Arr.map(({ id: _id, stretch_id: _stretchId, ...row }: SqlRow) => row);
        expect(withoutIds(rows), `stop at statement ${statement}`).toEqual(withoutIds(expected));
      }
    }).pipe(Effect.scoped),
  );

  it.effect(
    "gives the same attempts when the stretch comes before, between or after the runs",
    () =>
      Effect.gen(function* () {
        const states: Array<ReadonlyArray<SqlRow>> = [];
        for (const position of [0, 1, 2]) {
          const api = yield* openApi;
          const { objects, sql } = api;
          const one = yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
          for (const index of [0, 1, 2]) {
            if (index === position) {
              yield* create(api, request("one", one));
            }
            if (index < 2) {
              yield* addRun(sql, objects, `new-${index}`, `2026-12-0${index + 2}T07:00:00Z`, {
                path: LOOP,
                seed: index,
                noiseM: 3,
              });
            }
          }
          yield* api.search;
          states.push(yield* attemptRows(sql));
        }
        expect(states[0]).toHaveLength(3);
        expect(states[1]).toEqual(states[0]);
        expect(states[2]).toEqual(states[0]);
      }).pipe(Effect.scoped),
  );

  /** A lap with a rest at its end that is longer than the lap. The runner chose the lap without the rest. */
  const lapBeforeRest = (api: Api) =>
    Effect.gen(function* () {
      const one = yield* addRun(api.sql, api.objects, "one", "2026-12-01T07:00:00Z", {
        path: LOOP,
        stops: [{ atM: 100 + LAP_M, seconds: 600 }],
      });
      return yield* create(api, request("one", one));
    });

  it.effect("gives one attempt for a lap with a long rest at its end", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const created = yield* lapBeforeRest(api);
      yield* api.search;
      expect((yield* api.stretches).incompleteIds).toBeUndefined();
      expect(yield* api.only).toMatchObject({ matching: "done", attempts: created.attempts });
    }).pipe(Effect.scoped),
  );

  it.effect("runs again for each run and stretch of an older store", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      yield* lapBeforeRest(api);
      const two = yield* addRun(sql, objects, "two", "2026-12-02T07:00:00Z", { path: LOOP });
      yield* addRun(sql, objects, "far", "2026-12-03T07:00:00Z", { path: FAR_LOOP });
      const half = request("two", two, 100, 100 + LAP_M / 2);
      yield* create(api, { ...half, id: "stretch-2" });
      yield* api.search;
      const attempts = yield* attemptRows(sql);
      expect(Arr.map(attempts, (row) => [row["stretch_id"], row["run_id"]])).toEqual([
        ["stretch-1", "one"],
        ["stretch-1", "two"],
        ["stretch-2", "one"],
        ["stretch-2", "two"],
      ]);
      // Version 20 counted the lap two times and missed it in the other run. A failed search of the
      // first run left its other stretch without an attempt.
      yield* Effect.orDie(
        sql.exec(
          `INSERT INTO stretch_attempts (id, stretch_id, run_id, date, elapsed_seconds, start_sec, change_seq)
           VALUES ('stretch-1_one_1', 'stretch-1', 'one', '2026-12-01', 700, 1, 1)`,
        ),
      );
      yield* Effect.orDie(
        sql.exec("DELETE FROM stretch_attempts WHERE id LIKE '%-1_two_%' OR id LIKE '%-2_one_%'"),
      );
      yield* Effect.orDie(
        sql.exec("INSERT INTO stretch_matches VALUES ('one', 'stretch-2', 'unreadable', 13)"),
      );
      yield* Effect.orDie(sql.exec("DELETE FROM run_boxes WHERE run_id = 'two'"));
      yield* Effect.orDie(
        sql.exec("UPDATE store_meta SET value = 20 WHERE key = 'schema_version'"),
      );

      expect((yield* api.stretches).stretches).toMatchObject([
        { matching: "pending" },
        { matching: "pending" },
      ]);
      const pairs = yield* rowsOf(sql, "stretch_matches");
      expect(Arr.map(pairs, (row) => row["run_id"])).toEqual(["one", "one", "two", "two"]);
      yield* api.search;
      expect((yield* api.stretches).incompleteIds).toBeUndefined();
      expect(yield* attemptRows(sql)).toEqual(attempts);
    }).pipe(Effect.scoped),
  );

  it.effect("gives a rep one attempt between two rests, and searches the other stretches", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const path: MadeRun["path"] = [
        [0, 0],
        [700, 0],
        [688, 0],
        [1000, 0],
      ];
      // Each rest is longer than the rep, and the runner takes 12 m of steps back before the second one.
      const rests = [
        { atM: 300, seconds: 120 },
        { atM: 712, seconds: 120 },
      ];
      const one = yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", {
        path,
        speedMps: 4.5,
        stops: rests,
      });
      const two = yield* addRun(sql, objects, "two", "2026-12-02T07:00:00Z", { path });
      yield* create(api, request("one", one, 300, 700));
      yield* create(api, { ...request("two", two, 100, 600), id: "stretch-2" });
      yield* api.search;
      const { incompleteIds, stretches } = yield* api.stretches;
      expect(incompleteIds).toBeUndefined();
      expect(Arr.map(stretches, runIds)).toEqual([
        ["two", "one"],
        ["two", "one"],
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("reads no run on other ground, and an older run without a known ground one time", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const one = yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
      yield* addRun(sql, objects, "far", "2026-12-02T07:00:00Z", { path: FAR_LOOP });
      yield* addRun(sql, objects, "old", "2026-11-02T07:00:00Z", { path: FAR_LOOP });
      yield* Effect.orDie(sql.exec("DELETE FROM run_boxes WHERE run_id = 'old'"));
      const reads: Array<string> = [];
      const search = searchAll(sql, objects, (key) => Effect.sync(() => reads.push(key)));
      yield* create(api, request("one", one));
      yield* search;
      expect(reads).toEqual(["user-1/runs/one/samples.bin", "user-1/runs/old/samples.bin"]);
      reads.length = 0;
      yield* create(api, { ...request("one", one), id: "stretch-2" });
      yield* search;
      expect(reads).toEqual(["user-1/runs/one/samples.bin"]);
    }).pipe(Effect.scoped),
  );

  it.effect("works through many runs in batches of 20 reads", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const one = yield* addRun(sql, objects, "one", "2026-11-01T07:00:00Z", { path: LOOP });
      for (const index of Arr.range(1, 44)) {
        yield* addRun(
          sql,
          objects,
          `run-${index}`,
          `${formatEpochDayToIsoDate(FIRST_DAY + index)}T07:00:00Z`,
          { path: LOOP, everySec: 5 },
        );
      }
      yield* create(api, request("one", one));
      expect(yield* api.search).toBe(3);
      expect((yield* api.only).attempts).toHaveLength(45);
    }).pipe(Effect.scoped),
  );

  it.effect("names a stretch with a run whose samples are absent", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const one = yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
      yield* addRun(sql, objects, "two", "2026-12-02T07:00:00Z", { path: LOOP });
      yield* addRun(sql, objects, "broken", "2026-12-03T07:00:00Z", { path: LOOP });
      objects.delete("user-1/runs/two/samples.bin");
      objects.set("user-1/runs/broken/samples.bin", Uint8Array.of(1, 2, 3));
      yield* create(api, request("one", one));
      yield* api.search;
      const list = yield* api.stretches;
      expect(list.incompleteIds).toEqual(["stretch-1"]);
      expect(list.stretches[0]?.matching).toBe("done");
      expect(runIds(yield* api.only)).toEqual(["one"]);
    }).pipe(Effect.scoped),
  );

  it.effect("tries again when the object store does not answer, and later stops", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const one = yield* addRun(sql, objects, "one", "2026-12-01T07:00:00Z", { path: LOOP });
      yield* create(api, request("one", one));
      const fail = matchNextRuns(sql, () => Effect.fail("R2 does not answer."));
      const waits: Array<number | null> = [];
      for (let index = 0; index < 13; index += 1) {
        yield* Effect.orDie(fail);
        waits.push(yield* Effect.orDie(nextSearchMs(sql)));
      }
      expect(Arr.take(waits, 3)).toEqual([5_000, 10_000, 20_000]);
      expect(waits[11]).toBe(3_600_000);
      expect(waits[12]).toBeNull();
      expect((yield* api.stretches).incompleteIds).toEqual(["stretch-1"]);
      // A trim or a restore of the run searches it again.
      yield* trimRun(sql, "one", 5, 390);
      yield* api.search;
      expect((yield* api.stretches).incompleteIds).toBeUndefined();
      expect(runIds(yield* api.only)).toEqual(["one"]);
    }).pipe(Effect.scoped),
  );
});

describe("the alarm of the search", () => {
  const makeAlarm = (): StoreAlarm<never> & { readonly times: Array<number> } => {
    const times: Array<number> = [];
    return {
      times,
      get: Effect.sync(() => times.at(-1) ?? null),
      set: (atMs) => Effect.sync(() => void times.push(atMs)),
    };
  };
  const at = (nowMs: number) => Effect.provideService(Clock.Clock, clockAt(nowMs));

  it.effect("is set in the transaction of the write that makes work", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const { objects, sql } = api;
      const alarm = makeAlarm();
      const { input, track } = yield* prepareRun(objects, "one", "2026-12-01T07:00:00Z", {
        path: LOOP,
      });
      yield* Effect.orDie(withAlarm(sql, alarm, recordRun(sql, input))).pipe(at(1000));
      expect(alarm.times).toEqual([]);
      yield* create(api, request("one", track));
      yield* Effect.orDie(withAlarm(sql, alarm, listStretches(sql))).pipe(at(2000));
      expect(alarm.times).toEqual([2000]);
      yield* Effect.orDie(armAlarm(sql, alarm)).pipe(at(3000));
      expect(alarm.times).toEqual([2000]);
      // A failed try waits, and a new run brings the alarm forward.
      yield* Effect.orDie(matchNextRuns(sql, () => Effect.fail("no answer")));
      alarm.times.length = 0;
      yield* Effect.orDie(armAlarm(sql, alarm)).pipe(at(4000));
      const second = yield* prepareRun(objects, "two", "2026-12-02T07:00:00Z", { path: LOOP });
      yield* Effect.orDie(withAlarm(sql, alarm, recordRun(sql, second.input))).pipe(at(5000));
      expect(alarm.times).toEqual([9000, 5000]);
    }).pipe(Effect.scoped),
  );

  it.effect("finds nothing after the account is gone", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const one = yield* addRun(api.sql, api.objects, "one", "2026-12-01T07:00:00Z", {
        path: LOOP,
      });
      yield* create(api, request("one", one));
      yield* Effect.orDie(purgeUserStoreData(api.sql));
      const tables = yield* Effect.orDie(
        api.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'"),
      );
      expect(Arr.map(tables, ({ name }) => name)).toEqual(["store_meta"]);
    }).pipe(Effect.scoped),
  );
});

describe("the ingest of a run", () => {
  const watchTrack = madeTrack({ path: LOOP });
  const START_MS = Date.parse("2026-12-20T07:00:00Z");

  it.effect("puts a run of a Strava export against the stored stretches", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const gpx = (activityId: string, startMs: number) =>
        Effect.gen(function* () {
          const dataBase64 = Base64.encode(gpxFile(startMs));
          const reply = yield* api.call(FULL, "POST", "/imports/strava", {
            activities: [{ path: `activities/${activityId}.gpx`, activityId, dataBase64 }],
          });
          expect(reply).toMatchObject({ status: 200 });
          const [row] = yield* api.sql.exec("SELECT id FROM runs ORDER BY rowid DESC LIMIT 1");
          return textOf(row?.["id"] ?? null);
        });
      const first = yield* gpx("1", START_MS);
      const { source: _source, ...stretch } = request(first, watchTrack);
      yield* create(api, { ...stretch, source: { runId: first, startSec: 20, endSec: 60 } });
      yield* api.search;
      const second = yield* gpx("2", START_MS + 86_400_000);
      expect((yield* api.only).matching).toBe("pending");
      yield* api.search;
      const { attempts, matching } = yield* api.only;
      expect(matching).toBe("done");
      expect(Arr.map(attempts, ({ runId }) => runId)).toEqual([second, first]);
      expect(attempts[0]?.elapsedSeconds).toBeCloseTo(40, 1);
    }).pipe(Effect.scoped, Effect.orDie),
  );

  it.effect("puts a recording of the watch against the stored stretches", () =>
    Effect.gen(function* () {
      const api = yield* openApi;
      const upload = (runId: string, startMs: number) =>
        Effect.gen(function* () {
          const body = yield* trackUpload(runId, startMs, watchTrack);
          const reply = yield* api.call("watch-token", "PUT", `/runs/${runId}/recording`, body);
          expect(reply).toMatchObject({ status: 200 });
        });
      yield* upload("one", START_MS);
      yield* create(api, request("one", watchTrack));
      yield* api.search;
      yield* upload("two", START_MS + 86_400_000);
      expect((yield* api.only).matching).toBe("pending");
      yield* api.search;
      const stretch = yield* api.only;
      expect(runIds(stretch)).toEqual(["two", "one"]);
      expect(stretch.matching).toBe("done");
    }).pipe(Effect.scoped),
  );
});
