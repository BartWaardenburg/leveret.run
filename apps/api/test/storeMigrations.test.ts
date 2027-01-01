import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { sha256HexString } from "../src/auth/crypto.ts";
import { getRecords, getSettings, listRoutes, listShoes } from "../src/userStore/entities.ts";
import { readPlan } from "../src/userStore/plan.ts";
import { listScheduledRuns } from "../src/userStore/scheduledRuns.ts";
import {
  LATEST_SCHEMA_VERSION,
  USER_STORE_MIGRATIONS,
  type SqlParam,
  type UserStoreSql,
} from "../src/userStore/schema.ts";
import { getFitnessReport, getRun, listRuns, migrateStore } from "../src/userStore/store.ts";
import { listStretches } from "../src/userStore/stretches.ts";
import { listWorkouts } from "../src/userStore/workouts.ts";
import { clockAt, repeatWorkout } from "./support/plan.ts";
import { openMemoryStore } from "./support/userStore.ts";

const UnknownJson = Schema.fromJsonString(Schema.Unknown);

const digestOf = (statements: ReadonlyArray<string>) =>
  Effect.map(sha256HexString(Arr.join("\n;\n")(statements)), Str.slice(0, 16));

const RUN_STARTED_AT = Date.parse("2026-10-18T22:30:00.000Z");
const MIGRATION_NOW = Date.parse("2026-10-20T06:00:00.000Z");
const SEEDED_WORKOUT = repeatWorkout("w-1", 4, "Threshold");
const SEEDED_GOAL_RACE = {
  name: "Goal",
  date: "2026-12-01",
  distanceKm: 10,
  targetMinSec: 2400,
  targetMaxSec: 2500,
};

interface SeedStatement {
  readonly from: number;
  readonly until?: number;
  readonly sql: string;
  readonly params?: ReadonlyArray<SqlParam>;
}

const seedStatements = (
  workoutJson: string,
  goalRaceJson: string,
): ReadonlyArray<SeedStatement> => [
  {
    from: 1,
    until: 9,
    sql: "INSERT INTO workouts (id, title, created_at, change_seq) VALUES ('w-old', 'Old', 1, 1)",
  },
  {
    from: 1,
    until: 9,
    sql: "INSERT INTO planned_runs (id, workout_id, scheduled_at, change_seq) VALUES ('p-old', 'w-old', 2, 2)",
  },
  {
    from: 3,
    sql: `INSERT INTO runs (
      id, source_id, filename, started_at, duration_sec, distance_m, load, signature_64,
      sample_object_key, sample_sha256, original_object_key, original_sha256, change_seq
    ) VALUES ('old-run', 'fit:1', 'old.fit', ?, 1800, 6000, 42.5, ?, 's', 's', 'o', 'o', 4)`,
    params: [RUN_STARTED_AT, '{"paceSecPerKm":[300],"heartRateBpm":[150]}'],
  },
  {
    from: 3,
    sql: "INSERT INTO run_best_powers (run_id, duration_sec, watts) VALUES ('old-run', 300, 310)",
  },
  {
    from: 3,
    sql: "INSERT INTO fitness_daily (date, load, fitness, fatigue, form, change_seq) VALUES ('2026-10-18', 42.5, 1, 6, -5, 4)",
  },
  {
    from: 3,
    sql: "INSERT INTO cp_history (id, date, run_id, change_seq) VALUES ('cp:old-run', '2026-10-18', 'old-run', 4)",
  },
  {
    from: 4,
    sql: `INSERT INTO run_step_results (
      run_id, step_index, name, kind, started_at_sec, ended_at_sec,
      actual_duration_sec, actual_distance_m
    ) VALUES ('old-run', 0, 'Threshold', 'work', 0, 240, 240, 1000)`,
  },
  {
    from: 6,
    sql: "INSERT INTO shoes (id, brand, model, change_seq) VALUES ('shoe-1', 'Nike', 'Pegasus', 4)",
  },
  {
    from: 6,
    sql: "INSERT INTO routes (id, name, distance_m, elevation_gain_m, shape, change_seq) VALUES ('route-1', 'Park Loop', 5000, 42, 'loop', 4)",
  },
  {
    from: 6,
    sql: "INSERT INTO stretches (id, name, route_id, distance_m, elevation_gain_m, avg_grade_pct, change_seq) VALUES ('stretch-1', 'Bridge Hill', 'route-1', 800, 24, 3, 4)",
  },
  {
    from: 6,
    sql: "INSERT INTO stretch_attempts (id, stretch_id, run_id, date, elapsed_seconds, change_seq) VALUES ('attempt-1', 'stretch-1', 'old-run', '2026-10-18', 210, 4)",
  },
  {
    from: 6,
    sql: "INSERT INTO user_settings (id, distance_unit, cp_mode, manual_cp_watts, change_seq) VALUES (1, 'mi', 'manual', 290, 4)",
  },
  {
    from: 6,
    sql: "INSERT INTO best_efforts (run_id, distance_m, elapsed_seconds, date) VALUES ('old-run', 1000, 240, '2026-10-18')",
  },
  {
    from: 7,
    sql: "INSERT INTO training_plan (id, goal_race, updated_at, change_seq) VALUES (1, ?, 1000, 4)",
    params: [goalRaceJson],
  },
  {
    from: 10,
    sql: `INSERT INTO workouts (
      id, name, family, document, revision, created_at, updated_at, change_seq
    ) VALUES ('w-1', 'Threshold', 'reps', ?, 1, 1000, 1000, 4)`,
    params: [workoutJson],
  },
  {
    from: 10,
    sql: `INSERT INTO scheduled_runs (
      id, date, source_json, workout_id, workout_revision, workout_json,
      revision, created_at, updated_at, change_seq
    ) VALUES ('sr-1', '2026-10-21', '{"type":"saved","workoutId":"w-1"}', 'w-1', 1, ?, 1, 1000, 1000, 4)`,
    params: [workoutJson],
  },
];

