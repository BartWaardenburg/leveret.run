import type { GoalRace } from "@leveret/contract/Plan";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { updateRunMetrics } from "../src/userStore/documents.ts";
import { putPlan, updateSettings } from "../src/userStore/entities.ts";
import { getPrediction, getPredictionEffect } from "../src/userStore/predictions.ts";
import type {
  RecordRunInput,
  StoredRunMetricsUpdate,
  UserStoreSql,
} from "../src/userStore/schema.ts";
import {
  deleteRun,
  getFitnessReport,
  getRun,
  migrateStore,
  purgeUserStoreData,
  recordWatchRecording,
  updateRun,
} from "../src/userStore/store.ts";
import { clockAt } from "./support/plan.ts";
import {
  MADE_MODEL,
  predictionTables,
  recordAll,
  seasonDay,
  seasonRace,
  seasonRun,
} from "./support/prediction.ts";
import { interruptAfter, openMemoryStore, setTimeZone } from "./support/userStore.ts";

const NOW = Date.parse("2026-08-20T12:00:00Z");

const GOAL: GoalRace = {
  name: "Goal",
  date: "2026-10-18",
  distanceKm: 15,
  targetMinSec: 4500,
  targetMaxSec: 4700,
};

const setGoal = (sql: UserStoreSql, goalRace: GoalRace | null) =>
  putPlan(sql, { goalRace, blockWeeks: [], adaptations: [] }, NOW);

const read = (sql: UserStoreSql, model = MADE_MODEL) => getPrediction(sql, NOW, model);

/** The tables after a read, so each row is current. */
const currentTables = (sql: UserStoreSql, model = MADE_MODEL) =>
  Effect.andThen(read(sql, model), predictionTables(sql));

const at =
  (moment: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, Clock.Clock, clockAt(Date.parse(moment)));

const season = Arr.makeBy(20, (index) => seasonRun(index * 3));

const updateOf = (input: RecordRunInput): StoredRunMetricsUpdate => ({
  durationSec: input.durationSec,
  distanceM: input.distanceM,
  averagePowerW: input.averagePowerW,
  maxPowerW: input.maxPowerW,
  averageHeartRateBpm: input.averageHeartRateBpm,
  maxHeartRateBpm: input.maxHeartRateBpm,
  averageSpeedMps: input.averageSpeedMps,
  averageCadenceSpm: input.averageCadenceSpm,
  elevationGainM: input.elevationGainM,
  signature64: input.signature64,
  bestPowers: input.bestPowers,
  bestEfforts: input.bestEfforts ?? [],
  decouplingPct: null,
  efficiencyWPerBpm: null,
  powerW: input.powerW,
  trimStartSec: null,
  trimEndSec: null,
  originalDurationSec: input.durationSec,
});

/** The tables of a new store that gets `inputs` in this order, with a race mark on `raceIds`. */
const tablesOf = (inputs: ReadonlyArray<RecordRunInput>, raceIds: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const sql = yield* openMemoryStore;
    yield* recordAll(sql, inputs);
    yield* Effect.forEach(raceIds, (id) => updateRun(sql, id, { isRace: true }));
    return yield* currentTables(sql);
  });

