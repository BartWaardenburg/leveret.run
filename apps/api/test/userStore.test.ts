import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { DatabaseSync } from "node:sqlite";
import {
  createRoute,
  createShoe,
  deleteRoute,
  getRecords,
  getSettings,
  listRoutes,
  listShoes,
  updateSettings,
  updateShoe,
} from "../src/userStore/entities.ts";
import { createStretch, listStretches } from "../src/userStore/stretches.ts";
import { applyScheduledRuns } from "../src/userStore/scheduledRuns.ts";
import { LATEST_SCHEMA_VERSION } from "../src/userStore/schema.ts";
import {
  deleteRun,
  getFitnessReport,
  getRun,
  listRuns,
  migrateStore,
  purgeUserStoreData,
  readSnapshot,
  recordRun,
  recordWatchRecording,
  updateRun,
} from "../src/userStore/store.ts";
import { putWorkout } from "../src/userStore/workouts.ts";
import { clockAt, repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { runInput } from "./support/runs.ts";
import { makeMemorySql, openMemoryStore } from "./support/userStore.ts";

describe("user store SQLite migrations and change counter", () => {
  it.effect("upgrades a new store step by step and keeps change_seq", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      expect(yield* migrateStore(sql, 1)).toEqual({ previousVersion: 0, currentVersion: 1 });
      expect(yield* readSnapshot(sql, 2)).toEqual({ schemaVersion: 2, changeSeq: 0 });
      yield* updateSettings(sql, { distanceUnit: "mi" });
      expect(yield* readSnapshot(sql)).toEqual({
        schemaVersion: LATEST_SCHEMA_VERSION,
        changeSeq: 1,
      });
      expect(yield* migrateStore(sql)).toEqual({
        previousVersion: LATEST_SCHEMA_VERSION,
        currentVersion: LATEST_SCHEMA_VERSION,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the climb of an older route only when a profile or a number gives it", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* migrateStore(sql, 17);
      const profile = (source: string) =>
        `{"source":"${source}","distanceM":[0,30],"elevationM":[2,2]}`;
      for (const [id, climbM, elevation] of [
        ["synthetic", 0, profile("synthetic")],
        ["flat-terrain", 0, profile("terrain")],
        ["flat-file", 0, profile("file")],
        ["no-profile", 0, null],
        ["old-climb", 42, null],
      ] as const) {
        yield* sql.exec(
          `INSERT INTO routes (id, name, distance_m, elevation_gain_m, shape, elevation_profile, change_seq)
           VALUES (?, ?, 1000, ?, 'loop', ?, 1)`,
          [id, id, climbM, elevation],
        );
      }
      yield* migrateStore(sql);
      const { items } = yield* listRoutes(sql);
      expect(Arr.map(items, ({ id, elevationGainM }) => [id, elevationGainM])).toEqual([
        ["old-climb", 42],
        ["no-profile", null],
        ["flat-file", 0],
        ["flat-terrain", 0],
        ["synthetic", null],
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("migrates a version 9 store with runs and keeps every run value", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      yield* migrateStore(sql, 9);
      yield* sql.exec(
        "INSERT INTO workouts (id, title, created_at, change_seq) VALUES ('w-1', 'Old', 1, 1)",
      );
      yield* sql.exec(
        "INSERT INTO planned_runs (id, workout_id, scheduled_at, change_seq) VALUES ('p-1', 'w-1', 2, 2)",
      );
      yield* sql.exec(
        "INSERT INTO user_settings (id, distance_unit, cp_mode, manual_cp_watts, change_seq) VALUES (1, 'mi', 'manual', 290, 3)",
      );
      const startedAt = Date.parse("2026-10-18T22:30:00.000Z");
      yield* sql.exec(
        `INSERT INTO runs (
          id, source_id, filename, started_at, duration_sec, distance_m, load, signature_64,
          sample_object_key, sample_sha256, original_object_key, original_sha256, change_seq,
          title, note, effort
        ) VALUES ('old-run', 'fit:1', 'old.fit', ?, 1800, 6000, 42.5, ?, 's', 's', 'o', 'o', 4,
          'Evening', 'Wind', 3)`,
        [startedAt, '{"paceSecPerKm":[300],"heartRateBpm":[150]}'],
      );
      yield* sql.exec(
        "INSERT INTO run_best_powers (run_id, duration_sec, watts) VALUES ('old-run', 300, 310)",
      );
      yield* sql.exec(
        "INSERT INTO best_efforts (run_id, distance_m, elapsed_seconds, date) VALUES ('old-run', 1000, 240, '2026-10-18')",
      );
      yield* sql.exec(
        "INSERT INTO cp_history (id, date, run_id, change_seq) VALUES ('cp:old-run', '2026-10-18', 'old-run', 4)",
      );
      yield* sql.exec(
        "INSERT INTO fitness_daily (date, load, fitness, fatigue, form, change_seq) VALUES ('2026-10-18', 42.5, 1, 6, -5, 4)",
      );
      yield* sql.exec("UPDATE store_meta SET value = 4 WHERE key = 'change_seq'");

      // The manual critical power counts from the day of the migration on, so the old run has none.
      const atMigration = Effect.provideService(
        Clock.Clock,
        clockAt(Date.parse("2026-10-20T06:00:00.000Z")),
      );
      expect(yield* atMigration(migrateStore(sql))).toEqual({
        previousVersion: 9,
        currentVersion: LATEST_SCHEMA_VERSION,
      });

      expect(yield* getRun(sql, "old-run")).toMatchObject({
        id: "old-run",
        startedAt,
        load: 42.5,
        title: "Evening",
        note: "Wind",
        effort: 3,
        bestPowers: [{ durationSec: 300, watts: 310 }],
        timeZone: "UTC",
        localDate: "2026-10-18",
        cpWatts: null,
        changeSeq: 4,
      });
      expect(yield* getSettings(sql)).toMatchObject({
        distanceUnit: "mi",
        cpMode: "manual",
        manualCpWatts: 290,
        timeZone: "UTC",
        zoneBoundariesPct: [75, 85, 93, 100],
      });
      expect((yield* getFitnessReport(sql)).series).toHaveLength(1);
      expect(yield* sql.exec("SELECT * FROM workouts")).toEqual([]);
      expect(yield* sql.exec("SELECT * FROM scheduled_runs")).toEqual([]);
      expect(yield* sql.exec("SELECT name FROM sqlite_master WHERE name = 'planned_runs'")).toEqual(
        [],
      );

      // The change number goes on from the value of the old store.
      const changes = [
        (yield* updateSettings(sql, { distanceUnit: "km" })).changeSeq,
        (yield* recordRun(sql, runInput("new-run", "2026-10-20T08:00:00Z"))).changeSeq,
        (yield* deleteRun(sql, "old-run"))?.changeSeq,
        (yield* applyScheduledRuns(sql, [{ type: "delete", id: "s-1", baseRevision: 1 }], 1))
          .changeSeq,
      ];
      expect(changes).toEqual([5, 6, 7, 8]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "purges a store with a workout, a scheduled run and a recording to a closed store",
    () =>
      Effect.gen(function* () {
        const sql = yield* openMemoryStore;
        yield* putWorkout(sql, "w-1", workoutRequest(repeatWorkout("w-1", 5), null), 1);
        yield* applyScheduledRuns(
          sql,
          [{ type: "put", id: "s-1", run: runRequest("2026-12-21", null) }],
          1,
        );
        yield* recordWatchRecording(
          sql,
          runInput("run-1", "2026-12-21T08:00:00Z", { preparedRunId: "sr.s-1.1" }),
        );
        expect(yield* purgeUserStoreData(sql)).toEqual({ runs: 1 });
        expect(yield* sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([
          { name: "store_meta" },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("rejects invalid target schema versions", () =>
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) =>
          Effect.sync(() => {
            opened.close();
          }),
      );
      const sql = makeMemorySql(db);
      const result = yield* Effect.result(migrateStore(sql, 99));
      expect(result._tag).toBe("Failure");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "records runs in v3, deduplicates within 60s, fits CP via @leveret/models, and preserves per-run load when importing older runs",
    () =>
      Effect.gen(function* () {
        const db = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(":memory:")),
          (opened) =>
            Effect.sync(() => {
              opened.close();
            }),
        );
        const sql = makeMemorySql(db);

        const emptySignature64 = {
          paceSecPerKm: Array.from({ length: 64 }, () => 285),
          heartRateBpm: Array.from({ length: 64 }, () => 152),
        };

        // Synthetic curve for CP = 270 W, W' = 15,000 J across [120, 900] s.
        const cpBestPowers = [
          { durationSec: 120, watts: 270 + 15_000 / 120 },
          { durationSec: 300, watts: 270 + 15_000 / 300 },
          { durationSec: 600, watts: 270 + 15_000 / 600 },
          { durationSec: 900, watts: 270 + 15_000 / 900 },
        ];

        const startedAt = Date.parse("2026-10-15T07:30:00.000Z");
        const first = yield* recordRun(sql, {
          id: "run-1",
          sourceId: "fit:100:42",
          filename: "morning.fit",
          startedAt,
          durationSec: 1800,
          distanceM: 6300,
          averagePowerW: 270,
          maxPowerW: 320,
          averageHeartRateBpm: 152,
          maxHeartRateBpm: 171,
          averageSpeedMps: 3.5,
          averageCadenceSpm: 176,
          elevationGainM: 42,
          strydCpWatts: 280,
          signature64: emptySignature64,
          bestPowers: cpBestPowers,
          powerW: Array.from({ length: 1800 }, () => 270),
          sampleObjectKey: "u1/runs/run-1/abc.bin",
          sampleSha256: "abc",
          originalObjectKey: "u1/runs/run-1/orig.fit",
          originalSha256: "orig",
        });
        expect(first).toEqual({ runId: "run-1", deduplicated: false, changeSeq: 1 });

        const dup = yield* recordRun(sql, {
          id: "run-2",
          sourceId: "hk:other",
          filename: "morning-dup.fit",
          startedAt: startedAt + 30_000,
          durationSec: 1800,
          distanceM: 6300,
          averagePowerW: 270,
          maxPowerW: 320,
          averageHeartRateBpm: 152,
          maxHeartRateBpm: 171,
          averageSpeedMps: 3.5,
          averageCadenceSpm: 176,
          elevationGainM: 42,
          strydCpWatts: null,
          signature64: emptySignature64,
          bestPowers: [],
          powerW: Array.from({ length: 1800 }, () => 270),
          sampleObjectKey: "u1/runs/run-2/def.bin",
          sampleSha256: "def",
          originalObjectKey: "u1/runs/run-2/orig2.fit",
          originalSha256: "orig2",
        });
        expect(dup).toEqual({ runId: "run-1", deduplicated: true, changeSeq: 1 });

        const runs = (yield* listRuns(sql)).items;
        expect(runs).toHaveLength(1);
        expect(runs[0]?.id).toBe("run-1");
        expect(runs[0]?.bestPowers).toHaveLength(4);
        // 30 min (1800 s) at CP (270 W) -> load = 50.
        expect(runs[0]?.load).toBeCloseTo(50, 1);

        const single = yield* getRun(sql, "run-1");
        expect(single?.sampleObjectKey).toBe("u1/runs/run-1/abc.bin");

        const reportBefore = yield* getFitnessReport(sql);
        expect(reportBefore.latestCpWatts).toBeCloseTo(270, 0);
        expect(reportBefore.series).toHaveLength(1);
        expect(reportBefore.series[0]?.load).toBeCloseTo(50, 1);
        expect(reportBefore.cpHistory).toHaveLength(1);
        expect(reportBefore.cpHistory[0]?.strydCpWatts).toBe(280);

        // Import an older easy run (2 days earlier, no valid CP fit of its own).
        // Newer run's stored load must stay 50.
        const olderStartedAt = Date.parse("2026-10-13T07:30:00.000Z");
        yield* recordRun(sql, {
          id: "run-older",
          sourceId: "fit:50:42",
          filename: "older-easy.fit",
          startedAt: olderStartedAt,
          durationSec: 600,
          distanceM: 2000,
          averagePowerW: 200,
          maxPowerW: 210,
          averageHeartRateBpm: 135,
          maxHeartRateBpm: 142,
          averageSpeedMps: 3.33,
          averageCadenceSpm: 170,
          elevationGainM: 10,
          strydCpWatts: null,
          signature64: emptySignature64,
          bestPowers: [{ durationSec: 60, watts: 205 }],
          powerW: Array.from({ length: 600 }, () => 200),
          sampleObjectKey: "u1/runs/run-older/old.bin",
          sampleSha256: "old",
          originalObjectKey: "u1/runs/run-older/old.fit",
          originalSha256: "old-orig",
        });

        const reportAfter = yield* getFitnessReport(sql);
        expect(reportAfter.series).toHaveLength(3);
        const oct15 = Option.getOrUndefined(
          Arr.findFirst(reportAfter.series, (p) => p.date === "2026-10-15"),
        );
        expect(oct15?.load).toBeCloseTo(50, 1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "records watch recordings idempotently by runId+sha256, stores step results, and reports conflicts",
    () =>
      Effect.gen(function* () {
        const db = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(":memory:")),
          (opened) =>
            Effect.sync(() => {
              opened.close();
            }),
        );
        const sql = makeMemorySql(db);

        const emptySignature64 = {
          paceSecPerKm: Array.from({ length: 64 }, () => 280),
          heartRateBpm: Array.from({ length: 64 }, () => 155),
        };

        const hashA = Str.repeat(64)("a");
        const hashB = Str.repeat(64)("b");

        const baseInput = {
          id: "watch-run-1",
          sourceId: "watch:watch-run-1",
          filename: "watch-run-1.lvrr",
          startedAt: Date.parse("2026-12-16T08:00:00.000Z"),
          durationSec: 10,
          distanceM: 31.9,
          averagePowerW: 255,
          maxPowerW: 320,
          averageHeartRateBpm: 148,
          maxHeartRateBpm: 165,
          averageSpeedMps: 3.5,
          averageCadenceSpm: 178,
          elevationGainM: 1.6,
          strydCpWatts: null,
          signature64: emptySignature64,
          bestPowers: [{ durationSec: 1, watts: 320 }],
          stepResults: [
            {
              stepIndex: 0,
              name: "Rep 1",
              kind: "work" as const,
              startedAtSec: 0,
              endedAtSec: 10,
              actualDurationSec: 10,
              actualDistanceM: 31.9,
              averagePowerW: 255,
              averageHeartRateBpm: 148,
              averageSpeedMps: 3.5,
              plannedDurationSec: 10,
              plannedDistanceM: null,
              plannedMinPowerW: 240,
              plannedMaxPowerW: 270,
              inTargetPct: 100,
            },
          ],
          powerW: Array.from({ length: 10 }, () => 255),
          sampleObjectKey: "u1/runs/watch-run-1/samples.bin",
          sampleSha256: "sample-hash",
          originalObjectKey: "u1/runs/watch-run-1/hash-a.lvrr",
          originalSha256: hashA,
          family: "reps" as const,
        };

        const first = yield* recordWatchRecording(sql, baseInput);
        expect(first).toEqual({
          status: "created",
          runId: "watch-run-1",
          sha256: hashA,
          changeSeq: 1,
        });

        const sameHash = yield* recordWatchRecording(sql, baseInput);
        expect(sameHash).toEqual({
          status: "deduplicated",
          deleted: false,
          runId: "watch-run-1",
          sha256: hashA,
          changeSeq: 1,
        });

        const differentHash = yield* recordWatchRecording(sql, {
          ...baseInput,
          originalSha256: hashB,
        });
        expect(differentHash).toEqual({
          status: "conflict",
          deleted: false,
          runId: "watch-run-1",
          existingSha256: hashA,
        });

        const stored = yield* getRun(sql, "watch-run-1");
        expect(stored?.stepResults).toHaveLength(1);
        expect(stored?.stepResults[0]?.name).toBe("Rep 1");
        expect(stored?.stepResults[0]?.inTargetPct).toBe(100);
        expect(stored?.family).toBe("reps");
      }).pipe(Effect.scoped),
  );

  it.effect("supports v6 shoes, run patch/delete, and best-efforts records", () =>
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) =>
          Effect.sync(() => {
            opened.close();
          }),
      );
      const sql = makeMemorySql(db);

      const shoe = yield* createShoe(sql, "shoe-1", {
        brand: "Nike",
        model: "Vaporfly 3",
        customName: "Race pair",
        startingKm: 12.5,
        limitKm: 400,
        defaultFamilies: ["reps", "test"],
      });
      expect(shoe.loggedKm).toBe(0);
      expect(shoe.defaultFamilies).toEqual(["reps", "test"]);

      const emptySignature64 = {
        paceSecPerKm: Array.from({ length: 64 }, () => 270),
        heartRateBpm: Array.from({ length: 64 }, () => 155),
      };
      yield* recordRun(sql, {
        id: "run-v6",
        sourceId: "fit:v6:1",
        filename: "tempo.fit",
        startedAt: Date.parse("2026-11-01T08:00:00.000Z"),
        durationSec: 1800,
        distanceM: 7500,
        averagePowerW: 280,
        maxPowerW: 330,
        averageHeartRateBpm: 158,
        maxHeartRateBpm: 175,
        averageSpeedMps: 4.16,
        averageCadenceSpm: 180,
        elevationGainM: 35,
        strydCpWatts: null,
        signature64: emptySignature64,
        bestPowers: [{ durationSec: 300, watts: 310 }],
        bestEfforts: [
          {
            distanceM: 1000,
            runId: "run-v6",
            elapsedSeconds: 230,
            date: "2026-11-01",
            avgPower: 295,
            avgHr: 165,
          },
          {
            distanceM: 5000,
            runId: "run-v6",
            elapsedSeconds: 1180,
            date: "2026-11-01",
            avgPower: 285,
            avgHr: 162,
          },
        ],
        decouplingPct: 3.2,
        efficiencyWPerBpm: 1.77,
        powerW: Array.from({ length: 1800 }, () => 280),
        sampleObjectKey: "u1/runs/run-v6/s.bin",
        sampleSha256: "s",
        originalObjectKey: "u1/runs/run-v6/o.fit",
        originalSha256: "o",
      });

      const patchedRun = yield* updateRun(sql, "run-v6", {
        title: "Canal tempo",
        family: "steady_hard",
        shoeId: "shoe-1",
        effort: 4,
        note: "Felt strong in the wind",
        surface: "road",
      });
      expect(patchedRun).toMatchObject({
        title: "Canal tempo",
        family: "steady_hard",
        shoeId: "shoe-1",
        effort: 4,
        surface: "road",
        decouplingPct: 3.2,
      });

      const shoesAfterRun = (yield* listShoes(sql)).items;
      expect(shoesAfterRun[0]?.loggedKm).toBeCloseTo(7.5, 2);

      const storedRun = yield* getRun(sql, "run-v6");
      expect(storedRun).toMatchObject({
        title: "Canal tempo",
        family: "steady_hard",
        shoeId: "shoe-1",
        effort: 4,
        note: "Felt strong in the wind",
        surface: "road",
      });

      const untouchedRun = yield* updateRun(sql, "run-v6", { note: "Windy" });
      expect(untouchedRun).toMatchObject({ title: "Canal tempo", family: "steady_hard" });

      const retiredShoe = yield* updateShoe(sql, "shoe-1", {
        retiredAt: 1_790_000_000_000,
      });
      expect(retiredShoe).toMatchObject({ retiredAt: 1_790_000_000_000, loggedKm: 7.5 });

      const recordsBeforeDelete = yield* getRecords(sql, Date.UTC(2026, 6, 1));
      const oneKm = Option.getOrUndefined(
        Arr.findFirst(recordsBeforeDelete.distances, (d) => d.distanceM === 1000),
      );
      expect(oneKm?.allTime).toHaveLength(1);
      expect(oneKm?.currentYear).toHaveLength(1);

      yield* updateRun(sql, "run-v6", {
        title: null,
        family: null,
        shoeId: null,
        effort: null,
        note: null,
        surface: null,
      });
      expect(yield* getRun(sql, "run-v6")).toMatchObject({
        title: null,
        family: null,
        shoeId: null,
        effort: null,
        note: null,
        surface: null,
      });

      const deletedRun = yield* deleteRun(sql, "run-v6");
      expect(deletedRun?.deletedId).toBe("run-v6");
      expect(yield* getRun(sql, "run-v6")).toBeNull();

      const recordsAfterDelete = yield* getRecords(sql, Date.UTC(2026, 6, 1));
      const oneKmAfter = Option.getOrUndefined(
        Arr.findFirst(recordsAfterDelete.distances, (d) => d.distanceM === 1000),
      );
      expect(oneKmAfter?.allTime).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect("supports v6 routes, stretches, and settings CRUD", () =>
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) =>
          Effect.sync(() => {
            opened.close();
          }),
      );
      const sql = makeMemorySql(db);

      const route = yield* createRoute(sql, "route-1", {
        name: "Amstel loop",
        distanceM: 10200,
        elevationGainM: 45,
        shape: "loop",
        surfaceBreakdown: [
          { label: "asphalt", pct: 80 },
          { label: "gravel", pct: 20 },
        ],
        waytypeBreakdown: [{ label: "cycleway", pct: 100 }],
        polyline: "encoded_poly",
      });
      expect(route.shape).toBe("loop");
      expect((yield* listRoutes(sql)).items).toHaveLength(1);

      yield* recordRun(sql, {
        id: "run-v6",
        sourceId: "fit:v6:stretch",
        filename: "stretch.fit",
        startedAt: Date.parse("2026-11-01T08:00:00.000Z"),
        durationSec: 1500,
        distanceM: 5200,
        averagePowerW: 300,
        maxPowerW: 340,
        averageHeartRateBpm: 160,
        maxHeartRateBpm: 175,
        averageSpeedMps: 3.5,
        averageCadenceSpm: 180,
        elevationGainM: 30,
        strydCpWatts: null,
        signature64: {
          paceSecPerKm: Array.from({ length: 64 }, () => 285),
          heartRateBpm: Array.from({ length: 64 }, () => 160),
        },
        bestPowers: [{ durationSec: 300, watts: 310 }],
        powerW: Array.from({ length: 1500 }, () => 300),
        sampleObjectKey: "u1/runs/run-v6/s.bin",
        sampleSha256: "s",
        originalObjectKey: "u1/runs/run-v6/o.fit",
        originalSha256: "o",
      });

      const stretch = yield* createStretch(sql, "stretch-1", {
        name: "Bridge climb",
        routeId: "route-1",
        distanceM: 600,
        elevationGainM: 24,
        avgGradePct: 4.0,
        attempts: [
          {
            runId: "run-v6",
            date: "2026-11-01",
            elapsedSeconds: 150,
            averagePowerW: 300,
            averageHeartRateBpm: 160,
          },
        ],
      });
      expect(stretch.attempts).toHaveLength(1);
      expect(stretch.attempts[0]?.efficiencyWPerBpm).toBeCloseTo(1.875, 3);
      expect((yield* listStretches(sql)).items).toHaveLength(1);

      const deletedRoute = yield* deleteRoute(sql, "route-1");
      expect(deletedRoute?.deletedId).toBe("route-1");
      expect((yield* listRoutes(sql)).items).toHaveLength(0);

      const defaultSettings = yield* getSettings(sql);
      expect(defaultSettings).toMatchObject({ distanceUnit: "km", cpMode: "auto" });

      const updatedSettings = yield* updateSettings(sql, {
        distanceUnit: "mi",
        powerDisplay: "percent_cp",
        powerSmoothingSec: 10,
        autoPauseEasy: false,
        cpMode: "manual",
        manualCpWatts: 295,
      });
      expect(updatedSettings).toMatchObject({
        distanceUnit: "mi",
        powerSmoothingSec: 10,
        autoPauseEasy: false,
        cpMode: "manual",
        manualCpWatts: 295,
      });
    }).pipe(Effect.scoped),
  );
});
