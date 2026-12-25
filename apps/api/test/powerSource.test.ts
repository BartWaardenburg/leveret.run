/** The power source of the runs: critical power, load and prediction never mix two scales. */
import type { RunPowerSource } from "@leveret/contract/Runs";
import type { PowerSourceMode } from "@leveret/contract/Settings";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Struct from "effect/Struct";
import { getSettings, updateSettings } from "../src/userStore/entities.ts";
import { getPrediction } from "../src/userStore/predictions.ts";
import {
  LATEST_SCHEMA_VERSION,
  type RecordRunInput,
  USER_STORE_MIGRATIONS,
} from "../src/userStore/schema.ts";
import type { UserStoreSql } from "../src/userStore/schema.ts";
import {
  applyRunMetricsUpdate,
  deleteRun,
  getFitnessReport,
  getRun,
  migrateStore,
  updateRun,
} from "../src/userStore/store.ts";
import { clockAt } from "./support/plan.ts";
import {
  MADE_MODEL,
  NOW,
  predictionTables,
  recordAll,
  seasonDay,
  updateOf,
} from "./support/prediction.ts";
import { curveOf, latestOf, sourceRun } from "./support/sources.ts";
import { openMemoryStore } from "./support/userStore.ts";

/** The load of a half-hour run at 80 % of critical power. */
const LOAD = 32;

const loadOf = (sql: UserStoreSql, id: string) =>
  Effect.map(getRun(sql, id), (run) => ({ load: run?.load, basis: run?.loadBasis }));

describe("a runner with a pod and a watch", () => {
  const watchRuns = Arr.makeBy(10, (index) => sourceRun(index, "watch", 310));

  it.effect("gets the critical power and the load of one source", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* updateSettings(sql, { powerSourceMode: "pod" });
      yield* recordAll(sql, [...watchRuns, sourceRun(10, "pod", 270)]);
      const report = yield* getFitnessReport(sql);
      expect(report.latestCpWatts).toBe(270);
      expect(report.powerSource).toBe("pod");
      expect(report.series.at(-1)?.load).toBe(LOAD);
    }),
  );

  it.effect("keeps the load of each run of the other source, on its own scale", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, [...watchRuns, sourceRun(10, "pod", 270)]);
      expect(yield* loadOf(sql, "run-9")).toEqual({ load: LOAD, basis: "critical-power" });
      const { series } = yield* getFitnessReport(sql);
      expect(Arr.map(series, (day) => day.load)).toEqual(Arr.makeBy(11, () => LOAD));
    }),
  );

  it.effect(
    "estimates the load of the other source from the active one without enough efforts",
    () =>
      Effect.gen(function* () {
        const sql = yield* openMemoryStore;
        yield* recordAll(sql, [
          sourceRun(0, "pod", 270),
          sourceRun(1, "watch", 310, { bestPowers: [] }),
          sourceRun(2, "pod", 270),
        ]);
        const estimate = Math.round(LOAD * (310 / 270) ** 2 * 10) / 10;
        expect(yield* loadOf(sql, "run-1")).toEqual({ load: estimate, basis: "other-source" });
      }),
  );

  it.effect("gives a run without a usable critical power a load above zero", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const none = { bestPowers: [] };
      yield* recordAll(sql, [
        sourceRun(0, "watch", 310, none),
        sourceRun(1, "pod", 270, none),
        sourceRun(2, "unknown", 270, { averagePowerW: null, powerW: [], bestPowers: [] }),
        sourceRun(3, "pod", 270, { averagePowerW: 0, powerW: [0, 0, 0], bestPowers: [] }),
      ]);
      expect(yield* loadOf(sql, "run-0")).toEqual({ load: 50, basis: "average-power" });
      expect(yield* loadOf(sql, "run-1")).toEqual({ load: 50, basis: "average-power" });
      expect(yield* loadOf(sql, "run-2")).toEqual({ load: 30, basis: "duration" });
      expect(yield* loadOf(sql, "run-3")).toEqual({ load: 30, basis: "duration" });
    }),
  );

  it.effect("takes a Stryd critical power for a watch run only as an estimate", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const none = { bestPowers: [], strydCpWatts: 270 };
      yield* recordAll(sql, [sourceRun(0, "watch", 270, none), sourceRun(1, "pod", 270, none)]);
      expect(yield* loadOf(sql, "run-0")).toEqual({ load: LOAD, basis: "other-source" });
      expect(yield* loadOf(sql, "run-1")).toEqual({ load: LOAD, basis: "stryd" });
    }),
  );

  it.effect("keeps the history of imported runs after the first watch run", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(
        sql,
        Arr.makeBy(10, (index) => sourceRun(index, "unknown", 280)),
      );
      expect(yield* latestOf(sql)).toEqual({ latestCpWatts: 280, powerSource: null });
      yield* recordAll(sql, [sourceRun(10, "watch", 270)]);
      expect(yield* latestOf(sql)).toEqual({ latestCpWatts: 280, powerSource: "watch" });
    }),
  );
});