describe("the rows of an ingest", () => {
  it.effect("holds one row for each standard distance and the goal distance", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* setGoal(sql, GOAL);
      yield* recordAll(sql, season);
      yield* read(sql);
      const rows = yield* sql.exec(
        "SELECT distance_m FROM predictions WHERE run_id = ? ORDER BY distance_m",
        ["run-57"],
      );
      expect(Arr.map(rows, (row) => row["distance_m"])).toEqual([
        5000, 10_000, 15_000, 21_097.5, 42_195,
      ]);
    }),
  );

  it.effect("stays the same when the same writes repeat", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const race = seasonRace(40, 3000);
      yield* setGoal(sql, GOAL);
      yield* recordAll(sql, [...season, race]);
      yield* updateRun(sql, "run-40", { isRace: true });
      const before = yield* currentTables(sql);
      yield* recordAll(sql, [...season, race]);
      yield* updateRun(sql, "run-40", { isRace: true });
      yield* setGoal(sql, GOAL);
      expect(before.races).toHaveLength(1);
      expect(yield* predictionTables(sql)).toEqual(before);
      expect(yield* currentTables(sql)).toEqual(before);
    }),
  );

  it.effect("does not depend on a write in the middle of a read or of another write", () =>
    Effect.gen(function* () {
      const expected = yield* tablesOf(season);
      const [early, late] = [Arr.take(season, 19), Arr.drop(season, 19)];
      const first = [
        { act: read, pattern: /FROM training_plan/u },
        { act: read, pattern: /DELETE FROM predictions/u },
        { act: (sql: UserStoreSql) => recordAll(sql, late), pattern: /INSERT INTO runs/u },
      ];
      for (const { act, pattern } of first) {
        const plain = yield* openMemoryStore;
        yield* recordAll(plain, early);
        const { arm, sql } = interruptAfter(plain, pattern);
        arm(recordAll(plain, late));
        yield* act(sql);
        expect(yield* currentTables(plain)).toEqual(expected);
      }
    }),
  );

  it.effect("computes again only after a change", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, season);
      const first = yield* at("2026-08-01T00:00:00Z")(read(sql));
      const second = yield* at("2026-08-02T00:00:00Z")(read(sql));
      expect(second).toEqual(first);
      yield* recordAll(sql, [seasonRun(1)]);
      const third = yield* at("2026-08-03T00:00:00Z")(read(sql));
      expect(third.computedAt).toBe(Date.parse("2026-08-03T00:00:00Z"));
    }),
  );
});

describe("a change of an earlier day", () => {
  const races = [seasonRace(20, 3000), seasonRace(41, 3060)];
  const raceIds = ["run-20", "run-41"];
  const all = [...season, ...races];

  it.effect("gives equal tables for an import in date order and in reverse order", () =>
    Effect.gen(function* () {
      const forward = yield* tablesOf(all, raceIds);
      expect(forward.predictions.length).toBeGreaterThan(50);
      expect(forward.races).toHaveLength(2);
      expect(yield* tablesOf(Arr.reverse(all), raceIds)).toEqual(forward);
    }),
  );

  it.effect("gives equal tables with a read after each import", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* Effect.forEach(Arr.reverse(all), (input) =>
        Effect.gen(function* () {
          yield* recordAll(sql, [input]);
          if (Arr.contains(raceIds, input.id)) {
            yield* updateRun(sql, input.id, { isRace: true });
          }
          yield* read(sql);
        }),
      );
      expect(yield* predictionTables(sql)).toEqual(yield* tablesOf(all, raceIds));
    }),
  );

  it.effect("a trim and a restore give the tables of the changed runs", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, all);
      yield* Effect.forEach(raceIds, (id) => updateRun(sql, id, { isRace: true }));
      const before = yield* currentTables(sql);
      const original = seasonRun(12);
      const trimmed = seasonRun(12, {
        durationSec: 1500,
        averageSpeedMps: 3.4,
        bestPowers: [],
        bestEfforts: [],
      });
      yield* updateRunMetrics(sql, "run-12", updateOf(trimmed), NOW, MADE_MODEL);
      const changed = Arr.map(all, (input) => (input.id === "run-12" ? trimmed : input));
      const after = yield* currentTables(sql);
      expect(after).not.toEqual(before);
      expect(after).toEqual(yield* tablesOf(changed, raceIds));
      yield* updateRunMetrics(sql, "run-12", updateOf(original), NOW, MADE_MODEL);
      expect(yield* currentTables(sql)).toEqual(before);
    }),
  );

  it.effect("a deleted run leaves no row, and a late repeat of its upload brings none back", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, all);
      yield* Effect.forEach(raceIds, (id) => updateRun(sql, id, { isRace: true }));
      yield* read(sql);
      yield* deleteRun(sql, "run-20");
      const expected = yield* tablesOf(
        Arr.filter(all, (input) => input.id !== "run-20"),
        ["run-41"],
      );
      expect(yield* currentTables(sql)).toEqual(expected);
      yield* deleteRun(sql, "run-20");
      yield* recordWatchRecording(sql, seasonRace(20, 3000));
      expect(yield* currentTables(sql)).toEqual(expected);
    }),
  );
});

