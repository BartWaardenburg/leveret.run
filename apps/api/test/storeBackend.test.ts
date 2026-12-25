import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type { StoreBackend } from "../src/http/backend.ts";
import { makeStoreBackend } from "../src/http/storeBackend.ts";
import { refuseWhenClosed } from "../src/userStore/closed.ts";
import { makeUserStoreOperations } from "../src/userStore/operations.ts";
import {
  type RecordRunInput,
  type StoredRunMetricsUpdate,
  UserStoreError,
  type UserStoreSql,
} from "../src/userStore/schema.ts";
import type { StoreAlarm } from "../src/userStore/storeAlarm.ts";
import { NOW as TRAINED_NOW, openTrainedStore } from "./support/generation.ts";
import { repeatWorkout, runRequest, workoutRequest } from "./support/plan.ts";
import { openMemoryStore } from "./support/userStore.ts";

const USER_ID = "user-1";
const NOW_MS = Date.parse("2026-12-20T09:00:00.000Z");
const SAMPLE_POLYLINE = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";

const memoryAlarm = (): StoreAlarm<never> => {
  let atMs: number | null = null;
  return {
    get: Effect.sync(() => atMs),
    set: (nextMs) =>
      Effect.sync(() => {
        atMs = nextMs;
      }),
  };
};

const backendOn = (sql: UserStoreSql): StoreBackend =>
  makeStoreBackend(
    () =>
      makeUserStoreOperations({
        store: sql,
        sql: refuseWhenClosed(sql),
        alarm: memoryAlarm(),
        deleteAlarm: Effect.void,
        readObject: () => Effect.succeed(null),
        removeObject: () => Effect.void,
      }),
    (effect) => effect,
  );

const sampleRunInput = (
  id: string,
  suffix = id,
  startedAt = NOW_MS - 3_600_000,
): RecordRunInput => ({
  id,
  sourceId: `fit:${suffix}`,
  filename: `${suffix}.fit`,
  startedAt,
  durationSec: 1800,
  distanceM: 6000,
  averagePowerW: 250,
  maxPowerW: 320,
  averageHeartRateBpm: 150,
  maxHeartRateBpm: 170,
  averageSpeedMps: 3.33,
  averageCadenceSpm: 176,
  elevationGainM: 25,
  strydCpWatts: 280,
  signature64: {
    paceSecPerKm: Arr.makeBy(64, () => 300),
    heartRateBpm: Arr.makeBy(64, () => 150),
  },
  bestPowers: [],
  powerW: [250, 250],
  sampleObjectKey: `${USER_ID}/runs/${suffix}/samples.bin`,
  sampleSha256: `sample-sha-${suffix}`,
  originalObjectKey: `${USER_ID}/runs/${suffix}/original.fit`,
  originalSha256: `orig-sha-${suffix}`,
});

const uploadAndRecordRun = (
  backend: StoreBackend,
  id: string,
  suffix = id,
  startedAt = NOW_MS - 3_600_000,
) => {
  const input = sampleRunInput(id, suffix, startedAt);
  return Effect.andThen(
    backend.openUpload(USER_ID, [
      { key: input.originalObjectKey, bytes: 100, sha256: input.originalSha256 },
      { key: input.sampleObjectKey, bytes: 100, sha256: input.sampleSha256 },
    ]),
    backend.recordRun(USER_ID, input),
  );
};

const sampleMetricsUpdate: StoredRunMetricsUpdate = {
  durationSec: 1700,
  distanceM: 5800,
  averagePowerW: 252,
  maxPowerW: 320,
  averageHeartRateBpm: 151,
  maxHeartRateBpm: 170,
  averageSpeedMps: 3.41,
  averageCadenceSpm: 176,
  elevationGainM: 24,
  signature64: {
    paceSecPerKm: Arr.makeBy(64, () => 295),
    heartRateBpm: Arr.makeBy(64, () => 151),
  },
  bestPowers: [],
  bestEfforts: [],
  decouplingPct: null,
  efficiencyWPerBpm: null,
  powerW: [252, 252],
  trimStartSec: 10,
  trimEndSec: 1710,
  originalDurationSec: 1800,
};