describe("the active source", () => {
  it.effect("is the choice of the runner, else the source of its runs with power", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, [
        sourceRun(5, "pod", 270),
        sourceRun(1, "watch", 310),
        sourceRun(9, "watch", 310, { averagePowerW: null, powerW: [], bestPowers: [] }),
      ]);
      const pod = { latestCpWatts: 270, powerSource: "pod" };
      const watch = { latestCpWatts: 310, powerSource: "watch" };
      expect(yield* latestOf(sql)).toEqual(pod);
      const settings = yield* updateSettings(sql, { powerSourceMode: "watch" });
      expect(settings.powerSourceMode).toBe("watch");
      expect(yield* latestOf(sql)).toEqual(watch);
      yield* updateSettings(sql, { distanceUnit: "mi" });
      expect(yield* latestOf(sql)).toEqual(watch);
      yield* updateSettings(sql, { powerSourceMode: "auto" });
      expect(yield* latestOf(sql)).toEqual(pod);
      const edited = yield* updateRun(sql, "run-5", { powerSource: "watch" });
      expect(edited?.powerSource).toBe("watch");
      expect(yield* latestOf(sql)).toEqual({ latestCpWatts: 310, powerSource: "watch" });
    }),
  );

  it.effect("changes no run for a write that keeps it", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, [sourceRun(0, "pod", 270), sourceRun(1, "pod", 270)]);
      const seqs = () => sql.exec("SELECT id, change_seq FROM runs ORDER BY id");
      const before = yield* seqs();
      yield* updateSettings(sql, { powerSourceMode: "pod" });
      expect(yield* seqs()).toEqual(before);
    }),
  );

  it.effect("changes only the number of a run whose stored values change", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, [
        sourceRun(0, "pod", 270),
        sourceRun(100, "watch", 310),
        sourceRun(200, "unknown", 290),
      ]);
      yield* updateSettings(sql, { powerSourceMode: "pod" });
      const values = () =>
        sql.exec(
          `SELECT runs.id, runs.change_seq, load, load_basis, leveret_cp_watts AS cp
           FROM runs JOIN cp_history ON run_id = runs.id ORDER BY runs.id`,
        );
      const before = yield* values();
      const { changeSeq } = yield* updateSettings(sql, { powerSourceMode: "watch" });
      const after = yield* values();
      const changed = Arr.filter(after, (row) => row["change_seq"] === changeSeq);
      expect(Arr.map(changed, (row) => row["id"])).toEqual(["run-0", "run-100"]);
      expect(after[2]).toEqual(before[2]);
      expect(Arr.map(after, (row) => row["load"])).toEqual([LOAD, LOAD, LOAD]);
    }),
  );

  it.effect("makes the predictions old", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, [sourceRun(0, "watch", 310), sourceRun(1, "pod", 270)]);
      const cp = () => Effect.map(getPrediction(sql, NOW, MADE_MODEL), (read) => read.cp?.watts);
      expect(yield* cp()).toBe(270);
      yield* updateSettings(sql, { powerSourceMode: "watch" });
      expect(yield* cp()).toBe(310);
      yield* updateRun(sql, "run-1", { powerSource: "watch" });
      yield* updateRun(sql, "run-0", { powerSource: "pod" });
      expect(yield* cp()).toBe(270);
    }),
  );
});

