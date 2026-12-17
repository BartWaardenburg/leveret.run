import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { DatabaseSync } from "node:sqlite";
import {
  createRoute,
  createShoe,
  createStretch,
  deleteRoute,
  getRecords,
  getSettings,
  listRoutes,
  listShoes,
  listStretches,
  updateSettings,
  updateShoe,
} from "../src/userStore/entities.ts";
import {
  LATEST_SCHEMA_VERSION,
  type SqlParam,
  type SqlRow,
  UserStoreError,
  type UserStoreSql,
} from "../src/userStore/schema.ts";
import {
  deleteRun,
  getFitnessReport,
  getRun,
  listRuns,
  migrateStore,
  putPlannedRun,
  putWorkout,
  readSnapshot,
  recordRun,
  recordWatchRecording,
  updateRun,
} from "../src/userStore/store.ts";

const SqlCellSchema = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Null,
  Schema.instanceOf(ArrayBuffer),
]);
const SqlRowSchema = Schema.Record(Schema.String, SqlCellSchema);

const toSqliteValue = (param: SqlParam): string | number | null | Uint8Array =>
  param instanceof ArrayBuffer ? new Uint8Array(param) : param;

const memorySql = (db: DatabaseSync): UserStoreSql => {
  let depth = 0;
  return {
    exec: (query, params = []) =>
      Effect.gen(function* () {
        const rawRows = yield* Effect.try({
          try: () => {
            const stmt = db.prepare(query);
            const bound = Arr.map(params, toSqliteValue);
            return stmt.columns().length > 0 ? stmt.all(...bound) : (stmt.run(...bound), []);
          },
          catch: (error) =>
            new UserStoreError({
              operation: "sqlite.exec",
              message: String(error),
            }),
        });
        const decoded: Array<SqlRow> = [];
        for (const raw of rawRows) {
          const row = yield* Schema.decodeUnknownEffect(SqlRowSchema)(raw).pipe(
            Effect.mapError(
              (error) =>
                new UserStoreError({
                  operation: "sqlite.decode",
                  message: String(error),
                }),
            ),
          );
          decoded.push(row);
        }
        return decoded;
      }),
    transaction: (effect) =>
      Effect.acquireUseRelease(
        Effect.try({
          try: () => {
            const name = `sp_${depth}`;
            depth += 1;
            db.exec(depth === 1 ? "BEGIN" : `SAVEPOINT ${name}`);
            return { depthAtEntry: depth, name };
          },
          catch: (error) =>
            new UserStoreError({
              operation: "sqlite.begin",
              message: String(error),
            }),
        }),
        () => effect,
        ({ depthAtEntry, name }, exit) =>
          Effect.sync(() => {
            depth = depthAtEntry - 1;
            if (exit._tag === "Success") {
              db.exec(depthAtEntry === 1 ? "COMMIT" : `RELEASE SAVEPOINT ${name}`);
            } else {
              db.exec(depthAtEntry === 1 ? "ROLLBACK" : `ROLLBACK TO SAVEPOINT ${name}`);
            }
          }),
      ),
  };
};