const OLD_VERSIONS = Arr.makeBy(LATEST_SCHEMA_VERSION - 1, (index) => index + 1);

describe("released store migrations", () => {
  it("has one migration for each version, in order", () => {
    expect(Arr.map(USER_STORE_MIGRATIONS, (migration) => migration.version)).toEqual(
      Arr.makeBy(LATEST_SCHEMA_VERSION, (index) => index + 1),
    );
  });

  // A changed line means that a released statement changed. Real stores ran the old statement.
  // Add a new version at the end of the list. Do not update an existing line of this snapshot.
  it.effect("keeps the statements of each released version", () =>
    Effect.gen(function* () {
      const digests = yield* Effect.forEach(USER_STORE_MIGRATIONS, (migration) =>
        Effect.map(digestOf(migration.statements), (digest) => `${migration.version} ${digest}`),
      );
      expect(digests).toMatchInlineSnapshot(`
      [
        "1 efc83a6655aed38c",
        "2 a5c6800af61c90a1",
        "3 8744edd03f65ffa2",
        "4 ca3fc26e0393cc67",
        "5 aa954c2838349689",
        "6 e077fdf807402ea8",
        "7 09036b488888c6f2",
        "8 24c6d28bab92005b",
        "9 b0988aa4ae7849af",
        "10 d2f915e838fa62b6",
        "11 6c1fb88a19470b90",
        "12 4a013f753416570c",
        "13 152758ac5db89f46",
        "14 898175c6b609aa65",
        "15 f0fe26f5f75230f3",
        "16 b06649459db30d7c",
        "17 4157c3559db38062",
        "18 dce5b1e3a58ee0a4",
        "19 eccc6a252fa5e620",
        "20 e13081e297f594d1",
        "21 8f1f3236eca8907c",
        "22 210a6c4a02414fc7",
        "23 56e0379d4310e0ad",
      ]
    `);
    }),
  );
});