describe("a run of the other source", () => {
  it.effect("changes no prediction with its power", () =>
    Effect.gen(function* () {
      const none = { bestEfforts: [] };
      const pods = Arr.map([0, 1, 5], (index) =>
        sourceRun(index, "pod", 270, { ...none, averageSpeedMps: 3 + index / 10 }),
      );
      const rowsWith = (others: ReadonlyArray<RecordRunInput>) =>
        Effect.gen(function* () {
          const sql = yield* openMemoryStore;
          yield* recordAll(sql, [...pods, ...others]);
          yield* getPrediction(sql, NOW, MADE_MODEL);
          return yield* sql.exec(
            "SELECT * FROM predictions WHERE run_id = 'run-5' ORDER BY distance_m",
          );
        });
      const expected = yield* rowsWith([]);
      expect(expected).not.toEqual([]);
      expect(yield* rowsWith([sourceRun(3, "watch", 350, none)])).toEqual(expected);
      expect(yield* rowsWith([sourceRun(3, "unknown", 350, none)])).not.toEqual(expected);
    }),
  );
});

describe("a manual critical power", () => {
  const pods = Arr.makeBy(20, (index) => sourceRun(index, "pod", 270, { bestEfforts: [] }));
  const watches = Arr.makeBy(3, (index) =>
    sourceRun(20 + index, "watch", 350, { bestEfforts: [] }),
  );
  const at = Effect.provideService(Clock.Clock, clockAt(NOW));
  /** The predicted time of 5 km with a manual value of 270 W. */
  const fiveKm = (sql: UserStoreSql) =>
    Effect.gen(function* () {
      yield* getPrediction(sql, NOW, MADE_MODEL);
      const rows = yield* sql.exec(
        "SELECT seconds FROM predictions WHERE distance_m = 5000 AND cp_source = 'manual' ORDER BY date DESC, started_at DESC LIMIT 1",
      );
      return rows[0]?.["seconds"];
    });
  const manual = { cpMode: "manual", manualCpWatts: 270 } as const;

  it.effect("keeps the source of its save, and predicts from the runs of that source", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, pods);
      expect((yield* updateSettings(sql, manual)).manualCpSource).toBe("pod");
      const expected = yield* fiveKm(sql);
      expect(expected).toBeGreaterThan(0);
      yield* recordAll(sql, watches);
      const moved = yield* updateSettings(sql, { powerSourceMode: "watch" });
      expect(moved.manualCpSource).toBe("pod");
      expect(yield* fiveKm(sql)).toBe(expected);
      expect(yield* loadOf(sql, "run-21")).toEqual({ load: LOAD, basis: "critical-power" });
    }).pipe(at),
  );

  it.effect("predicts again after a change of only its source", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, [...pods, ...watches]);
      yield* updateSettings(sql, { ...manual, manualCpSource: "watch" });
      const onWatch = yield* fiveKm(sql);
      yield* updateSettings(sql, { manualCpSource: "pod" });
      const onPod = yield* fiveKm(sql);
      expect(onPod).toBeGreaterThan(0);
      expect(onPod).not.toBe(onWatch);
    }).pipe(at),
  );

  it.effect("takes the source of the client, and loses it with the value", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      expect(yield* updateSettings(sql, manual)).not.toHaveProperty("manualCpSource");
      yield* recordAll(sql, pods);
      const chosen = yield* updateSettings(sql, { ...manual, manualCpSource: "watch" });
      expect(chosen.manualCpSource).toBe("watch");
      expect((yield* updateSettings(sql, manual)).manualCpSource).toBe("watch");
      expect((yield* updateSettings(sql, { manualCpWatts: 275 })).manualCpSource).toBe("pod");
      const removed = yield* updateSettings(sql, { cpMode: "auto", manualCpWatts: null });
      expect(removed).not.toHaveProperty("manualCpSource");
    }).pipe(at),
  );
});

