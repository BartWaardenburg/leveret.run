import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { PlanRefusedError } from "@leveret/contract/Errors";
import { DurableObjectStorageError } from "alchemy/Workers/Workerd/DurableObjectStorage";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { bindRunSamplesBucket } from "./RunSamplesBucket.ts";
import { getRunComparison } from "./userStore/comparison.ts";
import { getExportSource, getRunDocument, updateRunMetrics } from "./userStore/documents.ts";
import {
  closeDueUserStore,
  createRoute,
  createShoe,
  deleteRoute,
  getAccountDeletion,
  getRecords,
  getSettings,
  listRoutes,
  listShoes,
  setAccountDeletion,
  updateSettings,
  updateRoute,
  updateShoe,
} from "./userStore/entities.ts";
import {
  createStretch,
  deleteStretch,
  listStretches,
  updateStretch,
} from "./userStore/stretches.ts";
import { runAlarm, type StoreAlarm, withAlarm } from "./userStore/storeAlarm.ts";
import {
  dropExpiredRuns,
  getDeleteEffect,
  getRunTrash,
  restoreDeletedRun,
  trashRun,
} from "./userStore/trash.ts";
import { generatePlan, suggestForDay } from "./userStore/generation.ts";
import { getPlan, putPlan } from "./userStore/plan.ts";
import { getPrediction } from "./userStore/predictions.ts";
import {
  applyScheduledRuns,
  getPlanContext,
  getPreparedSource,
  listScheduledRuns,
} from "./userStore/scheduledRuns.ts";
import {
  DeletedRunIdError,
  PlanWriteError,
  type SqlParam,
  StaleZoneFillError,
  UserStoreError,
  UserStoreMigrationError,
  type UserStoreSql,
} from "./userStore/schema.ts";
import type { UserStoreShape } from "./userStore/shape.ts";
import {
  getFitnessReport,
  getImportRunId,
  getRecordingHash,
  getRun,
  listRuns,
  migrateStore,
  purgeUserStoreData,
  readSnapshot,
  setRunWeather,
  updateRun,
} from "./userStore/store.ts";
import { isStoreClosed, refuseWhenClosed } from "./userStore/closed.ts";
import {
  commitRun,
  commitWatchRecording,
  forgetFiles,
  openUpload,
  releaseUpload,
} from "./userStore/runFiles.ts";
import { listRunObjects } from "./userStore/runObjects.ts";
import { deleteWorkout, listWorkouts, putWorkout } from "./userStore/workouts.ts";
import { listZoneFillRuns } from "./userStore/zoneFill.ts";

/**
 * Per-user Durable Object backed by SQLite (default storage mode in Alchemy).
 * Each user owns one object keyed by `user_id`, so writes serialize per user
 * and schema migrations upgrade each store on its next access.
 */
export class UserStore extends Cloudflare.DurableObject<
  UserStore,
  UserStoreShape<RuntimeContext>
>()("UserStore", {
  errors: [
    DeletedRunIdError,
    PlanRefusedError,
    PlanWriteError,
    StaleZoneFillError,
    UserStoreError,
    UserStoreMigrationError,
  ],
}) {}

type DurableStorage = Effect.Success<typeof Cloudflare.DurableObjectState>["storage"];

const durableSqlOf = (storage: DurableStorage): UserStoreSql<RuntimeContext> => ({
  exec: (query: string, params?: ReadonlyArray<SqlParam>) =>
    Effect.flatMap(storage.sql.exec<Record<string, SqlParam>>(query, ...(params ?? [])), (cursor) =>
      cursor.toArray(),
    ).pipe(
      Effect.catchDefect((defect) =>
        Effect.fail(
          new UserStoreError({
            operation: "sql.exec",
            message: String(defect),
          }),
        ),
      ),
    ),
  transaction: (effect) =>
    storage.transaction(effect).pipe(
      Effect.mapError((error) =>
        error instanceof DurableObjectStorageError
          ? new UserStoreError({
              operation: "storage.transaction",
              message: error.message,
            })
          : error,
      ),
    ),
});

/** The time until the next alarm after one that failed as a whole. */
const FAILED_ALARM_WAIT_MS = 60_000;

const alarmOf = (storage: DurableStorage): StoreAlarm<RuntimeContext> => ({
  get: storage.getAlarm(),
  set: (atMs) => storage.setAlarm(atMs),
});