describe("a marked race", () => {
  const raceRow = (durationSec: number) =>
    Effect.gen(function* () {
      const race = seasonRace(41, durationSec, {
        averagePowerW: 350,
        bestPowers: Arr.map([120, 300, 600, 900], (seconds) => ({
          durationSec: seconds,
          watts: 340 + 20_000 / seconds,
        })),
      });
      const { races } = yield* tablesOf([...season, race], ["run-41"]);
      const { actual_seconds: actual, ...prediction } = races[0] ?? {};
      return { actual, prediction };
    });

  it.effect("keeps its prediction when its time changes", () =>
    Effect.gen(function* () {
      const fast = yield* raceRow(2400);
      const slow = yield* raceRow(3300);
      expect([fast.actual, slow.actual]).toEqual([2400, 3300]);
      expect(fast.prediction["seconds"]).toBeGreaterThan(0);
      expect(slow.prediction).toEqual(fast.prediction);
    }),
  );

  it.effect("appears in the back-test, and 5 of them set the range", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const days = [20, 26, 32, 38, 44];
      yield* recordAll(sql, [...season, ...Arr.map(days, (day) => seasonRace(day, 3300 + day))]);
      yield* Effect.forEach(Arr.take(days, 4), (day) =>
        updateRun(sql, `run-${day}`, { isRace: true }),
      );
      const four = yield* read(sql);
      expect(Arr.map(four.backtest.rows, (row) => row.runId)).toEqual([
        "run-20",
        "run-26",
        "run-32",
        "run-38",
      ]);
      expect(four.standard[0]?.rangeSource).toBe("published");
      yield* updateRun(sql, "run-44", { isRace: true });
      const five = yield* read(sql);
      expect(five.backtest.raceCount).toBe(5);
      expect(Arr.map(five.standard, (row) => row.rangeSource)).toEqual(
        Arr.makeBy(4, () => "own-races"),
      );
      yield* updateRun(sql, "run-44", { isRace: false });
      expect(yield* read(sql)).toMatchObject({ backtest: four.backtest, standard: four.standard });
    }),
  );

  it.effect("is set for a run on the goal day within 3 % of the goal distance", () =>
    Effect.gen(function* () {
      const goal = { ...GOAL, date: seasonDay(41), distanceKm: 10 };
      const isRace = (sql: UserStoreSql, id: string) =>
        Effect.map(getRun(sql, id), (run) => run?.isRace);
      const sql = yield* openMemoryStore;
      yield* setGoal(sql, goal);
      yield* recordAll(sql, [
        seasonRace(41, 3000, { distanceM: 10_290 }),
        seasonRace(41, 3000, {
          id: "far",
          sourceId: "far",
          startedAt: Date.parse(`${seasonDay(41)}T15:00:00Z`),
          distanceM: 10_310,
        }),
        seasonRace(42, 3000),
      ]);
      expect(yield* isRace(sql, "run-41")).toBe(true);
      expect(yield* isRace(sql, "far")).toBe(false);
      expect(yield* isRace(sql, "run-42")).toBe(false);

      yield* updateRun(sql, "run-41", { isRace: false });
      yield* setGoal(sql, { ...goal, name: "Renamed" });
      expect(yield* isRace(sql, "run-41")).toBe(false);
      yield* setGoal(sql, { ...goal, date: seasonDay(42) });
      expect(yield* isRace(sql, "run-42")).toBe(true);
    }),
  );
});

describe("the critical power of a prediction", () => {
  it.effect("follows a switch to manual from the day of the switch on", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, season);
      const fitted = yield* read(sql);
      expect(fitted.cp?.source).toBe("fitted");
      const manual = { cpMode: "manual", manualCpWatts: 320 } as const;
      yield* at(`${seasonDay(58)}T12:00:00Z`)(updateSettings(sql, manual));
      const switched = yield* read(sql);
      expect(switched.cp).toEqual({ watts: 320, source: "manual" });
      expect(switched.standard[1]?.seconds).toBeLessThan(fitted.standard[1]?.seconds ?? 0);
      expect(switched.history.at(-1)).toMatchObject({ date: seasonDay(58), runId: null });
      expect(Arr.dropRight(switched.history, 1)).toEqual(fitted.history);

      // A late import computes the days before the switch with the fitted value again.
      yield* recordAll(sql, [seasonRun(1)]);
      const rows = yield* Effect.andThen(
        read(sql),
        sql.exec("SELECT date, cp_source FROM predictions WHERE cp_source = 'manual'"),
      );
      expect(Arr.dedupe(Arr.map(rows, (row) => row["date"]))).toEqual([seasonDay(58)]);

      yield* at(`${seasonDay(59)}T12:00:00Z`)(updateSettings(sql, { cpMode: "auto" }));
      expect((yield* read(sql)).cp?.source).toBe("fitted");
    }),
  );

  it.effect("starts on the local day of the runner on both sides of midnight", () =>
    Effect.gen(function* () {
      const dateOf = (moment: string) =>
        Effect.gen(function* () {
          const sql = yield* openMemoryStore;
          yield* setTimeZone(sql, "Europe/Amsterdam");
          yield* at(moment)(updateSettings(sql, { cpMode: "manual", manualCpWatts: 300 }));
          return (yield* sql.exec("SELECT date FROM cp_settings"))[0]?.["date"];
        });
      expect(yield* dateOf("2026-08-10T21:59:59Z")).toBe("2026-08-10");
      expect(yield* dateOf("2026-08-10T22:00:00Z")).toBe("2026-08-11");
    }),
  );
});