describe("the migration of the power source and the critical power of a run", () => {
  /** A copy of `current` as a store of version 13. */
  const openVersion13 = (current: UserStoreSql) =>
    Effect.gen(function* () {
      const old = yield* openMemoryStore;
      yield* migrateStore(old, 13);
      for (const table of ["runs", "run_best_powers", "best_efforts", "cp_history"]) {
        const columns = Arr.map(yield* old.exec(`PRAGMA table_info(${table})`), (column) =>
          Predicate.isString(column["name"]) ? column["name"] : "",
        );
        const names = Arr.join(columns, ", ");
        const marks = Arr.join(
          Arr.map(columns, () => "?"),
          ", ",
        );
        for (const row of yield* current.exec(`SELECT ${names} FROM ${table}`)) {
          yield* old.exec(
            `INSERT INTO ${table} (${names}) VALUES (${marks})`,
            Arr.map(columns, (column) => row[column] ?? null),
          );
        }
      }
      return old;
    });

  it.effect("reads the source from the Stryd critical power, and keeps each value", () =>
    Effect.gen(function* () {
      const current = yield* openMemoryStore;
      yield* recordAll(current, [
        sourceRun(0, "pod", 270, { strydCpWatts: 268 }),
        sourceRun(1, "unknown", 280),
        sourceRun(2, "unknown", 280, { averagePowerW: null, powerW: [], bestPowers: [] }),
      ]);
      const old = yield* openVersion13(current);
      yield* old.exec("UPDATE runs SET change_seq = 0");
      expect(yield* migrateStore(old)).toEqual({
        previousVersion: 13,
        currentVersion: LATEST_SCHEMA_VERSION,
      });
      const rows = (sql: UserStoreSql) => sql.exec("SELECT * FROM runs ORDER BY id");
      const withoutNumber = (sql: UserStoreSql) =>
        Effect.map(
          rows(sql),
          Arr.map((row) => Struct.omit(row, ["change_seq"])),
        );
      expect(yield* withoutNumber(old)).toEqual(yield* withoutNumber(current));
      expect(Arr.map(yield* rows(old), (row) => row["cp_watts"])).toEqual([270, 280, 280]);
      expect(Arr.map(yield* rows(old), (row) => row["power_source"])).toEqual([
        "pod",
        "unknown",
        "unknown",
      ]);
      // The document of each run has a new value, so each run has a new number.
      expect(Arr.map(yield* rows(old), (row) => row["change_seq"])).toEqual([1, 1, 1]);
    }),
  );

  it.effect("gives a manual critical power the active source", () =>
    Effect.gen(function* () {
      const current = yield* openMemoryStore;
      yield* recordAll(current, [sourceRun(0, "pod", 270, { strydCpWatts: 268 })]);
      const old = yield* openVersion13(current);
      yield* old.exec(
        `INSERT INTO user_settings (id, distance_unit, time_zone, cp_mode, manual_cp_watts, change_seq)
         VALUES (1, 'km', 'UTC', 'manual', 270, 1)`,
      );
      yield* migrateStore(old);
      expect((yield* getSettings(old)).manualCpSource).toBe("pod");
    }),
  );

  it("is the last migration", () => {
    expect(USER_STORE_MIGRATIONS.at(-1)?.version).toBe(LATEST_SCHEMA_VERSION);
  });
});