describe("user store SQLite migrations and change counter", () => {
  it.effect(
    "upgrades a v1 store to v2 on access, preserves rows, and keeps change_seq monotonic",
    () =>
      Effect.gen(function* () {
        const db = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(":memory:")),
          (opened) =>
            Effect.sync(() => {
              opened.close();
            }),
        );
        const sql = memorySql(db);

        const init = yield* migrateStore(sql, 1);
        expect(init).toEqual({ previousVersion: 0, currentVersion: 1 });

        const firstWrite = yield* putWorkout(sql, {
          id: "w-1",
          title: "Easy 8k",
          createdAt: 1_700_000_000_000,
          targetVersion: 1,
        });
        expect(firstWrite).toEqual({ schemaVersion: 1, changeSeq: 1 });

        const secondWrite = yield* putPlannedRun(sql, {
          id: "pr-1",
          workoutId: "w-1",
          scheduledAt: 1_700_086_400_000,
          targetVersion: 1,
        });
        expect(secondWrite).toEqual({ schemaVersion: 1, changeSeq: 2 });

        const v1Snapshot = yield* readSnapshot(sql, 1);
        expect(v1Snapshot).toEqual({
          schemaVersion: 1,
          changeSeq: 2,
          workouts: [
            {
              id: "w-1",
              title: "Easy 8k",
              createdAt: 1_700_000_000_000,
              changeSeq: 1,
            },
          ],
          plannedRuns: [
            {
              id: "pr-1",
              workoutId: "w-1",
              scheduledAt: 1_700_086_400_000,
              changeSeq: 2,
            },
          ],
        });

        const upgraded = yield* readSnapshot(sql, 2);
        expect(upgraded).toEqual({
          schemaVersion: 2,
          changeSeq: 2,
          workouts: [
            {
              id: "w-1",
              title: "Easy 8k",
              createdAt: 1_700_000_000_000,
              family: "easy",
              changeSeq: 1,
            },
          ],
          plannedRuns: [
            {
              id: "pr-1",
              workoutId: "w-1",
              scheduledAt: 1_700_086_400_000,
              changeSeq: 2,
            },
          ],
        });

        const upgradedLatest = yield* readSnapshot(sql, LATEST_SCHEMA_VERSION);
        expect(upgradedLatest.schemaVersion).toBe(7);
        expect(upgradedLatest.changeSeq).toBe(2);
        expect(upgradedLatest.workouts).toEqual(upgraded.workouts);

        const thirdWrite = yield* putWorkout(sql, {
          id: "w-2",
          title: "6x1k intervals",
          createdAt: 1_700_172_800_000,
          family: "reps",
        });
        expect(thirdWrite).toEqual({ schemaVersion: 7, changeSeq: 3 });

        const finalSnapshot = yield* readSnapshot(sql);
        expect(finalSnapshot.changeSeq).toBe(3);
        expect(finalSnapshot.workouts).toHaveLength(2);
        expect(finalSnapshot.workouts[1]?.family).toBe("reps");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps one row, preserves family on omitted update, and advances change_seq on repeated writes",
    () =>
      Effect.gen(function* () {
        const db = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(":memory:")),
          (opened) =>
            Effect.sync(() => {
              opened.close();
            }),
        );
        const sql = memorySql(db);

        const first = yield* putWorkout(sql, {
          id: "w-repeat",
          title: "5x1k",
          createdAt: 1_700_000_000_000,
          family: "reps",
        });
        const second = yield* putWorkout(sql, {
          id: "w-repeat",
          title: "5x1k",
          createdAt: 1_700_000_000_000,
        });

        expect(first).toEqual({ schemaVersion: 7, changeSeq: 1 });
        expect(second).toEqual({ schemaVersion: 7, changeSeq: 2 });

        const snapshot = yield* readSnapshot(sql);
        expect(snapshot.workouts).toHaveLength(1);
        expect(snapshot.workouts[0]).toEqual({
          id: "w-repeat",
          title: "5x1k",
          createdAt: 1_700_000_000_000,
          family: "reps",
          changeSeq: 2,
        });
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
      const sql = memorySql(db);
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
        const sql = memorySql(db);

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

        const runs = yield* listRuns(sql);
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
        const sql = memorySql(db);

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
      const sql = memorySql(db);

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

      const shoesAfterRun = yield* listShoes(sql);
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

      const recordsBeforeDelete = yield* getRecords(sql, 2026);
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

      const recordsAfterDelete = yield* getRecords(sql, 2026);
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
      const sql = memorySql(db);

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
      expect(yield* listRoutes(sql)).toHaveLength(1);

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
      expect(yield* listStretches(sql)).toHaveLength(1);

      const deletedRoute = yield* deleteRoute(sql, "route-1");
      expect(deletedRoute?.deletedId).toBe("route-1");
      expect(yield* listRoutes(sql)).toHaveLength(0);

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