describe("the goal and the effect of a run", () => {
  it.effect("gives the critical power that the middle of the goal range needs", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* setGoal(sql, GOAL);
      yield* recordAll(sql, season);
      const { cp, goal, target } = yield* read(sql);
      const watts = cp?.watts ?? Number.NaN;
      // At one speed per watt, the time goes with one over the critical power.
      const required = (watts * (goal?.seconds ?? Number.NaN)) / 4600;
      expect(goal).toMatchObject({ distanceM: 15_000 });
      expect(target).toEqual({
        targetSeconds: 4600,
        requiredCpWatts: expect.closeTo(required, 6),
        gapWatts: expect.closeTo(required - watts, 6),
        insideRange: false,
      });
    }),
  );

  it.effect("equals the difference of two stored rows, also after a race", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* setGoal(sql, GOAL);
      yield* recordAll(sql, season);
      const effect = yield* getPredictionEffect(sql, "run-9", MADE_MODEL);
      const rows = yield* sql.exec(
        "SELECT seconds FROM predictions WHERE distance_m = 15000 AND run_id IN ('run-6', 'run-9') ORDER BY date",
      );
      expect(effect).toEqual({
        distanceM: 15_000,
        beforeSeconds: rows[0]?.["seconds"],
        afterSeconds: rows[1]?.["seconds"],
      });
      expect(effect?.beforeSeconds).not.toBe(effect?.afterSeconds);
      expect(yield* getPredictionEffect(sql, "run-3", MADE_MODEL)).toBeNull();
      expect(yield* getPredictionEffect(sql, "run-6", MADE_MODEL)).toBeNull();
      expect(yield* getPredictionEffect(sql, "unknown", MADE_MODEL)).toBeNull();
      yield* setGoal(sql, null);
      expect((yield* getPredictionEffect(sql, "run-9", MADE_MODEL))?.distanceM).toBe(21_097.5);
    }),
  );

  it.effect("has no goal prediction for a distance outside the model", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, season);
      yield* setGoal(sql, { ...GOAL, distanceKm: 100 });
      const source = yield* read(sql);
      expect(source).toMatchObject({ goal: null, target: null, refusal: null, history: [] });
      expect(source.standard).toHaveLength(4);
    }),
  );
});

describe("the model of the rows", () => {
  it.effect("computes each row again for another version", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, season);
      const versionsAfter = (model: typeof MADE_MODEL) =>
        Effect.map(currentTables(sql, model), ({ predictions }) =>
          Arr.dedupe(Arr.map(predictions, (row) => row["model_version"])),
        );
      expect(yield* versionsAfter(MADE_MODEL)).toEqual(["made-v1"]);
      const before = yield* predictionTables(sql);
      expect(yield* versionsAfter({ ...MADE_MODEL, version: "made-v2" })).toEqual(["made-v2"]);
      const after = yield* predictionTables(sql);
      expect(after.predictions).toHaveLength(before.predictions.length);
    }),
  );
});

const NamedRow = Schema.Struct({ name: Schema.String });

const namesOf = (sql: UserStoreSql, query: string) =>
  Effect.gen(function* () {
    const rows = yield* Schema.decodeUnknownEffect(Schema.Array(NamedRow))(yield* sql.exec(query));
    return Arr.map(rows, (row) => row.name);
  });

