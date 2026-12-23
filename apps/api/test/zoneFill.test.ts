import { InternalError } from "@leveret/contract/Errors";
import { encodeSampleColumns } from "@leveret/ingest/ColumnCodec";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { zoneFillLoads } from "../src/http/zoneFillLoads.ts";
import { createShoe, getRecords, getSettings, updateSettings } from "../src/userStore/entities.ts";
import type { RecordRunInput, UserStoreSql } from "../src/userStore/schema.ts";
import { applyRunMetricsUpdate, getRun, listRuns, recordRun } from "../src/userStore/store.ts";
import { listZoneFillRuns } from "../src/userStore/zoneFill.ts";
import { openPlanApiWith } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";
import { openMemoryStore, setTimeZone } from "./support/userStore.ts";

const AMSTERDAM = "Europe/Amsterdam";

/** The tables that an ingest writes, without the change numbers. */
const derivedTables = (sql: UserStoreSql) =>
  Effect.all({
    runs: sql.exec("SELECT id, time_zone, local_date, load FROM runs ORDER BY id"),
    bestPowers: sql.exec("SELECT * FROM run_best_powers ORDER BY run_id, duration_sec"),
    bestEfforts: sql.exec("SELECT * FROM best_efforts ORDER BY run_id, distance_m"),
    steps: sql.exec("SELECT * FROM run_step_results ORDER BY run_id, step_index"),
    cpHistory: sql.exec(
      "SELECT id, run_id, date, leveret_cp_watts, stryd_cp_watts FROM cp_history ORDER BY id",
    ),
    fitness: sql.exec("SELECT date, load, fitness, fatigue, form FROM fitness_daily ORDER BY date"),
  });

/** A run of 41 seconds without an effort for the fit, so its critical power comes from other runs. */
const short = (
  id: string,
  startedAt: string,
  overrides: Partial<RecordRunInput> = {},
): RecordRunInput =>
  runInput(id, startedAt, {
    durationSec: 41,
    averagePowerW: 330,
    bestPowers: [{ durationSec: 5, watts: 400 }],
    powerW: Arr.map(Arr.range(0, 40), (index) => 310 + index),
    ...overrides,
  });

const curveOf = (cpWatts: number): RecordRunInput["bestPowers"] =>
  Arr.map([120, 300, 600, 900], (durationSec) => ({
    durationSec,
    watts: cpWatts + 15_000 / durationSec,
  }));

/**
 * Runs in the order of their ingest. The new day of a run at 23:30 UTC moves
 * it into or out of the 90 days of another run.
 */
const RUNS: ReadonlyArray<RecordRunInput> = [
  runInput("late", "2026-06-01T23:30:00Z", {
    powerW: Arr.map(Arr.range(0, 1799), (i) => 200 + (i % 97)),
  }),
  // 91 days after `late` in UTC and 90 days in Amsterdam: the fit appears.
  short("appears", "2026-08-31T10:00:00Z"),
  short("appears-stryd", "2026-08-31T12:00:00Z", { strydCpWatts: 251 }),
  short("no-power", "2026-08-31T14:00:00Z", {
    averagePowerW: null,
    bestPowers: [],
    powerW: Arr.map(Arr.range(0, 40), () => null),
  }),
  runInput("noon", "2026-09-10T10:00:00Z", { bestPowers: curveOf(281) }),
  // 90 days after `noon` in UTC and 91 days in Amsterdam: the fit disappears.
  short("disappears", "2026-12-09T23:30:00Z"),
  // Ingested after a run of a later day, so its fit does not hold that run.
  runInput("early-day", "2026-12-20T09:00:00Z", { bestPowers: curveOf(262) }),
  runInput("best", "2026-12-20T23:30:00Z", { bestPowers: curveOf(303) }),
  runInput("same-day", "2026-12-21T09:00:00Z", { bestPowers: curveOf(290) }),
  runInput("import", "2026-12-19T09:00:00Z", { bestPowers: curveOf(310) }),
];

/** A run whose critical power also appears with the fill. */
const ARRIVAL = short("arrival", "2026-08-31T16:00:00Z", { timeZone: AMSTERDAM });

/** A store with `RUNS` as a server before migration 10 left them. */
const openLegacyStore = Effect.gen(function* () {
  const sql = yield* openMemoryStore;
  yield* Effect.forEach(RUNS, (run) => recordRun(sql, run));
  yield* sql.exec("UPDATE runs SET time_zone = NULL, local_date = NULL");
  return sql;
});