/** Takes the changes of versions 16, 17, 19 and 20 from a store, so an older version can follow. */
const dropLaterVersions = (sql: UserStoreSql) =>
  Effect.gen(function* () {
    yield* sql.exec("DROP INDEX idx_deleted_runs_purge_after");
    yield* sql.exec("ALTER TABLE deleted_runs DROP COLUMN purge_after");
    yield* sql.exec("ALTER TABLE deleted_runs DROP COLUMN rows_json");
    yield* sql.exec("ALTER TABLE deleted_runs DROP COLUMN scheduled_revision");
    yield* sql.exec("ALTER TABLE deleted_runs DROP COLUMN duplicate_ids_json");
    yield* sql.exec("ALTER TABLE run_step_results DROP COLUMN is_lap");
    yield* sql.exec("DROP TABLE stretch_matches");
    yield* sql.exec("DROP TABLE run_boxes");
    yield* sql.exec("DROP INDEX idx_stretch_attempts_run_id");
    yield* sql.exec("ALTER TABLE stretch_attempts DROP COLUMN start_sec");
    for (const column of [
      "line",
      "start_lat",
      "start_lon",
      "end_lat",
      "end_lon",
      "source_run_id",
      "source_start_sec",
      "source_end_sec",
      "elevation_profile",
      "archived_at",
    ]) {
      yield* sql.exec(`ALTER TABLE stretches DROP COLUMN ${column}`);
    }
  });