/** Copies each row of a current store to an empty store of version 10. */
const copyToVersion10 = (from: UserStoreSql, to: UserStoreSql) =>
  Effect.gen(function* () {
    yield* migrateStore(to, 10);
    yield* to.exec("PRAGMA foreign_keys = OFF");
    const tables = yield* namesOf(
      to,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'store_meta'",
    );
    for (const table of tables) {
      const columns = yield* namesOf(to, `SELECT name FROM pragma_table_info('${table}')`);
      const list = Arr.join(columns, ", ");
      const marks = Arr.join(
        Arr.map(columns, () => "?"),
        ", ",
      );
      for (const row of yield* from.exec(`SELECT ${list} FROM ${table} ORDER BY rowid`)) {
        yield* to.exec(
          `INSERT INTO ${table} (${list}) VALUES (${marks})`,
          Arr.map(columns, (column) => row[column] ?? null),
        );
      }
    }
  });

describe("migration 11", () => {
  it.effect("gives a populated store of version 10 its predictions and its W'", () =>
    Effect.gen(function* () {
      const current = yield* openMemoryStore;
      yield* setGoal(current, GOAL);
      yield* recordAll(current, season);
      const old = yield* openMemoryStore;
      yield* copyToVersion10(current, old);
      expect((yield* old.exec("SELECT COUNT(*) AS runs FROM runs"))[0]).toEqual({ runs: 20 });

      expect(yield* migrateStore(old)).toEqual({ previousVersion: 10, currentVersion: 11 });
      expect(yield* currentTables(old)).toEqual(yield* currentTables(current));
      const report = yield* getFitnessReport(current);
      expect(report.latestWPrimeJoules).toBeCloseTo(15_000, -3);
      expect(yield* getFitnessReport(old)).toEqual(report);
      expect(yield* getFitnessReport(old)).toEqual(report);
      expect((yield* getRun(old, "run-0"))?.isRace).toBe(false);
    }),
  );

  it.effect("keeps a manual critical power for each earlier day", () =>
    Effect.gen(function* () {
      const current = yield* openMemoryStore;
      yield* recordAll(current, season);
      yield* updateSettings(current, { cpMode: "manual", manualCpWatts: 300 });
      const old = yield* openMemoryStore;
      yield* copyToVersion10(current, old);
      const source = yield* read(old);
      expect(source.cp).toEqual({ watts: 300, source: "manual" });
      const rows = yield* old.exec("SELECT DISTINCT cp_source FROM predictions");
      expect(rows).toEqual([{ cp_source: "manual" }]);
    }),
  );
});

describe("the W' of the latest critical power", () => {
  it.effect("follows an ingest, a trim and a delete", () =>
    Effect.gen(function* () {
      const curve = (wPrime: number) =>
        Arr.map([120, 300, 600, 900], (durationSec) => ({
          durationSec,
          watts: 270 + wPrime / durationSec,
        }));
      const latest = (sql: UserStoreSql) =>
        Effect.map(getFitnessReport(sql), (report) => report.latestWPrimeJoules);
      const sql = yield* openMemoryStore;
      expect(yield* latest(sql)).toBeNull();
      yield* recordAll(sql, [seasonRun(0, { bestPowers: curve(15_000) })]);
      expect(yield* latest(sql)).toBe(15_000);
      yield* recordAll(sql, [seasonRun(3, { bestPowers: curve(18_000) })]);
      expect(yield* latest(sql)).toBe(18_000);
      yield* updateRunMetrics(
        sql,
        "run-3",
        updateOf(seasonRun(3, { bestPowers: curve(16_000) })),
        NOW,
      );
      expect(yield* latest(sql)).toBe(16_000);
      yield* deleteRun(sql, "run-3");
      expect(yield* latest(sql)).toBe(15_000);
    }),
  );
});