const openDirectStore = Effect.gen(function* () {
  const sql = yield* openMemoryStore;
  yield* updateSettings(sql, { timeZone: AMSTERDAM });
  yield* Effect.forEach(RUNS, (run) => recordRun(sql, run));
  return sql;
});

/** The sample object of a run, as the ingest writes it to R2. */
const sampleObject = (key: string): Effect.Effect<Uint8Array | null, InternalError> => {
  const run = Arr.findFirst([...RUNS, ARRIVAL], (candidate) => candidate.sampleObjectKey === key);
  if (Option.isNone(run)) {
    return Effect.succeed(null);
  }
  const { powerW } = run.value;
  const empty = Arr.map(powerW, () => null);
  return encodeSampleColumns({
    elapsedSec: Arr.map(powerW, (_, second) => second),
    powerW,
    heartRateBpm: empty,
    speedMps: empty,
    cadenceSpm: empty,
    altitudeM: empty,
    distanceM: empty,
    lat: empty,
    lon: empty,
  }).pipe(
    Effect.map((encoded) => encoded.bytes),
    Effect.mapError((error) => new InternalError({ message: error.message })),
  );
};

const cpOf = (sql: UserStoreSql, runId: string) =>
  Effect.map(
    sql.exec("SELECT leveret_cp_watts AS cp FROM cp_history WHERE run_id = ?", [runId]),
    (rows) => rows[0]?.["cp"],
  );

