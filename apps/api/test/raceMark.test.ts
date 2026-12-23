import type { GoalRace } from "@leveret/contract/Plan";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { updateRunMetrics } from "../src/userStore/documents.ts";
import { getPrediction } from "../src/userStore/predictions.ts";
import type {
  PlanWriteError,
  StaleZoneFillError,
  UserStoreError,
  UserStoreMigrationError,
  UserStoreSql,
} from "../src/userStore/schema.ts";
import { getRun, listRuns, migrateStore, updateRun } from "../src/userStore/store.ts";
import {
  copyToVersion10,
  GOAL,
  MADE_MODEL,
  NOW,
  recordAll,
  seasonDay,
  seasonRace,
  seasonRun,
  setGoal,
  updateOf,
} from "./support/prediction.ts";
import { openMemoryStore, setTimeZone } from "./support/userStore.ts";

const AMSTERDAM = "Europe/Amsterdam";
const season = Arr.makeBy(3, (index) => seasonRun(index * 3 + 26));
const goalOn = (day: number, distanceKm = 10): GoalRace => ({
  ...GOAL,
  date: seasonDay(day),
  distanceKm,
});

/** A run of 12 km that starts at 00:30 on day 41 in Amsterdam, and on day 40 in UTC. */
const nightRace = seasonRace(41, 3000, {
  startedAt: Date.parse(`${seasonDay(40)}T22:30:00Z`),
  distanceM: 12_000,
});

/** The mark in the run, in the list, and in the back-test. They must agree. */
const markOf = (sql: UserStoreSql, id: string) =>
  Effect.gen(function* () {
    const run = yield* getRun(sql, id);
    const listed = Arr.filter((yield* listRuns(sql)).items, (entry) => entry.id === id);
    const { backtest } = yield* getPrediction(sql, NOW, MADE_MODEL);
    const marks = [
      run?.isRace,
      listed[0]?.isRace,
      Arr.some(backtest.rows, (row) => row.runId === id),
    ];
    expect(Arr.dedupe(marks), id).toHaveLength(1);
    return marks[0];
  });

const seqOf = (sql: UserStoreSql, id: string) =>
  Effect.map(getRun(sql, id), (run) => run?.changeSeq ?? 0);

const permutations = <A>(values: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> =>
  values.length === 0
    ? [[]]
    : Arr.flatMap(values, (value, index) =>
        Arr.map(permutations(Arr.remove(values, index)), (rest) => [value, ...rest]),
      );

const setZone = (sql: UserStoreSql) => setTimeZone(sql, AMSTERDAM);
const setTheGoal = (sql: UserStoreSql) => setGoal(sql, goalOn(41));
const trimToGoal = (sql: UserStoreSql) =>
  updateRunMetrics(
    sql,
    "run-41",
    updateOf({ ...nightRace, distanceM: 10_100 }),
    null,
    NOW,
    MADE_MODEL,
  );
const choose = (isRace: boolean) => (sql: UserStoreSql) => updateRun(sql, "run-41", { isRace });

/** A store whose runs have no zone, as before migration 10. */
const openStore = Effect.gen(function* () {
  const sql = yield* openMemoryStore;
  yield* recordAll(sql, [...season, nightRace]);
  yield* sql.exec("UPDATE runs SET time_zone = NULL, local_date = NULL");
  return sql;
});

const markAfter = (
  writes: ReadonlyArray<
    (
      sql: UserStoreSql,
    ) => Effect.Effect<
      unknown,
      PlanWriteError | StaleZoneFillError | UserStoreError | UserStoreMigrationError
    >
  >,
) =>
  Effect.gen(function* () {
    const sql = yield* openStore;
    yield* Effect.forEach(writes, (write) => write(sql));
    return yield* markOf(sql, "run-41");
  });

describe("the race mark without a choice of the runner", () => {
  it.effect("matches the goal after a zone, a goal and a trim in each order", () =>
    Effect.gen(function* () {
      const marks = yield* Effect.forEach(
        permutations([setZone, setTheGoal, trimToGoal]),
        markAfter,
      );
      expect(marks).toEqual(Arr.makeBy(6, () => true));
    }),
  );

  it.effect("stops when the goal, the trim or the distance no longer match", () =>
    Effect.gen(function* () {
      const matching = [setZone, trimToGoal, setTheGoal];
      const restore = (sql: UserStoreSql) =>
        updateRunMetrics(sql, "run-41", updateOf(nightRace), null, NOW, MADE_MODEL);
      expect(yield* markAfter(matching)).toBe(true);
      expect(yield* markAfter([...matching, restore])).toBe(false);
      expect(yield* markAfter([...matching, (sql) => setGoal(sql, goalOn(42))])).toBe(false);
      expect(yield* markAfter([...matching, (sql) => setGoal(sql, goalOn(41, 21.1))])).toBe(false);
      expect(yield* markAfter([...matching, (sql) => setGoal(sql, null)])).toBe(false);
    }),
  );

  it.effect("stops when the zone moves the run away from the goal day", () =>
    Effect.gen(function* () {
      const onUtcDay = [trimToGoal, (sql: UserStoreSql) => setGoal(sql, goalOn(40))];
      expect(yield* markAfter(onUtcDay)).toBe(true);
      expect(yield* markAfter([...onUtcDay, setZone])).toBe(false);
    }),
  );

  it.effect("exists after the migration of a store with a goal", () =>
    Effect.gen(function* () {
      const current = yield* openMemoryStore;
      yield* recordAll(current, [...season, seasonRace(41, 3000)]);
      yield* setGoal(current, goalOn(41));
      const old = yield* openMemoryStore;
      yield* copyToVersion10(current, old);
      yield* migrateStore(old);
      expect(yield* markOf(old, "run-41")).toBe(true);
      expect(yield* markOf(old, "run-32")).toBe(false);
    }),
  );

  it.effect("gives only the runs whose mark changes the change number of a new goal", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* recordAll(sql, [...season, seasonRace(41, 3000), seasonRace(43, 3000)]);
      yield* setGoal(sql, goalOn(41));
      const other = yield* seqOf(sql, "run-32");
      const { changeSeq } = yield* setGoal(sql, goalOn(43));
      expect(yield* seqOf(sql, "run-41")).toBe(changeSeq);
      expect(yield* seqOf(sql, "run-43")).toBe(changeSeq);
      expect(yield* seqOf(sql, "run-32")).toBe(other);
      yield* setGoal(sql, { ...goalOn(43), name: "Renamed" });
      expect(yield* seqOf(sql, "run-43")).toBe(changeSeq);
    }),
  );
});