const expectRunAndFitness = (sql: UserStoreSql, from: number) =>
  Effect.gen(function* () {
    const run = yield* getRun(sql, "old-run");
    expect(run).toMatchObject({
      id: "old-run",
      startedAt: RUN_STARTED_AT,
      load: 42.5,
      bestPowers: [{ durationSec: 300, watts: 310 }],
    });
    if (from >= 4) {
      expect(run?.stepResults).toHaveLength(1);
      expect(run?.stepResults[0]).toMatchObject({
        stepIndex: 0,
        name: "Threshold",
        kind: "work",
      });
    }
    const runs = yield* listRuns(sql);
    expect(runs.unreadableIds).toEqual([]);
    expect(runs.incompleteIds).toEqual([]);

    const fitness = yield* getFitnessReport(sql);
    expect(fitness.series).toHaveLength(1);
    expect(fitness.series[0]?.date).toBe("2026-10-18");
    expect(fitness.cpHistory).toHaveLength(1);
    expect(fitness.cpHistory[0]?.runId).toBe("old-run");
    expect(fitness.unreadableIds).toEqual([]);
    expect(fitness.unreadableCpIds).toEqual([]);
  });

const expectEntitiesAndRecords = (sql: UserStoreSql) =>
  Effect.gen(function* () {
    const shoes = yield* listShoes(sql);
    expect(shoes.unreadableIds).toEqual([]);
    expect(shoes.items).toMatchObject([{ id: "shoe-1", brand: "Nike", model: "Pegasus" }]);

    const routes = yield* listRoutes(sql);
    expect(routes.unreadableIds).toEqual([]);
    expect(routes.items).toMatchObject([{ id: "route-1", name: "Park Loop", elevationGainM: 42 }]);

    const stretches = yield* listStretches(sql);
    expect(stretches.unreadableIds).toEqual([]);
    expect(stretches.incompleteIds).toEqual([]);
    expect(stretches.items).toMatchObject([
      {
        id: "stretch-1",
        name: "Bridge Hill",
        attempts: [{ id: "attempt-1", runId: "old-run", elapsedSeconds: 210 }],
      },
    ]);

    expect(yield* getSettings(sql)).toMatchObject({
      distanceUnit: "mi",
      cpMode: "manual",
      manualCpWatts: 290,
    });

    const records = yield* getRecords(sql, MIGRATION_NOW);
    expect(records.unreadableIds).toEqual([]);
    const oneKm = Arr.findFirst(records.distances, (record) => record.distanceM === 1000);
    expect(oneKm._tag).toBe("Some");
    if (oneKm._tag === "Some") {
      expect(oneKm.value.allTime).toMatchObject([{ runId: "old-run", elapsedSeconds: 240 }]);
    }
  });

const expectWorkoutsAndScheduledRuns = (sql: UserStoreSql, from: number) =>
  Effect.gen(function* () {
    const workouts = yield* listWorkouts(sql, true);
    expect(workouts.unreadableIds).toEqual([]);
    const scheduledRuns = yield* listScheduledRuns(sql, null);
    expect(scheduledRuns.unreadableIds).toEqual([]);
    if (from >= 10) {
      expect(workouts.items).toMatchObject([{ id: "w-1", workout: { name: "Threshold" } }]);
      expect(scheduledRuns.items).toMatchObject([{ id: "sr-1", date: "2026-10-21" }]);
    } else {
      expect(workouts.items).toEqual([]);
      expect(scheduledRuns.items).toEqual([]);
    }
  });