describe("the critical power of the fitness and of the prediction", () => {
  /** The last run has a lower power than the runs before it, so its fit needs them. */
  const falling = Arr.map(season, (run, index) => ({
    ...run,
    bestPowers: Arr.map(run.bestPowers, (point) => ({ ...point, watts: point.watts - index })),
  }));

  const fitnessOf = (sql: UserStoreSql) =>
    Effect.gen(function* () {
      const report = yield* getFitnessReport(sql);
      return {
        latestCpWatts: report.latestCpWatts,
        latestWPrimeJoules: report.latestWPrimeJoules,
        cpHistory: report.cpHistory,
      };
    });

  it.effect("is one value after an import in date order, in reverse order and in a mix", () =>
    Effect.gen(function* () {
      const [first, ...rest] = falling;
      const orders = [falling, Arr.reverse(falling), [...rest, ...(first ? [first] : [])]];
      const reports = yield* Effect.forEach(orders, (order) =>
        Effect.gen(function* () {
          const sql = yield* openMemoryStore;
          yield* recordAll(sql, order);
          const report = yield* fitnessOf(sql);
          expect((yield* read(sql)).cp).toEqual({ watts: report.latestCpWatts, source: "fitted" });
          return report;
        }),
      );
      expect(reports[1]).toEqual(reports[0]);
      expect(reports[2]).toEqual(reports[0]);
    }),
  );

  it.effect("gives each run the load of its critical power in both orders", () =>
    Effect.gen(function* () {
      // Alone, the last run has a critical power that is 38 W below the one of its window.
      const long = Arr.map(season, (run, index) => ({
        ...run,
        bestPowers: Arr.map([120, 300, 600, 900], (durationSec) => ({
          durationSec,
          watts: 300 - 2 * index + 15_000 / durationSec,
        })),
        powerW: Arr.makeBy(3600, () => 240),
        durationSec: 3600,
      }));
      const [forward, backward] = yield* Effect.forEach([long, Arr.reverse(long)], (order) =>
        Effect.gen(function* () {
          const sql = yield* openMemoryStore;
          yield* recordAll(sql, order);
          return Arr.map(yield* sql.exec("SELECT load FROM runs ORDER BY started_at"), (row) =>
            Number(row["load"]),
          );
        }),
      );
      // Each refit rounds the load to 0.1.
      const errors = Arr.map(forward ?? [], (load, index) =>
        Math.abs(load - (backward?.[index] ?? 0)),
      );
      expect(Math.max(...errors)).toBeLessThan(0.35);
    }),
  );

  it.effect("takes a late import of the same day into each run of that day", () =>
    Effect.gen(function* () {
      const morning = seasonRun(60, { startedAt: Date.parse(`${seasonDay(60)}T06:00:00Z`) });
      const evening = { ...seasonRun(60), id: "evening", sourceId: "evening" };
      const [forward, backward] = yield* Effect.forEach(
        [
          [morning, evening],
          [evening, morning],
        ],
        (order) =>
          Effect.gen(function* () {
            const sql = yield* openMemoryStore;
            yield* recordAll(sql, [...falling, ...order]);
            expect((yield* read(sql)).cp?.watts).toBe((yield* fitnessOf(sql)).latestCpWatts);
            return (yield* fitnessOf(sql)).latestCpWatts;
          }),
      );
      expect(backward).toBe(forward);
    }),
  );

  it.effect("changes no run whose window does not hold the late import", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const changeSeqs = () => sql.exec("SELECT id, change_seq FROM runs ORDER BY id");
      yield* recordAll(sql, [seasonRun(91), seasonRun(100)]);
      const before = yield* changeSeqs();
      yield* recordAll(sql, [seasonRun(0)]);
      expect(Arr.filter(yield* changeSeqs(), (row) => row["id"] !== "run-0")).toEqual(before);
    }),
  );

  it.effect("becomes one value in a version 10 store with an import out of date order", () =>
    Effect.gen(function* () {
      const current = yield* openMemoryStore;
      yield* recordAll(current, falling);
      const old = yield* openMemoryStore;
      yield* copyToVersion10(current, old);
      // An older version fitted a run with the runs that the store held at its import.
      yield* old.exec("UPDATE cp_history SET leveret_cp_watts = 200 WHERE run_id = 'run-57'");
      yield* migrateStore(old);
      expect(yield* fitnessOf(old)).toEqual(yield* fitnessOf(current));
      expect((yield* read(old)).cp?.watts).toBe((yield* fitnessOf(old)).latestCpWatts);
    }),
  );
});

describe("the purge", () => {
  it.effect("leaves no table", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, season);
      yield* read(sql);
      yield* purgeUserStoreData(sql);
      expect(yield* sql.exec("SELECT name FROM sqlite_master")).toEqual([]);
      expect((yield* read(sql)).refusal).toBe("no-cp");
    }),
  );
});