describe("the critical power of a run", () => {
  const cpOf = (sql: UserStoreSql, id: string) =>
    Effect.map(getRun(sql, id), (run) => run?.cpWatts);
  /** Sets a manual critical power on the day of the run with this index. */
  const setOn = (
    sql: UserStoreSql,
    index: number,
    patch: Parameters<typeof updateSettings<never>>[1],
  ) =>
    updateSettings(sql, patch).pipe(
      Effect.provideService(Clock.Clock, clockAt(Date.parse(`${seasonDay(index)}T12:00:00Z`))),
    );
  const manual = { cpMode: "manual", manualCpWatts: 300 } as const;

  it.effect("is on the scale of its own power source", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* updateSettings(sql, { powerSourceMode: "pod" });
      yield* recordAll(sql, [
        ...Arr.makeBy(3, (index) => sourceRun(index, "watch", 310)),
        ...Arr.makeBy(3, (index) => sourceRun(3 + index, "pod", 270)),
        sourceRun(6, "unknown", 270),
      ]);
      expect(yield* cpOf(sql, "run-2")).toBe(310);
      expect(yield* cpOf(sql, "run-5")).toBe(270);
      expect(yield* cpOf(sql, "run-6")).toBe(270);
    }),
  );

  it.effect("is the setting of its day", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(
        sql,
        Arr.makeBy(6, (index) => sourceRun(index, "pod", 270)),
      );
      const before = yield* getRun(sql, "run-3");
      const set = yield* setOn(sql, 4, manual);
      expect(yield* Effect.forEach(Arr.range(0, 5), (index) => cpOf(sql, `run-${index}`))).toEqual([
        270, 270, 270, 270, 300, 300,
      ]);
      expect((yield* getRun(sql, "run-3"))?.changeSeq).toBe(before?.changeSeq);
      expect((yield* getRun(sql, "run-4"))?.changeSeq).toBe(set.changeSeq);
      yield* setOn(sql, 5, { cpMode: "auto" });
      expect(yield* cpOf(sql, "run-4")).toBe(300);
      expect(yield* cpOf(sql, "run-5")).toBe(270);
      yield* recordAll(sql, [
        sourceRun(4, "pod", 270, {
          id: "late",
          sourceId: "late",
          startedAt: Date.parse(`${seasonDay(4)}T18:00:00Z`),
        }),
      ]);
      expect(yield* cpOf(sql, "late")).toBe(300);
    }),
  );

  it.effect("does not use a manual value on another scale", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, [
        ...Arr.makeBy(5, (index) => sourceRun(index, "pod", 270)),
        sourceRun(5, "watch", 310),
        sourceRun(6, "watch", 310, { bestPowers: [] }),
      ]);
      yield* setOn(sql, 0, { ...manual, manualCpSource: "pod" });
      expect(yield* cpOf(sql, "run-4")).toBe(300);
      expect(yield* cpOf(sql, "run-6")).toBe(310);
      yield* updateRun(sql, "run-6", { powerSource: "pod" });
      expect(yield* cpOf(sql, "run-6")).toBe(300);
    }),
  );

  it.effect("is absent without a fit and without a usable manual value", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, [sourceRun(0, "watch", 270, { bestPowers: [] })]);
      expect(yield* cpOf(sql, "run-0")).toBe(null);
      yield* setOn(sql, 0, { ...manual, manualCpSource: "pod" });
      expect(yield* cpOf(sql, "run-0")).toBe(null);
      yield* setOn(sql, 0, { manualCpSource: "watch" });
      expect(yield* cpOf(sql, "run-0")).toBe(300);
    }),
  );

  it.effect("comes into a store of version 14, with a new number for each run that gets one", () =>
    Effect.gen(function* () {
      const current = yield* openMemoryStore;
      yield* recordAll(current, [
        sourceRun(0, "pod", 270, { bestPowers: [] }),
        ...Arr.makeBy(4, (index) => sourceRun(1 + index, "pod", 270)),
        sourceRun(5, "watch", 310),
      ]);
      yield* setOn(current, 3, { ...manual, manualCpSource: "pod" });
      const expected = yield* Effect.forEach(Arr.range(0, 5), (index) =>
        cpOf(current, `run-${index}`),
      );
      expect(expected).toEqual([null, 270, 270, 300, 300, 310]);
      yield* current.exec("ALTER TABLE runs DROP COLUMN cp_watts");
      yield* current.exec("DROP TABLE removed_scheduled_runs");
      yield* dropLaterVersions(current);
      yield* current.exec("UPDATE store_meta SET value = 14 WHERE key = 'schema_version'");
      const loads = yield* current.exec("SELECT id, load, load_basis FROM runs ORDER BY id");
      const [number] = yield* current.exec("SELECT value FROM store_meta WHERE key = 'change_seq'");
      yield* migrateStore(current);
      const runs = yield* Effect.forEach(Arr.range(0, 5), (index) =>
        getRun(current, `run-${index}`),
      );
      expect(Arr.map(runs, (run) => run?.cpWatts)).toEqual(expected);
      expect(Arr.map(runs, (run) => Number(run?.changeSeq) > Number(number?.["value"]))).toEqual([
        false,
        true,
        true,
        true,
        true,
        true,
      ]);
      expect(yield* current.exec("SELECT id, load, load_basis FROM runs ORDER BY id")).toEqual(
        loads,
      );
    }),
  );
});

/** A repeatable sequence of made random numbers below `limit`. */
const randomFrom = (seed: number): ((limit: number) => number) => {
  let state = seed;
  return (limit) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
};

const shuffled = <A>(items: ReadonlyArray<A>, random: (limit: number) => number) =>
  Arr.map(
    Arr.sort(
      Arr.map(items, (item) => ({ item, rank: random(1_000_000) })),
      Order.mapInput(Order.Number, ({ rank }: { readonly rank: number }) => rank),
    ),
    ({ item }) => item,
  );

/** Each value that the models write, without the order of the writes. */
const modelValues = (sql: UserStoreSql) =>
  Effect.gen(function* () {
    yield* getPrediction(sql, NOW, MADE_MODEL);
    return {
      runs: yield* sql.exec(
        "SELECT id, power_source, load_base, load, load_basis, cp_watts FROM runs ORDER BY id",
      ),
      fits: yield* sql.exec(
        "SELECT run_id, date, leveret_cp_watts, w_prime_joules FROM cp_history ORDER BY run_id",
      ),
      days: yield* sql.exec(
        "SELECT date, load, fitness, fatigue, form FROM fitness_daily ORDER BY date",
      ),
      report: yield* latestOf(sql),
      tables: yield* predictionTables(sql),
    };
  });

