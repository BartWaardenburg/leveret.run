/** The active power source of the automatic choice, over the days of a made runner. */
import type { RunPowerSource } from "@leveret/contract/Runs";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { getPrediction } from "../src/userStore/predictions.ts";
import type { RecordRunInput, UserStoreSql } from "../src/userStore/schema.ts";
import { deleteRun, getFitnessReport } from "../src/userStore/store.ts";
import { MADE_MODEL, NOW, recordAll } from "./support/prediction.ts";
import { easySourceRun, latestOf, sourceRun } from "./support/sources.ts";
import { openMemoryStore } from "./support/userStore.ts";

const CP = { pod: 270, watch: 310, unknown: 280 } as const;

/** Runs on every second day from `start`. Each fourth run is hard, and the others are easy. */
const training = (
  start: number,
  count: number,
  source: RunPowerSource,
): ReadonlyArray<RecordRunInput> =>
  Arr.makeBy(count, (index) =>
    index % 4 === 0
      ? sourceRun(start + 2 * index, source, CP[source])
      : easySourceRun(start + 2 * index, source, Math.round(CP[source] * 0.72)),
  );

/** A hard run on each day from `start`. */
const daily = (
  start: number,
  count: number,
  source: "pod" | "watch",
): ReadonlyArray<RecordRunInput> =>
  Arr.makeBy(count, (index) => sourceRun(start + index, source, CP[source]));

const pod = { latestCpWatts: CP.pod, powerSource: "pod" };
const watch = { latestCpWatts: CP.watch, powerSource: "watch" };

const openWith = (runs: ReadonlyArray<RecordRunInput>) =>
  Effect.gen(function* () {
    const sql = yield* openMemoryStore;
    yield* recordAll(sql, runs);
    return sql;
  });

/** The active source after each run, one entry for each change. */
const changesOver = (sql: UserStoreSql, runs: ReadonlyArray<RecordRunInput>) =>
  Effect.gen(function* () {
    const changes: Array<unknown> = [];
    for (const run of runs) {
      yield* recordAll(sql, [run]);
      const latest = yield* latestOf(sql);
      expect(latest.latestCpWatts).not.toBeNull();
      if (latest.powerSource !== changes.at(-1)) {
        changes.push(latest.powerSource);
      }
    }
    return changes;
  });