describe("the zone of the runs from before migration 10", () => {
  it.effect("gives each table the values of a direct ingest in that zone", () =>
    Effect.gen(function* () {
      const direct = yield* openDirectStore;
      const filled = yield* openLegacyStore;
      expect(yield* cpOf(filled, "appears")).toBeNull();
      expect(yield* cpOf(filled, "disappears")).toBeGreaterThan(0);

      const { changeSeq, runs } = yield* listZoneFillRuns(filled, AMSTERDAM);
      const loads = yield* zoneFillLoads(runs, sampleObject);
      expect(loads).toHaveLength(runs.length);
      yield* updateSettings(filled, { timeZone: AMSTERDAM }, { changeSeq, loads });

      expect(yield* cpOf(filled, "appears")).toBeGreaterThan(0);
      expect(yield* cpOf(filled, "disappears")).toBeNull();
      expect(yield* derivedTables(filled)).toEqual(yield* derivedTables(direct));
    }).pipe(Effect.scoped),
  );

  it.effect("scales the stored load of a run whose samples are absent", () =>
    Effect.gen(function* () {
      const direct = yield* openDirectStore;
      const filled = yield* openLegacyStore;
      const { changeSeq, runs } = yield* listZoneFillRuns(filled, AMSTERDAM);
      const loads = yield* zoneFillLoads(runs, () => Effect.succeed(null));
      expect(loads).toEqual([]);
      yield* updateSettings(filled, { timeZone: AMSTERDAM }, { changeSeq, loads });
      const expected = (yield* listRuns(direct)).items;
      const actual = (yield* listRuns(filled)).items;
      for (const [index, run] of actual.entries()) {
        expect(Math.abs(run.load - (expected[index]?.load ?? 0)), run.id).toBeLessThanOrEqual(0.2);
      }
      const { fitness: _fitness, runs: _runs, ...exact } = yield* derivedTables(filled);
      expect(yield* derivedTables(direct)).toMatchObject(exact);
    }).pipe(Effect.scoped),
  );

  it.effect("lists no run for a critical power of the other source", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* updateSettings(sql, { powerSourceMode: "pod" });
      const runs = [
        runInput("pod", "2026-09-10T10:00:00Z", { powerSource: "pod", bestPowers: curveOf(270) }),
        runInput("watch", "2026-09-11T10:00:00Z", {
          powerSource: "watch",
          bestPowers: curveOf(330),
        }),
      ];
      yield* Effect.forEach(runs, (run) => recordRun(sql, run));
      yield* sql.exec("UPDATE runs SET time_zone = NULL, local_date = NULL");
      expect((yield* listZoneFillRuns(sql, AMSTERDAM)).runs).toEqual([]);
    }),
  );

  it.effect("takes no new run into a later fill", () =>
    Effect.gen(function* () {
      const sql = yield* openLegacyStore;
      yield* recordRun(sql, runInput("new", "2026-12-22T23:30:00Z"));
      yield* setTimeZone(sql, AMSTERDAM);
      expect(yield* getRun(sql, "new")).toMatchObject({
        timeZone: "UTC",
        localDate: "2026-12-22",
      });
      expect((yield* listZoneFillRuns(sql, "Asia/Tokyo")).runs).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

describe("a write during the zone fill", () => {
  /** The API on the first runs of a store from before migration 10. `onRead` runs before each sample read. */
  const openFillApi = (onRead: (sql: UserStoreSql, read: number) => Effect.Effect<unknown>) =>
    Effect.gen(function* () {
      let reads = 0;
      const api = yield* openPlanApiWith({
        adapt: (backend, sql) => ({
          ...backend,
          getRunObject: (key) =>
            Effect.gen(function* () {
              const bytes = yield* sampleObject(key);
              reads += 1;
              yield* onRead(sql, reads);
              return bytes;
            }),
        }),
      });
      yield* Effect.orDie(Effect.forEach(Arr.take(RUNS, 3), (run) => recordRun(api.sql, run)));
      yield* Effect.orDie(api.sql.exec("UPDATE runs SET time_zone = NULL, local_date = NULL"));
      return {
        ...api,
        setZone: api.call("full-token", "PATCH", "/settings", { timeZone: AMSTERDAM }),
        readCount: () => reads,
      };
    });

  const trimAppears = (sql: UserStoreSql) =>
    Effect.gen(function* () {
      const run = yield* getRun(sql, "appears");
      return yield* applyRunMetricsUpdate(sql, "appears", {
        durationSec: 12,
        distanceM: 40,
        averagePowerW: 316,
        maxPowerW: 322,
        averageHeartRateBpm: null,
        maxHeartRateBpm: null,
        averageSpeedMps: null,
        averageCadenceSpm: null,
        elevationGainM: null,
        signature64: run?.signature64 ?? { paceSecPerKm: [], heartRateBpm: [] },
        bestPowers: [{ durationSec: 5, watts: 320 }],
        bestEfforts: [],
        decouplingPct: null,
        efficiencyWPerBpm: null,
        powerW: Arr.map(Arr.range(0, 12), (index) => 310 + index),
        trimStartSec: 0,
        trimEndSec: 12,
        originalDurationSec: 41,
      });
    });

  const writes = [
    { name: "a trim", write: (sql: UserStoreSql) => Effect.orDie(Effect.asVoid(trimAppears(sql))) },
    {
      name: "a new run",
      write: (sql: UserStoreSql) => Effect.orDie(Effect.asVoid(recordRun(sql, ARRIVAL))),
    },
  ];
  for (const { name, write } of writes) {
    it.effect(`gives the values of a direct ingest after ${name}`, () =>
      Effect.gen(function* () {
        const direct = yield* openMemoryStore;
        yield* updateSettings(direct, { timeZone: AMSTERDAM });
        yield* Effect.forEach(Arr.take(RUNS, 3), (run) => recordRun(direct, run));
        yield* write(direct);

        const { setZone, sql } = yield* openFillApi((store, read) =>
          read === 1 ? write(store) : Effect.void,
        );
        expect((yield* setZone).status).toBe(200);
        expect(yield* derivedTables(sql)).toEqual(yield* derivedTables(direct));
      }).pipe(Effect.scoped),
    );
  }

  it.effect("stops after 3 attempts and keeps the settings and the runs", () =>
    Effect.gen(function* () {
      const { readCount, setZone, sql } = yield* openFillApi((store, read) =>
        Effect.orDie(createShoe(store, `shoe-${read}`, { brand: "Brand", model: "Model" })),
      );
      const before = yield* derivedTables(sql);
      expect((yield* setZone).status).toBe(500);
      expect(readCount()).toBe(6);
      expect((yield* getSettings(sql)).timeZone).toBe("UTC");
      expect(yield* derivedTables(sql)).toEqual(before);
    }).pipe(Effect.scoped),
  );
});

describe("the year of the records", () => {
  it.effect("is the year of the runner at the new year", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* updateSettings(sql, { timeZone: AMSTERDAM });
      yield* recordRun(sql, runInput("new-year", "2026-12-31T23:10:00Z"));
      const report = yield* getRecords(sql, Date.parse("2026-12-31T23:40:00Z"));
      expect(report.year).toBe(2027);
      expect(report.distances[0]?.currentYear).toHaveLength(1);
    }).pipe(Effect.scoped),
  );
});