describe("storeBackend error mapping", () => {
  it.effect("keeps PlanWriteError on plan.putWorkout", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      const error = yield* Effect.flip(
        backend.plan.putWorkout(
          USER_ID,
          "w-1",
          workoutRequest(repeatWorkout("w-1", 4), 99),
          NOW_MS,
        ),
      );
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on plan.deleteWorkout", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* backend.plan.putWorkout(
        USER_ID,
        "w-1",
        workoutRequest(repeatWorkout("w-1", 4), null),
        NOW_MS,
      );
      const error = yield* Effect.flip(backend.plan.deleteWorkout(USER_ID, "w-1", 99, NOW_MS));
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on plan.applyScheduledRuns", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* backend.plan.putWorkout(
        USER_ID,
        "w-1",
        workoutRequest(repeatWorkout("w-1", 4), null),
        NOW_MS,
      );
      yield* backend.plan.applyScheduledRuns(
        USER_ID,
        [{ type: "put", id: "sr-1", run: runRequest("2026-12-22", null) }],
        NOW_MS,
      );
      const error = yield* Effect.flip(
        backend.plan.applyScheduledRuns(
          USER_ID,
          [{ type: "delete", id: "sr-1", baseRevision: 99 }],
          NOW_MS,
        ),
      );
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanRefusedError and PlanWriteError on plan.generatePlan", () =>
    Effect.gen(function* () {
      const emptyBackend = backendOn(yield* openMemoryStore);
      const refused = yield* Effect.flip(emptyBackend.plan.generatePlan(USER_ID, null, NOW_MS));
      expect(refused._tag).toBe("@leveret/contract/PlanRefusedError");

      const trainedBackend = backendOn(yield* openTrainedStore);
      const writeError = yield* Effect.flip(
        trainedBackend.plan.generatePlan(USER_ID, "stale-token", TRAINED_NOW),
      );
      expect(writeError._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps DeletedRunIdError on recordRun", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* uploadAndRecordRun(backend, "run-1");
      yield* backend.trashRun(USER_ID, "run-1", null);
      const error = yield* Effect.flip(uploadAndRecordRun(backend, "run-1", "run-1-retry"));
      expect(error._tag).toBe("@leveret/api/DeletedRunIdError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on updateRun", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* uploadAndRecordRun(backend, "run-1");
      const error = yield* Effect.flip(
        backend.updateRun(USER_ID, "run-1", { title: "Updated", baseChangeSeq: 999 }),
      );
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on trashRun", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* uploadAndRecordRun(backend, "run-1");
      const error = yield* Effect.flip(backend.trashRun(USER_ID, "run-1", 999));
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on restoreDeletedRun", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* uploadAndRecordRun(backend, "run-1");
      yield* backend.trashRun(USER_ID, "run-1", null);
      const error = yield* Effect.flip(backend.restoreDeletedRun(USER_ID, "run-1", 999));
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on createShoe", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* backend.createShoe(USER_ID, "shoe-1", { brand: "Brand", model: "Daily" });
      const error = yield* Effect.flip(
        backend.createShoe(USER_ID, "shoe-1", { brand: "Brand", model: "Racer" }),
      );
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on createRoute", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* backend.createRoute(USER_ID, "route-1", {
        name: "Park Loop",
        distanceM: 5000,
        shape: "loop",
        polyline: SAMPLE_POLYLINE,
      });
      const error = yield* Effect.flip(
        backend.createRoute(USER_ID, "route-1", {
          name: "Other Loop",
          distanceM: 5000,
          shape: "loop",
          polyline: SAMPLE_POLYLINE,
        }),
      );
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on updateRoute", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* backend.createRoute(USER_ID, "route-1", {
        name: "Park Loop",
        distanceM: 5000,
        shape: "loop",
        polyline: SAMPLE_POLYLINE,
      });
      const error = yield* Effect.flip(
        backend.updateRoute(USER_ID, "route-1", {
          name: "Park Loop 2",
          baseChangeSeq: 999,
        }),
      );
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on createStretch", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* backend.createStretch(
        USER_ID,
        "stretch-1",
        {
          name: "Canal Straight",
          distanceM: 1000,
          elevationGainM: 5,
          avgGradePct: 0.5,
        },
        null,
      );
      const error = yield* Effect.flip(
        backend.createStretch(
          USER_ID,
          "stretch-1",
          {
            name: "Other Straight",
            distanceM: 1000,
            elevationGainM: 5,
            avgGradePct: 0.5,
          },
          null,
        ),
      );
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on updateStretch", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* backend.createStretch(
        USER_ID,
        "stretch-1",
        {
          name: "Canal Straight",
          distanceM: 1000,
          elevationGainM: 5,
          avgGradePct: 0.5,
        },
        null,
      );
      const error = yield* Effect.flip(
        backend.updateStretch(USER_ID, "stretch-1", {
          name: "Canal Straight 2",
          baseChangeSeq: 999,
        }),
      );
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on deleteStretch", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* backend.createStretch(
        USER_ID,
        "stretch-1",
        {
          name: "Canal Straight",
          distanceM: 1000,
          elevationGainM: 5,
          avgGradePct: 0.5,
        },
        null,
      );
      const error = yield* Effect.flip(backend.deleteStretch(USER_ID, "stretch-1", 999));
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps StaleZoneFillError and PlanWriteError on updateSettings", () =>
    Effect.gen(function* () {
      const sql = yield* openMemoryStore;
      const backend = backendOn(sql);
      const writeError = yield* Effect.flip(
        backend.updateSettings(USER_ID, { distanceUnit: "mi", baseChangeSeq: 999 }, null),
      );
      expect(writeError._tag).toBe("@leveret/api/PlanWriteError");

      yield* uploadAndRecordRun(backend, "run-1", "run-1", Date.parse("2026-12-19T23:30:00.000Z"));
      yield* sql.exec("UPDATE runs SET local_date = NULL WHERE id = 'run-1'");
      const staleFill = yield* Effect.flip(
        backend.updateSettings(
          USER_ID,
          { timeZone: "Europe/Amsterdam" },
          { changeSeq: 999, loads: [] },
        ),
      );
      expect(staleFill._tag).toBe("@leveret/api/StaleZoneFillError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on updateRunMetrics", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      yield* uploadAndRecordRun(backend, "run-1");
      const error = yield* Effect.flip(
        backend.updateRunMetrics(USER_ID, "run-1", sampleMetricsUpdate, 999, NOW_MS),
      );
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps PlanWriteError on putPlan", () =>
    Effect.gen(function* () {
      const backend = backendOn(yield* openMemoryStore);
      const error = yield* Effect.flip(
        backend.putPlan(
          USER_ID,
          {
            goalRace: null,
            blockWeeks: [],
            adaptations: [],
            baseRevision: 999,
          },
          NOW_MS,
        ),
      );
      expect(error._tag).toBe("@leveret/api/PlanWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("maps UserStoreError to InternalError", () =>
    Effect.gen(function* () {
      const failingSql: UserStoreSql = {
        exec: () =>
          Effect.fail(
            new UserStoreError({
              operation: "sqlite.exec",
              message: "disk I/O error",
            }),
          ),
        transaction: (effect) => effect,
      };
      const backend = backendOn(failingSql);
      const error = yield* Effect.flip(backend.listRuns(USER_ID));
      expect(error._tag).toBe("@leveret/contract/InternalError");
    }),
  );
});