describe("the automatic power source", () => {
  it.effect("stays after one easy run of the other source", () =>
    Effect.gen(function* () {
      const sql = yield* openWith([...training(0, 20, "pod"), easySourceRun(41, "watch", 200)]);
      expect(yield* latestOf(sql)).toEqual(pod);
      expect((yield* getPrediction(sql, NOW, MADE_MODEL)).cp?.watts).toBe(CP.pod);
    }),
  );

  it.effect("stays after a run of the other source without a fit", () =>
    Effect.gen(function* () {
      const sql = yield* openWith([
        ...training(0, 20, "pod"),
        sourceRun(41, "watch", 310, { bestPowers: [] }),
      ]);
      expect(yield* latestOf(sql)).toEqual(pod);
      expect((yield* getPrediction(sql, NOW, MADE_MODEL)).cp?.watts).toBe(CP.pod);
    }),
  );

  it.effect("stays when the other source never gets a fit", () =>
    Effect.gen(function* () {
      const others = Arr.makeBy(30, (index) =>
        sourceRun(41 + index, "watch", 310, { bestPowers: [] }),
      );
      const sql = yield* openWith([...training(0, 20, "pod"), ...others]);
      expect(yield* latestOf(sql)).toEqual(pod);
    }),
  );

  it.effect("does not move between two sources on alternate days", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const runs = Arr.makeBy(60, (index) => {
        const source = index % 2 === 0 ? "pod" : "watch";
        return sourceRun(index, source, CP[source]);
      });
      yield* recordAll(sql, Arr.take(runs, 9));
      expect(yield* changesOver(sql, Arr.drop(runs, 9))).toEqual(["pod"]);
    }),
  );

  it.effect("does not move between two sources in turn with rest days", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const rests = [1, 3, 2, 1, 1, 3, 3, 2, 1, 3];
      let day = 0;
      const runs = Arr.makeBy(50, (index) => {
        day += rests[index % rests.length] ?? 1;
        const source = index % 2 === 0 ? "pod" : "watch";
        return sourceRun(day, source, CP[source]);
      });
      yield* recordAll(sql, Arr.take(runs, 9));
      expect(yield* changesOver(sql, Arr.drop(runs, 9))).toEqual(["pod"]);
    }),
  );

  it.effect("changes one time after a change of device, and one time back", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const runs = [
        ...training(0, 20, "pod"),
        ...training(40, 20, "watch"),
        ...training(80, 20, "pod"),
      ];
      expect(yield* changesOver(sql, runs)).toEqual(["pod", "watch", "pod"]);
      expect(yield* latestOf(sql)).toEqual(pod);
    }),
  );

  it.effect("changes from 2 runs more than the active source on", () =>
    Effect.gen(function* () {
      const sourceAfter = (watchRuns: number) =>
        Effect.gen(function* () {
          const sql = yield* openWith([...daily(0, 6, "pod"), ...daily(10, watchRuns, "watch")]);
          return (yield* latestOf(sql)).powerSource;
        });
      expect([yield* sourceAfter(7), yield* sourceAfter(8)]).toEqual(["pod", "watch"]);
    }),
  );

  it.effect("changes from 5 runs of the new source on", () =>
    Effect.gen(function* () {
      const sourceAfter = (watchRuns: number) =>
        Effect.gen(function* () {
          const sql = yield* openWith([...daily(0, 5, "pod"), ...daily(60, watchRuns, "watch")]);
          return (yield* latestOf(sql)).powerSource;
        });
      expect([yield* sourceAfter(4), yield* sourceAfter(5)]).toEqual(["pod", "watch"]);
    }),
  );

  it.effect("counts the runs of 42 days, the last day included", () =>
    Effect.gen(function* () {
      const sourceWith = (watchStart: number) =>
        Effect.gen(function* () {
          const sql = yield* openWith([...daily(0, 8, "pod"), ...daily(watchStart, 5, "watch")]);
          return (yield* latestOf(sql)).powerSource;
        });
      // The window of day 45 holds 4 pod runs, and the window of day 46 holds 3.
      expect([yield* sourceWith(41), yield* sourceWith(42)]).toEqual(["pod", "watch"]);
    }),
  );

  it.effect("waits for a hard run of a new source with only easy runs", () =>
    Effect.gen(function* () {
      const easy = Arr.makeBy(22, (index) => easySourceRun(40 + index, "watch", 200));
      const sql = yield* openWith([...training(0, 20, "pod"), ...easy]);
      expect(yield* latestOf(sql)).toEqual(pod);
      yield* recordAll(sql, [sourceRun(62, "watch", CP.watch)]);
      expect(yield* latestOf(sql)).toEqual(watch);
    }),
  );

  it.effect("changes for a runner whose runs are all easy", () =>
    Effect.gen(function* () {
      const sql = yield* openWith([
        ...Arr.makeBy(20, (index) => easySourceRun(index, "pod", 190)),
        ...Arr.makeBy(22, (index) => easySourceRun(20 + index, "watch", 210)),
      ]);
      expect((yield* latestOf(sql)).powerSource).toBe("watch");
    }),
  );

  it.effect("does not count a run that does not read, and names it", () =>
    Effect.gen(function* () {
      const sql = yield* openWith([...training(0, 20, "pod"), ...training(40, 14, "watch")]);
      expect(yield* latestOf(sql)).toEqual(watch);
      const broken = Arr.map(training(40, 14, "watch"), ({ id }) => id);
      for (const id of broken) {
        yield* sql.exec("UPDATE runs SET average_power_w = 9e999 WHERE id = ?", [id]);
      }
      const { powerSource, unreadableIds } = yield* getFitnessReport(sql);
      expect(powerSource).toBe("pod");
      expect(unreadableIds).toEqual(broken);
    }),
  );

  it.effect("reads the other points of a power curve with a bad one", () =>
    Effect.gen(function* () {
      const sql = yield* openWith([...training(0, 20, "pod"), easySourceRun(41, "watch", 200)]);
      yield* sql.exec(
        "UPDATE run_best_powers SET watts = 9e999 WHERE run_id = ? AND duration_sec = 300",
        ["run-0"],
      );
      const { powerSource, unreadableCpIds } = yield* getFitnessReport(sql);
      expect(powerSource).toBe("pod");
      expect(unreadableCpIds).toEqual(["run-0"]);
    }),
  );

  it.effect("follows a delete and a late import as a full computation does", () =>
    Effect.gen(function* () {
      const pods = training(0, 20, "pod");
      const watches = training(40, 14, "watch");
      const sql = yield* openWith([...pods, ...watches]);
      expect(yield* latestOf(sql)).toEqual(watch);
      for (const { id } of Arr.drop(watches, 4)) {
        yield* deleteRun(sql, id);
      }
      expect(yield* latestOf(sql)).toEqual(pod);

      const late = yield* openWith(watches);
      expect(yield* latestOf(late)).toEqual(watch);
      const newer = Arr.map(training(41, 20, "pod"), (run) => ({ ...run, id: `late-${run.id}` }));
      yield* recordAll(late, [...pods, ...newer]);
      expect(yield* latestOf(late)).toEqual(
        yield* latestOf(yield* openWith([...newer, ...Arr.reverse(watches), ...pods])),
      );
    }),
  );
});