const SOURCES: ReadonlyArray<RunPowerSource> = ["pod", "watch", "unknown"];
const MODES: ReadonlyArray<PowerSourceMode> = ["auto", "pod", "watch"];

describe("random writes", () => {
  for (const seed of Arr.range(1, 12)) {
    it.effect(`give the values of a full computation, with seed ${seed}`, () =>
      Effect.gen(function* () {
        const random = randomFrom(seed * 7919);
        const pick = <A>(items: ReadonlyArray<A>, fallback: A): A =>
          items[random(items.length)] ?? fallback;
        // No two runs start at one time, because the import joins them. Near runs give both sources enough runs in the window to become active.
        const gap = seed % 3 === 0 ? 4 : 2;
        const madeRun = (index: number): RecordRunInput => {
          const cp = 250 + random(60);
          return sourceRun(index * gap + random(2), pick(SOURCES, "unknown"), cp, {
            id: `run-${index}`,
            sourceId: `made-${index}`,
            averageSpeedMps: 3 + random(40) / 100,
            bestPowers: random(4) === 0 ? [] : curveOf(cp),
            strydCpWatts: random(6) === 0 ? cp : null,
            ...(random(6) === 0 ? { averagePowerW: null, powerW: [], bestPowers: [] } : {}),
          });
        };
        const inputs = shuffled(Arr.makeBy(36, madeRun), random);
        const sql = yield* openMemoryStore;
        const live = new Map<string, RecordRunInput>();
        // In half of the sequences only the runs change the active source.
        const staysAutomatic = seed % 2 === 0;
        let mode: PowerSourceMode = "auto";
        // From the middle of the runs on, the critical power of a pod run is the manual one.
        const setManual = (store: UserStoreSql) =>
          updateSettings(store, {
            cpMode: "manual",
            manualCpWatts: 301,
            manualCpSource: "pod",
          }).pipe(
            Effect.provideService(Clock.Clock, clockAt(Date.parse(`${seasonDay(40)}T12:00:00Z`))),
          );
        const manualAt = random(inputs.length);
        const setManualBefore = (index: number) =>
          index === manualAt ? Effect.asVoid(setManual(sql)) : Effect.void;
        for (const [index, input] of inputs.entries()) {
          yield* setManualBefore(index);
          yield* recordAll(sql, [input]);
          live.set(input.id, input);
          const target = pick([...live.values()], input);
          const action = random(6);
          if (action === 0) {
            yield* deleteRun(sql, target.id);
            live.delete(target.id);
          } else if (action === 1) {
            const powerSource = pick(SOURCES, "unknown");
            yield* updateRun(sql, target.id, { powerSource });
            live.set(target.id, { ...target, powerSource });
          } else if (action === 2) {
            const cp = 240 + random(60);
            const trimmed = {
              ...target,
              averagePowerW: cp * 0.8,
              powerW: Arr.makeBy(1200, () => cp * 0.8),
              bestPowers: curveOf(cp),
              durationSec: 1200,
            };
            yield* applyRunMetricsUpdate(sql, target.id, updateOf(trimmed));
            live.set(target.id, trimmed);
          } else if (action === 3 && !staysAutomatic) {
            mode = pick(MODES, "auto");
            yield* updateSettings(sql, { powerSourceMode: mode });
          }
          if (random(5) === 0) {
            yield* getPrediction(sql, NOW, MADE_MODEL);
          }
        }
        const fresh = yield* openMemoryStore;
        yield* updateSettings(fresh, { powerSourceMode: mode });
        yield* setManual(fresh);
        yield* recordAll(fresh, shuffled([...live.values()], random));
        const values = yield* modelValues(sql);
        expect(values).toEqual(yield* modelValues(fresh));
        expect(Arr.filter(values.runs, (run) => !(Number(run["load"]) > 0))).toEqual([]);
      }),
    );
  }
});
