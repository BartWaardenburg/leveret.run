import { InternalError } from "@leveret/contract/Errors";
import { encodeSampleColumns } from "@leveret/ingest/ColumnCodec";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { zoneFillLoads } from "../src/http/zoneFillLoads.ts";
import { getRecords, updateSettings } from "../src/userStore/entities.ts";
import type { RecordRunInput, UserStoreSql } from "../src/userStore/schema.ts";
import { getRun, listRuns, recordRun } from "../src/userStore/store.ts";
import { listZoneFillRuns } from "../src/userStore/zoneFill.ts";
import { runInput } from "./support/runs.ts";
import { openMemoryStore } from "./support/userStore.ts";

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
  const run = Arr.findFirst(RUNS, (candidate) => candidate.sampleObjectKey === key);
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

      const runs = yield* listZoneFillRuns(filled, AMSTERDAM);
      const loads = yield* zoneFillLoads(runs, sampleObject);
      expect(loads).toHaveLength(runs.length);
      yield* updateSettings(filled, { timeZone: AMSTERDAM }, loads);

      expect(yield* cpOf(filled, "appears")).toBeGreaterThan(0);
      expect(yield* cpOf(filled, "disappears")).toBeNull();
      expect(yield* derivedTables(filled)).toEqual(yield* derivedTables(direct));
    }).pipe(Effect.scoped),
  );

  it.effect("scales the stored load of a run whose samples are absent", () =>
    Effect.gen(function* () {
      const direct = yield* openDirectStore;
      const filled = yield* openLegacyStore;
      const runs = yield* listZoneFillRuns(filled, AMSTERDAM);
      const loads = yield* zoneFillLoads(runs, () => Effect.succeed(null));
      expect(loads).toEqual([]);
      yield* updateSettings(filled, { timeZone: AMSTERDAM }, loads);
      const expected = yield* listRuns(direct);
      const actual = yield* listRuns(filled);
      for (const [index, run] of actual.entries()) {
        expect(Math.abs(run.load - (expected[index]?.load ?? 0)), run.id).toBeLessThanOrEqual(0.2);
      }
      const { fitness: _fitness, runs: _runs, ...exact } = yield* derivedTables(filled);
      expect(yield* derivedTables(direct)).toMatchObject(exact);
    }).pipe(Effect.scoped),
  );

  it.effect("takes no new run into a later fill", () =>
    Effect.gen(function* () {
      const sql = yield* openLegacyStore;
      yield* recordRun(sql, runInput("new", "2026-12-22T23:30:00Z"));
      yield* updateSettings(sql, { timeZone: AMSTERDAM });
      expect(yield* getRun(sql, "new")).toMatchObject({
        timeZone: "UTC",
        localDate: "2026-12-22",
      });
      expect(yield* listZoneFillRuns(sql, "Asia/Tokyo")).toEqual([]);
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