describe("upgrades from each old store version", () => {
  for (const from of OLD_VERSIONS) {
    it.effect(`upgrades a seeded version ${from} store to the latest schema`, () =>
      Effect.gen(function* () {
        const sql = yield* openMemoryStore;
        yield* migrateStore(sql, from);

        const workoutJson = yield* Schema.encodeEffect(UnknownJson)(SEEDED_WORKOUT);
        const goalRaceJson = yield* Schema.encodeEffect(UnknownJson)(SEEDED_GOAL_RACE);
        const seeds = Arr.filter(
          seedStatements(workoutJson, goalRaceJson),
          (seed) => seed.from <= from && (seed.until === undefined || from <= seed.until),
        );
        for (const seed of seeds) {
          yield* sql.exec(seed.sql, seed.params);
        }

        const atMigration = Effect.provideService(Clock.Clock, clockAt(MIGRATION_NOW));
        expect(yield* atMigration(migrateStore(sql))).toEqual({
          previousVersion: from,
          currentVersion: LATEST_SCHEMA_VERSION,
        });

        if (from >= 3) {
          yield* expectRunAndFitness(sql, from);
        }
        if (from >= 6) {
          yield* expectEntitiesAndRecords(sql);
        }
        if (from >= 7) {
          expect(yield* readPlan(sql)).toMatchObject({ goalRace: SEEDED_GOAL_RACE });
        }
        yield* expectWorkoutsAndScheduledRuns(sql, from);
      }).pipe(Effect.scoped),
    );
  }

  it.effect("finds the critical power of a run through an index", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* migrateStore(sql);
      const plan = yield* sql.exec(
        "EXPLAIN QUERY PLAN UPDATE cp_history SET change_seq = 1 WHERE run_id = 'r-1'",
      );
      const details = Arr.join("\n")(
        Arr.map(plan, (row) => (typeof row["detail"] === "string" ? row["detail"] : "")),
      );
      expect(details).toContain("idx_cp_history_run");
    }).pipe(Effect.scoped),
  );

  it.effect("uses indexes for v23 lookups, prediction ordering, and revision ID range seeks", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* migrateStore(sql);
      const explain = (query: string) =>
        Effect.map(sql.exec(`EXPLAIN QUERY PLAN ${query}`), (rows) =>
          Arr.join("\n")(
            Arr.map(rows, (row) => (typeof row["detail"] === "string" ? row["detail"] : "")),
          ),
        );

      expect(
        yield* explain(
          "SELECT shoe_id, SUM(distance_m) FROM runs WHERE shoe_id = 's-1' AND abs(distance_m) < 9e999 GROUP BY shoe_id",
        ),
      ).toContain("idx_runs_shoe_id");
      expect(
        yield* explain(
          "UPDATE stretches SET route_id = NULL, change_seq = 1 WHERE route_id = 'r-1'",
        ),
      ).toContain("idx_stretches_route_id");
      expect(
        yield* explain(
          "UPDATE scheduled_runs SET route_id = NULL, revision = revision + 1, updated_at = 1, change_seq = 1 WHERE route_id = 'r-1'",
        ),
      ).toContain("idx_scheduled_runs_route_id");
      expect(yield* explain("DELETE FROM predictions WHERE date >= '2026-01-01'")).toContain(
        "idx_predictions_date",
      );
      const latestPlan = yield* explain(
        "SELECT date, distance_m, run_id, started_at FROM predictions WHERE distance_m = 10000 ORDER BY date DESC, started_at DESC, run_id DESC LIMIT 1",
      );
      expect(latestPlan).toContain("idx_predictions_distance_order");
      expect(latestPlan).not.toContain("TEMP B-TREE");
      expect(yield* explain("DELETE FROM race_predictions WHERE date >= '2026-01-01'")).toContain(
        "idx_race_predictions_date",
      );
      expect(
        yield* explain("SELECT MIN(tries) AS tries FROM stretch_matches WHERE state = 'pending'"),
      ).toContain("idx_stretch_matches_pending");
      const activeWorkoutsPlan = yield* explain(
        "SELECT * FROM workouts WHERE deleted_at IS NULL ORDER BY updated_at DESC, id ASC",
      );
      expect(activeWorkoutsPlan).toContain("idx_workouts_active_updated");
      expect(activeWorkoutsPlan).not.toContain("TEMP B-TREE");
      const usedIdsPlan = yield* explain(
        "SELECT id FROM scheduled_runs WHERE id >= 'plan.1.' AND id < 'plan.1/' UNION SELECT id FROM deleted_scheduled_runs WHERE id >= 'plan.1.' AND id < 'plan.1/'",
      );
      expect(usedIdsPlan).not.toContain("SCAN ");
      expect(yield* sql.exec("PRAGMA foreign_key_check")).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
