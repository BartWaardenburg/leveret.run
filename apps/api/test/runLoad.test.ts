import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type { RecordRunInput, UserStoreSql } from "../src/userStore/schema.ts";
import { deleteRun, migrateStore } from "../src/userStore/store.ts";
import { copyToVersion10, recordAll, seasonDay } from "./support/prediction.ts";
import { runInput } from "./support/runs.ts";
import { openMemoryStore } from "./support/userStore.ts";

const curveOf = (cpWatts: number): RecordRunInput["bestPowers"] =>
  Arr.map([120, 300, 600, 900], (durationSec) => ({
    durationSec,
    watts: cpWatts + 15_000 / durationSec,
  }));

/** Half-hour runs whose critical power falls by 0.1 W each day, so each late import changes each later fit. */
const falling = Arr.makeBy(40, (index) =>
  runInput(`run-${index}`, `${seasonDay(index)}T07:00:00Z`, {
    bestPowers: curveOf(290 - index / 10),
    powerW: Arr.makeBy(1800, (second) => 250 + (second % 61)),
  }),
);

const loadsOf = (sql: UserStoreSql) =>
  Effect.all({
    runs: sql.exec("SELECT id, load FROM runs ORDER BY started_at"),
    fitness: sql.exec("SELECT date, load, fitness, fatigue, form FROM fitness_daily ORDER BY date"),
  });

const importOf = (inputs: ReadonlyArray<RecordRunInput>) =>
  Effect.gen(function* () {
    const sql = yield* openMemoryStore;
    yield* recordAll(sql, inputs);
    return yield* loadsOf(sql);
  });

describe("the load of a run after a change of its critical power", () => {
  it.effect("has the same digits after an import in date order, in reverse and in a mix", () =>
    Effect.gen(function* () {
      const forward = yield* importOf(falling);
      expect(yield* importOf(Arr.reverse(falling))).toEqual(forward);
      const [even, odd] = Arr.partition(falling, (_, index) =>
        index % 2 === 0 ? Result.fail(_) : Result.succeed(_),
      );
      expect(yield* importOf([...odd, ...Arr.reverse(even)])).toEqual(forward);
    }),
  );

  it.effect("returns to the first digits when a late import is deleted", () =>
    Effect.gen(function* () {
      const old = yield* openMemoryStore;
      const current = yield* openMemoryStore;
      const powerless = runInput("powerless", `${seasonDay(45)}T07:00:00Z`, {
        averagePowerW: null,
        bestPowers: [],
        powerW: [],
      });
      yield* recordAll(current, [...falling.slice(20), powerless]);
      yield* copyToVersion10(current, old);
      yield* migrateStore(old);
      const before = yield* loadsOf(old);
      // The migration keeps a load whose critical power stays the same.
      expect(before).toEqual(yield* loadsOf(current));
      for (const step of Arr.range(1, 15)) {
        const strong = runInput(`strong-${step}`, `${seasonDay(0)}T07:00:00Z`, {
          bestPowers: curveOf(300 + step * 3.7),
        });
        yield* recordAll(old, [strong]);
        yield* deleteRun(old, strong.id);
      }
      expect(yield* loadsOf(old)).toEqual(before);
    }),
  );
});