export const UserStoreLive = UserStore.make(
  Effect.map(bindRunSamplesBucket, (runSamples) =>
    Effect.map(Cloudflare.DurableObjectState, (state): UserStoreShape<RuntimeContext> => {
      const store = durableSqlOf(state.storage);
      const sql = refuseWhenClosed(store);
      const alarm = alarmOf(state.storage);
      const readObject = (key: string) =>
        Effect.flatMap(runSamples.get(key), (object) =>
          object === null ? Effect.succeed(null) : object.bytes(),
        );
      return {
        migrate: (targetVersion) => migrateStore(sql, targetVersion),
        snapshot: (targetVersion) => readSnapshot(sql, targetVersion),
        getImportRunId: (baseId) => getImportRunId(sql, baseId),
        openUpload: (files) => withAlarm(sql, alarm, openUpload(sql, files)),
        releaseUpload: (keys) => releaseUpload(store, keys),
        forgetFiles: (keys) => forgetFiles(sql, keys),
        recordRun: (input) => withAlarm(sql, alarm, commitRun(sql, input)),
        recordWatchRecording: (input) => withAlarm(sql, alarm, commitWatchRecording(sql, input)),
        listRuns: () => listRuns(sql),
        getRun: (runId) => getRun(sql, runId),
        updateRun: (runId, patch) => updateRun(sql, runId, patch),
        trashRun: (runId, baseChangeSeq) =>
          withAlarm(sql, alarm, trashRun(sql, runId, baseChangeSeq)),
        getDeleteEffect: (runId, nowMs) => getDeleteEffect(sql, runId, nowMs),
        // A list also sets a lost alarm again.
        getRunTrash: () => withAlarm(sql, alarm, getRunTrash(sql)),
        restoreDeletedRun: (runId, baseChangeSeq) =>
          withAlarm(sql, alarm, restoreDeletedRun(sql, runId, baseChangeSeq)),
        dropExpiredRuns: (nowMs) => withAlarm(sql, alarm, dropExpiredRuns(sql, nowMs)),
        getFitnessReport: () => getFitnessReport(sql),
        getPrediction: (nowMs) => getPrediction(sql, nowMs),
        getRecords: (nowMs) => getRecords(sql, nowMs),
        listShoes: () => listShoes(sql),
        createShoe: (id, input) => createShoe(sql, id, input),
        updateShoe: (shoeId, patch) => updateShoe(sql, shoeId, patch),
        listRoutes: () => listRoutes(sql),
        createRoute: (id, input) => createRoute(sql, id, input),
        updateRoute: (routeId, input) => updateRoute(sql, routeId, input),
        deleteRoute: (routeId) => deleteRoute(sql, routeId),
        // A list also sets a lost alarm again.
        listStretches: () => withAlarm(sql, alarm, listStretches(sql)),
        createStretch: (id, input, measured) =>
          withAlarm(sql, alarm, createStretch(sql, id, input, measured)),
        updateStretch: (stretchId, input) => updateStretch(sql, stretchId, input),
        deleteStretch: (stretchId, baseChangeSeq) => deleteStretch(sql, stretchId, baseChangeSeq),
        getSettings: () => getSettings(sql),
        listZoneFillRuns: (timeZone) => listZoneFillRuns(sql, timeZone),
        updateSettings: (patch, fill) => updateSettings(sql, patch, fill),
        updateRunMetrics: (runId, update, baseChangeSeq, nowMs) =>
          withAlarm(sql, alarm, updateRunMetrics(sql, runId, update, baseChangeSeq, nowMs)),
        getRecordingHash: (runId) => getRecordingHash(sql, runId),
        getRunDocument: (runId, nowMs) => getRunDocument(sql, runId, nowMs),
        getRunComparison: (runId) => getRunComparison(sql, runId),
        listRunObjects: () => listRunObjects(sql),
        getExportSource: () => getExportSource(sql),
        getPlan: () => getPlan(sql),
        putPlan: (input, nowMs) => putPlan(sql, input, nowMs),
        generatePlan: (applyToken, nowMs) => generatePlan(sql, applyToken, nowMs),
        suggestForDay: (date, nowMs) => suggestForDay(sql, date, nowMs),
        getAccountDeletion: () => getAccountDeletion(sql),
        setAccountDeletion: (scheduledForMs, nowMs) =>
          setAccountDeletion(sql, scheduledForMs, nowMs),
        setRunWeather: (runId, weather) => setRunWeather(sql, runId, weather),
        listWorkouts: (includeDeleted) => listWorkouts(sql, includeDeleted),
        putWorkout: (workoutId, request, nowMs) => putWorkout(sql, workoutId, request, nowMs),
        deleteWorkout: (workoutId, baseRevision, nowMs) =>
          deleteWorkout(sql, workoutId, baseRevision, nowMs),
        listScheduledRuns: (range) => listScheduledRuns(sql, range),
        applyScheduledRuns: (operations, nowMs) => applyScheduledRuns(sql, operations, nowMs),
        getPlanContext: (nowMs) => getPlanContext(sql, nowMs),
        getPreparedSource: (nowMs) => getPreparedSource(sql, nowMs),
        closeWhenDue: (nowMs) => closeDueUserStore(store, nowMs),
        purgeData: () => Effect.tap(purgeUserStoreData(store), () => state.storage.deleteAlarm()),
        alarm: () =>
          Effect.gen(function* () {
            if (yield* isStoreClosed(store)) {
              return;
            }
            yield* runAlarm(sql, alarm, {
              read: readObject,
              remove: (key) => runSamples.delete(key),
            });
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.andThen(
                Effect.logError("The alarm of the user store failed", cause),
                Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
                  alarm.set(nowMs + FAILED_ALARM_WAIT_MS),
                ),
              ),
            ),
          ),
      };
    }),
  ),
);