describe("the race mark with a choice of the runner", () => {
  for (const isRace of [true, false]) {
    it.effect(`is the choice ${isRace} after a zone, a goal and a trim in each order`, () =>
      Effect.gen(function* () {
        const orders = permutations([choose(isRace), setZone, setTheGoal, trimToGoal]);
        expect(Arr.dedupe(yield* Effect.forEach(orders, markAfter))).toEqual([isRace]);
        const clearGoal = (sql: UserStoreSql) => setGoal(sql, null);
        const writes = [setZone, setTheGoal, trimToGoal, choose(isRace), clearGoal];
        expect(yield* markAfter(writes)).toBe(isRace);
      }),
    );
  }

  it.effect("stays when a patch without a mark follows", () =>
    Effect.gen(function* () {
      const rename = (sql: UserStoreSql) => updateRun(sql, "run-41", { title: "Night run" });
      const matching = [setZone, trimToGoal, setTheGoal];
      expect(yield* markAfter([...matching, choose(false), rename])).toBe(false);
      // A rename stores no choice, so the run still follows the goal.
      expect(yield* markAfter([rename, ...matching])).toBe(true);
      expect(yield* markAfter([...matching, rename, (sql) => setGoal(sql, null)])).toBe(false);
    }),
  );
});

describe("the race mark after the runner takes the choice back", () => {
  it.effect("follows the goal again", () =>
    Effect.gen(function* () {
      const automatic = (sql: UserStoreSql) => updateRun(sql, "run-41", { raceMark: "automatic" });
      const matching = [setZone, trimToGoal, setTheGoal];
      expect(yield* markAfter([...matching, choose(false)])).toBe(false);
      expect(yield* markAfter([...matching, choose(false), automatic])).toBe(true);
      expect(yield* markAfter([setZone, choose(true), automatic])).toBe(false);
      expect(yield* markAfter([setZone, choose(true), automatic, trimToGoal, setTheGoal])).toBe(
        true,
      );
    }),
  );

  it.effect("computes the prediction again", () =>
    Effect.gen(function* () {
      const sql = yield* openStore;
      yield* setZone(sql);
      yield* choose(true)(sql);
      expect((yield* getPrediction(sql, NOW, MADE_MODEL)).backtest.rows).toMatchObject([
        { runId: "run-41" },
      ]);
      yield* updateRun(sql, "run-41", { raceMark: "automatic" });
      expect((yield* getPrediction(sql, NOW, MADE_MODEL)).backtest.rows).toEqual([]);
    }),
  );

  it.effect("tells if the mark is a choice", () =>
    Effect.gen(function* () {
      const sql = yield* openStore;
      const chosen = (yield* choose(false)(sql))?.raceMark;
      const automatic = (yield* updateRun(sql, "run-41", { raceMark: "automatic" }))?.raceMark;
      const edited = (yield* updateRun(sql, "run-41", { title: "Night" }))?.raceMark;
      expect([chosen, automatic, edited]).toEqual(["chosen", "automatic", "automatic"]);
    }),
  );
});
